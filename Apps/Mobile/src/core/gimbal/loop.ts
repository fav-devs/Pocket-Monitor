/**
 * Looping Motion Control programs.
 *
 * Source (Apache-2.0): OpenPocketCine #387 `5b7834c` (`GimbalMoveEngine.turnAround`, `GimbalLoopTests`).
 * Upstream loops one way: ping-pong until Stop. At the timed boundary the program reverses — with C
 * the return is C→B→A with the leg durations swapped, without C it is B→A — and the reverse starts
 * at once: no programmed dwell and no untimed preparation between passes. A smoothed return retraces
 * the same curve with reversed timing. Every pass visits the saved zoom amounts.
 *
 * Pocket Monitor adds a pass count (2…10, or until Stop) and a Repeat mode: each pass runs A→B(→C)
 * again, returning to A through the ordinary preparation (reachable-arc approach and the 2 s hold),
 * which is outside the timed passes exactly as before the first one.
 */
import type { GimbalProgram } from './program';

export type MotionLoopMode = 'off' | 'pingpong' | 'repeat';

export interface MotionLoop {
  mode: MotionLoopMode;
  /** Total passes including the first; null runs until Stop. Ignored when `mode` is off. */
  count: number | null;
}

export const LOOP_OFF: MotionLoop = { mode: 'off', count: null };
export const LOOP_MODES: readonly MotionLoopMode[] = ['off', 'pingpong', 'repeat'];
/** The pass counts the editor offers; null is "until Stop". */
export const LOOP_COUNT_CHOICES: readonly (number | null)[] = [2, 3, 4, 5, 10, null];
export const LOOP_MAX_COUNT = 99;

export const MotionLoops = {
  /** Anything unreadable is Off; a count is a whole number of passes from 2 to 99, else until Stop. */
  normalized(raw: unknown): MotionLoop {
    if (!raw || typeof raw !== 'object') return LOOP_OFF;
    const r = raw as { mode?: unknown; count?: unknown };
    const mode = LOOP_MODES.includes(r.mode as MotionLoopMode) ? (r.mode as MotionLoopMode) : 'off';
    if (mode === 'off') return LOOP_OFF;
    const n = typeof r.count === 'number' && Number.isFinite(r.count) ? Math.round(r.count) : null;
    return { mode, count: n == null || n < 2 ? null : Math.min(n, LOOP_MAX_COUNT) };
  },

  /** Upstream's `GimbalProgram.loop` (ping-pong until Stop). */
  fromUpstream(loop: boolean): MotionLoop {
    return loop ? { mode: 'pingpong', count: null } : LOOP_OFF;
  },

  isOn: (loop: MotionLoop) => loop.mode !== 'off',

  /** Whether another pass follows `passesDone` completed passes. */
  continues(loop: MotionLoop, passesDone: number): boolean {
    if (loop.mode === 'off') return false;
    return loop.count == null || passesDone < loop.count;
  },

  /** Whether pass `pass` (0-based) starts with the untimed approach to A and the hold. */
  needsPreparation(loop: MotionLoop, pass: number): boolean {
    return pass === 0 || loop.mode === 'repeat';
  },

  /** Odd ping-pong passes run backwards. */
  isReverse(loop: MotionLoop, pass: number): boolean {
    return loop.mode === 'pingpong' && pass % 2 === 1;
  },

  /** The program pass `pass` runs. */
  passProgram(program: GimbalProgram, loop: MotionLoop, pass: number): GimbalProgram {
    return MotionLoops.isReverse(loop, pass) ? MotionLoops.reversed(program) : program;
  },

  /** `turnAround`: C→B→A (durations swapped) with C, else B→A. */
  reversed(program: GimbalProgram): GimbalProgram {
    if (program.c) return { ...program, a: program.c, b: program.b, c: program.a, durationAB: program.durationBC, durationBC: program.durationAB };
    return { ...program, a: program.b, b: program.a, c: null };
  },

  /** Leg labels for a pass, e.g. ["C→B", "B→A"]. */
  legLabels(program: GimbalProgram, reverse: boolean): string[] {
    if (program.c) return reverse ? ['C→B', 'B→A'] : ['A→B', 'B→C'];
    return [reverse ? 'B→A' : 'A→B'];
  },

  label(loop: MotionLoop): string {
    if (loop.mode === 'off') return 'Off';
    const kind = loop.mode === 'pingpong' ? 'Ping-pong' : 'Repeat';
    return loop.count == null ? `${kind} · ∞` : `${kind} · ×${loop.count}`;
  },

  countLabel: (count: number | null) => (count == null ? '∞' : `×${count}`),
};
