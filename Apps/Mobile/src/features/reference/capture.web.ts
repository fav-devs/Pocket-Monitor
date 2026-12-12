/**
 * Taking a reference picture in the browser and the desktop app. Only ever called from an
 * operator's tap or key.
 *
 * - Desktop app: Rust renders the picture on screen without the look, LUT or any assist
 *   (`reference_capture`, live or the player's frame) and hands back a PNG; it is kept as JPEG.
 * - Browser demo: the demo renderer draws the same moment clean (`cleanCapture`).
 * - Browser playback of a real clip: the paused `<video>` frame.
 *
 * Phones: `capture.ts`.
 */
import type { VideoSource } from '@/camera';
import { invoke, isTauri } from '@/camera/desktop/tauri';
import { REFERENCE_MAX_EDGE, fitEdge } from '@/core/reference';
import { cleanCapture, hasCleanCapture } from '@/features/picture/web/cleanCapture';
import type { CapturedStill } from './capture.types';

export interface LiveCaptureInput {
  source: VideoSource;
  aspect: number;
  streamWidth?: number;
  streamHeight?: number;
}

function toJpeg(image: CanvasImageSource, width: number, height: number, aspect: number): CapturedStill | null {
  const size = fitEdge(width, height, REFERENCE_MAX_EDGE);
  if (!size.width) return null;
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(image, 0, 0, size.width, size.height);
  return { kind: 'dataUrl', url: canvas.toDataURL('image/jpeg', 0.9), width: size.width, height: size.height, aspect };
}

function bytesOf(value: unknown): Uint8Array | null {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (Array.isArray(value)) return Uint8Array.from(value as number[]);
  return null;
}

/** The desktop picture, clean, as Rust drew it (PNG). */
async function desktopStill(): Promise<CapturedStill | null> {
  const png = bytesOf(await invoke<unknown>('reference_capture'));
  if (!png || png.length < 8) return null;
  const bitmap = await createImageBitmap(new Blob([png as BlobPart], { type: 'image/png' }));
  try {
    return toJpeg(bitmap, bitmap.width, bitmap.height, bitmap.width / bitmap.height);
  } finally {
    bitmap.close();
  }
}

function demoStill(context: 'live' | 'playback', aspect: number): CapturedStill | null {
  const still = cleanCapture(context, REFERENCE_MAX_EDGE);
  return still ? { kind: 'dataUrl', url: still.url, width: still.width, height: still.height, aspect: aspect > 0 ? aspect : still.aspect } : null;
}

export function canCaptureLive(source: VideoSource): boolean {
  if (source.kind === 'desktop') return isTauri();
  return source.kind === 'demo' && hasCleanCapture('live');
}

export async function captureLive(input: LiveCaptureInput): Promise<CapturedStill | null> {
  if (input.source.kind === 'desktop' && isTauri()) return desktopStill();
  if (input.source.kind === 'demo') return demoStill('live', input.aspect);
  return null;
}

export interface PlaybackCaptureInput {
  engine: 'video' | 'simulated' | 'desktop';
  uri: string | null;
  seconds: number;
  aspect: number;
}

export function canCapturePlayback(input: Pick<PlaybackCaptureInput, 'engine' | 'uri'>): boolean {
  if (input.engine === 'desktop') return isTauri();
  if (input.engine === 'simulated') return true;
  return !!input.uri;
}

export async function capturePlayback(input: PlaybackCaptureInput): Promise<CapturedStill | null> {
  if (input.engine === 'desktop') return isTauri() ? desktopStill() : null;
  if (input.engine === 'simulated') return demoStill('playback', input.aspect);
  // expo-video's web view is a <video>; a clip from another origin taints the canvas and throws.
  const video = Array.from(document.querySelectorAll('video')).find((v) => v.videoWidth > 0 && v.readyState >= 2);
  if (!video) return null;
  try {
    return toJpeg(video, video.videoWidth, video.videoHeight, video.videoWidth / video.videoHeight);
  } catch {
    return null;
  }
}
