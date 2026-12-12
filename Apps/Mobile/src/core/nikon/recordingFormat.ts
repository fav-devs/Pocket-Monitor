/**
 * Recording formats: MovieRecordScreenSize (0xD0A0, UINT64) and MovieFileType (0xD0AF, UINT32),
 * with slow-motion labels and each format's exact size. Pure.
 *
 * Ported from OpenCine `PTPCameraPropertyDecoders.screenSize` / `fileType`, and
 * `NikonRecordingFormatPresentation.swift` (Apache-2.0, 24c146a0). Bit layout per the Nikon MTP
 * spec (ZR), cited, never copied.
 */

export interface ScreenSize {
  width: number;
  height: number;
  fps: number;
  slowMotionFactor: number | null;
}

/** width << 48 | height << 32 | fps << 16 | special (6 bits) << 8 | supplement; special 1 is slow motion ×supplement/10. */
export function screenSize(raw: bigint): ScreenSize {
  const special = Number((raw >> 8n) & 0x3fn);
  const supplement = Number(raw & 0xffn);
  return {
    width: Number((raw >> 48n) & 0xffffn),
    height: Number((raw >> 32n) & 0xffffn),
    fps: Number((raw >> 16n) & 0xffn),
    slowMotionFactor: special === 1 && supplement >= 10 ? Math.floor(supplement / 10) : null,
  };
}

export const isPlausibleScreenSize = (s: ScreenSize) => s.width >= 640 && s.width <= 8704 && s.height >= 360 && s.height <= 5000 && s.fps >= 1 && s.fps <= 240;
export const pixelSizeLabel = (s: ScreenSize) => `${s.width}×${s.height}`;
export const rateLabel = (s: ScreenSize) => `${s.fps}p${s.slowMotionFactor ? ` ×${s.slowMotionFactor}` : ''}`;

/** "8K", "6K", "4K", else the width class ("1920" → "1080p" style is the app's; here the pixel width). */
export function resolutionClass(width: number, height: number): string {
  if (width >= 7680) return '8K';
  if (width >= 5000) return '6K';
  if (width >= 3500) return '4K';
  if (height >= 1080) return '1080p';
  return `${height}p`;
}

const CODECS: Record<number, string> = { 0x00: 'H.264', 0x01: 'H.265', 0x02: 'N-RAW', 0x10: 'ProRes 422 HQ', 0x11: 'ProRes RAW HQ', 0x31: 'R3D NE' };
const CONTAINERS: Record<number, string> = { 0: 'MOV', 1: 'MP4', 2: 'NEV', 3: 'R3D' };

/** "H.265 10-bit MOV": codec << 16 | bit depth << 8 | container. */
export function fileTypeLabel(raw: number): string {
  const codec = CODECS[(raw >>> 16) & 0xff] ?? `0x${((raw >>> 16) & 0xff).toString(16)}`;
  const container = CONTAINERS[raw & 0xff] ?? `0x${(raw & 0xff).toString(16)}`;
  return `${codec} ${(raw >>> 8) & 0xff}-bit ${container}`;
}

export const isKnownFileType = (raw: number) => CODECS[(raw >>> 16) & 0xff] != null;
/** The codec family ("H.265", "N-RAW", "R3D NE"). */
export const codecFamily = (raw: number) => CODECS[(raw >>> 16) & 0xff] ?? null;
/** N-RAW and R3D are raw masters the app cannot play. */
export const isRawFileType = (raw: number) => [0x02, 0x11, 0x31].includes((raw >>> 16) & 0xff);
