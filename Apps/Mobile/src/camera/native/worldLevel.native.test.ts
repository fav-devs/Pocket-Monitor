import { describe, expect, it } from 'vitest';
import { putF32le } from '@/core/bytes';
import { Commands } from '@/core/commands/commands';
import { type DumlFrame, makeFrame } from '@/core/duml/frame';
import { Quats } from '@/core/gimbal/headTrack';
import { waypoint } from '@/core/gimbal/program';
import { LevelReading } from '@/core/gimbal/worldLevel';
import { MODELS_BY_ID } from '@/core/status/cameraModel';
import { initialCameraState } from '../defaults';
import { CameraStatusReducer } from './statusReducer';
import { WorldLevelDriver, type WorldLevelHost } from './worldLevelDriver';

/** A 50-byte `0x04/0x05` attitude push with the world quaternion for look-up `tilt`, `roll`. */
function attitude(tilt: number, roll = 0): number[] {
  const q = Quats.multiply(Quats.axisAngle(1, 0, 0, -roll), Quats.axisAngle(0, 0, 1, -tilt));
  const p = new Array(50).fill(0);
  p[6] = 2 << 6; // follow family
  [
    [24, q.x],
    [28, q.w],
    [32, q.y],
    [36, q.z],
  ].forEach(([o, v]) => putF32le(v).forEach((b, k) => (p[o + k] = b)));
  return p;
}

const push = (p: number[]) => makeFrame({ sender: 0x04, receiver: 0x02, seq: 3, flags: 0, cmdSet: 0x04, cmdId: 0x05, payload: p });

describe('CameraStatusReducer world level', () => {
  it('reports the world level while attitude is fresh, and No level data after', () => {
    const r = new CameraStatusReducer(MODELS_BY_ID[0x0021]);
    let state = r.reduce(initialCameraState('osmo-pocket-4'));
    expect(state.level.available).toBe(false);
    r.apply(push(attitude(12, 3)), 1000);
    state = r.reduce(state);
    expect(state.level.available).toBe(true);
    expect(state.level.pitch).toBeCloseTo(12, 2);
    expect(state.level.roll).toBeCloseTo(3, 2);
    expect(state.level.bubble).toBeNull();
    // Another frame 1.5 s later that is not attitude: the reading has gone stale.
    r.apply(makeFrame({ sender: 0x01, receiver: 0x02, seq: 4, flags: 0, cmdSet: 0x02, cmdId: 0x99, payload: [] }), 2500);
    state = r.reduce(state);
    expect(state.level.available).toBe(false);
  });

  it('switches to the bubble near plumb', () => {
    const r = new CameraStatusReducer(MODELS_BY_ID[0x0021]);
    r.apply(push(attitude(-88)), 1000);
    const state = r.reduce(initialCameraState('osmo-pocket-4'));
    expect(state.level.available).toBe(true);
    expect(state.level.bubble?.y).toBeCloseTo(2, 2);
  });
});

function host({ reading, ...over }: Partial<Omit<WorldLevelHost, 'reading'>> & { reading: LevelReading }) {
  const sent: DumlFrame[] = [];
  const notes: string[] = [];
  let now = 1000;
  const h: WorldLevelHost = {
    now: () => now,
    live: () => true,
    reading: () => reading,
    // Native = 180 − look-up tilt: −3° reads 183, wrapped −177.
    pose: () => waypoint(0, -3, 1, -177),
    wire: () => 'wrapped',
    fpv: () => false,
    stickHeld: () => false,
    moveRunning: () => false,
    restStick: () => {},
    send: (f) => {
      sent.push(f);
      return true;
    },
    notice: (m) => notes.push(m),
    ...over,
  };
  return { h, sent, notes, at: (ms: number) => (now = ms) };
}

describe('WorldLevelDriver', () => {
  it('refuses without level data', () => {
    const t = host({ reading: new LevelReading() });
    new WorldLevelDriver(t.h).start();
    expect(t.sent).toEqual([]);
    expect(t.notes).toEqual(['No level data']);
  });

  it('sends one timed target, then reports arrival', () => {
    const reading = new LevelReading();
    reading.ingest(Uint8Array.from(attitude(-3)), 1);
    const t = host({ reading });
    const d = new WorldLevelDriver(t.h);
    d.start();
    expect(t.sent.map((f) => Array.from(f.payload))).toEqual([Array.from(Commands.gimbalTimedTarget(0, -180, 0.5)!.payload)]);
    expect(d.pending).toBe(true);
    d.judge();
    expect(t.notes).toEqual([]);
    // The gimbal reaches level.
    for (let k = 1; k <= 20; k++) reading.ingest(Uint8Array.from(attitude(0)), 1 + k * 0.1);
    t.at(3000);
    d.judge();
    expect(t.notes).toEqual(['Leveled to world']);
    expect(d.pending).toBe(false);
  });

  it('stops and says how far off it stayed', () => {
    const reading = new LevelReading();
    reading.ingest(Uint8Array.from(attitude(-3)), 1);
    const t = host({ reading });
    const d = new WorldLevelDriver(t.h);
    d.start();
    for (let k = 1; k <= 25; k++) reading.ingest(Uint8Array.from(attitude(-2)), 1 + k * 0.1);
    t.at(3500); // past 1 + 0.5 + 1.5
    d.judge();
    expect(Array.from(t.sent[1].payload)).toEqual(Array.from(Commands.gimbalTimedStop().payload));
    expect(t.notes[0]).toMatch(/^Couldn't level: 2\.0° off$/);
  });

  it('a stick takeover drops it and ends the camera move', () => {
    const reading = new LevelReading();
    reading.ingest(Uint8Array.from(attitude(-3)), 1);
    let held = false;
    const t = host({ reading, stickHeld: () => held });
    const d = new WorldLevelDriver(t.h);
    d.start();
    held = true;
    d.judge();
    expect(d.pending).toBe(false);
    expect(t.sent).toHaveLength(2);
    expect(t.notes).toEqual([]);
  });
});
