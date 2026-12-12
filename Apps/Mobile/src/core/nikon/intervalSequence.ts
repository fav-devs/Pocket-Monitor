/**
 * App-timed interval sequences: release, hold Bulb or Time open for the chosen seconds, wait,
 * repeat. The body's own interval timer runs only its menu settings (no MTP property sets them)
 * and refuses Bulb and Time, so the app times its own sequence (Nikon MTP spec, ZR, Z9, Z8, Z6III,
 * Zf). Pure settings, clock text and a run machine the session drives (times in seconds).
 *
 * Ported from OpenCine `Sources/OpenCineNikon/NikonIntervalSequence.swift` (Apache-2.0, 6977d92c),
 * checked against `fixtures/nikon-interval-sequence.tsv`.
 */

export type IntervalShutter = 'camera' | 'bulb' | 'time';
export type IntervalFinish = 'shots' | 'duration' | 'stopped';
export type IntervalSpacing = 'gap' | 'interval';
export type IntervalField = 'shots' | 'open' | 'duration' | 'delay' | 'gap';

export const INTERVAL_SHUTTER_LABEL: Record<IntervalShutter, string> = { camera: 'Camera', bulb: 'Bulb', time: 'Time' };
export const INTERVAL_FINISH_LABEL: Record<IntervalFinish, string> = { shots: 'Shots', duration: 'Duration', stopped: 'Until stopped' };
export const INTERVAL_SPACING_LABEL: Record<IntervalSpacing, string> = { gap: 'Gap', interval: 'Interval' };

const RANGES: Record<Exclude<IntervalField, 'shots'>, [number, number]> = {
  open: [0.1, 86_400],
  duration: [0.1, 604_800],
  delay: [0, 86_400],
  gap: [0, 86_400],
};
const SHOT_RANGE: [number, number] = [1, 1_000_000];
export const CLIP_FPS = 30;
export const MAX_FAILED_RELEASES_IN_A_ROW = 3;

const WAITS = [0, 0.5, 1, 2, 3, 4, 5, 8, 10, 15, 20, 30, 45, 60, 90, 120, 180, 300, 600, 900, 1200, 1800, 2700, 3600, 5400, 7200, 10_800, 14_400, 21_600, 28_800, 43_200, 86_400];
export const INTERVAL_OPTIONS: Record<IntervalField, readonly number[]> = {
  shots: [1, 2, 3, 5, 10, 15, 20, 30, 50, 75, 100, 150, 200, 300, 500, 750, 1000, 1500, 2000, 3000, 5000, 7500, 10_000, 20_000, 50_000, 100_000, 200_000, 500_000, 1_000_000],
  open: [0.1, 0.2, 0.5, 1, 2, 3, 4, 5, 8, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 300, 420, 600, 900, 1200, 1800, 2700, 3600, 5400, 7200, 10_800, 14_400, 21_600, 28_800, 43_200, 86_400],
  duration: [1, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1200, 1800, 2700, 3600, 5400, 7200, 10_800, 14_400, 21_600, 28_800, 43_200, 86_400, 172_800, 259_200, 345_600, 432_000, 518_400, 604_800],
  delay: WAITS,
  gap: WAITS,
};

export interface IntervalSettings {
  shutter: IntervalShutter;
  open: number;
  finish: IntervalFinish;
  shots: number;
  duration: number;
  delay: number;
  gap: number;
  spacing: IntervalSpacing;
}

const kept = (v: number, [lo, hi]: [number, number]) => {
  const tenths = Math.round((Number.isFinite(v) ? v : lo) * 10) / 10;
  return Math.min(Math.max(tenths, lo), hi);
};

export function intervalSettings(s: Partial<IntervalSettings> = {}): IntervalSettings {
  return {
    shutter: s.shutter ?? 'camera',
    open: kept(s.open ?? 180, RANGES.open),
    finish: s.finish ?? 'shots',
    shots: Math.min(Math.max(Math.round(s.shots ?? 20), SHOT_RANGE[0]), SHOT_RANGE[1]),
    duration: kept(s.duration ?? 3600, RANGES.duration),
    delay: kept(s.delay ?? 0, RANGES.delay),
    gap: kept(s.gap ?? 2, RANGES.gap),
    spacing: s.spacing ?? 'gap',
  };
}

/** Comma-separated key=value pairs laid over the defaults (the preset text). */
export function intervalSettingsFromSpec(spec: string): IntervalSettings {
  const f: Record<string, string> = {};
  for (const pair of spec.split(',')) {
    const at = pair.indexOf('=');
    if (at > 0) f[pair.slice(0, at).trim()] = pair.slice(at + 1).trim();
  }
  const num = (k: string) => {
    const v = f[k] == null || f[k] === '' ? NaN : Number(f[k]);
    return Number.isFinite(v) ? v : undefined;
  };
  const pick = <T extends string>(k: string, all: readonly T[]) => (all.includes(f[k] as T) ? (f[k] as T) : undefined);
  return intervalSettings({
    shutter: pick('shutter', ['camera', 'bulb', 'time']),
    open: num('open'),
    finish: pick('finish', ['shots', 'duration', 'stopped']),
    shots: num('shots'),
    duration: num('duration'),
    delay: num('delay'),
    gap: num('gap'),
    spacing: pick('spacing', ['gap', 'interval']),
  });
}

const specNumber = (v: number) => (Number.isInteger(v) ? String(v) : String(v));
export const intervalSpec = (s: IntervalSettings) =>
  `shutter=${s.shutter},open=${specNumber(s.open)},finish=${s.finish},shots=${s.shots},duration=${specNumber(s.duration)},delay=${specNumber(s.delay)},gap=${specNumber(s.gap)},spacing=${s.spacing}`;

export function setIntervalField(s: IntervalSettings, field: IntervalField, value: number): IntervalSettings {
  return intervalSettings({ ...s, [field]: value });
}

export function stepIntervalValue(value: number, options: readonly number[], delta: number): number {
  let current = value;
  for (let i = 0; i < Math.abs(delta); i++) {
    const next = delta > 0 ? options.find((o) => o > current + 1e-9) : [...options].reverse().find((o) => o < current - 1e-9);
    if (next == null) break;
    current = next;
  }
  return current;
}

export const stepIntervalField = (s: IntervalSettings, field: IntervalField, delta: number) => setIntervalField(s, field, stepIntervalValue(s[field], INTERVAL_OPTIONS[field], delta));
export const intervalFieldLabel = (s: IntervalSettings, field: IntervalField) => (field === 'shots' ? String(s.shots) : clockDuration(s[field]));
const isOpen = (s: IntervalSettings) => s.shutter !== 'camera';

export const intervalExposure = (s: IntervalSettings, cameraExposure: number | null) => (isOpen(s) ? s.open : Math.max(0, cameraExposure ?? 0));
const period = (s: IntervalSettings, exposure: number) => (s.spacing === 'gap' ? exposure + s.gap : Math.max(s.gap, exposure));

export function plannedFrames(s: IntervalSettings, cameraExposure: number | null): number | null {
  if (s.finish === 'shots') return s.shots;
  if (s.finish === 'stopped') return null;
  const p = period(s, intervalExposure(s, cameraExposure));
  if (!(p > 0)) return null;
  return Math.max(1, Math.ceil(s.duration / p));
}

export function estimatedSeconds(s: IntervalSettings, cameraExposure: number | null): number | null {
  const frames = plannedFrames(s, cameraExposure);
  if (frames == null) return null;
  const e = intervalExposure(s, cameraExposure);
  return s.delay + (frames - 1) * period(s, e) + e;
}

export const clipSeconds = (s: IntervalSettings, cameraExposure: number | null) => {
  const f = plannedFrames(s, cameraExposure);
  return f == null ? null : f / CLIP_FPS;
};

/** The name a saved preset gets. */
export function intervalSummary(s: IntervalSettings): string {
  const parts: string[] = [];
  if (isOpen(s)) parts.push(`${INTERVAL_SHUTTER_LABEL[s.shutter]} ${clockDuration(s.open)}`);
  if (s.finish === 'shots') parts.push(`${s.shots} frame${s.shots === 1 ? '' : 's'}`);
  else if (s.finish === 'duration') parts.push(clockDuration(s.duration));
  else parts.push('until stopped');
  parts.push(`${clockDuration(s.gap)} ${INTERVAL_SPACING_LABEL[s.spacing].toLowerCase()}`);
  if (s.delay > 0) parts.push(`${clockDuration(s.delay)} delay`);
  const text = parts.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function intervalBlockedReason(s: IntervalSettings, photo: boolean, exposureMode: string | null | undefined, offersTime: boolean): string | null {
  if (!photo) return 'Interval sequences take stills: switch the camera to photo mode.';
  if (!isOpen(s)) return null;
  if (!exposureMode) return "Waiting for the camera's exposure mode.";
  if (exposureMode !== 'M') return 'Bulb and Time exposures need the camera in M.';
  if (s.shutter === 'time' && !offersTime) return 'This camera does not offer Time here: choose Bulb.';
  return null;
}

/** "1/250" → 0.004, "2s" → 2; Bulb, Time and the rest → null. */
export function shutterLabelSeconds(label: string): number | null {
  if (label.endsWith('s')) {
    const v = Number(label.slice(0, -1));
    if (label.length > 1 && Number.isFinite(v) && v > 0) return v;
  }
  const parts = label.split('/');
  if (parts.length !== 2 || parts[0] === '' || parts[1] === '') return null;
  const n = Number(parts[0]);
  const d = Number(parts[1]);
  return Number.isFinite(n) && Number.isFinite(d) && d > 0 ? n / d : null;
}

// Clock text ---------------------------------------------------------------------------------

export function clockDuration(seconds: number): string {
  const tenths = Math.round(Math.max(0, seconds) * 10) / 10;
  if (tenths < 60) return Number.isInteger(tenths) ? `${tenths} s` : `${tenths} s`;
  const whole = Math.round(tenths);
  const units: [number, string][] = [
    [Math.floor(whole / 86_400), 'd'],
    [Math.floor((whole % 86_400) / 3600), 'h'],
    [Math.floor((whole % 3600) / 60), 'min'],
    [whole % 60, 's'],
  ];
  const first = units.findIndex(([v]) => v > 0);
  if (first < 0) return '0 s';
  const parts = [`${units[first][0]} ${units[first][1]}`];
  if (first + 1 < units.length && units[first + 1][0] > 0) parts.push(`${units[first + 1][0]} ${units[first + 1][1]}`);
  return parts.join(' ');
}

export function clockText(seconds: number): string {
  const total = Math.max(0, Math.trunc(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = s < 10 ? `0${s}` : String(s);
  if (h === 0) return `${m}:${ss}`;
  return `${h}:${m < 10 ? '0' : ''}${m}:${ss}`;
}
const countdown = (s: number) => clockText(Math.ceil(Math.max(0, s) - 1e-9));
const elapsed = (s: number) => clockText(Math.floor(Math.max(0, s) + 1e-9));

// Run ----------------------------------------------------------------------------------------

export type IntervalOutcome = { reason: 'completed' | 'stopped' | 'failed'; frames: number; failedReleases: number };

const framesText = (n: number) => `${n} frame${n === 1 ? '' : 's'}`;
export function intervalOutcomeMessage(o: IntervalOutcome): string {
  const failed = o.failedReleases > 0 ? `, ${o.failedReleases} release${o.failedReleases === 1 ? '' : 's'} failed` : '';
  if (o.reason === 'completed') return `Interval sequence done: ${framesText(o.frames)}${failed}.`;
  if (o.reason === 'stopped') return o.frames === 0 ? 'Interval sequence stopped before the first frame.' : `Interval sequence stopped after ${framesText(o.frames)}${failed}.`;
  return `Interval sequence ended: ${o.failedReleases} releases in a row failed (${framesText(o.frames)} taken).`;
}

export type IntervalAction =
  | { kind: 'expose'; frame: number; open: number | null }
  | { kind: 'wait'; until: number }
  | { kind: 'close' }
  | { kind: 'paused' }
  | { kind: 'finished'; outcome: IntervalOutcome };

type Phase =
  | { kind: 'idle' }
  | { kind: 'delay'; until: number }
  | { kind: 'exposing'; frame: number; since: number }
  | { kind: 'waiting'; until: number }
  | { kind: 'paused' }
  | { kind: 'finished'; outcome: IntervalOutcome };

export class IntervalRun {
  phase: Phase = { kind: 'idle' };
  framesTaken = 0;
  failedReleases = 0;
  pauseRequested = false;
  stopRequested = false;
  private failedInARow = 0;
  private lastStart = 0;
  private deadline: number | null = null;
  private pausedAt = 0;

  constructor(readonly settings: IntervalSettings) {}

  get running() {
    return this.phase.kind !== 'idle' && this.phase.kind !== 'finished';
  }

  get progressLabel() {
    return this.settings.finish === 'shots' ? `${this.framesTaken}/${this.settings.shots}` : String(this.framesTaken);
  }

  statusLabel(now: number): string {
    const of = this.settings.finish === 'shots' ? `/${this.settings.shots}` : '';
    const p = this.phase;
    switch (p.kind) {
      case 'idle':
        return 'Ready';
      case 'delay':
        return `Starts in ${countdown(p.until - now)}`;
      case 'exposing':
        if (!isOpen(this.settings)) return `Frame ${p.frame}${of}`;
        return `Frame ${p.frame}${of}: open ${elapsed(now - p.since)} of ${clockText(Math.round(this.settings.open))}`;
      case 'waiting':
        return `Next frame in ${countdown(p.until - now)}`;
      case 'paused':
        return this.framesTaken === 0 ? 'Paused before the first frame' : `Paused after frame ${this.framesTaken}${of}`;
      case 'finished':
        return intervalOutcomeMessage(p.outcome);
    }
  }

  overlayLabel(now: number, showCountdown: boolean, showProgress: boolean): string | null {
    const p = this.phase;
    let timing: string;
    switch (p.kind) {
      case 'idle':
      case 'finished':
        return null;
      case 'delay':
        timing = `Starts in ${countdown(p.until - now)}`;
        break;
      case 'waiting':
        timing = `Next in ${countdown(p.until - now)}`;
        break;
      case 'exposing':
        timing = isOpen(this.settings) ? `Open ${elapsed(now - p.since)}` : 'Exposing';
        break;
      case 'paused':
        timing = 'Paused';
        break;
    }
    const parts: string[] = [];
    if (showProgress) parts.push(this.progressLabel);
    if (showCountdown || p.kind === 'paused') parts.push(timing);
    return parts.length ? parts.join(' · ') : null;
  }

  start(now: number): IntervalAction | null {
    if (this.phase.kind !== 'idle') return null;
    if (this.settings.delay > 0) {
      const until = now + this.settings.delay;
      this.phase = { kind: 'delay', until };
      return { kind: 'wait', until };
    }
    return this.expose(now);
  }

  waitEnded(now: number): IntervalAction | null {
    return this.phase.kind === 'delay' || this.phase.kind === 'waiting' ? this.expose(now) : null;
  }

  exposureEnded(succeeded: boolean, now: number): IntervalAction | null {
    if (this.phase.kind !== 'exposing') return null;
    if (succeeded) {
      this.framesTaken++;
      this.failedInARow = 0;
    } else {
      this.failedReleases++;
      this.failedInARow++;
      if (this.failedInARow >= MAX_FAILED_RELEASES_IN_A_ROW) return this.finish('failed');
    }
    if (this.stopRequested) return this.finish('stopped');
    if (this.settings.finish === 'shots' && this.framesTaken >= this.settings.shots) return this.finish('completed');
    const next = this.settings.spacing === 'gap' ? now + this.settings.gap : Math.max(this.lastStart + this.settings.gap, now);
    if (this.deadline != null && next >= this.deadline) return this.finish('completed');
    if (this.pauseRequested) {
      this.pauseRequested = false;
      this.pausedAt = now;
      this.phase = { kind: 'paused' };
      return { kind: 'paused' };
    }
    if (next <= now) return this.expose(now);
    this.phase = { kind: 'waiting', until: next };
    return { kind: 'wait', until: next };
  }

  pause(now: number): IntervalAction | null {
    if (this.phase.kind === 'delay' || this.phase.kind === 'waiting') {
      this.pausedAt = now;
      this.phase = { kind: 'paused' };
      return { kind: 'paused' };
    }
    if (this.phase.kind === 'exposing') this.pauseRequested = true;
    return null;
  }

  resume(now: number): IntervalAction | null {
    if (this.phase.kind !== 'paused') return null;
    if (this.deadline != null) this.deadline += now - this.pausedAt;
    return this.expose(now);
  }

  stop(): IntervalAction | null {
    const k = this.phase.kind;
    if (k === 'delay' || k === 'waiting' || k === 'paused') return this.finish('stopped');
    if (k === 'exposing') {
      if (this.stopRequested) return null;
      this.stopRequested = true;
      return isOpen(this.settings) ? { kind: 'close' } : null;
    }
    return null;
  }

  private expose(now: number): IntervalAction {
    if (this.deadline == null && this.settings.finish === 'duration') this.deadline = now + this.settings.duration;
    this.lastStart = now;
    const frame = this.framesTaken + 1;
    this.phase = { kind: 'exposing', frame, since: now };
    return { kind: 'expose', frame, open: isOpen(this.settings) ? this.settings.open : null };
  }

  private finish(reason: IntervalOutcome['reason']): IntervalAction {
    const outcome = { reason, frames: this.framesTaken, failedReleases: this.failedReleases };
    this.phase = { kind: 'finished', outcome };
    this.pauseRequested = false;
    return { kind: 'finished', outcome };
  }
}
