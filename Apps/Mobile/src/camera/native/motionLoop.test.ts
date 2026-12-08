import { describe, expect, it } from 'vitest';
import { MotionLoops } from '@/core/gimbal/loop';
import { gimbalProgram, waypoint } from '@/core/gimbal/program';
import { planContinuedPass, planProgram } from './motionPlan';

const point = (yaw: number, pitch = 0) => waypoint(yaw, pitch, 1, pitch);

describe('looping pass plans', () => {
  it('a ping-pong pass starts at once from the last end, exact legs reversed with swapped durations', () => {
    const p = gimbalProgram({ a: point(0), b: point(30), c: point(30, 20), durationAB: 3, durationBC: 2 });
    const loop = { mode: 'pingpong' as const, count: null };
    const back = planContinuedPass(MotionLoops.passProgram(p, loop, 1));
    expect(typeof back).toBe('object');
    if (typeof back !== 'object') return;
    expect(back.approach).toEqual([]);
    expect(back.takeStart).toBe(0);
    expect(back.end).toBe(5);
    expect(back.take.map((m) => [m.at, m.yawDeg, m.nativePitchDeg, m.durationS])).toEqual([
      [0, 30, 0, 2],
      [2, 0, 0, 3],
    ]);
  });

  it('a wide reverse keeps the reachable subdivisions', () => {
    const p = gimbalProgram({ a: point(-40), b: point(225), durationAB: 4 });
    const back = planContinuedPass(MotionLoops.reversed(p));
    if (typeof back !== 'object') throw new Error('plan');
    expect(back.take.length).toBeGreaterThan(1);
    expect(back.take.reduce((s, m) => s + m.durationS, 0)).toBeCloseTo(4, 9);
    expect(back.take[back.take.length - 1].yawDeg).toBe(-40);
  });

  it('a smoothed return streams the reversed curve', () => {
    const p = gimbalProgram({ a: point(0), b: point(30), c: point(30, 20), durationAB: 3, durationBC: 2, smoothness: 0.5 });
    const back = planContinuedPass(MotionLoops.reversed(p));
    if (typeof back !== 'object') throw new Error('plan');
    expect(back.smooth).not.toBeNull();
    expect(back.smooth!.position(5)).toEqual(p.a);
  });

  it('a repeat pass prepares again from the live pose', () => {
    const p = gimbalProgram({ a: point(0), b: point(60), durationAB: 3 });
    const again = planProgram(MotionLoops.passProgram(p, { mode: 'repeat', count: 2 }, 1), point(60));
    if (typeof again !== 'object') throw new Error('plan');
    expect(again.approach.length).toBe(1);
    expect(again.takeStart).toBeGreaterThan(2);
    expect(planContinuedPass(gimbalProgram({ a: point(0) }))).toBe('incomplete');
  });
});
