/**
 * How fast the camera link reads the card, and the class that puts the link in.
 *
 * Ported from OpenCine `a6b02f38` (`MediaLinkClass`, `MediaReadSpeedLog`, `MediaLinkSpeedTest`,
 * Apache-2.0, #464) with its tests, and `MediaTransferRate.label`. Classified from bytes per
 * second, so the floors are the one place to tune. Pocket Monitor's cameras read over Wi-Fi; the
 * USB classes are kept for parity.
 */

export type MediaLinkClass = 'usb3' | 'usb2' | 'fastWiFi' | 'typicalWiFi' | 'constrainedWiFi';

export const MEDIA_LINK_CLASSES: readonly MediaLinkClass[] = ['usb3', 'usb2', 'fastWiFi', 'typicalWiFi', 'constrainedWiFi'];
/** USB reads at or above this are USB 3. */
export const USB3_FLOOR = 45_000_000;
/** Wi-Fi reads at or above this are fast (a good 5 GHz link). */
export const FAST_WIFI_FLOOR = 8_000_000;
/** Wi-Fi reads under this are constrained (weak signal, 2.4 GHz airtime or interference). */
export const TYPICAL_WIFI_FLOOR = 3_000_000;

export function classifyMediaLink(bytesPerSecond: number, overUSB: boolean): MediaLinkClass {
  if (overUSB) return bytesPerSecond >= USB3_FLOOR ? 'usb3' : 'usb2';
  if (bytesPerSecond >= FAST_WIFI_FLOOR) return 'fastWiFi';
  return bytesPerSecond >= TYPICAL_WIFI_FLOOR ? 'typicalWiFi' : 'constrainedWiFi';
}

const LINK_LABELS: Record<MediaLinkClass, string> = {
  usb3: 'USB 3',
  usb2: 'USB 2',
  fastWiFi: 'Fast Wi-Fi',
  typicalWiFi: 'Typical Wi-Fi',
  constrainedWiFi: 'Constrained Wi-Fi',
};
export const mediaLinkLabel = (c: MediaLinkClass) => LINK_LABELS[c];

/**
 * `MediaTransferRate.label`: decimal units, KB/s under 1 MB/s, MB/s with one decimal under 10 MB/s,
 * whole MB/s above, integer half-up rounding.
 */
export function transferRateLabel(bytesPerSecond: number): string {
  const rate = Math.max(0, Math.round(bytesPerSecond));
  const kilobytes = Math.floor((rate + 500) / 1000);
  if (kilobytes < 1000) return `${kilobytes} KB/s`;
  const tenths = Math.floor((rate + 50_000) / 100_000);
  if (tenths < 100) return `${Math.floor(tenths / 10)}.${tenths % 10} MB/s`;
  return `${Math.floor((rate + 500_000) / 1_000_000)} MB/s`;
}

/** One link's measured card reads, as the state carries them. */
export interface CardReadSpeed {
  /** Bytes per second of the latest counted read. */
  latest: number;
  /** The fastest counted read since the link (or transport) began. */
  peak: number;
  overUSB: boolean;
}

/** Reads smaller than this measure request latency, not the link. */
export const READ_SPEED_MIN_BYTES = 4_000_000;
/** Reads shorter than this measure a buffer, not the link. */
export const READ_SPEED_MIN_SECONDS = 0.25;

/** A session's measured card reads: the latest, its class and the session peak. */
export class MediaReadSpeedLog {
  latest: number | null = null;
  peak: number | null = null;
  overUSB: boolean | null = null;

  /**
   * Folds one finished read in and returns its bytes per second, or null when the read is too small
   * or short to count. A read over another transport starts the log over.
   */
  record(bytes: number, seconds: number, overUSB: boolean): number | null {
    if (!(bytes >= READ_SPEED_MIN_BYTES) || !Number.isFinite(seconds) || seconds < READ_SPEED_MIN_SECONDS) return null;
    const rate = Math.round(bytes / seconds);
    if (this.overUSB !== overUSB) this.reset();
    this.overUSB = overUSB;
    this.latest = rate;
    this.peak = Math.max(this.peak ?? 0, rate);
    return rate;
  }

  reset(): void {
    this.latest = null;
    this.peak = null;
    this.overUSB = null;
  }

  get linkClass(): MediaLinkClass | null {
    return this.latest != null && this.overUSB != null ? classifyMediaLink(this.latest, this.overUSB) : null;
  }

  get speed(): CardReadSpeed | null {
    return this.latest != null && this.peak != null && this.overUSB != null ? { latest: this.latest, peak: this.peak, overUSB: this.overUSB } : null;
  }
}

/** "40 MB/s · USB 2 · peak 61 MB/s", without the peak while the latest read is the peak. */
export function cardReadSpeedLabel(s: CardReadSpeed | null | undefined): string | null {
  const r = cardReadReadout(s);
  if (!r) return null;
  return r.peak ? `${r.value} · peak ${r.peak}` : r.value;
}

/** The same readout split for a settings row: "40 MB/s · USB 2" and the peak when it is higher. */
export function cardReadReadout(s: CardReadSpeed | null | undefined): { value: string; peak: string | null } | null {
  if (!s) return null;
  const value = `${transferRateLabel(s.latest)} · ${mediaLinkLabel(classifyMediaLink(s.latest, s.overUSB))}`;
  return { value, peak: s.peak > s.latest ? transferRateLabel(s.peak) : null };
}
