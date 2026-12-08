import { describe, expect, it } from 'vitest';
import { CamFov } from '../commands/camFov';
import { gimbalProgram, waypoint } from '../gimbal/program';
import { GimbalZoomPath, ProgramZoomDispatch, programZoomFailure } from '../gimbal/zoomPath';
import { NativeProgramZoom, smoothZoomRate, ZOOM_PRESET_RAMP_CHOICES, ZoomAB, ZoomPresets, ZoomRamp } from './zoomRamp';

// Vectors from OpenPocketCine #387 `5b7834c` (`NativeProgramZoomTests`, `GimbalProgramZoomTests`)
// and OpenCine `f944748e` (`MonitorZoomPresetsTests`, `MonitorZoomPresetRampTests`).

const track = (factor: number) => ({ kind: 'track', factor });

describe('NativeProgramZoom', () => {
  it('invalid inputs stop and equal zoom generates no targets', () => {
    expect(NativeProgramZoom.demand(3, 3, 10, 1).command).toEqual({ kind: 'stop' });
    for (const d of [0, -1, NaN, Infinity]) expect(NativeProgramZoom.demand(3, 6, d, 0).failureReason).toBeDefined();
    expect(NativeProgramZoom.demand(NaN, 6, 1, 0).failureReason).toBeDefined();
    expect(NativeProgramZoom.demand(3, 6, 1, NaN).failureReason).toBeDefined();
    expect(NativeProgramZoom.demand(3, 6, 1, 2).command).toEqual(track(6));
  });

  it('traverses the full linear range during the whole leg, both directions', () => {
    for (const [from, to] of [
      [3, 6],
      [6, 3],
    ]) {
      for (const t of [0.05, 1.25, 2.5, 3.75, 5]) {
        const c = NativeProgramZoom.demand(from, to, 5, t).command;
        expect(c.kind).toBe('track');
        if (c.kind === 'track') expect(c.factor).toBeCloseTo(from + ((to - from) * t) / 5, 9);
      }
    }
    expect(NativeProgramZoom.demand(3, 6, 5, 1).nextChange).toBeCloseTo(4, 9);
    expect(NativeProgramZoom.demand(3, 6, 5, 6).nextChange).toBe(Infinity);
  });
});

describe('GimbalZoomPath', () => {
  const program = (a: number, b: number, c: number | null, ab = 2.5, bc = 2.5) =>
    gimbalProgram({ a: waypoint(0, 0, a), b: waypoint(20, 0, b), c: c == null ? null : waypoint(30, 0, c), durationAB: ab, durationBC: bc });

  it('retains B and re-anchors to the measured zoom on resume', () => {
    const path = GimbalZoomPath.of(program(3, 6, 4, 2.5, 2));
    expect(path.nativeDemand(1.25).command).toEqual(track(4.5));
    expect(path.nativeDemand(2.5).command).toEqual(track(6));
    expect(path.nativeDemand(3.5).command).toEqual(track(5));
    expect(path.nativeDemand(4.5).command).toEqual(track(4));
    const resumed = path.remaining(1.5, 5.2, true);
    expect(resumed.legs[0].duration).toBe(1);
    expect(resumed.nativeDemand(0).command).toEqual(track(5.2));
    expect((resumed.nativeDemand(0.5).command as { factor: number }).factor).toBeCloseTo(5.6, 9);
    expect(resumed.nativeDemand(1).command).toEqual(track(6));
  });

  it('exact zoom amounts survive rounded paths and a measured resume', () => {
    const p = { ...program(1, 3, 2, 3, 2), smoothness: 1 };
    const path = GimbalZoomPath.of(p);
    expect(path.position(1.45)).toBeCloseTo(2, 9);
    expect(path.position(2.98)).toBe(3); // look-ahead stops at B rather than skipping its zoom
    expect(path.position(4.98)).toBe(2);
    const resumed = path.remaining(1.45, 2.4, true);
    expect(resumed.position(0, 0)).toBe(2.4);
    expect(resumed.legs[0].duration).toBeCloseTo(1.6, 9);
    expect(resumed.legs[1].duration).toBe(2);
    expect(resumed.position(1.59)).toBe(3);
    expect(resumed.end).toBe(2);
    const beforeB = path.remaining(2.96, 2.9, false);
    expect(beforeB.legs[0].duration).toBeCloseTo(0.04, 9);
    expect(beforeB.duration).toBeCloseTo(2.04, 9);
    const lateResume = path.remaining(4, 2.7, false);
    expect(lateResume.legs.length).toBe(1);
    expect(lateResume.duration).toBe(1);
    expect(lateResume.position(0, 0)).toBe(2.7);
  });

  it('preflight: D-Log2, FORMAT limit and missing feedback stop a zoom take, not a stationary one', () => {
    const p = program(1, 3, 2);
    const ok = { colorMode: 'normal', maximum: 12, liveZoom: 1 };
    expect(programZoomFailure(p, true, ok)).toBeNull();
    expect(programZoomFailure(p, true, { ...ok, colorMode: 'dlog2' })).toBe('Zoom moves are unavailable in D-Log2');
    expect(programZoomFailure(p, false, { ...ok, colorMode: 'dlog2' })).toBeNull();
    expect(programZoomFailure(p, true, { ...ok, colorMode: null })).toMatch(/color mode/);
    expect(programZoomFailure(program(1, 6, 2), true, { ...ok, maximum: 4 })).toBe('Saved zoom exceeds the current FORMAT limit');
    expect(programZoomFailure(p, true, { ...ok, liveZoom: null })).toBe('Wait for camera zoom feedback');
  });

  it('lens dispatch is distinct and no faster than twenty hertz', () => {
    const z = new ProgramZoomDispatch(12);
    expect(z.target(1, 0)).toBe(1);
    expect(z.hasSentTarget).toBe(true);
    expect(z.target(2, 0.049)).toBeNull();
    expect(z.target(2, 0.05)).toBe(2);
    expect(z.target(2, 0.1)).toBeNull(); // same lens
    expect(z.target(3, 0.149)).toBeNull();
    expect(z.target(3, 0.15)).toBe(3);
    expect(z.target(13, 0.2)).toBeNull(); // past the FORMAT limit
    expect(CamFov.pinchLens(3)).toBe(CamFov.lens3x);
  });
});

describe('MonitorZoomPresets', () => {
  it('saves the shown tenth and keeps three slots', () => {
    let slots = ZoomPresets.normalized([]);
    expect(slots).toEqual([null, null, null]);
    slots = ZoomPresets.save(ZoomPresets.save(ZoomPresets.save(ZoomPresets.save(slots, 1.63, 0), 2.96, 2), 4, 3), NaN, 1);
    expect(slots).toEqual([1.6, null, 3]);
    expect(ZoomPresets.save(slots, 2.2, 0)).toEqual([2.2, null, 3]);
  });

  it('a tap asks for the saved zoom only within the current limit', () => {
    const slots = [1.6, null, 12];
    expect(ZoomPresets.target(slots, 0, 12)).toBe(1.6);
    expect(ZoomPresets.target(slots, 1, 12)).toBeNull();
    expect(ZoomPresets.target(slots, 2, 12)).toBe(12);
    expect(ZoomPresets.target(slots, 2, 18)).toBe(12);
    expect(ZoomPresets.target(slots, 2, 4)).toBeNull();
    expect(ZoomPresets.target(slots, 5, 12)).toBeNull();
  });

  it('ramp is off or half-second steps to ten seconds', () => {
    expect(ZOOM_PRESET_RAMP_CHOICES[0]).toBe(0);
    expect(ZOOM_PRESET_RAMP_CHOICES[ZOOM_PRESET_RAMP_CHOICES.length - 1]).toBe(10);
    expect(ZOOM_PRESET_RAMP_CHOICES.length).toBe(21);
    expect(ZoomPresets.snappedRamp(1.3)).toBe(1.5);
    expect(ZoomPresets.snappedRamp(60)).toBe(10);
    expect(ZoomPresets.snappedRamp(-Infinity)).toBe(0);
    expect(ZoomPresets.rampLabel(0)).toBe('Off');
    expect(ZoomPresets.rampLabel(0.5)).toBe('0.5 s');
    expect(ZoomPresets.rampLabel(2)).toBe('2 s');
  });

  it('stored slots tolerate damage', () => {
    expect(ZoomPresets.normalized(null)).toEqual([null, null, null]);
    expect(ZoomPresets.normalized([2, 'zz'])).toEqual([2, null, null]);
  });
});

describe('MonitorZoomPresetRamp', () => {
  it('ramps linearly and ends on the preset', () => {
    const ramp = new ZoomRamp(1, 3, 2);
    expect(ramp.factor(0)).toBe(1);
    expect(ramp.factor(1)).toBeCloseTo(2, 9);
    expect(ramp.factor(2)).toBe(3);
    expect(ramp.factor(5)).toBe(3);
    expect(ramp.isFinished(1.9)).toBe(false);
    expect(ramp.isFinished(2)).toBe(true);
    expect(new ZoomRamp(6, 2, 4).factor(1)).toBeCloseTo(5, 9);
  });

  it('no ramp or no distance jumps straight to the preset', () => {
    const jump = new ZoomRamp(1, 2.4, 0);
    expect(jump.factor(0)).toBe(2.4);
    expect(jump.isFinished(0)).toBe(true);
    expect(new ZoomRamp(2.4, 2.4, 3).factor(0)).toBe(2.4);
    expect(new ZoomRamp(NaN, 2, 3).factor(1)).toBe(2);
  });
});

describe('Timed A→B zoom ramp', () => {
  it('plans from A to B on the half-second grid, with an approach when away from A', () => {
    const plan = ZoomAB.plan(2, 6, 3.3, 12, 1);
    expect('ramp' in plan).toBe(true);
    if ('ramp' in plan) {
      expect(plan.approach).toBe(true);
      expect(plan.ramp.duration).toBe(3.5);
      expect(plan.ramp.factor(1.75)).toBeCloseTo(4, 9);
    }
    const here = ZoomAB.plan(2, 6, 5, 12, 2.03);
    expect('ramp' in here && here.approach).toBe(false);
  });

  it('refuses unset points, points past the FORMAT limit and no distance', () => {
    expect(ZoomAB.plan(null, 6, 5, 12, 1)).toEqual({ error: 'Set A and B first' });
    expect('error' in ZoomAB.plan(2, 18, 5, 12, 1)).toBe(true);
    expect('error' in ZoomAB.plan(18, 2, 5, 18, 1)).toBe(false);
    expect(ZoomAB.plan(3, 3.02, 5, 12, 1)).toEqual({ error: 'A and B are the same zoom' });
  });

  it('snaps durations to 0.5…60 s', () => {
    expect(ZoomAB.snapSeconds(0.1)).toBe(0.5);
    expect(ZoomAB.snapSeconds(61)).toBe(60);
    expect(ZoomAB.snapSeconds(7.74)).toBe(7.5);
    expect(ZoomAB.secondsLabel(7.5)).toBe('7.5 s');
    expect(ZoomAB.secondsLabel(8)).toBe('8 s');
  });
});

describe('smooth zoom', () => {
  it('maps speeds onto zoomBy rates in −1…1', () => {
    expect(smoothZoomRate('fast', 1)).toBe(1);
    expect(smoothZoomRate('slow', -1)).toBeLessThan(0);
    expect(Math.abs(smoothZoomRate('slow', 1))).toBeLessThan(Math.abs(smoothZoomRate('normal', 1)));
  });
});
