/**
 * The Nikon `GetLiveViewImageEx` object: a big-endian display header, then a JPEG. Pure.
 *
 * Ported from OpenCine `Sources/OpenCineNikon/PTPLiveViewObject.swift` (Apache-2.0, cb2c865).
 * Gen-1 bodies (Z 5, Z 6, Z 7, Z 50) use a 512-byte header without timecode, record state, level
 * or sound; later bodies use 1024 bytes. The native pump strips the header and draws the JPEG;
 * it hands the header to JS (a few times a second) for these readouts.
 */
import { u32le } from '../bytes';

export const LIVE_VIEW_HEADER_LENGTH = 1024;
export const LIVE_VIEW_HEADER_LENGTH_GEN1 = 512;

export interface LiveViewTimecode {
  on: boolean;
  hour: number;
  minute: number;
  second: number;
  frame: number;
}

export interface LiveViewLevel {
  roll: number;
  pitch: number;
  yaw: number;
  hasPitch: boolean;
  hasYaw: boolean;
}

export interface LiveViewSound {
  peakLeft: number;
  peakRight: number;
  currentLeft: number;
  currentRight: number;
}

export interface LiveViewAfBox {
  centerX: number;
  centerY: number;
  width: number;
  height: number;
}

export interface LiveViewFocus {
  coordinateWidth: number;
  coordinateHeight: number;
  focusResult: 'unknown' | 'notFocused' | 'focused';
  subjectDetectionActive: boolean;
  trackingAFActive: boolean;
  selectedBoxIndex: number | null;
  boxes: LiveViewAfBox[];
}

/** 0 landscape, 1 grip up (body 90° CCW), 2 grip down, 3 upside down. */
export type LiveViewRotation = 'landscape' | 'portraitGripUp' | 'portraitGripDown' | 'upsideDown';

export interface LiveViewHeader {
  timecode: LiveViewTimecode | null;
  isRecording: boolean | null;
  level: LiveViewLevel | null;
  sound: LiveViewSound | null;
  rotation: LiveViewRotation;
  focus: LiveViewFocus | null;
}

const OFF = {
  wholeWidth: 16,
  wholeHeight: 18,
  focusResult: 42,
  subjectActive: 43,
  areaCount: 44,
  selectedIndex: 45,
  trackingAFStatus: 46,
  boxArray: 48,
  soundPeakLeft: 824,
  soundPeakRight: 825,
  soundCurrentLeft: 826,
  soundCurrentRight: 827,
  recordState: 828,
  timecodeOn: 831,
  rotation: 839,
  angleRolling: 840,
  anglePitching: 844,
  angleYawing: 848,
} as const;

const MAX_BOXES = 96;
export const SOUND_MAX_SEGMENT = 14;

const u16be = (b: ArrayLike<number>, o: number) => ((b[o] << 8) | b[o + 1]) & 0xffff;
const u32be = (b: ArrayLike<number>, o: number) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];

const isSoi = (b: ArrayLike<number>, o: number) => o + 2 < b.length && b[o] === 0xff && b[o + 1] === 0xd8 && b[o + 2] === 0xff;

/** Where the JPEG starts and ends inside the object, or null when there is no JPEG. */
export function liveViewJpegRange(obj: ArrayLike<number>): { start: number; end: number } | null {
  if (obj.length < LIVE_VIEW_HEADER_LENGTH_GEN1 + 3) return null;
  for (const start of [LIVE_VIEW_HEADER_LENGTH, LIVE_VIEW_HEADER_LENGTH_GEN1]) {
    if (!isSoi(obj, start)) continue;
    const declared = u32le(obj, 12);
    const end = declared > 0 && start + declared <= obj.length ? start + declared : obj.length;
    return { start, end };
  }
  const bound = Math.min(2048, obj.length - 3);
  for (let o = 0; o <= bound; o++) if (isSoi(obj, o)) return { start: o, end: obj.length };
  return null;
}

/** The header slice: a gen-1 object stops at its JPEG, so later offsets are never read from picture bytes. */
export function liveViewHeaderBytes(obj: ArrayLike<number>): ArrayLike<number> {
  const gen1 = obj.length > LIVE_VIEW_HEADER_LENGTH_GEN1 + 1 && obj[LIVE_VIEW_HEADER_LENGTH_GEN1] === 0xff && obj[LIVE_VIEW_HEADER_LENGTH_GEN1 + 1] === 0xd8;
  const len = Math.min(obj.length, gen1 ? LIVE_VIEW_HEADER_LENGTH_GEN1 : LIVE_VIEW_HEADER_LENGTH);
  return Array.prototype.slice.call(obj, 0, len) as number[];
}

function timecode(b: ArrayLike<number>): LiveViewTimecode | null {
  if (b.length < 836) return null;
  return { on: b[OFF.timecodeOn] === 1, hour: b[832], minute: b[833], second: b[834], frame: b[835] };
}

function recording(b: ArrayLike<number>): boolean | null {
  return b.length > OFF.recordState ? b[OFF.recordState] === 1 : null;
}

const ROTATIONS: LiveViewRotation[] = ['landscape', 'portraitGripUp', 'portraitGripDown', 'upsideDown'];
function rotation(b: ArrayLike<number>): LiveViewRotation {
  if (b.length <= OFF.rotation) return 'landscape';
  return ROTATIONS[b[OFF.rotation]] ?? 'landscape';
}

function sound(b: ArrayLike<number>): LiveViewSound | null {
  if (b.length <= OFF.soundCurrentRight) return null;
  const seg = (o: number) => Math.min(b[o], SOUND_MAX_SEGMENT);
  return { peakLeft: seg(OFF.soundPeakLeft), peakRight: seg(OFF.soundPeakRight), currentLeft: seg(OFF.soundCurrentLeft), currentRight: seg(OFF.soundCurrentRight) };
}

function level(b: ArrayLike<number>): LiveViewLevel | null {
  if (b.length < OFF.angleYawing + 4) return null;
  const angle = (o: number) => {
    const raw = u32be(b, o);
    if (raw === 0xffffffff) return null;
    return (raw | 0) / 65536;
  };
  const roll = angle(OFF.angleRolling);
  if (roll == null) return null;
  const pitch = angle(OFF.anglePitching);
  const yaw = angle(OFF.angleYawing);
  return { roll, pitch: pitch ?? 0, yaw: yaw ?? 0, hasPitch: pitch != null, hasYaw: yaw != null };
}

function focus(b: ArrayLike<number>): LiveViewFocus | null {
  if (b.length < OFF.boxArray + 8) return null;
  const coordinateWidth = u16be(b, OFF.wholeWidth);
  const coordinateHeight = u16be(b, OFF.wholeHeight);
  if (coordinateWidth <= 0 || coordinateHeight <= 0) return null;
  const fr = b[OFF.focusResult];
  const subjectActive = b[OFF.subjectActive] === 1;
  const areaCount = b[OFF.areaCount];
  const selectedIndex = b[OFF.selectedIndex];
  const trackingAFActive = b.length > OFF.trackingAFStatus && b[OFF.trackingAFStatus] !== 0;
  const slots = Math.min(Math.max(areaCount, 1), MAX_BOXES);
  const boxes: LiveViewAfBox[] = [];
  for (let i = 0; i < slots; i++) {
    const base = OFF.boxArray + i * 8;
    if (base + 8 > b.length) break;
    const width = u16be(b, base);
    const height = u16be(b, base + 2);
    if (width > 0 && height > 0) boxes.push({ width, height, centerX: u16be(b, base + 4), centerY: u16be(b, base + 6) });
  }
  return {
    coordinateWidth,
    coordinateHeight,
    focusResult: fr === 2 ? 'focused' : fr === 1 ? 'notFocused' : 'unknown',
    subjectDetectionActive: subjectActive,
    trackingAFActive,
    selectedBoxIndex: subjectActive && selectedIndex < boxes.length && boxes.length > 0 ? selectedIndex : null,
    boxes,
  };
}

/** Decodes a header (or a whole object; the header slice is taken first). */
export function parseLiveViewHeader(objOrHeader: ArrayLike<number>): LiveViewHeader {
  const b = liveViewHeaderBytes(objOrHeader);
  return { timecode: timecode(b), isRecording: recording(b), level: level(b), sound: sound(b), rotation: rotation(b), focus: focus(b) };
}

/** Wraps a 0–360° angle to −180…180 (359.5 → −0.5). */
export function signedDegrees(deg: number): number {
  let w = deg % 360;
  if (w < 0) w += 360;
  return w > 180 ? w - 360 : w;
}

/** Clockwise display correction for a body rotation. */
export function rotationDisplayDegrees(r: LiveViewRotation): number {
  return r === 'portraitGripUp' ? -90 : r === 'portraitGripDown' ? 90 : r === 'upsideDown' ? 180 : 0;
}

/** One sound segment on a dBFS meter: 0 at the floor, 14 at 0 dBFS, evenly spaced (unverified on hardware upstream). */
export function soundSegmentDb(segment: number, floorDb: number): number {
  const f = Math.min(Math.max(segment, 0), SOUND_MAX_SEGMENT) / SOUND_MAX_SEGMENT;
  return floorDb * (1 - f);
}

export function formatTimecode(tc: LiveViewTimecode): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(tc.hour)}:${p(tc.minute)}:${p(tc.second)}:${p(tc.frame)}`;
}
