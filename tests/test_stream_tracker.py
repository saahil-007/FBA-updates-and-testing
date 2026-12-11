import os
import sys
import unittest
import numpy as np

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "backend")))

from services.stream_tracker import (  # noqa: E402
    StreamFaceTracker,
    extract_fast_patch,
    resolve_teacher_scan_profile,
)


class StreamTrackerTests(unittest.TestCase):
    def test_scan_profile_resolution(self):
        self.assertEqual(resolve_teacher_scan_profile("standard", 1280, 720), (320, 25))
        self.assertEqual(resolve_teacher_scan_profile("sweep", 960, 540), (512, 50))
        self.assertEqual(resolve_teacher_scan_profile("deep", 1280, 720), (640, 65))
        # Auto-upgrade large frames to 512 sweep profile when mode omitted
        self.assertEqual(resolve_teacher_scan_profile(None, 960, 540), (512, 50))
        self.assertEqual(resolve_teacher_scan_profile(None, 480, 270), (320, 25))

    def test_extract_fast_patch_normalizes_and_rejects_tiny_boxes(self):
        img = np.zeros((200, 200, 3), dtype=np.uint8)
        # Textured square inside [40:100, 50:110]
        for y in range(40, 100):
            for x in range(50, 110):
                img[y, x] = ((x * 5 + y * 3) % 200) + 20

        patch = extract_fast_patch(img, [50, 40, 110, 100])
        self.assertIsNotNone(patch)
        self.assertEqual(patch.shape, (144,))
        self.assertAlmostEqual(float(np.linalg.norm(patch)), 1.0, places=4)

        tiny = extract_fast_patch(img, [50, 40, 54, 44])
        self.assertIsNone(tiny)

    def test_tracker_matches_shifted_marked_face_and_expires(self):
        tracker = StreamFaceTracker(idle_ttl_sec=1.0, max_carry_sec=2.0, patch_sim_threshold=0.9)
        img = np.zeros((300, 400, 3), dtype=np.uint8)
        for y in range(80, 160):
            for x in range(100, 160):
                img[y, x] = ((x * 7 + y * 11) % 210) + 20

        p1 = extract_fast_patch(img, [100, 80, 160, 160])
        match_payload = {
            "id": "stu-1",
            "name": "Aarav",
            "roll_no": "14",
            "confidence": 72.5,
            "status": "marked_now",
        }
        tracker.update_tracks("sess-1", [([0.25, 0.26, 0.40, 0.53], p1, match_payload)], now=10.0)

        # Pan camera right -> face shifts left in normalized coords at t=10.2
        matches = tracker.match_tracked(
            "sess-1",
            norm_bboxes=[[0.15, 0.27, 0.30, 0.54]],
            patches=[p1],
            is_marked_fn=lambda sid: sid == "stu-1",
            now=10.2,
        )
        self.assertIsNotNone(matches[0])
        self.assertEqual(matches[0]["id"], "stu-1")
        self.assertEqual(matches[0]["status"], "already_marked")

        # Expired beyond max_carry_sec -> must force fresh ArcFace verification
        expired = tracker.match_tracked(
            "sess-1",
            norm_bboxes=[[0.15, 0.27, 0.30, 0.54]],
            patches=[p1],
            is_marked_fn=lambda sid: sid == "stu-1",
            now=12.5,
        )
        self.assertIsNone(expired[0])


if __name__ == "__main__":
    unittest.main()
