/**
 * One live stream at a time, from Go live to its end, for both sources:
 * - **This phone** (`PocketStream`, modules/pocket-native): the camera's decoded picture and this
 *   phone's microphone, encoded on the phone (H.264 + AAC) and published over RTMPS. Upstream:
 *   OpenCine "compose live streaming" on iOS (69ae5c43) and Android (a8094a7e), 2026-11-20.
 * - **Camera** (`CameraSession.livestream`): the camera encodes 1080p itself and publishes straight to
 *   the service; the phone only provisions it over Bluetooth (OpenCine c2970bf8, 39c6c232, e665a004).
 *
 * The stream key is read from secure storage at start and handed to the publisher; it never enters
 * this store, a notice or a log line. Starting or stopping never touches camera recording.
 */
import { Camera } from 'expo-camera';
import { Platform } from 'react-native';
import { create } from 'zustand';
import { PocketStream } from '@modules/pocket-native/src/native';
import type { StreamStatusEvent } from '@modules/pocket-native/src/types';
import type { CameraLivestreamFailure, CameraSession } from '@/camera/session';
import type { CameraState } from '@/camera/types';
import { cameraQualityLine, endNotice, qualityLine, type StreamEnd, type StreamHealth } from '@/core/streaming/copy';
import { destinationFor, publishURL, redactKey } from '@/core/streaming/destination';
import { effectiveQuality, resolveOutput, streamEligibility, type StreamEligibility, type StreamSourceFormat } from '@/core/streaming/output';
import { streamService } from '@/core/streaming/presets';
import { readStreamCredentials } from './keyStore';
import { useLiveStreamSettings, type LiveStreamSource } from './settings';

export type LiveStreamPhase = 'idle' | 'starting' | 'connecting' | 'live' | 'reconnecting' | 'stopping';

export interface LiveStreamState {
  phase: LiveStreamPhase;
  source: LiveStreamSource | null;
  serviceName: string;
  /** The quality line the confirmation and the status show. */
  quality: string;
  encrypted: boolean;
  /** `Date.now()` when it first went live. */
  liveSince: number | null;
  attempt: number;
  sentBitrateBps: number;
  droppedVideoGroups: number;
  health: StreamHealth;
  /** The notice after an end the operator did not ask for. */
  notice: string | null;
  /** The last end was the app leaving the screen: offer Restart. */
  canRestart: boolean;
  /** Monitor controls on screen (the Live pill shows only while none is). */
  monitorViews: number;
}

const idle: Omit<LiveStreamState, 'notice' | 'canRestart' | 'monitorViews'> = {
  phase: 'idle',
  source: null,
  serviceName: '',
  quality: '',
  encrypted: true,
  liveSince: null,
  attempt: 0,
  sentBitrateBps: 0,
  droppedVideoGroups: 0,
  health: 'offline',
};

export const useLiveStream = create<LiveStreamState>(() => ({ ...idle, notice: null, canRestart: false, monitorViews: 0 }));

export const isStreaming = (phase: LiveStreamPhase) => phase !== 'idle';

/** Whether this phone can publish its own stream (a phone build with `PocketStream`). */
export const phoneStreamingAvailable = !!PocketStream?.isAvailable?.();

/** The source picture as the phone decodes it: the camera's live view size, 720p when unknown. */
export function sourceFormatOf(state: CameraState): StreamSourceFormat {
  const w = state.connection.streamWidth;
  const h = state.connection.streamHeight;
  return w && h ? { width: w, height: h, frameRate: 30 } : { width: 1280, height: 720, frameRate: 30 };
}

/** The quality line for the current settings (the confirmation and the settings value). */
export function plannedQuality(state: CameraState): string {
  const s = useLiveStreamSettings.getState();
  if (s.source === 'camera') return cameraQualityLine(s.cameraFrameRate, s.cameraBitrateKbps);
  const source = sourceFormatOf(state);
  const choice = effectiveQuality(s.quality, source);
  return qualityLine(resolveOutput(source, streamService(s.serviceId), choice), choice);
}

/** Why a source cannot start now, or null. */
export function sourceUnavailable(source: LiveStreamSource, session: CameraSession, state: CameraState): string | null {
  if (source === 'phone') return phoneStreamingAvailable ? null : 'Needs the phone app.';
  if (!session.livestream) return 'Needs the phone app.';
  if (state.connection.phase === 'live' && !session.livestream.capability()) return 'This camera has no livestream mode.';
  return null;
}

export function eligibilityOf(state: CameraState): StreamEligibility {
  return streamEligibility(state.connection.transport, state.connection.phase === 'live');
}

// ─────────────────────────────── running ───────────────────────────────

let statusSub: { remove(): void } | null = null;
let generation = 0;
let activeSession: CameraSession | null = null;

function set(patch: Partial<LiveStreamState>) {
  useLiveStream.setState(patch);
}

function ended(end: StreamEnd) {
  statusSub?.remove();
  statusSub = null;
  activeSession = null;
  generation += 1;
  set({ ...idle, notice: endNotice(end), canRestart: end.kind === 'background' });
}

export function dismissLiveStreamNotice() {
  set({ notice: null, canRestart: false });
}

const failureEnd = (failure: CameraLivestreamFailure | undefined): StreamEnd => {
  switch (failure) {
    case 'noReply':
      return { kind: 'cameraNotResponding' };
    case 'needsSharedNetwork':
      return { kind: 'notStarted', reason: "the camera is on its own Wi-Fi. Connect it over a shared Wi-Fi network or this phone's hotspot" };
    case 'passwordMissing':
      return { kind: 'notStarted', reason: 'the Wi-Fi password is not saved on this phone' };
    case 'addressTooLong':
      return { kind: 'notStarted', reason: 'the address and key are too long for the camera' };
    case 'unsupported':
      return { kind: 'notStarted', reason: 'this camera has no livestream mode' };
    case 'notConnected':
      return { kind: 'cameraLost' };
    default:
      return { kind: 'cameraDidNotStart' };
  }
};

/** Starts a stream with the saved settings. Resolves once it is starting (not once live). */
export async function startLiveStream(session: CameraSession): Promise<void> {
  if (isStreaming(useLiveStream.getState().phase)) return;
  const settings = useLiveStreamSettings.getState();
  const state = session.getState();
  const preset = streamService(settings.serviceId);
  const gen = ++generation;
  set({ ...idle, phase: 'starting', source: settings.source, serviceName: preset.name, quality: plannedQuality(state), notice: null, canRestart: false });

  if (eligibilityOf(state) !== 'allowed') return ended({ kind: 'notStarted', reason: "connect the camera over a shared Wi-Fi network or this phone's hotspot" });
  const unavailable = sourceUnavailable(settings.source, session, state);
  if (unavailable) return ended({ kind: 'notStarted', reason: unavailable.replace(/\.$/, '').toLowerCase() });

  let credentials: { key: string | null; server: string | null };
  try {
    credentials = await readStreamCredentials(preset.id);
  } catch {
    return ended({ kind: 'notStarted', reason: 'unlock this phone to read the saved key' });
  }
  if (gen !== generation) return;
  const parsed = destinationFor(preset, credentials.server, credentials.key ?? '');
  if (!parsed.ok) return ended({ kind: 'notStarted', reason: 'check the stream key and server in Settings' });
  const destination = parsed.destination;
  set({ encrypted: destination.encrypted });

  if (settings.source === 'camera') {
    const livestream = session.livestream!;
    activeSession = session;
    try {
      await livestream.start({
        url: publishURL(destination),
        frameRate: settings.cameraFrameRate,
        bitrateKbps: settings.cameraBitrateKbps,
        codec: settings.cameraCodec,
      });
    } catch (e) {
      if (gen !== generation) return;
      return ended(failureEnd((e as { failure?: CameraLivestreamFailure }).failure));
    }
    if (gen !== generation) {
      // Stopped while the camera was starting: end what it began.
      await livestream.stop().catch(() => {});
      return;
    }
    set({ phase: 'live', liveSince: Date.now(), health: 'good', sentBitrateBps: settings.cameraBitrateKbps * 1000 });
    return;
  }

  // This phone.
  const stream = PocketStream!;
  const video = session.video;
  if (video.kind !== 'native') return ended({ kind: 'notStarted', reason: 'no camera picture to send' });
  if (settings.microphone && Platform.OS !== 'web') {
    const allowed = await Camera.requestMicrophonePermissionsAsync()
      .then((r) => r.granted)
      .catch(() => false);
    if (gen !== generation) return;
    if (!allowed) return ended({ kind: 'microphoneDenied' });
  }
  const source = sourceFormatOf(state);
  const choice = effectiveQuality(settings.quality, source);
  const format = resolveOutput(source, preset, choice);
  statusSub?.remove();
  statusSub = stream.addListener('onStatus', (e) => {
    if (gen === generation) onPhoneStatus(e, destination.streamKey);
  });
  set({ phase: 'connecting' });
  try {
    await stream.start({
      sessionId: video.sessionId,
      host: destination.host,
      port: destination.port,
      app: destination.app,
      tcUrl: destination.tcUrl,
      streamKey: destination.streamKey,
      encrypted: destination.encrypted,
      ...format,
      audio: settings.microphone,
      fit: preset.aspect === 'portrait9x16' ? 'centerCrop' : 'fit',
    });
  } catch (e) {
    if (gen !== generation) return;
    const reason = e instanceof Error ? redactKey(e.message, destination.streamKey) : undefined;
    return ended({ kind: 'failed', reason });
  }
}

function onPhoneStatus(e: StreamStatusEvent, key: string) {
  if (e.phase === 'ended') {
    const reason = e.reason ? redactKey(e.reason, key) : '';
    switch (e.end) {
      case 'refused':
        return ended({ kind: 'refused', reason: reason || 'no reason given' });
      case 'gaveUp':
        return ended(e.wasLive ? { kind: 'gaveUp' } : { kind: 'unreachable' });
      case 'failed':
        return ended({ kind: 'failed', reason: reason || undefined });
      default:
        // The operator's stop, or the app leaving the screen (`stopLiveStream` set the notice).
        return;
    }
  }
  const current = useLiveStream.getState();
  set({
    phase: e.phase,
    attempt: e.attempt,
    liveSince: e.wasLive ? (current.liveSince ?? Date.now() - e.liveSeconds * 1000) : null,
    sentBitrateBps: e.sentBitrateBps,
    droppedVideoGroups: e.droppedVideoGroups,
    health: e.health,
  });
}

/**
 * Ends the stream. `reason`: `stopped` (the operator), `background` (the app left the screen) or
 * `cameraLost` (the camera dropped while it published its own stream).
 */
export async function stopLiveStream(reason: 'stopped' | 'background' | 'cameraLost' = 'stopped'): Promise<void> {
  const { phase, source } = useLiveStream.getState();
  if (!isStreaming(phase) || phase === 'stopping') return;
  const session = activeSession;
  set({ phase: 'stopping' });
  generation += 1;
  if (source === 'phone') PocketStream?.stop();
  if (source === 'camera' && session?.livestream && reason !== 'cameraLost') await session.livestream.stop().catch(() => {});
  ended({ kind: reason });
}

/** Holds or releases a monitor view of the stream (the Live pill shows while none is mounted). */
export function noteMonitorView(delta: 1 | -1) {
  useLiveStream.setState((s) => ({ monitorViews: Math.max(0, s.monitorViews + delta) }));
}
