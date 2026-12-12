/**
 * Timecode jam: one start written to every ready camera together, then checked against what each
 * camera reports.
 *
 * No supported body has a jam or sync operation: a jam is each camera's own timecode origin
 * write, dispatched together, so the cameras agree to within their write latency (a few frames),
 * never to a genlock. A camera integration supplies one `TimecodeJamTarget` per camera (its
 * readiness, its write and its read-back); this module plans, runs and verifies.
 *
 * Source of truth (Apache-2.0): OpenCine `OpenCineMulticam/TimecodeJam.swift` (`6b04e344`,
 * `e5623d16`, `fede2839`) and `OpenCineAppKit/MultiviewTimecodeJam.swift` (`cd1749f7`). The rules
 * are pinned by upstream's `Fixtures/multicam-timecode-jam.tsv`, copied beside the tests.
 * This app adds one readiness, `unsupported`: the camera's integration has no timecode write (every
 * DJI body today), so the panel says so instead of trying.
 */
import type { CameraTimecode } from '../status/cameraStatus';

export type { CameraTimecode };

/** Rec Run counts only while recording; Free Run counts all the time. */
export type TimecodeJamMode = 'recRun' | 'freeRun';
export const TIMECODE_JAM_MODES: TimecodeJamMode[] = ['recRun', 'freeRun'];
export const TIMECODE_JAM_MODE_LABEL: Record<TimecodeJamMode, string> = { recRun: 'Rec Run', freeRun: 'Free Run' };

/** Where the jammed count starts: a manual `HH:MM:SS:FF` or the phone's time of day. */
export type TimecodeJamStart = { kind: 'manual'; value: CameraTimecode } | { kind: 'currentTime' };

export const CURRENT_TIME_LABEL = 'Current Time';

const tc = (hours: number, minutes: number, seconds: number, frames: number): CameraTimecode => ({ hours, minutes, seconds, frames });

/** The panel's presets: 00:00:00:00, 01:00:00:00, 10:00:00:00 and Current Time. */
export const TIMECODE_JAM_PRESETS: TimecodeJamStart[] = [
  { kind: 'manual', value: tc(0, 0, 0, 0) },
  { kind: 'manual', value: tc(1, 0, 0, 0) },
  { kind: 'manual', value: tc(10, 0, 0, 0) },
  { kind: 'currentTime' },
];

export interface TimecodeJamRequest {
  mode: TimecodeJamMode;
  start: TimecodeJamStart;
}

/** Free Run from the phone's time of day, as upstream's default request. */
export const DEFAULT_JAM_REQUEST: TimecodeJamRequest = { mode: 'freeRun', start: { kind: 'currentTime' } };

/**
 * Whether a camera can take a jam now. `unsupported` is this app's: the integration has no
 * timecode write for this camera.
 */
export type TimecodeJamReadiness = 'ready' | 'recording' | 'timecodeOff' | 'unavailable' | 'unsupported';

/** Why the camera is skipped; null when ready. */
export function readinessReason(r: TimecodeJamReadiness): string | null {
  switch (r) {
    case 'ready':
      return null;
    case 'recording':
      return 'Recording';
    case 'timecodeOff':
      return 'Rec TC is off';
    case 'unavailable':
      return 'Not connected';
    case 'unsupported':
      return "Can't set timecode";
  }
}

/** One camera as the panel lists it. */
export interface TimecodeJamCamera {
  slot: number;
  name: string;
  readiness: TimecodeJamReadiness;
  /** The nominal rate the count runs at (24, 25 or 30); null while unknown. */
  framesPerSecond: number | null;
}

/** What a camera reports after its write. */
export interface TimecodeJamReadBack {
  /** The running count from the camera's reports; null when none arrived. */
  running: CameraTimecode | null;
  /** Whether the camera's stored origin echoes the write; null when it cannot say. */
  stored: boolean | null;
}

/** A camera's refusal of a jam write, in the operator's words. */
export class TimecodeJamRefusal extends Error {
  static readonly generic = 'The camera did not take the timecode.';
}

export type TimecodeJamOutcome =
  | { kind: 'skipped'; readiness: TimecodeJamReadiness }
  | { kind: 'refused'; message: string }
  /** The running count read within tolerance; `offsetFrames` is how far ahead it read. */
  | { kind: 'verified'; written: CameraTimecode; offsetFrames: number }
  /** The running count read outside tolerance. */
  | { kind: 'mismatch'; expected: CameraTimecode; observed: CameraTimecode }
  /** The stored origin echoes the write, but no running count arrived. */
  | { kind: 'stored'; written: CameraTimecode }
  /** The camera took the write; nothing read it back. */
  | { kind: 'written'; written: CameraTimecode };

/** The camera took the jam: verified, stored or written. */
export const isJammed = (o: TimecodeJamOutcome) => o.kind === 'verified' || o.kind === 'stored' || o.kind === 'written';

/** One camera's side of a jam, supplied by its integration. */
export interface TimecodeJamTarget {
  /** The camera's readiness now (it may read the camera). */
  prepare(): Promise<TimecodeJamCamera> | TimecodeJamCamera;
  /** Writes the run mode, then the origin. Throws `TimecodeJamRefusal` with the camera's reason. */
  write(mode: TimecodeJamMode, origin: CameraTimecode): Promise<void>;
  /** The camera's running count and whether its stored origin echoes `origin`. */
  readBack(origin: CameraTimecode): Promise<TimecodeJamReadBack> | TimecodeJamReadBack;
}

export interface TimecodeJamReport {
  request: TimecodeJamRequest;
  cameras: TimecodeJamCamera[];
  outcomes: Record<number, TimecodeJamOutcome>;
}

/** How long the runner waits after the writes before it reads each camera back. */
export const JAM_SETTLE_MS = 1500;

const DAY = 86_400;

// ───────────────────────────── labels and parsing ─────────────────────────────

const two = (n: number) => (n < 10 ? `0${n}` : String(n));

/** `HH:MM:SS:FF`. */
export const timecodeLabel = (v: CameraTimecode) => [v.hours, v.minutes, v.seconds, v.frames].map(two).join(':');

export const startLabel = (s: TimecodeJamStart) => (s.kind === 'currentTime' ? CURRENT_TIME_LABEL : timecodeLabel(s.value));

export const sameStart = (a: TimecodeJamStart, b: TimecodeJamStart) => startLabel(a) === startLabel(b);

/**
 * The start a label names: `Current Time` (any case), or `HH:MM:SS:FF` with two digits a field
 * inside hour 0 to 23, minute and second 0 to 59 and frame 0 to 29 (each camera clamps the frame
 * to its rate when written). Null when it names none.
 */
export function parseStart(label: string): TimecodeJamStart | null {
  const trimmed = label.trim();
  if (trimmed.toLowerCase() === CURRENT_TIME_LABEL.toLowerCase()) return { kind: 'currentTime' };
  const fields = trimmed.split(':');
  if (fields.length !== 4 || !fields.every((f) => /^[0-9]{2}$/.test(f))) return null;
  const [h, m, s, f] = fields.map(Number);
  if (h >= 24 || m >= 60 || s >= 60 || f >= 30) return null;
  return { kind: 'manual', value: tc(h, m, s, f) };
}

/** A manual timecode from a label, null for anything else. */
export function parseTimecode(label: string): CameraTimecode | null {
  const s = parseStart(label);
  return s?.kind === 'manual' ? s.value : null;
}

// ───────────────────────────── arithmetic ─────────────────────────────

const rateOf = (fps: number | null | undefined) => (fps != null && fps > 0 ? Math.round(fps) : 24);

/**
 * The nominal count rate for a picture rate: 24, 25 or 30 for every rate of those families
 * (23.976 and 48 → 24; 50 and 100 → 25; 29.97, 60 and 120 → 30). Null while unknown.
 */
export function timecodeRate(fps: number | null | undefined): number | null {
  if (fps == null || !(fps > 0)) return null;
  for (const base of [25, 30, 24]) {
    const k = fps / base;
    const n = Math.round(k);
    if (n >= 1 && Math.abs(k - n) < 0.02) return base;
  }
  return Math.round(fps) <= 24 ? 24 : Math.round(fps) <= 25 ? 25 : 30;
}

const secondsOfDayOf = (v: CameraTimecode, rate: number) => v.hours * 3600 + v.minutes * 60 + v.seconds + v.frames / rate;

/** Time of day as a timecode at `rate`, the frame rounded down (a hair of slack keeps 0.6 s at 25 fps on its frame). */
function timecodeAt(secondsOfDay: number, rate: number): CameraTimecode {
  let seconds = secondsOfDay % DAY;
  if (seconds < 0) seconds += DAY;
  const whole = Math.floor(seconds);
  const fraction = (seconds - whole) * rate + 1e-6;
  const frames = Math.min(Math.floor(fraction), rate - 1);
  return tc(Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60, frames);
}

/** Rounds half up on every platform. */
const roundHalfUp = (v: number) => Math.floor(v + 0.5);

/**
 * The value written to a camera counting `framesPerSecond` (null while unknown): a manual start's
 * frame clamped to the rate (24 when unknown, the lowest, so the write is never out of range), or
 * the phone's local time of day at `phoneSecondsOfDay`.
 */
export function jamValue(start: TimecodeJamStart, framesPerSecond: number | null, phoneSecondsOfDay: number): CameraTimecode {
  const rate = rateOf(framesPerSecond);
  if (start.kind === 'manual') return { ...start.value, frames: Math.min(start.value.frames, rate - 1) };
  return timecodeAt(phoneSecondsOfDay, rate);
}

/**
 * What one written camera's read-back says. The running timecode must be within a second of the
 * expected count under Free Run and within a frame under Rec Run (the count holds between takes).
 * Without a running timecode, a stored origin that echoes the write is `stored`, anything else
 * `written`.
 */
export function verifyJam(input: {
  written: CameraTimecode;
  mode: TimecodeJamMode;
  framesPerSecond: number | null;
  elapsedMs: number;
  observed: CameraTimecode | null;
  stored: boolean | null;
}): TimecodeJamOutcome {
  const { written, mode, observed } = input;
  if (!observed) return input.stored === true ? { kind: 'stored', written } : { kind: 'written', written };
  const rate = rateOf(input.framesPerSecond);
  const elapsed = mode === 'freeRun' ? input.elapsedMs / 1000 : 0;
  const expected = (secondsOfDayOf(written, rate) + elapsed) % DAY;
  let difference = secondsOfDayOf(observed, rate) - expected;
  if (difference > DAY / 2) difference -= DAY;
  if (difference <= -DAY / 2) difference += DAY;
  const offset = roundHalfUp(difference * rate);
  const tolerance = mode === 'freeRun' ? rate : 1;
  if (Math.abs(offset) > tolerance) return { kind: 'mismatch', expected: timecodeAt(expected, rate), observed };
  return { kind: 'verified', written, offsetFrames: offset };
}

/** The camera row's line after a jam. */
export function outcomeLabel(o: TimecodeJamOutcome): string {
  switch (o.kind) {
    case 'skipped':
      return o.readiness === 'recording'
        ? 'Skipped: recording'
        : o.readiness === 'timecodeOff'
          ? 'Skipped: Rec TC is off'
          : o.readiness === 'unsupported'
            ? "Skipped: can't set timecode"
            : 'Skipped: not connected';
    case 'refused':
      return o.message;
    case 'verified': {
      const n = o.offsetFrames;
      if (n === 0) return 'Verified, on time';
      if (n === 1) return 'Verified, +1 frame';
      if (n === -1) return 'Verified, -1 frame';
      return n > 0 ? `Verified, +${n} frames` : `Verified, ${n} frames`;
    }
    case 'mismatch':
      return `Shows ${timecodeLabel(o.observed)}, expected ${timecodeLabel(o.expected)}`;
    case 'stored':
      return `Set to ${timecodeLabel(o.written)}, running timecode not seen`;
    case 'written':
      return `Set to ${timecodeLabel(o.written)}, not read back`;
  }
}

/** How far apart the verified cameras read, in frames; null with fewer than two verified. */
export function spreadFrames(outcomes: TimecodeJamOutcome[]): number | null {
  const offsets = outcomes.flatMap((o) => (o.kind === 'verified' ? [o.offsetFrames] : []));
  if (offsets.length < 2) return null;
  return Math.max(...offsets) - Math.min(...offsets);
}

/** The line under the panel: how many cameras took the jam, and how close the verified ones read. */
export function jamSummary(outcomes: TimecodeJamOutcome[]): string {
  const jammed = outcomes.filter(isJammed).length;
  if (jammed === 0) return outcomes.some((o) => o.kind !== 'skipped') ? 'No camera took the jam.' : 'No camera was ready to jam.';
  let line = `Jammed ${jammed} of ${outcomes.length} ${outcomes.length === 1 ? 'camera' : 'cameras'}`;
  const spread = spreadFrames(outcomes);
  if (spread != null) line += spread === 0 ? ' · on the same frame' : ` · within ${spread} frame${spread === 1 ? '' : 's'}`;
  return line;
}

/** The outcomes in camera order. */
export const orderedOutcomes = (r: TimecodeJamReport) => r.cameras.flatMap((c) => (r.outcomes[c.slot] ? [r.outcomes[c.slot]] : []));

export interface JamClock {
  /** Monotonic milliseconds. */
  now(): number;
  sleep(ms: number): Promise<void>;
}

/**
 * Runs one jam: reads every target's readiness, writes the start to the ready ones together, waits
 * `settleMs`, reads each written camera back and verifies it. `phoneSecondsOfDay` is read again
 * right before each write, so a Current Time start is the moment that camera's write goes out.
 */
export async function runTimecodeJam(
  request: TimecodeJamRequest,
  targets: TimecodeJamTarget[],
  clock: JamClock,
  phoneSecondsOfDay: () => number,
  settleMs = JAM_SETTLE_MS,
): Promise<TimecodeJamReport> {
  const cameras: TimecodeJamCamera[] = [];
  for (const t of targets) cameras.push(await t.prepare());
  const outcomes: Record<number, TimecodeJamOutcome> = {};
  for (const c of cameras) if (c.readiness !== 'ready') outcomes[c.slot] = { kind: 'skipped', readiness: c.readiness };
  // Every write starts before any is awaited, so the cameras' counts start together.
  const writes = targets.flatMap((target, i) => {
    const camera = cameras[i];
    if (camera.readiness !== 'ready') return [];
    const value = jamValue(request.start, camera.framesPerSecond, phoneSecondsOfDay());
    return [
      target.write(request.mode, value).then(
        () => ({ slot: camera.slot, value, at: clock.now(), refusal: null as string | null }),
        (e: unknown) => ({ slot: camera.slot, value, at: 0, refusal: e instanceof TimecodeJamRefusal && e.message ? e.message : TimecodeJamRefusal.generic }),
      ),
    ];
  });
  const written = new Map<number, { value: CameraTimecode; at: number }>();
  for (const w of await Promise.all(writes)) {
    if (w.refusal != null) outcomes[w.slot] = { kind: 'refused', message: w.refusal };
    else written.set(w.slot, { value: w.value, at: w.at });
  }
  if (written.size) await clock.sleep(settleMs);
  for (let i = 0; i < targets.length; i++) {
    const camera = cameras[i];
    const w = written.get(camera.slot);
    if (!w) continue;
    const back = await targets[i].readBack(w.value);
    outcomes[camera.slot] = verifyJam({
      written: w.value,
      mode: request.mode,
      framesPerSecond: camera.framesPerSecond,
      elapsedMs: clock.now() - w.at,
      observed: back.running,
      stored: back.stored,
    });
  }
  return { request, cameras, outcomes };
}

/** Seconds since local midnight at `date`, with the fraction. */
export const secondsOfDay = (date: Date) => date.getHours() * 3600 + date.getMinutes() * 60 + date.getSeconds() + date.getMilliseconds() / 1000;

/** The jam button's title for `ready` cameras. */
export function jamTitle(ready: number, jamming: boolean): string {
  if (jamming) return 'Jamming…';
  return ready === 0 ? 'No camera ready' : ready === 1 ? 'Jam 1 camera' : `Jam ${ready} cameras`;
}

/** A camera row's line: its last jam's outcome, else why it is skipped, else Ready. */
export function jamRowStatus(camera: TimecodeJamCamera, report: TimecodeJamReport | null): string {
  const o = report?.outcomes[camera.slot];
  if (o) return outcomeLabel(o);
  return readinessReason(camera.readiness) ?? 'Ready';
}
