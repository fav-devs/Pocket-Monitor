import { create } from 'zustand';
import type { CameraSession, ZoomState } from '@/camera';
import { ZOOM_APPROACH_TIMEOUT_S, ZOOM_RAMP_INTERVAL_MS, ZoomAB, ZoomRamp } from '@/core/zoom/zoomRamp';

/** `MonitorZoomTapStops`: ordinary taps cycle the optical range; double taps the long end. */
export function zoomTapStops(z: ZoomState): { single: number[]; extended: number[] } {
  const stops = Array.from(new Set(z.stops.filter((s) => s > 0 && s <= z.max))).sort((a, b) => a - b);
  if (stops.length <= 3) return { single: stops, extended: [] };
  const opticalCut = Math.max(z.opticalMax, 3);
  const single = stops.filter((s) => s <= opticalCut + 0.01);
  const extended = stops.filter((s) => s > opticalCut + 0.01);
  return { single, extended };
}

/** Next stop above `current`, wrapping to the first. A readback within 0.05 counts as at it. */
export function nextStop(stops: number[], current: number): number | null {
  if (stops.length === 0) return null;
  return stops.find((s) => s > current + 0.05) ?? stops[0];
}

/** L1/R1: one stop out/in. Out does not wrap to tele; in does not wrap to wide. */
export function stepStop(z: ZoomState, direction: 1 | -1): number | null {
  const stops = Array.from(new Set(z.stops)).sort((a, b) => a - b);
  if (direction > 0) return stops.find((s) => s > z.factor + 0.05) ?? null;
  for (let i = stops.length - 1; i >= 0; i--) if (stops[i] < z.factor - 0.05) return stops[i];
  return null;
}

let rampToken = 0;

/** The ramp in flight, for the zoom panel's progress and Stop. Not persisted. */
export interface ZoomRun {
  /** `preset` for a preset tap; `ab` / `ba` for the timed ramp between A and B. */
  kind: 'preset' | 'ab' | 'ba';
  phase: 'approach' | 'ramp';
  progress: number;
}

export const useZoomRun = create<{ run: ZoomRun | null }>()(() => ({ run: null }));

const setRun = (run: ZoomRun | null) => useZoomRun.setState({ run });

/**
 * Drives one `ZoomRamp` (`src/core/zoom/zoomRamp.ts`) through the session's ordinary zoom write at
 * the zoom pump cadence. A new ramp, Stop, or any other zoom input cancels it where it is.
 */
function drive(session: CameraSession, ramp: ZoomRamp, kind: ZoomRun['kind'], token: number) {
  const start = Date.now();
  const step = () => {
    if (token !== rampToken) return;
    const elapsed = (Date.now() - start) / 1000;
    session.control.setZoom(ramp.factor(elapsed)).catch(() => {});
    if (ramp.isFinished(elapsed)) {
      setRun(null);
      return;
    }
    setRun({ kind, phase: 'ramp', progress: ramp.progress(elapsed) });
    setTimeout(step, ZOOM_RAMP_INTERVAL_MS);
  };
  step();
}

/**
 * `MonitorZoomPresetRamp`: a preset tap asks for the zoom over time, sampled linearly at the
 * zoom pump cadence. A new ramp (or any zoom input) cancels the old one.
 */
export function rampZoom(session: CameraSession, to: number, seconds: number): void {
  const token = ++rampToken;
  const from = session.getState().zoom.factor;
  if (!(seconds > 0)) {
    setRun(null);
    session.control.setZoom(to).catch(() => {});
    return;
  }
  drive(session, new ZoomRamp(from, to, seconds), 'preset', token);
}

/**
 * The timed ramp: go to `from` first (an ordinary zoom jump, outside the timed part), then
 * `from`→`to` over `seconds`. Returns why it cannot run, or null once it has started.
 */
export function runZoomAB(session: CameraSession, from: number | null, to: number | null, seconds: number, kind: 'ab' | 'ba'): string | null {
  const z = session.getState().zoom;
  const plan = ZoomAB.plan(from, to, seconds, z.max, z.factor);
  if ('error' in plan) return plan.error;
  const token = ++rampToken;
  if (!plan.approach) {
    drive(session, plan.ramp, kind, token);
    return null;
  }
  setRun({ kind, phase: 'approach', progress: 0 });
  session.control.setZoom(plan.ramp.from).catch(() => {});
  const started = Date.now();
  const wait = () => {
    if (token !== rampToken) return;
    const now = session.getState().zoom.factor;
    const there = Math.abs(now - plan.ramp.from) <= 0.1;
    // The body may settle a hair off; past the timeout the ramp starts from where A was asked.
    if (there || Date.now() - started > ZOOM_APPROACH_TIMEOUT_S * 1000) drive(session, plan.ramp, kind, token);
    else setTimeout(wait, 100);
  };
  setTimeout(wait, 100);
  return null;
}

export function cancelZoomRamp() {
  rampToken++;
  if (useZoomRun.getState().run) setRun(null);
}

/** Log-scale position (0…1) of a factor on the dial ruler. */
export function zoomToUnit(z: ZoomState, factor: number) {
  if (z.max <= z.min) return 0;
  return Math.log(factor / z.min) / Math.log(z.max / z.min);
}

export function unitToZoom(z: ZoomState, u: number) {
  const t = Math.min(1, Math.max(0, u));
  return z.min * Math.pow(z.max / z.min, t);
}
