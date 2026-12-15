# FBA — Face-Based Attendance System: Technical & Architecture Report

**Document Version:** 4.0  
**Repository:** `saahil-007/fba-updates-and-testing`  
**Live Frontend:** `https://fba-updates.vercel.app`  
**Live Backend API:** `https://saahil007-fba-backend-updates.hf.space`

---

## Table of Contents

1. [Executive Summary](#1-executive-summary)
2. [System Architecture & Deployment Topology](#2-system-architecture--deployment-topology)
3. [Computer Vision & Real-Time Streaming Pipeline](#3-computer-vision--real-time-streaming-pipeline)
4. [AI Pan-Sweep Blind-Spot Coach](#4-ai-pan-sweep-blind-spot-coach)
5. [Liveness, Anti-Proxy & Geospatial Verification](#5-liveness-anti-proxy--geospatial-verification)
6. [Security, Privacy & RBAC Architecture](#6-security-privacy--rbac-architecture)
7. [API Specification (REST & WebSockets)](#7-api-specification-rest--websockets)
8. [Database Schema & Indexing Strategy](#8-database-schema--indexing-strategy)
9. [Testing, Verification & CI/CD](#9-testing-verification--cicd)
10. [Known Engineering Constraints & Future Scope](#10-known-engineering-constraints--future-scope)

---

## 1. Executive Summary

**FBA (Face-Based Attendance)** is a full-stack web application that automates classroom attendance using real-time multi-face biometric recognition, passive anti-spoofing, tri-layer anti-proxy controls, and optional GPS geofencing—running entirely on commodity smartphones and laptops via standard web browsers.

### Core Engineering Goals
- **Classroom-Scale Speed**: Mark an entire lecture hall in a single camera sweep using WebSocket binary frame streaming, client-side quality gating, and `StreamFaceTracker` skip caching.
- **Actionable Teacher Feedback**: Eliminate missed back-row or motion-blurred students via the **AI Pan-Sweep Blind-Spot Coach**, which maps classroom coverage across a 3×2 spatial grid and recommends real-time corrective actions.
- **Anti-Proxy & Anti-Spoof Integrity**: Prevent photo/video replay attacks and friend-submitted proxy check-ins using fail-closed **MiniFASNet-v2** liveness, IP uniqueness, HMAC-signed `HttpOnly` cookies, and browser hardware fingerprinting.
- **Privacy by Design**: Store only `512-d` mathematical face embeddings (`float32` L2-normalized vectors) in PostgreSQL; raw student photographs are never persisted to disk or database storage.
- **Zero-Cost / Low-Footprint Cloud Operation**: Run the complete ONNX inference pipeline on CPU inside a rootless Hugging Face Spaces Docker container (`PORT=7860`), paired with Vercel for the React SPA and Neon Serverless PostgreSQL.

---

## 2. System Architecture & Deployment Topology

### 2.1 High-Level Component Diagram

```mermaid
flowchart LR
    subgraph Browser["Client Browser (Vercel · React 18 · Vite 8 · TS)"]
        TeacherUI["Teacher Scanner<br/>(CameraRecognition.tsx)"]
        CoachEngine["Pan-Sweep Coach<br/>(panCoach.ts)"]
        StudentUI["Student Self-Capture<br/>(StudentCapture.tsx)"]
        AdminUI["Management Hub<br/>(ManageStudents.tsx)"]
        StreamLib["Frame Gate & Encoder<br/>(faceStream.ts)"]
        FP["Device Fingerprint<br/>(deviceFingerprint.ts)"]
        ApiClient["REST Client<br/>(api.ts · In-Memory JWT)"]
    end

    subgraph Server["FastAPI Backend (HF Spaces Docker · Gunicorn/Uvicorn · Python 3.11)"]
        GW["HTTP/WS Gateway (main.py)<br/>CORS · Security Headers · Rate Limiter"]
        AuthMod["Auth Module (auth.py)<br/>PBKDF2-600k · PyJWT · HMAC"]
        Det["SCRFD det_10g (ONNX)"]
        Rec["ArcFace w600k_r50 (ONNX)"]
        Anti["MiniFASNet-v2 (ONNX)"]
        Track["StreamFaceTracker +<br/>Crop Quality Diagnostics"]
        Geo["Geofencing (Haversine)"]
        RAM["In-Memory Session Cache"]
    end

    subgraph Cloud["Managed Data & Artifacts"]
        Neon[("Neon PostgreSQL<br/>(psycopg3 Pool)")]
        HFHub["Hugging Face Hub<br/>(ONNX Weights)"]
    end

    TeacherUI --> StreamLib
    TeacherUI <--> CoachEngine
    StudentUI --> StreamLib
    StudentUI --> FP
    AdminUI --> ApiClient

    StreamLib <-->|"WSS Binary Frames / REST"| GW
    ApiClient <-->|"HTTPS JSON + Bearer JWT"| GW
    GW --> AuthMod
    GW --> Det --> Track --> Rec
    GW --> Anti
    GW --> Geo
    Rec <--> RAM
    GW <--> Neon
    RAM <--> Neon
    Det -.-> HFHub
    Rec -.-> HFHub
    Anti -.-> HFHub
```

### 2.2 Runtime Stack

| Subsystem | Technology & Configuration |
|---|---|
| **Frontend SPA** | React `18.3`, TypeScript `5.8`, Vite `8.4`, Tailwind CSS `3.4`, React Router `7.18`, TanStack Query `5.83`, Radix UI, Lucide, Recharts |
| **Backend Server** | FastAPI + Gunicorn (`--workers 1 --worker-class uvicorn.workers.UvicornWorker --timeout 120`) on Python `3.11-slim` |
| **Inference Runtime** | `onnxruntime` (CPUExecutionProvider by default, CUDA auto-selected if present; `enable_cpu_mem_arena=False`, `ORT_SEQUENTIAL`, `intra_op_num_threads=ONNX_THREADS`) |
| **Database Driver** | `psycopg[binary,pool]` (`ConnectionPool` with `sslmode=require`, keepalives, and Google DoH DNS fallback in `backend/db.py`) |
| **Production Hosting** | Frontend on Vercel (`fba-updates.vercel.app`), Backend on Hugging Face Spaces (`saahil007-fba-backend-updates.hf.space`), Database on Neon Postgres |

---

## 3. Computer Vision & Real-Time Streaming Pipeline

### 3.1 Models & Inference Specifications

| Stage | Model | Source Repo | Input Spec | Output & Threshold |
|---|---|---|---|---|
| **Face Detection** | SCRFD (`det_10g.onnx`) | `public-data/insightface` | Adaptive square input (`320×320`, `512×512`, or `640×640`), stride-32 aligned | Bounding boxes + 5 facial landmarks (eyes, nose, mouth corners) |
| **Face Recognition** | ArcFace ResNet-50 (`w600k_r50.onnx`) | `public-data/insightface` | `112×112` similarity-aligned RGB face crop | `512-d` L2-normalized embedding; cosine match threshold `0.45` (`RECOGNITION_THRESHOLD`) |
| **Passive Anti-Spoof** | MiniFASNet-v2 (`minifasnet_v2.onnx`) | `garciafido/minifasnet-v2-anti-spoofing-onnx` | `2.7×` context-scaled crop resized to `80×80` raw BGR float32 `[0, 255]` NCHW | 3-class softmax (`index 1` = live); live threshold `0.50` (`ANTISPOOF_THRESHOLD`) |

All models are downloaded asynchronously in a background task during server boot (`startup_event`), allowing `/health` to respond immediately without triggering container startup timeouts.

### 3.2 Adaptive Scan Profiles & RAM-Aware Capping

To support both close-up individual checks and deep 60-student lecture halls without overflowing container memory, FBA pairs three frontend capture presets (`frontend/src/lib/faceStream.ts`) with backend SCRFD profiles (`backend/services/stream_tracker.py`):

| Preset | UI Label | Client `maxDim` | Min Interval / Heartbeat | Backend SCRFD Input | Max Faces / Frame | Best Use Case |
|---|---|---|---|---|---|---|
| `single` | Close-Up | `480 px` | `140 ms` / `850 ms` | `320×320` | `25` | 1–5 nearby students, fastest turnaround |
| `sweep` *(default)* | Class Pan | `960 px` | `55 ms` / `420 ms` | `512×512` | `50` | Standard classroom left-to-right pan |
| `deep` | Deep Room | `1152 px` | `80 ms` / `480 ms` | `640×640` | `65` | Distant rear benches (`face_px < 34`) |

At startup, `_resolve_max_det_size()` reads container memory limits (cgroup v2 `/sys/fs/cgroup/memory.max` or `/proc/meminfo`) and optionally `MAX_DET_INPUT_SIZE` to cap SCRFD input size safely on constrained hosts.

### 3.3 Client-Side Pre-Dispatch Frame Gate (`faceStream.ts`)

Before encoding or uploading a video frame, the browser downscales the frame into a reusable `64×48` grayscale thumbnail canvas and runs three `<0.5 ms` checks:

1. **Rate Limiter**: Enforces preset `minIntervalMs` (e.g., `55 ms` in `Class Pan`).
2. **Luminance Check**: Rejects near-black frames (`meanLuma < 16`).
3. **Laplacian Variance & Motion Diff**: Computes 4-neighbor discrete Laplacian variance and mean absolute pixel difference against the previous sent thumbnail. Blurry (`laplacianVar < minSharpness`) or static (`motionScore < minMotion`) frames are skipped unless `heartbeatIntervalMs` has elapsed.

Passing frames are encoded preferentially as **WebP** (fallback **JPEG** at `quality=0.80–0.82`) and dispatched as raw binary frames over WebSocket with single-flight backpressure (only one frame in flight at a time to eliminate queue lag).

### 3.4 Server-Side StreamFaceTracker & Vectorized Matching

```mermaid
sequenceDiagram
    participant Cam as Teacher Browser
    participant WS as FastAPI WS (/ws/recognize/{id})
    participant Det as SCRFD det_10g
    participant Trk as StreamFaceTracker
    participant Rec as ArcFace w600k_r50
    participant DB as Neon PostgreSQL

    Cam->>WS: Binary WebP/JPEG Frame + mode header
    WS->>Det: Detect faces & 5-pt landmarks (320/512/640)
    Det-->>WS: bboxes[], kpss[]
    WS->>Trk: match_tracked(norm_bboxes, 12x12 patches)
    Trk-->>WS: Instant hits for already-marked faces (skip ArcFace)
    loop Only Unmatched / Unmarked Faces
        WS->>Rec: Align 112x112 & extract 512-d vector
        Rec-->>WS: Normalized embedding e
        WS->>WS: Cosine matrix dot product (E @ e) >= 0.45
    end
    WS->>DB: INSERT attendance_records ON CONFLICT DO NOTHING
    WS->>Trk: update_tracks(newly & already matched)
    WS->>WS: analyze_face_crop_quality + build_pan_coach_summary
    WS-->>Cam: JSON {detections[], quality, pan_coach, newly_marked}
```

- **StreamFaceTracker** (`backend/services/stream_tracker.py`):
  - Extracts a `12×12` mean-centered, L2-normalized grayscale patch per detected face.
  - Matches against tracks of **already-marked** students using spatial gating (`|Δcy| <= 0.14`, `|Δcx| <= 0.35`, width ratio `0.65–1.55`) and patch cosine similarity `>= 0.91`.
  - Enforces strict short lifetimes (`idle_ttl_sec = 1.2s`, `max_carry_sec = 2.2s`, `max_tracks_per_session = 80`) so stale tracks expire rapidly during room movement.
  - **Safety Guarantee**: Unmarked or previously unmatched faces are never cached as misses—they always execute full ArcFace ResNet-50 verification.
- **Instant Photo Enrollment with TTA** (`POST /students/{student_id}/photo`):
  - Decodes uploaded image in memory (capped at `10 MB`), detects primary face with SCRFD, extracts embeddings from both the aligned face and its horizontal mirror (`cv2.flip`), averages and L2-normalizes the resulting `512-d` vector, saves it to `students.face_descriptor`, and immediately clears active session RAM caches (`session_cache`).

---

## 4. AI Pan-Sweep Blind-Spot Coach

A common real-world failure in classroom camera attendance is silent misses: the teacher finishes panning and assumes everyone was scanned, while back-row students or motion-blurred faces never locked in. The **AI Pan-Sweep Blind-Spot Coach** closes this feedback loop in real time.

### 4.1 Backend Per-Face Diagnostics (`stream_tracker.py`)
For every detected face, `analyze_face_crop_quality()` runs in `<0.3 ms/face`:
1. **3×2 Spatial Sector Classification (`classify_classroom_sector`)**:
   - Horizontal column from normalized center `cx`: `left` (`< 0.35`), `center` (`0.35–0.65`), `right` (`> 0.65`).
   - Depth row from normalized `cy` and box height `h`: `back` (`cy < 0.48` or `h < 0.105`), else `front`.
2. **Failure Root-Cause Classification**:
   - `matched`: Face matched a student in the session roster.
   - `too_small`: `min(face_w, face_h) < 34 px` (student is too far for current SCRFD resolution).
   - `blurry`: Laplacian variance on `48×48` normalized grayscale crop `< 42.0` (panning too fast or out of focus).
   - `low_light`: Mean grayscale crop brightness `< 45.0` (heavy shadow or backlight glare).
   - `near_match`: Cosine similarity within `[threshold - 0.12, threshold)` (slight pose angle; holding steady for 1 second usually locks in).
   - `unmatched`: Clear face not matching the loaded class roster.

`build_pan_coach_summary()` aggregates all detections per frame into a structured `pan_coach` payload containing the 6 sector counters, the active `hotspot_sector`, `primary_issue`, `recommended_action`, and `suggest_deep_mode` boolean.

### 4.2 Frontend Stateful Coaching HUD (`panCoach.ts` & `CameraRecognition.tsx`)
- Maintains rolling sector coverage state (`PanCoachState`) across the entire pan session, tracking unique locked student IDs per sector (`lockedCount`) and decaying transient unmatched issues (`ISSUE_TTL_MS = 6500 ms`) once resolved.
- Handles **front-camera mirroring** cleanly: left/right sector hints flip automatically when `mirrorX` is active so directional cues always match the teacher's perspective.
- Includes a **client-side fallback synthesizer** if connected to an older backend response without `pan_coach`.
- Renders three synchronized UI surfaces in `CameraRecognition.tsx`:
  1. **Live Coaching Banner**: Directional icon (`left`, `right`, `hold`, `deep_mode`, `sweep`, `done`) + concise instruction + one-tap **Switch to Deep Room** button when distant back-row faces are detected.
  2. **Per-Face Canvas Callouts**: Dashed amber/rose bounding boxes with concise labels (`Blurry · hold 1s`, `Too far`, `Low light`, `Hold 1s`, `Unmatched`).
  3. **Collapsible 3×2 Coverage Heatmap**: Visual grid of `Back-Left` through `Front-Right` showing locked counts, hotspot pulsing, and a **Reset** action.

---

## 5. Liveness, Anti-Proxy & Geospatial Verification

### 5.1 Fail-Closed Passive Liveness (`liveness_detector.py`)
In Student Self-Capture (`v2`), every verification must pass liveness before attendance is committed:
- **Primary Engine**: `AntiSpoofDetector` runs `minifasnet_v2.onnx` on a `2.7×` expanded bounding box resized to `80×80` BGR float32. The softmax probability at index `1` must meet `ANTISPOOF_THRESHOLD` (`0.50`).
- **Fail-Closed Policy**: If MiniFASNet-v2 is unavailable, `quick_liveness_check` evaluates ROI Laplacian sharpness (`> 40.0`) and HSV saturation variance (`> 8.0`). Any exception or failed check returns `is_live=False` and blocks attendance rather than failing open.

### 5.2 Tri-Layer Anti-Proxy Defense
Student Self-Capture (`v2`) enforces three independent anti-proxy barriers per session:

1. **Layer 1 — Proxy-Aware IP Lock (Database Enforced)**:
   - `attendance_records` enforces `CONSTRAINT unique_session_ip UNIQUE(session_id, ip_address)`.
   - Client IP extraction respects `X-Forwarded-For` only when `TRUST_PROXY_HEADERS=true` (preventing client-side IP header spoofing on untrusted networks).
2. **Layer 2 — Cryptographically Signed Device Cookie**:
   - Upon marking attendance, the backend issues an `HttpOnly; Secure; SameSite=None` cookie signed via HMAC-SHA256 (`sign_cookie_value` / `verify_cookie_value` in `auth.py`) binding the device to `{session_id}:{roll_no}`.
   - Tampered cookies are rejected and treated as invalid.
3. **Layer 3 — Browser Hardware Fingerprint (`deviceFingerprint.ts`)**:
   - Generates a deterministic SHA-256 hash combining Canvas 2D rendering signatures, WebGL renderer/vendor strings, audio context signals, screen metrics, and timezone/hardware concurrency.
   - Tracked per session on the backend alongside IP and cookie checks; violations redirect to `NiceTry.tsx`.

### 5.3 Optional Dynamic GPS Geofencing (`geofencing.py`)
- Uses the **Haversine formula** (`R = 6,371,000 m`) to compute surface distance between the student's browser coordinates and either:
  - **Teacher's Live Location** (default when `use_teacher_location = true`, refreshed periodically via `useTeacherLocation.ts` -> `POST /sessions/{id}/update-teacher-location`), or
  - **Fixed Classroom Coordinates** (`classrooms.latitude`, `classrooms.longitude`).
- Configurable radius per session (`geofence_radius`, default `10 m` in schema / customizable per session), with distance and `location_verified` recorded on `attendance_records`.

---

## 6. Security, Privacy & RBAC Architecture

All security controls below are actively implemented in the current codebase:

| Control Area | Implementation |
|---|---|
| **Password Storage** | **PBKDF2-HMAC-SHA256** with `600,000` iterations and per-user random salt (`backend/auth.py`), with backward-compatible verification for legacy `100,000`-iteration hashes. Enforces password policy (`>= 8` chars, uppercase letter, digit) and email format validation on signup and reset. |
| **JWT & Secret Management** | PyJWT (`HS256`), default `JWT_EXPIRY_HOURS = 24`. No hardcoded fallback secret: if `JWT_SECRET` is missing, an ephemeral `secrets.token_hex(32)` key is generated at runtime with a startup warning. |
| **Client Token Storage** | JWTs and user objects are kept exclusively in **JavaScript module memory** (`frontend/src/lib/api.ts`), and legacy `localStorage` keys are actively purged on initialization—mitigating XSS token theft. |
| **RBAC & Session Ownership** | All teacher endpoints require `Depends(get_current_user)`. Session mutations, exports, cache controls, manual attendance edits, and location updates verify `_verify_session_owner` (session creator or `role == "admin"`). Administrative maintenance routes (`/admin/db-cleanup`, `/retry-init`) enforce `require_admin`. |
| **Locked-Down Password Reset** | `POST /auth/reset-password` requires either (a) authenticated owner supplying valid `current_password`, or (b) valid `ADMIN_RESET_SECRET` verified with constant-time `hmac.compare_digest`. |
| **Rate Limiting & Payload Caps** | In-memory sliding-window rate limiter on `/auth/*` endpoints; `MAX_UPLOAD_BYTES` (`10 MB`) enforced across both multipart uploads and WebSocket binary/base64 payloads. |
| **CORS & Security Headers** | Explicit `ALLOWED_ORIGINS` list—never pairs wildcard `*` with `allow_credentials=True`. Middleware appends `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy`. |
| **Data Minimization** | Raw `face_descriptor` vectors are stripped from `/sessions/{session_id}/students` responses; raw student photos are never persisted. |
| **SQL & Export Injection Defense** | Parameterized queries throughout `psycopg`, `psycopg.sql.SQL` + `psycopg.sql.Identifier` for admin DDL, and `_sanitize_csv_cell()` neutralizing spreadsheet formula prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`) + safe export filenames. |
| **Network & DNS Hardening** | `backend/db.py` validates hostnames via strict regex before Google DoH resolution, passes `params=` safely, and validates `ipaddress.IPv4Address`. |
| **CI/CD & Dependency Hygiene** | `.github/workflows/sync_to_hf.yml` runs with `permissions: contents: read` and passes `HF_TOKEN` via HTTP `extraheader` (never embedded in git remote URLs). Frontend passes `npm audit` with **0 vulnerabilities**. |

---

## 7. API Specification (REST & WebSockets)

### 7.1 Authentication & System Health

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/` | Public | Service info banner |
| `GET` | `/health` | Public | Live server status, DB readiness, and ONNX model load state |
| `GET` | `/config` | Public | Non-sensitive runtime configuration (thresholds, limits) |
| `POST` | `/auth/signup` | Public (Rate-limited) | Register teacher account with strong-password validation |
| `POST` | `/auth/login` | Public (Rate-limited) | Authenticate and receive 24h JWT + user profile |
| `POST` | `/auth/reset-password` | Owner or Admin Secret | Reset password using `current_password` or `ADMIN_RESET_SECRET` |
| `GET` | `/auth/me` | Bearer JWT | Return authenticated user profile |
| `POST` | `/admin/db-cleanup` | Admin JWT | Administrative database maintenance |
| `POST` | `/retry-init` | Admin JWT | Retry background ONNX model initialization |

### 7.2 Sessions, Teacher Scanning & Exports

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/metadata` | Public | Branches, academic years, divisions, classrooms, subjects |
| `GET` | `/dashboard/stats` | Bearer JWT | Teacher dashboard KPI metrics |
| `POST` | `/create-session` / `POST /sessions` | Bearer JWT | Create an attendance session (`teacher` or `student` mode) |
| `GET` | `/sessions` | Bearer JWT | List teacher's sessions (admins see all) |
| `GET` | `/sessions/{session_id}` | Public/Session | Fetch session details |
| `PATCH` | `/sessions/{session_id}` | Owner/Admin JWT | Update session status/signature/metadata |
| `DELETE` | `/sessions/{session_id}` | Owner/Admin JWT | Delete session and cascade attendance records |
| `POST` | `/load-session-embeddings/{session_id}` | Owner/Admin JWT | Preload class `512-d` embeddings into RAM cache |
| `POST` | `/clear-session-cache/{session_id}` | Owner/Admin JWT | Flush session RAM cache & `StreamFaceTracker` state |
| `POST` | `/recognize/{session_id}` | Owner/Admin JWT | Single-frame teacher multi-face recognition + `pan_coach` |
| `WS` | `/ws/recognize/{session_id}` | Token Query/Header | Real-time binary WebSocket teacher pan-sweep stream |
| `GET` | `/sessions/{session_id}/students` | Owner/Admin JWT | Class roster for session (without raw `face_descriptor`) |
| `GET` | `/sessions/{session_id}/attendance` | Owner/Admin JWT | Attendance records for session |
| `POST` | `/sessions/{session_id}/attendance/manual` | Owner/Admin JWT | Manual teacher override (mark/unmark student) |
| `GET` | `/sessions/{session_id}/export/{format}` | Owner/Admin JWT | Export sanitized `csv`, `xlsx`, or `pdf` attendance report |

### 7.3 Student Self-Capture, Anti-Proxy & Geofencing

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/sessions/{session_id}/student-link` | Owner/Admin JWT | Generate shareable student self-capture link |
| `GET` | `/sessions/{session_id}/check-access` | Public + Cookie/IP | Pre-flight check for session status and anti-proxy locks |
| `GET` | `/sessions/{session_id}/geofence-info` | Public | Active geofence radius and target coordinates |
| `POST` | `/validate-location` | Public | Haversine geofence check for student GPS coordinates |
| `POST` | `/sessions/{session_id}/update-teacher-location` | Owner/Admin JWT | Update teacher's live GPS anchor for session |
| `POST` | `/update-teacher-location` | Owner/Admin JWT | Legacy alias for teacher live GPS sync |
| `GET` | `/classrooms/{room_no}/location` | Public | Fixed GPS coordinates for a classroom |
| `POST` | `/student-self-capture/{session_id}` | Public (Capture Mode=`student`) | Complete REST student self-capture (ArcFace + MiniFASNet + Anti-Proxy + GPS) |
| `POST` | `/student-recognize/{session_id}/{roll_number}` | Public (Capture Mode=`student`) | Single-frame REST verification for student roll number |
| `WS` | `/ws/student-recognize/{session_id}/{roll_number}` | Public (Capture Mode=`student`) | Real-time WebSocket verification stream for student self-capture |
| `GET` | `/check-attendance-status/{session_id}` | Public | Check attendance status by IP/cookie/device |
| `GET` | `/check-roll-attendance/{session_id}/{roll_number}` | Public | Check if specific roll number is already marked |

### 7.4 Student & Subject Management

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/students/lookup` | Public | Roll-number lookup for Student Self-Capture UI |
| `GET` | `/students` | Bearer JWT | List/filter students |
| `POST` | `/students` | Bearer JWT | Create student record |
| `PUT` | `/students/{student_id}` | Bearer JWT | Update student profile |
| `DELETE` | `/students/{student_id}` | Bearer JWT | Delete student record |
| `POST` | `/students/{student_id}/photo` | Bearer JWT | Upload photo -> instant SCRFD + ArcFace TTA `512-d` embedding -> cache flush |
| `POST` | `/students/promote` | Bearer JWT | Bulk academic year promotion |
| `POST` | `/students/bulk-roll-update` | Bearer JWT | Bulk roll number reassignment |
| `GET` / `POST` / `DELETE` | `/subjects` (`/subjects/{code}`) | Bearer JWT (Write) | Manage curriculum subjects |

---

## 8. Database Schema & Indexing Strategy

The PostgreSQL schema is defined in [`neon_schema.sql`](./neon_schema.sql) and uses `pgcrypto` UUID primary keys (`gen_random_uuid()`).

### 8.1 Entity-Relationship Diagram

```mermaid
erDiagram
    users ||--o{ sessions : "creates (teacher_id)"
    branches ||--o{ subjects : "contains"
    academic_years ||--o{ subjects : "categorizes"
    sessions ||--o{ attendance_records : "logs (CASCADE)"
    students ||--o{ attendance_records : "present in (CASCADE)"

    users {
        uuid id PK
        text email UK
        text password_hash
        text full_name
        text role
        timestamptz created_at
    }

    classrooms {
        text room_no PK
        decimal latitude
        decimal longitude
    }

    subjects {
        text code PK
        text name
        text branch FK
        text year FK
        text semester
    }

    sessions {
        uuid id PK
        uuid teacher_id FK
        text branch
        text year
        text class_name
        text division
        text subject
        text status
        text capture_mode
        double geofence_radius
        numeric teacher_latitude
        numeric teacher_longitude
        boolean use_teacher_location
        timestamptz created_at
    }

    students {
        uuid id PK
        text name
        text roll_no
        text branch
        text year
        text division
        text batch
        text face_descriptor
        timestamptz created_at
    }

    attendance_records {
        uuid id PK
        uuid session_id FK
        uuid student_id FK
        boolean liveness_verified
        boolean location_verified
        decimal student_latitude
        decimal student_longitude
        decimal distance_from_classroom
        text verification_method
        text ip_address
        timestamptz timestamp
    }
```

### 8.2 Key Integrity Constraints & Indexes
- **Deduplication & Anti-Proxy Constraints**:
  - `unique_session_student`: `UNIQUE(session_id, student_id)` prevents duplicate student marks.
  - `unique_session_ip`: `UNIQUE(session_id, ip_address)` enforces single-device IP uniqueness per session.
  - `check_teacher_latitude` / `check_teacher_longitude`: Bounds GPS coordinates to `[-90, 90]` and `[-180, 180]`.
- **Performance Indexes**:
  - Composite indexes `idx_students_class(branch, year, division)` for fast session embedding preloading and `idx_attendance_ip_session(session_id, ip_address)` for `O(log N)` anti-proxy verification.
  - Dedicated indexes on `users(email)`, `sessions(teacher_id)`, `sessions(status)`, `sessions(capture_mode)`, `students(roll_no)`, and `attendance_records(session_id, student_id)`.

---

## 9. Testing, Verification & CI/CD

### 9.1 Automated Test Suites

| Suite | Runner | Coverage |
|---|---|---|
| `frontend/src/lib/panCoach.test.ts` | Vitest (`npm --prefix frontend test`) | 3×2 sector classification, hotspot prioritization, mirror-aware directional cues, Deep Room recommendation, issue expiry & reset behavior |
| `tests/faceStream.test.ts` | Node (`node:test`) | Client frame gating (rate limit, dark, blurry, static, heartbeat), upload downscaling, `object-cover` bbox projection, WS URL builder |
| `tests/deviceFingerprint.test.ts` | Node (`node:test`) | Deterministic fingerprint hashing and fallback safety |
| `tests/test_stream_tracker.py` | Python `unittest` | `StreamFaceTracker` patch matching, spatial bounds, TTL expiry, and unmarked-face bypass guarantees |

### 9.2 Containerization & Continuous Deployment
- **Backend Container (`backend/Dockerfile`)**:
  - Base: `python:3.11-slim` with minimal OpenCV runtime shared libraries (`libgl1`, `libglib2.0-0`, `libsm6`, `libxext6`, `libxrender1`, `libxcb1`).
  - Runs as non-root `appuser` (`UID 1000`) inside an isolated virtual environment, listening on `${PORT:-7860}`.
- **GitHub Actions (`.github/workflows/sync_to_hf.yml`)**:
  - Triggers automatically on pushes to `main` modifying `backend/**`.
  - Runs `git subtree split --prefix backend -b hf-sync` and force-pushes to the Hugging Face Space repository via `http.https://huggingface.co/.extraheader`, keeping `HF_TOKEN` masked and absent from git URLs.
- **Frontend Deployment (Vercel)**:
  - Builds the Vite TypeScript bundle (`npm run build`) with `VITE_API_URL` targeting the live HF Space backend.

---

## 10. Known Engineering Constraints & Future Scope

### 10.1 Current Engineering Constraints
- **Shared Campus NAT Wi-Fi**: Because `unique_session_ip` keys on public IP when behind a single campus NAT gateway, students on shared Wi-Fi may collide if all share one egress IP; teachers can resolve legitimate edge cases via manual override in **Session Details**, or students can switch to mobile data.
- **Indoor GPS Drift**: Smartphone GPS accuracy inside concrete lecture halls can drift `10–30 m`, which is why geofencing is configurable per session and supplemented by the planned ultrasonic room proof below.
- **In-Memory Session Caches**: The backend runs as a single Gunicorn worker (`--workers 1`) so in-memory `session_cache`, `StreamFaceTracker`, and auth rate-limiter state stay coherent; horizontal multi-worker scaling would move these caches to Redis.

### 10.2 Future Scope Roadmap

1. **Ultrasonic Acoustic Room Handshake (18–20 kHz)** *(Primary Next Milestone)*
   - Teacher's device emits a rotating, HMAC-signed inaudible acoustic chirp (`18–20 kHz` FSK/OFDM via Web Audio API) inside the classroom.
   - Student devices decode the acoustic token over `AnalyserNode` FFT during self-capture and submit it with their face frame—cryptographically proving physical presence in the exact room even when indoor GPS drifts or is spoofed.
2. **Photonic Screen-Sync Liveness**
   - Flash a subtle, randomized screen-color sequence during student capture and verify synchronized low-frequency RGB specular shifts across the face ROI to defeat virtual-camera and deepfake replay attacks.
3. **Revocable BioHashing**
   - Project `512-d` ArcFace embeddings through a per-institution salted orthogonal transform so stored templates are non-invertible and revocable.
4. **Two-Pulse Anti-Bunk Confirmation**
   - Optional randomized mid-lecture 10-second verification pulse to distinguish full-lecture attendance from early walkouts.
5. **Offline Classroom Vault**
   - IndexedDB-backed offline capture queue allowing teachers to run scans during campus Wi-Fi outages and auto-sync signed attendance batches upon reconnection.