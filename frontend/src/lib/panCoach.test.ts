import { describe, expect, it } from "vitest";
import {
  classifySectorFromNormBbox,
  createInitialPanCoachState,
  getDetectionCalloutLabel,
  recordPanBlurSkip,
  updatePanCoachFromFrame,
} from "./panCoach";

describe("AI Pan-Sweep Blind-Spot Coach", () => {
  it("maps normalized bounding boxes into 3x2 classroom sectors with mirror support", () => {
    expect(classifySectorFromNormBbox([0.08, 0.18, 0.16, 0.28], false)).toBe("back_left");
    expect(classifySectorFromNormBbox([0.08, 0.18, 0.16, 0.28], true)).toBe("back_right");
    expect(classifySectorFromNormBbox([0.42, 0.56, 0.58, 0.78], false)).toBe("front_center");
    expect(classifySectorFromNormBbox([0.74, 0.58, 0.90, 0.80], false)).toBe("front_right");
    // Small distant face even lower in frame still maps to back row
    expect(classifySectorFromNormBbox([0.76, 0.50, 0.81, 0.56], false)).toBe("back_right");
  });

  it("flags blurry blind-spot clusters and instructs the teacher to hold steady", () => {
    const initial = createInitialPanCoachState();
    const next = updatePanCoachFromFrame(initial, {
      detections: [
        {
          normalized_bbox: [0.08, 0.20, 0.16, 0.30],
          match: null,
          quality: { sector: "back_left", reason: "blurry", blur_score: 21.4, face_px: 40 },
        },
        {
          normalized_bbox: [0.18, 0.22, 0.26, 0.32],
          match: null,
          quality: { sector: "back_left", reason: "blurry", blur_score: 26.0, face_px: 42 },
        },
      ],
      scanPreset: "sweep",
      presentCount: 4,
      totalStudents: 30,
      nowMs: 1000,
    });

    expect(next.hotspotSector).toBe("back_left");
    expect(next.activeBlindSpotCount).toBe(2);
    expect(next.direction).toBe("hold");
    expect(next.message).toContain("2 blurry faces in back-left");
    expect(next.sectors.back_left.status).toBe("needs_hold");
  });

  it("recommends switching to Deep Room when back-row faces are too small in sweep mode", () => {
    const initial = createInitialPanCoachState();
    const next = updatePanCoachFromFrame(initial, {
      detections: [
        {
          normalized_bbox: [0.76, 0.22, 0.80, 0.26],
          match: null,
          quality: { sector: "back_right", reason: "too_small", face_px: 22 },
        },
      ],
      scanPreset: "sweep",
      presentCount: 10,
      totalStudents: 30,
      nowMs: 2000,
    });

    expect(next.suggestDeepMode).toBe(true);
    expect(next.direction).toBe("deep_mode");
    expect(next.sectors.back_right.status).toBe("too_far");
    expect(next.message).toContain("Deep Room");
  });

  it("steers teacher back toward a recently passed blind-spot sector and clears it once matched", () => {
    const step1 = updatePanCoachFromFrame(createInitialPanCoachState(), {
      detections: [
        {
          normalized_bbox: [0.10, 0.22, 0.20, 0.34],
          match: null,
          quality: { sector: "back_left", reason: "unmatched", face_px: 46 },
        },
      ],
      scanPreset: "sweep",
      presentCount: 2,
      totalStudents: 25,
      nowMs: 1000,
    });

    // Camera pans right where front-right faces match, while back-left still has unresolved blind spot
    const step2 = updatePanCoachFromFrame(step1, {
      detections: [
        {
          normalized_bbox: [0.72, 0.56, 0.88, 0.78],
          match: { id: "s1", name: "Aarav", roll_no: "01", status: "marked_now" },
        },
      ],
      scanPreset: "sweep",
      presentCount: 3,
      totalStudents: 25,
      nowMs: 2500,
    });

    expect(step2.direction).toBe("left");
    expect(step2.message).toContain("Pan slightly left");
    expect(step2.sectors.front_right.status).toBe("clear");

    // Teacher pans back left and student matches cleanly
    const step3 = updatePanCoachFromFrame(step2, {
      detections: [
        {
          normalized_bbox: [0.10, 0.22, 0.20, 0.34],
          match: { id: "s2", name: "Riya", roll_no: "02", status: "marked_now" },
        },
      ],
      scanPreset: "sweep",
      presentCount: 4,
      totalStudents: 25,
      nowMs: 3600,
    });

    expect(step3.activeBlindSpotCount).toBe(0);
    expect(step3.sectors.back_left.status).toBe("clear");
    expect(step3.sectors.back_left.matchedStudentIds).toEqual(["s2"]);
  });

  it("prompts focus stabilization after consecutive blur-skipped frames and formats callout labels", () => {
    let state = createInitialPanCoachState();
    state = recordPanBlurSkip(state, 1000);
    expect(state.blurStreak).toBe(1);
    state = recordPanBlurSkip(state, 1100);
    expect(state.direction).toBe("hold");
    expect(state.message).toContain("Slow pan slightly");

    expect(getDetectionCalloutLabel("blurry")).toBe("Blurry · hold 1s");
    expect(getDetectionCalloutLabel("too_small")).toBe("Too far");
    expect(getDetectionCalloutLabel("near_match")).toBe("Hold 1s");
  });
});
