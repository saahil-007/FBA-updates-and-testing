import test from "node:test";
import assert from "node:assert/strict";
import {
  buildFingerprintSeed,
  hashFingerprintSeed,
  getDeviceFingerprint,
} from "../frontend/src/lib/deviceFingerprint";

test("buildFingerprintSeed combines hardware fields deterministically", () => {
  const s1 = buildFingerprintSeed({
    platform: "Linux armv8l",
    language: "en-IN",
    hardwareConcurrency: 8,
    deviceMemory: 8,
    screenInfo: "412x915x24",
    timezone: "Asia/Kolkata",
    webglRenderer: "Qualcomm~Adreno",
    canvasData: "canvas1",
    userAgent: "Chrome/130",
  });
  const s2 = buildFingerprintSeed({
    platform: "Linux armv8l",
    language: "en-IN",
    hardwareConcurrency: 8,
    deviceMemory: 8,
    screenInfo: "412x915x24",
    timezone: "Asia/Kolkata",
    webglRenderer: "Qualcomm~Adreno",
    canvasData: "canvas1",
    userAgent: "Chrome/130",
  });
  assert.equal(s1, s2);
  assert.ok(s1.includes("Asia/Kolkata"));
  assert.ok(s1.includes("Qualcomm~Adreno"));
});

test("hashFingerprintSeed returns stable non-empty hex digest", async () => {
  const h1 = await hashFingerprintSeed("seed-alpha");
  const h2 = await hashFingerprintSeed("seed-alpha");
  const h3 = await hashFingerprintSeed("seed-beta");
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
  assert.ok(h1.length >= 16);
});

test("getDeviceFingerprint succeeds safely in non-browser environment", async () => {
  const fp = await getDeviceFingerprint();
  assert.ok(typeof fp === "string" && fp.length >= 16);
});
