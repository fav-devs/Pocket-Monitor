/**
 * Session recovery while the camera is still recording.
 *
 * Ported from OpenCine `385565c0` (Apache-2.0, #429): `SessionRecoveryPolicy.recordingProbeSeconds`,
 * the recording rule of `SessionRecoveryEpisode` and the recording lines of `SessionRecoveryCopy`.
 *
 * - The camera's record state when the link dropped only picks the copy: the card says the take
 *   is still rolling and never advises turning the camera off and on. A camera that never answers
 *   still ends at the operator after the usual attempts.
 * - A body that answers and refuses a session because it is recording (Nikon OpenSession
 *   Access_Denied while a movie records) is not a failure: the attempt is not counted, and the
 *   session asks again every 5 s until the take ends. DJI bodies have no such answer, so on them
 *   only the copy applies.
 */

/** How often a recovery asks a body that refused a session because it is recording. */
export const RECORDING_PROBE_MS = 5_000;

/** What one recovery attempt came to. */
export type RecoveryAttemptResult = 'restored' | 'failed' | 'refusedWhileRecording';

/** What the session does next. */
export type RecoveryNext =
  | { kind: 'done' }
  /** Dial again now (an uncounted attempt, or one the budget still allows). */
  | { kind: 'retry' }
  /** The take is still rolling: ask again after `afterMs`, without spending the budget. */
  | { kind: 'probe'; afterMs: number }
  | { kind: 'operator' };

/**
 * A session's bounded recovery attempts, with the recording hold. Pocket Monitor counts attempts
 * (two by default) where upstream runs a 180 s budget; the hold works the same way on either.
 */
export class RecoveryAttempts {
  used = 0;
  /** The camera is still rolling as far as the recovery knows: the drop or a refusal said so. */
  cameraRecording = false;
  /** The last attempt was refused because the camera records: the budget is held. */
  held = false;

  constructor(readonly limit = 2) {}

  /** A drop starts (or continues) an episode; `recording` is the camera's record state at the drop. */
  noteDrop(recording: boolean): void {
    // Kept until the episode ends (`reset`): a later drop reads a fresh state that no longer says.
    this.cameraRecording ||= recording;
  }

  /** Spends one attempt, or false when none is left (the operator decides). */
  begin(): boolean {
    if (this.used >= this.limit) return false;
    this.used += 1;
    return true;
  }

  /** An attempt that cannot count (the app left, or the camera refused while recording). */
  refund(): void {
    this.used = Math.max(0, this.used - 1);
  }

  /** Reports how the attempt that `begin` started ended. */
  settle(result: RecoveryAttemptResult): RecoveryNext {
    if (result === 'restored') {
      this.reset();
      return { kind: 'done' };
    }
    if (result === 'refusedWhileRecording') {
      this.refund();
      this.held = true;
      this.cameraRecording = true;
      return { kind: 'probe', afterMs: RECORDING_PROBE_MS };
    }
    // An unanswered dial counts again once the body stops saying it records.
    this.held = false;
    return this.used < this.limit ? { kind: 'retry' } : { kind: 'operator' };
  }

  /** Live again, or the operator's own connect: a fresh budget. */
  reset(): void {
    this.used = 0;
    this.held = false;
    this.cameraRecording = false;
  }
}

const named = (deviceName: string | undefined) => deviceName?.trim() || 'The camera';

/** Operator copy for a recovery while the camera may still be recording. */
export const SessionRecoveryCopy = {
  /** The card's title while reconnecting. */
  retryingTitle: (cameraRecording: boolean) => (cameraRecording ? 'Connection lost while recording' : 'Reconnecting'),
  /** The line under it while the camera still rolls; `held` when it refused for recording. */
  retryingRecordingDetail: (held: boolean) => (held ? 'Camera still rolling. Reconnects when the take ends.' : 'Camera still rolling.'),
  /** The spent card's line while a take may run: never "turn the camera off and on". */
  spentWhileRecording(deviceName: string | undefined, attemptsMade: number): string {
    const tries = attemptsMade === 1 ? '1 try' : `${attemptsMade} tries`;
    return `${named(deviceName)} didn't come back after ${tries} and may still be recording. Retry when it is back in range.`;
  },
  /** Leaving never stops a take: the notice after the monitor closed while the camera records. */
  stillRecordingNotice: (deviceName: string | undefined) => `${named(deviceName)} is still recording.`,
};
