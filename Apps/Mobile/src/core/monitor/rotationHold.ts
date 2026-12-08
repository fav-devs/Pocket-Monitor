/**
 * The interface lock's rotation hold. While the monitor is locked the screen keeps the
 * orientation it had when the lock engaged, so an operator who levels an inverted rig does not
 * see the monitor flip. Unlocking releases it, and so does leaving the monitor.
 *
 * Ported from OpenCine `MonitorRotationHold` (`Sources/OpenCineAppKit/MonitorRotationHold.swift`,
 * Apache-2.0), used by OpenPocketCine `0426a74`.
 */
export class MonitorRotationHold<V> {
  /** The captured value while the lock holds; null when free. */
  held: V | null = null;

  /**
   * Engaging the lock captures `current` once; while `current` is unknown (null) the capture
   * waits for the first known value. Later turns keep the capture; unlocking drops it.
   * Returns true when `held` changed.
   */
  update(locked: boolean, current: V | null): boolean {
    const previous = this.held;
    if (!locked) this.held = null;
    else if (this.held == null) this.held = current;
    return this.held !== previous;
  }
}

/** An interface orientation, as the screen reports it. */
export type ScreenOrientationName = 'portrait-up' | 'portrait-down' | 'landscape-left' | 'landscape-right';

/**
 * Expo's `Orientation` number (1 portrait up … 4 landscape right) to a name; unknown (0) and
 * anything else is null, so the hold waits for a known value.
 */
export function orientationName(value: number | null | undefined): ScreenOrientationName | null {
  switch (value) {
    case 1:
      return 'portrait-up';
    case 2:
      return 'portrait-down';
    case 3:
      return 'landscape-left';
    case 4:
      return 'landscape-right';
    default:
      return null;
  }
}
