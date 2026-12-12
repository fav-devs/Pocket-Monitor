/**
 * World level from the camera's attitude quaternion, for the LEVEL assist and the double-tap
 * world level snap.
 *
 * Ported from OpenPocketCine #419 (`07384f8`, Apache-2.0): `Sources/OpenPocketViewCore/WorldLevel.swift`
 * (`WorldLevel`, `LevelReading`, `WorldLevelTarget`, `WorldLevelSnap`) and its tests. Times are
 * seconds, as upstream. A body's own roll and tilt angles (`ingestAngles`, `WorldLevel.gravityFromAngles`)
 * from OpenCine `fafc4fc4` (OpenCineMotion `WorldLevel.swift`, issue #467).
 */
import { type ByteInput, f32le } from '../bytes';
import { Commands } from '../commands/commands';
import type { DumlFrame } from '../duml/frame';
import { roundHalfAway } from '../math';
import { type Quat, Quats } from './headTrack';
import type { GimbalWaypoint } from './program';
import { type GimbalNativePitchWire, nativePitchTarget } from './reach';

type Vec3 = { x: number; y: number; z: number };

const deg = (r: number) => (r * 180) / Math.PI;
const asinDeg = (v: number) => deg(Math.asin(Math.min(1, Math.max(-1, v))));

/**
 * Camera attitude against gravity from the `0x04/0x05` push. `@24…@39` are float32 LE
 * `x, w, y, z` of a unit quaternion that maps world to camera (camera x forward, y up; world
 * gravity −y). Heading is free (IMU) and unused.
 */
export const WorldLevel = {
  attitude(payload: ByteInput): Quat | null {
    if (payload.length < 40) return null;
    const q: Quat = { w: f32le(payload, 28), x: f32le(payload, 24), y: f32le(payload, 32), z: f32le(payload, 36) };
    const norm = Math.sqrt(q.w * q.w + q.x * q.x + q.y * q.y + q.z * q.z);
    if (!Number.isFinite(norm) || Math.abs(norm - 1) > 1e-3) return null;
    return q;
  },
  /** Unit gravity (down) in the camera frame. */
  gravity(q: Quat): Vec3 {
    return Quats.rotate(q, { x: 0, y: -1, z: 0 });
  },
  /**
   * Unit gravity in the camera frame from a camera's own roll and look-up tilt, in degrees: the
   * inverse of `LevelReading`'s gauges, for a body that reports angles (its own virtual horizon, or
   * the desktop status, which carries angles) rather than an attitude.
   */
  gravityFromAngles(rollDeg: number, tiltDeg: number): Vec3 {
    const roll = (rollDeg * Math.PI) / 180;
    const tilt = (tiltDeg * Math.PI) / 180;
    return { x: -Math.sin(tilt), y: -Math.cos(tilt) * Math.cos(roll), z: Math.cos(tilt) * Math.sin(roll) };
  },
  /** Raw (unsmoothed, unflipped) roll and look-up tilt of a gravity vector: the gauges' own maths. */
  angles(g: Vec3): { rollDeg: number; tiltDeg: number } {
    return { rollDeg: deg(Math.atan2(g.z, -g.y)), tiltDeg: LevelReading.tilt(g) };
  },
};

export type LevelMode =
  | { kind: 'unavailable' }
  /** Picture roll and look-up tilt from the horizon, degrees. */
  | { kind: 'gauges'; rollDeg: number; tiltDeg: number }
  /** Offset of the lens from plumb in picture axes (x right, y up), degrees. */
  | { kind: 'bubble'; xDeg: number; yDeg: number };

/** Smoothed world level. */
export class LevelReading {
  static readonly staleAfter = 1.0;
  /** OpenZCine `levelAngleMinInterval` (~10 Hz), with room for push jitter. */
  static readonly minInterval = 0.08;
  static readonly smoothing = 0.3;
  static readonly bubbleEnterDeg = 65;
  static readonly bubbleExitDeg = 60;

  private g: Vec3 | null = null;
  private acceptedAt = -Infinity;
  private bubble = false;

  ingest(payload: ByteInput, now: number): void {
    const q = WorldLevel.attitude(payload);
    if (q) this.ingestGravity(WorldLevel.gravity(q), now);
  }

  /**
   * A camera that reports its own roll and look-up tilt in degrees takes the same smoothing, bubble
   * and hysteresis as a gimbal attitude (OpenCine `fafc4fc4`). Non-finite angles are ignored.
   */
  ingestAngles(rollDeg: number, tiltDeg: number, now: number): void {
    if (!Number.isFinite(rollDeg) || !Number.isFinite(tiltDeg)) return;
    this.ingestGravity(WorldLevel.gravityFromAngles(rollDeg, tiltDeg), now);
  }

  private ingestGravity(sample: Vec3, now: number): void {
    if (!Number.isFinite(now)) return;
    // After a gap, start over: pre-gap gravity must not bleed into a new pose.
    if (now - this.acceptedAt > LevelReading.staleAfter) {
      this.g = null;
      this.bubble = false;
    }
    if (this.g) {
      if (now - this.acceptedAt < LevelReading.minInterval) return;
      const k = LevelReading.smoothing;
      const prev = this.g;
      const x = prev.x * (1 - k) + sample.x * k;
      const y = prev.y * (1 - k) + sample.y * k;
      const z = prev.z * (1 - k) + sample.z * k;
      const n = Math.sqrt(x * x + y * y + z * z);
      this.g = n > 0 ? { x: x / n, y: y / n, z: z / n } : sample;
    } else {
      this.g = sample;
    }
    this.acceptedAt = now;
    const tilt = Math.abs(LevelReading.tilt(this.g));
    this.bubble = this.bubble ? tilt >= LevelReading.bubbleExitDeg : tilt >= LevelReading.bubbleEnterDeg;
  }

  private fresh(now: number): Vec3 | null {
    return this.g && now - this.acceptedAt <= LevelReading.staleAfter ? this.g : null;
  }

  /** Smoothed look-up tilt, or null when stale. */
  tiltDeg(now: number): number | null {
    const g = this.fresh(now);
    return g ? LevelReading.tilt(g) : null;
  }

  /**
   * Signed pitch-plane angle, look-up positive, unfolded past ±90° (lens past nadir reads −92,
   * not −88). The snap plans and judges on this; null when stale.
   */
  pitchDeg(now: number): number | null {
    const g = this.fresh(now);
    return g ? deg(Math.atan2(-g.x, -g.y)) : null;
  }

  /** `viewFlip`: selfie XOR MIRROR (picture-relative, like the stick), so readings follow the picture. */
  mode(now: number, viewFlip: boolean): LevelMode {
    const g = this.fresh(now);
    if (!g) return { kind: 'unavailable' };
    const side = viewFlip ? -1 : 1;
    if (this.bubble) return { kind: 'bubble', xDeg: side * -asinDeg(g.z), yDeg: -asinDeg(g.y) };
    return { kind: 'gauges', rollDeg: side * deg(Math.atan2(g.z, -g.y)), tiltDeg: LevelReading.tilt(g) };
  }

  static tilt(g: Vec3): number {
    return -asinDeg(g.x);
  }
}

/** The LEVEL slice the UI takes (`CameraState['level']`), unflipped. */
export interface LevelSlice {
  roll: number;
  pitch: number;
  available?: boolean;
  bubble?: { x: number; y: number } | null;
}

/**
 * The reading's mode as the UI's LEVEL slice. Returns `prev` itself when nothing moved by 0.05°,
 * so a state store keeps its identity. Near plumb the gauges hold their last values.
 */
export function levelSlice(m: LevelMode, prev: LevelSlice): LevelSlice {
  const next: LevelSlice =
    m.kind === 'gauges'
      ? { roll: m.rollDeg, pitch: m.tiltDeg, available: true, bubble: null }
      : m.kind === 'bubble'
        ? { roll: prev.roll, pitch: prev.pitch, available: true, bubble: { x: m.xDeg, y: m.yDeg } }
        : { roll: 0, pitch: 0, available: false, bubble: null };
  const near = (a: number, b: number) => Math.abs(a - b) < 0.05;
  const pb = prev.bubble ?? null;
  const nb = next.bubble ?? null;
  const same =
    next.available === prev.available &&
    near(next.roll, prev.roll) &&
    near(next.pitch, prev.pitch) &&
    (nb == null) === (pb == null) &&
    (!nb || !pb || (near(nb.x, pb.x) && near(nb.y, pb.y)));
  return same ? prev : next;
}

export type WorldLevelTarget = 'horizon' | 'plumbDown' | 'plumbUp';

export const WorldLevelTargets = {
  tiltDeg: (t: WorldLevelTarget): number => (t === 'horizon' ? 0 : t === 'plumbDown' ? -90 : 90),
  nearest(tiltDeg: number): WorldLevelTarget {
    if (Math.abs(tiltDeg) < 45) return 'horizon';
    return tiltDeg < 0 ? 'plumbDown' : 'plumbUp';
  },
  successNote: (t: WorldLevelTarget): string =>
    t === 'horizon' ? 'Leveled to world' : t === 'plumbDown' ? 'Leveled top-down' : 'Leveled straight up',
};

export type WorldLevelOutcome =
  | { kind: 'pending' }
  | { kind: 'arrived' }
  /** Judged more than `LevelReading.staleAfter` past the deadline: drop silently. */
  | { kind: 'expired' }
  /** Remaining error to 0.1°, or null when the reading went stale. */
  | { kind: 'failed'; errorDeg: number | null };

/**
 * One-shot `0x04/0x14` move to the nearest world target, judged on the smoothed world tilt.
 * Roll is not commanded (mode `05` ignores it).
 */
export class WorldLevelSnap {
  static readonly toleranceDeg = 0.5;
  static readonly settleGrace = 1.5;
  static readonly noLevelData = 'No level data';
  static readonly fpvRollNote = ' · roll follows the handle in FPV';
  /** No live native pitch, or yaw in the unreachable pan gap. */
  static readonly unreachableNote = "Couldn't level from this pose";

  constructor(
    readonly target: WorldLevelTarget,
    readonly deadline: number,
  ) {}

  /** 0.1 s per 2°, clamped 0.5…3.0 s on the 0.1 s wire grid. */
  static duration(distanceDeg: number): number {
    return Math.min(3.0, Math.max(0.5, roundHalfAway(Math.abs(distanceDeg) * 0.5) / 10));
  }

  /**
   * Native pitch moves opposite to look-up tilt (`native = 180 − tilt`), so the live native
   * reading plus the world error gives the target. `wire` keeps a Pocket 3 continuous native
   * pitch beside its reading.
   */
  static plan(
    tiltDeg: number,
    pose: GimbalWaypoint,
    now: number,
    wire: GimbalNativePitchWire = 'wrapped',
  ): { snap: WorldLevelSnap; frame: DumlFrame } | null {
    const native = pose.nativePitchDeg;
    if (!Number.isFinite(tiltDeg) || native == null || !Number.isFinite(native)) return null;
    const target = WorldLevelTargets.nearest(tiltDeg);
    const error = WorldLevelTargets.tiltDeg(target) - tiltDeg;
    let goal = native - error;
    while (goal > 180) goal -= 360;
    while (goal < -180) goal += 360;
    const placed = nativePitchTarget(wire, roundHalfAway(goal * 10) / 10, native);
    if (placed == null) return null;
    const duration = WorldLevelSnap.duration(error);
    const frame = Commands.gimbalTimedTarget(pose.yawDeg, placed, duration, 0, wire);
    if (!frame) return null;
    return { snap: new WorldLevelSnap(target, now + duration + WorldLevelSnap.settleGrace), frame };
  }

  /** `tiltDeg` is the unfolded `LevelReading.pitchDeg`. */
  evaluate(tiltDeg: number | null, now: number): WorldLevelOutcome {
    if (now - this.deadline > LevelReading.staleAfter) return { kind: 'expired' };
    if (tiltDeg == null) return { kind: 'failed', errorDeg: null };
    const error = Math.abs(tiltDeg - WorldLevelTargets.tiltDeg(this.target));
    if (error <= WorldLevelSnap.toleranceDeg) return { kind: 'arrived' };
    return now >= this.deadline ? { kind: 'failed', errorDeg: roundHalfAway(error * 10) / 10 } : { kind: 'pending' };
  }

  static failureNote(errorDeg: number | null): string {
    return errorDeg == null ? WorldLevelSnap.noLevelData : `Couldn't level: ${errorDeg.toFixed(1)}° off`;
  }
}
