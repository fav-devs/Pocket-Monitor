/**
 * Which session drives a camera of a given model. DJI bodies use the app's default session
 * (native or desktop); Nikon bodies use `NikonCameraSession` over the native TCP module. The demo
 * session simulates every vendor, so web and demo mode never swap.
 */
import { vendorOfModel } from '@/core/cameras/capabilities';
import { createDefaultSession } from './CameraProvider';
import { NikonCameraSession } from './nikon/NikonCameraSession';
import { nativeSocketFactory } from './nikon/socket';
import type { CameraSession } from './session';
import type { CameraModelId } from './types';

/** A replacement session for `model`, or null when `current` already drives it. */
export function sessionForModel(current: CameraSession, model: CameraModelId): CameraSession | null {
  if (current.kind === 'demo' || current.kind === 'watcher') return null;
  const want = vendorOfModel(model);
  const have = current.vendor ?? 'dji';
  if (want === have) return null;
  if (want === 'nikon') return new NikonCameraSession({ socketFactory: nativeSocketFactory() }, model);
  if (want === 'dji') return createDefaultSession();
  // Insta360 has no live session yet (simulated only): keep the current one.
  return null;
}

/** True where this build can reach a Nikon body (a phone build with the TCP module). */
export function nikonAvailable(): boolean {
  return nativeSocketFactory() != null;
}
