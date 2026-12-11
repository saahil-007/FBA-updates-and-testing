# 🎓 Face-Based Attendance (FBA) System

<p align="center">
  <img src="https://img.shields.io/badge/FastAPI-009688?style=for-the-badge&logo=fastapi&logoColor=white" alt="FastAPI">
  <img src="https://img.shields.io/badge/React-61DAFB?style=for-the-badge&logo=react&logoColor=black" alt="React">
  <img src="https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/Neon-00E599?style=for-the-badge&logo=postgresql&logoColor=black" alt="Neon Postgres">
  <img src="https://img.shields.io/badge/Tailwind-06B6D4?style=for-the-badge&logo=tailwindcss&logoColor=white" alt="Tailwind CSS">
  <img src="https://img.shields.io/badge/Python-3776AB?style=for-the-badge&logo=python&logoColor=white" alt="Python">
</p>

<p align="center">
  <b>Seamless attendance tracking powered by AI facial recognition technology.</b>
</p>

<p align="center">
  <a href="#-key-features">Features</a> •
  <a href="#%EF%B8%8F-system-architecture-diagram">Architecture</a> •
  <a href="#-unique-innovations-built-in">Innovations</a> •
  <a href="#-whats-next-to-come-roadmap">Roadmap</a> •
  <a href="#-quick-start-guide">Quick Start</a> •
  <a href="#-production-deployment">Deployment</a> •
  <a href="#-troubleshooting">Troubleshooting</a>
</p>

---

## 🌟 Key Features

| Feature | Description |
|---------|-------------|
| 🎯 **AI-Powered Recognition** | InsightFace (`buffalo_l`: SCRFD `det_10g` + ArcFace `w600k_r50`) 512-d facial recognition |
| 🎥 **10–30s Continuous Class Pan** | Real-time binary WebSocket streaming (`Class Pan`, `Deep Room`, `Close-Up`) with rear-camera default |
| ⚡ **~120–200ms Smart Frame Loop** | Pre-encode client sharpness/luma/motion gating + server `StreamFaceTracker` skip for marked faces |
| 🛡️ **Passive Anti-Spoofing** | `MiniFASNet-V2` ONNX + ROI texture liveness checks reject photos and phone-screen replays |
| 🔐 **Tri-Layer Anti-Proxy Device Lock** | Combines IP check + `HttpOnly` cookie (`fba_dev_*`) + SHA-256 Canvas/WebGL hardware fingerprint |
| 📍 **Optional Dynamic Geofencing** | Teacher-anchored 6-decimal GPS radius (`geofencing.py`) or one-tap **GPS Off** indoor mode |
| 📅 **Active & Past Sessions Manager** | Filter `All / Active / Completed`, live attendance counts, scan/copy link, end, or delete sessions |
| 📱 **Thumb-Friendly Mobile Nav** | 5-slot mobile navigation bar with centered circular `+` launcher (`Dashboard · Students · + · Sessions · Subjects`) |
| 📊 **Real-time Analytics & Exports** | Live attendance counters, manual `Remaining (N)` fallback drawer, and instant CSV/PDF exports |
| 🌐 **Neon Postgres & Cloud-Ready** | Serverless PostgreSQL (`neon_schema.sql`), JWT auth, Railway backend & Vercel frontend |

---

## 🏗️ System Architecture Diagram

[![Architecture diagram](https://gitdiagram.com/diagram-badge.svg)](https://gitdiagram.com/saahil-007/fba-updates-and-testing?utm_source=readme&utm_medium=badge)  
> **Interactive Diagram**: [View live on GitDiagram — `saahil-007/FBA-updates-and-testing`](https://gitdiagram.com/saahil-007/fba-updates-and-testing) (every node links directly to its source file on GitHub).

```mermaid
flowchart TD

subgraph group_teacher_frontend["Teacher Frontend"]
  node_app_shell["App Routing<br/>[App.tsx]"]
  node_auth_ui["Login Signup<br/>[Login.tsx]"]
  node_teacher_dashboard["Teacher Dashboard"]
  node_new_attendance["New Attendance<br/>[NewAttendance.tsx]"]
  node_attendance_session["Attendance Session"]
  node_manage_students["Manage Students<br/>[ManageStudents.tsx]"]
  node_student_list_view["Student List View"]
  node_session_details["Session Details Reports<br/>[SessionDetails.tsx]"]
  node_past_sessions["Past Sessions"]
end

subgraph group_capture_frontend["Live Capture Frontend"]
  node_camera_recognition["Camera Recognition"]
  node_student_capture["Student Self Capture<br/>[StudentCapture.tsx]"]
  node_face_stream["Face Stream Client<br/>[faceStream.ts]"]
  node_teacher_location["Teacher Location Hook"]
  node_api_client["API Client<br/>[api.ts]"]
end

subgraph group_backend_api["Backend API"]
  node_backend_main["FastAPI Backend<br/>[main.py]"]
  node_auth_service["JWT Authentication<br/>[auth.py]"]
  node_geofencing_service["Backend Geofencing<br/>[geofencing.py]"]
end

subgraph group_recognition_pipeline["Recognition Pipeline"]
  node_face_detector["Face Detector<br/>[face_detector.py]"]
  node_face_recognizer["Face Recognizer<br/>[face_recognizer.py]"]
  node_embeddings_manager["Embeddings Cache"]
  node_liveness_detector["Liveness Detector"]
  node_stream_tracker["Stream Tracker<br/>[stream_tracker.py]"]
end

subgraph group_data_layer["Data Layer"]
  node_database[("Database Access<br/>[db.py]")]
end

node_teacher(("Teacher"))
node_student(("Student"))
node_neon_postgres[("Neon Postgres")]

node_teacher -.->|"opens teacher app"| node_app_shell
node_student -.->|"self captures face"| node_student_capture
node_app_shell -->|"routes to"| node_auth_ui
node_app_shell -->|"routes to"| node_teacher_dashboard
node_app_shell -->|"routes to"| node_new_attendance
node_app_shell -->|"routes to"| node_attendance_session
node_app_shell -->|"routes to"| node_camera_recognition
node_app_shell -->|"routes to"| node_student_capture
node_app_shell -->|"routes to"| node_past_sessions
node_app_shell -->|"routes to"| node_session_details
node_app_shell -->|"routes to"| node_manage_students
node_app_shell -->|"routes to"| node_student_list_view
node_attendance_session -->|"calls via"| node_api_client
node_session_details -->|"calls via"| node_api_client
node_api_client -.->|"requests backend"| node_backend_main
node_teacher_location -->|"posts location"| node_backend_main
node_camera_recognition -.->|"streams frames via"| node_face_stream
node_student_capture -.->|"streams frames via"| node_face_stream
node_backend_main -->|"authenticates with"| node_auth_service
node_backend_main -->|"accesses via"| node_database
node_backend_main -->|"detects faces with"| node_face_detector
node_backend_main -->|"recognizes faces with"| node_face_recognizer
node_backend_main -->|"loads embeddings via"| node_embeddings_manager
node_backend_main -->|"validates location with"| node_geofencing_service
node_backend_main -->|"checks liveness with"| node_liveness_detector
node_backend_main -->|"tracks faces with"| node_stream_tracker
node_embeddings_manager -->|"reads descriptors from"| node_database
node_database -->|"queries via pool"| node_neon_postgres

click node_app_shell "https://github.com/saahil-007/fba-updates-and-testing/blob/main/frontend/src/App.tsx"
click node_auth_ui "https://github.com/saahil-007/fba-updates-and-testing/blob/main/frontend/src/pages/Login.tsx"
click node_teacher_dashboard "https://github.com/saahil-007/fba-updates-and-testing/blob/main/frontend/src/pages/TeacherDashboard.tsx"
click node_new_attendance "https://github.com/saahil-007/fba-updates-and-testing/blob/main/frontend/src/pages/NewAttendance.tsx"
click node_attendance_session "https://github.com/saahil-007/fba-updates-and-testing/blob/main/frontend/src/pages/AttendanceSession.tsx"
click node_manage_students "https://github.com/saahil-007/fba-updates-and-testing/blob/main/frontend/src/pages/ManageStudents.tsx"
click node_student_list_view "https://github.com/saahil-007/fba-updates-and-testing/blob/main/frontend/src/pages/StudentListView.tsx"
click node_session_details "https://github.com/saahil-007/fba-updates-and-testing/blob/main/frontend/src/pages/SessionDetails.tsx"
click node_past_sessions "https://github.com/saahil-007/fba-updates-and-testing/blob/main/frontend/src/pages/TeacherPastSessions.tsx"
click node_camera_recognition "https://github.com/saahil-007/fba-updates-and-testing/blob/main/frontend/src/pages/CameraRecognition.tsx"
click node_student_capture "https://github.com/saahil-007/fba-updates-and-testing/blob/main/frontend/src/pages/StudentCapture.tsx"
click node_face_stream "https://github.com/saahil-007/fba-updates-and-testing/blob/main/frontend/src/lib/faceStream.ts"
click node_teacher_location "https://github.com/saahil-007/fba-updates-and-testing/blob/main/frontend/src/hooks/useTeacherLocation.ts"
click node_api_client "https://github.com/saahil-007/fba-updates-and-testing/blob/main/frontend/src/lib/api.ts"
click node_backend_main "https://github.com/saahil-007/fba-updates-and-testing/blob/main/backend/main.py"
click node_auth_service "https://github.com/saahil-007/fba-updates-and-testing/blob/main/backend/auth.py"
click node_geofencing_service "https://github.com/saahil-007/fba-updates-and-testing/blob/main/backend/services/geofencing.py"
click node_face_detector "https://github.com/saahil-007/fba-updates-and-testing/blob/main/backend/services/face_detector.py"
click node_face_recognizer "https://github.com/saahil-007/fba-updates-and-testing/blob/main/backend/services/face_recognizer.py"
click node_embeddings_manager "https://github.com/saahil-007/fba-updates-and-testing/blob/main/backend/services/embeddings_updation.py"
click node_liveness_detector "https://github.com/saahil-007/fba-updates-and-testing/blob/main/backend/services/liveness_detector.py"
click node_stream_tracker "https://github.com/saahil-007/fba-updates-and-testing/blob/main/backend/services/stream_tracker.py"
click node_database "https://github.com/saahil-007/fba-updates-and-testing/blob/main/backend/db.py"

classDef toneNeutral fill:#f8fafc,stroke:#334155,stroke-width:1.5px,color:#0f172a
classDef toneBlue fill:#dbeafe,stroke:#2563eb,stroke-width:1.5px,color:#172554
classDef toneAmber fill:#fef3c7,stroke:#d97706,stroke-width:1.5px,color:#78350f
classDef toneMint fill:#dcfce7,stroke:#16a34a,stroke-width:1.5px,color:#14532d
classDef toneRose fill:#ffe4e6,stroke:#e11d48,stroke-width:1.5px,color:#881337
classDef toneIndigo fill:#e0e7ff,stroke:#4f46e5,stroke-width:1.5px,color:#312e81
classDef toneTeal fill:#ccfbf1,stroke:#0f766e,stroke-width:1.5px,color:#134e4a
class node_app_shell,node_auth_ui,node_teacher_dashboard,node_new_attendance,node_attendance_session,node_manage_students,node_student_list_view,node_session_details,node_past_sessions toneBlue
class node_camera_recognition,node_student_capture,node_face_stream,node_teacher_location,node_api_client,node_neon_postgres toneAmber
class node_backend_main,node_auth_service,node_geofencing_service toneMint
class node_face_detector,node_face_recognizer,node_embeddings_manager,node_liveness_detector,node_stream_tracker toneRose
class node_database,node_teacher,node_student toneIndigo
```

---

## 🔧 How It Works

### Recognition & Anti-Proxy Flow

1. **Session Creation**: Teacher taps the centered **`+`** button, selects class metadata (`Branch · Year · Division · Subject · Room`), chooses **Teacher Scan** or **Student Link**, and optionally locks GPS coordinates.
2. **Instant Embedding Cache**: `EmbeddingManager` loads the class's 512-d ArcFace matrix into RAM (`embeddings_updation.py`) for zero-lookup vectorized matching.
3. **Continuous Class Pan (Teacher Mode)**:
   - Client probes frame luma, Laplacian sharpness, and inter-frame motion in `<0.5ms` (`faceStream.ts`) before encoding WebP/JPEG frames.
   - `SCRFD` detects up to 50 faces (`512` sweep profile), `StreamFaceTracker` bypasses ArcFace re-extraction for already-marked students, and NumPy matrix multiplication recognizes all new students in a single pass.
   - A `Remaining (N)` drawer lets teachers mark any physically occluded student with one tap.
4. **Student Self-Capture (Student Mode)**:
   - `deviceFingerprint.ts` computes a deterministic hardware/browser SHA-256 fingerprint (`Canvas` + `WebGL` + hardware traits).
   - Backend enforces **One Device, One Attendance** across IP address, hardware `device_fingerprint`, and server-set `HttpOnly` cookie (`fba_dev_{session_id}`), defeating DNS changes, mobile hotspot switching, and incognito reloads.
   - `MiniFASNet-V2` verifies passive liveness before writing to Neon Postgres.
5. **Active Session Management**: From the **Sessions** tab (`TeacherPastSessions.tsx`), teachers monitor live attendance counts, jump back into scanning, copy student links, end active sessions, delete sessions, or export CSV/PDF reports.

---

## 🚀 Unique Innovations (Built In)

1. **Track-and-Skip Continuous Pan Engine (`StreamFaceTracker`)**: Unlike frame-by-frame attendance apps that recompute heavy ResNet50 embeddings on every frame for already-detected faces, FBA tracks marked faces across panning frames via `12×12` normalized appearance patches + IoU matching so compute focuses strictly on newly visible students.
2. **Zero-Waste Pre-Encode Frame Gate (`probeVideoFrameMetrics`)**: Motion-blurred frames caused by fast hand movement during a classroom pan are rejected in under half a millisecond *before* full-frame JPEG/WebP compression or network transmission.
3. **Tri-Layer Anti-Proxy Lock (IP + `HttpOnly` Cookie + Hardware Fingerprint)**: Defeats switching Wi-Fi/cellular DNS, toggling mobile hotspots, clearing `localStorage`, or opening Incognito tabs on the same phone—even before the camera opens.
4. **Adaptive Indoor Geofencing (`GPS On / Off`)**: Teachers can enforce a tight 10–50m GPS perimeter or disable GPS cleanly for multi-story concrete classrooms or basement labs where GPS signals fail.
5. **Dual-Mode Hybrid Fallback**: Seamless transition from automated face recognition to `Remaining (N)` one-tap manual verification inside the live camera viewport.

---

## 🔮 What's Next to Come (Roadmap)

Original classroom-first capabilities planned for upcoming releases:

1. **🔊 Ultrasonic Acoustic Classroom Chirp (18.5–20 kHz Room Proof)**: Rotating cryptographically signed near-ultrasonic audio beacons emitted by the teacher's device—inaudible to students, able to reach phones under wooden/steel benches where GPS drifts, and physically attenuated by concrete classroom walls.
2. **💡 Photonic Screen-Sync Micro-Challenge**: Sub-second synchronized screen color/luminance nonce embedded into student selfie capture to mathematically prove the frame was captured live in-room, blocking pre-recorded video injection or remote WhatsApp photo relays.
3. **🧑‍🏫 Teacher + Class Anchor Burst Mode**: Optional multi-frame co-presence sweep that captures the instructor alongside the classroom pan for verifiable field trips and outdoor sessions.
4. **⚡ Client-Side WebGPU / ONNX-Web Face Cropping**: Detecting and cropping tight face chips directly in the browser to cut upload payloads by ~85% on congested campus cellular networks, plus encrypted IndexedDB offline sync queues.
5. **🕸️ Anti-Proxy Anomaly Graph & ERP/LMS Sync**: Automated flagging of recurring cross-session proxy clusters, impossible location jumps, instant WhatsApp/email absentee digests, and direct Google Classroom / Moodle / college ERP webhooks.

---

## 📁 Project Structure

```
FBA/
├── 📂 backend/                        # FastAPI Python Backend
│   ├── 📄 main.py                     # REST + WebSocket API & device lock guards
│   ├── 📄 auth.py                     # JWT auth & bcrypt password hashing
│   ├── 📄 db.py                       # Neon Postgres connection & pool wrapper
│   ├── 📄 requirements.txt            # Python dependencies
│   ├── 📄 Dockerfile                  # Container image config
│   └── 📂 services/
│       ├── 📄 face_detector.py        # Vectorized SCRFD detector (320 / 512 / 640)
│       ├── 📄 face_recognizer.py      # ArcFace w600k_r50 embedding extractor
│       ├── 📄 stream_tracker.py       # Fast 12x12 patch tracker for continuous pan
│       ├── 📄 liveness_detector.py    # MiniFASNet-V2 ONNX passive anti-spoofing
│       ├── 📄 geofencing.py           # Haversine classroom perimeter check
│       └── 📄 embeddings_updation.py  # In-memory session embedding matrix cache
│
├── 📂 frontend/                       # React TypeScript + Vite SPA
│   ├── 📄 package.json
│   ├── 📄 vite.config.ts
│   ├── 📄 tailwind.config.ts
│   ├── 📂 tests/                      # Frontend pure-logic unit tests
│   └── 📂 src/
│       ├── 📂 lib/
│       │   ├── 📄 api.ts              # Authenticated fetch wrapper
│       │   ├── 📄 faceStream.ts       # Sharpness/motion gating & bbox projection
│       │   ├── 📄 deviceFingerprint.ts# Canvas + WebGL SHA-256 fingerprint
│       │   ├── 📄 geofence.ts         # Geofence & query-param builders
│       │   └── 📄 classroomValidation.ts
│       ├── 📂 components/
│       │   └── 📄 MobileBottomNav.tsx # 5-slot nav with centered larger (+) trigger
│       └── 📂 pages/
│           ├── 📄 Index.tsx
│           ├── 📄 Login.tsx / Signup.tsx
│           ├── 📄 TeacherDashboard.tsx
│           ├── 📄 NewAttendance.tsx
│           ├── 📄 AttendanceSession.tsx
│           ├── 📄 CameraRecognition.tsx
│           ├── 📄 TeacherPastSessions.tsx  # Active & Past Sessions Manager
│           ├── 📄 SessionDetails.tsx
│           ├── 📄 ManageStudents.tsx       # Students, Roll Nos & Subjects
│           ├── 📄 StudentCapture.tsx       # Student Self-Capture + Anti-Proxy
│           ├── 📄 StudentListView.tsx
│           └── 📄 NiceTry.tsx
│
├── 📂 tests/                          # Unit tests (node:test via tsx)
├── 📄 neon_schema.sql                 # Neon Postgres schema & indexes
├── 📄 Technical_Report.md             # Full architecture, KPIs & business report
└── 📄 README.md                       # Project documentation
```

---

## ✅ Prerequisites

### System Requirements

- **Operating System**: Windows 10/11, macOS, or Linux
- **Node.js**: v18+ (for frontend)
- **Python**: v3.9+ (for backend)
- **Memory**: 4GB RAM minimum (8GB recommended)
- **Storage**: 2GB free space for models and dependencies
- **Camera**: Webcam or IP camera (for attendance marking)

### Accounts Needed

1. **Neon Account**: [https://neon.tech](https://neon.tech) (Free tier available)
2. **Hugging Face Account**: [https://huggingface.co](https://huggingface.co) (For model downloads)
3. **Railway Account** (Optional): [https://railway.app](https://railway.app) (Backend hosting)
4. **Vercel Account** (Optional): [https://vercel.com](https://vercel.com) (Frontend hosting)

---

## 🚀 Quick Start Guide

### Step 1: Clone the Repository

```bash
git clone https://github.com/yourusername/fba-attendance.git
cd fba-attendance
```

### Step 2: Neon Postgres Setup

1. **Create a new project** on [Neon](https://neon.tech)
2. **Copy your connection strings** from Neon Console → Connection Details:
   - `DATABASE_URL` (direct PostgreSQL connection string with `?sslmode=require`)
   - `DATABASE_URL_POOLED` (optional Neon pooled endpoint)
3. **Initialize the database schema** using `neon_schema.sql`:

```bash
psql "$DATABASE_URL" -f neon_schema.sql
```

### Step 3: Backend Setup

```bash
# Navigate to backend directory
cd backend

# Create virtual environment
python -m venv venv

# Activate virtual environment
# On Windows:
venv\Scripts\activate
# On macOS/Linux:
source venv/bin/activate

# Install dependencies
pip install -r requirements.txt

# Create environment file
copy .env.example .env
```

**Configure your `.env` file:**

```env
# Neon Postgres Configuration
DATABASE_URL=postgresql://user:password@ep-xxx.aws.neon.tech/fba?sslmode=require
DATABASE_URL_POOLED=postgresql://user:password@ep-xxx-pooler.aws.neon.tech/fba?sslmode=require
JWT_SECRET=your-secret-key-here

# Hugging Face Model Repository
HF_REPO=public-data/insightface
DET_MODEL_FILE=models/buffalo_l/det_10g.onnx
REC_MODEL_FILE=models/buffalo_l/w600k_r50.onnx

# Recognition Settings
RECOGNITION_THRESHOLD=0.45

# CORS Origins (comma-separated)
ALLOWED_ORIGINS=http://localhost:5173,https://your-domain.com

# Server Settings
PORT=8000
```

```bash
# Start the backend server
python main.py
```

The API will be available at: `http://localhost:8000`

### Step 4: Frontend Setup

```bash
# Navigate to frontend directory
cd frontend

# Install dependencies
npm install

# Create environment file
copy .env.example .env
```

**Configure your `.env` file:**

```env
# Backend API URL

# Backend API URL
VITE_API_URL=http://localhost:8000
```

```bash
# Start the development server
npm run dev
```

The application will open at: `http://localhost:5173`

### Step 5: Add Students

1. **Place student photos** in the `student_faces/` directory with filename format: `{roll_number}.jpg`
   - Example: `01.jpg`, `02.jpg`, `15.jpg`, etc.

2. **Update student data** using the provided Excel file:
   - Edit `TE Computer A 25-26.xlsx` with student details (Name, Roll Number, Branch, Year, Division)

3. **Sync students to database**:

```bash
cd backend
python add_missing_students.py
```

### Database Setup (Neon Postgres)

Before deploying the backend, ensure your Neon Postgres database is set up correctly.

1.  **Run Schema**: Execute `neon_schema.sql` against your Neon database (`psql "$DATABASE_URL" -f neon_schema.sql` or via the Neon SQL Editor).
2.  **Run Migrations**: Execute the following files in order:
    - `neon_schema.sql` (Includes IP-based one-device enforcement, teacher location storage, and 6-decimal coordinate precision)

---
## 🌐 Production Deployment

### Backend Deployment (Railway)

Railway provides an excellent platform for hosting Python applications with automatic scaling.

#### Step 1: Prepare for Deployment

```bash
git add .
git commit -m "Prepare for production deployment"
git push origin main
```

#### Step 2: Deploy on Railway

1. Go to [railway.app](https://railway.app) and sign in
2. Click **"New Project"** → **"Deploy from GitHub repo"**
3. Select your FBA repository
4. Configure the service:
   - **Root Directory**: `backend`
   - **Service Type**: Python
   - **Start Command**: `python main.py`

#### Step 3: Environment Variables

Add these variables in Railway Dashboard → Your Service → Variables:

| Variable | Description | Example |
|----------|-------------|---------|
| `DATABASE_URL` | Your Neon Postgres connection string | `postgresql://...` |
| `JWT_SECRET` | Secret key for signing JWT auth tokens | `your-secret-key` |
| `HF_REPO` | HuggingFace model repository | `public-data/insightface` |
| `DET_MODEL_FILE` | Face detection model | `models/buffalo_l/det_10g.onnx` |
| `REC_MODEL_FILE` | Face recognition model | `models/buffalo_l/w600k_r50.onnx` |
| `ALLOWED_ORIGINS` | Comma-separated allowed origins | `https://your-app.vercel.app` |
| `RECOGNITION_THRESHOLD` | Similarity threshold (0.0-1.0) | `0.45` |

#### Step 4: Verify Deployment

Once deployed, visit your Railway URL:
```
https://your-project.up.railway.app/health
```

Expected response:
```json
{
  "status": "ok",
  "init_status": "ready",
  "timestamp": "2026-02-03T10:30:00.000000"
}
```

---

### Frontend Deployment (Vercel)

Vercel offers the fastest way to deploy React applications with automatic HTTPS.

#### Step 1: Deploy on Vercel

1. Go to [vercel.com](https://vercel.com) and sign in
2. Click **"Add New Project"** → **"Import Git Repository"**
3. Select your FBA repository
4. Configure the project:
   - **Framework Preset**: Vite
   - **Root Directory**: `frontend`
   - **Build Command**: `npm run build`
   - **Output Directory**: `dist`

#### Step 2: Environment Variables

Add these variables in Vercel Dashboard → Your Project → Settings → Environment Variables:

| Variable | Description | Example |
|----------|-------------|---------|
| `VITE_API_URL` | Your deployed backend URL | `https://xxx.up.railway.app` |
| `VITE_API_URL` | Railway backend URL | `https://your-backend.up.railway.app` |

#### Step 3: Deploy

Click **"Deploy"** and wait for the build to complete. Your app will be live at:
```
https://your-project.vercel.app
```

---

### Redeployment Instructions

If automatic deployment is not working:

**Railway Manual Redeploy:**
1. Go to Railway Dashboard → Your Service
2. Click **"Deployments"** tab
3. Find the latest commit
4. Click **"Redeploy"** button

**Vercel Manual Redeploy:**
1. Go to Vercel Dashboard → Your Project
2. Click **"Deployments"** tab
3. Find the latest commit
4. Click **⋮** (three dots) → **"Redeploy"**

**Force Redeploy via Git:**
```bash
git commit --allow-empty -m "Trigger redeployment"
git push origin main
```

---

## 📱 Mobile Access

After production deployment, access the system on mobile devices:

### Prerequisites
- **HTTPS Connection**: Must use HTTPS (automatic on Vercel)
- **Camera Permissions**: Browser will request camera access
- **Modern Browser**: Chrome, Safari, Firefox (latest versions)

### Mobile Setup

1. **Clear Browser Cache** on your mobile device
2. **Navigate to Production URL** (e.g., `https://your-app.vercel.app`)
3. **Allow Camera Access** when prompted
4. **Test Recognition**: Position face within camera frame

### Best Practices for Mobile
- ✅ Use good lighting (avoid backlighting)
- ✅ Hold device at arm's length
- ✅ Ensure face is clearly visible
- ✅ Use rear camera for better quality (if available)

---

## 🎓 Usage Guide

### For Teachers

#### 1. Creating an Attendance Session

1. **Login** with your teacher credentials at `/login`
2. Tap the centered **`+` (New)** button in the bottom bar or **"Take Attendance"** on the dashboard
3. Fill in session details (`Branch`, `Year`, `Division`, `Subject`, `Classroom 301–1110`)
4. **Select Capture Mode & GPS Policy**:
   - **Teacher Scan**: Continuous rear-camera class pan (`Class Pan` / `Deep Room` / `Close-Up`)
   - **Student Self-Capture**: Share a session QR/link with optional teacher-anchored GPS geofence (`GPS On` or `GPS Off`)

#### 2. Managing Active & Past Sessions

1. Open the **Sessions** tab from the bottom navigation bar or Dashboard
2. Switch between **All**, **Active**, and **Completed** session filters with live attendance counts
3. On any **Active** session card, take instant action:
   - **Manage**: Open the live session control console
   - **Scan Class** / **Copy Link**: Jump directly into continuous scanning or copy the student check-in URL
   - **End Session**: Close the session immediately (`PATCH /sessions/{id}`)
   - **Delete**: Permanently remove a session and its records

#### 3. Exporting Reports

1. Select any session in **Sessions** to open **Session Details**
2. Click **Export** and choose **CSV** (spreadsheets) or **PDF** (official sheets)

---

### For Students

#### 1. Accessing & Verifying Attendance

1. **Open the Session Link / QR Code** shared by your teacher
2. **Enter Roll Number** — verified against enrolled class records and device lock *before* opening the camera
3. **Location Check (if enabled)**: Verifies classroom radius; skipped automatically if the teacher chose `GPS Off`
4. **Auto Face & Liveness Scan**: `MiniFASNet-V2` + ArcFace confirms you are live and enrolled without extra clicks
5. **Tri-Layer Device Lock**: IP, `HttpOnly` cookie, and SHA-256 hardware fingerprint ensure one phone marks only one student per session

---

### Attendance Modes

| Mode | Description | Best For |
|------|-------------|----------|
| 🎥 **Continuous Class Pan** | Teacher sweeps the rear camera across rows (~120–200ms/frame) | 10–30 second full-class roll calls |
| 🤳 **Student Self-Capture** | Students verify on their own phone with hardware lock & liveness | Large lecture halls & parallel check-in |
| 📍 **Optional Geofenced Entry** | Teacher-anchored 10–50m GPS perimeter (`GPS On / Off`) | Preventing remote proxies outdoors or allowing indoor labs |

---

## 🔧 Environment Variables Reference

### Backend Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `DATABASE_URL` | ✅ | - | Neon Postgres connection string |
| `DATABASE_URL_POOLED` | ⚠️ | - | Pooled Neon Postgres connection string |
| `JWT_SECRET` | ✅ | dev fallback | Secret key for signing JWT tokens |
| `HF_REPO` | ❌ | `public-data/insightface` | HuggingFace model repo |
| `DET_MODEL_FILE` | ❌ | `models/buffalo_l/det_10g.onnx` | Detection model path |
| `REC_MODEL_FILE` | ❌ | `models/buffalo_l/w600k_r50.onnx` | Recognition model path |
| `RECOGNITION_THRESHOLD` | ❌ | `0.45` | Face match threshold (0.0-1.0) |
| `ALLOWED_ORIGINS` | ✅ | `*` | CORS allowed origins (comma-separated) |
| `PORT` | ❌ | `8000` | Server port |

### Frontend Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `VITE_API_URL` | ✅ | Backend API URL |
| `VITE_API_URL` | ✅ | Backend API URL |

---

## 🐛 Troubleshooting

### Backend Issues

#### Problem: `ModuleNotFoundError: No module named 'xxx'`
**Solution:**
```bash
cd backend
venv\Scripts\activate
pip install -r requirements.txt
```

#### Problem: Models not downloading from HuggingFace
**Solution:**
```bash
# Check your internet connection
# Try manually downloading models:
python -c "from huggingface_hub import hf_hub_download; hf_hub_download('public-data/insightface', 'models/buffalo_l/det_10g.onnx')"
```

#### Problem: `503 Service Unavailable` - "Embedding manager not initialized"
**Solution:**
1. Check `/health` endpoint to see init status
2. If status is "error", check server logs for details
3. Retry initialization: `POST /retry-init`
4. Ensure HuggingFace is accessible from your server

#### Problem: High memory usage / slow responses
**Solution:**
```env
# Reduce max faces to process
# Adjust in face_detector.py or via environment
MAX_FACES=10
```

---

### Frontend Issues

#### Problem: `Failed to connect to backend`
**Solution:**
1. Check if backend is running: `http://localhost:8000/health`
2. Verify `VITE_API_URL` in `.env` file
3. Check CORS settings in backend (ALLOWED_ORIGINS)
4. Ensure no firewall blocking port 8000

#### Problem: Camera not working / permissions denied
**Solution:**
1. Ensure HTTPS is used (required for camera on production)
2. Check browser permissions: `chrome://settings/content/camera`
3. Try different browser (Chrome recommended)
4. Clear browser cache and reload

#### Problem: `CORS policy: No 'Access-Control-Allow-Origin' header`
**Solution:**
```env
# Add your frontend URL to backend .env
ALLOWED_ORIGINS=http://localhost:5173,https://your-frontend.vercel.app
```

#### Problem: Build fails on Vercel
**Solution:**
```bash
# Local test
cd frontend
npm run build

# Check for TypeScript errors
npm run lint

# If issues persist, clear node_modules
rm -rf node_modules package-lock.json
npm install
```

---

### Database Issues

#### Problem: `Row Level Security violation`
**Solution:**
```sql
-- Check users and students in Neon SQL Editor:
SELECT * FROM pg_policies WHERE tablename = 'students';

-- Ensure proper policies exist:
CREATE POLICY "Public read students" ON students FOR SELECT USING (true);
```

#### Problem: Students not appearing in dropdown
**Solution:**
1. Check if students table has data:
   ```sql
   SELECT COUNT(*) FROM students;
   ```
2. Run sync script again:
   ```bash
   cd backend
   python add_missing_students.py
   ```
3. Verify face descriptors are extracted (check `face_descriptor` column)

#### Problem: Duplicate key violation when marking attendance
**Solution:**
This is normal behavior - students can only be marked once per session. Check if student already marked attendance.

---

## 🔒 Security Considerations

### Data Protection

- ✅ **Face descriptors** (not raw images) are stored in database
- ✅ **Encrypted storage** via Neon at-rest encryption & TLS
- ✅ **Row Level Security (RLS)** policies prevent unauthorized access
- ✅ **HTTPS enforced** in production (Vercel/Railway default)
- ✅ **No face images** transmitted after enrollment

### Best Practices

1. **Use strong passwords** for Neon and cloud accounts
2. **Rotate API keys** regularly
3. **Enable 2FA** on all accounts (Neon, Railway, Vercel)
4. **Review RLS policies** before production deployment
5. **Monitor access logs** in Neon Console
6. **Limit CORS origins** to specific domains only

### Privacy Compliance

- Students provide **consent** before face enrollment
- Raw face images are **not stored** in production
- Only **mathematical embeddings** (512-d vectors) are retained
- Data can be **deleted permanently** via Neon Console or SQL

---

## ⚡ Performance Tips

### Backend Optimization

1. **Model Caching**: Models are cached in memory after first load
2. **Embedding Cache**: Student embeddings are cached per session
3. **Batch Processing**: Process up to 25 faces simultaneously
4. **Asynchronous I/O**: Non-blocking database operations

### Recommended Settings

```env
RECOGNITION_THRESHOLD=0.45  # Balance accuracy vs speed
MAX_FACES=25                # Adjust based on your use case
```

### Frontend Optimization

1. **Image Compression**: Images are resized before sending to backend
2. **Debounced Requests**: Prevents spamming the recognition API
3. **Optimistic UI**: Shows attendance status before server confirmation
4. **Lazy Loading**: Components load on-demand

---

## 🤝 Contributing

We welcome contributions! Please follow these guidelines:

### Getting Started

1. Fork the repository
2. Create a feature branch: `git checkout -b feature/amazing-feature`
3. Make your changes
4. Run tests: `npm run test` (frontend) / `pytest` (backend)
5. Commit changes: `git commit -m 'Add amazing feature'`
6. Push to branch: `git push origin feature/amazing-feature`
7. Open a Pull Request

### Code Style

- **Python**: Follow PEP 8 guidelines
- **TypeScript**: Use ESLint configuration
- **Commits**: Use conventional commit messages

### Reporting Issues

When reporting bugs, please include:
- Operating system and version
- Browser (if frontend issue)
- Python/Node versions
- Steps to reproduce
- Expected vs actual behavior
- Screenshots (if applicable)

---

## 📄 License

This project is licensed under the **MIT License**.

```
MIT License

Copyright (c) 2026 FBA Project

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## 🙏 Acknowledgments

This project uses the following open-source technologies:

- **[FastAPI](https://fastapi.tiangolo.com/)** - Modern, fast web framework
- **[React](https://react.dev/)** - UI library for building interfaces
- **[Neon](https://neon.tech/)** - Serverless Postgres database
- **[InsightFace](https://github.com/deepinsight/insightface)** - Face analysis library
- **[ONNX Runtime](https://onnxruntime.ai/)** - Cross-platform ML acceleration
- **[Tailwind CSS](https://tailwindcss.com/)** - Utility-first CSS framework
- **[shadcn/ui](https://ui.shadcn.com/)** - Re-usable components
- **[Lucide Icons](https://lucide.dev/)** - Beautiful icons

Special thanks to:
- The HuggingFace team for hosting face recognition models
- The open-source community for continuous support
- All contributors who have helped improve this project

---

## 💬 Support

Need help? We are here for you!

### Documentation
- 📖 [Full Documentation](https://docs.yourproject.com) (Coming soon)
- 🎥 [Video Tutorials](https://youtube.com/yourchannel) (Coming soon)

### Community
- 💬 [Discord Server](https://discord.gg/yourlink) - Join the community
- 🐦 [Twitter/X](https://twitter.com/yourhandle) - Follow for updates
- 📧 [Email Support](mailto:support@yourproject.com)

### Issue Reporting
- 🐛 [GitHub Issues](https://github.com/yourusername/fba-attendance/issues)
- 🆘 For security issues, email: security@yourproject.com

### Commercial Support
For enterprise deployment and customization:
- 📧 Email: enterprise@yourproject.com
- 🌐 Website: [https://yourproject.com](https://yourproject.com)

---

<p align="center">
  Made with ❤️ for education
  <br>
  <a href="https://github.com/yourusername/fba-attendance">⭐ Star us on GitHub</a>
</p>