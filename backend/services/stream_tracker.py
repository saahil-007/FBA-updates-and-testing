import threading
import time
from dataclasses import dataclass
from typing import Callable, Dict, List, Optional, Tuple

import cv2
import numpy as np


@dataclass
class _TrackedFace:
    student_id: str
    match_info: Dict
    cx_norm: float
    cy_norm: float
    w_norm: float
    h_norm: float
    patch: np.ndarray
    first_seen_at: float
    last_seen_at: float


def resolve_teacher_scan_profile(
    mode: Optional[str], img_w: int, img_h: int
) -> Tuple[int, int]:
    """
    Resolve SCRFD (input_size, max_num) tuned for teacher scanning mode.
    Every input_size is a multiple of 32 (SCRFD max stride = 32).
    """
    normalized = (mode or "").strip().lower()
    if normalized == "standard":
        return 320, 25
    if normalized == "deep":
        return 640, 65
    if normalized == "sweep":
        return 512, 50
    if max(img_w, img_h) >= 720:
        return 512, 50
    return 320, 25


def extract_fast_patch(
    img: np.ndarray, bbox: List[float], patch_size: int = 12
) -> Optional[np.ndarray]:
    """
    Extract a tiny mean-centered, L2-normalized grayscale patch from a face bbox.
    Used solely to recognize already-marked faces moving smoothly between consecutive
    pan frames without repeating heavy ResNet50 ArcFace inference.
    """
    if img is None or len(bbox) < 4:
        return None
    img_h, img_w = img.shape[:2]
    x1 = max(0, int(round(bbox[0])))
    y1 = max(0, int(round(bbox[1])))
    x2 = min(img_w, int(round(bbox[2])))
    y2 = min(img_h, int(round(bbox[3])))
    if x2 - x1 < 8 or y2 - y1 < 8:
        return None

    crop = img[y1:y2, x1:x2]
    if crop.size == 0:
        return None

    if crop.ndim == 3:
        gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    else:
        gray = crop

    small = cv2.resize(
        gray, (patch_size, patch_size), interpolation=cv2.INTER_AREA
    ).astype(np.float32)
    vec = small.reshape(-1)
    vec -= float(np.mean(vec))
    norm = float(np.linalg.norm(vec))
    if norm < 1e-5:
        return None
    return vec / norm


class StreamFaceTracker:
    """
    Short-lived per-session face tracker for teacher continuous pan streams.
    Only caches faces that are ALREADY marked in Attendance so brand-new or
    previously-unmatched students always get full ArcFace verification.
    """

    def __init__(
        self,
        idle_ttl_sec: float = 1.2,
        max_carry_sec: float = 2.2,
        patch_sim_threshold: float = 0.91,
        max_tracks_per_session: int = 80,
    ):
        self.idle_ttl_sec = idle_ttl_sec
        self.max_carry_sec = max_carry_sec
        self.patch_sim_threshold = patch_sim_threshold
        self.max_tracks_per_session = max_tracks_per_session
        self._sessions: Dict[str, List[_TrackedFace]] = {}
        self._lock = threading.Lock()

    def match_tracked(
        self,
        session_id: str,
        norm_bboxes: List[List[float]],
        patches: List[Optional[np.ndarray]],
        is_marked_fn: Callable[[str], bool],
        now: Optional[float] = None,
    ) -> List[Optional[Dict]]:
        ts = time.monotonic() if now is None else now
        results: List[Optional[Dict]] = [None] * len(norm_bboxes)

        with self._lock:
            tracks = self._sessions.get(session_id)
            if not tracks:
                return results

            active_tracks = [
                t
                for t in tracks
                if (ts - t.last_seen_at) <= self.idle_ttl_sec
                and (ts - t.first_seen_at) <= self.max_carry_sec
                and is_marked_fn(t.student_id)
            ]
            self._sessions[session_id] = active_tracks
            if not active_tracks:
                return results

            candidates: List[Tuple[float, int, int]] = []
            for face_idx, (nb, patch) in enumerate(zip(norm_bboxes, patches)):
                if patch is None:
                    continue
                nx1, ny1, nx2, ny2 = nb
                w = max(1e-4, nx2 - nx1)
                h = max(1e-4, ny2 - ny1)
                cx = 0.5 * (nx1 + nx2)
                cy = 0.5 * (ny1 + ny2)

                for track_idx, track in enumerate(active_tracks):
                    if abs(cy - track.cy_norm) > 0.14:
                        continue
                    if abs(cx - track.cx_norm) > 0.35:
                        continue
                    size_ratio = w / max(track.w_norm, 1e-4)
                    if size_ratio < 0.65 or size_ratio > 1.55:
                        continue
                    sim = float(np.dot(patch, track.patch))
                    if sim >= self.patch_sim_threshold:
                        candidates.append((sim, face_idx, track_idx))

            candidates.sort(key=lambda item: item[0], reverse=True)
            used_faces = set()
            used_tracks = set()

            for _sim, face_idx, track_idx in candidates:
                if face_idx in used_faces or track_idx in used_tracks:
                    continue
                used_faces.add(face_idx)
                used_tracks.add(track_idx)

                track = active_tracks[track_idx]
                nx1, ny1, nx2, ny2 = norm_bboxes[face_idx]
                track.cx_norm = 0.5 * (nx1 + nx2)
                track.cy_norm = 0.5 * (ny1 + ny2)
                track.w_norm = max(1e-4, nx2 - nx1)
                track.h_norm = max(1e-4, ny2 - ny1)
                if patches[face_idx] is not None:
                    track.patch = patches[face_idx]
                track.last_seen_at = ts

                results[face_idx] = {
                    "id": track.match_info["id"],
                    "name": track.match_info["name"],
                    "roll_no": track.match_info["roll_no"],
                    "confidence": track.match_info["confidence"],
                    "status": "already_marked",
                }

        return results

    def update_tracks(
        self,
        session_id: str,
        recognized_items: List[Tuple[List[float], Optional[np.ndarray], Dict]],
        now: Optional[float] = None,
    ) -> None:
        if not recognized_items:
            return
        ts = time.monotonic() if now is None else now

        with self._lock:
            tracks = self._sessions.setdefault(session_id, [])
            by_student: Dict[str, _TrackedFace] = {t.student_id: t for t in tracks}

            for nb, patch, match_info in recognized_items:
                if patch is None or not match_info:
                    continue
                sid = str(match_info["id"])
                nx1, ny1, nx2, ny2 = nb
                cx = 0.5 * (nx1 + nx2)
                cy = 0.5 * (ny1 + ny2)
                w = max(1e-4, nx2 - nx1)
                h = max(1e-4, ny2 - ny1)

                existing = by_student.get(sid)
                if existing and (ts - existing.first_seen_at) <= self.max_carry_sec:
                    existing.cx_norm = cx
                    existing.cy_norm = cy
                    existing.w_norm = w
                    existing.h_norm = h
                    existing.patch = patch
                    existing.match_info = match_info
                    existing.last_seen_at = ts
                else:
                    by_student[sid] = _TrackedFace(
                        student_id=sid,
                        match_info=match_info,
                        cx_norm=cx,
                        cy_norm=cy,
                        w_norm=w,
                        h_norm=h,
                        patch=patch,
                        first_seen_at=ts,
                        last_seen_at=ts,
                    )

            updated = sorted(
                by_student.values(), key=lambda t: t.last_seen_at, reverse=True
            )[: self.max_tracks_per_session]
            self._sessions[session_id] = updated

    def clear(self, session_id: Optional[str] = None) -> None:
        with self._lock:
            if session_id:
                self._sessions.pop(session_id, None)
            else:
                self._sessions.clear()


CLASSROOM_SECTORS = (
    "back_left",
    "back_center",
    "back_right",
    "front_left",
    "front_center",
    "front_right",
)

SECTOR_LABELS = {
    "back_left": "back-left",
    "back_center": "back-center",
    "back_right": "back-right",
    "front_left": "front-left",
    "front_center": "front-center",
    "front_right": "front-right",
}


def classify_classroom_sector(norm_bbox: List[float]) -> str:
    """
    Map a normalized face bounding box [nx1, ny1, nx2, ny2] into a 3x2 classroom
    grid (back/front x left/center/right). Smaller faces or faces in the upper
    half of the frame correspond to rear benches.
    """
    if len(norm_bbox) < 4:
        return "front_center"
    nx1, ny1, nx2, ny2 = norm_bbox[:4]
    cx = 0.5 * (nx1 + nx2)
    cy = 0.5 * (ny1 + ny2)
    h = max(0.0, ny2 - ny1)

    if cx < 0.35:
        col = "left"
    elif cx > 0.65:
        col = "right"
    else:
        col = "center"

    row = "back" if (cy < 0.48 or h < 0.105) else "front"
    return f"{row}_{col}"


def analyze_face_crop_quality(
    img: np.ndarray,
    bbox: List[float],
    norm_bbox: List[float],
    matched: bool = False,
    best_sim: Optional[float] = None,
    recognition_threshold: float = 0.45,
) -> Dict[str, object]:
    """
    Fast (<0.3ms/face) diagnostic check explaining why a face in a pan sweep
    failed to lock in (blurry, too small/distant, low light, or near match).
    """
    sector = classify_classroom_sector(norm_bbox)
    img_h, img_w = img.shape[:2]
    x1 = max(0, int(round(bbox[0])))
    y1 = max(0, int(round(bbox[1])))
    x2 = min(img_w, int(round(bbox[2])))
    y2 = min(img_h, int(round(bbox[3])))
    face_w = max(0, x2 - x1)
    face_h = max(0, y2 - y1)
    face_px = min(face_w, face_h)

    blur_score = 0.0
    brightness = 128.0
    if face_w >= 8 and face_h >= 8:
        crop = img[y1:y2, x1:x2]
        if crop.size > 0:
            gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY) if crop.ndim == 3 else crop
            brightness = float(np.mean(gray))
            # Normalize crop size so Laplacian variance is comparable across distances
            resized = cv2.resize(gray, (48, 48), interpolation=cv2.INTER_AREA)
            blur_score = float(cv2.Laplacian(resized, cv2.CV_64F).var())

    if matched:
        reason = "matched"
    elif face_px < 34:
        reason = "too_small"
    elif blur_score < 42.0:
        reason = "blurry"
    elif brightness < 45.0:
        reason = "low_light"
    elif best_sim is not None and best_sim >= (recognition_threshold - 0.12):
        reason = "near_match"
    else:
        reason = "unmatched"

    return {
        "sector": sector,
        "reason": reason,
        "face_px": int(face_px),
        "blur_score": round(blur_score, 1),
        "brightness": round(brightness, 1),
        "best_sim": round(float(best_sim), 3) if best_sim is not None else None,
    }


def build_pan_coach_summary(
    detections: List[Dict],
    scan_mode: Optional[str] = None,
) -> Dict[str, object]:
    """
    Aggregate per-detection quality diagnostics into a live classroom blind-spot
    summary for the teacher pan-sweep HUD.
    """
    sectors: Dict[str, Dict[str, int]] = {
        s: {
            "matched": 0,
            "unmatched": 0,
            "blurry": 0,
            "too_small": 0,
            "low_light": 0,
            "near_match": 0,
        }
        for s in CLASSROOM_SECTORS
    }

    for det in detections:
        quality = det.get("quality") or {}
        sector = quality.get("sector") or classify_classroom_sector(det.get("normalized_bbox") or [])
        if sector not in sectors:
            sector = "front_center"
        bucket = sectors[sector]
        if det.get("match"):
            bucket["matched"] += 1
        else:
            bucket["unmatched"] += 1
            reason = quality.get("reason")
            if reason in ("blurry", "too_small", "low_light", "near_match"):
                bucket[reason] += 1

    hotspot_sector: Optional[str] = None
    hotspot_count = 0
    for sector_id in CLASSROOM_SECTORS:
        u_cnt = sectors[sector_id]["unmatched"]
        if u_cnt > hotspot_count:
            hotspot_count = u_cnt
            hotspot_sector = sector_id

    primary_issue: Optional[str] = None
    recommended_action: Optional[str] = None
    suggest_deep_mode = False

    if hotspot_sector and hotspot_count > 0:
        b = sectors[hotspot_sector]
        label = SECTOR_LABELS[hotspot_sector]
        face_word = "face" if hotspot_count == 1 else "faces"
        if b["too_small"] > 0 and (scan_mode or "sweep").lower() != "deep":
            primary_issue = "too_small"
            suggest_deep_mode = True
            recommended_action = (
                f"{hotspot_count} distant {face_word} in {label} — switch to Deep Room or step closer"
            )
        elif b["blurry"] > 0:
            primary_issue = "blurry"
            recommended_action = (
                f"{hotspot_count} blurry {face_word} in {label} — hold steady 1s"
            )
        elif b["near_match"] > 0:
            primary_issue = "near_match"
            recommended_action = (
                f"{hotspot_count} {face_word} in {label} almost matched — hold steady 1s"
            )
        elif b["low_light"] > 0:
            primary_issue = "low_light"
            recommended_action = (
                f"{hotspot_count} shadowed {face_word} in {label} — angle away from glare"
            )
        else:
            primary_issue = "unmatched"
            recommended_action = (
                f"{hotspot_count} unmatched {face_word} in {label} — hold 1s longer"
            )

    return {
        "sectors": sectors,
        "hotspot_sector": hotspot_sector,
        "hotspot_count": hotspot_count,
        "primary_issue": primary_issue,
        "recommended_action": recommended_action,
        "suggest_deep_mode": suggest_deep_mode,
    }

