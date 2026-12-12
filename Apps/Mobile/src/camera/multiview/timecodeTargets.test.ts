import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jamSummary, orderedOutcomes, parseStart, runTimecodeJam } from '@/core/multicam';
import { initialCameraState } from '../defaults';
import { DemoCameraSession } from '../demo/DemoCameraSession';
import type { CameraSession } from '../session';
import { connectTarget } from './MultiviewCoordinator';
import { jamTiles, tileJamTarget } from './timecodeTargets';
import type { MultiviewCamera, TileSnapshot } from './types';

const camera = (n: number, model: MultiviewCamera['model'] = 'osmo-pocket-3'): MultiviewCamera => ({ id: `c${n}`, name: `Cam ${n}`, model, demoScene: 'studio' });
const tile = (slot: number, session: CameraSession | null, extra: Partial<TileSnapshot> = {}): TileSnapshot => ({
  slot,
  camera: camera(slot),
  session,
  phase: 'live',
  status: 'Live',
  recovering: false,
  recording: false,
  recordBusy: false,
  queued: false,
  feed: false,
  ...extra,
});

/** A live DJI-like session without a timecode write. */
function djiSession(): CameraSession {
  const state = initialCameraState('osmo-pocket-3');
  state.connection = { ...state.connection, phase: 'live' };
  return { getState: () => state, control: {} } as unknown as CameraSession;
}

describe('Multiview timecode jam targets', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('a DJI tile cannot set timecode; feeds are not listed; an idle tile is not connected', () => {
    expect(tileJamTarget(tile(0, djiSession())).prepare()).toMatchObject({ readiness: 'unsupported', name: 'Cam 0' });
    expect(tileJamTarget(tile(1, new DemoCameraSession())).prepare()).toMatchObject({ readiness: 'unavailable' });
    expect(jamTiles([tile(0, djiSession()), tile(1, djiSession(), { feed: true }), tile(2, null, { camera: null })]).map((t) => t.slot)).toEqual([0]);
  });

  it('a demo model without timecode (Nano) reads unsupported', async () => {
    const nano = new DemoCameraSession('osmo-nano');
    void nano.connect(connectTarget(camera(0, 'osmo-nano')));
    await vi.advanceTimersByTimeAsync(4000);
    expect(nano.getState().connection.phase).toBe('live');
    expect(tileJamTarget(tile(0, nano)).prepare().readiness).toBe('unsupported');
  });

  it('demo cameras take a Free Run jam, verified within a second, and refuse it while recording', async () => {
    const sessions = [new DemoCameraSession('osmo-pocket-3'), new DemoCameraSession('osmo-pocket-4')];
    sessions.forEach((s, i) => void s.connect(connectTarget(camera(i))));
    await vi.advanceTimersByTimeAsync(4000);
    expect(sessions.every((s) => s.getState().connection.phase === 'live')).toBe(true);
    const tiles = sessions.map((s, i) => tile(i, s));
    expect(tiles.map((t) => tileJamTarget(t).prepare().readiness)).toEqual(['ready', 'ready']);
    const clock = { now: () => Date.now(), sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) };
    const run = runTimecodeJam({ mode: 'freeRun', start: parseStart('01:00:00:00')! }, tiles.map(tileJamTarget), clock, () => 0);
    await vi.advanceTimersByTimeAsync(2000);
    const report = await run;
    expect(orderedOutcomes(report).map((o) => o.kind)).toEqual(['verified', 'verified']);
    expect(jamSummary(orderedOutcomes(report))).toMatch(/^Jammed 2 of 2 cameras/);
    expect(sessions[0].getState().recording.timecode).toMatch(/^01:00:0[12]:/);

    // Rec Run holds between takes; a camera recording is skipped and never written.
    void sessions[1].control.startRecording();
    await vi.advanceTimersByTimeAsync(500);
    const rec = runTimecodeJam({ mode: 'recRun', start: parseStart('10:00:00:00')! }, tiles.map(tileJamTarget), clock, () => 0);
    await vi.advanceTimersByTimeAsync(2000);
    const second = await rec;
    expect(orderedOutcomes(second).map((o) => o.kind)).toEqual(['verified', 'skipped']);
    expect(sessions[0].getState().recording.timecode).toBe('10:00:00:00');
    sessions.forEach((s) => void s.disconnect());
  });
});
