import { describe, expect, it } from 'vitest';
import { LOOP_OFF, MotionLoops } from './loop';
import { gimbalProgram, GimbalProgramCurve, GimbalPath, waypoint } from './program';
import { GimbalZoomPath } from './zoomPath';

// Rules from OpenPocketCine #387 `5b7834c` (`GimbalLoopTests`): the return alternates the saved
// points with matching leg durations, a smoothed return retraces the curve with reversed timing,
// every pass visits the saved zoom amounts, and the loop defaults off.

const point = (yaw: number, pitch = 0, zoom = 1) => waypoint(yaw, pitch, zoom, pitch);

describe('Motion Control loops', () => {
  it('defaults off and finishes once', () => {
    expect(gimbalProgram().loop).toBe(false);
    expect(MotionLoops.normalized(undefined)).toEqual(LOOP_OFF);
    expect(MotionLoops.continues(LOOP_OFF, 1)).toBe(false);
  });

  it('upstream loop is ping-pong until Stop', () => {
    expect(MotionLoops.fromUpstream(true)).toEqual({ mode: 'pingpong', count: null });
    expect(MotionLoops.fromUpstream(false)).toEqual(LOOP_OFF);
  });

  for (const hasC of [false, true]) {
    it(`alternates saved points with matching leg durations (${hasC ? 'A·B·C' : 'A·B'})`, () => {
      const p = gimbalProgram({ a: point(0), b: point(30), c: hasC ? point(30, 20) : null, durationAB: 3, durationBC: 2 });
      const loop = { mode: 'pingpong' as const, count: null };
      for (const pass of [0, 1, 2]) {
        const reverse = pass === 1;
        const q = MotionLoops.passProgram(p, loop, pass);
        const targets = q.c ? [q.b, q.c] : [q.b];
        expect(targets).toEqual(hasC ? [p.b, reverse ? p.a : p.c] : [reverse ? p.a : p.b]);
        expect(q.c ? [q.durationAB, q.durationBC] : [q.durationAB]).toEqual(hasC ? (reverse ? [2, 3] : [3, 2]) : [3]);
        expect(MotionLoops.legLabels(p, reverse)).toEqual(hasC ? (reverse ? ['C→B', 'B→A'] : ['A→B', 'B→C']) : [reverse ? 'B→A' : 'A→B']);
        // A ping-pong pass starts where the last one ended: no preparation, no dwell.
        expect(MotionLoops.needsPreparation(loop, pass)).toBe(pass === 0);
        if (pass > 0) {
          const prev = MotionLoops.passProgram(p, loop, pass - 1);
          expect(q.a).toEqual(prev.c ?? prev.b);
        }
      }
    });
  }

  it('a smoothed return retraces the curve with reversed timing', () => {
    const p = gimbalProgram({ a: point(0), b: point(30), c: point(30, 20), durationAB: 3, durationBC: 2, smoothness: 0.5 });
    const forward = GimbalProgramCurve.make(p)!;
    const reverse = GimbalProgramCurve.make(MotionLoops.reversed(p))!;
    expect(reverse.durationAB).toBe(2);
    expect(reverse.durationBC).toBe(3);
    for (let step = 0; step <= 100; step++) {
      const t = step / 20;
      expect(GimbalPath.angularDistance(forward.position(t), reverse.position(5 - t))).toBeLessThan(1e-8);
    }
  });

  it('zoom visits the saved amounts on every pass', () => {
    const p = gimbalProgram({ a: point(0, 0, 1), b: point(30, 0, 2), c: point(30, 20, 3), durationAB: 3, durationBC: 2 });
    const loop = { mode: 'pingpong' as const, count: 3 };
    const visited: number[][] = [];
    for (let pass = 0; pass < 3; pass++) {
      const path = GimbalZoomPath.of(MotionLoops.passProgram(p, loop, pass));
      visited.push([path.position(0, 0), path.position(path.legs[0].duration, 0), path.end]);
    }
    expect(visited).toEqual([
      [1, 2, 3],
      [3, 2, 1],
      [1, 2, 3],
    ]);
  });

  it('repeat runs forward each pass and prepares again at A', () => {
    const p = gimbalProgram({ a: point(0), b: point(30) });
    const loop = { mode: 'repeat' as const, count: 3 };
    expect(MotionLoops.passProgram(p, loop, 1)).toEqual(p);
    expect(MotionLoops.needsPreparation(loop, 1)).toBe(true);
    expect(MotionLoops.continues(loop, 2)).toBe(true);
    expect(MotionLoops.continues(loop, 3)).toBe(false);
    expect(MotionLoops.continues({ mode: 'repeat', count: null }, 1000)).toBe(true);
  });

  it('reads stored settings tolerantly', () => {
    expect(MotionLoops.normalized({ mode: 'pingpong', count: 1 })).toEqual({ mode: 'pingpong', count: null });
    expect(MotionLoops.normalized({ mode: 'repeat', count: 4.4 })).toEqual({ mode: 'repeat', count: 4 });
    expect(MotionLoops.normalized({ mode: 'repeat', count: 500 })).toEqual({ mode: 'repeat', count: 99 });
    expect(MotionLoops.normalized({ mode: 'spin', count: 3 })).toEqual(LOOP_OFF);
    expect(MotionLoops.label({ mode: 'pingpong', count: null })).toBe('Ping-pong · ∞');
    expect(MotionLoops.label({ mode: 'repeat', count: 3 })).toBe('Repeat · ×3');
  });
});
