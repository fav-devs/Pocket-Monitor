/**
 * The LUT split comparison: the graded picture on one side of a line, the camera signal on the
 * other, the line where the operator drags it. `across` grades the top part (the line runs
 * across the picture), `down` grades the right part (the line runs down it), as the desktop's
 * split always has. The boundary is a fraction of the picture's height (`across`) or width
 * (`down`) from its top-left corner, kept in `SPLIT_RANGE` so both sides stay visible.
 *
 * Ported from OpenCine `MonitorSplitComparison` (`Sources/OpenCineMedia/MonitorSplitComparison.swift`,
 * Apache-2.0, upstream 14bcd13c). Upstream grades the right or bottom; Pocket Monitor keeps its
 * own sides (graded top, graded right), which the desktop shader already used.
 */

export type LutSplitMode = 'off' | 'across' | 'down';
export const LUT_SPLIT_MODES: readonly LutSplitMode[] = ['off', 'across', 'down'];

/** Where a split starts and where Center puts it back. */
export const SPLIT_CENTERED = 0.5;
export const SPLIT_RANGE = { min: 0.05, max: 0.95 } as const;
/** One adjustable step (screen readers, the inspector slider). */
export const SPLIT_STEP = 0.05;

export function clampSplit(boundary: number): number {
  if (!Number.isFinite(boundary)) return SPLIT_CENTERED;
  return Math.min(SPLIT_RANGE.max, Math.max(SPLIT_RANGE.min, boundary));
}

/** The line runs down the picture (graded right) for `down`, across it (graded top) for `across`. */
export const splitIsVertical = (mode: LutSplitMode) => mode === 'down';

/** Whether a point on the shown picture (normalized, origin top-left) is on the graded side. */
export function isGradedSide(x: number, y: number, mode: LutSplitMode, boundary: number): boolean {
  if (mode === 'off') return true;
  const line = clampSplit(boundary);
  return mode === 'down' ? x >= line : y < line;
}

/** The boundary a touch at `position` along the divider's axis asks for, the picture starting at `start` and `length` long. */
export function splitBoundaryAt(position: number, start: number, length: number): number {
  if (!(length > 0) || !Number.isFinite(position) || !Number.isFinite(start)) return SPLIT_CENTERED;
  return clampSplit((position - start) / length);
}

/** The renderers' one split value: 0 for no split, else the clamped boundary (never 0). */
export function splitShaderValue(mode: LutSplitMode, boundary: number): number {
  return mode === 'off' ? 0 : clampSplit(boundary);
}

/** The divider's position read after its label, in whole percent from the left or top. */
export function splitSpokenValue(mode: LutSplitMode, boundary: number): string {
  const percent = Math.round(clampSplit(boundary) * 100);
  return mode === 'down' ? `${percent} percent from the left` : `${percent} percent from the top`;
}

export interface SplitRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The ungraded side of `rect` (null when off). */
export function ungradedRect(rect: SplitRect, mode: LutSplitMode, boundary: number): SplitRect | null {
  if (mode === 'off') return null;
  const b = clampSplit(boundary);
  if (mode === 'down') return { x: rect.x, y: rect.y, width: rect.width * b, height: rect.height };
  const top = rect.height * b;
  return { x: rect.x, y: rect.y + top, width: rect.width, height: rect.height - top };
}

/** The divider's touch band: 44 pt across the line, the picture's length along it. */
export function splitBand(rect: SplitRect, mode: LutSplitMode, boundary: number, band = 44): SplitRect | null {
  if (mode === 'off') return null;
  const b = clampSplit(boundary);
  if (mode === 'down') return { x: rect.x + rect.width * b - band / 2, y: rect.y, width: band, height: rect.height };
  return { x: rect.x, y: rect.y + rect.height * b - band / 2, width: rect.width, height: band };
}

/** Read back from storage. */
export function sanitizeLutSplit(value: unknown): { mode: LutSplitMode; at: number } {
  const v = (value && typeof value === 'object' ? value : {}) as { mode?: unknown; at?: unknown };
  return {
    mode: LUT_SPLIT_MODES.includes(v.mode as LutSplitMode) ? (v.mode as LutSplitMode) : 'off',
    at: clampSplit(typeof v.at === 'number' ? v.at : NaN),
  };
}
