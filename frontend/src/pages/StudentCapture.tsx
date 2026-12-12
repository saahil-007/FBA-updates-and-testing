import { useEffect, useRef, useState, useCallback } from "react";
import { useParams, useNavigate } from "react-router-dom";
import Webcam from "react-webcam";
import { apiFetch } from "@/lib/api";
import { getDeviceFingerprint } from "@/lib/deviceFingerprint";
import { buildWsUrl, captureVideoFrameBlob, shouldDispatchFrame } from "@/lib/faceStream";
import { buildStudentRecognizeQuery, isSessionGeofencingEnabled } from "@/lib/geofence";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { toast } from "sonner";
import { Loader2, X, AlertCircle, MapPin, User, Shield, CheckCircle2 } from "lucide-react";
import { API_URL } from "@/config";

// Environment detection - use localStorage on localhost, Supabase on production
const isProduction = () => {
  const hostname = window.location.hostname;
  return hostname === 'fba-dmce.vercel.app' || hostname.includes('vercel.app');
};

const StudentCapture = () => {
  const { sessionId } = useParams();
  const navigate = useNavigate();
  const webcamRef = useRef<Webcam>(null);
  
  // Form state
  const [rollNumber, setRollNumber] = useState("");
  const [step, setStep] = useState<'input' | 'location' | 'camera' | 'processing' | 'error' | 'already_marked' | 'link_expired'>('input');
  
  // Session and location state
  const [sessionInfo, setSessionInfo] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [location, setLocation] = useState<{lat: number, lon: number} | null>(null);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [isWithinClassroom, setIsWithinClassroom] = useState<boolean | null>(null);
  const [distanceFromClassroom, setDistanceFromClassroom] = useState<number | null>(null);
  
  // Camera state
  const [isCameraReady, setIsCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [isRecognized, setIsRecognized] = useState(false);
  
  // Face data state (biometric descriptors remain server-side only)
  const [studentEnrolled, setStudentEnrolled] = useState(false);
  const [studentData, setStudentData] = useState<any>(null);
  const [faceDetected, setFaceDetected] = useState(false);
  const [livenessMessage, setLivenessMessage] = useState<string | null>(null);
  const [confidence, setConfidence] = useState<number>(0);

  // Streaming refs
  const workCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const thumbCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const prevGrayRef = useRef<Uint8Array | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const inFlightRef = useRef<boolean>(false);
  const lastSentAtRef = useRef<number>(0);
  const wsErrorCountRef = useRef<number>(0);
  const restFallbackRef = useRef<boolean>(false);
  const deviceFpRef = useRef<string>("");
  
  // Result state
  const [error, setError] = useState<string | null>(null);
  const [markedStudentName, setMarkedStudentName] = useState<string | null>(null);
  const [markedRollNumber, setMarkedRollNumber] = useState<string | null>(null);

  // Generate unique key for this session+roll combination
  const getAttendanceKey = (roll: string) => `attendance_marked_${sessionId}_${roll}`;

  // Check if already marked and handle expiration
  useEffect(() => {
    // One Device One Attendance Check (Local)
    const deviceKey = `attendance_marked_device_${sessionId}`;
    if (localStorage.getItem(deviceKey)) {
      navigate(`/student/nice-try?sessionId=${sessionId}`);
      return;
    }
    
    checkSessionAndAttendance();
  }, [sessionId]);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [detections, setDetections] = useState<any[]>([]);

  // Effect to clear boxes after a short delay
  useEffect(() => {
    if (detections.length > 0) {
      const timer = setTimeout(() => {
        setDetections([]);
      }, 1500);
      return () => clearTimeout(timer);
    }
  }, [detections]);

  // Effect to draw boxes on canvas
  useEffect(() => {
    if (!canvasRef.current || !webcamRef.current) return;
    
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Match canvas size to container size
    const video = webcamRef.current.video;
    if (video) {
      const { clientWidth, clientHeight } = video;
      canvas.width = clientWidth;
      canvas.height = clientHeight;
      
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      
      detections.forEach((detection) => {
        // Use normalized coordinates for perfect scaling across all devices
        const [nx1, ny1, nx2, ny2] = detection.normalized_bbox || [0,0,0,0];
        
        const scaledX1 = nx1 * clientWidth;
        const scaledY1 = ny1 * clientHeight;
        const scaledX2 = nx2 * clientWidth;
        const scaledY2 = ny2 * clientHeight;
        
        const width = scaledX2 - scaledX1;
        const height = scaledY2 - scaledY1;
        
        const match = detection.match;
        
        // Sublime Design Colors
        let primaryColor = '#ef4444'; // Red for unknown
        
        if (match) {
          primaryColor = '#22c55e'; // Green for verified
        }

        // 1. Draw Corner Markers
        ctx.strokeStyle = primaryColor;
        ctx.lineWidth = 4;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        
        const cornerSize = Math.min(width, height) * 0.2;
        
        // Top Left
        ctx.beginPath();
        ctx.moveTo(scaledX1, scaledY1 + cornerSize);
        ctx.lineTo(scaledX1, scaledY1);
        ctx.lineTo(scaledX1 + cornerSize, scaledY1);
        ctx.stroke();
        
        // Top Right
        ctx.beginPath();
        ctx.moveTo(scaledX2 - cornerSize, scaledY1);
        ctx.lineTo(scaledX2, scaledY1);
        ctx.lineTo(scaledX2, scaledY1 + cornerSize);
        ctx.stroke();
        
        // Bottom Left
        ctx.beginPath();
        ctx.moveTo(scaledX1, scaledY2 - cornerSize);
        ctx.lineTo(scaledX1, scaledY2);
        ctx.lineTo(scaledX1 + cornerSize, scaledY2);
        ctx.stroke();
        
        // Bottom Right
        ctx.beginPath();
        ctx.moveTo(scaledX2 - cornerSize, scaledY2);
        ctx.lineTo(scaledX2, scaledY2);
        ctx.lineTo(scaledX2, scaledY2 - cornerSize);
        ctx.stroke();

        // 2. Label Background (Matched CameraRecognition style)
        if (match) {
          const labelPadding = 12;
          const fontSize = 14;
          ctx.font = `bold ${fontSize}px font-poppins, sans-serif`;
          
          const rollText = match.roll_no ? `Roll: ${match.roll_no}` : '';
          const nameText = match.name || '';
          
          const rollWidth = ctx.measureText(rollText).width;
          const nameWidth = ctx.measureText(nameText).width;
          const labelWidth = Math.max(rollWidth, nameWidth) + (labelPadding * 2);
          const labelHeight = 45;
          
          const labelX = scaledX1 + (width / 2) - (labelWidth / 2);
          const labelY = scaledY2 + 15;

          ctx.save();
          ctx.beginPath();
          const r = 12;
          ctx.moveTo(labelX + r, labelY);
          ctx.lineTo(labelX + labelWidth - r, labelY);
          ctx.quadraticCurveTo(labelX + labelWidth, labelY, labelX + labelWidth, labelY + r);
          ctx.lineTo(labelX + labelWidth, labelY + labelHeight - r);
          ctx.quadraticCurveTo(labelX + labelWidth, labelY + labelHeight, labelX + labelWidth - r, labelY + labelHeight);
          ctx.lineTo(labelX + r, labelY + labelHeight);
          ctx.quadraticCurveTo(labelX, labelY + labelHeight, labelX, labelY + labelHeight - r);
          ctx.lineTo(labelX, labelY + r);
          ctx.quadraticCurveTo(labelX, labelY, labelX + r, labelY);
          ctx.closePath();
          
          ctx.fillStyle = 'rgba(0, 0, 0, 0.8)';
          ctx.fill();
          
          ctx.strokeStyle = primaryColor;
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.restore();

          ctx.fillStyle = '#FFFFFF';
          ctx.font = `bold ${fontSize}px font-poppins, sans-serif`;
          ctx.fillText(rollText, labelX + (labelWidth/2) - (rollWidth/2), labelY + 22);
          
          ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
          ctx.font = `500 ${fontSize - 2}px font-poppins, sans-serif`;
          ctx.fillText(nameText, labelX + (labelWidth/2) - (nameWidth/2), labelY + 38);
        }
      });
    }
  }, [detections]);

  const checkSessionAndAttendance = async () => {
    try {
      let session: any = null;
      try {
        session = await apiFetch(`/sessions/${sessionId}`);
      } catch {
        session = null;
      }

      if (!session) {
        setStep('link_expired');
        setError("This link is invalid or has expired. Please use a valid link.");
        setLoading(false);
        return;
      }

      if (session.status !== 'active') {
        setStep('link_expired');
        setError("This session has ended. The link is no longer valid.");
        setLoading(false);
        return;
      }

      setSessionInfo(session);
      
      // Check if already marked attendance
      let alreadyMarked = false;
      let markedData: any = null;
      
      // Compute hardware/browser fingerprint & verify with backend (IP + hardware fp + HttpOnly cookie)
      const fp = await getDeviceFingerprint();
      deviceFpRef.current = fp;

      try {
        const statusParams = new URLSearchParams();
        if (fp) statusParams.set("device_fp", fp);
        const response = await fetch(
          `${API_URL}/check-attendance-status/${sessionId}${statusParams.toString() ? `?${statusParams.toString()}` : ""}`,
          {
            method: 'GET',
            credentials: 'include',
          }
        );
        if (response.ok) {
          const data = await response.json();
          if (data.already_marked) {
            alreadyMarked = true;
            markedData = data;
          }
        }
      } catch (err) {
        console.error("Error checking attendance status from backend:", err);
      }
      
      // Fallback to localStorage if backend didn't flag it (or failed)
      if (!alreadyMarked) {
        const storedData = localStorage.getItem(getAttendanceKey('any'));
        if (storedData) {
          try {
            const parsed = JSON.parse(storedData);
            if (parsed?.marked) {
              markedData = parsed;
              alreadyMarked = true;
            }
          } catch (e) {
            console.error("Error parsing localStorage data:", e);
          }
        }
      }
      
      if (alreadyMarked && markedData) {
        setMarkedStudentName(markedData.studentName || markedData.student_name);
        setMarkedRollNumber(markedData.rollNumber || markedData.roll_number);
        
        // Redirect to Nice Try page as requested for duplicate attempts
        navigate(`/student/nice-try?sessionId=${sessionId}`);
        return;
      }
      
      setLoading(false);
    } catch (err) {
      console.error("Error checking session:", err);
      setStep('error');
      setError("Error loading session. Please try again.");
      setLoading(false);
    }
  };

  // Verify student enrollment status via backend without storing biometric vectors in browser
  const loadStudentFaceData = async (roll: string) => {
    if (!sessionInfo) return false;

    try {
      // Remove any legacy locally cached face descriptors
      localStorage.removeItem(`student_face_${sessionId}_${roll}`);

      let student: any = null;
      try {
        const params = new URLSearchParams({
          roll_no: roll,
          branch: sessionInfo.branch,
          year: sessionInfo.year,
          division: sessionInfo.division,
        });
        student = await apiFetch(`/students/lookup?${params.toString()}`);
      } catch {
        student = null;
      }

      if (!student) {
        toast.error(`No student found with roll number ${roll}`);
        return false;
      }

      const enrolled = Boolean(student.has_face_enrolled || student.face_descriptor);
      if (!enrolled) {
        toast.error("Face not enrolled for this student");
        return false;
      }

      setStudentData({
        id: student.id,
        name: student.name,
        roll_no: student.roll_no,
      });
      setStudentEnrolled(true);
      return true;
    } catch (err) {
      console.error("Error verifying student enrollment:", err);
      toast.error("Error loading student data");
      return false;
    }
  };

  const requestLocation = async () => {
    if (!rollNumber.trim()) {
      toast.error("Please enter your roll number");
      return;
    }

    // Check backend roll & hardware device lock before allowing camera capture
    try {
      const fp = deviceFpRef.current || (await getDeviceFingerprint());
      deviceFpRef.current = fp;
      const rollParams = new URLSearchParams();
      if (fp) rollParams.set("device_fp", fp);
      const rollCheckRes = await fetch(
        `${API_URL}/check-roll-attendance/${sessionId}/${encodeURIComponent(rollNumber.trim())}${rollParams.toString() ? `?${rollParams.toString()}` : ""}`,
        {
          method: "GET",
          credentials: "include",
        }
      );
      if (rollCheckRes.ok) {
        const rollCheckData = await rollCheckRes.json();
        if (rollCheckData.already_marked) {
          const markedMsg = String(rollCheckData.message || "").toLowerCase();
          if (markedMsg.includes("this device")) {
            navigate(`/student/nice-try?sessionId=${sessionId}`);
            return;
          }
          setMarkedStudentName(rollCheckData.student_name || "");
          setMarkedRollNumber(rollCheckData.roll_number || rollNumber.trim());
          setStep('already_marked');
          return;
        }
      }
    } catch (err) {
      console.error("Error checking backend roll status:", err);
    }

    // Check local record for this specific roll number
    const attendanceKey = getAttendanceKey(rollNumber.trim());
    const storedData = localStorage.getItem(attendanceKey);
    if (storedData) {
      try {
        const markedData = JSON.parse(storedData);
        if (markedData?.marked) {
          setMarkedStudentName(markedData.studentName);
          setMarkedRollNumber(markedData.rollNumber);
          setStep('already_marked');
          
          setTimeout(() => {
            navigate(`/student/view/${sessionId}?marked=true&name=${encodeURIComponent(markedData.studentName || '')}&roll=${encodeURIComponent(markedData.rollNumber || '')}`);
          }, 5000);
          return;
        }
      } catch {
        localStorage.removeItem(attendanceKey);
      }
    }

    // Load student face data BEFORE showing location or camera
    toast.info("Loading your face data...");
    const faceDataLoaded = await loadStudentFaceData(rollNumber.trim());
    
    if (!faceDataLoaded) {
      return;
    }

    // If GPS geofencing is disabled for this session, skip location check completely
    if (!isSessionGeofencingEnabled(sessionInfo)) {
      setIsWithinClassroom(true);
      setDistanceFromClassroom(null);
      setLocation(null);
      setLocationError(null);
      setStep('camera');
      return;
    }

    setStep('location');
    
    if (!navigator.geolocation) {
      setLocationError("Geolocation is not supported by your browser");
      return;
    }

    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const lat = Number(position.coords.latitude.toFixed(5));
        const lon = Number(position.coords.longitude.toFixed(5));
        const accuracy = position.coords.accuracy;
        setLocation({ lat, lon, accuracy } as any);

        try {
          const response = await fetch(`${API_URL}/validate-location`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              session_id: sessionId,
              student_lat: lat,
              student_lon: lon,
              student_accuracy: accuracy,
            })
          });
          
          const validation = await response.json();
          console.log("Validation Response:", validation);

          if (!response.ok) {
            throw new Error(validation.detail || "Validation failed");
          }

          if (validation.valid === true) {
            console.log("Validation successful, setting state...");
            setIsWithinClassroom(true);
            setDistanceFromClassroom(validation.distance_meters);
            
            toast.success(`Location verified! You're ${validation.distance_meters?.toFixed(1) || 0}m from classroom`);
            
            console.log("Location verified, switching to camera in 1s...");
            // Start camera with auto-detection
            setTimeout(() => {
              console.log("Executing timeout: Setting step to camera");
              setStep('camera');
            }, 1000);
          } else {
            console.log("Location invalid, setting state...");
            setIsWithinClassroom(false);
            setDistanceFromClassroom(validation.distance_meters);
            if (validation.error) {
              setLocationError(validation.error);
            } else {
              const dist = validation.distance_meters !== undefined && validation.distance_meters !== null 
                ? validation.distance_meters.toFixed(1) 
                : "unknown";
              setLocationError(`You're ${dist}m away from the classroom. Please move within ${validation.classroom_radius || 25}m.`);
            }
          }
        } catch (err) {
          console.error("Error validating location:", err);
          setLocationError("Error validating location. Please try again.");
        }
      },
      (err) => {
        console.error("Geolocation error:", err);
        setLocationError("Unable to get your location. Please enable location permissions.");
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  };

  const markAttendance = useCallback(async (recognitionData: any) => {
    try {
      const deviceKey = `attendance_marked_device_${sessionId}`;
      localStorage.setItem(deviceKey, "true");

      if (!isProduction()) {
        const attendanceKey = getAttendanceKey(rollNumber.trim());
        localStorage.setItem(attendanceKey, JSON.stringify({
          marked: true,
          studentName: recognitionData.student_name,
          rollNumber: recognitionData.roll_number,
          timestamp: new Date().toISOString(),
          sessionId: sessionId
        }));

        localStorage.setItem(getAttendanceKey('any'), JSON.stringify({
          marked: true,
          studentName: recognitionData.student_name,
          rollNumber: recognitionData.roll_number,
          timestamp: new Date().toISOString(),
          sessionId: sessionId
        }));
      }

      toast.success(`Welcome, ${recognitionData.student_name}! Attendance marked.`);

      setTimeout(() => {
        navigate(`/student/view/${sessionId}?marked=true&name=${encodeURIComponent(recognitionData.student_name || '')}&roll=${encodeURIComponent(recognitionData.roll_number || '')}`);
      }, 1500);
    } catch (err) {
      console.error("Error marking attendance:", err);
      setError("Error saving attendance. Please try again.");
      setStep('error');
    }
  }, [sessionId, rollNumber, navigate]);

  const handleStudentRecognitionResponse = useCallback(async (data: any, fallbackW: number, fallbackH: number) => {
    if (!data) return;

    if (data.already_marked) {
      navigate(`/student/nice-try?sessionId=${sessionId}`);
      return;
    }

    const imgW = data.image_size?.width || fallbackW || 1;
    const imgH = data.image_size?.height || fallbackH || 1;

    if (data.success) {
      setLivenessMessage(null);
      setIsRecognized(true);
      setFaceDetected(true);
      setConfidence(data.confidence || 0);

      if (data.bbox) {
        const [x1, y1, x2, y2] = data.bbox;
        setDetections([{
          normalized_bbox: [x1 / imgW, y1 / imgH, x2 / imgW, y2 / imgH],
          match: {
            status: "marked_now",
            name: data.student_name,
            roll_no: data.roll_number,
          }
        }]);
      }

      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      await markAttendance(data);
      return;
    }

    if (data.face_detected && data.liveness_verified === false) {
      setFaceDetected(true);
      setLivenessMessage(data.message || "Spoof or unclear face detected. Look directly at the camera in good lighting.");
      setConfidence(data.liveness_confidence || 0);
      if (data.bbox) {
        const [x1, y1, x2, y2] = data.bbox;
        setDetections([{
          normalized_bbox: [x1 / imgW, y1 / imgH, x2 / imgW, y2 / imgH],
          match: null,
        }]);
      }
      return;
    }

    if (data.face_detected) {
      setLivenessMessage(null);
      setFaceDetected(true);
      setConfidence(data.confidence || 0);
      if (data.bbox) {
        const [x1, y1, x2, y2] = data.bbox;
        setDetections([{
          normalized_bbox: [x1 / imgW, y1 / imgH, x2 / imgW, y2 / imgH],
          match: null,
        }]);
      }
    } else {
      setLivenessMessage(data.error === "Multiple faces" ? data.message : null);
      setFaceDetected(false);
      setDetections([]);
    }
  }, [sessionId, navigate, markAttendance]);

  const sendStudentRestFallback = useCallback(async (blob: Blob, fallbackW: number, fallbackH: number) => {
    const geofencingRequired = isSessionGeofencingEnabled(sessionInfo);
    if (!sessionId || (geofencingRequired && !location)) return;
    const ext = blob.type === "image/webp" ? "webp" : "jpg";
    const formData = new FormData();
    formData.append("file", blob, `capture.${ext}`);

    const fp = deviceFpRef.current || (await getDeviceFingerprint());
    deviceFpRef.current = fp;
    const queryString = buildStudentRecognizeQuery(location as any, fp);
    const url = `${API_URL}/student-recognize/${sessionId}/${encodeURIComponent(rollNumber.trim())}${queryString ? `?${queryString}` : ""}`;

    const response = await fetch(url, {
      method: "POST",
      credentials: "include",
      body: formData,
    });
    const data = await response.json();
    await handleStudentRecognitionResponse(data, fallbackW, fallbackH);
  }, [sessionId, sessionInfo, rollNumber, location, handleStudentRecognitionResponse]);

  const pumpStudentFrame = useCallback(async () => {
    const geofencingRequired = isSessionGeofencingEnabled(sessionInfo);
    if (
      step !== 'camera' ||
      isRecognized ||
      !isCameraReady ||
      (geofencingRequired && !location) ||
      !studentEnrolled ||
      inFlightRef.current
    ) {
      return;
    }

    const video = webcamRef.current?.video;
    if (!video || video.readyState < 2) {
      return;
    }

    const ws = wsRef.current;
    const canUseWs = !restFallbackRef.current && ws && ws.readyState === WebSocket.OPEN;
    if (!canUseWs && !restFallbackRef.current) {
      return;
    }

    inFlightRef.current = true;
    try {
      if (!workCanvasRef.current) workCanvasRef.current = document.createElement("canvas");
      if (!thumbCanvasRef.current) thumbCanvasRef.current = document.createElement("canvas");

      const payload = await captureVideoFrameBlob(
        video,
        workCanvasRef.current,
        thumbCanvasRef.current,
        prevGrayRef.current,
        { maxDim: 480, quality: 0.82 }
      );
      if (!payload) {
        inFlightRef.current = false;
        return;
      }

      prevGrayRef.current = payload.thumbGray;

      const decision = shouldDispatchFrame({
        nowMs: performance.now(),
        lastSentAtMs: lastSentAtRef.current,
        minIntervalMs: 180,
        heartbeatIntervalMs: 900,
        meanLuma: payload.meanLuma,
        laplacianVar: payload.laplacianVar,
        motionScore: payload.motionScore,
      });

      if (!decision.shouldSend) {
        inFlightRef.current = false;
        return;
      }

      lastSentAtRef.current = performance.now();

      if (canUseWs && ws && ws.readyState === WebSocket.OPEN) {
        ws.send(payload.blob);
      } else {
        await sendStudentRestFallback(payload.blob, payload.width, payload.height);
        inFlightRef.current = false;
      }
    } catch (err) {
      console.error("Student recognition stream error:", err);
      inFlightRef.current = false;
    }
  }, [step, isRecognized, isCameraReady, sessionInfo, location, studentEnrolled, sendStudentRestFallback]);

  // WebSocket + ACK-paced auto-recognition loop
  useEffect(() => {
    const geofencingRequired = isSessionGeofencingEnabled(sessionInfo);
    if (step !== 'camera' || isRecognized || !isCameraReady || (geofencingRequired && !location) || !studentEnrolled || !sessionId) {
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      inFlightRef.current = false;
      return;
    }

    let cancelled = false;
    let reconnectTimer: number | null = null;

    const connectWs = async () => {
      if (cancelled) return;
      try {
        const fp = deviceFpRef.current || (await getDeviceFingerprint());
        deviceFpRef.current = fp;
        const queryString = buildStudentRecognizeQuery(location as any, fp);
        if (cancelled) return;
        const wsPath = `/ws/student-recognize/${sessionId}/${encodeURIComponent(rollNumber.trim())}${queryString ? `?${queryString}` : ""}`;
        const ws = new WebSocket(buildWsUrl(API_URL, wsPath));
        wsRef.current = ws;

        ws.onopen = () => {
          if (cancelled) {
            ws.close();
            return;
          }
          wsErrorCountRef.current = 0;
          restFallbackRef.current = false;
          inFlightRef.current = false;
          void pumpStudentFrame();
        };

        ws.onmessage = async (event) => {
          if (cancelled) return;
          inFlightRef.current = false;
          if (event.data === "pong") return;

          try {
            const data = JSON.parse(event.data);
            const vid = webcamRef.current?.video;
            await handleStudentRecognitionResponse(
              data,
              vid?.videoWidth || 480,
              vid?.videoHeight || 270
            );
          } catch (e) {
            console.error("Invalid student WS payload:", e);
          }

          window.setTimeout(() => {
            if (!cancelled) void pumpStudentFrame();
          }, 20);
        };

        ws.onerror = () => {
          wsErrorCountRef.current += 1;
          if (wsErrorCountRef.current >= 2) {
            restFallbackRef.current = true;
          }
        };

        ws.onclose = () => {
          inFlightRef.current = false;
          if (wsRef.current === ws) {
            wsRef.current = null;
          }
          if (!cancelled) {
            wsErrorCountRef.current += 1;
            if (wsErrorCountRef.current >= 2) {
              restFallbackRef.current = true;
            }
            reconnectTimer = window.setTimeout(() => {
              void connectWs();
            }, 3000);
          }
        };
      } catch (err) {
        console.error("Failed to open student WebSocket:", err);
        restFallbackRef.current = true;
      }
    };

    void connectWs();

    const pumpInterval = window.setInterval(() => {
      if (inFlightRef.current && performance.now() - lastSentAtRef.current > 4000) {
        inFlightRef.current = false;
      }
      if (!inFlightRef.current) {
        void pumpStudentFrame();
      }
    }, 120);

    return () => {
      cancelled = true;
      window.clearInterval(pumpInterval);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      inFlightRef.current = false;
    };
  }, [
    step,
    isRecognized,
    isCameraReady,
    sessionInfo,
    location,
    studentEnrolled,
    sessionId,
    rollNumber,
    pumpStudentFrame,
    handleStudentRecognitionResponse,
  ]);

  const switchCamera = () => {
    setFacingMode(prev => prev === 'user' ? 'environment' : 'user');
    setIsCameraReady(false);
  };

  const retryLocation = () => {
    setLocationError(null);
    setIsWithinClassroom(null);
    requestLocation();
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#0F0F10]">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  // Error state
  if (step === 'error') {
    return (
      <div className="min-h-screen bg-[#0F0F10] text-white p-4 sm:p-6">
        <div className="max-w-md mx-auto pt-20">
          <Card className="p-8 text-center border-red-500/20 bg-red-500/5">
            <AlertCircle className="w-16 h-16 text-red-500 mx-auto mb-4" />
            <h2 className="text-xl font-bold mb-2">Attendance Failed</h2>
            <p className="text-white/60 mb-6">{error}</p>
            <Button onClick={() => window.location.reload()} className="w-full">
              Try Again
            </Button>
          </Card>
        </div>
      </div>
    );
  }

  // Link Expired / Session Ended state
  if (step === 'link_expired') {
    return (
      <div className="min-h-screen bg-[#0F0F10] text-white p-4 sm:p-6">
        <div className="max-w-md mx-auto pt-20">
          <Card className="p-8 text-center border-orange-500/20 bg-orange-500/5">
            <AlertCircle className="w-16 h-16 text-orange-500 mx-auto mb-4" />
            <h2 className="text-xl font-bold mb-2">Link Expired</h2>
            <p className="text-white/60 mb-6">{error || "This link is no longer valid. The session may have ended or the link has expired."}</p>
            <p className="text-white/40 text-sm mb-4">Please contact your teacher for a valid attendance link.</p>
          </Card>
        </div>
      </div>
    );
  }

  // Already Marked state
  if (step === 'already_marked') {
    return (
      <div className="min-h-screen bg-[#0F0F10] text-white p-4 sm:p-6">
        <div className="max-w-md mx-auto pt-20">
          <Card className="p-8 text-center border-green-500/20 bg-green-500/5">
            <CheckCircle2 className="w-16 h-16 text-green-500 mx-auto mb-4" />
            <h2 className="text-xl font-bold mb-2">Attendance Already Marked!</h2>
            <p className="text-white/60 mb-2">
              Your attendance has already been recorded for this session.
            </p>
            {markedStudentName && (
              <p className="text-white mb-4">
                Welcome back, <span className="font-semibold text-white">{markedStudentName}</span>!
              </p>
            )}
            <p className="text-white/40 text-sm mb-6">
              Redirecting to attendance list in 5 seconds...
            </p>
            <Button 
              onClick={() => navigate(`/student/view/${sessionId}?marked=true&name=${encodeURIComponent(markedStudentName || '')}&roll=${encodeURIComponent(markedRollNumber || '')}`)} 
              className="w-full"
            >
              View Attendance Now
            </Button>
          </Card>
        </div>
      </div>
    );
  }

  const geofencingEnabled = isSessionGeofencingEnabled(sessionInfo);

  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* Sticky Header */}
      <header className="sticky top-0 z-50 bg-background border-b border-border safe-top">
        <div className="max-w-md mx-auto flex items-center justify-between gap-2 h-14 px-4">
          <div className="flex items-center gap-2 min-w-0">
            <Button
              variant="ghost"
              size="icon"
              aria-label="Go back"
              onClick={() => navigate(-1)}
              className="h-10 w-10 shrink-0 text-muted-foreground hover:text-foreground touch-manipulation"
            >
              <X className="h-5 w-5" />
            </Button>
            <div className="min-w-0">
              <h1 className="text-base font-bold font-poppins truncate">Mark Attendance</h1>
              {sessionInfo && (
                <p className="text-muted-foreground text-xs truncate">
                  {sessionInfo.subject} • {sessionInfo.branch} {sessionInfo.year}
                </p>
              )}
            </div>
          </div>
          {!geofencingEnabled && (
            <span className="shrink-0 text-[10px] font-semibold px-2 py-1 rounded-md bg-card border border-border text-muted-foreground">
              GPS Off
            </span>
          )}
        </div>
      </header>

      <main className="max-w-md mx-auto px-4 py-6">
        {/* Step 1: Roll Number Input */}
        {step === 'input' && (
          <Card className="p-6 space-y-6 bg-card border-border">
            <div className="text-center mb-6">
              <div className="w-16 h-16 bg-primary/10 rounded-full flex items-center justify-center mx-auto mb-4">
                <User className="w-8 h-8 text-primary" />
              </div>
              <h2 className="text-xl font-semibold mb-2">Enter Your Roll Number</h2>
              <p className="text-muted-foreground text-sm">
                {geofencingEnabled
                  ? "We'll verify your identity and location"
                  : "We'll verify your identity using face recognition"}
              </p>
            </div>
            
            <div className="space-y-4">
              <Input
                type="text"
                placeholder="e.g., 30"
                value={rollNumber}
                onChange={(e) => setRollNumber(e.target.value)}
                className="text-center text-lg h-12 bg-background border-border"
                onKeyDown={(e) => e.key === 'Enter' && requestLocation()}
              />
              <Button 
                onClick={requestLocation}
                className="w-full h-12 font-semibold"
                disabled={!rollNumber.trim()}
              >
                Continue
              </Button>
            </div>
          </Card>
        )}

        {/* Step 2: Location Validation */}
        {step === 'location' && (
          <Card className="p-6 space-y-6">
            <div className="text-center">
              <div className="w-16 h-16 bg-primary/10 rounded-full flex items-center justify-center mx-auto mb-4">
                <MapPin className="w-8 h-8 text-primary" />
              </div>
              <h2 className="text-xl font-semibold mb-2">Verifying Location</h2>
              <p className="text-white/60 text-sm">Please allow location access</p>
            </div>

            {locationError ? (
              <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-4">
                <div className="flex items-start gap-3">
                  <AlertCircle className="w-5 h-5 text-red-500 flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="text-red-400 font-medium mb-1">Location Error</p>
                    <p className="text-white/60 text-sm">{locationError}</p>
                  </div>
                </div>
                <Button 
                  onClick={retryLocation}
                  variant="outline"
                  className="w-full mt-4 border-red-500/50 text-red-500"
                >
                  Retry Location
                </Button>
              </div>
            ) : !location || isWithinClassroom === null ? (
              <div className="flex flex-col items-center justify-center py-8">
                <Loader2 className="w-8 h-8 animate-spin text-primary mb-4" />
                <p className="text-white/60 text-sm">Verifying your location...</p>
              </div>
            ) : isWithinClassroom === false ? (
              <div className="bg-yellow-500/10 border border-yellow-500/20 rounded-lg p-4">
                <div className="flex items-start gap-3">
                  <AlertCircle className="w-5 h-5 text-yellow-500 flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="text-yellow-400 font-medium mb-1">Too Far From Classroom</p>
                    <p className="text-white/60 text-sm">
                      You're {distanceFromClassroom?.toFixed(1)}m away. Please move closer to the classroom.
                    </p>
                  </div>
                </div>
                <Button 
                  onClick={retryLocation}
                  variant="outline"
                  className="w-full mt-4 border-yellow-500/50 text-yellow-500"
                >
                  Check Location Again
                </Button>
              </div>
            ) : (
              <div className="bg-green-500/10 border border-green-500/20 rounded-lg p-4">
                <div className="flex items-center gap-3 mb-4">
                  <CheckCircle2 className="w-5 h-5 text-green-500" />
                  <div>
                    <p className="text-green-400 font-medium">Location Verified</p>
                    <p className="text-white/60 text-sm">
                      You're {distanceFromClassroom?.toFixed(1)}m from the classroom
                    </p>
                  </div>
                </div>
                <Button 
                  onClick={() => setStep('camera')}
                  className="w-full bg-green-600 hover:bg-green-700 text-white"
                >
                  Continue to Camera
                </Button>
              </div>
            )}
          </Card>
        )}

        {/* Step 3: Auto Camera Capture - NO BUTTON */}
        {step === 'camera' && (
          <div className="space-y-4">
            <Card className="p-4">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <Shield className="w-5 h-5 text-primary" />
                  <span className="text-sm font-medium">
                    {isRecognized ? 'Face Verified!' : faceDetected ? 'Scanning Face...' : 'Position Your Face'}
                  </span>
                </div>
                <Button 
                  variant="outline" 
                  size="sm"
                  onClick={switchCamera}
                  className="text-xs"
                  disabled={isRecognized}
                >
                  Flip Camera
                </Button>
              </div>

              {/* Status Indicator */}
              <div className="mb-4">
                {isRecognized ? (
                  <div className="bg-green-500/20 border border-green-500/50 rounded-lg p-3 text-center">
                    <CheckCircle2 className="w-6 h-6 text-green-500 mx-auto mb-1" />
                    <p className="text-green-400 text-sm font-medium">Attendance Marked!</p>
                    <p className="text-white/60 text-xs">Redirecting...</p>
                  </div>
                ) : livenessMessage ? (
                  <div className="bg-red-500/20 border border-red-500/50 rounded-lg p-3 text-center">
                    <AlertCircle className="w-6 h-6 text-red-500 mx-auto mb-1" />
                    <p className="text-red-400 text-sm font-medium">{livenessMessage}</p>
                  </div>
                ) : faceDetected ? (
                  <div className="bg-yellow-500/20 border border-yellow-500/50 rounded-lg p-3 text-center">
                    <Loader2 className="w-6 h-6 text-yellow-500 mx-auto mb-1 animate-spin" />
                    <p className="text-yellow-400 text-sm">Verifying face...</p>
                    {confidence > 0 && (
                      <p className="text-white/40 text-xs">Confidence: {confidence.toFixed(1)}%</p>
                    )}
                  </div>
                ) : (
                  <div className="bg-blue-500/20 border border-blue-500/50 rounded-lg p-3 text-center">
                    <div className="w-6 h-6 border-2 border-blue-500 border-t-transparent rounded-full animate-spin mx-auto mb-1" />
                    <p className="text-blue-400 text-sm">Looking for face...</p>
                  </div>
                )}
              </div>

              {cameraError ? (
                <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-4 text-center">
                  <AlertCircle className="w-8 h-8 text-red-500 mx-auto mb-2" />
                  <p className="text-red-400 text-sm">{cameraError}</p>
                </div>
              ) : (
                <div className="relative aspect-[3/4] bg-black rounded-lg overflow-hidden flex items-center justify-center">
                  <Webcam
                    audio={false}
                    ref={webcamRef}
                    screenshotFormat="image/jpeg"
                    videoConstraints={{
                      facingMode: { ideal: facingMode },
                      width: { ideal: 1280 },
                      height: { ideal: 720 },
                    }}
                    onUserMedia={() => {
                      setIsCameraReady(true);
                      setCameraError(null);
                    }}
                    onUserMediaError={(err) => {
                      console.error("Camera error:", err);
                      setCameraError("Camera access denied. Please allow camera permissions.");
                    }}
                    className="w-full h-full object-cover"
                  />
                  
                  {!isCameraReady && !cameraError && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/80 z-30">
                      <Loader2 className="w-8 h-8 animate-spin text-primary" />
                      <p className="text-white/60 text-sm ml-2">Starting camera...</p>
                    </div>
                  )}

                  <canvas
                    ref={canvasRef}
                    className="absolute inset-0 w-full h-full z-20 pointer-events-none"
                  />
                  
                  {/* Visual Guide Overlay (similar to CameraRecognition) */}
                  <div className="absolute inset-0 border-[16px] sm:border-[32px] border-black/40 flex items-center justify-center pointer-events-none z-10">
                    <div className="w-56 h-72 sm:w-64 sm:h-80 border-2 border-white/30 rounded-[36px] relative">
                      <div className="absolute top-0 left-0 w-8 h-8 border-t-4 border-l-4 border-primary rounded-tl-xl" />
                      <div className="absolute top-0 right-0 w-8 h-8 border-t-4 border-r-4 border-primary rounded-tr-xl" />
                      <div className="absolute bottom-0 left-0 w-8 h-8 border-b-4 border-l-4 border-primary rounded-bl-xl" />
                      <div className="absolute bottom-0 right-0 w-8 h-8 border-b-4 border-r-4 border-primary rounded-br-xl" />
                    </div>
                  </div>
                </div>
              )}
            </Card>

            <div className="text-center text-white/40 text-xs space-y-1">
              <p>Auto-detecting your face...</p>
              <p>Hold still while we verify your identity</p>
            </div>
          </div>
        )}
      </main>
    </div>
  );
};

export default StudentCapture;
