/**
 * The fixed encoder settings of a phone stream, the Quality choices and when a stream may start.
 * Port of OpenCine `OpenCineStreaming/StreamOutputFormat.swift` (Apache-2.0, 2026-11-18/21).
 */
import type { StreamServicePreset } from './presets';

/** What the camera feed really delivers. `frameRate` is null when the source does not say. */
export interface StreamSourceFormat {
  width: number;
  height: number;
  frameRate: number | null;
}

/** The encoder settings of one stream, fixed from go-live to stop. */
export interface StreamOutputFormat {
  width: number;
  height: number;
  frameRate: number;
  videoBitrateBps: number;
  keyframeIntervalSeconds: number;
  audioBitrateBps: number;
  audioSampleRate: number;
  audioChannels: number;
}

/**
 * The operator's Quality choice for a phone stream. Stored values, so they never change.
 * - `cameraFeed`: the camera picture at its own size; the stream never pretends to more.
 * - `upscaled1080p`: the camera picture scaled up to 1080p, named as upscaled wherever shown.
 */
export type StreamQualityChoice = 'cameraFeed' | 'upscaled1080p';

/** The choices that apply to a source: the upscaled output only below 1080 lines. */
export function offeredQualities(source: StreamSourceFormat | null): StreamQualityChoice[] {
  if (!source || Math.min(source.width, source.height) >= 1080) return ['cameraFeed'];
  return ['cameraFeed', 'upscaled1080p'];
}

/** The remembered choice while it is offered, else the camera feed. */
export function effectiveQuality(choice: StreamQualityChoice, source: StreamSourceFormat | null): StreamQualityChoice {
  return offeredQualities(source).includes(choice) ? choice : 'cameraFeed';
}

/**
 * The output for a stream, set at go-live. The camera feed choice matches the source (1080p only
 * from a real 1080p source); the upscaled choice takes 1080p from any source. The source sets the
 * frame rate, the preset caps the bitrate and sets the shape.
 */
export function resolveOutput(source: StreamSourceFormat, preset: StreamServicePreset, choice: StreamQualityChoice = 'cameraFeed'): StreamOutputFormat {
  const lines = Math.min(source.width, source.height);
  let width: number;
  let height: number;
  let bitrate: number;
  if (lines >= 1080 || choice !== 'cameraFeed') {
    [width, height, bitrate] = [1920, 1080, 6_000_000];
  } else if (lines >= 720) {
    [width, height, bitrate] = [1280, 720, 3_000_000];
  } else {
    height = Math.max(2, Math.floor(lines / 2) * 2);
    width = Math.round((height * 16) / 9 / 2) * 2;
    bitrate = 2_000_000;
  }
  if (preset.maxVideoBitrateBps != null) bitrate = Math.min(bitrate, preset.maxVideoBitrateBps);
  if (preset.aspect === 'portrait9x16') [width, height] = [height, width];
  return {
    width,
    height,
    frameRate: source.frameRate ?? 30,
    videoBitrateBps: bitrate,
    keyframeIntervalSeconds: 2,
    audioBitrateBps: 160_000,
    audioSampleRate: 48_000,
    audioChannels: 2,
  };
}

/**
 * Whether a stream may start on the way this phone reaches the camera (upstream
 * `StreamConnectionRoute`, `LiveStreamEligibility`): a shared Wi-Fi network or the phone's hotspot
 * leave the phone (and the camera) a way to the internet; the camera's own Wi-Fi has none.
 */
export type StreamEligibility = 'allowed' | 'cameraWiFi' | 'noCamera';

export function streamEligibility(transport: string | null | undefined, live: boolean): StreamEligibility {
  if (!live) return 'noCamera';
  switch (transport) {
    case 'station':
    case 'hotspot':
    case 'demo':
      return 'allowed';
    case 'softap':
      return 'cameraWiFi';
    default:
      return 'noCamera';
  }
}
