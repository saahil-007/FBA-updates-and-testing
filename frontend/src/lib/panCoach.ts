import type { TeacherScanPreset } from "./faceStream";

export type ClassroomSectorId =
  | "back_left"
  | "back_center"
  | "back_right"
  | "front_left"
  | "front_center"
  | "front_right";

export type FaceDiagnosticReason =
  | "matched"
  | "blurry"
  | "too_small"
  | "low_light"
  | "near_match"
  | "unmatched";

export type SectorStatus = "unscanned" | "clear" | "needs_hold" | "too_far";

export type CoachDirection =
  | "left"
  | "right"
  | "hold"
  | "deep_mode"
  | "sweep"
  | "done";

export interface DetectionQuality {
  sector: ClassroomSectorId;
  reason: FaceDiagnosticReason;
  face_px?: number;
  blur_score?: number;
  brightness?: number;
  best_sim?: number | null;
}

export interface RecognitionDetection {
  bbox?: number[];
  normalized_bbox?: [number, number, number, number] | number[];
  match?: {
    id: string;
    name: string;
    roll_no?: string;
    confidence?: number;
    status?: string;
  } | null;
  quality?: DetectionQuality | null;
}

export interface BackendPanCoachSummary {
  sectors?: Record<
    string,
    {
      matched: number;
      unmatched: number;
      blurry: number;
      too_small: number;
      low_light: number;
      near_match: number;
    }
  >;
  hotspot_sector?: ClassroomSectorId | null;
  hotspot_count?: number;
  primary_issue?: FaceDiagnosticReason | null;
  recommended_action?: string | null;
  suggest_deep_mode?: boolean;
}

export interface SectorSweepState {
  id: ClassroomSectorId;
  label: string;
  shortLabel: string;
  row: "back" | "front";
  col: "left" | "center" | "right";
  status: SectorStatus;
  matchedStudentIds: string[];
  unmatchedCount: number;
  blurryCount: number;
  tooSmallCount: number;
  lowLightCount: number;
  nearMatchCount: number;
  lastScannedAt: number | null;
  lastIssueAt: number | null;
}

export interface PanCoachState {
  sectors: Record<ClassroomSectorId, SectorSweepState>;
  sweptSectorCount: number;
  totalSectors: number;
  activeBlindSpotCount: number;
  hotspotSector: ClassroomSectorId | null;
  direction: CoachDirection;
  message: string;
  subtext: string | null;
  suggestDeepMode: boolean;
  blurStreak: number;
  lastUpdatedAt: number;
}

export const CLASSROOM_SECTOR_ORDER: ClassroomSectorId[] = [
  "back_left",
  "back_center",
  "back_right",
  "front_left",
  "front_center",
  "front_right",
];

export const SECTOR_META: Record<
  ClassroomSectorId,
  { label: string; shortLabel: string; row: "back" | "front"; col: "left" | "center" | "right" }
> = {
  back_left: { label: "back-left", shortLabel: "Back Left", row: "back", col: "left" },
  back_center: { label: "back-center", shortLabel: "Back Center", row: "back", col: "center" },
  back_right: { label: "back-right", shortLabel: "Back Right", row: "back", col: "right" },
  front_left: { label: "front-left", shortLabel: "Front Left", row: "front", col: "left" },
  front_center: { label: "front-center", shortLabel: "Front Center", row: "front", col: "center" },
  front_right: { label: "front-right", shortLabel: "Front Right", row: "front", col: "right" },
};

const ISSUE_DECAY_MS = 6500;

export function createInitialPanCoachState(): PanCoachState {
  const sectors = {} as Record<ClassroomSectorId, SectorSweepState>;
  for (const id of CLASSROOM_SECTOR_ORDER) {
    const meta = SECTOR_META[id];
    sectors[id] = {
      id,
      label: meta.label,
      shortLabel: meta.shortLabel,
      row: meta.row,
      col: meta.col,
      status: "unscanned",
      matchedStudentIds: [],
      unmatchedCount: 0,
      blurryCount: 0,
      tooSmallCount: 0,
      lowLightCount: 0,
      nearMatchCount: 0,
      lastScannedAt: null,
      lastIssueAt: null,
    };
  }

  return {
    sectors,
    sweptSectorCount: 0,
    totalSectors: CLASSROOM_SECTOR_ORDER.length,
    activeBlindSpotCount: 0,
    hotspotSector: null,
    direction: "sweep",
    message: "Pan steadily left to right across the classroom",
    subtext: "Hold 1s whenever amber boxes appear on back rows",
    suggestDeepMode: false,
    blurStreak: 0,
    lastUpdatedAt: 0,
  };
}

export function classifySectorFromNormBbox(
  normBbox: number[] | undefined,
  mirrorX = false
): ClassroomSectorId {
  if (!normBbox || normBbox.length < 4) {
    return "front_center";
  }
  const [nx1, ny1, nx2, ny2] = normBbox;
  const rawCx = 0.5 * (nx1 + nx2);
  const cx = mirrorX ? 1 - rawCx : rawCx;
  const cy = 0.5 * (ny1 + ny2);
  const h = Math.max(0, ny2 - ny1);

  const col: "left" | "center" | "right" =
    cx < 0.35 ? "left" : cx > 0.65 ? "right" : "center";
  const row: "back" | "front" = cy < 0.48 || h < 0.105 ? "back" : "front";
  return `${row}_${col}` as ClassroomSectorId;
}

function flipSectorHorizontal(sector: ClassroomSectorId): ClassroomSectorId {
  if (sector === "back_left") return "back_right";
  if (sector === "back_right") return "back_left";
  if (sector === "front_left") return "front_right";
  if (sector === "front_right") return "front_left";
  return sector;
}

export function inferDetectionQuality(
  detection: RecognitionDetection,
  options: {
    mirrorX?: boolean;
    frameSharpness?: number;
    frameLuma?: number;
  } = {}
): DetectionQuality {
  const { mirrorX = false, frameSharpness = 60, frameLuma = 110 } = options;

  if (detection.quality && detection.quality.sector && detection.quality.reason) {
    const sector = mirrorX
      ? flipSectorHorizontal(detection.quality.sector)
      : detection.quality.sector;
    return {
      ...detection.quality,
      sector,
    };
  }

  const norm = detection.normalized_bbox;
  const sector = classifySectorFromNormBbox(norm, mirrorX);

  if (detection.match) {
    return { sector, reason: "matched" };
  }

  const hNorm = norm && norm.length >= 4 ? Math.max(0, norm[3] - norm[1]) : 0.15;
  const wNorm = norm && norm.length >= 4 ? Math.max(0, norm[2] - norm[0]) : 0.15;
  const minNorm = Math.min(wNorm, hNorm);

  let reason: FaceDiagnosticReason = "unmatched";
  if (minNorm < 0.055) {
    reason = "too_small";
  } else if (frameSharpness < 24) {
    reason = "blurry";
  } else if (frameLuma < 42) {
    reason = "low_light";
  }

  return { sector, reason };
}

export function getDetectionCalloutLabel(reason: FaceDiagnosticReason): string {
  switch (reason) {
    case "blurry":
      return "Blurry · hold 1s";
    case "too_small":
      return "Too far";
    case "low_light":
      return "Low light";
    case "near_match":
      return "Hold 1s";
    case "unmatched":
      return "Unmatched";
    default:
      return "";
  }
}

export interface PanCoachUpdateInput {
  detections: RecognitionDetection[];
  backendSummary?: BackendPanCoachSummary | null;
  scanPreset: TeacherScanPreset;
  presentCount: number;
  totalStudents: number;
  mirrorX?: boolean;
  frameSharpness?: number;
  frameLuma?: number;
  nowMs: number;
}

export function updatePanCoachFromFrame(
  prev: PanCoachState,
  input: PanCoachUpdateInput
): PanCoachState {
  const {
    detections,
    scanPreset,
    presentCount,
    totalStudents,
    mirrorX = false,
    frameSharpness = 60,
    frameLuma = 110,
    nowMs,
  } = input;

  // Deep-clone sectors cleanly so React state stays immutable
  const nextSectors = {} as Record<ClassroomSectorId, SectorSweepState>;
  for (const id of CLASSROOM_SECTOR_ORDER) {
    const old = prev.sectors[id];
    const decayed =
      old.lastIssueAt !== null && nowMs - old.lastIssueAt > ISSUE_DECAY_MS;
    nextSectors[id] = {
      ...old,
      matchedStudentIds: [...old.matchedStudentIds],
      unmatchedCount: decayed ? 0 : old.unmatchedCount,
      blurryCount: decayed ? 0 : old.blurryCount,
      tooSmallCount: decayed ? 0 : old.tooSmallCount,
      lowLightCount: decayed ? 0 : old.lowLightCount,
      nearMatchCount: decayed ? 0 : old.nearMatchCount,
      status:
        decayed && (old.status === "needs_hold" || old.status === "too_far")
          ? old.lastScannedAt !== null
            ? "clear"
            : "unscanned"
          : old.status,
    };
  }

  // Group current-frame detections by sector
  const frameStats: Record<
    ClassroomSectorId,
    {
      matchedIds: string[];
      unmatched: number;
      blurry: number;
      tooSmall: number;
      lowLight: number;
      nearMatch: number;
    }
  > = {
    back_left: { matchedIds: [], unmatched: 0, blurry: 0, tooSmall: 0, lowLight: 0, nearMatch: 0 },
    back_center: { matchedIds: [], unmatched: 0, blurry: 0, tooSmall: 0, lowLight: 0, nearMatch: 0 },
    back_right: { matchedIds: [], unmatched: 0, blurry: 0, tooSmall: 0, lowLight: 0, nearMatch: 0 },
    front_left: { matchedIds: [], unmatched: 0, blurry: 0, tooSmall: 0, lowLight: 0, nearMatch: 0 },
    front_center: { matchedIds: [], unmatched: 0, blurry: 0, tooSmall: 0, lowLight: 0, nearMatch: 0 },
    front_right: { matchedIds: [], unmatched: 0, blurry: 0, tooSmall: 0, lowLight: 0, nearMatch: 0 },
  };

  for (const det of detections) {
    const q = inferDetectionQuality(det, { mirrorX, frameSharpness, frameLuma });
    const bucket = frameStats[q.sector];
    if (det.match?.id) {
      bucket.matchedIds.push(String(det.match.id));
    } else {
      bucket.unmatched += 1;
      if (q.reason === "blurry") bucket.blurry += 1;
      else if (q.reason === "too_small") bucket.tooSmall += 1;
      else if (q.reason === "low_light") bucket.lowLight += 1;
      else if (q.reason === "near_match") bucket.nearMatch += 1;
    }
  }

  for (const id of CLASSROOM_SECTOR_ORDER) {
    const fs = frameStats[id];
    const totalInSector = fs.matchedIds.length + fs.unmatched;
    if (totalInSector === 0) continue;

    const sector = nextSectors[id];
    sector.lastScannedAt = nowMs;

    if (fs.matchedIds.length > 0) {
      const merged = new Set(sector.matchedStudentIds);
      for (const sid of fs.matchedIds) merged.add(sid);
      sector.matchedStudentIds = Array.from(merged);
    }

    if (fs.unmatched > 0) {
      sector.unmatchedCount = fs.unmatched;
      sector.blurryCount = fs.blurry;
      sector.tooSmallCount = fs.tooSmall;
      sector.lowLightCount = fs.lowLight;
      sector.nearMatchCount = fs.nearMatch;
      sector.lastIssueAt = nowMs;
      sector.status = fs.tooSmall > 0 && scanPreset !== "deep" ? "too_far" : "needs_hold";
    } else {
      // Every face currently seen in this sector matched cleanly!
      sector.unmatchedCount = 0;
      sector.blurryCount = 0;
      sector.tooSmallCount = 0;
      sector.lowLightCount = 0;
      sector.nearMatchCount = 0;
      sector.status = "clear";
    }
  }

  // Pick the highest-priority blind-spot hotspot
  let hotspotSector: ClassroomSectorId | null = null;
  let maxUnmatched = 0;
  let activeBlindSpotCount = 0;
  let sweptSectorCount = 0;

  for (const id of CLASSROOM_SECTOR_ORDER) {
    const s = nextSectors[id];
    if (s.lastScannedAt !== null) sweptSectorCount += 1;
    activeBlindSpotCount += s.unmatchedCount;
    if (s.unmatchedCount > maxUnmatched) {
      maxUnmatched = s.unmatchedCount;
      hotspotSector = id;
    }
  }

  // Determine clear, actionable live coaching guidance
  let direction: CoachDirection = "sweep";
  let message = "Pan steadily across the remaining rows";
  let subtext: string | null = null;
  let suggestDeepMode = false;

  if (totalStudents > 0 && presentCount >= totalStudents) {
    direction = "done";
    message = `All ${totalStudents} enrolled students matched`;
    subtext = "Tap Done to review and save attendance";
  } else if (hotspotSector && maxUnmatched > 0) {
    const h = nextSectors[hotspotSector];
    const inCurrentFrame = frameStats[hotspotSector].unmatched > 0;
    const faceWord = h.unmatchedCount === 1 ? "face" : "faces";

    if (h.tooSmallCount > 0 && scanPreset !== "deep") {
      direction = "deep_mode";
      suggestDeepMode = true;
      message = `${h.unmatchedCount} distant ${faceWord} in ${h.label} — switch to Deep Room`;
      subtext = "Higher resolution locks in back-row students faster";
    } else if (inCurrentFrame) {
      direction = "hold";
      if (h.blurryCount > 0) {
        message = `${h.unmatchedCount} blurry ${faceWord} in ${h.label} — hold steady 1s`;
        subtext = "Pause panning briefly so focus locks cleanly";
      } else if (h.nearMatchCount > 0) {
        message = `${h.unmatchedCount} ${faceWord} in ${h.label} almost matched — hold 1s longer`;
        subtext = "Keep camera steady to confirm identity";
      } else if (h.lowLightCount > 0) {
        message = `${h.unmatchedCount} shadowed ${faceWord} in ${h.label} — adjust angle`;
        subtext = "Avoid direct window backlight behind students";
      } else {
        message = `${h.unmatchedCount} unmatched ${faceWord} in ${h.label} — hold 1s longer`;
        subtext = "Or use Remaining below if a student is un-enrolled";
      }
    } else {
      // Hotspot was seen moments ago when panning past it — steer teacher back!
      direction = h.col === "left" ? "left" : h.col === "right" ? "right" : "hold";
      const panCue =
        h.col === "left"
          ? "Pan slightly left"
          : h.col === "right"
            ? "Pan slightly right"
            : "Center camera";
      message = `${panCue} — ${h.unmatchedCount} unmatched ${faceWord} in ${h.label}`;
      subtext = "Hold 1s over that bench to lock them in";
    }
  } else {
    // No active blind spots: guide teacher toward unscanned classroom zones
    const nextUnscanned = CLASSROOM_SECTOR_ORDER.find(
      (id) => nextSectors[id].lastScannedAt === null
    );
    if (nextUnscanned && sweptSectorCount > 0 && sweptSectorCount < CLASSROOM_SECTOR_ORDER.length) {
      const target = nextSectors[nextUnscanned];
      direction = target.col === "left" ? "left" : target.col === "right" ? "right" : "sweep";
      message = `Sweep ${target.label} benches next`;
      subtext = `${sweptSectorCount} of ${CLASSROOM_SECTOR_ORDER.length} classroom zones covered`;
    } else if (sweptSectorCount === CLASSROOM_SECTOR_ORDER.length) {
      direction = "sweep";
      const remaining = Math.max(0, totalStudents - presentCount);
      message =
        remaining > 0
          ? `All 6 zones swept · ${remaining} student${remaining === 1 ? "" : "s"} unmarked`
          : "All 6 classroom zones swept cleanly";
      subtext = remaining > 0 ? "Do a quick back-row pass or tap Remaining" : null;
    } else {
      direction = "sweep";
      message =
        scanPreset === "deep"
          ? "Deep Room active — sweep slowly across back rows"
          : "Pan steadily left to right across the classroom";
      subtext = "Faces lock in automatically without tapping";
    }
  }

  return {
    sectors: nextSectors,
    sweptSectorCount,
    totalSectors: CLASSROOM_SECTOR_ORDER.length,
    activeBlindSpotCount,
    hotspotSector,
    direction,
    message,
    subtext,
    suggestDeepMode,
    blurStreak: 0,
    lastUpdatedAt: nowMs,
  };
}

export function recordPanBlurSkip(prev: PanCoachState, nowMs: number): PanCoachState {
  const nextBlurStreak = prev.blurStreak + 1;
  if (nextBlurStreak < 2) {
    return { ...prev, blurStreak: nextBlurStreak };
  }
  return {
    ...prev,
    blurStreak: nextBlurStreak,
    direction: "hold",
    message: "Slow pan slightly — stabilizing focus",
    subtext: "Hold steady for 1 second so faces stay sharp",
    lastUpdatedAt: nowMs,
  };
}
