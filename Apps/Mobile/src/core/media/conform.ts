/**
 * Slow-motion conform preview targets: the timeline rates a high-frame-rate clip can be played
 * at, slower than it was shot. Preview only; never rewrites the file.
 *
 * Rules from OpenCine `MonitorConformPreview` (e9bd4d6a, Erik Sutton): a 100p or 120p clip also
 * conforms to 48, 50 and 60 fps, since 50p and 60p timelines are a delivery standard; a target is
 * only offered when it is slower than the capture rate. Pocket Monitor keeps whole-number targets
 * (upstream also lists 23.976, 29.97 and 59.94). Pure.
 */

/** Cinema timeline rates, fastest first. */
export const CONFORM_TARGETS = [30, 25, 24] as const;
/** Timeline rates a 100p or 120p clip also conforms to, fastest first. */
export const HIGH_FRAME_RATE_TARGETS = [60, 50, 48] as const;
/** The capture rate from which `HIGH_FRAME_RATE_TARGETS` are offered (100p, with tolerance). */
export const HIGH_FRAME_RATE_FLOOR = 99;
/** A target must be this much slower than the capture rate (59.94 is not slower than 60). */
const CONFORM_FLOOR = 0.99;

/** The conform targets for a clip shot at `fps`, fastest first; none for 30p and slower. */
export function conformTargets(fps?: number | null): number[] {
  if (!fps || !Number.isFinite(fps) || fps <= 30) return [];
  const offered: number[] = [...(fps >= HIGH_FRAME_RATE_FLOOR ? HIGH_FRAME_RATE_TARGETS : []), ...CONFORM_TARGETS];
  return offered.filter((t) => t < fps * CONFORM_FLOOR);
}
