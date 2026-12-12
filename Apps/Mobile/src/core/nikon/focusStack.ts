/**
 * App-driven focus stacking: shoot, step the lens with MfDrive, shoot again. Pure settings and a
 * run machine the session drives.
 *
 * Ported from OpenCine `Sources/OpenCineNikon/NikonFocusStack.swift` (Apache-2.0, 88308547),
 * checked against `fixtures/nikon-focus-stack.tsv`. MfDrive (Nikon MTP spec, all Z bodies): p1 1
 * toward near, 2 toward infinity, p2 pulses; DeviceReady answers MfDrive_Step_End at the end of
 * travel.
 */

export type StackDirection = 'near' | 'infinity';
export const STACK_DIRECTION_LABEL: Record<StackDirection, string> = { near: 'Near', infinity: 'Infinity' };

export const STACK_FRAMES_MIN = 2;
export const STACK_FRAMES_MAX = 100;
export const STACK_DEFAULT_FRAMES = 5;
export const STACK_STEPS = [1, 2, 4, 8, 16, 32] as const;
export const STACK_DEFAULT_STEP = 4;
export const STACK_PULSES_PER_STEP = 10;

export interface FocusStackSettings {
  frames: number;
  step: number;
  direction: StackDirection;
}

/** Frames stay inside 2...100; the step snaps down to the ladder. */
export function stackSettings(frames = STACK_DEFAULT_FRAMES, step = STACK_DEFAULT_STEP, direction: StackDirection = 'infinity'): FocusStackSettings {
  const snapped = [...STACK_STEPS].reverse().find((s) => s <= step) ?? STACK_STEPS[0];
  return { frames: Math.min(Math.max(Math.round(frames), STACK_FRAMES_MIN), STACK_FRAMES_MAX), step: snapped, direction };
}

export const stackPulses = (s: FocusStackSettings) => s.step * STACK_PULSES_PER_STEP;

export function stackStepAfter(step: number, delta: number): number {
  let index = 0;
  STACK_STEPS.forEach((s, i) => {
    if (s <= step) index = i;
  });
  return STACK_STEPS[Math.min(Math.max(index + delta, 0), STACK_STEPS.length - 1)];
}

/** MfDrive needs AF-S or AF-C: MF hands focus to the ring, AF-F refocuses between frames. */
export function stackBlockedReason(photo: boolean, focusMode: string | null | undefined): string | null {
  if (!photo) return 'Focus stacking takes stills: switch the camera to photo mode.';
  if (focusMode == null) return "Waiting for the camera's focus mode.";
  if (focusMode === 'MF') return 'Set focus to AF-S or AF-C: in MF the lens ring owns focus and the app cannot step it.';
  if (focusMode === 'AF-F') return 'Set focus to AF-S or AF-C: AF-F refocuses between frames.';
  return null;
}

export type StackDrive = 'moved' | 'reachedLimit' | 'stepTooSmall' | 'refused';
export type StackOutcome =
  | { kind: 'completed'; frames: number }
  | { kind: 'limit'; frames: number }
  | { kind: 'cancelled'; frames: number }
  | { kind: 'failed'; frames: number; reason: 'release' | 'lens' | 'step' };

export function stackOutcomeMessage(o: StackOutcome): string {
  const count = `${o.frames} frame${o.frames === 1 ? '' : 's'}`;
  switch (o.kind) {
    case 'completed':
      return `Focus stack done: ${count}.`;
    case 'limit':
      return `Focus stack reached the focus limit after ${count}.`;
    case 'cancelled':
      return o.frames === 0 ? 'Focus stack cancelled before the first frame.' : `Focus stack cancelled after ${count}.`;
    case 'failed': {
      const why =
        o.reason === 'release'
          ? 'the camera refused the release.'
          : o.reason === 'lens'
            ? 'the lens did not move. Check the focus mode is AF-S or AF-C.'
            : 'the step is too small for this lens. Choose a larger step.';
      return `Focus stack stopped after ${count}: ${why}`;
    }
  }
}

export type StackAction =
  | { kind: 'shoot'; frame: number }
  | { kind: 'drive'; towardNear: boolean; pulses: number }
  | { kind: 'pause' }
  | { kind: 'finished'; outcome: StackOutcome };

export const STACK_DRIVE_ATTEMPTS = 3;
export const STACK_RETRY_PAUSE_MS = 500;

/** One stack: each answer the session reports returns the next action, or null when it changes nothing. */
export class FocusStackRun {
  framesTaken = 0;
  outcome: StackOutcome | null = null;
  cancelRequested = false;
  private started = false;
  private atLimit = false;
  private driveTries = 0;

  constructor(readonly settings: FocusStackSettings) {}

  get running() {
    return this.started && !this.outcome;
  }

  get progressLabel() {
    return `${this.framesTaken}/${this.settings.frames}`;
  }

  start(): StackAction | null {
    if (this.started) return null;
    this.started = true;
    return { kind: 'shoot', frame: 1 };
  }

  cancel() {
    if (this.running) this.cancelRequested = true;
  }

  shotEnded(succeeded: boolean): StackAction | null {
    if (!this.running) return null;
    if (!succeeded) return this.finish({ kind: 'failed', frames: this.framesTaken, reason: 'release' });
    this.framesTaken++;
    if (this.framesTaken >= this.settings.frames) return this.finish({ kind: 'completed', frames: this.framesTaken });
    if (this.atLimit) return this.finish({ kind: 'limit', frames: this.framesTaken });
    if (this.cancelRequested) return this.finish({ kind: 'cancelled', frames: this.framesTaken });
    this.driveTries = 1;
    return this.drive();
  }

  driveEnded(result: StackDrive): StackAction | null {
    if (!this.running) return null;
    if (this.cancelRequested) return this.finish({ kind: 'cancelled', frames: this.framesTaken });
    switch (result) {
      case 'moved':
        return { kind: 'shoot', frame: this.framesTaken + 1 };
      case 'reachedLimit':
        this.atLimit = true;
        return { kind: 'shoot', frame: this.framesTaken + 1 };
      case 'stepTooSmall':
        return this.finish({ kind: 'failed', frames: this.framesTaken, reason: 'step' });
      case 'refused':
        if (this.driveTries >= STACK_DRIVE_ATTEMPTS) return this.finish({ kind: 'failed', frames: this.framesTaken, reason: 'lens' });
        return { kind: 'pause' };
    }
  }

  pauseEnded(): StackAction | null {
    if (!this.running) return null;
    if (this.cancelRequested) return this.finish({ kind: 'cancelled', frames: this.framesTaken });
    this.driveTries++;
    return this.drive();
  }

  private drive(): StackAction {
    return { kind: 'drive', towardNear: this.settings.direction === 'near', pulses: stackPulses(this.settings) };
  }

  private finish(outcome: StackOutcome): StackAction {
    this.outcome = outcome;
    return { kind: 'finished', outcome };
  }
}
