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
