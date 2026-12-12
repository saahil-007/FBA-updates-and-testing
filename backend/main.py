import os
import gc
import re
import hmac
import json
import time
import base64
import logging
import io
import asyncio
import hashlib
import ipaddress
import pandas as pd
from collections import defaultdict, deque
from datetime import datetime, timezone, timedelta
from contextlib import asynccontextmanager
from pydantic import BaseModel
from typing import List, Optional, Dict, Any
from fpdf import FPDF
from psycopg import sql as psycopg_sql

import numpy as np
import cv2
from fastapi import FastAPI, UploadFile, File, HTTPException, Response, Request, Depends, BackgroundTasks, WebSocket, WebSocketDisconnect
from fastapi.responses import StreamingResponse
from fastapi.middleware.cors import CORSMiddleware
from dotenv import load_dotenv
from huggingface_hub import hf_hub_download

# Import custom services
from db import create_db_from_env, Database
from auth import (
    hash_password,
    verify_password,
    create_access_token,
    get_current_user,
    get_optional_user,
    require_admin,
    validate_email,
    validate_password_strength,
    sign_cookie_value,
    verify_cookie_value,
)
from services.face_detector import FaceDetector
from services.face_recognizer import FaceRecognizer
from services.embeddings_updation import EmbeddingManager
from services.geofencing import geofencing_service
from services.liveness_detector import liveness_detector, LivenessChallenge, AntiSpoofDetector
from services.stream_tracker import (
    StreamFaceTracker,
    analyze_face_crop_quality,
    build_pan_coach_summary,
    extract_fast_patch,
    resolve_teacher_scan_profile,
)

# Production Logging Configuration
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    handlers=[
        logging.StreamHandler()
    ]
)
logger = logging.getLogger("FBA-Backend")

load_dotenv()

# Global Service Instances
detector = None
recognizer = None
embedding_manager = None
stream_tracker = StreamFaceTracker()
init_error = None
init_status = "pending"

# Configuration from Environment Variables
# Using high-accuracy models from public-data/insightface
def clean_env(key, default=None):
    val = os.environ.get(key, default)
    if val:
        # Remove newlines, carriage returns, and leading/trailing whitespace
        return val.replace('\n', '').replace('\r', '').strip()
    return val

HF_REPO = clean_env("HF_REPO", "public-data/insightface")
DET_MODEL_FILE = clean_env("DET_MODEL_FILE", "models/buffalo_l/det_10g.onnx")
REC_MODEL_FILE = clean_env("REC_MODEL_FILE", "models/buffalo_l/w600k_r50.onnx")
ANTISPOOF_REPO = clean_env("ANTISPOOF_REPO", "garciafido/minifasnet-v2-anti-spoofing-onnx")
ANTISPOOF_MODEL_FILE = clean_env("ANTISPOOF_MODEL_FILE", "minifasnet_v2.onnx")
ANTISPOOF_THRESHOLD = float(os.environ.get("ANTISPOOF_THRESHOLD", "0.50"))
RECOGNITION_THRESHOLD = float(os.environ.get("RECOGNITION_THRESHOLD", "0.45"))
def _resolve_max_det_size() -> int:
    env_val = clean_env("MAX_DET_INPUT_SIZE")
    if env_val:
        try:
            return int(env_val)
        except ValueError:
            pass
    # Auto-detect host RAM: Use 640 on high-RAM servers (HF Spaces 16GB) for maximum accuracy;
    # fall back to 320 on low-memory servers (Render Free 512MB) to prevent OOM
    try:
        with open("/proc/meminfo", "r") as f:
            for line in f:
                if line.startswith("MemTotal:"):
                    kb = int(line.split()[1])
                    return 640 if kb > 1200000 else 320
    except Exception:
        pass
    return 640

MAX_DET_INPUT_SIZE = _resolve_max_det_size()

@asynccontextmanager
async def lifespan(app: FastAPI):
    global detector, recognizer, embedding_manager, init_status
    logger.info("Starting FBA Backend...")
    
    # Start model loading in the background so the server can start immediately
    logger.info("Scheduling background initialization...")
    init_status = "initializing"
    loop = asyncio.get_event_loop()
    loop.call_later(1, lambda: asyncio.create_task(initialize_services()))
    
    yield
    # Shutdown logic
    logger.info("Shutting down FBA Backend...")
    if embedding_manager:
        embedding_manager.clear_cache()
    if db:
        db.close()

async def initialize_services():
    global detector, recognizer, embedding_manager, init_error, init_status
    try:
        # Log the actual model files being used
        logger.info(f"Background initialization starting with models: '{DET_MODEL_FILE}' and '{REC_MODEL_FILE}'")
        logger.info(f"Downloading models from HF: '{HF_REPO}' in background...")
        # Use run_in_executor for sync hf_hub_download
        loop = asyncio.get_event_loop()
        
        # Download sequentially to avoid memory spike
        try:
            det_path = await loop.run_in_executor(None, lambda: hf_hub_download(repo_id=HF_REPO, filename=DET_MODEL_FILE))
            logger.info(f"Detector model downloaded to: {det_path}")
        except Exception as e:
            logger.error(f"Failed to download detector model: {e}")
            raise

        try:
            rec_path = await loop.run_in_executor(None, lambda: hf_hub_download(repo_id=HF_REPO, filename=REC_MODEL_FILE))
            logger.info(f"Recognizer model downloaded to: {rec_path}")
        except Exception as e:
            logger.error(f"Failed to download recognizer model: {e}")
            raise
        
        # Initialize services one by one with explicit garbage collection
        gc.collect()
        detector = FaceDetector(det_path)
        logger.info("Detector initialized.")
        gc.collect()

        recognizer = FaceRecognizer(rec_path)
        logger.info("Recognizer initialized.")
        gc.collect()

        # Download & initialize MiniFASNet-V2 passive anti-spoofing (non-fatal fallback if offline)
        try:
            antispoof_path = await loop.run_in_executor(
                None,
                lambda: hf_hub_download(repo_id=ANTISPOOF_REPO, filename=ANTISPOOF_MODEL_FILE),
            )
            antispoof = AntiSpoofDetector(antispoof_path, threshold=ANTISPOOF_THRESHOLD)
            liveness_detector.set_antispoof_model(antispoof)
            logger.info("MiniFASNet-V2 anti-spoofing initialized.")
            gc.collect()
        except Exception as spoof_err:
            logger.warning(f"MiniFASNet-V2 unavailable ({spoof_err}); using ROI texture fallback.")
        
        embedding_manager = EmbeddingManager(db)
        logger.info("Embedding manager initialized.")
        gc.collect()
        
        init_status = "ready"
        logger.info("All services initialized successfully in background.")
    except Exception as e:
        init_status = "error"
        init_error = str(e)
        logger.error(f"Failed to initialize services in background: {e}")

app = FastAPI(title="FBA Backend", lifespan=lifespan)

# Security & upload constants
MAX_UPLOAD_BYTES = int(os.environ.get("MAX_UPLOAD_BYTES", str(10 * 1024 * 1024)))  # 10 MB
TRUST_PROXY_HEADERS = os.environ.get("TRUST_PROXY_HEADERS", "true").strip().lower() in ("1", "true", "yes")
ADMIN_RESET_SECRET = (os.environ.get("ADMIN_RESET_SECRET") or "").strip()

# Lightweight sliding-window rate limiter for auth endpoints
_rate_limit_buckets: Dict[str, deque] = defaultdict(deque)


def _enforce_rate_limit(key: str, max_requests: int = 10, window_seconds: int = 300) -> None:
    now = time.monotonic()
    bucket = _rate_limit_buckets[key]
    cutoff = now - window_seconds
    while bucket and bucket[0] < cutoff:
        bucket.popleft()
    if len(bucket) >= max_requests:
        raise HTTPException(
            status_code=429,
            detail="Too many attempts. Please wait a few minutes and try again.",
        )
    bucket.append(now)


async def _read_upload_limited(upload: UploadFile, max_bytes: int = MAX_UPLOAD_BYTES) -> bytes:
    chunks: List[bytes] = []
    total = 0
    while True:
        chunk = await upload.read(min(1024 * 1024, max_bytes - total + 1))
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(
                status_code=413,
                detail=f"Uploaded file exceeds maximum allowed size ({max_bytes // (1024 * 1024)} MB).",
            )
        chunks.append(chunk)
    return b"".join(chunks)


def _validate_coordinates(lat: Optional[float], lon: Optional[float]) -> None:
    if lat is not None and not (-90.0 <= float(lat) <= 90.0):
        raise HTTPException(status_code=400, detail="Invalid latitude. Must be between -90 and 90.")
    if lon is not None and not (-180.0 <= float(lon) <= 180.0):
        raise HTTPException(status_code=400, detail="Invalid longitude. Must be between -180 and 180.")


def _validate_geofence_radius(radius: Optional[float]) -> None:
    if radius is not None and not (0 <= float(radius) <= 500):
        raise HTTPException(status_code=400, detail="Geofence radius must be between 0 and 500 meters.")


def _validate_capture_mode(mode: Optional[str]) -> Optional[str]:
    if mode is None:
        return None
    cleaned = mode.strip().lower()
    if cleaned not in ("teacher", "student"):
        raise HTTPException(status_code=400, detail="Invalid capture_mode. Must be 'teacher' or 'student'.")
    return cleaned


def _verify_session_owner(session: Optional[Dict[str, Any]], current_user: Dict[str, Any]) -> Dict[str, Any]:
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    if current_user.get("role") == "admin":
        return session
    owner_id = session.get("teacher_id")
    if owner_id is not None and str(owner_id) != str(current_user.get("id")):
        raise HTTPException(status_code=403, detail="You do not have permission to access or modify this session.")
    return session


def _sanitize_csv_cell(value: Any) -> str:
    text = "" if value is None else str(value)
    if text and text[0] in ("=", "+", "-", "@", "\t", "\r"):
        return f"'{text}"
    return text


def _safe_filename_part(value: Any, fallback: str = "export") -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_-]+", "_", str(value or "")).strip("_")
    return cleaned[:40] or fallback


# Enable CORS (never pair wildcard '*' with allow_credentials=True)
raw_origins = (os.environ.get("ALLOWED_ORIGINS") or "").strip()
if not raw_origins or raw_origins == "*":
    allowed_origins = ["*"]
    allow_credentials = False
else:
    allowed_origins = [o.strip() for o in raw_origins.split(",") if o.strip() and o.strip() != "*"]
    allow_credentials = bool(allowed_origins)

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=allow_credentials,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Device-Fp", "X-Requested-With"],
    expose_headers=["Content-Disposition"],
)


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("Permissions-Policy", "camera=(self), geolocation=(self), microphone=()")
    return response

# Neon Postgres setup
db: Database = create_db_from_env()


def perform_db_cleanup_and_dedup(database: Database):
    """
    Remove duplicate tables, remove duplicate student entries (preferring face-enrolled records),
    and clear historic attendance/session records while keeping necessary reference data and face embeddings safe.
    """
    try:
        # 1. Deduplicate students: keep the one with face_descriptor or latest created_at
        database.execute("""
            WITH ranked_students AS (
                SELECT id,
                       ROW_NUMBER() OVER (
                           PARTITION BY LOWER(TRIM(roll_no)), LOWER(TRIM(branch)), LOWER(TRIM(year)), LOWER(TRIM(division)) 
                           ORDER BY (face_descriptor IS NOT NULL) DESC, created_at DESC
                       ) as rn
                FROM students
            )
            DELETE FROM students
            WHERE id IN (
                SELECT id FROM ranked_students WHERE rn > 1
            );
        """)

        # 2. Clear historic records (attendance records and sessions)
        database.execute("DELETE FROM attendance_records;")
        database.execute("DELETE FROM sessions;")

        # 3. Drop duplicate or extraneous tables if any exist
        valid_tables = {
            "users",
            "branches",
            "academic_years",
            "divisions",
            "classrooms",
            "subjects",
            "sessions",
            "students",
            "attendance_records"
        }
        tables_row = database.fetch_all(
            "SELECT tablename FROM pg_tables WHERE schemaname = 'public'"
        )
        for row in tables_row:
            tname = row["tablename"]
            if tname not in valid_tables:
                try:
                    drop_stmt = psycopg_sql.SQL("DROP TABLE IF EXISTS {} CASCADE").format(
                        psycopg_sql.Identifier(tname)
                    )
                    database.execute(drop_stmt)
                    logger.info(f"Dropped extraneous table: {tname}")
                except Exception as drop_err:
                    logger.warning(f"Failed to drop table {tname}: {drop_err}")

        # Unify branch COMPUTER into COMPS to eliminate duplication
        database.execute("UPDATE students SET branch = 'COMPS' WHERE branch ILIKE 'COMPUTER';")
        database.execute("UPDATE subjects SET branch = 'COMPS' WHERE branch ILIKE 'COMPUTER';")
        database.execute("INSERT INTO branches (name) VALUES ('COMPS') ON CONFLICT (name) DO NOTHING;")
        database.execute("DELETE FROM branches WHERE name ILIKE 'COMPUTER';")

        logger.info("Database cleanup and deduplication completed successfully. Branch COMPUTER unified to COMPS; historic records cleared; necessary data and face embeddings kept safe.")
    except Exception as e:
        logger.warning(f"Database cleanup encountered non-fatal error: {e}")


_default_metadata_ready = False


def ensure_default_metadata_and_be_subjects(database: Database, force: bool = False):
    """Seed academic years, branches, divisions, schema columns, and BE Semester 8 subjects without wiping attendance/sessions."""
    global _default_metadata_ready
    if _default_metadata_ready and not force:
        return
    try:
        # Ensure persistent device_fingerprint column exists for anti-proxy enforcement
        database.execute("ALTER TABLE attendance_records ADD COLUMN IF NOT EXISTS device_fingerprint TEXT;")

        # Safely unify legacy COMPUTER branch into COMPS without deleting sessions or attendance
        database.execute("INSERT INTO branches (name) VALUES ('COMPS') ON CONFLICT (name) DO NOTHING;")
        database.execute("UPDATE students SET branch = 'COMPS' WHERE branch ILIKE 'COMPUTER';")
        database.execute("UPDATE subjects SET branch = 'COMPS' WHERE branch ILIKE 'COMPUTER';")
        database.execute("DELETE FROM branches WHERE name ILIKE 'COMPUTER';")

        # Ensure academic years FE, SE, TE, BE exist
        for yr in ["FE", "SE", "TE", "BE"]:
            database.execute("INSERT INTO academic_years (name) VALUES (%s) ON CONFLICT (name) DO NOTHING", (yr,))
        # Ensure branches exist
        for br in ["COMPS", "IT", "EXTC", "AIDS"]:
            database.execute("INSERT INTO branches (name) VALUES (%s) ON CONFLICT (name) DO NOTHING", (br,))
        # Ensure divisions exist
        for div in ["A", "B", "C"]:
            database.execute("INSERT INTO divisions (name) VALUES (%s) ON CONFLICT (name) DO NOTHING", (div,))

        # Seed BE Semester 8 Subjects
        be_subjects = [
            ("CSC801", "Distributed Computing", "COMPS", "BE", "8"),
            ("CSL801", "Distributed Computing Lab", "COMPS", "BE", "8"),
            ("CSP801", "Major Project II", "COMPS", "BE", "8"),
            ("CSDC8011", "Deep Learning", "COMPS", "BE", "8"),
            ("CSDL8011", "Deep Learning Lab", "COMPS", "BE", "8"),
            ("CSDC8023", "Social Media Analytics", "COMPS", "BE", "8"),
            ("CSDL8023", "Social Media Analytics Lab", "COMPS", "BE", "8"),
            ("ILO8021", "Project Management", "COMPS", "BE", "8"),
        ]
        for code, name, branch, year, sem in be_subjects:
            database.execute(
                """
                INSERT INTO subjects (code, name, branch, year, semester)
                VALUES (%s, %s, %s, %s, %s)
                ON CONFLICT (code) DO UPDATE 
                SET name = EXCLUDED.name, branch = EXCLUDED.branch, year = EXCLUDED.year, semester = EXCLUDED.semester
                """,
                (code, name, branch, year, sem),
            )
        _default_metadata_ready = True
        logger.info("Default metadata, anti-proxy schema, and BE Sem 8 subjects verified.")
    except Exception as e:
        logger.warning(f"Metadata auto-seeding encountered non-fatal error: {e}")


@app.post("/admin/db-cleanup")
async def admin_db_cleanup(current_user: Dict[str, Any] = Depends(require_admin)):
    """Admin-only: manually trigger database deduplication, cleanup of extraneous tables, and clearing of historic records."""
    perform_db_cleanup_and_dedup(db)
    if embedding_manager:
        embedding_manager.cache.clear()
        embedding_manager.matrix_cache.clear()
        embedding_manager.roll_index.clear()
        embedding_manager.marked_cache.clear()
    return {"success": True, "message": "Database successfully cleaned, deduplicated, and historic records cleared."}


@app.get("/health")
async def health_check():
    # Production healthcheck for monitoring systems (avoid leaking internal error stack/messages)
    return {
        "status": "ok",
        "init_status": init_status,
        "init_error": "Initialization failed" if init_error else None,
        "antispoof_ready": liveness_detector.antispoof is not None,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


@app.post("/retry-init")
async def retry_init(current_user: Dict[str, Any] = Depends(get_current_user)):
    global init_status
    if init_status in ["error", "pending"]:
        asyncio.create_task(initialize_services())
        return {"message": "Initialization retrying..."}
    return {"message": f"Initialization status is {init_status}"}

def _parse_utc_datetime(val: Any) -> Optional[datetime]:
    if not val:
        return None
    if isinstance(val, datetime):
        return val if val.tzinfo is not None else val.replace(tzinfo=timezone.utc)
    try:
        dt = datetime.fromisoformat(str(val).replace('Z', '+00:00'))
        return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)
    except Exception:
        return None


async def check_session_validity(session_id: str):
    """
    Checks if a session is valid (active and < 1 hour old).
    If it's older than 1 hour, updates its status to 'completed' in the database.
    Returns the session data or None if not found.
    """
    try:
        session = db.fetch_one("SELECT * FROM sessions WHERE id = %s", (session_id,))
        if not session:
            return None

        if session.get("status") != "active":
            return session

        # Check time limit (1 hour)
        created_at = _parse_utc_datetime(session.get("created_at"))
        if created_at:
            now = datetime.now(timezone.utc)
            if now - created_at > timedelta(hours=1):
                logger.info(f"Session {session_id} expired (created at {created_at}). Closing it.")
                db.execute("UPDATE sessions SET status = 'completed' WHERE id = %s", (session_id,))
                session["status"] = "completed"
                if embedding_manager:
                    embedding_manager.clear_cache(session_id)
                stream_tracker.clear(session_id)

        return session
    except Exception as e:
        logger.error(f"Error checking session validity for {session_id}: {e}")
        return None

@app.get("/")
async def root():
    return {"message": "FBA Backend is running"}

DEFAULT_GEOFENCE_RADIUS = int(os.environ.get("DEFAULT_GEOFENCE_RADIUS","10"))

@app.get("/config")
async def get_config():
    """Returns public configuration for frontend"""
    return {
        "geofence_radius": DEFAULT_GEOFENCE_RADIUS
    }

class SessionCreate(BaseModel):
    branch: str
    year: str
    division: str
    subject: Optional[str] = "General"
    teacher_id: Optional[str] = None
    capture_mode: Optional[str] = "teacher"  # 'teacher' or 'student'
    classroom: Optional[str] = None  # Room number
    geofence_radius: Optional[int] = DEFAULT_GEOFENCE_RADIUS  # Radius in meters
    teacher_lat: Optional[float] = None  # Teacher's GPS latitude
    teacher_lon: Optional[float] = None  # Teacher's GPS longitude

@app.post("/create-session")
async def create_session(
    request: SessionCreate,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """
    1. Create a new session owned by the authenticated teacher.
    2. Instantly load face descriptors for this session's class.
    """
    if not embedding_manager:
        raise HTTPException(
            status_code=503,
            detail={
                "message": "Embedding manager not initialized",
                "init_status": init_status,
            },
        )

    try:
        capture_mode = _validate_capture_mode(request.capture_mode) or "teacher"
        _validate_coordinates(request.teacher_lat, request.teacher_lon)
        _validate_geofence_radius(request.geofence_radius)

        # Validate classroom format (301-310 for floors 3-11)
        if request.classroom:
            try:
                classroom_num = int(request.classroom)
                if classroom_num < 301 or classroom_num > 1110:
                    raise HTTPException(
                        status_code=400,
                        detail="Classroom must be between 301 and 1110",
                    )

                floor = classroom_num // 100
                room = classroom_num % 100

                # Validate floor range (3-11)
                if floor < 3 or floor > 11:
                    raise HTTPException(
                        status_code=400,
                        detail="Floor must be between 3 and 11",
                    )

                # Validate room range (01-10, which translates to 301-310, 401-410, etc.)
                if room < 1 or room > 10:
                    raise HTTPException(
                        status_code=400,
                        detail="Room must be between 01 and 10 (e.g., 301, 302, ..., 310)",
                    )
            except ValueError:
                raise HTTPException(
                    status_code=400,
                    detail="Invalid classroom format. Must be a number between 301 and 1110",
                )

        # 1. Insert session into Neon Postgres bound to authenticated teacher
        created_row = db.execute_returning(
            """
            INSERT INTO sessions (
                branch, year, division, subject, teacher_id, status,
                capture_mode, geofence_radius, class_name,
                teacher_latitude, teacher_longitude, location_captured_at, use_teacher_location
            )
            VALUES (%s, %s, %s, %s, %s, 'active', %s, %s, %s, %s, %s, %s, TRUE)
            RETURNING *
            """,
            (
                request.branch.strip(),
                request.year.strip(),
                request.division.strip(),
                (request.subject or "General").strip(),
                current_user["id"],
                capture_mode,
                request.geofence_radius,
                request.classroom,
                request.teacher_lat,
                request.teacher_lon,
                datetime.now(timezone.utc) if request.teacher_lat is not None and request.teacher_lon is not None else None,
            ),
        )

        if not created_row:
            raise HTTPException(status_code=500, detail="Failed to create session in database")

        session_id = created_row["id"]
        logger.info(f"Created new session: {session_id} for {request.branch} {request.year} {request.division}")

        # 2. Instantly load descriptors into local cache using already-known class metadata
        embeddings = await embedding_manager.load_session_embeddings(
            session_id,
            branch=request.branch.strip(),
            year=request.year.strip(),
            division=request.division.strip(),
        )

        count = len(embeddings) if embeddings else 0
        if count == 0:
            logger.warning(f"Session {session_id} created but NO students found for {request.branch} {request.year} {request.division}")

        return {
            "status": "success",
            "session_id": session_id,
            "descriptors_loaded": count,
            "message": "Session created. WARNING: No students found in this class." if count == 0 else "Session created successfully.",
        }
    except HTTPException:
        raise
    except Exception:
        logger.exception("Error in create_session")
        raise HTTPException(status_code=500, detail="Failed to create session.")


@app.post("/load-session-embeddings/{session_id}")
async def load_session_embeddings(
    session_id: str,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    if not embedding_manager:
        raise HTTPException(
            status_code=503,
            detail={
                "message": "Embedding manager not initialized",
                "init_status": init_status,
            },
        )

    session = db.fetch_one("SELECT id, teacher_id FROM sessions WHERE id = %s", (session_id,))
    _verify_session_owner(session, current_user)

    embeddings = await embedding_manager.load_session_embeddings(session_id)
    if embeddings is None:
        raise HTTPException(status_code=404, detail="Session not found or error loading embeddings")

    return {"status": "success", "count": len(embeddings)}

@app.get("/sessions/{session_id}/check-access")
async def check_access(session_id: str, request: Request):
    """Simplified access check (Device lock removed)"""
    try:
        session = await check_session_validity(session_id)
        if not session:
            raise HTTPException(status_code=404, detail="Session not found")
            
        status = session.get("status")
        if status != "active":
            return {"status": "denied", "message": "Session is no longer active."}
            
        return {"status": "allowed"}
    except HTTPException:
        raise
    except Exception as e:
        logger.exception(f"Error checking access for session {session_id}")
        raise HTTPException(status_code=500, detail=str(e))

def _decode_image_bytes(contents: bytes) -> Optional[np.ndarray]:
    if not contents:
        return None
    nparr = np.frombuffer(contents, np.uint8)
    return cv2.imdecode(nparr, cv2.IMREAD_COLOR)


def _decode_ws_payload(message: Dict[str, Any]) -> Optional[bytes]:
    if message.get("bytes") is not None:
        raw = message["bytes"]
        return raw if len(raw) <= MAX_UPLOAD_BYTES else None
    text = message.get("text")
    if not text or len(text) > int(MAX_UPLOAD_BYTES * 1.4):
        return None
    if text.startswith("data:"):
        try:
            _, b64 = text.split(",", 1)
            decoded = base64.b64decode(b64)
            return decoded if len(decoded) <= MAX_UPLOAD_BYTES else None
        except Exception:
            return None
    try:
        parsed = json.loads(text)
        img_str = parsed.get("image")
        if isinstance(img_str, str) and img_str:
            if "," in img_str:
                img_str = img_str.split(",", 1)[1]
            decoded = base64.b64decode(img_str)
            return decoded if len(decoded) <= MAX_UPLOAD_BYTES else None
    except Exception:
        return None
    return None


def _persist_teacher_marks_sync(session_id: str, student_ids: List[str]):
    if not student_ids:
        return
    try:
        val_placeholders = ", ".join(["(%s, %s, 'teacher_recognition')"] * len(student_ids))
        params: List[Any] = []
        for sid in student_ids:
            params.extend([session_id, sid])
        db.execute(
            f"""
            INSERT INTO attendance_records (session_id, student_id, verification_method)
            VALUES {val_placeholders}
            ON CONFLICT (session_id, student_id) DO NOTHING
            """,
            params,
        )
    except Exception as e:
        logger.error(f"Background batch DB mark failed for session {session_id}: {e}")


def _process_teacher_frame_sync(
    contents: bytes,
    session_id: str,
    scan_mode: Optional[str] = None,
) -> Dict[str, Any]:
    t0 = time.perf_counter()
    img = _decode_image_bytes(contents)
    if img is None:
        return {"error": "Invalid image data", "status_code": 400}

    img_h, img_w = img.shape[:2]
    det_input_size, det_max_num = resolve_teacher_scan_profile(scan_mode, img_w, img_h)
    det_input_size = min(det_input_size, MAX_DET_INPUT_SIZE)
    raw_bboxes, raw_kpss = detector.detect(
        img,
        max_num=det_max_num,
        input_size=det_input_size,
        allow_low_thresh_fallback=False,
    )
    known_embeddings = embedding_manager.get_session_embeddings(session_id) or {}

    # Filter out microscopic false positives (< 14px) that cannot yield valid ArcFace features
    bboxes = []
    kpss = []
    for idx, bbox in enumerate(raw_bboxes):
        if (bbox[2] - bbox[0]) >= 14 and (bbox[3] - bbox[1]) >= 14:
            bboxes.append(bbox)
            if raw_kpss and idx < len(raw_kpss):
                kpss.append(raw_kpss[idx])

    if not bboxes:
        return {
            "status": "success",
            "detections": [],
            "pan_coach": build_pan_coach_summary([], scan_mode=scan_mode),
            "total_students": len(known_embeddings),
            "image_size": {"width": img_w, "height": img_h},
            "newly_matched_ids": [],
            "latency_ms": round((time.perf_counter() - t0) * 1000, 1),
        }

    norm_bboxes: List[List[float]] = []
    patches: List[Optional[np.ndarray]] = []
    for bbox in bboxes:
        x1, y1, x2, y2 = bbox[:4]
        norm_bboxes.append([
            max(0.0, float(x1) / img_w),
            max(0.0, float(y1) / img_h),
            min(1.0, float(x2) / img_w),
            min(1.0, float(y2) / img_h),
        ])
        patches.append(extract_fast_patch(img, bbox))

    matrix_entry = embedding_manager.get_session_matrix(session_id)
    if not known_embeddings or not matrix_entry or matrix_entry[1].size == 0:
        detections = []
        for idx, bbox in enumerate(bboxes):
            quality = analyze_face_crop_quality(
                img,
                bbox,
                norm_bboxes[idx],
                matched=False,
                best_sim=None,
                recognition_threshold=RECOGNITION_THRESHOLD,
            )
            detections.append({
                "bbox": bbox if isinstance(bbox, list) else bbox.tolist(),
                "normalized_bbox": norm_bboxes[idx],
                "match": None,
                "quality": quality,
            })
        return {
            "status": "success",
            "detections": detections,
            "pan_coach": build_pan_coach_summary(detections, scan_mode=scan_mode),
            "total_students": len(known_embeddings),
            "image_size": {"width": img_w, "height": img_h},
            "newly_matched_ids": [],
            "latency_ms": round((time.perf_counter() - t0) * 1000, 1),
        }

    # Fast-path: reuse recent tracks for faces ALREADY marked in this session so continuous panning
    # does not re-run heavy ResNet50 ArcFace on the same student across consecutive frames.
    tracked_matches = stream_tracker.match_tracked(
        session_id=session_id,
        norm_bboxes=norm_bboxes,
        patches=patches,
        is_marked_fn=lambda sid: embedding_manager.is_marked(session_id, sid),
    )

    untracked_indices = [i for i, m in enumerate(tracked_matches) if m is None]
    untracked_bboxes = [bboxes[i] for i in untracked_indices]
    untracked_kpss = [kpss[i] for i in untracked_indices] if len(kpss) == len(bboxes) else None

    untracked_matches: Dict[int, Optional[Dict[str, Any]]] = {}
    untracked_best_sims: Dict[int, Optional[float]] = {}
    newly_matched_ids: List[str] = []
    seen_new = set()
    track_updates: List[Any] = []

    if untracked_bboxes:
        input_embeddings = recognizer.get_embeddings(
            img, untracked_bboxes, untracked_kpss, use_tta=False
        )
        if not input_embeddings or len(input_embeddings) != len(untracked_bboxes):
            return {"error": "Face embedding extraction failed", "status_code": 500}

        known_ids, known_matrix = matrix_entry
        feats = np.asarray(input_embeddings, dtype=np.float32)
        norms = np.linalg.norm(feats, axis=1, keepdims=True)
        valid_mask = norms[:, 0] > 0
        feats_normed = np.divide(feats, np.maximum(norms, 1e-12))

        # Single matrix multiply across untracked faces x all enrolled students
        sim_matrix = feats_normed @ known_matrix.T

        for local_i, orig_idx in enumerate(untracked_indices):
            best_match = None
            max_sim_val: Optional[float] = None
            if valid_mask[local_i] and sim_matrix.shape[1] > 0:
                row_sims = sim_matrix[local_i]
                best_idx = int(np.argmax(row_sims))
                max_sim = float(row_sims[best_idx])
                max_sim_val = max_sim
                if max_sim > RECOGNITION_THRESHOLD:
                    best_id = known_ids[best_idx]
                    student_data = known_embeddings[best_id]
                    if embedding_manager.is_marked(session_id, best_id):
                        mark_status = "already_marked"
                    else:
                        mark_status = "marked_now"
                        if best_id not in seen_new:
                            seen_new.add(best_id)
                            newly_matched_ids.append(best_id)
                    best_match = {
                        "id": best_id,
                        "name": student_data["name"],
                        "roll_no": student_data.get("roll_no", "N/A"),
                        "confidence": round(max_sim * 100, 2),
                        "status": mark_status,
                    }
                    track_updates.append((norm_bboxes[orig_idx], patches[orig_idx], best_match))
            untracked_matches[orig_idx] = best_match
            untracked_best_sims[orig_idx] = max_sim_val

    for sid in newly_matched_ids:
        embedding_manager.mark_cached(session_id, sid)

    if track_updates:
        stream_tracker.update_tracks(session_id, track_updates)

    detections = []
    for idx, bbox in enumerate(bboxes):
        match = tracked_matches[idx] if tracked_matches[idx] is not None else untracked_matches.get(idx)
        quality = analyze_face_crop_quality(
            img,
            bbox,
            norm_bboxes[idx],
            matched=match is not None,
            best_sim=untracked_best_sims.get(idx),
            recognition_threshold=RECOGNITION_THRESHOLD,
        )
        detections.append({
            "bbox": bbox if isinstance(bbox, list) else bbox.tolist(),
            "normalized_bbox": norm_bboxes[idx],
            "match": match,
            "quality": quality,
        })

    return {
        "status": "success",
        "detections": detections,
        "pan_coach": build_pan_coach_summary(detections, scan_mode=scan_mode),
        "total_students": len(known_embeddings),
        "image_size": {"width": img_w, "height": img_h},
        "newly_matched_ids": newly_matched_ids,
        "skipped_tracked": len(bboxes) - len(untracked_indices),
        "latency_ms": round((time.perf_counter() - t0) * 1000, 1),
    }


@app.post("/recognize/{session_id}")
async def recognize(
    session_id: str,
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    mode: Optional[str] = None,
):
    if not recognizer or not detector or not embedding_manager:
        raise HTTPException(
            status_code=503,
            detail={
                "message": "Face recognition services not fully initialized",
                "init_status": init_status,
                "init_error": init_error,
            },
        )

    session = await check_session_validity(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    if session.get("status") != "active":
        raise HTTPException(
            status_code=403,
            detail=f"Session is no longer active (Status: {session.get('status')}). Attendance cannot be marked.",
        )

    known_embeddings = embedding_manager.get_session_embeddings(session_id)
    if known_embeddings is None:
        known_embeddings = await embedding_manager.load_session_embeddings(session_id)
        if known_embeddings is None:
            raise HTTPException(status_code=404, detail="Session embeddings not loaded")

    contents = await _read_upload_limited(file)
    result = await asyncio.to_thread(_process_teacher_frame_sync, contents, session_id, mode)
    if result.get("error"):
        raise HTTPException(status_code=result.get("status_code", 400), detail=result["error"])

    newly_matched_ids = result.pop("newly_matched_ids", [])
    if newly_matched_ids:
        background_tasks.add_task(_persist_teacher_marks_sync, session_id, newly_matched_ids)

    return result


@app.websocket("/ws/recognize/{session_id}")
async def ws_recognize(websocket: WebSocket, session_id: str, mode: Optional[str] = None):
    await websocket.accept()
    if not recognizer or not detector or not embedding_manager:
        await websocket.send_json({
            "status": "error",
            "code": 503,
            "message": "Face recognition services still initializing",
        })
        await websocket.close(code=1013)
        return

    session = await check_session_validity(session_id)
    if not session or session.get("status") != "active":
        await websocket.send_json({
            "status": "error",
            "code": 403,
            "message": "Session is inactive or not found",
        })
        await websocket.close(code=1008)
        return

    if embedding_manager.get_session_embeddings(session_id) is None:
        await embedding_manager.load_session_embeddings(session_id)

    try:
        while True:
            msg = await websocket.receive()
            if msg.get("type") == "websocket.disconnect":
                break
            if msg.get("text") == "ping":
                await websocket.send_text("pong")
                continue

            frame_bytes = _decode_ws_payload(msg)
            if not frame_bytes:
                continue

            result = await asyncio.to_thread(_process_teacher_frame_sync, frame_bytes, session_id, mode)
            newly_matched_ids = result.pop("newly_matched_ids", [])
            if newly_matched_ids:
                asyncio.create_task(asyncio.to_thread(_persist_teacher_marks_sync, session_id, newly_matched_ids))
            await websocket.send_json(result)
    except WebSocketDisconnect:
        pass
    except Exception as e:
        logger.error(f"WebSocket /ws/recognize error for {session_id}: {e}")

@app.post("/clear-session-cache/{session_id}")
async def clear_session_cache(
    session_id: str,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    session = db.fetch_one("SELECT id, teacher_id FROM sessions WHERE id = %s", (session_id,))
    _verify_session_owner(session, current_user)
    if embedding_manager:
        embedding_manager.clear_cache(session_id)
    stream_tracker.clear(session_id)
    return {"status": "success"}


@app.get("/sessions")
async def get_sessions(current_user: Dict[str, Any] = Depends(get_current_user)):
    """Fetch sessions owned by the logged-in teacher (or all sessions for admin) sorted by created_at."""
    try:
        if current_user.get("role") == "admin":
            sessions = db.fetch_all(
                """
                SELECT s.*, COALESCE(COUNT(ar.id), 0)::int AS attendance_count
                FROM sessions s
                LEFT JOIN attendance_records ar ON ar.session_id = s.id
                GROUP BY s.id
                ORDER BY s.created_at DESC
                """
            )
        else:
            sessions = db.fetch_all(
                """
                SELECT s.*, COALESCE(COUNT(ar.id), 0)::int AS attendance_count
                FROM sessions s
                LEFT JOIN attendance_records ar ON ar.session_id = s.id
                WHERE s.teacher_id = %s
                GROUP BY s.id
                ORDER BY s.created_at DESC
                """,
                (current_user["id"],),
            )

        # Auto-close expired sessions
        now = datetime.now(timezone.utc)
        for session in sessions:
            if session.get("status") == "active":
                created_at = _parse_utc_datetime(session.get("created_at"))
                if created_at and (now - created_at > timedelta(hours=1)):
                    logger.info(f"Closing expired session {session['id']} during fetch")
                    db.execute("UPDATE sessions SET status = 'completed' WHERE id = %s", (session["id"],))
                    session["status"] = "completed"
                    if embedding_manager:
                        embedding_manager.clear_cache(session["id"])
                    stream_tracker.clear(session["id"])

        return sessions
    except HTTPException:
        raise
    except Exception:
        logger.exception("Error fetching sessions")
        raise HTTPException(status_code=500, detail="Failed to fetch sessions.")


@app.get("/sessions/{session_id}/attendance")
async def get_session_attendance(session_id: str):
    """Fetch attendance records for a specific session"""
    try:
        rows = db.fetch_all(
            """
            SELECT ar.student_id, ar.created_at, s.name, s.roll_no
            FROM attendance_records ar
            JOIN students s ON s.id = ar.student_id
            WHERE ar.session_id = %s
            """,
            (session_id,),
        )
        return [
            {
                "student_id": r["student_id"],
                "name": r["name"],
                "roll_no": r["roll_no"],
                "marked_at": r["created_at"],
            }
            for r in rows
        ]
    except Exception:
        logger.exception(f"Error fetching attendance for session {session_id}")
        raise HTTPException(status_code=500, detail="Failed to fetch session attendance.")


@app.get("/sessions/{session_id}/export/{format}")
async def export_session(session_id: str, format: str):
    """Export session attendance in CSV or PDF format"""
    try:
        # 1. Fetch session details
        session = db.fetch_one("SELECT * FROM sessions WHERE id = %s", (session_id,))
        if not session:
            raise HTTPException(status_code=404, detail="Session not found")

        # 2. Fetch attendance records
        records = db.fetch_all(
            """
            SELECT ar.created_at, s.name, s.roll_no
            FROM attendance_records ar
            JOIN students s ON s.id = ar.student_id
            WHERE ar.session_id = %s
            """,
            (session_id,),
        )

        # 3. Prepare data for export
        fmt = format.lower().strip()
        data = []
        for record in records:
            roll_val = record["roll_no"]
            name_val = record["name"]
            marked_val = record["created_at"]
            data.append({
                "Roll No": _sanitize_csv_cell(roll_val) if fmt == "csv" else str(roll_val or ""),
                "Name": _sanitize_csv_cell(name_val) if fmt == "csv" else str(name_val or ""),
                "Marked At": _sanitize_csv_cell(marked_val) if fmt == "csv" else str(marked_val or ""),
            })

        df = pd.DataFrame(data)
        if df.empty:
            df = pd.DataFrame(columns=["Roll No", "Name", "Marked At"])
        else:
            df = df.sort_values("Roll No")

        safe_branch = _safe_filename_part(session.get("branch"), "branch")
        safe_year = _safe_filename_part(session.get("year"), "year")
        safe_div = _safe_filename_part(session.get("division"), "div")
        filename = f"Attendance_{safe_branch}_{safe_year}_{safe_div}_{datetime.now(timezone.utc).strftime('%Y%m%d_%H%M%S')}"

        if fmt == "csv":
            stream = io.StringIO()
            df.to_csv(stream, index=False)
            response = StreamingResponse(
                iter([stream.getvalue()]),
                media_type="text/csv; charset=utf-8",
                headers={"Content-Disposition": f'attachment; filename="{filename}.csv"'},
            )
            return response

        elif fmt == "pdf":
            pdf = FPDF()
            pdf.add_page()
            pdf.set_font("Arial", "B", 16)

            def _pdf_safe(text: Any) -> str:
                return str(text or "").encode("latin-1", "replace").decode("latin-1")

            created_str = str(session.get("created_at") or "")[:10]

            # Title
            pdf.cell(0, 10, _pdf_safe(f"Attendance Report - {session.get('subject') or 'General'}"), ln=True, align="C")
            pdf.set_font("Arial", "", 12)
            pdf.cell(0, 10, _pdf_safe(f"Branch: {session.get('branch')} | Year: {session.get('year')} | Div: {session.get('division')}"), ln=True, align="C")
            pdf.cell(0, 10, _pdf_safe(f"Date: {created_str}"), ln=True, align="C")
            pdf.ln(10)

            # Table Header
            pdf.set_font("Arial", "B", 12)
            pdf.cell(40, 10, "Roll No", 1)
            pdf.cell(80, 10, "Name", 1)
            pdf.cell(60, 10, "Marked At", 1)
            pdf.ln()

            # Table Body
            pdf.set_font("Arial", "", 12)
            for _, row in df.iterrows():
                pdf.cell(40, 10, _pdf_safe(row["Roll No"])[:20], 1)
                pdf.cell(80, 10, _pdf_safe(row["Name"])[:40], 1)
                pdf.cell(60, 10, _pdf_safe(row["Marked At"])[:19], 1)
                pdf.ln()

            # Total
            pdf.ln(10)
            pdf.set_font("Arial", "B", 12)
            pdf.cell(0, 10, f"Total Students Present: {len(df)}", ln=True)

            pdf_output = pdf.output(dest="S")
            if isinstance(pdf_output, str):
                pdf_bytes = pdf_output.encode("latin-1")
            else:
                pdf_bytes = bytes(pdf_output)
            return Response(
                content=pdf_bytes,
                media_type="application/pdf",
                headers={"Content-Disposition": f'attachment; filename="{filename}.pdf"'},
            )

        else:
            raise HTTPException(status_code=400, detail="Invalid format. Use 'csv' or 'pdf'.")

    except HTTPException:
        raise
    except Exception:
        logger.exception(f"Error exporting session {session_id}")
        raise HTTPException(status_code=500, detail="Failed to export session attendance.")

# ==================== NEW ENDPOINTS FOR STUDENT SELF-CAPTURE MODE ====================

def _is_geofencing_enabled(session: Optional[Dict[str, Any]]) -> bool:
    """Return True when session requires GPS geofencing, False when disabled by teacher."""
    if not session:
        return True
    if session.get("use_teacher_location") is False:
        return False
    radius = session.get("geofence_radius")
    if radius is not None:
        try:
            if float(radius) <= 0:
                return False
        except (TypeError, ValueError):
            pass
    return True


class LocationValidationRequest(BaseModel):
    session_id: str
    student_lat: Optional[float] = None
    student_lon: Optional[float] = None
    student_accuracy: Optional[float] = None

@app.post("/validate-location")
async def validate_location(request: LocationValidationRequest):
    """
    Validate if student is within classroom geofence.
    """
    try:
        # Get session info
        session = db.fetch_one("SELECT * FROM sessions WHERE id = %s", (request.session_id,))

        if not session:
            raise HTTPException(status_code=404, detail="Session not found")

        if not _is_geofencing_enabled(session):
            return {
                "valid": True,
                "geofence_disabled": True,
                "distance_meters": 0,
                "classroom_radius": 0,
                "message": "GPS geofencing is disabled for this session.",
            }

        if request.student_lat is None or request.student_lon is None:
            raise HTTPException(status_code=400, detail="Student GPS coordinates are required for this session")
        _validate_coordinates(request.student_lat, request.student_lon)
        
        # Determine geofence center (Priority: Teacher Location > Classroom Location)
        geofence_lat = session.get("teacher_latitude")
        geofence_lon = session.get("teacher_longitude")
        radius = session.get("geofence_radius", 10) # Default 10m
        
        # If teacher location is not set, try classroom location ONLY IF NOT in student self-capture mode
        if (geofence_lat is None or geofence_lon is None) and session.get("capture_mode") != "student":
            class_name = session.get("class_name")
            if class_name:
                classroom = db.fetch_one("SELECT * FROM classrooms WHERE room_no = %s", (class_name,))
                if classroom:
                    geofence_lat = classroom.get("latitude")
                    geofence_lon = classroom.get("longitude")
        
        # If still no location, we cannot validate
        if geofence_lat is None or geofence_lon is None:
             if session.get("capture_mode") == "student":
                 raise HTTPException(status_code=400, detail="Teacher location (geofence) not found for this session. Please ask the teacher to re-create the session with location enabled.")
             raise HTTPException(status_code=400, detail="Geofence location (teacher or classroom) not configured for this session")

        
        # Validate location
        validation_result = geofencing_service.validate_location(
            classroom_lat=geofence_lat,
            classroom_lon=geofence_lon,
            student_lat=request.student_lat,
            student_lon=request.student_lon,
            radius_meters=radius,
            student_accuracy=request.student_accuracy,
        )
        
        return validation_result
        
    except HTTPException:
        raise
    except Exception:
        logger.exception("Error validating location")
        raise HTTPException(status_code=500, detail="Failed to validate location.")


class StudentSelfCaptureRequest(BaseModel):
    session_id: str
    roll_number: str
    student_lat: Optional[float] = None
    student_lon: Optional[float] = None
    liveness_verified: bool = False

@app.post("/student-self-capture/{session_id}")
async def student_self_capture(
    session_id: str,
    roll_number: str,
    request: Request,
    response: Response,
    student_lat: Optional[float] = None,
    student_lon: Optional[float] = None,
    device_fp: Optional[str] = None,
    file: UploadFile = File(...),
    liveness_challenge: Optional[str] = "blink"
):
    """
    Student self-capture attendance endpoint.
    Validates location, roll number, face match, and liveness before marking attendance.
    Uses the same face detection and recognition engine as the teacher mode.
    Only recognizes ONE face - the student who entered their roll number.
    """
    if not recognizer or not detector or not embedding_manager:
        raise HTTPException(
            status_code=503,
            detail={
                "message": "Face recognition services not fully initialized",
                "init_status": init_status,
                "init_error": init_error
            }
        )
    
    try:
        # 1. Check session validity
        session = await check_session_validity(session_id)
        if not session:
            raise HTTPException(status_code=404, detail="Session not found")
        
        if session.get("status") != "active":
            raise HTTPException(
                status_code=403,
                detail=f"Session is no longer active (Status: {session.get('status')})"
            )
        
        if session.get("capture_mode") != "student":
            raise HTTPException(
                status_code=403,
                detail="This session is not configured for student self-capture mode"
            )
        
        # Check IP + hardware fingerprint + HttpOnly cookie (One Device One Attendance)
        client_ip = _get_client_ip(request)
        resolved_fp = _resolve_device_fp(session_id, request.headers, request.cookies, device_fp)
        existing_dev = _find_existing_device_attendance(session_id, client_ip, resolved_fp)
        if existing_dev:
            return {
                "success": False,
                "error": "Device already marked",
                "already_marked": True,
                "message": "Attendance already marked from this device"
            }

        # 2. Load embeddings cache (same as teacher mode)
        known_embeddings = embedding_manager.get_session_embeddings(session_id)
        if known_embeddings is None:
            known_embeddings = await embedding_manager.load_session_embeddings(session_id)
            if known_embeddings is None:
                raise HTTPException(status_code=404, detail="Session embeddings not loaded")

        # 3. Validate roll number and get student
        student = db.fetch_one(
            """
            SELECT id, name, roll_no FROM students
            WHERE roll_no = %s AND branch ILIKE %s AND year ILIKE %s AND division ILIKE %s
            """,
            (roll_number, session.get("branch"), session.get("year"), session.get("division")),
        )

        if not student:
            return {
                "success": False,
                "error": "Invalid roll number",
                "message": f"No student found with roll number {roll_number} in this class",
                "location_valid": False
            }

        student_id = student["id"]

        # 4. Check if already marked
        existing = db.fetch_one(
            "SELECT id FROM attendance_records WHERE session_id = %s AND student_id = %s",
            (session_id, student_id),
        )
        if existing:
            return {
                "success": False,
                "error": "Already marked",
                "message": "Your attendance has already been recorded for this session",
                "already_marked": True,
                "location_valid": False
            }
        
        # 5. Get student's enrolled embedding from cache (same engine as teacher mode)
        student_data = known_embeddings.get(student_id)
        if not student_data:
            return {
                "success": False,
                "error": "Face not enrolled",
                "message": "Your face is not enrolled in the system. Please contact your teacher.",
                "location_valid": False
            }
        
        enrolled_embedding = np.array(student_data["embedding"], dtype=np.float32)
        
        # 6. Validate geofence (only when enabled on the session)
        geofence_enabled = _is_geofencing_enabled(session)
        teacher_lat = session.get("teacher_latitude")
        teacher_lon = session.get("teacher_longitude")
        classroom_lat = None
        classroom_lon = None
        geofence_lat = None
        geofence_lon = None
        geofence_source = None

        if geofence_enabled:
            if student_lat is None or student_lon is None:
                return {
                    "success": False,
                    "error": "Location required",
                    "message": "Your GPS location is required for this session.",
                    "location_valid": False
                }
            _validate_coordinates(student_lat, student_lon)

            # Try to get classroom coordinates as fallback (ONLY if not student capture mode)
            if session.get("class_name") and session.get("capture_mode") != "student":
                classroom = db.fetch_one("SELECT * FROM classrooms WHERE room_no = %s", (session.get("class_name"),))
                if classroom:
                    classroom_lat = classroom.get("latitude")
                    classroom_lon = classroom.get("longitude")

            if session.get("capture_mode") == "student":
                if teacher_lat is None or teacher_lon is None:
                    return {
                        "success": False,
                        "error": "Teacher location missing",
                        "message": "Teacher location not found for this session. Please ask the teacher to re-create the session.",
                        "location_valid": False
                    }
                geofence_lat = teacher_lat
                geofence_lon = teacher_lon
                geofence_source = "teacher"
            elif teacher_lat is not None and teacher_lon is not None:
                geofence_lat = teacher_lat
                geofence_lon = teacher_lon
                geofence_source = "teacher"
            elif classroom_lat is not None and classroom_lon is not None:
                geofence_lat = classroom_lat
                geofence_lon = classroom_lon
                geofence_source = "classroom"

            if geofence_lat is not None and geofence_lon is not None:
                validation = geofencing_service.validate_location(
                    classroom_lat=geofence_lat,
                    classroom_lon=geofence_lon,
                    student_lat=student_lat,
                    student_lon=student_lon,
                    radius_meters=session.get("geofence_radius", 15)
                )

                if not validation["valid"]:
                    return {
                        "success": False,
                        "error": "Location validation failed",
                        "message": "You are not in the classroom. Please be within the allowed session radius.",
                        "location_valid": False,
                        "distance": validation["distance_meters"],
                        "required_distance": session.get("geofence_radius", 15)
                    }

                distance_from_classroom = validation["distance_meters"]
                location_verified = True
            else:
                distance_from_classroom = None
                location_verified = False
                geofence_source = "none"
        else:
            distance_from_classroom = None
            location_verified = False
            geofence_source = "disabled"
        
        # 7. Process image and face recognition (SAME ENGINE as teacher mode)
        contents = await _read_upload_limited(file)
        nparr = np.frombuffer(contents, np.uint8)
        img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
        
        if img is None:
            raise HTTPException(status_code=400, detail="Invalid image data")
        
        # Detect faces using SAME detector as teacher mode
        try:
            bboxes, kpss = detector.detect(img, max_num=1)  # Only detect 1 face for self-capture
            logger.info(f"Student self-capture: {len(bboxes)} faces detected")
        except Exception as e:
            logger.error(f"Face detection failed: {e}")
            return {
                "success": False,
                "error": "Face detection failed",
                "message": "Could not detect faces. Please try again.",
                "location_valid": location_verified
            }
        
        if not bboxes or len(bboxes) == 0:
            return {
                "success": False,
                "error": "No face detected",
                "message": "No face detected in the image. Please ensure your face is clearly visible and well-lit.",
                "location_valid": location_verified
            }
        
        if len(bboxes) > 1:
            return {
                "success": False,
                "error": "Multiple faces detected",
                "message": f"Detected {len(bboxes)} faces. Only one face (yours) should be visible. Please ensure no one else is in the frame.",
                "location_valid": location_verified
            }
        
        # 8. Extract embedding using SAME recognizer as teacher mode
        try:
            embeddings = recognizer.get_embeddings(img, bboxes, kpss)
            if not embeddings or len(embeddings) == 0:
                logger.error("Embedding extraction returned no results")
                return {
                    "success": False,
                    "error": "Face extraction failed",
                    "message": "Could not extract face features. Please try again with better lighting.",
                    "location_valid": location_verified
                }
        except Exception as e:
            logger.error(f"Embedding extraction failed: {e}")
            return {
                "success": False,
                "error": "Face extraction failed",
                "message": "Could not process face features. Please try again.",
                "location_valid": location_verified
            }
        
        captured_embedding = np.array(embeddings[0], dtype=np.float32).flatten()
        
        # 9. Compare faces using SAME algorithm as teacher mode
        norm_captured = np.linalg.norm(captured_embedding)
        norm_enrolled = np.linalg.norm(enrolled_embedding)
        
        if norm_captured == 0 or norm_enrolled == 0:
            similarity = 0
        else:
            dot_product = np.dot(captured_embedding, enrolled_embedding)
            similarity = dot_product / (norm_captured * norm_enrolled)
        
        confidence = float(similarity * 100)
        
        logger.info(f"Face comparison: similarity={similarity:.4f}, confidence={confidence:.1f}%, threshold={RECOGNITION_THRESHOLD}")
        
        if similarity < RECOGNITION_THRESHOLD:
            return {
                "success": False,
                "error": "Face mismatch",
                "message": f"Face does not match the enrolled photo (confidence: {confidence:.1f}%). Please ensure you are the student with roll number {roll_number}.",
                "confidence": confidence,
                "location_valid": location_verified,
                "face_match": False
            }
        
        # 10. Liveness detection (fail closed on errors to prevent spoof bypass)
        try:
            liveness_result = liveness_detector.verify_face_liveness(
                img, bboxes[0][:4], threshold=ANTISPOOF_THRESHOLD
            )

            if not liveness_result.is_live:
                return {
                    "success": False,
                    "error": "Liveness check failed",
                    "message": "Could not verify that you are a real person. Please ensure you are not using a photo or screen.",
                    "location_valid": location_verified,
                    "face_match": True,
                    "confidence": confidence,
                    "liveness_verified": False,
                    "liveness_details": liveness_result.details,
                }
        except Exception as e:
            logger.error(f"Liveness detection failed: {e}")
            return {
                "success": False,
                "error": "Liveness verification unavailable",
                "message": "Could not complete liveness verification. Please try again in good lighting.",
                "location_valid": location_verified,
                "face_match": True,
                "liveness_verified": False,
            }

        # 11. Mark attendance with client IP + device_fingerprint
        mark_row = db.execute_returning(
            """
            INSERT INTO attendance_records (
                session_id, student_id, liveness_verified, location_verified,
                student_latitude, student_longitude, distance_from_classroom,
                verification_method, ip_address, device_fingerprint
            )
            VALUES (%s, %s, TRUE, %s, %s, %s, %s, 'student_self_capture', %s, %s)
            RETURNING id
            """,
            (
                session_id,
                student_id,
                location_verified,
                student_lat,
                student_lon,
                distance_from_classroom,
                client_ip,
                resolved_fp,
            ),
        )

        if not mark_row:
            raise HTTPException(status_code=500, detail="Failed to mark attendance")

        # Track this device to prevent multiple submissions + set signed HttpOnly cookie
        _mark_device_attendance(session_id, resolved_fp, student["name"], roll_number)
        _set_device_cookie(response, session_id, resolved_fp, request=request)

        return {
            "success": True,
            "message": "Attendance marked successfully!",
            "student_name": student["name"],
            "roll_number": roll_number,
            "confidence": confidence,
            "location_valid": location_verified,
            "distance_meters": distance_from_classroom,
            "liveness_verified": True,
            "face_match": True,
        }

    except HTTPException:
        raise
    except Exception:
        logger.exception(f"Error in student self-capture for session {session_id}")
        raise HTTPException(status_code=500, detail="Failed to process student attendance.")


def _process_student_frame_sync(contents: bytes, enrolled_vec: np.ndarray) -> Dict[str, Any]:
    t0 = time.perf_counter()
    img = _decode_image_bytes(contents)
    if img is None:
        return {"success": False, "error": "Invalid image", "face_detected": False}

    img_h, img_w = img.shape[:2]
    # Detect up to 2 so multi-face framing can still be rejected
    bboxes, kpss = detector.detect(img, max_num=2, allow_low_thresh_fallback=False)
    if not bboxes:
        return {
            "success": False,
            "face_detected": False,
            "message": "No face detected",
            "image_size": {"width": img_w, "height": img_h},
            "latency_ms": round((time.perf_counter() - t0) * 1000, 1),
        }

    if len(bboxes) > 1:
        return {
            "success": False,
            "face_detected": True,
            "bbox": bboxes[0][:4],
            "image_size": {"width": img_w, "height": img_h},
            "error": "Multiple faces",
            "message": "Multiple faces detected. Please ensure only your face is visible.",
            "latency_ms": round((time.perf_counter() - t0) * 1000, 1),
        }

    bbox = bboxes[0][:4]

    # Passive Anti-Spoofing (MiniFASNet-V2 ONNX or ROI texture fallback)
    liveness_result = liveness_detector.verify_face_liveness(img, bbox, threshold=ANTISPOOF_THRESHOLD)
    if not liveness_result.is_live:
        return {
            "success": False,
            "face_detected": True,
            "face_match": False,
            "liveness_verified": False,
            "liveness_confidence": round(liveness_result.confidence * 100, 1),
            "liveness_details": liveness_result.details,
            "bbox": bbox,
            "image_size": {"width": img_w, "height": img_h},
            "error": "Liveness check failed",
            "message": "Spoof or unclear face detected. Look directly at the camera in good lighting (no photos or screens).",
            "latency_ms": round((time.perf_counter() - t0) * 1000, 1),
        }

    # Single-pass ArcFace embedding extraction
    embeddings = recognizer.get_embeddings(img, [bboxes[0]], [kpss[0]] if kpss else None, use_tta=False)
    if not embeddings:
        return {
            "success": False,
            "face_detected": True,
            "bbox": bbox,
            "image_size": {"width": img_w, "height": img_h},
            "error": "Extraction failed",
            "latency_ms": round((time.perf_counter() - t0) * 1000, 1),
        }

    captured = np.asarray(embeddings[0], dtype=np.float32).flatten()
    norm_cap = float(np.linalg.norm(captured))
    norm_enr = float(np.linalg.norm(enrolled_vec))
    similarity = float(np.dot(captured, enrolled_vec) / (norm_cap * norm_enr)) if norm_cap > 0 and norm_enr > 0 else 0.0
    confidence = float(similarity * 100.0)

    return {
        "success": similarity >= RECOGNITION_THRESHOLD,
        "face_detected": True,
        "face_match": similarity >= RECOGNITION_THRESHOLD,
        "liveness_verified": True,
        "liveness_confidence": round(liveness_result.confidence * 100, 1),
        "confidence": round(confidence, 2),
        "bbox": bbox,
        "image_size": {"width": img_w, "height": img_h},
        "latency_ms": round((time.perf_counter() - t0) * 1000, 1),
    }


def _validate_student_context(
    session_id: str,
    roll_number: str,
    student_lat: Optional[float],
    student_lon: Optional[float],
    student_accuracy: Optional[float],
    client_ip: str,
    device_fp: Optional[str] = None,
):
    existing = _find_existing_device_attendance(session_id, client_ip, device_fp)
    if existing:
        return {
            "ok": False,
            "response": {
                "success": False,
                "error": "Device already marked",
                "already_marked": True,
                "message": "Attendance already marked from this device",
            },
        }
    return {"ok": True}


def _persist_student_mark_sync(
    session_id: str,
    student_id: str,
    student_lat: Optional[float],
    student_lon: Optional[float],
    distance_from_classroom: Optional[float],
    location_verified: bool,
    client_ip: str,
    device_fp: Optional[str] = None,
) -> Dict[str, Any]:
    try:
        mark_row = db.execute_returning(
            """
            INSERT INTO attendance_records (
                session_id, student_id, liveness_verified, location_verified,
                student_latitude, student_longitude, distance_from_classroom,
                verification_method, ip_address, device_fingerprint
            )
            VALUES (%s, %s, TRUE, %s, %s, %s, %s, 'student_self_capture_auto', %s, %s)
            RETURNING id
            """,
            (
                session_id,
                student_id,
                location_verified,
                student_lat,
                student_lon,
                distance_from_classroom,
                client_ip,
                device_fp,
            ),
        )
        return {"ok": bool(mark_row), "already_marked": False}
    except Exception as e:
        err_str = str(e)
        if "23505" in err_str or "duplicate key" in err_str.lower() or "unique" in err_str.lower():
            return {"ok": True, "already_marked": True}
        logger.error(f"Error marking student attendance: {e}")
        return {"ok": False, "already_marked": False, "error": err_str}


async def _prepare_student_verification(
    session_id: str,
    roll_number: str,
    student_lat: Optional[float],
    student_lon: Optional[float],
    student_accuracy: Optional[float],
    client_ip: str,
    device_fp: Optional[str] = None,
):
    session = await check_session_validity(session_id)
    if not session:
        return {"ok": False, "response": {"success": False, "error": "Session not found", "face_detected": False}}
    if session.get("status") != "active":
        return {"ok": False, "response": {"success": False, "error": "Session ended", "face_detected": False}}
    if session.get("capture_mode") != "student":
        return {
            "ok": False,
            "response": {
                "success": False,
                "error": "Mode not allowed",
                "message": "This session does not allow student self-capture.",
                "face_detected": False,
            },
        }

    ip_res = await asyncio.to_thread(
        _validate_student_context,
        session_id,
        roll_number,
        student_lat,
        student_lon,
        student_accuracy,
        client_ip,
        device_fp,
    )
    if not ip_res["ok"]:
        return ip_res

    geofence_enabled = _is_geofencing_enabled(session)
    location_verified = False
    distance_from_classroom = None

    if geofence_enabled:
        teacher_lat = session.get("teacher_latitude")
        teacher_lon = session.get("teacher_longitude")
        if session.get("capture_mode") == "student" and (teacher_lat is None or teacher_lon is None):
            return {
                "ok": False,
                "response": {
                    "success": False,
                    "error": "Teacher location missing",
                    "message": "Teacher location not found for this session.",
                    "face_detected": False,
                },
            }

        if teacher_lat is not None and teacher_lon is not None:
            if student_lat is None or student_lon is None:
                return {
                    "ok": False,
                    "response": {
                        "success": False,
                        "error": "Location required",
                        "message": "Your GPS location is required for this session.",
                        "face_detected": False,
                    },
                }
            if not (-90.0 <= float(student_lat) <= 90.0) or not (-180.0 <= float(student_lon) <= 180.0):
                return {
                    "ok": False,
                    "response": {
                        "success": False,
                        "error": "Invalid coordinates",
                        "message": "Invalid GPS coordinates provided.",
                        "face_detected": False,
                    },
                }

            validation = geofencing_service.validate_location(
                classroom_lat=teacher_lat,
                classroom_lon=teacher_lon,
                student_lat=student_lat,
                student_lon=student_lon,
                radius_meters=session.get("geofence_radius", 15),
                student_accuracy=student_accuracy,
            )
            distance_from_classroom = validation["distance_meters"]
            if not validation["valid"]:
                return {
                    "ok": False,
                    "response": {
                        "success": False,
                        "error": "Location validation failed",
                        "message": validation.get("error") or f"You are {validation['distance_meters']:.1f}m away. Must be within {session.get('geofence_radius', 15)}m.",
                        "face_detected": False,
                        "distance": validation["distance_meters"],
                    },
                }
            location_verified = True

    known_embeddings = embedding_manager.get_session_embeddings(session_id)
    if known_embeddings is None:
        known_embeddings = await embedding_manager.load_session_embeddings(session_id)
        if known_embeddings is None:
            return {"ok": False, "response": {"success": False, "error": "Embeddings not loaded", "face_detected": False}}

    match = embedding_manager.get_student_by_roll(session_id, roll_number)
    if not match:
        return {
            "ok": False,
            "response": {
                "success": False,
                "error": "Student not found",
                "face_detected": False,
                "message": f"No student found with roll number {roll_number}",
            },
        }

    student_id, student_data = match
    enrolled_vec = student_data.get("normed_vec")
    if enrolled_vec is None:
        enrolled_vec = np.asarray(student_data["embedding"], dtype=np.float32).flatten()

    return {
        "ok": True,
        "student_id": student_id,
        "student_data": student_data,
        "enrolled_vec": enrolled_vec,
        "location_verified": location_verified,
        "distance_from_classroom": distance_from_classroom,
    }


@app.post("/student-recognize/{session_id}/{roll_number}")
async def student_recognize(
    session_id: str,
    roll_number: str,
    request: Request,
    response: Response,
    file: UploadFile = File(...),
    student_lat: Optional[float] = None,
    student_lon: Optional[float] = None,
    student_accuracy: Optional[float] = None,
    device_fp: Optional[str] = None,
):
    """
    Fast face recognition + passive anti-spoofing for a specific student.
    """
    if not recognizer or not detector or not embedding_manager:
        return {
            "success": False,
            "error": "Service initializing",
            "face_detected": False,
            "message": "Face recognition service is still loading. Please wait...",
        }

    try:
        client_ip = _get_client_ip(request)
        resolved_fp = _resolve_device_fp(session_id, request.headers, request.cookies, device_fp)
        prep = await _prepare_student_verification(
            session_id, roll_number, student_lat, student_lon, student_accuracy, client_ip, resolved_fp
        )
        if not prep["ok"]:
            return prep["response"]

        contents = await _read_upload_limited(file)
        result = await asyncio.to_thread(_process_student_frame_sync, contents, prep["enrolled_vec"])

        if not result.get("success"):
            if result.get("face_detected") and not result.get("liveness_verified", True):
                return result
            if result.get("face_detected") and not result.get("error"):
                result["message"] = f"Face does not match (confidence: {result.get('confidence', 0):.1f}%)"
            return result

        student_id = prep["student_id"]
        student_data = prep["student_data"]
        db_res = await asyncio.to_thread(
            _persist_student_mark_sync,
            session_id,
            student_id,
            student_lat,
            student_lon,
            prep["distance_from_classroom"],
            prep["location_verified"],
            client_ip,
            resolved_fp,
        )
        if not db_res["ok"]:
            return {
                "success": False,
                "face_detected": True,
                "face_match": True,
                "confidence": result["confidence"],
                "bbox": result["bbox"],
                "error": "Failed to mark attendance",
                "message": "Face matched but attendance recording failed",
            }

        _mark_device_attendance(session_id, resolved_fp, student_data["name"], roll_number)
        _set_device_cookie(response, session_id, resolved_fp, request=request)
        embedding_manager.mark_cached(session_id, student_id)

        return {
            "success": True,
            "face_detected": True,
            "face_match": True,
            "liveness_verified": True,
            "liveness_confidence": result.get("liveness_confidence"),
            "confidence": result["confidence"],
            "bbox": result["bbox"],
            "image_size": result.get("image_size"),
            "student_name": student_data["name"],
            "roll_number": roll_number,
            "already_marked": db_res.get("already_marked", False),
            "latency_ms": result.get("latency_ms"),
            "message": "Attendance already marked!" if db_res.get("already_marked") else "Attendance marked!",
        }
    except HTTPException:
        raise
    except Exception:
        logger.exception("Error in student recognize")
        return {"success": False, "face_detected": False, "error": "Recognition failed. Please try again."}


@app.websocket("/ws/student-recognize/{session_id}/{roll_number}")
async def ws_student_recognize(
    websocket: WebSocket,
    session_id: str,
    roll_number: str,
    student_lat: Optional[float] = None,
    student_lon: Optional[float] = None,
    student_accuracy: Optional[float] = None,
    device_fp: Optional[str] = None,
):
    await websocket.accept()
    if not recognizer or not detector or not embedding_manager:
        await websocket.send_json({
            "success": False,
            "error": "Service initializing",
            "face_detected": False,
            "message": "Face recognition service is still loading. Please wait...",
        })
        await websocket.close(code=1013)
        return

    client_ip = _extract_client_ip(
        websocket.headers,
        websocket.client.host if websocket.client else "unknown",
    )
    resolved_fp = _resolve_device_fp(session_id, websocket.headers, websocket.cookies, device_fp)

    prep = await _prepare_student_verification(
        session_id, roll_number, student_lat, student_lon, student_accuracy, client_ip, resolved_fp
    )
    if not prep["ok"]:
        await websocket.send_json(prep["response"])
        await websocket.close(code=1008)
        return

    student_id = prep["student_id"]
    student_data = prep["student_data"]
    enrolled_vec = prep["enrolled_vec"]

    try:
        while True:
            msg = await websocket.receive()
            if msg.get("type") == "websocket.disconnect":
                break
            if msg.get("text") == "ping":
                await websocket.send_text("pong")
                continue

            frame_bytes = _decode_ws_payload(msg)
            if not frame_bytes:
                continue

            result = await asyncio.to_thread(_process_student_frame_sync, frame_bytes, enrolled_vec)
            if not result.get("success"):
                if result.get("face_detected") and not result.get("error"):
                    result["message"] = f"Face does not match (confidence: {result.get('confidence', 0):.1f}%)"
                await websocket.send_json(result)
                continue

            db_res = await asyncio.to_thread(
                _persist_student_mark_sync,
                session_id,
                student_id,
                student_lat,
                student_lon,
                prep["distance_from_classroom"],
                prep["location_verified"],
                client_ip,
                resolved_fp,
            )
            if not db_res["ok"]:
                await websocket.send_json({
                    "success": False,
                    "face_detected": True,
                    "face_match": True,
                    "confidence": result["confidence"],
                    "bbox": result["bbox"],
                    "error": "Failed to mark attendance",
                    "message": "Face matched but attendance recording failed",
                })
                continue

            _mark_device_attendance(session_id, resolved_fp, student_data["name"], roll_number)
            embedding_manager.mark_cached(session_id, student_id)

            await websocket.send_json({
                "success": True,
                "face_detected": True,
                "face_match": True,
                "liveness_verified": True,
                "liveness_confidence": result.get("liveness_confidence"),
                "confidence": result["confidence"],
                "bbox": result["bbox"],
                "image_size": result.get("image_size"),
                "student_name": student_data["name"],
                "roll_number": roll_number,
                "already_marked": db_res.get("already_marked", False),
                "latency_ms": result.get("latency_ms"),
                "message": "Attendance already marked!" if db_res.get("already_marked") else "Attendance marked!",
            })
            break
    except WebSocketDisconnect:
        pass
    except Exception as e:
        logger.error(f"WebSocket /ws/student-recognize error for {session_id}: {e}")


@app.get("/sessions/{session_id}/student-link")
async def get_student_capture_link(
    session_id: str,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """
    Get the student self-capture link for a session (teacher/owner only).
    """
    try:
        session = await check_session_validity(session_id)
        _verify_session_owner(session, current_user)

        base_url = (os.environ.get("FRONTEND_URL") or "http://localhost:3000").rstrip("/")
        student_url = f"{base_url}/student-capture/{session_id}"

        return {
            "session_id": session_id,
            "capture_mode": session.get("capture_mode"),
            "student_capture_url": student_url,
            "classroom": session.get("class_name"),
            "subject": session.get("subject"),
            "status": session.get("status"),
        }

    except HTTPException:
        raise
    except Exception:
        logger.exception(f"Error getting student link for session {session_id}")
        raise HTTPException(status_code=500, detail="Failed to get student capture link.")


@app.get("/classrooms/{room_no}/location")
async def get_classroom_location(room_no: str):
    """
    Get classroom location coordinates.
    """
    try:
        classroom = db.fetch_one("SELECT * FROM classrooms WHERE room_no = %s", (room_no,))

        if not classroom:
            raise HTTPException(status_code=404, detail="Classroom not found")

        return {
            "room_no": room_no,
            "latitude": classroom.get("latitude"),
            "longitude": classroom.get("longitude"),
            "location_configured": classroom.get("latitude") is not None and classroom.get("longitude") is not None,
        }

    except HTTPException:
        raise
    except Exception:
        logger.exception(f"Error getting classroom location for {room_no}")
        raise HTTPException(status_code=500, detail="Failed to get classroom location.")


# ============================================================================
# TEACHER LOCATION MANAGEMENT
# ============================================================================

class UpdateTeacherLocationRequest(BaseModel):
    latitude: float
    longitude: float


@app.post("/sessions/{session_id}/update-teacher-location")
async def update_session_teacher_location(
    session_id: str,
    request: UpdateTeacherLocationRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """
    Update the teacher's location for a session (authenticated owner only).
    """
    try:
        _validate_coordinates(request.latitude, request.longitude)
        session = await check_session_validity(session_id)
        _verify_session_owner(session, current_user)

        if session.get("status") != "active":
            raise HTTPException(
                status_code=403,
                detail="Cannot update location for completed sessions",
            )

        if not _is_geofencing_enabled(session):
            return {
                "success": True,
                "geofence_disabled": True,
                "message": "Geofencing is disabled for this session",
            }

        now_utc = datetime.now(timezone.utc)
        updated_row = db.execute_returning(
            """
            UPDATE sessions
            SET teacher_latitude = %s,
                teacher_longitude = %s,
                location_captured_at = %s,
                use_teacher_location = TRUE
            WHERE id = %s
            RETURNING id
            """,
            (request.latitude, request.longitude, now_utc, session_id),
        )

        if not updated_row:
            raise HTTPException(status_code=500, detail="Failed to update teacher location")

        return {
            "success": True,
            "message": "Teacher location updated successfully",
            "latitude": request.latitude,
            "longitude": request.longitude,
            "updated_at": now_utc.isoformat(),
        }

    except HTTPException:
        raise
    except Exception:
        logger.exception(f"Error updating teacher location for session {session_id}")
        raise HTTPException(status_code=500, detail="Failed to update teacher location.")


@app.get("/sessions/{session_id}/geofence-info")
async def get_geofence_info(session_id: str):
    """
    Get geofence information for a session.
    """
    try:
        session = await check_session_validity(session_id)
        if not session:
            raise HTTPException(status_code=404, detail="Session not found")

        use_teacher_location = session.get("use_teacher_location", True)
        teacher_lat = session.get("teacher_latitude")
        teacher_lon = session.get("teacher_longitude")

        geofence_info = {
            "session_id": session_id,
            "radius_meters": session.get("geofence_radius", 15),
            "geofence_source": None,
            "center_latitude": None,
            "center_longitude": None,
            "location_captured_at": session.get("location_captured_at"),
            "use_teacher_location": use_teacher_location,
        }

        if use_teacher_location and teacher_lat is not None and teacher_lon is not None:
            geofence_info["geofence_source"] = "teacher"
            geofence_info["center_latitude"] = teacher_lat
            geofence_info["center_longitude"] = teacher_lon
        elif session.get("class_name"):
            classroom = db.fetch_one("SELECT * FROM classrooms WHERE room_no = %s", (session.get("class_name"),))
            if classroom and classroom.get("latitude") is not None:
                geofence_info["geofence_source"] = "classroom"
                geofence_info["center_latitude"] = classroom.get("latitude")
                geofence_info["center_longitude"] = classroom.get("longitude")

        return geofence_info

    except HTTPException:
        raise
    except Exception:
        logger.exception(f"Error getting geofence info for session {session_id}")
        raise HTTPException(status_code=500, detail="Failed to fetch geofence information.")


# ============================================================================
# TEACHER LOCATION REAL-TIME UPDATES
# ============================================================================

class TeacherLocationUpdateRequest(BaseModel):
    session_id: str
    teacher_lat: float
    teacher_lon: float


@app.post("/update-teacher-location")
async def update_teacher_location_realtime(
    request: TeacherLocationUpdateRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """
    Update teacher's real-time location for active sessions (authenticated owner only).
    """
    try:
        _validate_coordinates(request.teacher_lat, request.teacher_lon)

        session = db.fetch_one("SELECT * FROM sessions WHERE id = %s", (request.session_id,))
        _verify_session_owner(session, current_user)

        if session.get("status") != "active":
            raise HTTPException(status_code=400, detail="Cannot update location for inactive session")

        if not _is_geofencing_enabled(session):
            return {
                "success": True,
                "geofence_disabled": True,
                "message": "Geofencing is disabled for this session",
            }

        updated_row = db.execute_returning(
            """
            UPDATE sessions
            SET teacher_latitude = %s,
                teacher_longitude = %s
            WHERE id = %s
            RETURNING id
            """,
            (round(request.teacher_lat, 5), round(request.teacher_lon, 5), request.session_id),
        )

        if not updated_row:
            logger.warning(f"Update location successful but no data returned for session {request.session_id}")

        logger.info(f"Updated teacher location for session {request.session_id}")

        return {
            "success": True,
            "message": "Teacher location updated successfully",
            "teacher_latitude": request.teacher_lat,
            "teacher_longitude": request.teacher_lon,
        }

    except HTTPException:
        raise
    except Exception:
        logger.exception(f"Error updating teacher location for session {request.session_id}")
        raise HTTPException(status_code=500, detail="Failed to update teacher location.")


# ============================================================================
# ATTENDANCE TRACKING (Production: Prevent multiple submissions)
# ============================================================================

_attendance_tracking: Dict[str, Dict[str, Any]] = {}


def _normalize_ip(raw_ip: Optional[str]) -> Optional[str]:
    if not raw_ip:
        return None
    candidate = raw_ip.strip()
    try:
        return str(ipaddress.ip_address(candidate))
    except ValueError:
        return None


def _extract_client_ip(headers: Any, fallback_host: str = "unknown") -> str:
    """Resolve client IP safely, validating IP syntax and respecting TRUST_PROXY_HEADERS."""
    if TRUST_PROXY_HEADERS and headers:
        # Prefer single-hop proxy headers set by reverse proxies (CF/Fly/Render/HF), then X-Forwarded-For
        for hdr in ("x-real-ip", "cf-connecting-ip"):
            val = _normalize_ip(headers.get(hdr))
            if val:
                return val
        forwarded = headers.get("x-forwarded-for")
        if forwarded:
            parts = [p.strip() for p in forwarded.split(",") if p.strip()]
            # Use the right-most valid IP appended by our reverse proxy when multiple hops exist
            for part in reversed(parts):
                valid_ip = _normalize_ip(part)
                if valid_ip:
                    return valid_ip
    return _normalize_ip(fallback_host) or "unknown"


def _get_client_ip(request: Request) -> str:
    return _extract_client_ip(
        request.headers,
        request.client.host if request.client else "unknown",
    )


def _device_cookie_name(session_id: str) -> str:
    safe_id = "".join(ch for ch in str(session_id) if ch.isalnum() or ch in ("-", "_"))[:40]
    return f"fba_dev_{safe_id}"


def _resolve_device_fp(
    session_id: str,
    headers: Any,
    cookies: Any,
    explicit_fp: Optional[str] = None,
) -> str:
    """Resolve persistent hardware/cookie fingerprint; prefer server-signed HttpOnly cookie."""
    raw_cookie = cookies.get(_device_cookie_name(session_id)) if cookies else None
    verified_cookie = verify_cookie_value(session_id, raw_cookie)
    header_fp = headers.get("x-device-fp") if headers else None
    # Prioritize server-signed HttpOnly cookie over client-supplied query/header values
    fp = (verified_cookie or explicit_fp or header_fp or "").strip()
    if fp:
        return fp[:128]
    client_ip = _extract_client_ip(headers, "unknown")
    user_agent = headers.get("user-agent", "") if headers else ""
    return hashlib.sha256(f"{client_ip}:{user_agent}".encode("utf-8")).hexdigest()[:32]


def _set_device_cookie(
    response: Optional[Response],
    session_id: str,
    device_fp: str,
    request: Optional[Request] = None,
):
    if response is None or not device_fp:
        return
    try:
        is_https = False
        if request is not None:
            proto = (request.headers.get("x-forwarded-proto") or request.url.scheme or "").lower()
            is_https = proto == "https"
        signed_val = sign_cookie_value(session_id, device_fp)
        response.set_cookie(
            key=_device_cookie_name(session_id),
            value=signed_val,
            max_age=86400,
            httponly=True,
            samesite="none" if is_https else "lax",
            secure=is_https,
        )
    except Exception as cookie_err:
        logger.debug(f"Could not set device cookie: {cookie_err}")


def _find_existing_device_attendance(
    session_id: str,
    client_ip: str,
    device_fp: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    try:
        if device_fp:
            record = db.fetch_one(
                """
                SELECT ar.student_id, ar.created_at, s.name, s.roll_no
                FROM attendance_records ar
                LEFT JOIN students s ON s.id = ar.student_id
                WHERE ar.session_id = %s AND (ar.ip_address = %s OR ar.device_fingerprint = %s)
                LIMIT 1
                """,
                (session_id, client_ip, device_fp),
            )
        else:
            record = db.fetch_one(
                """
                SELECT ar.student_id, ar.created_at, s.name, s.roll_no
                FROM attendance_records ar
                LEFT JOIN students s ON s.id = ar.student_id
                WHERE ar.session_id = %s AND ar.ip_address = %s
                LIMIT 1
                """,
                (session_id, client_ip),
            )
        if record:
            return {
                "student_name": record.get("name") or "Unknown",
                "roll_number": record.get("roll_no") or "Unknown",
                "marked_at": record.get("created_at"),
            }
    except Exception as db_err:
        logger.debug(f"Device lookup fallback after query error: {db_err}")

    session_tracking = _attendance_tracking.get(session_id, {})
    if device_fp and device_fp in session_tracking and session_tracking[device_fp].get("marked"):
        d = session_tracking[device_fp]
        return {
            "student_name": d.get("student_name") or "Unknown",
            "roll_number": d.get("roll_number") or "Unknown",
            "marked_at": d.get("timestamp"),
        }
    return None


@app.get("/check-attendance-status/{session_id}")
async def check_attendance_status(
    session_id: str,
    request: Request,
    device_fp: Optional[str] = None,
):
    """
    Check if this device/browser has already marked attendance for this session
    via IP, persistent hardware fingerprint, or HttpOnly cookie.
    """
    try:
        session = await check_session_validity(session_id)
        if not session:
            raise HTTPException(status_code=404, detail="Session not found")

        client_ip = _get_client_ip(request)
        resolved_fp = _resolve_device_fp(session_id, request.headers, request.cookies, device_fp)
        existing = _find_existing_device_attendance(session_id, client_ip, resolved_fp)

        if existing:
            return {
                "already_marked": True,
                "student_name": existing["student_name"],
                "roll_number": existing["roll_number"],
                "marked_at": existing["marked_at"],
                "message": "Attendance already marked from this device",
            }

        return {
            "already_marked": False,
            "message": "No attendance marked yet from this device",
        }
    except HTTPException:
        raise
    except Exception:
        logger.exception(f"Error checking attendance status for session {session_id}")
        return {
            "already_marked": False,
            "error": "Unable to verify attendance status.",
        }


@app.get("/check-roll-attendance/{session_id}/{roll_number}")
async def check_roll_attendance(
    session_id: str,
    roll_number: str,
    request: Request,
    device_fp: Optional[str] = None,
):
    """
    Check if a specific roll number or this hardware device/IP has already marked attendance.
    """
    try:
        client_ip = _get_client_ip(request)
        resolved_fp = _resolve_device_fp(session_id, request.headers, request.cookies, device_fp)
        existing_dev = _find_existing_device_attendance(session_id, client_ip, resolved_fp)
        if existing_dev:
            return {
                "already_marked": True,
                "student_name": existing_dev["student_name"],
                "roll_number": existing_dev["roll_number"],
                "marked_at": existing_dev["marked_at"],
                "message": "Attendance already marked from this device",
            }

        session = await check_session_validity(session_id)
        if not session:
            raise HTTPException(status_code=404, detail="Session not found")

        student = db.fetch_one(
            """
            SELECT id, name, roll_no FROM students
            WHERE roll_no = %s AND branch ILIKE %s AND year ILIKE %s AND division ILIKE %s
            """,
            (roll_number, session.get("branch"), session.get("year"), session.get("division")),
        )

        if not student:
            return {
                "already_marked": False,
                "student_exists": False,
                "message": "Student not found",
            }

        student_id = student["id"]
        existing = db.fetch_one(
            "SELECT created_at FROM attendance_records WHERE session_id = %s AND student_id = %s",
            (session_id, student_id),
        )
        if existing:
            return {
                "already_marked": True,
                "student_name": student["name"],
                "roll_number": student["roll_no"],
                "marked_at": existing.get("created_at"),
                "message": "Attendance already marked for this roll number",
            }

        return {
            "already_marked": False,
            "student_exists": True,
            "student_name": student["name"],
            "roll_number": student["roll_no"],
            "message": "Ready to mark attendance",
        }
    except HTTPException:
        raise
    except Exception:
        logger.exception(f"Error checking roll attendance for session {session_id}")
        raise HTTPException(status_code=500, detail="Failed to check roll attendance.")


def _mark_device_attendance(session_id: str, device_id: str, student_name: str, roll_number: str):
    """Helper function to mark attendance in memory tracking"""
    if session_id not in _attendance_tracking:
        _attendance_tracking[session_id] = {}

    _attendance_tracking[session_id][device_id] = {
        "marked": True,
        "student_name": student_name,
        "roll_number": roll_number,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }

# ============================================================================
# AUTHENTICATION & FRONTEND DATA ENDPOINTS (Neon Postgres)
# ============================================================================

class SignupRequest(BaseModel):
    email: str
    password: str
    full_name: Optional[str] = ""


class LoginRequest(BaseModel):
    email: str
    password: str


class ResetPasswordRequest(BaseModel):
    email: str
    new_password: str
    current_password: Optional[str] = None
    reset_code: Optional[str] = None


class SessionCreateDirect(BaseModel):
    branch: str
    year: str
    division: str
    subject: Optional[str] = "General"
    class_name: Optional[str] = None
    start_time: Optional[str] = None
    end_time: Optional[str] = None
    teacher_latitude: Optional[float] = None
    teacher_longitude: Optional[float] = None
    geofence_radius: Optional[float] = DEFAULT_GEOFENCE_RADIUS
    use_teacher_location: Optional[bool] = True
    capture_mode: Optional[str] = "teacher"


class SessionUpdate(BaseModel):
    status: Optional[str] = None
    capture_mode: Optional[str] = None


class ManualAttendanceRequest(BaseModel):
    student_ids: List[str]


@app.post("/auth/signup")
async def signup(payload: SignupRequest, request: Request):
    client_ip = _get_client_ip(request)
    _enforce_rate_limit(f"signup:{client_ip}", max_requests=10, window_seconds=300)

    email = validate_email(payload.email)
    validate_password_strength(payload.password)
    full_name = (payload.full_name or "").strip()[:120]

    existing = db.fetch_one("SELECT id FROM users WHERE lower(email) = %s", (email,))
    if existing:
        raise HTTPException(status_code=400, detail="An account with this email already exists")

    pw_hash = hash_password(payload.password)
    user = db.execute_returning(
        """
        INSERT INTO users (email, password_hash, full_name, role)
        VALUES (%s, %s, %s, 'teacher')
        RETURNING id, email, full_name, role, created_at
        """,
        (email, pw_hash, full_name),
    )
    if not user:
        raise HTTPException(status_code=500, detail="Failed to create user")

    token = create_access_token(user)
    return {"user": user, "access_token": token}


@app.post("/auth/login")
async def login(payload: LoginRequest, request: Request):
    client_ip = _get_client_ip(request)
    email = validate_email(payload.email)
    _enforce_rate_limit(f"login:{client_ip}:{email}", max_requests=10, window_seconds=300)

    user = db.fetch_one("SELECT * FROM users WHERE lower(email) = %s", (email,))
    if not user or not user.get("password_hash"):
        raise HTTPException(status_code=401, detail="Invalid email or password")

    if not verify_password(payload.password, user["password_hash"]):
        raise HTTPException(status_code=401, detail="Invalid email or password")

    safe_user = {
        "id": user["id"],
        "email": user["email"],
        "full_name": user.get("full_name"),
        "role": user.get("role", "teacher"),
    }
    token = create_access_token(safe_user)
    return {"user": safe_user, "access_token": token}


@app.post("/auth/reset-password")
async def reset_password(
    payload: ResetPasswordRequest,
    request: Request,
    current_user: Optional[Dict[str, Any]] = Depends(get_optional_user),
):
    """
    Secure password update endpoint:
    - Authenticated users may update their own password after verifying current_password.
    - Out-of-band resets require a valid server-configured ADMIN_RESET_SECRET in reset_code.
    Unauthenticated password overwrites are strictly rejected.
    """
    client_ip = _get_client_ip(request)
    email = validate_email(payload.email)
    _enforce_rate_limit(f"reset:{client_ip}:{email}", max_requests=5, window_seconds=300)
    validate_password_strength(payload.new_password)

    user = db.fetch_one("SELECT id, email, password_hash FROM users WHERE lower(email) = %s", (email,))

    has_valid_admin_code = bool(
        ADMIN_RESET_SECRET
        and payload.reset_code
        and hmac.compare_digest(payload.reset_code.strip(), ADMIN_RESET_SECRET)
    )

    is_authenticated_owner = bool(
        current_user
        and user
        and str(current_user.get("id")) == str(user["id"])
        and payload.current_password
        and verify_password(payload.current_password, user.get("password_hash"))
    )

    if not (has_valid_admin_code or is_authenticated_owner):
        raise HTTPException(
            status_code=403,
            detail="Password reset requires either your current password while signed in or a valid administrator reset code.",
        )

    if not user:
        raise HTTPException(status_code=404, detail="No account found with this email")

    pw_hash = hash_password(payload.new_password)
    db.execute("UPDATE users SET password_hash = %s WHERE id = %s", (pw_hash, user["id"]))
    return {"success": True, "message": "Password updated successfully. You can now sign in."}


@app.get("/auth/me")
async def auth_me(current_user: Dict[str, Any] = Depends(get_current_user)):
    return {"user": current_user}


@app.get("/metadata")
async def get_metadata():
    """Fetch branches, academic_years, divisions, and subjects for session creation."""
    try:
        ensure_default_metadata_and_be_subjects(db)
        branches = db.fetch_all("SELECT name FROM branches ORDER BY name")
        years = db.fetch_all("SELECT name FROM academic_years ORDER BY name")
        divisions = db.fetch_all("SELECT name FROM divisions ORDER BY name")
        subjects = db.fetch_all("SELECT * FROM subjects ORDER BY code")
        return {
            "branches": branches,
            "academic_years": years,
            "divisions": divisions,
            "subjects": subjects,
        }
    except Exception:
        logger.exception("Error fetching metadata")
        raise HTTPException(status_code=500, detail="Failed to fetch metadata.")


@app.get("/dashboard/stats")
async def get_dashboard_stats(current_user: Dict[str, Any] = Depends(get_current_user)):
    """Fetch dashboard statistics and recent sessions for the logged-in teacher."""
    teacher_id = current_user["id"]
    try:
        sess_count = db.fetch_one(
            "SELECT COUNT(*) AS cnt FROM sessions WHERE teacher_id = %s", (teacher_id,)
        )
        att_count = db.fetch_one(
            """
            SELECT COUNT(*) AS cnt
            FROM attendance_records ar
            JOIN sessions s ON s.id = ar.session_id
            WHERE s.teacher_id = %s
            """,
            (teacher_id,),
        )
        recent = db.fetch_all(
            "SELECT * FROM sessions WHERE teacher_id = %s ORDER BY created_at DESC LIMIT 5",
            (teacher_id,),
        )
        active_cnt = sum(1 for s in recent if s.get("status") == "active")
        return {
            "totalSessions": sess_count["cnt"] if sess_count else 0,
            "totalAttendance": att_count["cnt"] if att_count else 0,
            "activeSessions": active_cnt,
            "recentSessions": recent,
        }
    except Exception:
        logger.exception("Error fetching dashboard stats")
        raise HTTPException(status_code=500, detail="Failed to fetch dashboard stats.")


@app.post("/sessions")
async def create_session_direct(
    payload: SessionCreateDirect,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Create a new attendance session from the authenticated teacher dashboard."""
    try:
        capture_mode = _validate_capture_mode(payload.capture_mode) or "teacher"
        _validate_coordinates(payload.teacher_latitude, payload.teacher_longitude)
        _validate_geofence_radius(payload.geofence_radius)

        now_utc = datetime.now(timezone.utc)
        created = db.execute_returning(
            """
            INSERT INTO sessions (
                teacher_id, branch, year, division, subject, class_name,
                start_time, end_time, status, teacher_latitude, teacher_longitude,
                location_captured_at, geofence_radius, use_teacher_location, capture_mode
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'active', %s, %s, %s, %s, %s, %s)
            RETURNING *
            """,
            (
                current_user["id"],
                payload.branch.strip(),
                payload.year.strip(),
                payload.division.strip(),
                (payload.subject or "General").strip(),
                payload.class_name,
                payload.start_time,
                payload.end_time,
                payload.teacher_latitude,
                payload.teacher_longitude,
                now_utc if payload.teacher_latitude is not None and payload.teacher_longitude is not None else None,
                payload.geofence_radius,
                payload.use_teacher_location,
                capture_mode,
            ),
        )
        if not created:
            raise HTTPException(status_code=500, detail="Failed to create session")
        return created
    except HTTPException:
        raise
    except Exception:
        logger.exception("Error creating session")
        raise HTTPException(status_code=500, detail="Failed to create session.")


@app.get("/sessions/{session_id}")
async def get_session_by_id(session_id: str):
    """Fetch a single session by ID (public fields needed for student/teacher views)."""
    session = db.fetch_one("SELECT * FROM sessions WHERE id = %s", (session_id,))
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    return session


@app.patch("/sessions/{session_id}")
async def update_session_by_id(
    session_id: str,
    payload: SessionUpdate,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Update session status or capture_mode (session owner or admin only)."""
    existing = db.fetch_one("SELECT id, teacher_id FROM sessions WHERE id = %s", (session_id,))
    _verify_session_owner(existing, current_user)

    updates = []
    params: List[Any] = []
    if payload.status is not None:
        cleaned_status = payload.status.strip().lower()
        if cleaned_status not in ("active", "completed"):
            raise HTTPException(status_code=400, detail="Invalid status. Must be 'active' or 'completed'.")
        updates.append("status = %s")
        params.append(cleaned_status)
    if payload.capture_mode is not None:
        cleaned_mode = _validate_capture_mode(payload.capture_mode)
        updates.append("capture_mode = %s")
        params.append(cleaned_mode)

    if not updates:
        raise HTTPException(status_code=400, detail="No fields to update")

    params.append(session_id)
    updated = db.execute_returning(
        f"UPDATE sessions SET {', '.join(updates)} WHERE id = %s RETURNING *",
        params,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="Session not found")

    if updated.get("status") == "completed":
        if embedding_manager:
            embedding_manager.clear_cache(session_id)
        stream_tracker.clear(session_id)

    return updated


@app.delete("/sessions/{session_id}")
async def delete_session_by_id(
    session_id: str,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Delete an attendance session and its attendance records (session owner or admin only)."""
    existing = db.fetch_one("SELECT id, teacher_id FROM sessions WHERE id = %s", (session_id,))
    _verify_session_owner(existing, current_user)

    db.execute("DELETE FROM attendance_records WHERE session_id = %s", (session_id,))
    db.execute("DELETE FROM sessions WHERE id = %s", (session_id,))
    _attendance_tracking.pop(session_id, None)
    if embedding_manager:
        embedding_manager.clear_cache(session_id)
    stream_tracker.clear(session_id)

    return {"success": True, "session_id": session_id, "message": "Session deleted"}


@app.get("/sessions/{session_id}/students")
async def get_session_students(session_id: str, include_descriptors: bool = False):
    """Fetch students belonging to a session's class without exposing raw biometric embeddings."""
    session = db.fetch_one("SELECT * FROM sessions WHERE id = %s", (session_id,))
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")

    # Never expose raw face_descriptor vectors over HTTP; return only enrollment boolean when requested
    if include_descriptors:
        students = db.fetch_all(
            """
            SELECT id, name, roll_no, (face_descriptor IS NOT NULL) AS has_face_enrolled
            FROM students
            WHERE branch ILIKE %s AND year ILIKE %s AND division ILIKE %s
            ORDER BY roll_no
            """,
            (session["branch"], session["year"], session["division"]),
        )
    else:
        students = db.fetch_all(
            """
            SELECT id, name, roll_no FROM students
            WHERE branch ILIKE %s AND year ILIKE %s AND division ILIKE %s
            ORDER BY roll_no
            """,
            (session["branch"], session["year"], session["division"]),
        )
    return {"total_count": len(students), "students": students}


@app.post("/sessions/{session_id}/attendance/manual")
async def mark_attendance_manual(
    session_id: str,
    payload: ManualAttendanceRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Manually mark attendance for a list of student IDs (session owner or admin only)."""
    session = await check_session_validity(session_id)
    _verify_session_owner(session, current_user)

    if session.get("status") != "active":
        raise HTTPException(status_code=403, detail="Cannot mark attendance for an inactive session.")

    if not payload.student_ids:
        return {"marked": 0, "already_marked": 0}

    # Restrict manual marking strictly to students belonging to this session's class
    class_students = db.fetch_all(
        """
        SELECT id FROM students
        WHERE branch ILIKE %s AND year ILIKE %s AND division ILIKE %s
        """,
        (session["branch"], session["year"], session["division"]),
    )
    allowed_ids = {str(r["id"]) for r in class_students}

    marked = 0
    already_marked = 0
    for sid in payload.student_ids:
        if str(sid) not in allowed_ids:
            continue
        row = db.execute_returning(
            """
            INSERT INTO attendance_records (session_id, student_id, verification_method)
            VALUES (%s, %s, 'manual')
            ON CONFLICT (session_id, student_id) DO NOTHING
            RETURNING id
            """,
            (session_id, sid),
        )
        if row:
            marked += 1
            if embedding_manager:
                embedding_manager.mark_cached(session_id, str(sid))
        else:
            already_marked += 1

    return {"marked": marked, "already_marked": already_marked}


@app.get("/students/lookup")
async def lookup_student(roll_no: str, branch: str, year: str, division: str):
    """Look up a single student by roll_no and class without exposing raw biometric embeddings."""
    student = db.fetch_one(
        """
        SELECT id, name, roll_no, (face_descriptor IS NOT NULL) AS has_face_enrolled
        FROM students
        WHERE roll_no = %s AND branch ILIKE %s AND year ILIKE %s AND division ILIKE %s
        """,
        (roll_no, branch, year, division),
    )
    if not student:
        raise HTTPException(status_code=404, detail="Student not found")
    return student


class StudentCreate(BaseModel):
    name: str
    roll_no: str
    branch: str
    year: str
    division: str
    batch: Optional[str] = None


class StudentUpdate(BaseModel):
    name: Optional[str] = None
    roll_no: Optional[str] = None
    branch: Optional[str] = None
    year: Optional[str] = None
    division: Optional[str] = None
    batch: Optional[str] = None


class ClassPromotionRequest(BaseModel):
    from_year: str
    to_year: str
    branch: Optional[str] = None
    division: Optional[str] = None


class BulkRollItem(BaseModel):
    student_id: str
    new_roll_no: str


class BulkRollUpdateRequest(BaseModel):
    updates: List[BulkRollItem]


class SubjectCreate(BaseModel):
    code: str
    name: str
    branch: Optional[str] = "COMPS"
    year: Optional[str] = "BE"
    semester: Optional[str] = "8"


@app.get("/students")
async def list_students(
    branch: Optional[str] = None,
    year: Optional[str] = None,
    division: Optional[str] = None,
    search: Optional[str] = None,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Teacher endpoint to query and manage students with face enrollment status."""
    conditions = []
    params = []

    if branch and branch != "all":
        conditions.append("branch ILIKE %s")
        params.append(branch)
    if year and year != "all":
        conditions.append("year ILIKE %s")
        params.append(year)
    if division and division != "all":
        conditions.append("division ILIKE %s")
        params.append(division)
    if search and search.strip():
        search_pattern = f"%{search.strip()}%"
        conditions.append("(name ILIKE %s OR roll_no ILIKE %s)")
        params.extend([search_pattern, search_pattern])

    where_clause = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    query = f"""
        SELECT id, name, roll_no, branch, year, division, batch,
               (face_descriptor IS NOT NULL) AS has_face_enrolled,
               created_at
        FROM students
        {where_clause}
        ORDER BY branch, year, division, roll_no
    """
    students = db.fetch_all(query, params if params else None)
    return {"total_count": len(students), "students": students}


@app.post("/students")
async def create_student(
    payload: StudentCreate,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Add a new student into the class database."""
    name = payload.name.strip()
    roll_no = payload.roll_no.strip()
    branch = payload.branch.strip()
    year = payload.year.strip()
    division = payload.division.strip()

    if not name or not roll_no or not branch or not year or not division:
        raise HTTPException(status_code=400, detail="Name, Roll No, Branch, Year, and Division are required.")

    # Check for duplicate roll_no within the same class
    existing = db.fetch_one(
        "SELECT id FROM students WHERE roll_no = %s AND branch ILIKE %s AND year ILIKE %s AND division ILIKE %s",
        (roll_no, branch, year, division),
    )
    if existing:
        raise HTTPException(
            status_code=409,
            detail=f"Student with roll number {roll_no} already exists in {branch} {year} Div {division}.",
        )

    new_student = db.execute_returning(
        """
        INSERT INTO students (name, roll_no, branch, year, division, batch)
        VALUES (%s, %s, %s, %s, %s, %s)
        RETURNING id, name, roll_no, branch, year, division, batch, (face_descriptor IS NOT NULL) AS has_face_enrolled, created_at
        """,
        (name, roll_no, branch, year, division, payload.batch.strip() if payload.batch else None),
    )
    if not new_student:
        raise HTTPException(status_code=500, detail="Failed to create student.")

    return {"success": True, "student": new_student}


@app.post("/students/{student_id}/photo")
async def upload_student_photo(
    student_id: str,
    file: UploadFile = File(...),
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """
    Upload a student photo, detect face, generate 512-d ArcFace embedding with TTA,
    and safely store the embedding JSON in the database.
    """
    if not recognizer or not detector:
        raise HTTPException(status_code=503, detail="Face recognition engine is still initializing.")

    student = db.fetch_one("SELECT id, name, roll_no FROM students WHERE id = %s", (student_id,))
    if not student:
        raise HTTPException(status_code=404, detail="Student not found.")

    contents = await _read_upload_limited(file)
    nparr = np.frombuffer(contents, np.uint8)
    img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
    if img is None:
        raise HTTPException(status_code=400, detail="Invalid image file format.")

    # Run detection
    bboxes, kpss = detector.detect(img, max_num=2, allow_low_thresh_fallback=True)
    if not bboxes:
        raise HTTPException(
            status_code=400,
            detail="No face detected in the photo. Please ensure good lighting and clear face visibility.",
        )
    if len(bboxes) > 1:
        raise HTTPException(
            status_code=400,
            detail="Multiple faces detected in the photo. Please upload a photo with only one student's face.",
        )

    # Extract 512-dim embedding using test-time augmentation (TTA) for enrollment quality
    embeddings = recognizer.get_embeddings(img, [bboxes[0]], [kpss[0]] if kpss else None, use_tta=True)
    if not embeddings:
        raise HTTPException(status_code=400, detail="Failed to extract facial features. Please try another photo.")

    vec = np.asarray(embeddings[0], dtype=np.float32).flatten()
    norm = float(np.linalg.norm(vec))
    if norm > 0:
        vec = vec / norm

    json_emb = json.dumps(vec.tolist())

    db.execute("UPDATE students SET face_descriptor = %s WHERE id = %s", (json_emb, student_id))

    if embedding_manager:
        # Clear active session cache so any active or future session reloads the new embedding immediately
        embedding_manager.cache.clear()
        embedding_manager.matrix_cache.clear()
        embedding_manager.roll_index.clear()
        embedding_manager.marked_cache.clear()

    return {
        "success": True,
        "message": f"Face enrolled successfully for {student['name']} (Roll: {student['roll_no']})",
        "has_face_enrolled": True,
    }


@app.delete("/students/{student_id}")
async def delete_student(
    student_id: str,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Delete a student and their attendance records."""
    existing = db.fetch_one("SELECT id, name, roll_no FROM students WHERE id = %s", (student_id,))
    if not existing:
        raise HTTPException(status_code=404, detail="Student not found.")

    db.execute("DELETE FROM students WHERE id = %s", (student_id,))

    if embedding_manager:
        embedding_manager.cache.clear()
        embedding_manager.matrix_cache.clear()
        embedding_manager.roll_index.clear()
        embedding_manager.marked_cache.clear()

    return {"success": True, "message": f"Student {existing['name']} (Roll: {existing['roll_no']}) deleted successfully."}


@app.put("/students/{student_id}")
async def update_student(
    student_id: str,
    payload: StudentUpdate,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Update student attributes such as roll number, name, division, branch, or batch."""
    student = db.fetch_one("SELECT * FROM students WHERE id = %s", (student_id,))
    if not student:
        raise HTTPException(status_code=404, detail="Student not found.")

    new_name = payload.name.strip() if payload.name is not None else student["name"]
    new_roll = payload.roll_no.strip() if payload.roll_no is not None else student["roll_no"]
    new_branch = payload.branch.strip() if payload.branch is not None else student["branch"]
    new_year = payload.year.strip() if payload.year is not None else student["year"]
    new_division = payload.division.strip() if payload.division is not None else student["division"]
    new_batch = payload.batch.strip() if payload.batch is not None else student.get("batch")

    # If roll or class parameters changed, ensure no collision with another student
    if (
        new_roll != student["roll_no"]
        or new_branch != student["branch"]
        or new_year != student["year"]
        or new_division != student["division"]
    ):
        conflict = db.fetch_one(
            """
            SELECT id FROM students
            WHERE roll_no = %s AND branch ILIKE %s AND year ILIKE %s AND division ILIKE %s AND id != %s
            """,
            (new_roll, new_branch, new_year, new_division, student_id),
        )
        if conflict:
            raise HTTPException(
                status_code=409,
                detail=f"Roll number {new_roll} is already assigned in {new_branch} {new_year} Div {new_division}.",
            )

    updated = db.execute_returning(
        """
        UPDATE students
        SET name = %s, roll_no = %s, branch = %s, year = %s, division = %s, batch = %s
        WHERE id = %s
        RETURNING id, name, roll_no, branch, year, division, batch,
                  (face_descriptor IS NOT NULL) AS has_face_enrolled, created_at
        """,
        (new_name, new_roll, new_branch, new_year, new_division, new_batch, student_id),
    )

    if embedding_manager:
        embedding_manager.cache.clear()
        embedding_manager.matrix_cache.clear()
        embedding_manager.roll_index.clear()
        embedding_manager.marked_cache.clear()

    return {"success": True, "student": updated}


@app.post("/students/promote")
async def promote_students(
    payload: ClassPromotionRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """
    Promote an entire class from one academic year to another (e.g., TE -> BE).
    Preserves all existing facial embeddings (face_descriptor) intact!
    """
    from_year = payload.from_year.strip().upper()
    to_year = payload.to_year.strip().upper()
    if not from_year or not to_year:
        raise HTTPException(status_code=400, detail="from_year and to_year are required.")

    # Ensure destination academic year exists in DB
    db.execute("INSERT INTO academic_years (name) VALUES (%s) ON CONFLICT (name) DO NOTHING", (to_year,))

    conditions = ["year ILIKE %s"]
    params = [from_year]

    if payload.branch and payload.branch != "all":
        conditions.append("branch ILIKE %s")
        params.append(payload.branch.strip())
    if payload.division and payload.division != "all":
        conditions.append("division ILIKE %s")
        params.append(payload.division.strip())

    where_clause = " AND ".join(conditions)
    count_row = db.fetch_one(f"SELECT COUNT(*) AS cnt FROM students WHERE {where_clause}", params)
    student_count = count_row["cnt"] if count_row else 0

    if student_count == 0:
        return {
            "success": True,
            "promoted_count": 0,
            "message": f"No students found in {from_year} matching the criteria.",
        }

    # Execute class promotion while preserving all biometric embeddings
    update_query = f"UPDATE students SET year = %s WHERE {where_clause}"
    update_params = [to_year] + params
    db.execute(update_query, update_params)

    if embedding_manager:
        embedding_manager.cache.clear()
        embedding_manager.matrix_cache.clear()
        embedding_manager.roll_index.clear()
        embedding_manager.marked_cache.clear()

    return {
        "success": True,
        "promoted_count": student_count,
        "from_year": from_year,
        "to_year": to_year,
        "message": f"Successfully promoted {student_count} student(s) from {from_year} to {to_year}. Face descriptors safely preserved.",
    }


@app.post("/students/bulk-roll-update")
async def bulk_roll_update(
    payload: BulkRollUpdateRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """
    Bulk update student roll numbers when new roll sheets are issued.
    Preserves facial recognition data and history.
    """
    if not payload.updates:
        raise HTTPException(status_code=400, detail="No roll updates provided.")

    updated_count = 0
    errors = []
    for item in payload.updates:
        s_id = item.student_id.strip()
        new_roll = item.new_roll_no.strip()
        if not s_id or not new_roll:
            continue
        try:
            res = db.execute("UPDATE students SET roll_no = %s WHERE id = %s", (new_roll, s_id))
            if res > 0:
                updated_count += 1
        except Exception:
            logger.exception(f"Bulk roll update failed for student {s_id}")
            errors.append(f"Student ID {s_id}: update failed")

    if embedding_manager:
        embedding_manager.cache.clear()
        embedding_manager.matrix_cache.clear()
        embedding_manager.roll_index.clear()
        embedding_manager.marked_cache.clear()

    return {
        "success": True,
        "updated_count": updated_count,
        "errors": errors if errors else None,
        "message": f"Successfully updated roll numbers for {updated_count} student(s).",
    }


@app.get("/subjects")
async def list_subjects(
    year: Optional[str] = None,
    branch: Optional[str] = None,
    semester: Optional[str] = None,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """List subjects with curriculum category tagging, ensuring BE Semester 8 subjects exist."""
    ensure_default_metadata_and_be_subjects(db)
    conditions = []
    params = []
    if year and year != "all":
        conditions.append("year ILIKE %s")
        params.append(year)
    if branch and branch != "all":
        conditions.append("branch ILIKE %s")
        params.append(branch)
    if semester and semester != "all":
        conditions.append("semester ILIKE %s")
        params.append(semester)

    where_clause = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    query = f"SELECT * FROM subjects {where_clause} ORDER BY year, semester, code"
    subjects = db.fetch_all(query, params if params else None)
    return {"total_count": len(subjects), "subjects": subjects}


@app.post("/subjects")
async def upsert_subject(
    payload: SubjectCreate,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Add or update an academic subject."""
    code = payload.code.strip().upper()
    name = payload.name.strip()
    branch = payload.branch.strip() if payload.branch else "COMPS"
    year = payload.year.strip() if payload.year else "BE"
    semester = payload.semester.strip() if payload.semester else "8"

    if not code or not name:
        raise HTTPException(status_code=400, detail="Subject code and name are required.")

    db.execute("INSERT INTO branches (name) VALUES (%s) ON CONFLICT (name) DO NOTHING", (branch,))
    db.execute("INSERT INTO academic_years (name) VALUES (%s) ON CONFLICT (name) DO NOTHING", (year,))

    subject = db.execute_returning(
        """
        INSERT INTO subjects (code, name, branch, year, semester)
        VALUES (%s, %s, %s, %s, %s)
        ON CONFLICT (code) DO UPDATE
        SET name = EXCLUDED.name, branch = EXCLUDED.branch, year = EXCLUDED.year, semester = EXCLUDED.semester
        RETURNING code, name, branch, year, semester
        """,
        (code, name, branch, year, semester),
    )
    return {"success": True, "subject": subject}


@app.delete("/subjects/{subject_code}")
async def delete_subject(
    subject_code: str,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Delete a subject from the curriculum."""
    code = subject_code.strip().upper()
    existing = db.fetch_one("SELECT code, name FROM subjects WHERE code = %s", (code,))
    if not existing:
        raise HTTPException(status_code=404, detail="Subject not found.")

    db.execute("DELETE FROM subjects WHERE code = %s", (code,))
    return {"success": True, "message": f"Subject {code} ({existing['name']}) deleted successfully."}



if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PORT", 8000))
    dev_reload = os.environ.get("DEV_RELOAD", "").strip().lower() == "true"
    uvicorn.run("main:app", host="0.0.0.0", port=port, log_level="info", reload=dev_reload)
