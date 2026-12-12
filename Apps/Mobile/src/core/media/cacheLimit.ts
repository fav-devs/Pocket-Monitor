/**
 * The operator's cap on this device's camera-media cache (thumbnails, playback proxies), with
 * oldest-first eviction. Without one, a multi-day shoot can fill the phone.
 *
 * Ported from OpenCine `737342c5` (`MediaCacheLimit`, `MediaCacheEviction`, Apache-2.0) with its
 * tests. Decimal gigabytes, as phone storage is sold.
 */

/** The offered limits, smallest first. */
export const MEDIA_CACHE_LIMITS_GB = [20, 30, 40, 50] as const;
export type MediaCacheLimitGb = (typeof MEDIA_CACHE_LIMITS_GB)[number];
/** The limit before the operator picks one. */
export const MEDIA_CACHE_LIMIT_STANDARD_GB: MediaCacheLimitGb = 40;

/** A stored choice read back: a missing or unknown value is the default, never a smaller cache. */
export function mediaCacheLimitGb(stored: number | null | undefined): MediaCacheLimitGb {
  return MEDIA_CACHE_LIMITS_GB.find((gb) => gb === stored) ?? MEDIA_CACHE_LIMIT_STANDARD_GB;
}

export const mediaCacheLimitBytes = (gb: number) => mediaCacheLimitGb(gb) * 1_000_000_000;
export const mediaCacheLimitLabel = (gb: number) => `${mediaCacheLimitGb(gb)} GB`;

/** One cached file as the eviction policy sees it. */
export interface MediaCacheEntry<K> {
  key: K;
  bytes: number;
  /** When the file was last written or opened, ms since 1970. Oldest goes first. */
  lastUsedMs: number;
  /** In use (playing, still downloading): counted, never evicted. */
  isProtected?: boolean;
}

/**
 * The files to remove, least recently used first, until the cache fits `limitBytes`. Protected
 * files count toward the total but are never chosen. Equal ages leave in the given order.
 */
export function mediaCacheVictims<K>(entries: readonly MediaCacheEntry<K>[], limitBytes: number): K[] {
  let total = entries.reduce((sum, e) => sum + Math.max(0, e.bytes), 0);
  if (total <= limitBytes) return [];
  const candidates = entries
    .map((e, i) => ({ e, i }))
    .filter(({ e }) => !e.isProtected)
    .sort((a, b) => a.e.lastUsedMs - b.e.lastUsedMs || a.i - b.i);
  const chosen: K[] = [];
  for (const { e } of candidates) {
    if (total <= limitBytes) break;
    chosen.push(e.key);
    total -= Math.min(total, Math.max(0, e.bytes));
  }
  return chosen;
}
