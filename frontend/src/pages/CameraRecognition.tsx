import { useEffect, useRef, useState, useCallback } from "react";
import { useParams, useNavigate } from "react-router-dom";
import Webcam from "react-webcam";
import { apiFetch, getStoredUser } from "@/lib/api";
import { buildWsUrl, captureVideoFrameBlob, shouldDispatchFrame } from "@/lib/faceStream";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { toast } from "sonner";
import { Loader2, Camera, X, CheckCircle2, UserCheck, RotateCcw } from "lucide-react";

import { API_URL } from "@/config";

const CameraRecognition = () => {
  const { sessionId } = useParams();
  const navigate = useNavigate();
  const webcamRef = useRef<Webcam>(null);
  const [loading, setLoading] = useState(true);
  const [lastMatch, setLastMatch] = useState<any>(null);
  const [lastSuccessfullyMarked, setLastSuccessfullyMarked] = useState<any>(null);
  const [isCameraReady, setIsCameraReady] = useState(false);
  const [detections, setDetections] = useState<any[]>([]);
  const [isRecognized, setIsRecognized] = useState(false);
  const [isCameraActive, setIsCameraActive] = useState(false); // Default to false
  const [isProcessing, setIsProcessing] = useState(false); // Control start/stop
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [isTeacher, setIsTeacher] = useState(false);
  const [totalStudents, setTotalStudents] = useState<number>(0);
  const [presentCount, setPresentCount] = useState<number>(0);
  const [sessionInfo, setSessionInfo] = useState<any>(null);

  // Streaming refs
  const workCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const thumbCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const prevGrayRef = useRef<Uint8Array | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const inFlightRef = useRef<boolean>(false);
  const lastSentAtRef = useRef<number>(0);
  const backoffUntilRef = useRef<number>(0);
  const wsErrorCountRef = useRef<number>(0);
  const restFallbackRef = useRef<boolean>(false);

  const isCameraActiveRef = useRef(isCameraActive);
  const isCameraReadyRef = useRef(isCameraReady);
  const isProcessingRef = useRef(isProcessing);
  isCameraActiveRef.current = isCameraActive;
  isCameraReadyRef.current = isCameraReady;
  isProcessingRef.current = isProcessing;

  const ensureCanvases = () => {
    if (!workCanvasRef.current) {
      workCanvasRef.current = document.createElement("canvas");
    }
    if (!thumbCanvasRef.current) {
      thumbCanvasRef.current = document.createElement("canvas");
    }
    return { workCanvas: workCanvasRef.current, thumbCanvas: thumbCanvasRef.current };
  };

  const switchCamera = () => {
    setFacingMode(prev => prev === 'user' ? 'environment' : 'user');
    setIsCameraReady(false);
    setTimeout(() => setIsCameraReady(true), 100);
  };

  const toggleProcessing = () => {
    if (!isCameraActive) {
      setIsCameraActive(true);
      setIsProcessing(true);
    } else {
      setIsProcessing(!isProcessing);
    }
  };

  const checkSession = useCallback(async () => {
    if (!sessionId) return;
    try {
      const session = await apiFetch(`/sessions/${sessionId}`);

      if (!session) {
        toast.error("Session not found");
        navigate("/dashboard");
        return;
      }

      setSessionInfo(session);

      if (session.status !== 'active') {
        toast.error("Session is no longer active.");
        navigate("/dashboard");
        return;
      }

      const [studentsRes, attendanceRes] = await Promise.all([
        apiFetch(`/sessions/${sessionId}/students`),
        apiFetch(`/sessions/${sessionId}/attendance`),
      ]);

      setTotalStudents(studentsRes.total_count ?? 0);
      setPresentCount(Array.isArray(attendanceRes) ? attendanceRes.length : 0);

      const user = getStoredUser();
      if (user && user.id === session.teacher_id) {
        setIsTeacher(true);
      }
    } catch (err) {
      console.error("Error checking session/access:", err);
    } finally {
      setLoading(false);
    }
  }, [sessionId, navigate]);

  useEffect(() => {
    checkSession();
  }, [checkSession]);

  const handleRecognitionResult = useCallback((result: any) => {
    if (!result) return;

    if (result.status === "error") {
      if (result.code === 403) {
        toast.error(result.message || "Access denied");
        navigate("/dashboard");
        return;
      }
      if (result.code === 503) {
        toast.error(result.message || "Service initializing", {
          description: "The face recognition models are still loading. This usually takes 1-2 minutes after deployment.",
          duration: 3000,
        });
        backoffUntilRef.current = performance.now() + 5000;
      }
      return;
    }

    if (result.status === "success") {
      const currentDetections = result.detections || [];
      setDetections(currentDetections);

      if (result.total_students) {
        setTotalStudents(result.total_students);
      }

      const matches = currentDetections.filter((d: any) => d.match).map((d: any) => d.match);
      if (matches.length > 0) {
        setIsRecognized(true);

        const newlyMarked = matches.filter((m: any) => m.status === "marked_now");
        if (newlyMarked.length > 0) {
          setPresentCount(prev => prev + newlyMarked.length);

          if (newlyMarked.length === 1) {
            toast.success(`Marked Present: ${newlyMarked[0].name}`, {
              icon: <UserCheck className="w-5 h-5 text-green-500" />,
              duration: 2000
            });
          } else {
            toast.success(`Marked ${newlyMarked.length} students present`, {
              icon: <UserCheck className="w-5 h-5 text-green-500" />,
              duration: 2000
            });
          }
          setLastSuccessfullyMarked(newlyMarked[0]);
        }

        setLastMatch(matches[0]);
      }
    }
  }, [navigate]);

  const sendViaRestFallback = useCallback(async (blob: Blob) => {
    if (!sessionId) return;
    const ext = blob.type === "image/webp" ? "webp" : "jpg";
    const formData = new FormData();
    formData.append("file", blob, `capture.${ext}`);

    const response = await fetch(`${API_URL}/recognize/${sessionId}`, {
      method: "POST",
      body: formData,
    });

    if (response.status === 403) {
      const errorData = await response.json();
      toast.error(errorData.detail || "Access denied");
      navigate("/dashboard");
      return;
    }

    if (response.status === 503) {
      const errorData = await response.json();
      const detail = errorData.detail;
      const msg = typeof detail === 'object' ? detail.message : (detail || "Service initializing");
      toast.error(msg, {
        description: "The face recognition models are still loading. This usually takes 1-2 minutes after deployment.",
        duration: 3000
      });
      backoffUntilRef.current = performance.now() + 5000;
      return;
    }

    const result = await response.json();
    handleRecognitionResult(result);
  }, [sessionId, navigate, handleRecognitionResult]);

  const pumpFrame = useCallback(async () => {
    if (
      !sessionId ||
      !isCameraActiveRef.current ||
      !isCameraReadyRef.current ||
      !isProcessingRef.current ||
      inFlightRef.current
    ) {
      return;
    }

    const nowMs = performance.now();
    if (nowMs < backoffUntilRef.current) {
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
      const { workCanvas, thumbCanvas } = ensureCanvases();
      const payload = await captureVideoFrameBlob(
        video,
        workCanvas,
        thumbCanvas,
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
        // inFlightRef will be cleared by ws.onmessage (with safety timeout below)
      } else {
        await sendViaRestFallback(payload.blob);
        inFlightRef.current = false;
      }
    } catch (err) {
      console.error("Recognition stream error:", err);
      inFlightRef.current = false;
    }
  }, [sessionId, sendViaRestFallback]);

  // Persistent WebSocket + ACK-paced capture loop
  useEffect(() => {
    if (!sessionId || !isCameraActive || !isProcessing || !isCameraReady) {
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      inFlightRef.current = false;
      return;
    }

    let cancelled = false;
    let reconnectTimer: number | null = null;
    let ackSafetyTimer: number | null = null;

    const connectWs = () => {
      if (cancelled) return;
      try {
        const wsUrl = buildWsUrl(API_URL, `/ws/recognize/${sessionId}`);
        const ws = new WebSocket(wsUrl);
        wsRef.current = ws;

        ws.onopen = () => {
          if (cancelled) {
            ws.close();
            return;
          }
          wsErrorCountRef.current = 0;
          restFallbackRef.current = false;
          inFlightRef.current = false;
          void pumpFrame();
        };

        ws.onmessage = (event) => {
          if (cancelled) return;
          if (ackSafetyTimer !== null) {
            window.clearTimeout(ackSafetyTimer);
            ackSafetyTimer = null;
          }
          inFlightRef.current = false;
          if (event.data === "pong") return;

          try {
            const result = JSON.parse(event.data);
            handleRecognitionResult(result);
          } catch (e) {
            console.error("Invalid WS payload:", e);
          }
          window.setTimeout(() => {
            if (!cancelled) void pumpFrame();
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
            reconnectTimer = window.setTimeout(connectWs, 3000);
          }
        };
      } catch (err) {
        console.error("Failed to open WebSocket:", err);
        restFallbackRef.current = true;
      }
    };

    connectWs();

    const pumpInterval = window.setInterval(() => {
      if (inFlightRef.current && performance.now() - lastSentAtRef.current > 4000) {
        inFlightRef.current = false;
      }
      if (!inFlightRef.current) {
        void pumpFrame();
      }
    }, 120);

    return () => {
      cancelled = true;
      window.clearInterval(pumpInterval);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (ackSafetyTimer !== null) window.clearTimeout(ackSafetyTimer);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      inFlightRef.current = false;
    };
  }, [sessionId, isCameraActive, isProcessing, isCameraReady, pumpFrame, handleRecognitionResult]);

  // Effect to clear boxes after a short delay
  useEffect(() => {
    if (detections.length > 0) {
      const timer = setTimeout(() => {
        setDetections([]);
        setIsRecognized(false);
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

    const video = webcamRef.current.video;
    if (video) {
      const { clientWidth, clientHeight } = video;
      canvas.width = clientWidth;
      canvas.height = clientHeight;
      
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      
      detections.forEach((detection) => {
        const [nx1, ny1, nx2, ny2] = detection.normalized_bbox || [0,0,0,0];
        
        const scaledX1 = nx1 * clientWidth;
        const scaledY1 = ny1 * clientHeight;
        const scaledX2 = nx2 * clientWidth;
        const scaledY2 = ny2 * clientHeight;
        
        const width = scaledX2 - scaledX1;
        const height = scaledY2 - scaledY1;
        
        const match = detection.match;
        
        let primaryColor = '#ef4444'; // Red for unknown
        
        if (match) {
          if (match.status === "marked_now") {
            primaryColor = '#22c55e'; // Green
          } else if (match.status === "already_marked") {
            primaryColor = '#3b82f6'; // Blue
          } else {
            primaryColor = '#eab308'; // Yellow
          }
        }

        // 1. Draw Corner Markers
        ctx.strokeStyle = primaryColor;
        ctx.lineWidth = 4;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        
        const cornerSize = Math.min(width, height) * 0.2;
        
        ctx.beginPath();
        ctx.moveTo(scaledX1, scaledY1 + cornerSize);
        ctx.lineTo(scaledX1, scaledY1);
        ctx.lineTo(scaledX1 + cornerSize, scaledY1);
        ctx.stroke();
        
        ctx.beginPath();
        ctx.moveTo(scaledX2 - cornerSize, scaledY1);
        ctx.lineTo(scaledX2, scaledY1);
        ctx.lineTo(scaledX2, scaledY1 + cornerSize);
        ctx.stroke();
        
        ctx.beginPath();
        ctx.moveTo(scaledX1, scaledY2 - cornerSize);
        ctx.lineTo(scaledX1, scaledY2);
        ctx.lineTo(scaledX1 + cornerSize, scaledY2);
        ctx.stroke();
        
        ctx.beginPath();
        ctx.moveTo(scaledX2 - cornerSize, scaledY2);
        ctx.lineTo(scaledX2, scaledY2);
        ctx.lineTo(scaledX2, scaledY2 - cornerSize);
        ctx.stroke();

        // 2. Label Background
        if (match) {
          const labelPadding = 12;
          const fontSize = 14;
          ctx.font = `bold ${fontSize}px font-poppins, sans-serif`;
          
          const rollText = match.roll_no ? `Roll: ${match.roll_no}` : '';
          const nameText = match.name;
          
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

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-black">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0F0F10] text-white">
      {/* Sticky Header */}
      <header className="sticky top-0 z-50 bg-[#0F0F10] border-b border-border safe-top">
        <div className="max-w-2xl mx-auto flex items-center justify-between gap-2 h-14 px-3 sm:px-4">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Close camera"
            onClick={() => navigate(-1)}
            className="h-10 w-10 shrink-0 text-white hover:bg-white/10 touch-manipulation"
          >
            <X className="h-5 w-5" />
          </Button>
          <div className="flex-1 min-w-0 text-center">
            <h1 className="text-base sm:text-lg font-bold font-poppins truncate">
              {sessionInfo?.subject || "Active Session"}
            </h1>
            <p className="text-white/60 text-[11px] truncate">
              {sessionInfo ? `${sessionInfo.branch} • ${sessionInfo.year} • Div ${sessionInfo.division}` : "Real-time Recognition"}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0 min-w-[40px] justify-end">
            {isCameraActive && (
              <Button 
                variant="outline" 
                size="sm" 
                className={`text-xs h-9 px-3 sm:px-4 border-2 touch-manipulation ${isProcessing ? 'border-red-500 text-red-500 hover:bg-red-500/10' : 'border-green-500 text-green-500 hover:bg-green-500/10'}`}
                onClick={toggleProcessing}
              >
                {isProcessing ? 'Stop' : 'Start'}
              </Button>
            )}
          </div>
        </div>
      </header>

      <div className="max-w-2xl mx-auto p-4 sm:p-6 space-y-4 sm:space-y-6">

        {/* Camera Feed Section */}
        <div className="space-y-4">
          {cameraError && (
            <div className="bg-red-500/10 border border-red-500/20 p-4 rounded-xl text-sm text-red-400 space-y-2">
              <p className="font-bold flex items-center gap-2">
                <X className="w-4 h-4" /> Camera Access Blocked
              </p>
              <p className="text-xs opacity-80">
                Browsers block camera on HTTP (except localhost). To fix this:
              </p>
              <ul className="list-disc list-inside text-[10px] space-y-1 opacity-70">
                <li>Use HTTPS (e.g., ngrok or deploy the site)</li>
                <li>On Android Chrome: Go to <code className="bg-black/20 px-1">chrome://flags</code>, search for "unsafely-treat-insecure-origin-as-secure", add your PC's IP, and enable it.</li>
              </ul>
            </div>
          )}
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium text-white/60 flex items-center gap-2">
              <Camera className="w-4 h-4" />
              Camera Feed
            </h2>
            <div className="flex gap-2">
              {isCameraActive && (
                <Button 
                  variant="outline" 
                  size="sm" 
                  className="text-xs h-7 px-2 border-blue-500/50 text-blue-500 hover:bg-blue-500/10"
                  onClick={switchCamera}
                  title={`Switch to ${facingMode === 'user' ? 'back' : 'front'} camera`}
                >
                  <RotateCcw className="w-3 h-3" />
                  <span className="hidden sm:inline ml-1">Flip</span>
                </Button>
              )}
              <Button 
                variant="outline" 
                size="sm" 
                className={`text-xs h-7 px-3 ${isCameraActive ? 'border-red-500/50 text-red-500 hover:bg-red-500/10' : 'border-green-500/50 text-green-500 hover:bg-green-500/10'}`}
                onClick={() => {
                  const next = !isCameraActive;
                  setIsCameraActive(next);
                  if (!next) {
                    setIsCameraReady(false);
                    setIsProcessing(false);
                    setDetections([]);
                  }
                }}
              >
                {isCameraActive ? "Stop Camera" : "Start Camera"}
              </Button>
            </div>
          </div>

          <Card className="overflow-hidden border-2 border-primary/20 bg-card/10 backdrop-blur-xl relative aspect-[9/16] sm:aspect-video flex items-center justify-center">
            {isCameraActive ? (
              <>
                <Webcam
                  audio={false}
                  ref={webcamRef}
                  screenshotFormat="image/jpeg"
                  videoConstraints={{
                    facingMode: facingMode,
                    width: 1280,
                    height: 720
                  }}
                  onUserMedia={() => {
                    setIsCameraReady(true);
                    setCameraError(null);
                  }}
                  onUserMediaError={(err) => {
                    console.error("Camera error:", err);
                    setCameraError(err.toString());
                    toast.error("Camera access failed", {
                      description: "Check if you are on HTTPS or localhost."
                    });
                  }}
                  className="w-full h-full object-cover"
                />
                <canvas
                  ref={canvasRef}
                  className="absolute inset-0 w-full h-full z-20 pointer-events-none"
                />
                <div className="absolute inset-0 border-[20px] sm:border-[40px] border-black/40 flex items-center justify-center pointer-events-none">
                  <div className="w-72 h-96 sm:w-64 sm:h-80 border-2 border-white/30 rounded-[40px] relative">
                    <div className="absolute top-0 left-0 w-8 h-8 border-t-4 border-l-4 border-primary rounded-tl-xl" />
                    <div className="absolute top-0 right-0 w-8 h-8 border-t-4 border-r-4 border-primary rounded-tr-xl" />
                    <div className="absolute bottom-0 left-0 w-8 h-8 border-b-4 border-l-4 border-primary rounded-bl-xl" />
                    <div className="absolute bottom-0 right-0 w-8 h-8 border-b-4 border-r-4 border-primary rounded-br-xl" />
                  </div>
                </div>
              </>
            ) : (
              <div className="flex flex-col items-center gap-4 text-white/40">
                <div className="p-4 rounded-full bg-white/5 border border-white/10">
                  <Camera className="w-12 h-12 opacity-20" />
                </div>
                <p className="text-sm font-medium">
                  {!isCameraActive ? "Camera is inactive" : "Processing is stopped"}
                </p>
                <Button 
                  variant="outline" 
                  size="sm" 
                  className="border-primary text-primary hover:bg-primary/10"
                  onClick={toggleProcessing}
                >
                  {!isCameraActive ? "Enable Camera" : "Resume Recognition"}
                </Button>
              </div>
            )}
          </Card>
        </div>

        {/* Recognition Status Area */}
        <div className="space-y-4">
          {/* Progress Bar */}
          <div className="space-y-2">
            <div className="flex justify-between text-xs font-medium text-white/60">
              <span>Attendance Progress</span>
              <span>{presentCount} / {totalStudents} Students</span>
            </div>
            <div className="h-2 w-full bg-white/5 rounded-full overflow-hidden border border-white/10">
              <div 
                className="h-full bg-primary transition-all duration-500 ease-out"
                style={{ width: `${totalStudents > 0 ? (presentCount / totalStudents) * 100 : 0}%` }}
              />
            </div>
          </div>

          <div className="text-center">
            {lastMatch ? (
              <div className={`px-6 py-4 rounded-2xl animate-in fade-in slide-in-from-bottom-4 border ${
                lastMatch.status === "already_marked" 
                  ? "bg-blue-500/10 border-blue-500/20" 
                  : "bg-green-500/10 border-green-500/20"
              }`}>
                <p className={`${
                  lastMatch.status === "already_marked" ? "text-blue-500" : "text-green-500"
                } text-sm font-medium mb-1`}>
                  {lastMatch.status === "already_marked" ? "Already Marked" : "Successfully Marked"}
                </p>
                <h3 className="text-white text-xl font-bold">
                  Roll: {lastMatch.roll_no}
                </h3>
                <p className="text-white/60 font-medium text-sm mt-1">({lastMatch.name})</p>
              </div>
            ) : lastSuccessfullyMarked ? (
              <div className="bg-white/5 border border-white/10 px-6 py-4 rounded-2xl animate-in fade-in slide-in-from-bottom-4 text-center">
                <p className="text-white/60 text-sm font-medium mb-1">Recent Activity</p>
                <h3 className="text-white text-lg font-bold">
                  Roll: <span className="text-primary">{lastSuccessfullyMarked.roll_no}</span>
                </h3>
                <p className="text-white/40 text-xs mt-1">{lastSuccessfullyMarked.name}</p>
              </div>
            ) : (
              <p className="text-white/60 text-sm">Position your face within the frame to mark attendance</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default CameraRecognition;
