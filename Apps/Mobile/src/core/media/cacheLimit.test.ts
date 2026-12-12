import { describe, expect, it } from 'vitest';
import { MEDIA_CACHE_LIMITS_GB, type MediaCacheEntry, mediaCacheLimitBytes, mediaCacheLimitGb, mediaCacheLimitLabel, mediaCacheVictims } from './cacheLimit';

/** OpenCine `737342c5` `MediaCacheLimitTests`. */
const entry = (key: string, bytes: number, at: number, isProtected = false): MediaCacheEntry<string> => ({ key, bytes, lastUsedMs: at, isProtected });

describe('media cache limit', () => {
  it('offers 20 to 50 GB with 40 as the default', () => {
    expect([...MEDIA_CACHE_LIMITS_GB]).toEqual([20, 30, 40, 50]);
    expect(mediaCacheLimitGb(undefined)).toBe(40);
    expect(mediaCacheLimitBytes(40)).toBe(40_000_000_000);
    expect(mediaCacheLimitLabel(40)).toBe('40 GB');
  });

  it('a stored value reads back as an offered choice or the default', () => {
    expect(mediaCacheLimitGb(20)).toBe(20);
    expect(mediaCacheLimitGb(50)).toBe(50);
    expect(mediaCacheLimitGb(null)).toBe(40);
    expect(mediaCacheLimitGb(0)).toBe(40);
    expect(mediaCacheLimitGb(35)).toBe(40);
  });

  it('under the limit nothing is evicted', () => {
    expect(mediaCacheVictims([entry('a', 400, 1), entry('b', 600, 2)], 1000)).toEqual([]);
  });

  it('evicts the least recently used files until the cache fits', () => {
    const entries = [entry('newest', 500, 30), entry('oldest', 300, 10), entry('middle', 400, 20)];
    expect(mediaCacheVictims(entries, 600)).toEqual(['oldest', 'middle']);
    expect(mediaCacheVictims(entries, 900)).toEqual(['oldest']);
  });

  it('protected files count but are never evicted', () => {
    const entries = [entry('playing', 800, 1, true), entry('old', 300, 2), entry('recent', 300, 3)];
    expect(mediaCacheVictims(entries, 1100)).toEqual(['old']);
    expect(mediaCacheVictims(entries, 500)).toEqual(['old', 'recent']);
  });

  it('equal ages leave in the given order', () => {
    const entries = [entry('first', 100, 5), entry('second', 100, 5), entry('third', 100, 5)];
    expect(mediaCacheVictims(entries, 100)).toEqual(['first', 'second']);
  });
});
