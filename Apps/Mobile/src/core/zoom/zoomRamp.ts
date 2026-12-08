/**
 * Zoom control surface rules: linear lens targets over time, the operator's zoom presets, the
 * timed A→B ramp and the hold-to-zoom speeds.
 *
 * Sources (Apache-2.0):
 * - `NativeProgramZoom` (OpenPocketCine #387 `5b7834c`, moved to OpenCineMotion): linear factor
 *   targets sampled on the take clock, stop when there is no distance, refuse an invalid move.
 * - `MonitorZoomPresets`, `MonitorZoomPresetRamp` (OpenCine `f944748e`): three slots stored as the
 *   tenth the chip shows, one ramp time (off, or 0.5 s steps to 10 s), a tap only within the current
 *   FORMAT limit, the ramp sampled from `NativeProgramZoom`.
 *
 * Pocket Monitor additions on the same rules: a timed A→B ramp (any duration on the motion editor's
 * half-second grid, 0.5…60 s) and the smooth-zoom speeds for the hold keys.
 */
import { CamFov } from '../commands/camFov';

// ─────────────────────────── NativeProgramZoom ───────────────────────────

export type NativeProgramZoomCommand = { kind: 'position'; factor: number } | { kind: 'track'; factor: number } | { kind: 'stop' };

export interface NativeProgramZoomDemand {
  command: NativeProgramZoomCommand;
  destination: number;
  failureReason?: string;
  /** Seconds until the demand changes; `Infinity` once it holds. */
  nextChange: number;
}

const demand = (command: NativeProgramZoomCommand, destination: number, extra: Partial<NativeProgramZoomDemand> = {}): NativeProgramZoomDemand => ({
  command,
  destination,
  nextChange: Infinity,
  ...extra,
});

export const NativeProgramZoom = {
  /** Target cadence: above the measured 25 fps picture cadence. */
  interval: 0.02,

  demand(from: number, to: number, duration: number, elapsed: number): NativeProgramZoomDemand {
    const finite = [from, to, duration, elapsed].every(Number.isFinite);
    if (!finite || !(from >= 1) || !(to >= 1) || !(duration > 0) || !(elapsed >= 0)) {
      return demand({ kind: 'stop' }, to, { failureReason: 'Invalid zoom movement' });
    }
    if (Math.abs(from - to) <= 1e-6) return demand({ kind: 'stop' }, to);
    const fraction = Math.min(1, elapsed / duration);
    return demand({ kind: 'track', factor: from + (to - from) * fraction }, to, {
      nextChange: elapsed < duration ? duration - elapsed : Infinity,
    });
  },
};

// ─────────────────────────── MonitorZoomPresetRamp ───────────────────────────

/** Zoom writes while a ramp runs: the zoom pump's cadence (`CamFov.zoomStepInterval`, 50 ms). */
export const ZOOM_RAMP_INTERVAL_MS = Math.round(CamFov.zoomStepInterval * 1000);

/** One ramp: the zoom to ask for `elapsed` seconds in, sampled from `NativeProgramZoom`. */
export class ZoomRamp {
  constructor(
    readonly from: number,
    readonly to: number,
    readonly duration: number,
  ) {}

  factor(elapsed: number): number {
    if (!(this.duration > 0)) return this.to;
    const c = NativeProgramZoom.demand(this.from, this.to, this.duration, Math.max(0, elapsed)).command;
    return c.kind === 'track' ? c.factor : this.to;
  }

  isFinished(elapsed: number): boolean {
    return !(this.duration > 0) || !(elapsed < this.duration);
  }

  /** 0…1 through the ramp. */
  progress(elapsed: number): number {
    if (!(this.duration > 0)) return 1;
    return Math.min(1, Math.max(0, elapsed / this.duration));
  }
}

// ─────────────────────────── MonitorZoomPresets ───────────────────────────

export const ZOOM_PRESET_SLOTS = 3;
/** Off (a jump), then 0.5 s steps up to 10 s. */
export const ZOOM_PRESET_RAMP_CHOICES: readonly number[] = [0, ...Array.from({ length: 20 }, (_, i) => (i + 1) / 2)];

export const ZoomPresets = {
  /** The zoom as the chip shows it (a tenth, at least 1×); null for nothing to store. */
  shown(factor: number): number | null {
    if (!Number.isFinite(factor) || !(factor > 0)) return null;
    return Math.max(1, Math.round(factor * 10) / 10);
  },

  /** Saving over a slot replaces it; an unreadable factor or slot changes nothing. */
  save(slots: readonly (number | null)[], factor: number, index: number): (number | null)[] {
    const out = ZoomPresets.normalized(slots);
    const shown = ZoomPresets.shown(factor);
    if (index < 0 || index >= ZOOM_PRESET_SLOTS || !Number.isInteger(index) || shown == null) return out;
    out[index] = shown;
    return out;
  },

  /** Exactly three slots; unreadable entries are empty. */
  normalized(slots: readonly unknown[] | null | undefined): (number | null)[] {
    return Array.from({ length: ZOOM_PRESET_SLOTS }, (_, i) => {
      const v = slots?.[i];
      return typeof v === 'number' ? ZoomPresets.shown(v) : null;
    });
  },

  /** The zoom a tap on `index` asks for: nothing for an empty slot or one past the current limit. */
  target(slots: readonly (number | null)[], index: number, maximum: number): number | null {
    const saved = slots[index];
    if (saved == null || !Number.isFinite(maximum) || saved > maximum + 0.05) return null;
    return Math.min(saved, maximum);
  },

  snappedRamp(seconds: number): number {
    if (!Number.isFinite(seconds)) return 0;
    return ZOOM_PRESET_RAMP_CHOICES.reduce((best, c) => (Math.abs(c - seconds) < Math.abs(best - seconds) ? c : best), 0);
  },

  rampLabel(seconds: number): string {
    const s = ZoomPresets.snappedRamp(seconds);
    return s === 0 ? 'Off' : `${s} s`;
  },
};

// ─────────────────────────── Timed A→B ramp ───────────────────────────

export const ZOOM_AB_MIN_S = 0.5;
export const ZOOM_AB_MAX_S = 60;
export const ZOOM_AB_STEP_S = 0.5;
export const ZOOM_AB_DEFAULT_S = 5;
/** A readback this close to A counts as at A: no approach before the timed ramp. */
export const ZOOM_AT_TOLERANCE = 0.05;
/** The longest the approach to A may take before the ramp is refused. */
export const ZOOM_APPROACH_TIMEOUT_S = 4;

export const ZoomAB = {
  snapSeconds(seconds: number): number {
    if (!Number.isFinite(seconds)) return ZOOM_AB_DEFAULT_S;
    const c = Math.min(Math.max(seconds, ZOOM_AB_MIN_S), ZOOM_AB_MAX_S);
    return Math.round(c / ZOOM_AB_STEP_S) * ZOOM_AB_STEP_S;
  },

  secondsLabel(seconds: number): string {
    const s = ZoomAB.snapSeconds(seconds);
    return Number.isInteger(s) ? `${s} s` : `${s.toFixed(1)} s`;
  },

  /**
   * The ramp between two saved amounts, or why it cannot run: a point unset, a point past the
   * current FORMAT limit (no ceiling is assumed), or no distance to travel.
   */
  plan(
    from: number | null,
    to: number | null,
    seconds: number,
    maximum: number,
    current: number,
  ): { ramp: ZoomRamp; approach: boolean } | { error: string } {
    if (from == null || to == null) return { error: 'Set A and B first' };
    if (!Number.isFinite(maximum) || from > maximum + 0.05 || to > maximum + 0.05) return { error: 'Past this format’s zoom limit' };
    const a = Math.min(Math.max(1, from), maximum);
    const b = Math.min(Math.max(1, to), maximum);
    if (Math.abs(a - b) < 0.05) return { error: 'A and B are the same zoom' };
    const approach = !(Number.isFinite(current) && Math.abs(current - a) <= ZOOM_AT_TOLERANCE);
    return { ramp: new ZoomRamp(a, b, ZoomAB.snapSeconds(seconds)), approach };
  },
};

// ─────────────────────────── Smooth zoom ───────────────────────────

export type SmoothZoomSpeed = 'slow' | 'normal' | 'fast';
export const SMOOTH_ZOOM_SPEEDS: readonly SmoothZoomSpeed[] = ['slow', 'normal', 'fast'];

/** `zoomBy` rate for a held key: −1 … 1, the session maps it onto the body's zoom gears. */
export function smoothZoomRate(speed: SmoothZoomSpeed, direction: 1 | -1): number {
  const magnitude = speed === 'slow' ? 0.2 : speed === 'fast' ? 1 : 0.55;
  return magnitude * direction;
}
