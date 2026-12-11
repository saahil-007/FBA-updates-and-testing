export interface HardwareSignalParts {
  userAgent?: string;
  platform?: string;
  language?: string;
  hardwareConcurrency?: number;
  deviceMemory?: number;
  screenInfo?: string;
  timezone?: string;
  webglRenderer?: string;
  canvasData?: string;
}

let cachedDeviceFingerprint: string | null = null;

export function buildFingerprintSeed(parts: HardwareSignalParts): string {
  return [
    parts.platform || "unknown-platform",
    parts.language || "en",
    String(parts.hardwareConcurrency || 0),
    String(parts.deviceMemory || 0),
    parts.screenInfo || "0x0x0",
    parts.timezone || "UTC",
    parts.webglRenderer || "no-webgl",
    parts.canvasData || "no-canvas",
    parts.userAgent || "unknown-ua",
  ].join("|");
}

function fnv1aHex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  const p1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const p2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `${p1}${p2}${p1}${p2}`;
}

export async function hashFingerprintSeed(seed: string): Promise<string> {
  try {
    if (
      typeof crypto !== "undefined" &&
      crypto.subtle &&
      typeof TextEncoder !== "undefined"
    ) {
      const encoded = new TextEncoder().encode(seed);
      const digest = await crypto.subtle.digest("SHA-256", encoded);
      const bytes = Array.from(new Uint8Array(digest));
      return bytes
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("")
        .slice(0, 48);
    }
  } catch {
    // Fallback for non-secure contexts
  }
  return fnv1aHex(seed);
}

function getCanvasSignal(): string {
  try {
    if (typeof document === "undefined") return "no-dom";
    const canvas = document.createElement("canvas");
    canvas.width = 180;
    canvas.height = 40;
    const ctx = canvas.getContext("2d");
    if (!ctx) return "no-2d";
    ctx.textBaseline = "top";
    ctx.font = "14px Arial, sans-serif";
    ctx.fillStyle = "#1a1a2e";
    ctx.fillRect(4, 4, 80, 24);
    ctx.fillStyle = "#7c3aed";
    ctx.fillText("fba-hw-lock-1", 8, 10);
    return canvas.toDataURL().slice(-64);
  } catch {
    return "canvas-blocked";
  }
}

function getWebglSignal(): string {
  try {
    if (typeof document === "undefined") return "no-dom";
    const canvas = document.createElement("canvas");
    const gl =
      (canvas.getContext("webgl") as WebGLRenderingContext | null) ||
      (canvas.getContext("experimental-webgl") as WebGLRenderingContext | null);
    if (!gl) return "no-gl";
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    if (!ext) {
      return String(gl.getParameter(gl.RENDERER) || "gl-basic");
    }
    const vendor = gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) || "";
    const renderer = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || "";
    return `${vendor}~${renderer}`;
  } catch {
    return "gl-blocked";
  }
}

export async function getDeviceFingerprint(): Promise<string> {
  if (cachedDeviceFingerprint) return cachedDeviceFingerprint;

  try {
    if (typeof sessionStorage !== "undefined") {
      const stored = sessionStorage.getItem("fba_hw_fp");
      if (stored && stored.length >= 16) {
        cachedDeviceFingerprint = stored;
        return stored;
      }
    }
  } catch {
    // Ignore storage access errors
  }

  const nav = typeof navigator !== "undefined" ? (navigator as any) : {};
  const scr = typeof screen !== "undefined" ? screen : ({} as Screen);
  let tz = "UTC";
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    tz = "UTC";
  }

  const seed = buildFingerprintSeed({
    userAgent: nav.userAgent,
    platform: nav.platform,
    language: nav.language,
    hardwareConcurrency: nav.hardwareConcurrency,
    deviceMemory: nav.deviceMemory,
    screenInfo: `${scr.width || 0}x${scr.height || 0}x${scr.colorDepth || 0}`,
    timezone: tz,
    webglRenderer: getWebglSignal(),
    canvasData: getCanvasSignal(),
  });

  const fp = await hashFingerprintSeed(seed);
  cachedDeviceFingerprint = fp;
  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.setItem("fba_hw_fp", fp);
    }
  } catch {
    // Ignore storage access errors
  }
  return fp;
}
