/**
 * The words a live stream shows: status readout, quality line, notices and server problems.
 * From OpenCine `docs/streaming/ui-contract.md` (`LiveStreamCopy`, 2026-11-20/21), shortened where
 * Pocket Monitor's settings already say it.
 */
import type { StreamDestinationError } from './destination';
import type { StreamEligibility, StreamOutputFormat, StreamQualityChoice } from './output';
import type { StreamServicePreset } from './presets';

/** `m:ss` under an hour, `h:mm:ss` from an hour. */
export function formatElapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`;
}

const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** `12 minutes 34 seconds`, `1 hour 2 minutes 3 seconds`. */
export function spokenElapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const parts: string[] = [];
  if (h) parts.push(unit(h, 'hour'));
  if (h || m) parts.push(unit(m, 'minute'));
  parts.push(unit(r, 'second'));
  return parts.join(' ');
}

/** One decimal in Mbps from 1 Mbps (`3.1 Mbps`, `6 Mbps`), whole kbps below (`850 kbps`). */
export function formatBitrate(bps: number): string {
  if (bps >= 1_000_000) {
    const mbps = Math.round(bps / 100_000) / 10;
    return `${Number.isInteger(mbps) ? mbps.toFixed(0) : mbps.toFixed(1)} Mbps`;
  }
  return `${Math.round(bps / 1000)} kbps`;
}

export function spokenBitrate(bps: number): string {
  return formatBitrate(bps).replace('Mbps', 'megabits per second').replace('kbps', 'kilobits per second');
}

const fps = (rate: number) => (Number.isInteger(rate) ? String(rate) : rate.toFixed(2));

/** `720p, 30 fps, 3 Mbps`; `1080p upscaled, …`; `720p vertical, …`. */
export function qualityLine(format: StreamOutputFormat, choice: StreamQualityChoice = 'cameraFeed'): string {
  const vertical = format.height > format.width;
  const lines = Math.min(format.width, format.height);
  const name = `${lines}p${vertical ? ' vertical' : ''}${choice === 'upscaled1080p' ? ' upscaled' : ''}`;
  return `${name}, ${fps(format.frameRate)} fps, ${formatBitrate(format.videoBitrateBps)}`;
}

/** `1080p from camera, 30 fps, 6 Mbps`. */
export function cameraQualityLine(frameRate: number, bitrateKbps: number): string {
  return `1080p from camera, ${fps(frameRate)} fps, ${formatBitrate(bitrateKbps * 1000)}`;
}

export type StreamHealth = 'good' | 'congested' | 'offline';

export const HEALTH_WORDS: Record<StreamHealth, string> = { good: 'Good', congested: 'Slow network', offline: 'Offline' };

/** How a stream ended (`LiveStreamEnd`). */
export type StreamEnd =
  | { kind: 'stopped' }
  | { kind: 'refused'; reason: string }
  | { kind: 'gaveUp' }
  | { kind: 'unreachable' }
  | { kind: 'background' }
  | { kind: 'microphoneDenied' }
  | { kind: 'failed'; reason?: string }
  /** Refused before anything went out (settings, eligibility). */
  | { kind: 'notStarted'; reason: string }
  | { kind: 'cameraDidNotStart' }
  | { kind: 'cameraNotResponding' }
  | { kind: 'cameraLost' };

/** The notice after a stream ends for a reason other than the operator's stop. */
export function endNotice(end: StreamEnd): string | null {
  switch (end.kind) {
    case 'stopped':
      return null;
    case 'refused':
      return `The service refused the stream: ${end.reason}. Check the stream key and server.`;
    case 'gaveUp':
      return 'The stream ended: the network did not come back within 2 minutes.';
    case 'unreachable':
      return "Could not reach the streaming server. Check this phone's internet connection, then go live again.";
    case 'background':
      return 'The stream ended when the app left the screen.';
    case 'microphoneDenied':
      return 'Allow microphone access in Settings to go live.';
    case 'failed':
      return end.reason ? `The stream stopped: ${end.reason}.` : 'The stream stopped.';
    case 'notStarted':
      return `Could not go live: ${end.reason}.`;
    case 'cameraDidNotStart':
      return 'The camera did not start its stream. Check the Wi-Fi network and the address, then try again.';
    case 'cameraNotResponding':
      return 'The camera stopped responding. Hold its power button about 10 seconds to restart it, then go live again.';
    case 'cameraLost':
      return 'The camera disconnected. Its stream may still be running: reconnect and end it.';
  }
}

/** Short (control caption) and long (settings note) reasons a stream cannot start. */
export const ELIGIBILITY_COPY: Record<Exclude<StreamEligibility, 'allowed'>, { short: string; long: string }> = {
  cameraWiFi: {
    short: 'Camera Wi-Fi has no internet',
    long: "This phone is on the camera's own Wi-Fi, which has no internet. To go live, connect the camera over a shared Wi-Fi network or this phone's hotspot.",
  },
  noCamera: { short: 'No camera', long: 'Connect a camera to go live.' },
};

export function destinationProblem(error: StreamDestinationError, preset: StreamServicePreset): string {
  switch (error) {
    case 'notRTMPS':
      return preset.allowsPlainRTMP ? 'Use an rtmps:// or rtmp:// address.' : 'Use the rtmps:// address the service gave you.';
    case 'invalidServerURL':
      return 'The address needs a host and a path, like rtmps://live.example.com/app.';
    case 'emptyKey':
      return 'Paste the stream key.';
    case 'keyLooksLikeURL':
      return 'That looks like an address, not a key. Put the address in Server and the key here.';
  }
}

export const PLAIN_RTMP_WARNING =
  'Not encrypted. rtmp:// sends the picture and the stream key in the clear. Use rtmps:// when the service offers it.';

/** The vertical note (`<w>` is the source height × 9/16, rounded down). */
export function verticalNote(sourceHeight: number): string {
  return `This service takes a vertical picture: a 9:16 centre crop, about ${Math.floor((sourceHeight * 9) / 16)} pixels wide from a ${sourceHeight}p feed.`;
}
