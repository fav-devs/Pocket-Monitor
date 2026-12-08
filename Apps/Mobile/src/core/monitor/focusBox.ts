/**
 * The tap-focus box and its long-press lock.
 *
 * Rule from OpenPocketCine `efc1270` (Apache-2.0, `LiveFeedFocusGesture.hitsFocusBox`, Android
 * `TrackingBox.hitsFocusBox`): a still long-press that starts on the focus box (its side plus a
 * finger's margin) toggles a lock; while locked, picture taps do not move focus. The box itself is
 * Pocket Monitor's (Mimo's 0.17 of the short side, kept inside the picture).
 */

export interface BoxRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Focus box side as a share of the picture's short side. */
export const FOCUS_BOX_SIDE_FRACTION = 0.17;
/** Room around the box that still counts as pressing it, pt. */
export const FOCUS_BOX_HIT_MARGIN = 14;
/** The box keeps this far inside the picture's edges, pt. */
export const FOCUS_BOX_INSET = 4;
export const FOCUS_LOCKED_NOTE = 'Focus box locked. Long-press it to unlock.';

/**
 * Where the focus box is drawn in a picture of `width` × `height` (picture coordinates), for a
 * focus point in picture fractions (`null`: the picture's centre).
 */
export function focusBoxRect(width: number, height: number, point: { x: number; y: number } | null): BoxRect {
  const side = Math.round(Math.min(width, height) * FOCUS_BOX_SIDE_FRACTION);
  const fx = (point ? point.x : 0.5) * width;
  const fy = (point ? point.y : 0.5) * height;
  const x = Math.min(Math.max(fx - side / 2, FOCUS_BOX_INSET), width - side - FOCUS_BOX_INSET);
  const y = Math.min(Math.max(fy - side / 2, FOCUS_BOX_INSET), height - side - FOCUS_BOX_INSET);
  return { x, y, width: side, height: side };
}

/** Whether a press at (`x`, `y`) (picture coordinates) is on the box, with a finger's margin. */
export function hitsFocusBox(x: number, y: number, box: BoxRect, margin = FOCUS_BOX_HIT_MARGIN): boolean {
  return x >= box.x - margin && x <= box.x + box.width + margin && y >= box.y - margin && y <= box.y + box.height + margin;
}
