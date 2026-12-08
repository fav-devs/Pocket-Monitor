/**
 * Streaming services: where each ingests, what it accepts and where the operator finds a key.
 * Port of OpenCine `OpenCineStreaming/StreamServicePreset.swift` (Apache-2.0; sources and dates in
 * upstream `docs/streaming/services.md`, 2026-11-18). Service names are table content, never a
 * branch condition.
 */
export type StreamAspect = 'landscape16x9' | 'portrait9x16';

export interface StreamServicePreset {
  id: string;
  name: string;
  /** The fixed ingest address, or null when the operator enters it. */
  serverURL: string | null;
  requiresServerEntry: boolean;
  /** The most the service accepts, or null for no stated cap. */
  maxVideoBitrateBps: number | null;
  aspect: StreamAspect;
  /** One plain sentence on where to find the stream key. */
  keyHint: string;
  /** The entered server may be plain `rtmp://`. Only the Custom server allows it. */
  allowsPlainRTMP: boolean;
}

export const STREAM_PRESETS: readonly StreamServicePreset[] = [
  {
    id: 'twitch',
    name: 'Twitch',
    serverURL: 'rtmps://ingest.global-contribute.live-video.net/app',
    requiresServerEntry: false,
    maxVideoBitrateBps: 6_000_000,
    aspect: 'landscape16x9',
    keyHint: 'In Twitch, open Creator Dashboard, Settings, Stream, and copy the Primary Stream key.',
    allowsPlainRTMP: false,
  },
  {
    id: 'youtube',
    name: 'YouTube',
    serverURL: 'rtmps://a.rtmps.youtube.com/live2',
    requiresServerEntry: false,
    maxVideoBitrateBps: null,
    aspect: 'landscape16x9',
    keyHint: 'In YouTube Studio, choose Create, Go live, then the Stream tab, and copy the stream key.',
    allowsPlainRTMP: false,
  },
  {
    id: 'facebook',
    name: 'Facebook',
    serverURL: 'rtmps://rtmp-api.facebook.com:443/rtmp/',
    requiresServerEntry: false,
    maxVideoBitrateBps: 6_000_000,
    aspect: 'landscape16x9',
    keyHint: 'In Facebook Live Producer, choose Streaming software and copy the stream key.',
    allowsPlainRTMP: false,
  },
  {
    id: 'instagram',
    name: 'Instagram',
    serverURL: null,
    requiresServerEntry: true,
    maxVideoBitrateBps: 6_000_000,
    aspect: 'portrait9x16',
    keyHint: 'On instagram.com, choose Create, then Live, and copy both the stream URL and the stream key; they change every time.',
    allowsPlainRTMP: false,
  },
];

export const CUSTOM_STREAM_PRESET: StreamServicePreset = {
  id: 'custom',
  name: 'Custom server',
  serverURL: null,
  requiresServerEntry: true,
  maxVideoBitrateBps: null,
  aspect: 'landscape16x9',
  keyHint:
    'Your streaming service shows the server address and stream key together; paste both. For TikTok LIVE, copy the server URL and stream key TikTok shows for streaming software.',
  allowsPlainRTMP: true,
};

/** The picker's order: the services, then Custom server. */
export const STREAM_SERVICES: readonly StreamServicePreset[] = [...STREAM_PRESETS, CUSTOM_STREAM_PRESET];

export function streamService(id: string | null | undefined): StreamServicePreset {
  return STREAM_SERVICES.find((p) => p.id === id) ?? STREAM_PRESETS[1];
}
