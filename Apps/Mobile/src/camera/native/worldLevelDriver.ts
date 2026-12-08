/**
 * Double-tap world level on a live session (OpenPocketCine #419 `CameraSession.levelGimbalToWorld`
 * / `judgeWorldLevelSnap`): one `0x04/0x14` move to the nearest world target (horizon or plumb),
 * judged on the attitude quaternion as it arrives. Roll is not commanded. Rules and numbers are
 * `src/core/gimbal/worldLevel.ts`; this only holds the move in flight.
 */
import { Commands } from '@/core/commands/commands';
import type { DumlFrame } from '@/core/duml/frame';
import type { GimbalWaypoint } from '@/core/gimbal/program';
import type { GimbalNativePitchWire } from '@/core/gimbal/reach';
import { type LevelReading, WorldLevelSnap, WorldLevelTargets } from '@/core/gimbal/worldLevel';

export interface WorldLevelHost {
  /** Session clock, ms (the reading is ingested at `now / 1000`). */
  now(): number;
  live(): boolean;
  reading(): LevelReading;
  /** The live pose with its native pitch, or null when there is no fresh attitude. */
  pose(): GimbalWaypoint | null;
  wire(): GimbalNativePitchWire;
  fpv(): boolean;
  stickHeld(): boolean;
  moveRunning(): boolean;
  /** Rest the stick before the move. */
  restStick(): void;
  send(frame: DumlFrame): boolean;
  notice(message: string, tone: 'info' | 'warning' | 'success'): void;
}

export class WorldLevelDriver {
  private snap: WorldLevelSnap | null = null;

  constructor(private readonly host: WorldLevelHost) {}

  get pending(): boolean {
    return this.snap != null;
  }

  /** Start a snap. Refuses with a note when there is no level data or the pose cannot move. */
  start(): void {
    const h = this.host;
    if (!h.live()) return;
    const now = h.now() / 1000;
    const tilt = h.reading().pitchDeg(now);
    if (tilt == null) {
      h.notice(WorldLevelSnap.noLevelData, 'warning');
      return;
    }
    const pose = h.pose();
    const plan = pose ? WorldLevelSnap.plan(tilt, pose, now, h.wire()) : null;
    if (!plan) {
      h.notice(WorldLevelSnap.unreachableNote, 'warning');
      return;
    }
    h.restStick();
    this.snap = plan.snap;
    if (!h.send(plan.frame)) this.snap = null;
  }

  /** Forget a snap without a word (recenter, disconnect). */
  drop(): void {
    this.snap = null;
  }

  /** Judge the snap in flight on the latest reading. Call as attitude arrives. */
  judge(): void {
    const snap = this.snap;
    if (!snap) return;
    const h = this.host;
    // The operator or a programmed move took the gimbal: drop it silently. A stick takeover
    // also ends the camera's timed move so it cannot fight the stick.
    if (!h.live() || h.stickHeld() || h.moveRunning()) {
      this.snap = null;
      if (h.live() && h.stickHeld()) h.send(Commands.gimbalTimedStop());
      return;
    }
    const now = h.now() / 1000;
    const fpv = h.fpv() ? WorldLevelSnap.fpvRollNote : '';
    const outcome = snap.evaluate(h.reading().pitchDeg(now), now);
    switch (outcome.kind) {
      case 'pending':
        return;
      case 'expired':
        break;
      case 'arrived':
        h.notice(WorldLevelTargets.successNote(snap.target) + fpv, 'success');
        break;
      case 'failed':
        h.send(Commands.gimbalTimedStop());
        h.notice(WorldLevelSnap.failureNote(outcome.errorDeg) + fpv, 'warning');
        break;
    }
    this.snap = null;
  }
}
