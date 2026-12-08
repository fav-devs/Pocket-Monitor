/**
 * Bluetooth remote shutter and volume-key record: the rules every platform shares.
 *
 * Upstream: OpenPocketCine `38ae03a` and `d84b86b` (opt-in, off by default; a press toggles
 * recording without the phone-side confirmation, only in video, only while the live view is in
 * front), OpenCine `MonitorRemoteShutterPolicy` (debounce 0.6 s) and the Android
 * `MonitorRemoteShutterKeyMap` (key allowlist). Third-party shutter remotes pair as keyboards and
 * send volume up or down, or a media key, depending on the model.
 *
 * The native owners (`modules/pocket-native` `PocketKeyInput`: iOS volume observation with the
 * hidden `MPVolumeView` re-anchor, Android activity key events) apply the same debounce; this file
 * is what JavaScript decides with the press.
 */

/** A supported press while armed. */
export type RemoteShutterCommand = 'toggle' | 'start' | 'stop';

/** Two reports of one physical press arrive within about 0.3 s; a record toggle needs room too. */
export const REMOTE_SHUTTER_DEBOUNCE_MS = 600;

/**
 * Whether the shutter may take over the volume and media keys: the operator opted in, the live view
 * is in front with a live camera, the app is in front, and nothing would be bypassed (a record
 * command already in flight or the stop confirmation open).
 */
export function remoteShutterShouldArm(o: {
  enabled: boolean;
  liveViewFront: boolean;
  cameraLive: boolean;
  foreground: boolean;
  recordPending?: boolean;
  confirmationOpen?: boolean;
}): boolean {
  return o.enabled && o.liveViewFront && o.cameraLive && o.foreground && !o.recordPending && !o.confirmationOpen;
}

/** The recording state one press asks for, or null when it is a no-op. */
export function remoteShutterTarget(command: RemoteShutterCommand, recording: boolean): boolean | null {
  switch (command) {
    case 'toggle':
      return !recording;
    case 'start':
      return recording ? null : true;
    case 'stop':
      return recording ? false : null;
  }
}

/**
 * Browser and desktop key names (`KeyboardEvent.key`) the shutter takes: media keys, and the volume
 * keys where the system passes them through. Same allowlist as the Android key codes.
 */
export function remoteShutterCommandForKey(key: string): RemoteShutterCommand | null {
  switch (key) {
    case 'MediaPlayPause':
    case 'AudioVolumeUp':
    case 'AudioVolumeDown':
      return 'toggle';
    case 'MediaPlay':
    case 'MediaRecord':
      return 'start';
    case 'MediaPause':
    case 'MediaStop':
      return 'stop';
    default:
      return null;
  }
}

/** One owner's press bookkeeping: a press inside the debounce window after the last is the same press. */
export class RemoteShutterDebounce {
  private last: number | null = null;

  constructor(private readonly windowMs = REMOTE_SHUTTER_DEBOUNCE_MS) {}

  /** True when a press at `nowMs` counts. */
  accept(nowMs: number): boolean {
    if (this.last != null && nowMs - this.last < this.windowMs) return false;
    this.last = nowMs;
    return true;
  }

  reset(): void {
    this.last = null;
  }
}
