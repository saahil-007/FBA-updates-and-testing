import os
import logging
import numpy as np
import cv2
import onnxruntime as ort

logger = logging.getLogger("FBA-Backend.Recognizer")


def _resolve_onnx_threads() -> int:
    env_val = os.environ.get("ONNX_THREADS")
    if env_val:
        try:
            return max(1, int(env_val))
        except ValueError:
            pass
    return min(2, os.cpu_count() or 1)


# Standard 5-point InsightFace alignment template for 112x112
_ARC_FACE_DST = np.array(
    [
        [38.2946, 51.6963],
        [73.5318, 51.5014],
        [56.0252, 71.7366],
        [41.5493, 92.3655],
        [70.7299, 92.2041],
    ],
    dtype=np.float32,
)


class FaceRecognizer:
    def __init__(self, model_path: str):
        threads = _resolve_onnx_threads()
        sess_options = ort.SessionOptions()
        # Disable CPU memory arena: ensures ONNX Runtime does not hold a large memory pool for the 170MB weights
        sess_options.enable_cpu_mem_arena = False
        sess_options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        # Basic optimization avoids in-memory tensor duplication during constant folding
        sess_options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
        sess_options.intra_op_num_threads = threads
        sess_options.inter_op_num_threads = 1

        available_providers = ort.get_available_providers()
        providers = ["CPUExecutionProvider"]
        if "CUDAExecutionProvider" in available_providers:
            providers.insert(0, "CUDAExecutionProvider")

        self.session = ort.InferenceSession(model_path, sess_options, providers=providers)
        input_meta = self.session.get_inputs()[0]
        self.input_name = input_meta.name
        self.input_shape = input_meta.shape
        self.input_size = (112, 112)
        logger.info(
            f"Recognizer initialized (threads={threads}, input={self.input_name}, shape={self.input_shape}, providers={providers})"
        )

    def align_face(self, img, kps):
        src = np.array(kps, dtype=np.float32)
        tform, _ = cv2.estimateAffinePartial2D(src, _ARC_FACE_DST, method=cv2.LMEDS)
        if tform is None:
            return None
        return cv2.warpAffine(img, tform, self.input_size, borderValue=0.0)

    def _prepare_face_crop(self, img, bbox, kps=None):
        face_img = None
        if kps is not None:
            face_img = self.align_face(img, kps)

        if face_img is None:
            x1, y1, x2, y2 = bbox
            w, h = x2 - x1, y2 - y1
            margin_x, margin_y = w * 0.1, h * 0.1
            x1 = max(0, int(x1 - margin_x))
            y1 = max(0, int(y1 - margin_y))
            x2 = min(img.shape[1], int(x2 + margin_x))
            y2 = min(img.shape[0], int(y2 + margin_y))
            crop = img[y1:y2, x1:x2]
            if crop.size == 0:
                return None
            face_img = cv2.resize(crop, self.input_size, interpolation=cv2.INTER_LINEAR)

        return face_img

    @staticmethod
    def _faces_to_nchw_blob(face_imgs):
        # Vectorized BGR -> RGB, normalize to [-1, 1], HWC -> NCHW
        batch = np.stack(face_imgs, axis=0).astype(np.float32)
        batch = batch[:, :, :, ::-1]
        batch = (batch - 127.5) * (1.0 / 127.5)
        return np.ascontiguousarray(np.transpose(batch, (0, 3, 1, 2)))

    @staticmethod
    def _normalize_batch_output(out: np.ndarray, count: int) -> np.ndarray:
        arr = np.asarray(out, dtype=np.float32)
        if arr.ndim == 1:
            arr = arr.reshape(1, -1)
        elif arr.ndim > 2:
            arr = arr.reshape(count, -1)
        norms = np.linalg.norm(arr, axis=1, keepdims=True)
        norms = np.maximum(norms, 1e-12)
        return arr / norms

    def get_embeddings(self, img, bboxes, kpss=None, use_tta: bool = False):
        """
        Batched face embedding extraction.
        - Live recognition uses use_tta=False (1 ONNX forward pass for all faces in batch).
        - Enrollment scripts can pass use_tta=True for flipped test-time augmentation.
        """
        if img is None or not bboxes:
            return []

        face_imgs = []
        valid_positions = []
        for i, bbox in enumerate(bboxes):
            kps = kpss[i] if kpss and i < len(kpss) else None
            crop = self._prepare_face_crop(img, bbox, kps)
            if crop is not None:
                face_imgs.append(crop)
                valid_positions.append(i)

        if not face_imgs:
            return [[0.0] * 512 for _ in bboxes]

        n_valid = len(face_imgs)
        results = [[0.0] * 512 for _ in bboxes]

        try:
            if use_tta:
                flipped = [cv2.flip(f, 1) for f in face_imgs]
                blob = self._faces_to_nchw_blob(face_imgs + flipped)
                raw = self.session.run(None, {self.input_name: blob})[0]
                normed = self._normalize_batch_output(raw, 2 * n_valid)
                combined = normed[:n_valid] + normed[n_valid:]
                combined_norms = np.maximum(np.linalg.norm(combined, axis=1, keepdims=True), 1e-12)
                final_vecs = combined / combined_norms
            else:
                blob = self._faces_to_nchw_blob(face_imgs)
                raw = self.session.run(None, {self.input_name: blob})[0]
                final_vecs = self._normalize_batch_output(raw, n_valid)

            for pos, vec in zip(valid_positions, final_vecs):
                results[pos] = vec.tolist()
        except Exception as e:
            logger.error(f"Batched embedding inference failed ({e}); falling back to per-face inference")
            for pos, face_img in zip(valid_positions, face_imgs):
                try:
                    blob = self._faces_to_nchw_blob([face_img])
                    raw = self.session.run(None, {self.input_name: blob})[0]
                    vec = self._normalize_batch_output(raw, 1)[0]
                    results[pos] = vec.tolist()
                except Exception as inner_e:
                    logger.error(f"Per-face fallback failed for face {pos}: {inner_e}")

        return results

    def get_embedding(self, img, bbox, kps=None, use_tta: bool = True):
        res = self.get_embeddings(img, [bbox], [kps] if kps else None, use_tta=use_tta)
        return res[0] if res else None

    def compute_similarity(self, feat1, feat2):
        a = np.asarray(feat1, dtype=np.float32).flatten()
        b = np.asarray(feat2, dtype=np.float32).flatten()
        return float(np.dot(a, b) / (np.linalg.norm(a) * np.linalg.norm(b) + 1e-6))
