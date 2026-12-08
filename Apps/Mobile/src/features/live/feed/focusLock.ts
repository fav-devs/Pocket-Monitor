import { AccessibilityInfo } from 'react-native';
import type { CameraState, PictureRect } from '@/camera';
import { FOCUS_LOCKED_NOTE, focusBoxRect, hitsFocusBox } from '@/core/monitor/focusBox';
import { haptics } from '../haptics';
import { useLiveUi } from '../liveUiStore';

/**
 * Focus box lock (OpenPocketCine `efc1270`): a still long-press that starts on the focus box
 * toggles it; while locked, picture taps leave focus where it is and say so. Drawing a tracking
 * box still works. Leaving live (or a new live view) unlocks.
 */
export function setFocusLock(locked: boolean) {
  if (useLiveUi.getState().focusLocked === locked) return;
  useLiveUi.getState().set({ focusLocked: locked });
  haptics.heavy();
  AccessibilityInfo.announceForAccessibility(locked ? 'Focus box locked' : 'Focus box unlocked');
}

export const toggleFocusLock = () => setFocusLock(!useLiveUi.getState().focusLocked);

/** Whether the focus box is on the picture (it hides while a tracking box is up). */
const focusBoxShown = (s: CameraState) => !(s.tracking.status !== 'idle' && s.tracking.box);

/**
 * A long-press at `point` (screen coordinates). Toggles the lock and returns true when it
 * started on the focus box; false leaves the press to the caller (Edit layout).
 */
export function longPressFocusBox(point: { x: number; y: number }, picture: PictureRect, state: CameraState): boolean {
  if (!focusBoxShown(state) || picture.width < 1) return false;
  const box = focusBoxRect(picture.width, picture.height, state.focus.hasPoint ? state.focus : null);
  if (!hitsFocusBox(point.x - picture.x, point.y - picture.y, box)) return false;
  toggleFocusLock();
  return true;
}

/** A picture tap while locked: true (and the note) when the tap must not move focus. */
export function focusLockHoldsTap(notice: (message: string) => void): boolean {
  if (!useLiveUi.getState().focusLocked) return false;
  notice(FOCUS_LOCKED_NOTE);
  return true;
}
