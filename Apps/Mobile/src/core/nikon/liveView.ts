/**
 * The Nikon `GetLiveViewImageEx` object: a big-endian display header, then a JPEG. Pure.
 *
 * Ported from OpenCine `Sources/OpenCineNikon/PTPLiveViewObject.swift` (Apache-2.0, cb2c865).
 * Gen-1 bodies (Z 5, Z 6, Z 7, Z 50) use a 512-byte header; later bodies use 1024 bytes. A
 * 512-byte header that starts with version 1.0 (0x0001 or 0x0100) carries remaining time, sound,
 * record state, timecode, rotation and level at its own offsets (f48c820b); any other 512-byte
 * header carries none of them. Remaining record time (0bb9c5df) and the magnifier window
 * (0791da4e) follow upstream. The native pump strips the header and draws the JPEG;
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
  /** Milliseconds the card has left, only while recording (BE UINT32, at most 7,500,000). */
  remainingRecordMs: number | null;
  /** The magnifier window in AF coordinates, or null when the header has none. */
  zoomWindow: LiveViewZoomWindow | null;
  /** Byte 41: the lens is being driven (focus drive in flight). */
  focusDriving: boolean | null;
}

export interface LiveViewZoomWindow {
  wholeWidth: number;
  wholeHeight: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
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
  displayAreaWidth: 20,
  displayAreaHeight: 22,
  displayCenterX: 24,
  displayCenterY: 26,
  focusDriving: 41,
} as const;

/** Where the metadata block sits: gen-3 (1024-byte) and version 1.0 (512-byte) headers. */
interface MetadataLayout {
  remainingRecordTime: number;
  soundPeakLeft: number;
  recordState: number;
  timecodeStatus: number;
  rotation: number;
  angleRolling: number;
}
const GENERATION3: MetadataLayout = { remainingRecordTime: 816, soundPeakLeft: 824, recordState: 828, timecodeStatus: 831, rotation: 839, angleRolling: 840 };
const VERSION1: MetadataLayout = { remainingRecordTime: 384, soundPeakLeft: 388, recordState: 392, timecodeStatus: 395, rotation: 403, angleRolling: 404 };
export const MAX_REMAINING_RECORD_MS = 7_500_000;

function layoutOf(b: ArrayLike<number>): MetadataLayout | null {
  if (b.length > LIVE_VIEW_HEADER_LENGTH_GEN1) return GENERATION3;
  if (b.length !== LIVE_VIEW_HEADER_LENGTH_GEN1) return null;
  return (b[0] === 0 && b[1] === 1) || (b[0] === 1 && b[1] === 0) ? VERSION1 : null;
}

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
  const l = layoutOf(b);
  if (!l || b.length < l.timecodeStatus + 5) return null;
  const t = l.timecodeStatus;
  return { on: b[t] === 1, hour: b[t + 1], minute: b[t + 2], second: b[t + 3], frame: b[t + 4] };
}

function recording(b: ArrayLike<number>): boolean | null {
  const l = layoutOf(b);
  return l && b.length > l.recordState ? b[l.recordState] === 1 : null;
}

function remainingRecordMs(b: ArrayLike<number>): number | null {
  const l = layoutOf(b);
  if (!l || recording(b) !== true || b.length < l.remainingRecordTime + 4) return null;
  const ms = u32be(b, l.remainingRecordTime);
  return ms <= MAX_REMAINING_RECORD_MS ? ms : null;
}

const ROTATIONS: LiveViewRotation[] = ['landscape', 'portraitGripUp', 'portraitGripDown', 'upsideDown'];
function rotation(b: ArrayLike<number>): LiveViewRotation {
  const l = layoutOf(b);
  if (!l || b.length <= l.rotation) return 'landscape';
  return ROTATIONS[b[l.rotation]] ?? 'landscape';
}

function sound(b: ArrayLike<number>): LiveViewSound | null {
  const l = layoutOf(b);
  if (!l || b.length <= l.soundPeakLeft + 3) return null;
  const seg = (o: number) => Math.min(b[l.soundPeakLeft + o], SOUND_MAX_SEGMENT);
  return { peakLeft: seg(0), peakRight: seg(1), currentLeft: seg(2), currentRight: seg(3) };
}

function level(b: ArrayLike<number>): LiveViewLevel | null {
  const l = layoutOf(b);
  if (!l || b.length < l.angleRolling + 12) return null;
  const angle = (o: number) => {
    const raw = u32be(b, o);
    if (raw === 0xffffffff) return null;
    return (raw | 0) / 65536;
  };
  const roll = angle(l.angleRolling);
  if (roll == null) return null;
  const pitch = angle(l.angleRolling + 4);
  const yaw = angle(l.angleRolling + 8);
  return { roll, pitch: pitch ?? 0, yaw: yaw ?? 0, hasPitch: pitch != null, hasYaw: yaw != null };
}

function zoomWindow(b: ArrayLike<number>): LiveViewZoomWindow | null {
  if (b.length < OFF.displayCenterY + 2) return null;
  const w: LiveViewZoomWindow = {
    wholeWidth: u16be(b, OFF.wholeWidth),
    wholeHeight: u16be(b, OFF.wholeHeight),
    width: u16be(b, OFF.displayAreaWidth),
    height: u16be(b, OFF.displayAreaHeight),
    centerX: u16be(b, OFF.displayCenterX),
    centerY: u16be(b, OFF.displayCenterY),
  };
  return w.width > 0 && w.height > 0 ? w : null;
}

/** The window is smaller than the whole frame: the body sends a magnified picture. */
export const isZoomEnlarged = (w: LiveViewZoomWindow | null | undefined) =>
  !!w && w.width > 0 && w.height > 0 && w.wholeWidth > 0 && w.wholeHeight > 0 && (w.width < w.wholeWidth || w.height < w.wholeHeight);

/** AF boxes moved into the magnified picture's coordinates; boxes outside it are dropped. */
export function zoomedFocus(w: LiveViewZoomWindow, f: LiveViewFocus): LiveViewFocus {
  const ox = w.centerX - Math.trunc(w.width / 2);
  const oy = w.centerY - Math.trunc(w.height / 2);
  const boxes: LiveViewAfBox[] = [];
  let selected: number | null = null;
  f.boxes.forEach((box, i) => {
    const x = box.centerX - ox;
    const y = box.centerY - oy;
    const hw = Math.trunc(box.width / 2);
    const hh = Math.trunc(box.height / 2);
    if (x + hw < 0 || y + hh < 0 || x - hw > w.width || y - hh > w.height) return;
    if (f.selectedBoxIndex === i) selected = boxes.length;
    boxes.push({ centerX: x, centerY: y, width: box.width, height: box.height });
  });
  return { ...f, coordinateWidth: w.width, coordinateHeight: w.height, selectedBoxIndex: selected, boxes };
}

/** A point in the magnified picture back in whole-frame AF coordinates (for ChangeAfArea). */
export function zoomedWholePoint(w: LiveViewZoomWindow, x: number, y: number): { x: number; y: number } {
  const ox = w.centerX - Math.trunc(w.width / 2);
  const oy = w.centerY - Math.trunc(w.height / 2);
  return { x: Math.min(Math.max(ox + x, 0), w.wholeWidth), y: Math.min(Math.max(oy + y, 0), w.wholeHeight) };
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
  return {
    timecode: timecode(b),
    isRecording: recording(b),
    level: level(b),
    sound: sound(b),
    rotation: rotation(b),
    focus: focus(b),
    remainingRecordMs: remainingRecordMs(b),
    zoomWindow: zoomWindow(b),
    focusDriving: b.length > OFF.focusDriving ? b[OFF.focusDriving] === 1 : null,
  };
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
