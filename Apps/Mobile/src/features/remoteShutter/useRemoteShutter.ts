/**
 * Bluetooth remote shutter and volume-key record (Settings → Input & orientation → Bluetooth Remote
 * Shutter). Upstream: OpenPocketCine `38ae03a`, `d84b86b`.
 *
 * Mounted by the live view. While the setting is on, the live view is the screen in front, the
 * camera is live, the app is in front and the stop confirmation is closed, a press of a volume key
 * or a camera remote (which pairs as a keyboard and sends volume up or a media key) starts or stops
 * recording at once: no confirmation, no countdown change, video only.
 * - iOS / Android: `PocketKeyInput` (modules/pocket-native) owns the keys while armed and keeps the
 *   system volume where it was.
 * - Web and the desktop app: media keys (and volume keys where the system passes them through)
 *   from the window's keydown.
 */
import { usePathname } from 'expo-router';
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';
import { PocketKeyInput } from '@modules/pocket-native/src/native';
import { useCamera, useCameraSession } from '@/camera';
import { RemoteShutterDebounce, remoteShutterCommandForKey, remoteShutterShouldArm, remoteShutterTarget, type RemoteShutterCommand } from '@/core/remoteShutter/policy';
import { isPhotoMode } from '@/features/live/format';
import { haptics } from '@/features/live/haptics';
import { useLiveUi } from '@/features/live/liveUiStore';
import { usePreferences } from '@/state/preferences';

type Notice = (message: string, tone?: 'info' | 'warning' | 'error' | 'success') => void;

function subscribeAppState(cb: () => void) {
  const sub = AppState.addEventListener('change', cb);
  return () => sub.remove();
}

function useForeground(): boolean {
  const state = useSyncExternalStore(subscribeAppState, () => AppState.currentState, () => 'active');
  return Platform.OS === 'web' || state === 'active';
}

/** Whether this build can take the keys at all (the settings row stays usable either way). */
export const remoteShutterAvailable = Platform.OS === 'web' || !!PocketKeyInput?.isAvailable?.();

export function useRemoteShutter(notice: Notice) {
  const session = useCameraSession();
  const enabled = usePreferences((s) => !!s.remoteShutter);
  const cameraLive = useCamera((s) => s.connection.phase === 'live');
  const confirmationOpen = useLiveUi((s) => s.stopConfirmOpen);
  const foreground = useForeground();
  const liveViewFront = usePathname() === '/live';
  const armed = remoteShutterShouldArm({ enabled, liveViewFront, cameraLive, foreground, confirmationOpen });

  const noticeRef = useRef(notice);
  noticeRef.current = notice;
  const debounce = useRef(new RemoteShutterDebounce());

  const press = useCallback(
    (command: RemoteShutterCommand) => {
      const s = session.getState();
      if (s.connection.phase !== 'live' || s.recording.countdown != null) return;
      if (isPhotoMode(s.format.shootingMode)) {
        noticeRef.current('Remote shutter records video only', 'warning');
        return;
      }
      const target = remoteShutterTarget(command, s.recording.recording);
      if (target === null) return;
      haptics.heavy();
      if (target) {
        session.control
          .startRecording({ countdown: usePreferences.getState().recordCountdown })
          .catch(() => noticeRef.current('Recording did not start. Check the card.', 'error'));
      } else {
        session.control.stopRecording().catch(() => noticeRef.current('Recording did not stop. Check the camera.', 'error'));
      }
    },
    [session],
  );

  // Phones: the native key owner.
  useEffect(() => {
    const keys = PocketKeyInput;
    if (!armed || !keys || Platform.OS === 'web') return;
    debounce.current.reset();
    const sub = keys.addListener('onPress', (e) => {
      if (debounce.current.accept(Date.now())) press(e.command);
    });
    try {
      keys.arm();
    } catch {
      noticeRef.current('Remote shutter is not available on this phone', 'warning');
    }
    return () => {
      sub.remove();
      keys.disarm();
    };
  }, [armed, press]);

  // Web and the desktop app: media keys from the window.
  useEffect(() => {
    if (!armed || Platform.OS !== 'web' || typeof window === 'undefined') return;
    debounce.current.reset();
    const onKey = (e: KeyboardEvent) => {
      const command = remoteShutterCommandForKey(e.key);
      if (!command) return;
      e.preventDefault();
      if (e.repeat) return;
      if (debounce.current.accept(Date.now())) press(command);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [armed, press]);
}
