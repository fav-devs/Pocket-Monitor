/**
 * Owner-bound focus rack: one MfDrive chunk at a time, polled with DeviceReady and cancelled with
 * AfDriveCancel, with a run registry so only the newest run may drive and a stop always reaches
 * the run that is moving the lens. Pure machines the session drives.
 *
 * Ported from OpenCine `Sources/OpenCineNikon/NikonFocusRackDrive.swift` and
 * `NikonFocusRackAccess.swift` (Apache-2.0, 8bf4c8b2, 71bd3bdd). MfDrive 0x9204 (p1 1 toward near,
 * 2 toward infinity, p2 pulses 1…32767), DeviceReady answers MfDrive_Step_End at the end of travel
 * and MfDrive_Step_Insufficiency for a step too small (Nikon MTP spec, all Z bodies).
 */
import { PtpResponse } from './ptp';

export type RackOutcome =
  | 'complete'
  | 'endOfTravel'
  | 'stepTooSmall'
  | 'cancelledReady'
  | 'cancelledUnconfirmed'
  | 'uncertain'
  | 'cancelledBeforeActivation'
  | { activationRejected: number };

export type RackAction = { kind: 'activate' } | { kind: 'poll' } | { kind: 'cancel' } | { kind: 'wait'; ms: number } | { kind: 'finished'; outcome: RackOutcome };

/** The dial's readiness budget: 12 polls 120 ms apart (upstream `MFDriveChannelBudget`). */
export const MF_READINESS_POLLS = 12;
export const MF_READINESS_INTERVAL_MS = 120;
/** Six short waits replace the first 120 ms wait. */
const EARLY_WAITS = 6;
const EARLY_WAIT_MS = 20;
const POLL_LIMIT = EARLY_WAITS + 11;

export const clampPulses = (pulses: number) => Math.min(Math.max(Math.round(pulses), 1), 32767);

type Phase = 'activation' | 'driving' | 'cancellation' | 'confirming' | 'finished';

export class FocusRackDrive {
  private phase: Phase = 'activation';
  private polls = 0;
  private waits = false;
  private stopRequested = false;
  private outcome: RackOutcome = 'uncertain';

  next(stopRequested: boolean): RackAction {
    this.stopRequested = this.stopRequested || stopRequested;
    if (this.stopRequested && this.phase === 'activation') this.finish('cancelledBeforeActivation');
    else if (this.stopRequested && this.phase === 'driving') {
      this.phase = 'cancellation';
      this.waits = false;
    }
    if (this.waits) {
      this.waits = false;
      return { kind: 'wait', ms: this.polls <= EARLY_WAITS ? EARLY_WAIT_MS : MF_READINESS_INTERVAL_MS };
    }
    switch (this.phase) {
      case 'activation':
        return { kind: 'activate' };
      case 'driving':
      case 'confirming':
        return { kind: 'poll' };
      case 'cancellation':
        return { kind: 'cancel' };
      default:
        return { kind: 'finished', outcome: this.outcome };
    }
  }

  received(code: number) {
    switch (this.phase) {
      case 'activation':
        if (code === PtpResponse.ok) this.phase = 'driving';
        else this.finish({ activationRejected: code });
        break;
      case 'driving':
        if (code === PtpResponse.ok) this.finish('complete');
        else if (code === PtpResponse.mfDriveStepEnd) this.finish('endOfTravel');
        else if (code === PtpResponse.mfDriveStepInsufficiency) this.finish('stepTooSmall');
        else if (code === PtpResponse.deviceBusy) {
          this.polls++;
          if (this.polls >= POLL_LIMIT) this.phase = 'cancellation';
          else this.waits = true;
        } else this.phase = 'cancellation';
        break;
      case 'cancellation':
        if (code === PtpResponse.ok) {
          this.phase = 'confirming';
          this.polls = 0;
        } else this.finish(this.stopRequested ? 'cancelledUnconfirmed' : 'uncertain');
        break;
      case 'confirming':
        if (code === PtpResponse.ok) this.finish(this.stopRequested ? 'cancelledReady' : 'uncertain');
        else if (code === PtpResponse.deviceBusy && this.polls + 1 < POLL_LIMIT) {
          this.polls++;
          this.waits = true;
        } else this.finish(this.stopRequested ? 'cancelledUnconfirmed' : 'uncertain');
        break;
      default:
        break;
    }
  }

  transportFailed() {
    this.finish(this.stopRequested && this.phase !== 'activation' ? 'cancelledUnconfirmed' : 'uncertain');
  }

  private finish(o: RackOutcome) {
    this.outcome = o;
    this.phase = 'finished';
    this.waits = false;
  }
}

/** Only the newest run may drive; a stop for that run (or a newer one) reaches it. */
export class FocusRackRegistry {
  private latest = 0;
  private stopped: { value: boolean } | null = null;

  prepare(runId: number): boolean {
    if (runId <= this.latest) return false;
    if (this.stopped) this.stopped.value = true;
    this.latest = runId;
    this.stopped = { value: false };
    return true;
  }

  requestStop(runId: number) {
    if (runId <= 0) return;
    if (runId > this.latest) {
      if (this.stopped) this.stopped.value = true;
      this.latest = runId;
      this.stopped = { value: false };
    }
    if (runId === this.latest && this.stopped) this.stopped.value = true;
  }

  requestStopCurrent() {
    if (this.stopped) this.stopped.value = true;
  }

  /** The run's stop flag, or null when the run is not the newest (it must not drive). */
  receipt(runId: number): { readonly value: boolean } | null {
    return runId === this.latest ? this.stopped : null;
  }
}

/** A drive outcome as the focus stack reads it. */
export function stackDriveOf(o: RackOutcome): 'moved' | 'reachedLimit' | 'stepTooSmall' | 'refused' {
  if (o === 'complete') return 'moved';
  if (o === 'endOfTravel') return 'reachedLimit';
  if (o === 'stepTooSmall') return 'stepTooSmall';
  return 'refused';
}
