import { useEffect, useRef, useState, useCallback, useMemo } from "react";
import { useParams, useNavigate } from "react-router-dom";
import Webcam from "react-webcam";
import { apiFetch, getStoredUser } from "@/lib/api";
import {
  buildWsUrl,
  encodeVideoFrameBlob,
  getScanPresetConfig,
  probeVideoFrameMetrics,
  projectNormalizedBboxToViewport,
  shouldDispatchFrame,
  TeacherScanPreset,
} from "@/lib/faceStream";
import {
  CLASSROOM_SECTOR_ORDER,
  createInitialPanCoachState,
  getDetectionCalloutLabel,
  inferDetectionQuality,
  recordPanBlurSkip,
  updatePanCoachFromFrame,
  type PanCoachState,
} from "@/lib/panCoach";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import {
  Loader2,
  Camera,
  X,
  CheckCircle2,
  UserCheck,
  RotateCcw,
  Users,
  Search,
  Pause,
  Play,
  ScanLine,
  ArrowLeft,
  ArrowRight,
  Crosshair,
  ZoomIn,
  ChevronDown,
  ChevronUp,
  RefreshCw,
} from "lucide-react";

import { API_URL } from "@/config";

interface MarkedStudentItem {
  id: string;
  name: string;
  roll_no: string;
}

const CameraRecognition = () => {
  const { sessionId } = useParams();
  const navigate = useNavigate();
  const webcamRef = useRef<Webcam>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [loading, setLoading] = useState(true);
  const [lastMatch, setLastMatch] = useState<any>(null);
  const [recentMarked, setRecentMarked] = useState<MarkedStudentItem[]>([]);
  const [isCameraReady, setIsCameraReady] = useState(false);
  const [detections, setDetections] = useState<any[]>([]);
  const [isCameraActive, setIsCameraActive] = useState(true);
  const [isProcessing, setIsProcessing] = useState(true);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<"user" | "environment">("environment");
  const [scanPreset, setScanPreset] = useState<TeacherScanPreset>("sweep");
  const [panCoach, setPanCoach] = useState<PanCoachState>(() => createInitialPanCoachState());
  const [showCoverageMap, setShowCoverageMap] = useState(true);

  const [isTeacher, setIsTeacher] = useState(false);
  const [totalStudents, setTotalStudents] = useState<number>(0);
  const [allStudents, setAllStudents] = useState<any[]>([]);
  const [markedIds, setMarkedIds] = useState<Set<string>>(() => new Set());
  const [sessionInfo, setSessionInfo] = useState<any>(null);
  const cameraFallbackTriedRef = useRef<boolean>(false);

  // Quick manual finish dialog for any remaining occluded students
  const [isRemainingOpen, setIsRemainingOpen] = useState(false);
  const [remainingSearch, setRemainingSearch] = useState("");
  const [manualSelection, setManualSelection] = useState<string[]>([]);
  const [isMarkingManual, setIsMarkingManual] = useState(false);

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
  const markedIdsRef = useRef<Set<string>>(new Set());
  const totalStudentsRef = useRef<number>(0);
  const lastFrameMetricsRef = useRef<{ laplacianVar: number; meanLuma: number }>({
    laplacianVar: 60,
    meanLuma: 110,
  });

  const isCameraActiveRef = useRef(isCameraActive);
  const isCameraReadyRef = useRef(isCameraReady);
  const isProcessingRef = useRef(isProcessing);
  const facingModeRef = useRef(facingMode);
  const scanPresetRef = useRef(scanPreset);
  const presetConfigRef = useRef(getScanPresetConfig(scanPreset));

  isCameraActiveRef.current = isCameraActive;
  isCameraReadyRef.current = isCameraReady;
  isProcessingRef.current = isProcessing;
  facingModeRef.current = facingMode;
  scanPresetRef.current = scanPreset;
  totalStudentsRef.current = totalStudents;
  presetConfigRef.current = getScanPresetConfig(scanPreset);

  const presetConfig = useMemo(() => getScanPresetConfig(scanPreset), [scanPreset]);
  const presentCount = markedIds.size;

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
    setFacingMode((prev) => (prev === "user" ? "environment" : "user"));
    setIsCameraReady(false);
    setDetections([]);
    prevGrayRef.current = null;
  };

  const handlePresetChange = (nextPreset: TeacherScanPreset) => {
    setScanPreset(nextPreset);
    prevGrayRef.current = null;
    if (nextPreset === "single") {
      setFacingMode("user");
    } else {
      setFacingMode("environment");
      setPanCoach((prev) => ({
        ...prev,
        suggestDeepMode: nextPreset === "deep" ? false : prev.suggestDeepMode,
        message:
          nextPreset === "deep"
            ? "Deep Room active — sweep slowly across back rows"
            : "Pan steadily left to right across the classroom",
        subtext:
          nextPreset === "deep"
            ? "Higher capture detail enabled for distant benches"
            : "Hold 1s whenever amber boxes appear on back rows",
      }));
    }
  };

  const resetSweepMap = () => {
    setPanCoach(createInitialPanCoachState());
    toast.success("Classroom sweep map reset for a fresh pass");
  };

  const toggleProcessing = () => {
    if (!isCameraActive) {
      setIsCameraActive(true);
      setIsProcessing(true);
    } else {
      setIsProcessing((prev) => !prev);
    }
  };

  const checkSession = useCallback(async () => {
    if (!sessionId) return;
    try {
      const [session, studentsRes, attendanceRes] = await Promise.all([
        apiFetch(`/sessions/${sessionId}`),
        apiFetch(`/sessions/${sessionId}/students?include_descriptors=false`),
        apiFetch(`/sessions/${sessionId}/attendance`),
      ]);

      if (!session) {
        toast.error("Session not found");
        navigate("/dashboard");
        return;
      }

      setSessionInfo(session);

      if (session.status !== "active") {
        toast.error("Session is no longer active.");
        navigate("/dashboard");
        return;
      }

      const fetchedStudents = Array.isArray(studentsRes?.students) ? studentsRes.students : [];
      setAllStudents(fetchedStudents);
      setTotalStudents(studentsRes?.total_count ?? fetchedStudents.length);

      const initialMarked = new Set<string>();
      const initialRecent: MarkedStudentItem[] = [];
      if (Array.isArray(attendanceRes)) {
        for (const item of attendanceRes) {
          const sid = String(item.student_id);
          initialMarked.add(sid);
          initialRecent.push({
            id: sid,
            name: item.name || "Student",
            roll_no: item.roll_no || "N/A",
          });
        }
      }
      markedIdsRef.current = initialMarked;
      setMarkedIds(initialMarked);
      setRecentMarked(initialRecent.slice(-8).reverse());

      const user = getStoredUser();
      if (user && user.id === session.teacher_id) {
        setIsTeacher(true);
      }
    } catch (err) {
      console.error("Error checking session/access:", err);
      toast.error("Unable to load session camera");
    } finally {
      setLoading(false);
    }
  }, [sessionId, navigate]);

  useEffect(() => {
    checkSession();
  }, [checkSession]);

  const handleRecognitionResult = useCallback(
    (result: any) => {
      if (!result) return;

      if (result.status === "error") {
        if (result.code === 403) {
          toast.error(result.message || "Access denied");
          navigate("/dashboard");
          return;
        }
        if (result.code === 503) {
          toast.error(result.message || "Service initializing", {
            description: "The face recognition models are still loading.",
            duration: 3000,
          });
          backoffUntilRef.current = performance.now() + 5000;
        }
        return;
      }

      if (result.status === "success") {
        const currentDetections = result.detections || [];
        setDetections(currentDetections);

        const resolvedTotal =
          typeof result.total_students === "number" && result.total_students > 0
            ? result.total_students
            : totalStudentsRef.current;

        if (typeof result.total_students === "number" && result.total_students > 0) {
          setTotalStudents(result.total_students);
          totalStudentsRef.current = result.total_students;
        }

        const matches = currentDetections
          .filter((d: any) => d.match)
          .map((d: any) => d.match);

        let latestPresentCount = markedIdsRef.current.size;

        if (matches.length > 0) {
          const newlyAdded: MarkedStudentItem[] = [];
          const nextMarkedSet = new Set(markedIdsRef.current);

          for (const m of matches) {
            const sid = String(m.id);
            if (!nextMarkedSet.has(sid)) {
              nextMarkedSet.add(sid);
              newlyAdded.push({
                id: sid,
                name: m.name,
                roll_no: m.roll_no || "N/A",
              });
            }
          }

          if (newlyAdded.length > 0) {
            markedIdsRef.current = nextMarkedSet;
            latestPresentCount = nextMarkedSet.size;
            setMarkedIds(nextMarkedSet);
            setRecentMarked((prev) => {
              const seen = new Set(newlyAdded.map((item) => item.id));
              return [...newlyAdded, ...prev.filter((p) => !seen.has(p.id))].slice(0, 12);
            });

            if (newlyAdded.length === 1) {
              toast.success(`Marked: Roll ${newlyAdded[0].roll_no} (${newlyAdded[0].name})`, {
                icon: <UserCheck className="w-5 h-5 text-green-500" />,
                duration: 1800,
              });
            } else {
              toast.success(`Marked ${newlyAdded.length} students present`, {
                icon: <UserCheck className="w-5 h-5 text-green-500" />,
                duration: 2000,
              });
            }
          }

          setLastMatch(matches[0]);
        }

        setPanCoach((prev) =>
          updatePanCoachFromFrame(prev, {
            detections: currentDetections,
            backendSummary: result.pan_coach || null,
            scanPreset: scanPresetRef.current,
            presentCount: latestPresentCount,
            totalStudents: resolvedTotal,
            mirrorX: facingModeRef.current === "user",
            frameSharpness: lastFrameMetricsRef.current.laplacianVar,
            frameLuma: lastFrameMetricsRef.current.meanLuma,
            nowMs: performance.now(),
          })
        );
      }
    },
    [navigate]
  );

  const sendViaRestFallback = useCallback(
    async (blob: Blob, backendMode: string) => {
      if (!sessionId) return;
      const ext = blob.type === "image/webp" ? "webp" : "jpg";
      const formData = new FormData();
      formData.append("file", blob, `capture.${ext}`);

      const response = await fetch(
        `${API_URL}/recognize/${sessionId}?mode=${encodeURIComponent(backendMode)}`,
        {
          method: "POST",
          body: formData,
        }
      );

      if (response.status === 403) {
        const errorData = await response.json();
        toast.error(errorData.detail || "Access denied");
        navigate("/dashboard");
        return;
      }

      if (response.status === 503) {
        const errorData = await response.json();
        const detail = errorData.detail;
        const msg =
          typeof detail === "object" ? detail.message : detail || "Service initializing";
        toast.error(msg, {
          description: "The face recognition models are still loading.",
          duration: 3000,
        });
        backoffUntilRef.current = performance.now() + 5000;
        return;
      }

      const result = await response.json();
      handleRecognitionResult(result);
    },
    [sessionId, navigate, handleRecognitionResult]
  );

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
      const activePreset = presetConfigRef.current;

      // Fast <0.5ms luma/sharpness/motion check before spending time drawing or encoding full frame
      const probed = probeVideoFrameMetrics(video, thumbCanvas, prevGrayRef.current);
      if (!probed) {
        inFlightRef.current = false;
        return;
      }

      lastFrameMetricsRef.current = {
        laplacianVar: probed.laplacianVar,
        meanLuma: probed.meanLuma,
      };

      const decision = shouldDispatchFrame({
        nowMs: performance.now(),
        lastSentAtMs: lastSentAtRef.current,
        minIntervalMs: activePreset.minIntervalMs,
        heartbeatIntervalMs: activePreset.heartbeatIntervalMs,
        meanLuma: probed.meanLuma,
        laplacianVar: probed.laplacianVar,
        motionScore: probed.motionScore,
        minSharpness: activePreset.minSharpness,
        minMotion: activePreset.minMotion,
      });

      if (!decision.shouldSend) {
        if (decision.reason === "too_blurry") {
          setPanCoach((prev) => recordPanBlurSkip(prev, performance.now()));
        } else if (decision.reason === "rate_limit") {
          const waitMs = Math.max(8, activePreset.minIntervalMs - (performance.now() - lastSentAtRef.current));
          window.setTimeout(() => {
            if (!inFlightRef.current) void pumpFrame();
          }, waitMs);
        }
        prevGrayRef.current = probed.thumbGray;
        inFlightRef.current = false;
        return;
      }

      const encoded = await encodeVideoFrameBlob(video, workCanvas, {
        maxDim: activePreset.maxDim,
        quality: activePreset.quality,
      });

      if (!encoded) {
        inFlightRef.current = false;
        return;
      }

      prevGrayRef.current = probed.thumbGray;
      lastSentAtRef.current = performance.now();

      if (canUseWs && ws && ws.readyState === WebSocket.OPEN) {
        ws.send(encoded.blob);
      } else {
        await sendViaRestFallback(encoded.blob, activePreset.backendMode);
        inFlightRef.current = false;
      }
    } catch (err) {
      console.error("Recognition stream error:", err);
      inFlightRef.current = false;
    }
  }, [sessionId, sendViaRestFallback]);

  // Persistent WebSocket + zero-delay ACK-paced capture loop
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

    const connectWs = () => {
      if (cancelled) return;
      try {
        const wsUrl = buildWsUrl(
          API_URL,
          `/ws/recognize/${sessionId}?mode=${encodeURIComponent(presetConfig.backendMode)}`
        );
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
          inFlightRef.current = false;
          if (event.data === "pong") return;

          try {
            const result = JSON.parse(event.data);
            handleRecognitionResult(result);
          } catch (e) {
            console.error("Invalid WS payload:", e);
          }
          // Dispatch next sharp frame immediately without artificial pause
          void pumpFrame();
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
            reconnectTimer = window.setTimeout(connectWs, 2500);
          }
        };
      } catch (err) {
        console.error("Failed to open WebSocket:", err);
        restFallbackRef.current = true;
      }
    };

    connectWs();

    const pumpInterval = window.setInterval(() => {
      if (inFlightRef.current && performance.now() - lastSentAtRef.current > 3500) {
        inFlightRef.current = false;
      }
      if (!inFlightRef.current) {
        void pumpFrame();
      }
    }, 40);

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
    sessionId,
    isCameraActive,
    isProcessing,
    isCameraReady,
    presetConfig.backendMode,
    pumpFrame,
    handleRecognitionResult,
  ]);

  // Clear stale boxes shortly after face leaves frame
  useEffect(() => {
    if (detections.length > 0) {
      const timer = setTimeout(() => {
        setDetections([]);
      }, 1100);
      return () => clearTimeout(timer);
    }
  }, [detections]);

  // Draw object-cover-aligned bounding boxes & compact badges
  useEffect(() => {
    if (!canvasRef.current || !webcamRef.current) return;

    const canvas = canvasRef.current;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const video = webcamRef.current.video;
    if (!video) return;

    const { clientWidth, clientHeight, videoWidth, videoHeight } = video;
    if (clientWidth <= 0 || clientHeight <= 0) return;

    canvas.width = clientWidth;
    canvas.height = clientHeight;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const mirrorX = facingMode === "user";

    detections.forEach((detection) => {
      const norm = detection.normalized_bbox || [0, 0, 0, 0];
      const box = projectNormalizedBboxToViewport({
        normBbox: [norm[0] || 0, norm[1] || 0, norm[2] || 0, norm[3] || 0],
        videoWidth,
        videoHeight,
        viewportWidth: clientWidth,
        viewportHeight: clientHeight,
        mirrorX,
      });

      if (box.width < 6 || box.height < 6) return;

      const match = detection.match;
      const quality = inferDetectionQuality(detection, {
        mirrorX,
        frameSharpness: lastFrameMetricsRef.current.laplacianVar,
        frameLuma: lastFrameMetricsRef.current.meanLuma,
      });

      let primaryColor = "#f59e0b"; // Amber for unmatched / blurry / near-match
      if (match) {
        if (match.status === "marked_now") {
          primaryColor = "#22c55e"; // Green
        } else if (match.status === "already_marked") {
          primaryColor = "#3b82f6"; // Blue
        }
      } else if (quality.reason === "too_small" || quality.reason === "low_light") {
        primaryColor = "#fb7185"; // Rose for distant or shadowed blind spot
      }

      // Corner markers
      ctx.save();
      ctx.strokeStyle = primaryColor;
      ctx.lineWidth = match ? 3 : 2.5;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      if (!match) {
        ctx.setLineDash([5, 3]);
      }

      const cornerSize = Math.max(8, Math.min(box.width, box.height) * 0.24);

      ctx.beginPath();
      ctx.moveTo(box.x1, box.y1 + cornerSize);
      ctx.lineTo(box.x1, box.y1);
      ctx.lineTo(box.x1 + cornerSize, box.y1);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(box.x2 - cornerSize, box.y1);
      ctx.lineTo(box.x2, box.y1);
      ctx.lineTo(box.x2, box.y1 + cornerSize);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(box.x1, box.y2 - cornerSize);
      ctx.lineTo(box.x1, box.y2);
      ctx.lineTo(box.x1 + cornerSize, box.y2);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(box.x2 - cornerSize, box.y2);
      ctx.lineTo(box.x2, box.y2);
      ctx.lineTo(box.x2, box.y2 - cornerSize);
      ctx.stroke();
      ctx.restore();

      const compactLabel = match
        ? (() => {
            const rollText = match.roll_no ? `#${match.roll_no}` : "";
            const firstName = String(match.name || "").split(" ")[0];
            return rollText ? `${rollText} ${firstName}` : firstName;
          })()
        : getDetectionCalloutLabel(quality.reason);

      if (compactLabel) {
        ctx.font = match
          ? "600 12px Poppins, system-ui, sans-serif"
          : "600 11px Poppins, system-ui, sans-serif";
        const textWidth = ctx.measureText(compactLabel).width;
        const badgeW = textWidth + 14;
        const badgeH = match ? 24 : 21;

        const rawX = box.x1 + box.width / 2 - badgeW / 2;
        const badgeX = Math.max(6, Math.min(clientWidth - badgeW - 6, rawX));
        const rawY = box.y2 + 6;
        const badgeY =
          rawY + badgeH <= clientHeight - 6
            ? rawY
            : Math.max(6, box.y1 - badgeH - 6);

        ctx.save();
        ctx.fillStyle = "rgba(15, 15, 16, 0.88)";
        ctx.strokeStyle = primaryColor;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.roundRect(badgeX, badgeY, badgeW, badgeH, 6);
        ctx.fill();
        ctx.stroke();
        ctx.restore();

        ctx.fillStyle = match ? "#FFFFFF" : "#FEF3C7";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(compactLabel, badgeX + badgeW / 2, badgeY + badgeH / 2 + 0.5);
      }
    });
  }, [detections, facingMode]);

  const absentStudents = useMemo(
    () =>
      allStudents
        .filter((s) => !markedIds.has(String(s.id)))
        .sort((a, b) => String(a.roll_no).localeCompare(String(b.roll_no))),
    [allStudents, markedIds]
  );

  const filteredAbsent = useMemo(() => {
    const q = remainingSearch.trim().toLowerCase();
    if (!q) return absentStudents;
    return absentStudents.filter(
      (s) =>
        String(s.name).toLowerCase().includes(q) ||
        String(s.roll_no).toLowerCase().includes(q)
    );
  }, [absentStudents, remainingSearch]);

  const toggleManualStudent = (id: string) => {
    setManualSelection((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleMarkSelectedRemaining = async () => {
    if (!sessionId || manualSelection.length === 0) return;
    setIsMarkingManual(true);
    try {
      const res = await apiFetch(`/sessions/${sessionId}/attendance/manual`, {
        method: "POST",
        body: JSON.stringify({ student_ids: manualSelection }),
      });
      const nextMarked = new Set(markedIdsRef.current);
      const addedItems: MarkedStudentItem[] = [];

      for (const s of allStudents) {
        if (manualSelection.includes(String(s.id))) {
          nextMarked.add(String(s.id));
          addedItems.push({
            id: String(s.id),
            name: s.name,
            roll_no: s.roll_no || "N/A",
          });
        }
      }

      markedIdsRef.current = nextMarked;
      setMarkedIds(nextMarked);
      if (addedItems.length > 0) {
        setRecentMarked((prev) => [...addedItems, ...prev].slice(0, 12));
      }

      toast.success(`${res?.marked ?? addedItems.length} student(s) marked present`);
      setManualSelection([]);
      setIsRemainingOpen(false);
    } catch (err) {
      console.error("Manual mark failed:", err);
      toast.error("Failed to mark selected students");
    } finally {
      setIsMarkingManual(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#0F0F10]">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0F0F10] text-white pb-8">
      {/* Sticky Header */}
      <header className="sticky top-0 z-50 bg-[#0F0F10] border-b border-border safe-top">
        <div className="max-w-3xl mx-auto flex items-center justify-between gap-2 h-14 px-3 sm:px-4">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Close scanner"
            onClick={() => navigate(`/teacher/new-attendance/v1/${sessionId}`)}
            className="h-10 w-10 shrink-0 text-white hover:bg-white/10 touch-manipulation"
          >
            <X className="h-5 w-5" />
          </Button>
          <div className="flex-1 min-w-0 text-center">
            <h1 className="text-sm sm:text-base font-bold font-poppins truncate">
              {sessionInfo?.subject || "Class Scanner"}
            </h1>
            <p className="text-white/60 text-[11px] truncate">
              {sessionInfo
                ? `${sessionInfo.branch} • ${sessionInfo.year} • Div ${sessionInfo.division}`
                : "Continuous Pan Recognition"}
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <Button
              variant="outline"
              size="sm"
              aria-label={isProcessing ? "Pause scanning" : "Resume scanning"}
              className={`text-xs h-9 px-3 border touch-manipulation ${
                isProcessing
                  ? "border-red-500/70 text-red-400 hover:bg-red-500/10"
                  : "border-green-500/70 text-green-400 hover:bg-green-500/10"
              }`}
              onClick={toggleProcessing}
            >
              {isProcessing ? (
                <>
                  <Pause className="w-3.5 h-3.5 sm:mr-1.5" />
                  <span className="hidden sm:inline">Pause</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5 sm:mr-1.5" />
                  <span className="hidden sm:inline">Scan</span>
                </>
              )}
            </Button>
          </div>
        </div>
      </header>

      <main className="max-w-3xl mx-auto p-3 sm:p-5 space-y-4">
        {/* Scan Mode Controls */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-lg bg-card border border-border p-1 gap-1">
            {(["sweep", "deep", "single"] as TeacherScanPreset[]).map((preset) => {
              const cfg = getScanPresetConfig(preset);
              const active = scanPreset === preset;
              return (
                <button
                  key={preset}
                  type="button"
                  onClick={() => handlePresetChange(preset)}
                  className={`px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors touch-manipulation ${
                    active
                      ? "bg-primary text-primary-foreground"
                      : "text-white/70 hover:text-white hover:bg-white/5"
                  }`}
                >
                  {cfg.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              className="h-9 px-3 text-xs border-border bg-card hover:bg-white/10 touch-manipulation"
              onClick={switchCamera}
              aria-label={`Switch to ${facingMode === "user" ? "rear" : "front"} camera`}
            >
              <RotateCcw className="w-3.5 h-3.5 mr-1.5" />
              {facingMode === "environment" ? "Rear Cam" : "Front Cam"}
            </Button>
          </div>
        </div>

        {/* Live Video Viewport */}
        <Card className="overflow-hidden border border-border bg-[#0A0A0B] relative aspect-[4/5] sm:aspect-video flex items-center justify-center">
          {cameraError ? (
            <div className="flex flex-col items-center gap-3 p-6 text-center max-w-sm">
              <div className="p-3 rounded-full bg-red-500/10 border border-red-500/25 text-red-400">
                <Camera className="w-7 h-7" />
              </div>
              <p className="text-sm font-semibold text-white">Camera Access Unavailable</p>
              <p className="text-xs text-white/65">
                Allow camera permissions or ensure a camera device is connected on HTTPS/localhost.
              </p>
              <Button
                variant="outline"
                size="sm"
                className="border-border hover:bg-white/10"
                onClick={() => {
                  cameraFallbackTriedRef.current = false;
                  setCameraError(null);
                  setIsCameraReady(false);
                  setIsCameraActive(false);
                  setTimeout(() => {
                    setIsCameraActive(true);
                    setIsProcessing(true);
                  }, 120);
                }}
              >
                Retry Camera
              </Button>
            </div>
          ) : isCameraActive ? (
            <>
              <Webcam
                audio={false}
                ref={webcamRef}
                mirrored={facingMode === "user"}
                screenshotFormat="image/jpeg"
                videoConstraints={{
                  facingMode: { ideal: facingMode },
                  width: { ideal: 1920 },
                  height: { ideal: 1080 },
                }}
                onUserMedia={() => {
                  setIsCameraReady(true);
                  setCameraError(null);
                }}
                onUserMediaError={(err) => {
                  const errText = err?.toString?.() || String(err);
                  if (
                    facingMode === "environment" &&
                    !cameraFallbackTriedRef.current &&
                    /NotFound|Overconstrained|Constraint/i.test(errText)
                  ) {
                    cameraFallbackTriedRef.current = true;
                    setFacingMode("user");
                    return;
                  }
                  console.error("Camera error:", err);
                  setCameraError(errText);
                  toast.error("Camera access failed");
                }}
                className="w-full h-full object-cover"
              />
              <canvas
                ref={canvasRef}
                className="absolute inset-0 w-full h-full z-20 pointer-events-none"
              />

              {/* Mode-appropriate guide overlay */}
              {scanPreset === "single" ? (
                <div className="absolute inset-0 border-[24px] sm:border-[36px] border-black/35 flex items-center justify-center pointer-events-none z-10">
                  <div className="w-56 h-72 sm:w-64 sm:h-80 border border-white/30 rounded-[36px] relative">
                    <div className="absolute top-0 left-0 w-7 h-7 border-t-4 border-l-4 border-primary rounded-tl-xl" />
                    <div className="absolute top-0 right-0 w-7 h-7 border-t-4 border-r-4 border-primary rounded-tr-xl" />
                    <div className="absolute bottom-0 left-0 w-7 h-7 border-b-4 border-l-4 border-primary rounded-bl-xl" />
                    <div className="absolute bottom-0 right-0 w-7 h-7 border-b-4 border-r-4 border-primary rounded-br-xl" />
                  </div>
                </div>
              ) : (
                <div className="absolute inset-0 pointer-events-none z-10 flex flex-col justify-between p-3">
                  {/* Top AI Pan-Sweep Blind-Spot Coach Directive Bar */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="w-6 h-6 border-t-2 border-l-2 border-primary/80 rounded-tl-md shrink-0" />
                    <div className="flex-1 max-w-md mx-auto">
                      <div
                        className={`px-3 py-2 rounded-lg backdrop-blur-md border transition-colors duration-200 ${
                          !isProcessing
                            ? "bg-[#0F0F10]/85 border-white/15 text-white/80"
                            : panCoach.direction === "done"
                              ? "bg-emerald-950/85 border-emerald-500/40 text-emerald-100"
                              : panCoach.activeBlindSpotCount > 0 || panCoach.direction === "hold"
                                ? "bg-amber-950/90 border-amber-500/45 text-amber-50"
                                : "bg-[#0F0F10]/85 border-white/15 text-white/95"
                        }`}
                      >
                        <div className="flex items-center justify-center gap-2 text-xs font-medium leading-snug">
                          {!isProcessing ? (
                            <Pause className="w-3.5 h-3.5 text-white/60 shrink-0" />
                          ) : panCoach.direction === "left" ? (
                            <ArrowLeft className="w-4 h-4 text-amber-400 shrink-0" />
                          ) : panCoach.direction === "right" ? (
                            <ArrowRight className="w-4 h-4 text-amber-400 shrink-0" />
                          ) : panCoach.direction === "hold" ? (
                            <Crosshair className="w-4 h-4 text-amber-400 shrink-0" />
                          ) : panCoach.direction === "deep_mode" ? (
                            <ZoomIn className="w-4 h-4 text-rose-400 shrink-0" />
                          ) : panCoach.direction === "done" ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                          ) : (
                            <ScanLine className="w-3.5 h-3.5 text-primary shrink-0" />
                          )}
                          <span className="truncate">
                            {isProcessing ? panCoach.message : "Scanner paused"}
                          </span>
                        </div>
                        {isProcessing && panCoach.subtext && (
                          <p className="text-[11px] text-white/70 text-center mt-0.5 truncate">
                            {panCoach.subtext}
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="w-6 h-6 border-t-2 border-r-2 border-primary/80 rounded-tr-md shrink-0" />
                  </div>

                  {/* Bottom action strip when Deep Room is recommended */}
                  <div className="flex items-end justify-between gap-2">
                    <div className="w-6 h-6 border-b-2 border-l-2 border-primary/80 rounded-bl-md shrink-0" />
                    {isProcessing && panCoach.suggestDeepMode && scanPreset !== "deep" && (
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => handlePresetChange("deep")}
                        className="pointer-events-auto h-10 px-3.5 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-zinc-950 shadow-md touch-manipulation whitespace-nowrap"
                      >
                        <ZoomIn className="w-3.5 h-3.5 mr-1.5" />
                        Switch to Deep Room
                      </Button>
                    )}
                    <div className="w-6 h-6 border-b-2 border-r-2 border-primary/80 rounded-br-md shrink-0" />
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="flex flex-col items-center gap-3 text-white/50 p-6 text-center">
              <div className="p-4 rounded-full bg-white/5 border border-white/10">
                <Camera className="w-10 h-10 opacity-40" />
              </div>
              <p className="text-sm font-medium">Scanner is paused</p>
              <Button
                variant="outline"
                size="sm"
                className="border-primary text-primary hover:bg-primary/10"
                onClick={toggleProcessing}
              >
                Start Continuous Scan
              </Button>
            </div>
          )}
        </Card>

        {/* Classroom Blind-Spot Coverage Map (visible in Sweep / Deep Room modes) */}
        {scanPreset !== "single" && (
          <Card className="bg-card border-border p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-white">Pan-Sweep Blind-Spot Coach</h2>
                <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-xs text-muted-foreground tabular-nums mt-0.5">
                  <span>
                    {panCoach.sweptSectorCount}/{panCoach.totalSectors} zones swept
                  </span>
                  <span aria-hidden="true">·</span>
                  <span
                    className={
                      panCoach.activeBlindSpotCount > 0 ? "text-amber-400 font-medium" : ""
                    }
                  >
                    {panCoach.activeBlindSpotCount > 0
                      ? `${panCoach.activeBlindSpotCount} blind spot${panCoach.activeBlindSpotCount === 1 ? "" : "s"} active`
                      : "No active blind spots"}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={resetSweepMap}
                  className="h-10 px-2.5 text-xs text-muted-foreground hover:text-white touch-manipulation whitespace-nowrap"
                >
                  <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
                  Reset
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowCoverageMap((prev) => !prev)}
                  aria-expanded={showCoverageMap}
                  className="h-10 px-2.5 text-xs border-border bg-background hover:bg-white/5 touch-manipulation whitespace-nowrap"
                >
                  {showCoverageMap ? (
                    <>
                      Hide Map
                      <ChevronUp className="w-3.5 h-3.5 ml-1" />
                    </>
                  ) : (
                    <>
                      Show Map
                      <ChevronDown className="w-3.5 h-3.5 ml-1" />
                    </>
                  )}
                </Button>
              </div>
            </div>

            {showCoverageMap && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[11px] text-muted-foreground px-0.5">
                  <span>Back Rows (Farther from camera)</span>
                  <span>Teacher View</span>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  {CLASSROOM_SECTOR_ORDER.map((sectorId) => {
                    const sector = panCoach.sectors[sectorId];
                    const isHotspot = panCoach.hotspotSector === sectorId && sector.unmatchedCount > 0;

                    let surfaceClass = "bg-background border-border text-muted-foreground";
                    let statusText = "Unscanned";

                    if (sector.status === "too_far") {
                      surfaceClass = "bg-rose-500/10 border-rose-500/40 text-rose-200";
                      statusText = `${sector.unmatchedCount} too far`;
                    } else if (sector.status === "needs_hold") {
                      surfaceClass = "bg-amber-500/10 border-amber-500/45 text-amber-100";
                      statusText =
                        sector.blurryCount > 0
                          ? `${sector.unmatchedCount} blurry`
                          : `${sector.unmatchedCount} unmatched`;
                    } else if (sector.status === "clear") {
                      surfaceClass = "bg-emerald-500/10 border-emerald-500/35 text-emerald-200";
                      statusText = `${sector.matchedStudentIds.length} matched`;
                    }

                    return (
                      <div
                        key={sectorId}
                        className={`rounded-lg border px-2.5 py-2 transition-colors ${surfaceClass} ${
                          isHotspot ? "ring-1 ring-amber-400/70" : ""
                        }`}
                      >
                        <div className="text-[11px] font-medium text-white/90 truncate">
                          {sector.shortLabel}
                        </div>
                        <div className="text-xs font-semibold tabular-nums mt-0.5 truncate">
                          {statusText}
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="flex items-center justify-between text-[11px] text-muted-foreground px-0.5">
                  <span>Front Rows (Closer to camera)</span>
                  <span>
                    {panCoach.suggestDeepMode && scanPreset !== "deep"
                      ? "Tip: Switch to Deep Room for back benches"
                      : "Green = clear · Amber = hold 1s"}
                  </span>
                </div>
              </div>
            )}
          </Card>
        )}

        {/* Attendance Progress & Quick Actions */}
        <Card className="bg-card border-border p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-xs text-muted-foreground">Live Class Attendance</p>
              <p className="text-xl font-bold text-white">
                {presentCount}{" "}
                <span className="text-sm font-normal text-muted-foreground">
                  / {totalStudents} Marked
                </span>
              </p>
            </div>
            <div className="flex items-center gap-2">
              {isTeacher && absentStudents.length > 0 && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-9 text-xs border-border"
                  onClick={() => setIsRemainingOpen(true)}
                >
                  <Users className="w-3.5 h-3.5 mr-1.5 text-primary" />
                  Remaining ({absentStudents.length})
                </Button>
              )}
              <Button
                size="sm"
                className="h-9 text-xs"
                onClick={() => navigate(`/teacher/new-attendance/v1/${sessionId}`)}
              >
                Done
              </Button>
            </div>
          </div>

          <div className="h-2 w-full bg-background rounded-full overflow-hidden border border-border">
            <div
              className="h-full bg-primary transition-all duration-300 ease-out"
              style={{
                width: `${totalStudents > 0 ? Math.min(100, (presentCount / totalStudents) * 100) : 0}%`,
              }}
            />
          </div>

          {/* Live Marked Students Strip */}
          {recentMarked.length > 0 ? (
            <div className="pt-1 space-y-1.5">
              <p className="text-[11px] font-medium text-muted-foreground">Recently Marked</p>
              <div className="flex flex-wrap gap-1.5">
                {recentMarked.map((student) => (
                  <Badge
                    key={student.id}
                    variant="outline"
                    className="bg-green-500/10 border-green-500/30 text-green-300 text-xs py-1 px-2"
                  >
                    <CheckCircle2 className="w-3 h-3 mr-1 text-green-400 shrink-0" />
                    Roll {student.roll_no} • {student.name.split(" ")[0]}
                  </Badge>
                ))}
              </div>
            </div>
          ) : lastMatch ? (
            <p className="text-xs text-muted-foreground">
              Last seen: Roll {lastMatch.roll_no} ({lastMatch.name})
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">
              Sweep the camera steadily across rows — faces lock in automatically without tapping.
            </p>
          )}
        </Card>
      </main>

      {/* Remaining Unmarked Quick-Tap Modal */}
      <Dialog open={isRemainingOpen} onOpenChange={setIsRemainingOpen}>
        <DialogContent className="max-w-[calc(100vw-2rem)] w-full sm:max-w-md p-0 overflow-hidden gap-0">
          <DialogHeader className="p-4 border-b border-border">
            <DialogTitle className="text-base mb-2">
              Mark Remaining Students ({absentStudents.length})
            </DialogTitle>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search roll no or name..."
                value={remainingSearch}
                onChange={(e) => setRemainingSearch(e.target.value)}
                className="pl-9 h-10 bg-muted/50"
              />
            </div>
          </DialogHeader>
          <div className="max-h-[50vh] overflow-y-auto p-2 space-y-1">
            {filteredAbsent.length === 0 ? (
              <div className="py-8 text-center text-sm text-muted-foreground">
                {remainingSearch ? "No matching students" : "Everyone is already marked present"}
              </div>
            ) : (
              filteredAbsent.map((student) => {
                const selected = manualSelection.includes(String(student.id));
                return (
                  <button
                    key={student.id}
                    type="button"
                    onClick={() => toggleManualStudent(String(student.id))}
                    className={`w-full flex items-center justify-between p-3 rounded-lg text-left transition-colors ${
                      selected
                        ? "bg-primary/15 border border-primary/30"
                        : "hover:bg-muted/50 border border-transparent"
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`w-5 h-5 rounded border flex items-center justify-center shrink-0 ${
                          selected
                            ? "bg-primary border-primary"
                            : "border-muted-foreground/40"
                        }`}
                      >
                        {selected && <CheckCircle2 className="w-3.5 h-3.5 text-white" />}
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-white truncate">
                          Roll: {student.roll_no}
                        </div>
                        <div className="text-xs text-muted-foreground truncate">
                          {student.name}
                        </div>
                      </div>
                    </div>
                    <Badge variant="outline" className="text-[10px] shrink-0">
                      Absent
                    </Badge>
                  </button>
                );
              })
            )}
          </div>
          <DialogFooter className="p-4 border-t border-border bg-muted/20">
            <Button
              onClick={handleMarkSelectedRemaining}
              disabled={manualSelection.length === 0 || isMarkingManual}
              className="w-full h-11"
            >
              {isMarkingManual ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  Marking...
                </>
              ) : (
                `Mark ${manualSelection.length} Selected Present`
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default CameraRecognition;
