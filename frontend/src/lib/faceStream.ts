export type FrameSkipReason =
  | 'ready'
  | 'rate_limit'
  | 'too_dark'
  | 'too_blurry'
  | 'static_scene';

export interface FrameGateInput {
  nowMs: number;
  lastSentAtMs: number;
  minIntervalMs?: number;
  heartbeatIntervalMs?: number;
  meanLuma: number;
  laplacianVar: number;
  motionScore: number;
  minLuma?: number;
  minSharpness?: number;
  minMotion?: number;
}

export interface FrameGateDecision {
  shouldSend: boolean;
  reason: FrameSkipReason;
}

export interface CapturedFramePayload {
  blob: Blob;
  width: number;
  height: number;
  thumbGray: Uint8Array;
  meanLuma: number;
  laplacianVar: number;
  motionScore: number;
}

const THUMB_WIDTH = 64;
const THUMB_HEIGHT = 48;

export function buildWsUrl(apiUrl: string, path: string): string {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  const trimmedBase = apiUrl.replace(/\/+$/, '');

  if (trimmedBase.startsWith('https://')) {
    return `wss://${trimmedBase.slice('https://'.length)}${cleanPath}`;
  }
  if (trimmedBase.startsWith('http://')) {
    return `ws://${trimmedBase.slice('http://'.length)}${cleanPath}`;
  }
  if (trimmedBase.startsWith('wss://') || trimmedBase.startsWith('ws://')) {
    return `${trimmedBase}${cleanPath}`;
  }

  if (typeof window !== 'undefined' && window.location) {
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProto}//${window.location.host}${trimmedBase}${cleanPath}`;
  }

  return `ws://localhost:8000${trimmedBase}${cleanPath}`;
}

export function computeScaledUploadSize(
  videoWidth: number,
  videoHeight: number,
  maxDim = 480
): { width: number; height: number } {
  if (videoWidth <= 0 || videoHeight <= 0 || maxDim <= 0) {
    return { width: 0, height: 0 };
  }

  const largest = Math.max(videoWidth, videoHeight);
  if (largest <= maxDim) {
    return {
      width: Math.round(videoWidth),
      height: Math.round(videoHeight),
    };
  }

  const scale = maxDim / largest;
  return {
    width: Math.max(1, Math.round(videoWidth * scale)),
    height: Math.max(1, Math.round(videoHeight * scale)),
  };
}

export function computeFrameMotionScore(
  prevGray: Uint8Array | null,
  currGray: Uint8Array
): number {
  if (!prevGray || prevGray.length !== currGray.length || currGray.length === 0) {
    return 255;
  }

  let totalDiff = 0;
  for (let i = 0; i < currGray.length; i += 1) {
    totalDiff += Math.abs(currGray[i] - prevGray[i]);
  }
  return totalDiff / currGray.length;
}

export function estimateImageSharpness(
  gray: Uint8Array,
  width: number,
  height: number
): { meanLuma: number; laplacianVar: number } {
  const totalPixels = width * height;
  if (totalPixels === 0 || gray.length < totalPixels) {
    return { meanLuma: 0, laplacianVar: 0 };
  }

  let lumaSum = 0;
  for (let i = 0; i < totalPixels; i += 1) {
    lumaSum += gray[i];
  }
  const meanLuma = lumaSum / totalPixels;

  if (width < 3 || height < 3) {
    return { meanLuma, laplacianVar: 0 };
  }

  let lapSum = 0;
  let lapSqSum = 0;
  let count = 0;

  for (let y = 1; y < height - 1; y += 1) {
    const rowOffset = y * width;
    for (let x = 1; x < width - 1; x += 1) {
      const idx = rowOffset + x;
      const lap =
        gray[idx - width] +
        gray[idx + width] +
        gray[idx - 1] +
        gray[idx + 1] -
        4 * gray[idx];
      lapSum += lap;
      lapSqSum += lap * lap;
      count += 1;
    }
  }

  if (count === 0) {
    return { meanLuma, laplacianVar: 0 };
  }

  const lapMean = lapSum / count;
  const laplacianVar = Math.max(0, lapSqSum / count - lapMean * lapMean);
  return { meanLuma, laplacianVar };
}

export function shouldDispatchFrame({
  nowMs,
  lastSentAtMs,
  minIntervalMs = 180,
  heartbeatIntervalMs = 950,
  meanLuma,
  laplacianVar,
  motionScore,
  minLuma = 16,
  minSharpness = 14,
  minMotion = 2.0,
}: FrameGateInput): FrameGateDecision {
  const elapsed = lastSentAtMs > 0 ? nowMs - lastSentAtMs : Infinity;

  if (elapsed < minIntervalMs) {
    return { shouldSend: false, reason: 'rate_limit' };
  }

  if (meanLuma < minLuma) {
    return { shouldSend: false, reason: 'too_dark' };
  }

  const heartbeatDue = elapsed >= heartbeatIntervalMs;

  if (laplacianVar < minSharpness && !heartbeatDue) {
    return { shouldSend: false, reason: 'too_blurry' };
  }

  if (motionScore < minMotion && !heartbeatDue) {
    return { shouldSend: false, reason: 'static_scene' };
  }

  return { shouldSend: true, reason: 'ready' };
}

function canvasToEncodedBlob(
  canvas: HTMLCanvasElement,
  quality = 0.82
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob(
      (webpBlob) => {
        if (webpBlob && webpBlob.size > 0 && webpBlob.type === 'image/webp') {
          resolve(webpBlob);
          return;
        }
        canvas.toBlob(
          (jpegBlob) => {
            resolve(jpegBlob && jpegBlob.size > 0 ? jpegBlob : null);
          },
          'image/jpeg',
          quality
        );
      },
      'image/webp',
      quality
    );
  });
}

export async function captureVideoFrameBlob(
  video: HTMLVideoElement,
  workCanvas: HTMLCanvasElement,
  thumbCanvas: HTMLCanvasElement,
  prevGray: Uint8Array | null,
  options?: { maxDim?: number; quality?: number }
): Promise<CapturedFramePayload | null> {
  if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
    return null;
  }

  const maxDim = options?.maxDim ?? 480;
  const quality = options?.quality ?? 0.82;
  const { width, height } = computeScaledUploadSize(video.videoWidth, video.videoHeight, maxDim);
  if (width <= 0 || height <= 0) {
    return null;
  }

  if (workCanvas.width !== width) workCanvas.width = width;
  if (workCanvas.height !== height) workCanvas.height = height;

  const ctx = workCanvas.getContext('2d', { alpha: false });
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, width, height);

  if (thumbCanvas.width !== THUMB_WIDTH) thumbCanvas.width = THUMB_WIDTH;
  if (thumbCanvas.height !== THUMB_HEIGHT) thumbCanvas.height = THUMB_HEIGHT;

  const thumbCtx = thumbCanvas.getContext('2d', { willReadFrequently: true, alpha: false });
  const thumbGray = new Uint8Array(THUMB_WIDTH * THUMB_HEIGHT);
  let meanLuma = 128;
  let laplacianVar = 100;
  let motionScore = 255;

  if (thumbCtx) {
    thumbCtx.drawImage(workCanvas, 0, 0, THUMB_WIDTH, THUMB_HEIGHT);
    const rgba = thumbCtx.getImageData(0, 0, THUMB_WIDTH, THUMB_HEIGHT).data;
    for (let i = 0, p = 0; i < thumbGray.length; i += 1, p += 4) {
      thumbGray[i] = Math.round(0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]);
    }
    const metrics = estimateImageSharpness(thumbGray, THUMB_WIDTH, THUMB_HEIGHT);
    meanLuma = metrics.meanLuma;
    laplacianVar = metrics.laplacianVar;
    motionScore = computeFrameMotionScore(prevGray, thumbGray);
  }

  const blob = await canvasToEncodedBlob(workCanvas, quality);
  if (!blob) return null;

  return {
    blob,
    width,
    height,
    thumbGray,
    meanLuma,
    laplacianVar,
    motionScore,
  };
}
