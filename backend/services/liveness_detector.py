"""
Liveness detection service for anti-spoofing.
Combines ONNX MiniFASNet-V2 passive anti-spoofing (Silent-Face-Anti-Spoofing)
with facial landmark / texture heuristics.
"""
import os
import logging
from dataclasses import dataclass
from enum import Enum
from typing import Dict, List, Optional, Tuple

import cv2
import numpy as np
import onnxruntime as ort

logger = logging.getLogger("LivenessDetection")


def _resolve_onnx_threads() -> int:
    env_val = os.environ.get("ONNX_THREADS")
    if env_val:
        try:
            return max(1, int(env_val))
        except ValueError:
            pass
    return 1


def _softmax(logits: np.ndarray) -> np.ndarray:
    x = np.asarray(logits, dtype=np.float32).flatten()
    x = x - np.max(x)
    exp_x = np.exp(x)
    return exp_x / np.sum(exp_x)


class LivenessChallenge(Enum):
    BLINK = "blink"
    SMILE = "smile"
    TURN_HEAD_LEFT = "turn_head_left"
    TURN_HEAD_RIGHT = "turn_head_right"
    NONE = "none"


@dataclass
class LivenessResult:
    is_live: bool
    confidence: float
    challenge_completed: Optional[LivenessChallenge]
    details: Dict


class AntiSpoofDetector:
    """
    Passive anti-spoofing using MiniFASNet-V2 (2.7_80x80) ONNX model.
    Detects printed photos and digital screen replay attacks in ~15-25ms on CPU.
    """

    def __init__(self, model_path: str, threshold: float = 0.50):
        threads = _resolve_onnx_threads()
        sess_options = ort.SessionOptions()
        sess_options.enable_cpu_mem_arena = False
        sess_options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        sess_options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
        sess_options.intra_op_num_threads = threads
        sess_options.inter_op_num_threads = 1

        available_providers = ort.get_available_providers()
        providers = ["CPUExecutionProvider"]
        if "CUDAExecutionProvider" in available_providers:
            providers.insert(0, "CUDAExecutionProvider")

        self.session = ort.InferenceSession(model_path, sess_options, providers=providers)
        self.input_name = self.session.get_inputs()[0].name
        self.threshold = threshold
        self.scale = 2.7
        self.input_size = (80, 80)
        logger.info(f"AntiSpoof MiniFASNetV2 initialized (threads={threads}, threshold={threshold})")

    @staticmethod
    def _get_scaled_box(src_w: int, src_h: int, bbox: List[float], scale: float) -> Tuple[int, int, int, int]:
        x1, y1, x2, y2 = bbox[:4]
        box_w = max(1.0, x2 - x1)
        box_h = max(1.0, y2 - y1)
        effective_scale = min((src_h - 1) / box_h, min((src_w - 1) / box_w, scale))
        new_w = box_w * effective_scale
        new_h = box_h * effective_scale
        cx = x1 + box_w / 2.0
        cy = y1 + box_h / 2.0

        lx = cx - new_w / 2.0
        ly = cy - new_h / 2.0
        rx = cx + new_w / 2.0
        ry = cy + new_h / 2.0

        if lx < 0:
            rx -= lx
            lx = 0.0
        if ly < 0:
            ry -= ly
            ly = 0.0
        if rx > src_w - 1:
            lx -= rx - src_w + 1
            rx = float(src_w - 1)
        if ry > src_h - 1:
            ly -= ry - src_h + 1
            ry = float(src_h - 1)

        return max(0, int(lx)), max(0, int(ly)), min(src_w - 1, int(rx)), min(src_h - 1, int(ry))

    def predict(self, img: np.ndarray, bbox: List[float], threshold: Optional[float] = None) -> LivenessResult:
        if img is None or len(bbox) < 4:
            return LivenessResult(
                is_live=False,
                confidence=0.0,
                challenge_completed=None,
                details={"error": "Missing image or face bbox", "method": "minifasnet_v2"},
            )

        src_h, src_w = img.shape[:2]
        lx, ly, rx, ry = self._get_scaled_box(src_w, src_h, bbox, self.scale)
        crop = img[ly : ry + 1, lx : rx + 1]
        if crop.size == 0:
            return LivenessResult(
                is_live=False,
                confidence=0.0,
                challenge_completed=None,
                details={"error": "Empty face crop", "method": "minifasnet_v2"},
            )

        resized = cv2.resize(crop, self.input_size, interpolation=cv2.INTER_LINEAR)
        # Upstream Silent-Face-Anti-Spoofing uses raw BGR float32 [0, 255] NCHW
        blob = np.ascontiguousarray(np.transpose(resized.astype(np.float32), (2, 0, 1))[None, ...])
        logits = self.session.run(None, {self.input_name: blob})[0]
        probs = _softmax(logits)

        # In upstream 2.7_80x80_MiniFASNetV2: index 1 = real/live, indices 0 & 2 = spoof
        live_prob = float(probs[1]) if len(probs) > 1 else float(probs[0])
        pred_label = int(np.argmax(probs))
        eff_thresh = self.threshold if threshold is None else threshold
        is_live = live_prob >= eff_thresh

        return LivenessResult(
            is_live=is_live,
            confidence=live_prob,
            challenge_completed=LivenessChallenge.NONE,
            details={
                "method": "minifasnet_v2",
                "live_prob": round(live_prob, 4),
                "predicted_class": pred_label,
                "probs": [round(float(p), 4) for p in probs],
                "threshold": eff_thresh,
            },
        )


class LivenessDetector:
    """
    Liveness detection using facial landmarks, motion analysis, and optional MiniFASNetV2 ONNX.
    """

    def __init__(self):
        self.EYE_AR_THRESH = 0.25
        self.EYE_AR_CONSEC_FRAMES = 2
        self.SMILE_THRESH = 0.45
        self.HEAD_TURN_THRESH = 15

        self.eye_counter = 0
        self.blink_count = 0
        self.frame_history = []
        self.max_history = 30
        self.antispoof: Optional[AntiSpoofDetector] = None

    def set_antispoof_model(self, antispoof_detector: AntiSpoofDetector):
        self.antispoof = antispoof_detector

    def calculate_eye_aspect_ratio(self, eye_landmarks: List[Tuple[int, int]]) -> float:
        if len(eye_landmarks) != 6:
            return 1.0
        A = np.linalg.norm(np.array(eye_landmarks[1]) - np.array(eye_landmarks[5]))
        B = np.linalg.norm(np.array(eye_landmarks[2]) - np.array(eye_landmarks[4]))
        C = np.linalg.norm(np.array(eye_landmarks[0]) - np.array(eye_landmarks[3]))
        return float((A + B) / (2.0 * C)) if C > 0 else 1.0

    def calculate_mouth_aspect_ratio(self, mouth_landmarks: List[Tuple[int, int]]) -> float:
        if len(mouth_landmarks) < 8:
            return 0.0
        top_lip = np.array(mouth_landmarks[2])
        bottom_lip = np.array(mouth_landmarks[6])
        vertical_dist = np.linalg.norm(top_lip - bottom_lip)
        left_corner = np.array(mouth_landmarks[0])
        right_corner = np.array(mouth_landmarks[4])
        horizontal_dist = np.linalg.norm(left_corner - right_corner)
        return float(vertical_dist / horizontal_dist) if horizontal_dist > 0 else 0.0

    def detect_blink(
        self,
        left_eye_landmarks: List[Tuple[int, int]],
        right_eye_landmarks: List[Tuple[int, int]],
    ) -> Tuple[bool, float]:
        left_ear = self.calculate_eye_aspect_ratio(left_eye_landmarks)
        right_ear = self.calculate_eye_aspect_ratio(right_eye_landmarks)
        avg_ear = (left_ear + right_ear) / 2.0
        return avg_ear < self.EYE_AR_THRESH, avg_ear

    def detect_smile(self, mouth_landmarks: List[Tuple[int, int]]) -> Tuple[bool, float]:
        mar = self.calculate_mouth_aspect_ratio(mouth_landmarks)
        return mar > self.SMILE_THRESH, mar

    def detect_head_pose(self, face_landmarks: List[Tuple[int, int]], img_shape: Tuple[int, int]) -> Dict:
        if len(face_landmarks) < 5:
            return {"yaw": 0, "pitch": 0, "roll": 0}
        try:
            nose = np.array(face_landmarks[30] if len(face_landmarks) > 30 else face_landmarks[2])
            left_eye = np.array(face_landmarks[36] if len(face_landmarks) > 36 else face_landmarks[0])
            right_eye = np.array(face_landmarks[45] if len(face_landmarks) > 45 else face_landmarks[1])
            eye_center = (left_eye + right_eye) / 2
            eye_distance = np.linalg.norm(right_eye - left_eye)
            nose_to_eye_center = nose - eye_center
            yaw = np.degrees(np.arctan2(nose_to_eye_center[0], eye_distance))
            pitch = np.degrees(np.arctan2(nose_to_eye_center[1], eye_distance))
            eye_line = right_eye - left_eye
            roll = np.degrees(np.arctan2(eye_line[1], eye_line[0]))
            return {"yaw": float(yaw), "pitch": float(pitch), "roll": float(roll)}
        except Exception as e:
            logger.error(f"Error calculating head pose: {e}")
            return {"yaw": 0, "pitch": 0, "roll": 0}

    def verify_liveness_challenge(
        self,
        challenge: LivenessChallenge,
        frame_sequence: List[np.ndarray],
        face_detector=None,
    ) -> LivenessResult:
        if not frame_sequence or len(frame_sequence) < 5:
            return LivenessResult(
                is_live=False,
                confidence=0.0,
                challenge_completed=None,
                details={"error": "Insufficient frames"},
            )

        if challenge == LivenessChallenge.NONE:
            return LivenessResult(
                is_live=True,
                confidence=1.0,
                challenge_completed=LivenessChallenge.NONE,
                details={"message": "No challenge required"},
            )

        completed = False
        confidence = 0.0
        details = {}

        try:
            if challenge == LivenessChallenge.BLINK:
                eye_ratios = []
                for frame in frame_sequence:
                    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY) if len(frame.shape) == 3 else frame
                    eye_ratios.append(float(np.var(gray)))
                diff = max(eye_ratios) - min(eye_ratios) if eye_ratios else 0.0
                if len(eye_ratios) > 5 and diff > 500:
                    completed = True
                    confidence = min(0.95, 0.7 + diff / 10000)
                details["blink_detected"] = completed
                details["eye_variance"] = diff

            elif challenge == LivenessChallenge.SMILE:
                for frame in frame_sequence[-5:]:
                    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY) if len(frame.shape) == 3 else frame
                    h, _ = gray.shape
                    brightness = float(np.mean(gray[int(h * 0.6) :, :]))
                    if brightness > 100:
                        completed = True
                        confidence = 0.8
                        break
                details["smile_detected"] = completed

            elif challenge in [LivenessChallenge.TURN_HEAD_LEFT, LivenessChallenge.TURN_HEAD_RIGHT]:
                prev_center = None
                for frame in frame_sequence:
                    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY) if len(frame.shape) == 3 else frame
                    if prev_center is not None:
                        diff = cv2.absdiff(gray, prev_center)
                        motion_score = float(np.sum(diff) / diff.size)
                        if motion_score > 10:
                            completed = True
                            confidence = min(0.95, 0.7 + motion_score / 100)
                            break
                    prev_center = gray
                details["movement_detected"] = completed
        except Exception as e:
            logger.error(f"Error in liveness verification: {e}")
            return LivenessResult(
                is_live=False,
                confidence=0.0,
                challenge_completed=None,
                details={"error": str(e)},
            )

        return LivenessResult(
            is_live=completed,
            confidence=confidence,
            challenge_completed=challenge if completed else None,
            details=details,
        )

    def quick_liveness_check(self, image: np.ndarray, bbox: Optional[List[float]] = None) -> LivenessResult:
        """
        Single-image fallback check if MiniFASNet ONNX is unavailable.
        """
        try:
            roi = image
            if bbox is not None and len(bbox) >= 4:
                h, w = image.shape[:2]
                x1 = max(0, int(bbox[0]))
                y1 = max(0, int(bbox[1]))
                x2 = min(w, int(bbox[2]))
                y2 = min(h, int(bbox[3]))
                if x2 > x1 and y2 > y1:
                    roi = image[y1:y2, x1:x2]

            gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY) if len(roi.shape) == 3 else roi
            laplacian_var = float(cv2.Laplacian(gray, cv2.CV_64F).var())
            # Color channel variance helps flag washed-out screen photos
            hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV) if len(roi.shape) == 3 else None
            sat_std = float(np.std(hsv[:, :, 1])) if hsv is not None else 20.0

            is_live = laplacian_var > 40.0 and sat_std > 8.0
            confidence = min(0.9, (laplacian_var / 180.0) * 0.6 + (sat_std / 50.0) * 0.4)

            return LivenessResult(
                is_live=is_live,
                confidence=confidence,
                challenge_completed=LivenessChallenge.NONE,
                details={
                    "sharpness": round(laplacian_var, 2),
                    "saturation_std": round(sat_std, 2),
                    "method": "roi_texture_fallback",
                },
            )
        except Exception as e:
            logger.error(f"Error in quick liveness check: {e}")
            return LivenessResult(
                is_live=False,
                confidence=0.0,
                challenge_completed=None,
                details={"error": str(e)},
            )

    def verify_face_liveness(
        self,
        image: np.ndarray,
        bbox: Optional[List[float]] = None,
        threshold: Optional[float] = None,
    ) -> LivenessResult:
        """
        Preferred passive liveness check: uses MiniFASNet-V2 ONNX if loaded,
        otherwise falls back to ROI texture analysis.
        """
        if self.antispoof is not None and bbox is not None:
            try:
                return self.antispoof.predict(image, bbox, threshold=threshold)
            except Exception as e:
                logger.error(f"MiniFASNetV2 inference failed, falling back: {e}")
        return self.quick_liveness_check(image, bbox)


liveness_detector = LivenessDetector()
