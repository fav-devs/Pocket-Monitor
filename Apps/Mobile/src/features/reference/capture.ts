/**
 * Taking a reference picture on phones. Only ever called from an operator's tap: nothing is
 * read back from the picture otherwise.
 *
 * - Live: the decoder's current frame without effects (`PocketVideo.snapshot(id, false)`: no LUT,
 *   no assist, no mirror), or the newest motion-JPEG frame (Nikon).
 * - Playback: the paused clip's frame at the playhead (`PocketEdit.grabFrame`), encoded here.
 *
 * Browser and desktop: `capture.web.ts`.
 */
import type { VideoSource } from '@/camera';
import { latestJpegFrame } from '@/camera/nikon/frames';
import { REFERENCE_MAX_EDGE, encodeJpeg } from '@/core/reference';
import { PocketEdit } from '@modules/pocket-native/src/edit';
import { PocketVideo } from '@modules/pocket-native/src/native';
import type { CapturedStill } from './capture.types';

export interface LiveCaptureInput {
  source: VideoSource;
  /** The live picture's display aspect (desqueezed). */
  aspect: number;
  streamWidth?: number;
  streamHeight?: number;
}

export function canCaptureLive(source: VideoSource): boolean {
  if (source.kind === 'native' || source.kind === 'relay') return !!PocketVideo;
  return source.kind === 'jpeg';
}

export async function captureLive(input: LiveCaptureInput): Promise<CapturedStill | null> {
  const { source, aspect } = input;
  if ((source.kind === 'native' || source.kind === 'relay') && PocketVideo) {
    const uri = await PocketVideo.snapshot(source.sessionId, false);
    if (!uri) return null;
    const w = input.streamWidth && input.streamWidth > 0 ? input.streamWidth : 1920;
    const h = input.streamHeight && input.streamHeight > 0 ? input.streamHeight : Math.round(w / aspect);
    return { kind: 'file', uri, temporary: true, width: w, height: h, aspect };
  }
  if (source.kind === 'jpeg') {
    const frame = latestJpegFrame(source.sessionId);
    // A body turned to portrait sends its frames sideways; the reference would not line up.
    if (!frame || frame.rotation % 360 !== 0) return null;
    const w = frame.width ?? 0;
    const h = frame.height ?? 0;
    const still = { width: w, height: h, aspect };
    return frame.uri.startsWith('data:') ? { kind: 'dataUrl', url: frame.uri, ...still } : { kind: 'file', uri: frame.uri, ...still };
  }
  return null;
}

export interface PlaybackCaptureInput {
  engine: 'video' | 'simulated' | 'desktop';
  uri: string | null;
  seconds: number;
  /** The clip's display aspect. */
  aspect: number;
}

export function canCapturePlayback(input: Pick<PlaybackCaptureInput, 'engine' | 'uri'>): boolean {
  return input.engine === 'video' && !!input.uri && !!PocketEdit;
}

export async function capturePlayback(input: PlaybackCaptureInput): Promise<CapturedStill | null> {
  if (!canCapturePlayback(input) || !input.uri) return null;
  const frame = await PocketEdit!.grabFrame(input.uri, Math.max(0, input.seconds), REFERENCE_MAX_EDGE);
  if (!frame || frame.width <= 0 || frame.height <= 0) return null;
  return { kind: 'jpeg', bytes: encodeJpeg(frame.rgba, frame.width, frame.height, 90), width: frame.width, height: frame.height, aspect: frame.width / frame.height };
}
