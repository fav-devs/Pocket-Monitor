/**
 * Motion Control's linear zoom track: the lens follows the saved zoom amounts A→B(→C) on the take
 * clock, one straight line per leg, and visits B's amount even when the angular path rounds B.
 *
 * Source (Apache-2.0): OpenPocketCine #387 `5b7834c` — `GimbalZoomPath.swift`, the preflight of
 * `GimbalProgramZoom.failureReason` and the distinct-lens dispatch of `lensTarget(for:at:)`.
 * Pocket Monitor sends each sample as the ordinary zoom SET (`Commands.setZoom`), so the dispatch
 * cadence is the zoom pump's 50 ms (upstream's 20 Hz path); the 4 Pro 50 Hz path is not ported.
 */
import { CamFov } from '../commands/camFov';
import { NativeProgramZoom, type NativeProgramZoomDemand } from '../zoom/zoomRamp';
import type { GimbalProgram } from './program';

export interface ZoomLeg {
  from: number;
  to: number;
  duration: number;
}

export class GimbalZoomPath {
  constructor(readonly legs: ZoomLeg[]) {}

  static of(program: GimbalProgram): GimbalZoomPath {
    const legs: ZoomLeg[] = [];
    if (program.a && program.b) {
      legs.push({ from: program.a.zoom, to: program.b.zoom, duration: program.durationAB });
      if (program.c) legs.push({ from: program.b.zoom, to: program.c.zoom, duration: program.durationBC });
    }
    return new GimbalZoomPath(legs);
  }

  get duration(): number {
    return this.legs.reduce((s, l) => s + l.duration, 0);
  }

  get end(): number {
    return this.legs[this.legs.length - 1]?.to ?? 1;
  }

  /** The zoom `time` seconds in, `lookAhead` early, never past the end of the current leg. */
  position(time: number, lookAhead = 0.05): number {
    let t = Math.max(0, time);
    for (const leg of this.legs) {
      if (t < leg.duration - 1e-9) {
        const fraction = Math.min(1, (t + lookAhead) / leg.duration);
        return leg.from + (leg.to - leg.from) * fraction;
      }
      t -= leg.duration;
    }
    return this.end;
  }

  nativeDemand(time: number): NativeProgramZoomDemand {
    let remaining = Math.max(0, time);
    for (const leg of this.legs) {
      if (remaining < leg.duration - 1e-9) return NativeProgramZoom.demand(leg.from, leg.to, leg.duration, remaining);
      remaining = Math.max(0, remaining - leg.duration);
    }
    return { command: { kind: 'track', factor: this.end }, destination: this.end, nextChange: Infinity };
  }

  /** The rest of the path after `time`, starting from the measured `zoom`. */
  remaining(time: number, zoom: number, quantized: boolean): GimbalZoomPath {
    const legs = this.legs.map((l) => ({ ...l }));
    let consumed = Math.max(0, time);
    while (legs.length > 1 && consumed >= legs[0].duration - 1e-9) consumed -= legs.shift()!.duration;
    if (legs.length === 0) return new GimbalZoomPath(legs);
    const rest = Math.max(0, legs[0].duration - consumed);
    legs[0].duration = quantized ? Math.max(0.1, Math.ceil((rest - 1e-9) * 10) / 10) : rest;
    const total = legs.reduce((s, l) => s + l.duration, 0);
    if (total < 0.1) legs[0].duration += 0.1 - total;
    legs[0].from = zoom;
    return new GimbalZoomPath(legs);
  }
}

/** What the zoom track needs from the camera right now (received values, not optimistic pins). */
export interface ProgramZoomContext {
  colorMode: string | null;
  /** The current FORMAT's longest zoom stop. */
  maximum: number;
  liveZoom: number | null;
}

/** Why the program's zoom track cannot run; null when it can (or when it does not zoom). */
export function programZoomFailure(program: GimbalProgram, changesZoom: boolean, ctx: ProgramZoomContext): string | null {
  if (!changesZoom) return null;
  if (ctx.colorMode == null) return 'Wait for camera color mode before a zoom move';
  if (ctx.colorMode === 'dlog2') return 'Zoom moves are unavailable in D-Log2';
  const points = [program.a, program.b, program.c].filter((w) => w != null);
  if (!points.every((w) => Number.isFinite(w.zoom) && w.zoom >= 1 && w.zoom <= ctx.maximum)) return 'Saved zoom exceeds the current FORMAT limit';
  const live = ctx.liveZoom;
  if (live == null || !Number.isFinite(live) || live < 1 || live > ctx.maximum) return 'Wait for camera zoom feedback';
  return null;
}

/** Lens samples at most every 50 ms, and only when the lens position changes. */
export const PROGRAM_ZOOM_INTERVAL_S = 0.05;

export class ProgramZoomDispatch {
  private sampledAt = -Infinity;
  private lastLens: number | null = null;
  hasSentTarget = false;

  constructor(private readonly maximum: number) {}

  /** The factor to send at `now` for `factor`, or null (too soon, out of range, or no lens change). */
  target(factor: number, now: number): number | null {
    if (!Number.isFinite(factor) || !Number.isFinite(now) || now - this.sampledAt < PROGRAM_ZOOM_INTERVAL_S - 1e-9) return null;
    this.sampledAt = now;
    if (factor < 1 || factor > this.maximum) return null;
    const lens = CamFov.pinchLens(factor);
    if (lens === this.lastLens) return null;
    this.lastLens = lens;
    this.hasSentTarget = true;
    return factor;
  }

  reset(): void {
    this.sampledAt = -Infinity;
    this.lastLens = null;
  }
}
