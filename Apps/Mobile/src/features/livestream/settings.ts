import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { StreamQualityChoice } from '@/core/streaming/output';
import { CAMERA_STREAM_DEFAULT_KBPS } from '@/core/streaming/cameraPublish';
import { persistStorage } from '@/state/storage';

/**
 * Live stream choices that are not secret (Settings → Sharing → Live stream). The stream key and an
 * entered server live in secure storage (`keyStore.ts`), never here. Additive only.
 *
 * - `source`: `phone` encodes the monitor picture on this phone and publishes it; `camera` asks the
 *   camera to publish its own 1080p stream.
 */
export type LiveStreamSource = 'phone' | 'camera';

export interface LiveStreamSettingsValues {
  source: LiveStreamSource;
  serviceId: string;
  /** This phone: the Quality choice. */
  quality: StreamQualityChoice;
  /** This phone: send the microphone with the picture. */
  microphone: boolean;
  /** Camera: frame rate, bitrate (kbps) and codec it publishes at. */
  cameraFrameRate: number;
  cameraBitrateKbps: number;
  cameraCodec: 'h264' | 'hevc';
  /** The Go live control on the monitor. */
  showOnMonitor: boolean;
}

export const defaultLiveStreamSettings: LiveStreamSettingsValues = {
  source: 'phone',
  serviceId: 'youtube',
  quality: 'cameraFeed',
  microphone: true,
  cameraFrameRate: 30,
  cameraBitrateKbps: CAMERA_STREAM_DEFAULT_KBPS,
  // H.264 reaches every service; HEVC needs one that takes Enhanced RTMP.
  cameraCodec: 'h264',
  showOnMonitor: true,
};

interface LiveStreamSettingsStore extends LiveStreamSettingsValues {
  set: <K extends keyof LiveStreamSettingsValues>(key: K, value: LiveStreamSettingsValues[K]) => void;
}

export const useLiveStreamSettings = create<LiveStreamSettingsStore>()(
  persist(
    (set) => ({
      ...defaultLiveStreamSettings,
      set: (key, value) => set({ [key]: value } as Partial<LiveStreamSettingsValues>),
    }),
    { name: 'pm.liveStream.v1', storage: persistStorage },
  ),
);
