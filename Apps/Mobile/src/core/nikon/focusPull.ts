/**
 * Focus pull between AF points: PULL steps to the next mark on each tap, SEQ holds each mark for
 * its time. Pure plan, route and run machine the session drives (times in seconds).
 *
 * Ported from OpenCine `Sources/OpenCineNikon/NikonFocusPull.swift` (Apache-2.0, 2a948ef0). The
 * body racks at its own AF speed in a continuous mode; in photo, or a mode the app cannot leave
 * running, each mark moves the area with ChangeAfArea and drives AfDrive (Nikon MTP spec (ZR)).
 */

export interface PullMark {
  id: number;
  /** 0…1 across the picture. */
  x: number;
  y: number;
  hold: number;
}

export const PULL_MAX_MARKS = 6;
export const PULL_HOLDS = [0.5, 1, 2, 3, 5, 8] as const;
export const PULL_DEFAULT_HOLD = 2;

const unit = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.5);
export const holdLabel = (s: number) => `${Number.isInteger(s) ? String(s) : String(s)} s`;

export class FocusPullPlan {
  marks: PullMark[] = [];
  newHold = PULL_DEFAULT_HOLD;
  private nextId = 1;

  add(x: number, y: number): PullMark {
    const m = { id: this.nextId++, x: unit(x), y: unit(y), hold: this.newHold };
    this.marks = [...this.marks, m].slice(-PULL_MAX_MARKS);
    return m;
  }
  move(id: number, x: number, y: number) {
    this.marks = this.marks.map((m) => (m.id === id ? { ...m, x: unit(x), y: unit(y) } : m));
  }
  setHold(id: number, seconds: number) {
    if (!(PULL_HOLDS as readonly number[]).includes(seconds)) return;
    this.marks = this.marks.map((m) => (m.id === id ? { ...m, hold: seconds } : m));
  }
  setNewHold(seconds: number) {
    if ((PULL_HOLDS as readonly number[]).includes(seconds)) this.newHold = seconds;
  }
  remove(id: number) {
    this.marks = this.marks.filter((m) => m.id !== id);
  }
  clear() {
    this.marks = [];
  }
}

export type PullRoute = { kind: 'continuous'; restoresAFS: boolean } | { kind: 'drivePerPoint' } | { kind: 'unavailable'; reason: string };
export const PULL_FOCUS_MODE = 'AF-F';

export function resolvePullRoute(focusMode: string | null | undefined, photo: boolean): PullRoute {
  if (!focusMode) return { kind: 'unavailable', reason: 'Focus mode not read yet.' };
  if (focusMode === 'MF') return { kind: 'unavailable', reason: 'Focus pull needs an AF mode; the body is in MF.' };
  if (photo) return { kind: 'drivePerPoint' };
  if (focusMode === 'AF-S') return { kind: 'continuous', restoresAFS: true };
  if (focusMode === 'AF-C' || focusMode === 'AF-F') return { kind: 'continuous', restoresAFS: false };
  return { kind: 'drivePerPoint' };
}

export type PullMode = 'pull' | 'sequence';
export const PULL_MODE_LABEL: Record<PullMode, string> = { pull: 'PULL', sequence: 'SEQ' };

export type PullOutcome = { kind: 'completed' } | { kind: 'cancelled' } | { kind: 'failed'; reason: string };
export type PullAction =
  | { kind: 'setFocusMode'; mode: string }
  | { kind: 'moveArea'; index: number; x: number; y: number; drive: boolean }
  | { kind: 'restoreFocusMode'; mode: string }
  | { kind: 'wait' }
  | { kind: 'finished'; outcome: PullOutcome };
export type PullEvent =
  | { kind: 'commandSucceeded' }
  | { kind: 'afResult'; landed: boolean }
  | { kind: 'commandFailed'; reason: string }
  | { kind: 'frame'; driving: boolean | null }
  | { kind: 'nextMark' }
  | { kind: 'cancel' };
export type PullStatus =
  | { kind: 'preparing' }
  | { kind: 'moving' | 'landing' | 'holding' | 'waitingForNext'; index: number }
  | { kind: 'restoring' }
  | { kind: 'finished'; outcome: PullOutcome };

type Command = { kind: 'switchMode' } | { kind: 'move'; index: number } | { kind: 'restore' };
type Phase =
  | { kind: 'start' }
  | { kind: 'move'; index: number }
  | { kind: 'inFlight'; command: Command }
  | { kind: 'landing'; index: number; since: number; sawDriving: boolean }
  | { kind: 'holding'; index: number; until: number }
  | { kind: 'waitingForNext'; index: number }
  | { kind: 'restore' }
  | { kind: 'done'; outcome: PullOutcome };

export const PULL_QUIET_LANDING = 0.4;
export const PULL_LANDING_TIMEOUT = 4;

export class FocusPullRun {
  readonly marks: readonly PullMark[];
  missed: number[] = [];
  private phase: Phase = { kind: 'start' };
  private switched = false;
  private stop: PullOutcome | null = null;

  private constructor(marks: readonly PullMark[], readonly route: PullRoute, readonly mode: PullMode) {
    this.marks = marks;
  }

  /** Null without marks or with a route that cannot run. */
  static create(marks: readonly PullMark[], route: PullRoute, mode: PullMode): FocusPullRun | null {
    if (!marks.length || route.kind === 'unavailable') return null;
    return new FocusPullRun([...marks], route, mode);
  }

  get status(): PullStatus {
    const p = this.phase;
    switch (p.kind) {
      case 'start':
        return { kind: 'preparing' };
      case 'move':
        return { kind: 'moving', index: p.index };
      case 'inFlight':
        if (p.command.kind === 'switchMode') return { kind: 'preparing' };
        if (p.command.kind === 'move') return { kind: 'moving', index: p.command.index };
        return { kind: 'restoring' };
      case 'restore':
        return { kind: 'restoring' };
      case 'landing':
      case 'holding':
      case 'waitingForNext':
        return { kind: p.kind, index: p.index };
      case 'done':
        return { kind: 'finished', outcome: p.outcome };
    }
  }

  get running() {
    return this.status.kind !== 'finished';
  }

  get activeIndex(): number | null {
    const s = this.status;
    return 'index' in s ? s.index : null;
  }

  next(now: number, focusMode: string | null | undefined): PullAction {
    const p = this.phase;
    switch (p.kind) {
      case 'start':
        if (this.route.kind === 'continuous' && this.route.restoresAFS) {
          this.phase = { kind: 'inFlight', command: { kind: 'switchMode' } };
          return { kind: 'setFocusMode', mode: PULL_FOCUS_MODE };
        }
        return this.moveTo(0);
      case 'move':
        return this.moveTo(p.index);
      case 'landing':
        // A stalled feed or a lens that never settles still moves the pull on.
        if (now - p.since < PULL_LANDING_TIMEOUT) return { kind: 'wait' };
        this.arrive(p.index, now);
        return this.next(now, focusMode);
      case 'holding':
        if (now < p.until) return { kind: 'wait' };
        return this.moveTo(p.index + 1);
      case 'restore':
        if (this.switched && focusMode === PULL_FOCUS_MODE) {
          this.phase = { kind: 'inFlight', command: { kind: 'restore' } };
          return { kind: 'restoreFocusMode', mode: 'AF-S' };
        }
        this.phase = { kind: 'done', outcome: this.stop ?? { kind: 'completed' } };
        return this.next(now, focusMode);
      case 'inFlight':
      case 'waitingForNext':
        return { kind: 'wait' };
      case 'done':
        return { kind: 'finished', outcome: p.outcome };
    }
  }

  handle(event: PullEvent, now: number) {
    const p = this.phase;
    if (p.kind === 'done') return;
    const restoring = (p.kind === 'inFlight' && p.command.kind === 'restore') || p.kind === 'restore';
    if (event.kind === 'cancel') {
      if (restoring) return;
      if (p.kind === 'inFlight') this.stop = this.stop ?? { kind: 'cancelled' };
      else {
        this.stop = { kind: 'cancelled' };
        this.phase = { kind: 'restore' };
      }
      return;
    }
    if (p.kind === 'inFlight') {
      const c = p.command;
      if (event.kind === 'commandFailed') {
        if (c.kind === 'restore') this.phase = { kind: 'done', outcome: this.stop ?? { kind: 'failed', reason: event.reason } };
        else {
          this.stop = this.stop ?? { kind: 'failed', reason: event.reason };
          this.phase = { kind: 'restore' };
        }
        return;
      }
      if (c.kind === 'restore' && (event.kind === 'commandSucceeded' || event.kind === 'afResult')) {
        this.phase = { kind: 'done', outcome: this.stop ?? { kind: 'completed' } };
      } else if (c.kind === 'switchMode' && (event.kind === 'commandSucceeded' || event.kind === 'afResult')) {
        this.switched = true;
        this.phase = this.stop ? { kind: 'restore' } : { kind: 'move', index: 0 };
      } else if (c.kind === 'move' && event.kind === 'commandSucceeded') {
        if (this.stop) this.phase = { kind: 'restore' };
        else if (this.route.kind === 'drivePerPoint') this.arrive(c.index, now);
        else this.phase = { kind: 'landing', index: c.index, since: now, sawDriving: false };
      } else if (c.kind === 'move' && event.kind === 'afResult') {
        if (!event.landed) this.missed.push(c.index);
        if (this.stop) this.phase = { kind: 'restore' };
        else this.arrive(c.index, now);
      }
      return;
    }
    if (p.kind === 'landing' && event.kind === 'frame') {
      if (event.driving === true) this.phase = { ...p, sawDriving: true };
      else if (p.sawDriving || now - p.since >= PULL_QUIET_LANDING) this.arrive(p.index, now);
      return;
    }
    if ((p.kind === 'holding' || p.kind === 'waitingForNext') && event.kind === 'nextMark') this.phase = { kind: 'move', index: p.index + 1 };
  }

  private moveTo(index: number): PullAction {
    if (index >= this.marks.length) {
      this.phase = { kind: 'restore' };
      return { kind: 'wait' };
    }
    const m = this.marks[index];
    this.phase = { kind: 'inFlight', command: { kind: 'move', index } };
    return { kind: 'moveArea', index, x: m.x, y: m.y, drive: this.route.kind === 'drivePerPoint' };
  }

  private arrive(index: number, now: number) {
    if (index >= this.marks.length - 1) this.phase = { kind: 'restore' };
    else if (this.mode === 'pull') this.phase = { kind: 'waitingForNext', index };
    else this.phase = { kind: 'holding', index, until: now + this.marks[index].hold };
  }
}
