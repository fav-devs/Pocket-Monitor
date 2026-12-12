import { describe, expect, it } from 'vitest';
import { putF32le } from '../bytes';
import { Commands } from '../commands/commands';
import { Quats } from './headTrack';
import { waypoint } from './program';
import { type LevelMode, LevelReading, WorldLevel, WorldLevelSnap, WorldLevelTargets } from './worldLevel';

// Ported from OpenPocketCine #419 `Tests/OpenPocketViewCoreTests/WorldLevelTests.swift`.

/** Captured `0x04/0x05` payloads (2026-09-12 reliability logs) and the tilt of the fit. */
const fixtures: [string, number][] = [
  ['F606000006008600FAFF00020E6DBE041EBA0000EAFF0400EA71193910F57F3F41C41B3C7F917FBC00000000010000000000', 1.788],
  ['5B0500002AFF8600D3000002965BC9057BBD000056FE0200382CF83C23B86D3F15519F3DBC22B9BE00000000000000000005', 42.552],
  ['5EF900000E008600F4FF0002D20CBF0470BE00006A0035006FF1173C92967DBFC5AFD6BD7077B3BD00000000000000000005', -10.111],
  ['0807000000008600000000020219CD05B3C5000000000200AA10D73532D7763F15BB873E1FB8B43600000000010000000000', -0.001],
];

const bytes = (hex: string) => Uint8Array.from(hex.match(/../g)!.map((h) => parseInt(h, 16)));

function raw(w: number, x: number, y: number, z: number, count = 50): Uint8Array {
  const p = new Uint8Array(count);
  for (const [offset, v] of [
    [24, x],
    [28, w],
    [32, y],
    [36, z],
  ] as const) {
    if (offset + 4 <= count) p.set(putF32le(v), offset);
  }
  return p;
}

/** World→camera pose: look-up `tilt`, then `roll` about the lens. */
function payload(tilt: number, roll = 0, count = 50): Uint8Array {
  const q = Quats.multiply(Quats.axisAngle(1, 0, 0, -roll), Quats.axisAngle(0, 0, 1, -tilt));
  return raw(q.w, q.x, q.y, q.z, count);
}

const gauges = (m: LevelMode) => (m.kind === 'gauges' ? m : null);
const bubble = (m: LevelMode) => (m.kind === 'bubble' ? m : null);

describe('WorldLevel / LevelReading', () => {
  it('captured frames decode to the fitted tilt with level roll', () => {
    for (const [hex, tilt] of fixtures) {
      const r = new LevelReading();
      r.ingest(bytes(hex), 1);
      const g = gauges(r.mode(1, false))!;
      expect(g).not.toBeNull();
      expect(Math.abs(g.tiltDeg - tilt)).toBeLessThan(0.01);
      expect(Math.abs(g.rollDeg)).toBeLessThan(0.01);
    }
  });

  it('rejects short, non-finite and non-unit quaternions', () => {
    expect(WorldLevel.attitude(payload(0, 0, 39))).toBeNull();
    expect(WorldLevel.attitude(raw(NaN, 0, 0, 0))).toBeNull();
    expect(WorldLevel.attitude(raw(1.01, 0, 0, 0))).toBeNull();
    expect(WorldLevel.attitude(payload(0))).not.toBeNull();
  });

  it('roll follows the picture flip', () => {
    const r = new LevelReading();
    r.ingest(payload(0, 5), 1);
    expect(Math.abs(gauges(r.mode(1, false))!.rollDeg - 5)).toBeLessThan(0.01);
    expect(Math.abs(gauges(r.mode(1, true))!.rollDeg + 5)).toBeLessThan(0.01);
  });

  it('the bubble takes over near plumb, with hysteresis', () => {
    const r = new LevelReading();
    let t = 0;
    const feed = (tilt: number) => {
      // Settle the smoothing on one pose before judging it.
      for (let i = 0; i < 40; i++) {
        t += 0.1;
        r.ingest(payload(tilt), t);
      }
      return r.mode(t, false);
    };
    expect(gauges(feed(-59))).not.toBeNull();
    expect(gauges(feed(-62))).not.toBeNull();
    expect(bubble(feed(-70))).not.toBeNull();
    expect(bubble(feed(-62))).not.toBeNull();
    expect(gauges(feed(-59))).not.toBeNull();
  });

  it('the bubble reads the offset from plumb in picture axes', () => {
    for (const [tilt, x, y] of [
      [-88, 0, 2],
      [-92, 0, -2],
      [88, 0, 2],
    ]) {
      const r = new LevelReading();
      r.ingest(payload(tilt), 1);
      r.ingest(payload(tilt), 1);
      const b = bubble(r.mode(1, false))!;
      expect(Math.abs(b.xDeg - x)).toBeLessThan(0.01);
      expect(Math.abs(b.yDeg - y)).toBeLessThan(0.01);
    }
    const lateral = new LevelReading();
    const q = Quats.multiply(Quats.axisAngle(0, 1, 0, 3), Quats.axisAngle(0, 0, 1, 90));
    lateral.ingest(raw(q.w, q.x, q.y, q.z), 1);
    const plain = bubble(lateral.mode(1, false))!;
    const flipped = bubble(lateral.mode(1, true))!;
    expect(Math.abs(plain.xDeg)).toBeGreaterThan(2.9);
    expect(Math.abs(plain.xDeg + flipped.xDeg)).toBeLessThan(1e-9);
  });

  it('goes unavailable without fresh samples', () => {
    const r = new LevelReading();
    expect(r.mode(0, false).kind).toBe('unavailable');
    r.ingest(payload(0), 10);
    expect(r.mode(10.9, false).kind).not.toBe('unavailable');
    expect(r.mode(11.01, false).kind).toBe('unavailable');
    expect(r.tiltDeg(11.01)).toBeNull();
    r.ingest(payload(0, 0, 30), 11.5);
    expect(r.mode(11.5, false).kind).toBe('unavailable');
  });

  it('smoothing moves 30% toward a new sample, at most 10 Hz', () => {
    const r = new LevelReading();
    r.ingest(payload(0), 1);
    r.ingest(payload(10), 1.02);
    expect(Math.abs(r.tiltDeg(1.02)!)).toBeLessThan(1e-6);
    r.ingest(payload(10), 1.1);
    const rad = (10 * Math.PI) / 180;
    const expected = (Math.atan2(0.3 * Math.sin(rad), 0.7 + 0.3 * Math.cos(rad)) * 180) / Math.PI;
    expect(Math.abs(r.tiltDeg(1.1)! - expected)).toBeLessThan(1e-3);
  });

  it('a fresh sample after a gap is not blended with stale gravity', () => {
    const r = new LevelReading();
    r.ingest(payload(0), 1);
    r.ingest(payload(10), 3);
    expect(Math.abs(r.tiltDeg(3)! - 10)).toBeLessThan(1e-6);
    const b = new LevelReading();
    b.ingest(payload(-70), 1);
    b.ingest(payload(-62), 3);
    expect(gauges(b.mode(3, false))).not.toBeNull();
  });
});

/** OpenCine `fafc4fc4` `CameraAngleLevelTests` (issue #467): a body's own roll and tilt angles. */
describe('LevelReading.ingestAngles', () => {
  const close = (a: number, b: number) => Math.abs(a - b) <= 1e-6;

  it('angles give the same gravity as the matching attitude', () => {
    for (const [tilt, roll] of [
      [0, 0],
      [20, 10],
      [-35, -25],
      [-80, 30],
      [75, -120],
    ]) {
      const q = Quats.multiply(Quats.axisAngle(1, 0, 0, -roll), Quats.axisAngle(0, 0, 1, -tilt));
      const a = WorldLevel.gravity(q);
      const b = WorldLevel.gravityFromAngles(roll, tilt);
      expect(close(a.x, b.x) && close(a.y, b.y) && close(a.z, b.z)).toBe(true);
      const back = WorldLevel.angles(b);
      expect(back.rollDeg).toBeCloseTo(roll, 6);
      expect(back.tiltDeg).toBeCloseTo(tilt, 6);
    }
  });

  it('a level camera reads its own roll and tilt', () => {
    const r = new LevelReading();
    r.ingestAngles(12, -20, 0);
    const m = r.mode(0, false);
    expect(m.kind).toBe('gauges');
    if (m.kind === 'gauges') expect(close(m.rollDeg, 12) && close(m.tiltDeg, -20)).toBe(true);
  });

  it('near plumb the bubble shows the lens offset in picture axes', () => {
    const down = new LevelReading();
    down.ingestAngles(0, -80, 0);
    const d = down.mode(0, false);
    expect(d.kind).toBe('bubble');
    if (d.kind === 'bubble') expect(close(d.xDeg, 0) && close(d.yDeg, 10)).toBe(true);
    const turned = new LevelReading();
    turned.ingestAngles(90, -80, 0);
    const t = turned.mode(0, false);
    expect(t.kind).toBe('bubble');
    if (t.kind === 'bubble') expect(close(t.xDeg, -10) && close(t.yDeg, 0)).toBe(true);
  });

  it('the bubble enters at 65 and leaves below 60', () => {
    const r = new LevelReading();
    let now = 0;
    const hold = (tilt: number) => {
      for (let i = 0; i < 40; i += 1) {
        r.ingestAngles(0, tilt, now);
        now += 0.1;
      }
      return r.mode(now - 0.1, false).kind === 'bubble';
    };
    expect(hold(-63)).toBe(false);
    expect(hold(-70)).toBe(true);
    expect(hold(-62)).toBe(true);
    expect(hold(-58)).toBe(false);
  });

  it('non-finite angles are ignored', () => {
    const r = new LevelReading();
    r.ingestAngles(Number.NaN, 0, 0);
    r.ingestAngles(0, Number.POSITIVE_INFINITY, 0);
    expect(r.mode(0, false)).toEqual({ kind: 'unavailable' });
  });
});

describe('WorldLevelSnap', () => {
  it('nearest target splits at 45 degrees', () => {
    expect(WorldLevelTargets.nearest(44.9)).toBe('horizon');
    expect(WorldLevelTargets.nearest(-44.9)).toBe('horizon');
    expect(WorldLevelTargets.nearest(-45)).toBe('plumbDown');
    expect(WorldLevelTargets.nearest(45)).toBe('plumbUp');
  });

  it('plans one timed target from the live native pitch', () => {
    // Captured relation: native = 180 − look-up tilt (wrapped).
    const plan = WorldLevelSnap.plan(-60, waypoint(12, -60, 1, -120), 5)!;
    expect(plan.snap.target).toBe('plumbDown');
    expect([plan.frame.cmdSet, plan.frame.cmdId]).toEqual([4, 0x14]);
    expect(Array.from(plan.frame.payload)).toEqual(Array.from(Commands.gimbalTimedTarget(12, -90, 1.5)!.payload));
    expect(plan.snap.deadline).toBe(5 + 1.5 + 1.5);

    const level = WorldLevelSnap.plan(2, waypoint(0, 2, 1, 178), 0)!;
    expect(Array.from(level.frame.payload)).toEqual(Array.from(Commands.gimbalTimedTarget(0, 180, 0.5)!.payload));

    expect(WorldLevelSnap.plan(80, waypoint(0, 80, 1, 100), 0)!.snap.target).toBe('plumbUp');
  });

  it('refuses without native pitch or a reachable yaw', () => {
    expect(WorldLevelSnap.plan(3, waypoint(0, 0, 1), 0)).toBeNull();
    expect(WorldLevelSnap.plan(3, waypoint(-100, 0, 1, 180), 0)).toBeNull();
  });

  it('judges arrival, timeout and stale readings', () => {
    const snap = WorldLevelSnap.plan(-80, waypoint(0, -80, 1, -100), 0)!.snap;
    expect(snap.evaluate(-85, 0.5)).toEqual({ kind: 'pending' });
    expect(snap.evaluate(-89.6, 0.6)).toEqual({ kind: 'arrived' });
    expect(snap.evaluate(-87.7, snap.deadline)).toEqual({ kind: 'failed', errorDeg: 2.3 });
    expect(snap.evaluate(null, 0.7)).toEqual({ kind: 'failed', errorDeg: null });
    expect(WorldLevelSnap.failureNote(2.3)).toBe("Couldn't level: 2.3° off");
    expect(WorldLevelSnap.failureNote(null)).toBe('No level data');
  });

  it('pitch is unfolded past plumb for the snap', () => {
    const r = new LevelReading();
    r.ingest(payload(-92), 1);
    expect(Math.abs(r.tiltDeg(1)! + 88)).toBeLessThan(0.01);
    const pitch = r.pitchDeg(1)!;
    expect(Math.abs(pitch + 92)).toBeLessThan(0.01);
    expect(r.pitchDeg(2.5)).toBeNull();
    // Past nadir the lens must come back up: native pitch decreases.
    const plan = WorldLevelSnap.plan(pitch, waypoint(0, -92, 1, -88), 0)!;
    expect(plan.snap.target).toBe('plumbDown');
    expect(Array.from(plan.frame.payload)).toEqual(Array.from(Commands.gimbalTimedTarget(0, -90, 0.5)!.payload));
    expect(plan.snap.evaluate(-90.3, 0.2)).toEqual({ kind: 'arrived' });
  });

  it('expires instead of judging long after its deadline', () => {
    const snap = WorldLevelSnap.plan(-80, waypoint(0, -80, 1, -100), 0)!.snap;
    expect(snap.evaluate(-85, snap.deadline + 0.5)).toEqual({ kind: 'failed', errorDeg: 5 });
    expect(snap.evaluate(-85, snap.deadline + 1.01)).toEqual({ kind: 'expired' });
    expect(snap.evaluate(-90, snap.deadline + 60)).toEqual({ kind: 'expired' });
  });

  it('keeps a continuous native pitch beside its reading', () => {
    // Pocket 3 continuous wire: native 179 looking 3° up levels to 182, not −178.
    const plan = WorldLevelSnap.plan(3, waypoint(0, 3, 1, 179), 0, 'continuous')!;
    expect(Array.from(plan.frame.payload)).toEqual(Array.from(Commands.gimbalTimedTarget(0, 182, 0.5, 0, 'continuous')!.payload));
    const wrapped = WorldLevelSnap.plan(3, waypoint(0, 3, 1, 179), 0)!;
    expect(Array.from(wrapped.frame.payload)).toEqual(Array.from(Commands.gimbalTimedTarget(0, -178, 0.5)!.payload));
  });
});
