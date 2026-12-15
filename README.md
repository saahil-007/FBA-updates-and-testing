# FBA — Face-Based Attendance System

<div align="center">

[![Live Frontend](https://img.shields.io/badge/Live_App-Vercel-000000?style=for-the-badge&logo=vercel&logoColor=white)](https://fba-updates.vercel.app)
[![Live Backend](https://img.shields.io/badge/Live_API-Hugging_Face_Spaces-FFD21E?style=for-the-badge&logo=huggingface&logoColor=black)](https://saahil007-fba-backend-updates.hf.space/health)
[![Architecture Diagram](https://img.shields.io/badge/Interactive-Architecture_Diagram-6366F1?style=for-the-badge)](https://gitdiagram.com/saahil-007/fba-updates-and-testing)
[![License: MIT](https://img.shields.io/badge/License-MIT-22C55E?style=for-the-badge)](LICENSE)

[![React](https://img.shields.io/badge/React_18-20232A?style=flat-square&logo=react&logoColor=61DAFB)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite_8-646CFF?style=flat-square&logo=vite&logoColor=white)](https://vitejs.dev/)
[![FastAPI](https://img.shields.io/badge/FastAPI-009688?style=flat-square&logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![ONNX Runtime](https://img.shields.io/badge/ONNX_Runtime-005CED?style=flat-square&logo=onnx&logoColor=white)](https://onnxruntime.ai/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL_(Neon)-4169E1?style=flat-square&logo=postgresql&logoColor=white)](https://neon.tech/)

**Real-time, anti-spoofing, multi-face classroom attendance powered by InsightFace ONNX models, WebSocket streaming, AI Pan-Sweep blind-spot coaching, and tri-layer anti-proxy protection.**

[Live Demo](https://fba-updates.vercel.app) · [API Health](https://saahil007-fba-backend-updates.hf.space/health) · [Technical Report](./Technical_Report.md)

</div>

---

## Table of Contents

- [Overview](#overview)
- [Key Features](#key-features)
- [System Architecture](#system-architecture)
- [Tech Stack](#tech-stack)
- [Project Structure](#project-structure)
- [How It Works](#how-it-works)
- [Quick Start (Local Development)](#quick-start-local-development)
- [Environment Variables](#environment-variables)
- [Production Deployment](#production-deployment)
- [Security & Privacy Architecture](#security--privacy-architecture)
- [Testing & Verification](#testing--verification)
- [Future Scope & Roadmap](#future-scope--roadmap)
- [Troubleshooting](#troubleshooting)
- [License](#license)

---

## Overview

**FBA (Face-Based Attendance)** replaces manual roll calls and proxy-prone attendance sheets with a fast, browser-based biometric platform built for real lecture halls. It runs entirely on standard smartphones and laptops—no proprietary biometric hardware required.

The system supports **two complementary attendance workflows**:

1. **Teacher Pan-Sweep Mode (`v1`)**: The teacher pans a single phone or laptop camera across the classroom. Faces are detected and matched over persistent binary WebSockets, with an **AI Pan-Sweep Blind-Spot Coach** guiding the teacher to any blurry, shadowed, or distant back-row faces in real time.
2. **Student Self-Capture Mode (`v2`)**: The teacher shares a session link (e.g., via WhatsApp). Students verify their own face from their phone with fail-closed **MiniFASNet-v2 passive liveness**, **tri-layer anti-proxy device locking**, and optional **GPS geofencing**.

---

## Key Features

| Capability | Implementation Details |
|---|---|
| **AI Pan-Sweep Blind-Spot Coach** | Real-time 3×2 classroom sector coverage map (`back/front` × `left/center/right`) with per-face diagnostics (`blurry`, `too_small`, `low_light`, `near_match`, `unmatched`), directional HUD guidance, and one-tap **Deep Room** upgrade when rear benches are too small. |
| **Adaptive Multi-Face Recognition** | InsightFace **SCRFD (`det_10g`)** detector + **ArcFace ResNet-50 (`w600k_r50`)** 512-d L2-normalized embeddings with cosine similarity matrix matching across 3 presets: **Close-Up (`320px`)**, **Class Pan (`512px`)**, and **Deep Room (`640px`)**. |
| **Low-Latency WebSocket Streaming** | Client-side `<0.5 ms` frame gating (Laplacian sharpness, luminance, motion diff) + WebP/JPEG binary WebSockets (`/ws/recognize/{session_id}` & `/ws/student-recognize/{session_id}/{roll_number}`) with automatic REST fallback. |
| **Stream Face Tracker** | `StreamFaceTracker` tracks already-marked faces across consecutive pan frames using lightweight 12×12 normalized grayscale patches (`cosine >= 0.91`), skipping redundant ArcFace ResNet-50 runs while guaranteeing full verification for every unmarked student. |
| **Passive Anti-Spoofing (Liveness)** | **MiniFASNet-v2** ONNX model (`2.7×` context crop, `80×80` input) blocks printed photos and phone-screen replays in ~15–25 ms on CPU, enforcing fail-closed behavior during student self-capture. |
| **Tri-Layer Anti-Proxy Lock** | Combines **(1)** proxy-aware IP uniqueness (`UNIQUE(session_id, ip_address)`), **(2)** HMAC-SHA256 signed `HttpOnly; SameSite=None; Secure` device cookie, and **(3)** SHA-256 Canvas/WebGL/Audio hardware fingerprint. |
| **Optional Dynamic GPS Geofencing** | Haversine distance validation against either the teacher's live GPS coordinates (auto-refreshed during active sessions) or stored classroom coordinates. |
| **Instant Browser Photo Enrollment** | Upload or update any student photo directly in **Management Hub (`ManageStudents.tsx`)**—the backend generates a 512-d embedding with horizontal-flip TTA, stores only the vector in PostgreSQL (no raw photo saved), and flushes active RAM caches immediately. |
| **Hardened Auth & RBAC** | PBKDF2-HMAC-SHA256 (`600,000` iterations), PyJWT (`24h` expiry), memory-only client token storage, session ownership validation, auth rate limiting, Admin Reset Code password recovery, and sanitized CSV/Excel/PDF exports. |

---

## System Architecture

> Interactive repo graph: [View on GitDiagram](https://gitdiagram.com/saahil-007/fba-updates-and-testing)

```mermaid
flowchart TB
    subgraph Client["Frontend SPA (React 18 · TypeScript · Vite 8 · Tailwind CSS)"]
        direction LR
        UI["Teacher & Student Pages<br/>(Dashboard · CameraRecognition · StudentCapture · ManageStudents)"]
        Stream["Client Stream Engine<br/>(faceStream.ts · panCoach.ts · deviceFingerprint.ts)"]
        API["API & Auth Client<br/>(api.ts · In-Memory JWT)"]
    end

    subgraph Backend["Backend Server (FastAPI · Gunicorn/Uvicorn · Docker on HF Spaces)"]
        direction TB
        Router["REST & WebSocket Router (main.py)<br/>RBAC · Rate Limits · Security Headers · 10 MB Caps"]
        Auth["Auth & Crypto (auth.py)<br/>PBKDF2-600k · PyJWT · HMAC Cookies"]

        subgraph CV["Real-Time Biometric Pipeline (ONNX Runtime CPU)"]
            SCRFD["SCRFD det_10g<br/>(320 / 512 / 640 Adaptive)"]
            Tracker["StreamFaceTracker &<br/>Pan-Sweep Diagnostics"]
            ArcFace["ArcFace w600k_r50<br/>(512-d L2 + Cosine Matrix)"]
            Liveness["MiniFASNet-v2<br/>(Passive Anti-Spoof)"]
        end

        Geo["Geofencing Service<br/>(Haversine Validation)"]
        Cache["Session RAM Cache<br/>(Embeddings & Marked IDs)"]
    end

    subgraph Data["Persistence & Model Hosting"]
        Neon[("Neon PostgreSQL<br/>(psycopg3 Pool · SSL/DoH)")]
        HF["Hugging Face Hub<br/>(ONNX Model Weights)"]
    end

    UI --> Stream
    UI --> API
    Stream <-->|"Binary WebSocket (WebP/JPEG)<br/>or Multipart REST Fallback"| Router
    API <-->|"HTTPS JSON + Bearer JWT"| Router
    Router --> Auth
    Router --> SCRFD --> Tracker --> ArcFace
    Router --> Liveness
    Router --> Geo
    ArcFace <--> Cache
    Router <--> Neon
    Cache <--> Neon
    CV -.->|"Background Startup Download"| HF
```

---

## Tech Stack

| Layer | Technologies |
|---|---|
| **Frontend** | React 18, TypeScript, Vite 8, Tailwind CSS, Radix UI primitives, React Router 7, TanStack Query, Lucide Icons, Recharts, Vitest |
| **Backend** | Python 3.11, FastAPI, Gunicorn + Uvicorn workers, WebSockets, Pydantic, OpenCV (`opencv-python-headless`), NumPy, Pandas, OpenPyXL, FPDF |
| **AI / Computer Vision** | ONNX Runtime, InsightFace SCRFD (`det_10g.onnx`), ArcFace ResNet-50 (`w600k_r50.onnx`), Silent-Face-Anti-Spoofing (`minifasnet_v2.onnx`) |
| **Database** | PostgreSQL (Neon Serverless) via `psycopg[binary,pool]` with Google DoH DNS resilience |
| **Deployment & CI/CD** | Vercel (Frontend), Hugging Face Spaces Docker Container (Backend, port `7860`), GitHub Actions (`sync_to_hf.yml`) |

---

## Project Structure

```text
.
├── .env.example                       # Complete environment variable template (no secrets)
├── .github/workflows/sync_to_hf.yml   # Subtree CI/CD sync from backend/ to HF Spaces
├── neon_schema.sql                    # PostgreSQL schema, constraints, and indexes
├── README.md                          # Project overview and operational guide
├── Technical_Report.md                # Full engineering & architecture documentation
├── backend/
│   ├── Dockerfile                     # Python 3.11-slim rootless container (UID 1000, port 7860)
│   ├── main.py                        # FastAPI app, REST & WebSocket endpoints, RBAC, exports
│   ├── auth.py                        # PBKDF2-600k hashing, PyJWT, HMAC cookie signing
│   ├── db.py                          # psycopg3 connection pool, SSL & DoH DNS fallback
│   ├── app.py                         # HF Spaces / ASGI entrypoint wrapper
│   ├── requirements.txt               # Backend Python dependencies
│   ├── config/
│   │   └── logging_config.py          # Structured application logging
│   └── services/
│       ├── face_detector.py           # SCRFD ONNX multi-scale face & 5-point landmark detector
│       ├── face_recognizer.py         # ArcFace ResNet-50 512-d embedding extractor & TTA
│       ├── liveness_detector.py       # MiniFASNet-v2 ONNX anti-spoof + texture fallback
│       ├── stream_tracker.py          # StreamFaceTracker + Pan-Sweep sector & quality diagnostics
│       ├── embeddings_updation.py     # Embedding extraction utilities
│       └── geofencing.py              # Haversine classroom/teacher GPS validation
├── frontend/
│   ├── package.json                   # Frontend dependencies & scripts (0 npm audit CVEs)
│   ├── vite.config.ts                 # Vite 8 config (port 3000)
│   ├── vitest.config.ts               # Vitest unit test runner config
│   └── src/
│       ├── App.tsx                    # Routes and session restoration
│       ├── config.ts                  # API base URL configuration
│       ├── hooks/
│       │   └── useTeacherLocation.ts  # Live teacher GPS watcher & sync hook
│       ├── lib/
│       │   ├── api.ts                 # Typed REST client & memory-only JWT auth store
│       │   ├── faceStream.ts          # Client frame gating, scan presets, bbox projection
│       │   ├── panCoach.ts            # 3x2 AI Pan-Sweep Blind-Spot Coach state machine
│       │   ├── panCoach.test.ts       # Unit tests for Pan-Sweep Coach
│       │   ├── deviceFingerprint.ts   # SHA-256 Canvas/WebGL/Audio browser fingerprint
│       │   ├── geofence.ts            # Client geolocation & distance helpers
│       │   └── classroomValidation.ts # Classroom metadata validation helpers
│       └── pages/
│           ├── TeacherDashboard.tsx   # Live stats, quick actions, active sessions
│           ├── NewAttendance.tsx      # Session creation (Teacher Pan or Student Self-Capture)
│           ├── CameraRecognition.tsx  # Live teacher pan scanner + Pan-Sweep Coach HUD
│           ├── StudentCapture.tsx     # Student self-capture flow (roll lookup + liveness + GPS)
│           ├── AttendanceSession.tsx  # Live session monitor & shareable student link
│           ├── SessionDetails.tsx     # Attendance roster, manual overrides, CSV/XLSX/PDF export
│           ├── TeacherPastSessions.tsx# Historical session browser
│           ├── ManageStudents.tsx     # Student CRUD, instant photo embedding enrollment, bulk promotion
│           ├── StudentListView.tsx    # Filtered student directory
│           ├── Login.tsx / Signup.tsx # Hardened auth & Admin Reset Code password recovery
│           └── NiceTry.tsx            # Anti-proxy rejection screen
└── tests/
    ├── test_stream_tracker.py         # Python unit tests for StreamFaceTracker
    ├── faceStream.test.ts             # Node test suite for frame gating & bbox projection
    └── deviceFingerprint.test.ts      # Node test suite for fingerprinting helpers
```

---

## How It Works

### 1. Teacher Pan-Sweep Mode (`v1`) + AI Pan-Sweep Blind-Spot Coach
1. Teacher creates a session in **New Attendance** and opens **Camera Recognition**.
2. `POST /load-session-embeddings/{session_id}` preloads the class's `512-d` vectors into an in-memory NumPy matrix (`float32`).
3. The browser captures frames, runs a `<0.5 ms` `64×48` grayscale quality/motion check (`faceStream.ts`), and streams WebP/JPEG blobs over `/ws/recognize/{session_id}` (with automatic fallback to `POST /recognize/{session_id}`).
4. On the server:
   - **SCRFD (`det_10g`)** detects faces and 5-point landmarks using the active scan profile (`standard=320`, `sweep=512`, `deep=640`).
   - **StreamFaceTracker** checks if a face matches an already-marked student via a fast `12×12` patch (`cosine >= 0.91`), skipping redundant ResNet-50 work.
   - All unmarked faces run **ArcFace (`w600k_r50`)** -> L2-normalized `512-d` vector -> vectorized dot-product against the class matrix (`threshold = 0.45`).
   - `analyze_face_crop_quality` + `build_pan_coach_summary` classify every detection into one of 6 classroom sectors (`back/front` × `left/center/right`) and diagnose unmatched faces (`too_small`, `blurry`, `low_light`, `near_match`, `unmatched`).
5. The frontend `panCoach.ts` state machine renders:
   - Live bounding boxes (green for marked, dashed amber/rose diagnostic badges for unmatched faces).
   - A live directional coaching banner (e.g., *"2 distant faces in back-left — switch to Deep Room"* with a one-tap **Deep Room** toggle).
   - A collapsible **3×2 Classroom Coverage Map** tracking locked faces and unresolved blind spots per sector.

### 2. Student Self-Capture Mode (`v2`)
1. Teacher creates a session in **Student Self-Capture** mode (with optional GPS geofence radius) and shares the link `/student-capture/{session_id}`.
2. Student enters their roll number (`GET /students/lookup`).
3. If geofencing is enabled, coordinates are validated against the teacher's live position or classroom coordinates (`POST /validate-location`).
4. The browser streams live frames to `/ws/student-recognize/{session_id}/{roll_number}` (or `POST /student-self-capture/{session_id}`).
5. The backend verifies:
   - **Identity**: ArcFace `512-d` cosine similarity `>= 0.45` against the enrolled student's vector.
   - **Liveness (Fail-Closed)**: `MiniFASNet-v2` live probability `>= 0.50` (blocks photos and screen replays).
   - **Anti-Proxy Lock**: IP uniqueness in Postgres, HMAC-signed `HttpOnly` cookie, and SHA-256 hardware fingerprint.
6. Upon passing all checks, attendance is recorded atomically and the device is locked for that session.

### 3. Instant Student Photo Enrollment
1. In **Management Hub (`ManageStudents.tsx`)**, upload or replace a student's photo (`POST /students/{student_id}/photo`, max `10 MB`).
2. The backend decodes the image in RAM, detects the primary face with **SCRFD**, extracts a `512-d` **ArcFace** embedding using **horizontal-flip Test-Time Augmentation (TTA)** (averaging normal + mirrored embeddings and re-normalizing), and stores only the JSON vector in `students.face_descriptor`.
3. Active session RAM caches are immediately cleared so the updated embedding takes effect on the very next scan—no server restart required.

---

## Quick Start (Local Development)

### Prerequisites
- **Node.js** `>= 20` and **npm**
- **Python** `3.11+`
- A **Neon PostgreSQL** database (or local PostgreSQL 15+ instance)

### 1. Clone & Configure Environment
```bash
git clone https://github.com/saahil-007/fba-updates-and-testing.git
cd fba-updates-and-testing
cp .env.example backend/.env
```
Edit `backend/.env` with your PostgreSQL `DATABASE_URL` and a strong random `JWT_SECRET` (at least 32 characters).

### 2. Initialize PostgreSQL Schema
Run `neon_schema.sql` against your Neon or local PostgreSQL database:
```bash
psql "$DATABASE_URL" -f neon_schema.sql
```

### 3. Start the Backend API
```bash
cd backend
python -m venv venv
# Linux / macOS:
source venv/bin/activate
# Windows:
# venv\Scripts\activate

pip install -r requirements.txt
uvicorn main:app --reload --host 0.0.0.0 --port 8000
```
On first startup, the backend downloads the ONNX models (`det_10g.onnx`, `w600k_r50.onnx`, `minifasnet_v2.onnx`) in the background from Hugging Face Hub. Check readiness at `http://localhost:8000/health`.

### 4. Start the Frontend App
```bash
cd frontend
npm install
# Create frontend/.env pointing to your local backend:
echo "VITE_API_URL=http://localhost:8000" > .env
npm run dev
```
Open `http://localhost:3000`, create a teacher account via **Sign Up**, add students and enroll face photos in **Management Hub**, and start your first attendance session.

---

## Environment Variables

See [`.env.example`](./.env.example) for the complete template.

| Variable | Scope | Default / Example | Description |
|---|---|---|---|
| `DATABASE_URL` | Backend | `postgresql://...` | Primary Neon PostgreSQL connection string (SSL required). |
| `DATABASE_URL_POOLED` | Backend | `postgresql://...` | Optional Neon pooled connection string (preferred when set). |
| `JWT_SECRET` | Backend | *(required in prod)* | Secret key for signing JWTs and HMAC device cookies. Falls back to an ephemeral random secret with a warning if unset. |
| `JWT_EXPIRY_HOURS` | Backend | `24` | Lifetime of issued teacher JWT access tokens in hours. |
| `ADMIN_RESET_SECRET` | Backend | *(optional)* | Server-side secret enabling admin-authorized password resets via `/auth/reset-password`. |
| `ALLOWED_ORIGINS` | Backend | `https://fba-updates.vercel.app,...` | Comma-separated CORS origins allowed to send credentials. |
| `FRONTEND_URL` | Backend | `https://fba-updates.vercel.app` | Base URL used when generating shareable student self-capture links. |
| `TRUST_PROXY_HEADERS` | Backend | `false` | Set `true` behind trusted reverse proxies (e.g., HF Spaces) so `X-Forwarded-For` is honored for anti-proxy IP locking. |
| `HF_REPO` | Backend | `public-data/insightface` | Hugging Face repo hosting SCRFD and ArcFace ONNX weights. |
| `DET_MODEL_FILE` | Backend | `models/buffalo_l/det_10g.onnx` | Path inside `HF_REPO` for the SCRFD face detector model. |
| `REC_MODEL_FILE` | Backend | `models/buffalo_l/w600k_r50.onnx` | Path inside `HF_REPO` for the ArcFace recognition model. |
| `ANTISPOOF_REPO` | Backend | `garciafido/minifasnet-v2-anti-spoofing-onnx` | Hugging Face repo hosting the passive anti-spoofing ONNX model. |
| `ANTISPOOF_MODEL_FILE` | Backend | `minifasnet_v2.onnx` | Filename of the MiniFASNet-v2 ONNX model. |
| `ANTISPOOF_THRESHOLD` | Backend | `0.50` | Minimum MiniFASNet-v2 live probability required to pass liveness. |
| `RECOGNITION_THRESHOLD` | Backend | `0.45` | Minimum cosine similarity required to match a 512-d ArcFace embedding. |
| `MAX_UPLOAD_BYTES` | Backend | `10485760` (10 MB) | Maximum allowed size for image uploads and WebSocket binary frames. |
| `MAX_DET_INPUT_SIZE` | Backend | *(auto-scaled by RAM)* | Optional cap on SCRFD input resolution (`320`, `512`, or `640`). |
| `ONNX_THREADS` | Backend | `1` | Intra-op thread count for ONNX Runtime CPU sessions. |
| `VITE_API_URL` | Frontend | `https://saahil007-fba-backend-updates.hf.space` | Backend base URL used by REST calls and converted to `wss://` for WebSockets. |

---

## Production Deployment

The live deployment runs on three free/serverless tiers:

1. **Database — Neon PostgreSQL**:
   - Create a Neon project and execute `neon_schema.sql`.
   - Copy both the direct (`DATABASE_URL`) and pooled (`DATABASE_URL_POOLED`) connection strings.

2. **Backend — Hugging Face Spaces (Docker)**:
   - Live Space: `https://saahil007-fba-backend-updates.hf.space`
   - Uses `backend/Dockerfile` (`python:3.11-slim`, rootless `UID 1000`, Gunicorn + Uvicorn worker on port `7860`).
   - Automated CI/CD via [`.github/workflows/sync_to_hf.yml`](./.github/workflows/sync_to_hf.yml): every push to `main` touching `backend/**` splits the `backend/` subtree and pushes it to the Space using HTTP Basic `extraheader` authentication (so `HF_TOKEN` is never embedded in URLs or logs).
   - Configure `DATABASE_URL`, `DATABASE_URL_POOLED`, `JWT_SECRET`, `ADMIN_RESET_SECRET`, `ALLOWED_ORIGINS`, `FRONTEND_URL`, and `TRUST_PROXY_HEADERS=true` in Space Secrets/Variables.

3. **Frontend — Vercel**:
   - Live URL: `https://fba-updates.vercel.app`
   - Root Directory: `frontend`
   - Build Command: `npm run build` | Output Directory: `dist`
   - Environment Variable: `VITE_API_URL=https://saahil007-fba-backend-updates.hf.space`

---

## Security & Privacy Architecture

- **Zero Raw Photo Storage**: Student enrollment photos are processed strictly in RAM to compute a `512-d` float vector; raw facial images are never written to disk or stored in PostgreSQL.
- **Password & Token Hardening**: Passwords use **PBKDF2-HMAC-SHA256 with 600,000 iterations** (with automatic verification compatibility for legacy 100k hashes). JWTs expire after `24h` and are held strictly in **JavaScript module memory** (not `localStorage`), eliminating XSS token exfiltration.
- **Strict RBAC & Session Ownership**: Protected routes enforce `Depends(get_current_user)` and `_verify_session_owner` (or `role == "admin"`), preventing teachers from modifying, exporting, or deleting another teacher's sessions.
- **Locked-Down Password Recovery**: `/auth/reset-password` requires either authenticated ownership + `current_password` or a valid `ADMIN_RESET_SECRET` verified with constant-time `hmac.compare_digest`.
- **Anti-Abuse & Payload Controls**: Sliding-window rate limiting on `/auth/*`, `10 MB` cap on file uploads and WebSocket frames, strict CORS (never pairing `*` with `allow_credentials=True`), and security response headers (`X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`).
- **Safe Exports & Queries**: Parameterized `psycopg` queries everywhere, `psycopg.sql.Identifier` for administrative SQL, and CSV formula-injection sanitization (`=`, `+`, `-`, `@` prefix neutralization) across attendance exports.
- **Clean Dependency Tree**: Frontend audited with `npm audit` -> **0 known vulnerabilities**.

---

## Testing & Verification

```bash
# 1. Frontend unit tests (Vitest — AI Pan-Sweep Coach state machine)
npm --prefix frontend test

# 2. Frontend TypeScript build & ESLint check
npm --prefix frontend run build
npm --prefix frontend run lint

# 3. Frontend security audit
npm --prefix frontend audit

# 4. Node utility test suites (frame gating & device fingerprinting)
node --experimental-strip-types --test tests/faceStream.test.ts tests/deviceFingerprint.test.ts

# 5. Backend syntax & StreamFaceTracker unit tests
python3 -m py_compile backend/main.py backend/auth.py backend/db.py backend/services/*.py
python3 -m unittest tests/test_stream_tracker.py
```

---

## Future Scope & Roadmap

- [ ] **Ultrasonic Acoustic Room Handshake (18–20 kHz)** *(Next Milestone)*: Teacher's laptop/phone broadcasts a rotating, session-signed inaudible acoustic token over Web Audio API; student phones verify room presence via microphone FFT—stopping GPS spoofing and remote proxy links even indoors where GPS drifts.
- [ ] **Photonic Screen-Sync Liveness**: Brief controlled screen-tint flash during student self-capture that verifies synchronized facial specular reflection against deepfake/virtual-camera injection.
- [ ] **Revocable BioHashing**: Per-institution salted random-projection templates so stored biometric vectors can be rotated or revoked if ever compromised.
- [ ] **Two-Pulse Anti-Bunk Confirmation**: Optional randomized mid-lecture 10-second verification pulse to prevent mark-and-leave attendance.
- [ ] **Offline Classroom Vault**: IndexedDB-backed offline capture queue that syncs signed attendance batches once campus Wi-Fi recovers.

---

## Troubleshooting

| Issue | Likely Cause | Fix |
|---|---|---|
| Backend `/health` shows models loading | Cold start on HF Spaces downloading ONNX weights (~180 MB) | Wait ~20–40 seconds on cold start; poll `/health` until `models_loaded: true`. |
| `401 Unauthorized` after page reload | Tokens are stored in JS memory only (by design for XSS protection) | Sign in again via `/login`. |
| Distant back-row students fail to match | Face bounding box `< 34 px` in `Class Pan` mode | Tap the Pan-Sweep Coach's **Switch to Deep Room** button (`640px` SCRFD) or step slightly closer. |
| Student blocked with "Device already used" | Same phone/browser or shared NAT IP already submitted attendance for this session | Expected anti-proxy behavior; teacher can verify and use manual override in **Session Details** if legitimate. |
| CORS error during local development | Local origin not listed in `ALLOWED_ORIGINS` | Add `http://localhost:3000` to `ALLOWED_ORIGINS` in `backend/.env` and restart Uvicorn. |

---

## License

This project is licensed under the **MIT License**.