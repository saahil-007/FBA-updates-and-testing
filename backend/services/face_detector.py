import os
import logging
import numpy as np
import cv2
import onnxruntime as ort

logger = logging.getLogger("FBA-Backend.Detector")


def _resolve_onnx_threads() -> int:
    env_val = os.environ.get("ONNX_THREADS")
    if env_val:
        try:
            return max(1, int(env_val))
        except ValueError:
            pass
    return 1


class FaceDetector:
    def __init__(self, model_path: str):
        threads = _resolve_onnx_threads()
        sess_options = ort.SessionOptions()
        # Disable memory arena to prevent pre-allocating large chunks (critical for 512MB container limit)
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
        self.input_name = self.session.get_inputs()[0].name
        self.strides = [8, 16, 32]
        self._anchor_cache = {}
        # Precompute anchor grid only for 320x320 live stream to conserve memory
        self._anchor_cache[320] = self._generate_anchor_centers((320, 320))

        self.target_size = (320, 320)
        self.anchor_centers = self._anchor_cache[320]
        logger.info(f"Detector initialized (threads={threads}, providers={providers})")

    def _generate_anchor_centers(self, target_size):
        anchor_centers = []
        for stride in self.strides:
            h, w = target_size[0] // stride, target_size[1] // stride
            anchor_grid = np.stack(np.mgrid[:h, :w][::-1], axis=-1).reshape(-1, 2)
            # SCRFD has 2 anchors per location
            anchor_centers.append(np.repeat(anchor_grid * stride, 2, axis=0).astype(np.float32))
        return anchor_centers

    def _get_anchors(self, input_size: int):
        anchors = self._anchor_cache.get(input_size)
        if anchors is None:
            anchors = self._generate_anchor_centers((input_size, input_size))
            self._anchor_cache[input_size] = anchors
        return anchors

    def detect(
        self,
        img,
        threshold: float = 0.5,
        max_num: int = 25,
        input_size: int = 320,
        allow_low_thresh_fallback: bool = False,
    ):
        if img is None:
            return [], []

        h, w = img.shape[:2]
        im_ratio = float(h) / w
        if im_ratio > 1:
            new_h = input_size
            new_w = max(1, int(new_h / im_ratio))
        else:
            new_w = input_size
            new_h = max(1, int(new_w * im_ratio))

        det_scale = float(new_h) / h
        resized_img = cv2.resize(img, (new_w, new_h), interpolation=cv2.INTER_LINEAR)

        # Pad to square input_size x input_size
        det_img = np.zeros((input_size, input_size, 3), dtype=np.uint8)
        det_img[:new_h, :new_w, :] = resized_img

        blob = cv2.dnn.blobFromImage(
            det_img,
            1.0 / 128.0,
            (input_size, input_size),
            (127.5, 127.5, 127.5),
            swapRB=True,
        )

        anchors_by_stride = self._get_anchors(input_size)
        outputs = self.session.run(None, {self.input_name: blob})

        scores_list = outputs[:3]
        bboxes_list = outputs[3:6]
        kpss_list = outputs[6:9]

        proposals = []
        scores_all = []
        kpss_all = []

        for idx, stride in enumerate(self.strides):
            scores = scores_list[idx][:, 0]
            pos_inds = np.where(scores >= threshold)[0]
            if len(pos_inds) == 0:
                continue

            bboxes = bboxes_list[idx][pos_inds] * stride
            anchors = anchors_by_stride[idx][pos_inds]
            pos_scores = scores[pos_inds]

            x1 = (anchors[:, 0] - bboxes[:, 0]) / det_scale
            y1 = (anchors[:, 1] - bboxes[:, 1]) / det_scale
            x2 = (anchors[:, 0] + bboxes[:, 2]) / det_scale
            y2 = (anchors[:, 1] + bboxes[:, 3]) / det_scale

            if idx < len(kpss_list):
                pos_kpss = kpss_list[idx][pos_inds] * stride
                pos_kpss_decoded = np.empty_like(pos_kpss)
                for i in range(5):
                    pos_kpss_decoded[:, i * 2] = (anchors[:, 0] + pos_kpss[:, i * 2]) / det_scale
                    pos_kpss_decoded[:, i * 2 + 1] = (anchors[:, 1] + pos_kpss[:, i * 2 + 1]) / det_scale
                kpss_all.append(pos_kpss_decoded)

            proposals.append(np.stack([x1, y1, x2, y2], axis=-1))
            scores_all.append(pos_scores)

        if not proposals:
            if allow_low_thresh_fallback and threshold > 0.25:
                return self.detect(
                    img,
                    threshold=0.25,
                    max_num=max_num,
                    input_size=input_size,
                    allow_low_thresh_fallback=False,
                )
            return [], []

        proposals = np.concatenate(proposals, axis=0)
        scores_all = np.concatenate(scores_all, axis=0)

        nms_proposals = proposals.copy()
        nms_proposals[:, 2] = nms_proposals[:, 2] - nms_proposals[:, 0]
        nms_proposals[:, 3] = nms_proposals[:, 3] - nms_proposals[:, 1]

        indices = cv2.dnn.NMSBoxes(nms_proposals.tolist(), scores_all.tolist(), threshold, 0.4)
        if len(indices) == 0:
            return [], []

        if isinstance(indices, np.ndarray):
            indices = indices.flatten()

        # Sort kept indices by score descending before capping to max_num
        indices = sorted(indices, key=lambda idx: float(scores_all[idx]), reverse=True)[:max_num]

        final_boxes = proposals[indices].tolist()
        final_kpss = []
        if kpss_all:
            kpss_cat = np.concatenate(kpss_all, axis=0)
            for idx in indices:
                final_kpss.append(kpss_cat[idx].reshape(5, 2).tolist())

        return final_boxes, final_kpss
