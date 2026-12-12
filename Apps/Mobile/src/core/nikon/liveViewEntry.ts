/**
 * Live-view entry in the Nikon MTP spec's order, live-view tuning per transport, and the event
 * poll cadence while frames run. Pure.
 *
 * Ported from OpenCine `Sources/OpenCineNikon/NikonLiveViewEntry.swift`, `LiveViewPollPacing.swift`
 * and `LiveViewQualityBias` (Apache-2.0, 7a9da008, bd925ca8). Order per the Nikon MTP spec (ZR,
 * Z9, Z6): StartLiveView only while LiveViewProhibitionCondition (0xD1A4) reads 0 (a capture still
 * being processed is read again for about 2 s); DeviceReady polled only while it answers
 * Device_Busy; MovieRecProhibitionCondition read once after live view runs.
 */
import { PtpResponse } from './ptp';

export type LiveViewProhibitionReason = 'sequenceError' | 'batteryExhausted' | 'shootingInProgress' | 'temperature' | 'lensOrMountAdapter' | 'unlisted';

const BITS: [number, LiveViewProhibitionReason][] = [
  [2, 'sequenceError'],
  [8, 'batteryExhausted'],
  [15, 'shootingInProgress'],
  [17, 'temperature'],
  [28, 'lensOrMountAdapter'],
];
const DOCUMENTED = BITS.reduce((m, [bit]) => (m | (1 << bit)) >>> 0, 0);

export function liveViewProhibitionReasons(raw: number): LiveViewProhibitionReason[] {
  const found = BITS.filter(([bit]) => ((raw >>> bit) & 1) === 1).map(([, r]) => r);
  if ((raw & ~DOCUMENTED) >>> 0) found.push('unlisted');
  return found;
}

const clearsByItself = (raw: number) => {
  const r = liveViewProhibitionReasons(raw);
  return r.length === 1 && r[0] === 'shootingInProgress';
};

export function liveViewProhibitionMessage(raw: number): string {
  const reasons = liveViewProhibitionReasons(raw);
  const order: LiveViewProhibitionReason[] = ['batteryExhausted', 'temperature', 'lensOrMountAdapter', 'shootingInProgress', 'sequenceError', 'unlisted'];
  switch (order.find((r) => reasons.includes(r)) ?? 'unlisted') {
    case 'batteryExhausted':
      return 'The camera battery is exhausted. Charge or replace it to start live view.';
    case 'temperature':
      return 'The camera is too warm to start live view. Let it cool down, then try again.';
    case 'lensOrMountAdapter':
      return 'The camera reports a lens or mount adapter problem. Check the lens, then try again.';
    case 'shootingInProgress':
      return 'The camera is still finishing a capture. Try live view again in a moment.';
    default:
      return 'The camera does not allow live view in its current state.';
  }
}

export const LIVE_VIEW_READINESS_POLLS = 40;
export const LIVE_VIEW_READINESS_INTERVAL_MS = 50;
export const LIVE_VIEW_PROHIBITION_READS = 40;
export const LIVE_VIEW_PROHIBITION_INTERVAL_MS = 50;

/** null (unsupported or failed read) never blocks live view. */
export function liveViewGate(raw: number | null, read: number): 'start' | 'wait' | 'refuse' {
  if (raw == null || raw === 0) return 'start';
  if (clearsByItself(raw) && read < LIVE_VIEW_PROHIBITION_READS) return 'wait';
  return 'refuse';
}

export function liveViewReadiness(response: number): 'ready' | 'keepPolling' | 'refused' {
  if (response === PtpResponse.ok) return 'ready';
  if (response === PtpResponse.deviceBusy) return 'keepPolling';
  return 'refused';
}

// Tuning per transport -----------------------------------------------------------------------

export type LiveViewQualityBias = 'latency' | 'balanced' | 'detail';
export type LiveViewPath = 'accessPoint' | 'usb' | 'network';

/** The camera's own access point runs Fast, a cable Quality, everything else the seed (Balanced). */
export function liveViewBias(path: LiveViewPath, seed: LiveViewQualityBias = 'balanced'): LiveViewQualityBias {
  return path === 'accessPoint' ? 'latency' : path === 'usb' ? 'detail' : seed;
}

/** LiveViewImageCompression (0xD1BC): 0 Basic size priority, 3 Normal quality priority, 5 Fine quality priority. */
export const LIVE_VIEW_COMPRESSION: Record<LiveViewQualityBias, number> = { latency: 0, balanced: 3, detail: 5 };

/** The Z 50 takes only 0, 2 and 4 (Nikon MTP spec (Z50)): a refused quality byte steps to the same grade's size byte. */
export const compressionFallback = (byte: number): number | null => (byte === 1 || byte === 3 || byte === 5 ? byte - 1 : null);

// Event poll cadence -------------------------------------------------------------------------

export const BASE_EVENT_POLL_STRIDE = 4;

/** How many frames between event polls: slower polls relative to frames poll less often. */
export function eventPollStride(roundTripMs: number | null, framePeriodMs: number): number {
  if (roundTripMs == null || !(framePeriodMs > 0)) return BASE_EVENT_POLL_STRIDE;
  const ratio = roundTripMs / framePeriodMs;
  return BASE_EVENT_POLL_STRIDE * (ratio < 0.5 ? 1 : ratio < 1 ? 2 : ratio < 2 ? 3 : 5);
}

/** The poll's round trip (EWMA 0.25) against the gap between delivered frames. */
export class EventPollCadence {
  static readonly smoothing = 0.25;
  static readonly longestFramePeriodSampleMs = 500;
  roundTripMs: number | null = null;
  private measuredFrameMs: number | null = null;
  private lastFrameAt: number | null = null;
  private pollSinceLastFrame = false;
  private framesSincePoll = 0;

  constructor(readonly configuredFramePeriodMs: number) {}

  get framePeriodMs() {
    return this.measuredFrameMs ?? this.configuredFramePeriodMs;
  }

  get stride() {
    return eventPollStride(this.roundTripMs, this.framePeriodMs);
  }

  /** True when this frame is the one after which to poll events. */
  frameDelivered(nowMs: number): boolean {
    if (this.lastFrameAt != null && !this.pollSinceLastFrame) {
      const interval = nowMs - this.lastFrameAt;
      if (interval > 0 && interval <= EventPollCadence.longestFramePeriodSampleMs) this.measuredFrameMs = smooth(this.measuredFrameMs, interval);
    }
    this.lastFrameAt = nowMs;
    this.pollSinceLastFrame = false;
    this.framesSincePoll++;
    if (this.framesSincePoll < this.stride) return false;
    this.framesSincePoll = 0;
    return true;
  }

  pollCompleted(roundTripMs: number) {
    if (!Number.isFinite(roundTripMs) || roundTripMs < 0) return;
    this.roundTripMs = smooth(this.roundTripMs, roundTripMs);
    this.pollSinceLastFrame = true;
  }
}

const smooth = (prev: number | null, sample: number) => (prev == null ? sample : prev + EventPollCadence.smoothing * (sample - prev));
