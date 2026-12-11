import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildWsUrl,
  computeFrameMotionScore,
  computeScaledUploadSize,
  estimateImageSharpness,
  getScanPresetConfig,
  projectNormalizedBboxToViewport,
  shouldDispatchFrame,
} from '../frontend/src/lib/faceStream.ts';

test('buildWsUrl converts http and https protocols cleanly', () => {
  assert.equal(
    buildWsUrl('https://api.example.com/', 'ws/recognize/123'),
    'wss://api.example.com/ws/recognize/123'
  );
  assert.equal(
    buildWsUrl('http://localhost:8000', '/ws/student-recognize/abc/42'),
    'ws://localhost:8000/ws/student-recognize/abc/42'
  );
});

test('computeScaledUploadSize caps largest dimension at maxDim while preserving aspect ratio', () => {
  assert.deepEqual(computeScaledUploadSize(1280, 720, 480), { width: 480, height: 270 });
  assert.deepEqual(computeScaledUploadSize(720, 1280, 480), { width: 270, height: 480 });
  assert.deepEqual(computeScaledUploadSize(320, 240, 480), { width: 320, height: 240 });
  assert.deepEqual(computeScaledUploadSize(0, 720, 480), { width: 0, height: 0 });
});

test('computeFrameMotionScore detects static vs moving frames', () => {
  const frameA = new Uint8Array(64).fill(100);
  const frameB = new Uint8Array(64).fill(100);
  const frameC = new Uint8Array(64).fill(140);

  assert.equal(computeFrameMotionScore(null, frameA), 255);
  assert.equal(computeFrameMotionScore(frameA, frameB), 0);
  assert.equal(computeFrameMotionScore(frameA, frameC), 40);
});

test('estimateImageSharpness distinguishes flat blurry frames from textured sharp frames', () => {
  const width = 12;
  const height = 12;
  const flat = new Uint8Array(width * height).fill(90);
  const textured = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      textured[y * width + x] = (x + y) % 2 === 0 ? 40 : 180;
    }
  }

  const flatStats = estimateImageSharpness(flat, width, height);
  const sharpStats = estimateImageSharpness(textured, width, height);

  assert.equal(flatStats.meanLuma, 90);
  assert.equal(flatStats.laplacianVar, 0);
  assert.ok(sharpStats.laplacianVar > 1000);
});

test('shouldDispatchFrame gates dark, rate-limited, blurry, and static scenes with heartbeat bypass', () => {
  assert.equal(
    shouldDispatchFrame({
      nowMs: 1000,
      lastSentAtMs: 900,
      meanLuma: 120,
      laplacianVar: 80,
      motionScore: 10,
    }).reason,
    'rate_limit'
  );

  assert.equal(
    shouldDispatchFrame({
      nowMs: 1200,
      lastSentAtMs: 900,
      meanLuma: 5,
      laplacianVar: 80,
      motionScore: 10,
    }).reason,
    'too_dark'
  );

  assert.equal(
    shouldDispatchFrame({
      nowMs: 1200,
      lastSentAtMs: 900,
      meanLuma: 100,
      laplacianVar: 4,
      motionScore: 10,
    }).reason,
    'too_blurry'
  );

  assert.equal(
    shouldDispatchFrame({
      nowMs: 1200,
      lastSentAtMs: 900,
      meanLuma: 100,
      laplacianVar: 80,
      motionScore: 0.5,
    }).reason,
    'static_scene'
  );

  assert.equal(
    shouldDispatchFrame({
      nowMs: 2000,
      lastSentAtMs: 900,
      meanLuma: 100,
      laplacianVar: 80,
      motionScore: 0.5,
    }).shouldSend,
    true
  );
});

test('getScanPresetConfig provides faster sweep defaults and deep room high-res settings', () => {
  const sweep = getScanPresetConfig('sweep');
  const deep = getScanPresetConfig('deep');
  const single = getScanPresetConfig('single');

  assert.equal(sweep.maxDim, 960);
  assert.equal(sweep.backendMode, 'sweep');
  assert.ok(sweep.minIntervalMs < single.minIntervalMs);
  assert.ok(deep.maxDim > sweep.maxDim);
  assert.equal(single.backendMode, 'standard');
});

test('projectNormalizedBboxToViewport compensates for CSS object-cover crop and mirroring', () => {
  // 16:9 video (1280x720) inside a square 400x400 viewport -> scale = 400/720, renderedW = 711.11, offsetX = 155.55
  const proj = projectNormalizedBboxToViewport({
    normBbox: [0.5, 0.25, 0.75, 0.75],
    videoWidth: 1280,
    videoHeight: 720,
    viewportWidth: 400,
    viewportHeight: 400,
    mirrorX: false,
  });

  assert.equal(Math.round(proj.y1), 100);
  assert.equal(Math.round(proj.y2), 300);
  assert.equal(Math.round(proj.x1), 200); // center x=0.5 maps to center 200px

  const mirrored = projectNormalizedBboxToViewport({
    normBbox: [0.25, 0.25, 0.5, 0.5],
    videoWidth: 400,
    videoHeight: 400,
    viewportWidth: 400,
    viewportHeight: 400,
    mirrorX: true,
  });
  assert.equal(mirrored.x1, 200);
  assert.equal(mirrored.x2, 300);
});
