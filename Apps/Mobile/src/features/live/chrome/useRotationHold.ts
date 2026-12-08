import * as ScreenOrientation from 'expo-screen-orientation';
import { useEffect } from 'react';
import { Platform } from 'react-native';
import { MonitorRotationHold, orientationName } from '@/core/monitor/rotationHold';

/** Android `ActivityInfo.SCREEN_ORIENTATION_LOCKED`: keeps the current rotation, reverse ones too. */
const ANDROID_SCREEN_ORIENTATION_LOCKED = 14;

/**
 * The monitor lock also holds the screen's rotation (OpenPocketCine `0426a74`, OpenCine
 * `MonitorRotationHold`): while `locked` the screen keeps the orientation it had when the lock
 * engaged, so levelling an inverted rig does not turn the monitor. Unlocking, or leaving the
 * live view, lets it follow the phone again. Phones only.
 */
export function useRotationHold(locked: boolean) {
  useEffect(() => {
    if (Platform.OS !== 'ios' && Platform.OS !== 'android') return;
    const hold = new MonitorRotationHold<ScreenOrientation.Orientation>();
    let alive = true;
    const engage = async () => {
      if (!locked) return;
      const current = await ScreenOrientation.getOrientationAsync();
      if (!alive || !orientationName(current) || !hold.update(true, current)) return;
      if (Platform.OS === 'android') await ScreenOrientation.lockPlatformAsync({ screenOrientationConstantAndroid: ANDROID_SCREEN_ORIENTATION_LOCKED });
      // iOS: the interface orientation as it stands (an inverted landscape rig holds the other landscape).
      else await ScreenOrientation.lockPlatformAsync({ screenOrientationArrayIOS: [current] });
    };
    engage().catch(() => {});
    return () => {
      alive = false;
      // The live view follows the phone while unlocked.
      if (hold.update(false, null)) ScreenOrientation.unlockAsync().catch(() => {});
    };
  }, [locked]);
}
