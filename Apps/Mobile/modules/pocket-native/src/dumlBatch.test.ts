import { describe, expect, it } from 'vitest';
import { DUML_BATCH_POLICY, type DumlBatch, DumlCoalescer, splitDumlBatch, withDumlBatches } from './dumlBatch';

/** A datagram: when it arrived (ms), and the lengths of the DUML frames it carried. */
type Datagram = { at: number; frames: number[] };

/** Deterministic jitter (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A modelled live session (an estimate, not a capture): every push in its own datagram, which is
 * the worst case for batching. Rates per second: status `0x02/0x80` 30 (the Pocket 3 pushes status
 * at about the video rate), gimbal attitude `0x04/0x05` 30, tracking box `0x02/0x89` 15 (docs:
 * ~15 Hz while tracking), subscription pushes `0x00/0x99` (timecode, meters) 10, and one control
 * reply per second (Selfie Flip GET). Each stream starts at a random phase and arrives ±3 ms late.
 */
function liveTraffic(seconds: number, seed = 7, scale = 1): Datagram[] {
  const random = rng(seed);
  const streams: { hz: number; length: number }[] = [
    { hz: 30 * scale, length: 78 },
    { hz: 30 * scale, length: 63 },
    { hz: 15 * scale, length: 40 },
    { hz: 10 * scale, length: 120 },
    { hz: 1, length: 16 },
  ];
  const out: Datagram[] = [];
  for (const { hz, length } of streams) {
    const phase = random() * (1000 / hz);
    for (let t = phase; t < seconds * 1000; t += 1000 / hz) out.push({ at: t + random() * 3, frames: [length] });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** Drives the coalescer as the native queue does: offers datagrams in order, fires the timer. */
function run(traffic: Datagram[], end: number): { batches: DumlBatch[]; latencies: number[] } {
  const c = new DumlCoalescer();
  const batches: DumlBatch[] = [];
  const arrivals: number[] = [];
  const push = (b: DumlBatch | null) => b && batches.push(b);
  for (const d of traffic) {
    while (c.dueAt != null && c.dueAt <= d.at) push(c.tick(c.dueAt));
    for (const _ of d.frames) arrivals.push(d.at);
    push(c.offer(d.frames, d.at));
  }
  while (c.dueAt != null) push(c.tick(c.dueAt));
  push(c.flush(end));
  const latencies: number[] = [];
  let i = 0;
  for (const b of batches) for (const _ of b.lengths) latencies.push(b.at - arrivals[i++]);
  return { batches, latencies };
}

describe('DUML batching policy', () => {
  it('sends a datagram on a quiet link at once, and coalesces the ones behind it', () => {
    const c = new DumlCoalescer();
    expect(c.offer([10, 12], 100)).toEqual({ lengths: [10, 12], at: 100 });
    expect(c.offer([5], 104)).toBeNull();
    expect(c.dueAt).toBe(116);
    expect(c.offer([6], 110)).toBeNull();
    expect(c.tick(115)).toBeNull();
    expect(c.tick(116)).toEqual({ lengths: [5, 6], at: 116 });
    expect(c.dueAt).toBeNull();
    expect(c.offer([7], 140), 'quiet again: no wait').toEqual({ lengths: [7], at: 140 });
    expect(c.offer([], 141)).toBeNull();
  });

  it('lets a burst go as soon as a batch is full, in order', () => {
    const c = new DumlCoalescer({ intervalMs: 16, maxFrames: 3, maxBytes: 1000 });
    c.offer([1], 0);
    expect(c.offer([2], 1)).toBeNull();
    expect(c.offer([3], 2)).toBeNull();
    expect(c.offer([4], 3)).toEqual({ lengths: [2, 3, 4], at: 3 });
    expect(c.dueAt).toBeNull();
    expect(c.offer([900, 200], 4), 'byte cap').toEqual({ lengths: [900, 200], at: 4 });
  });

  it('flushes everything before a state change or close', () => {
    const c = new DumlCoalescer();
    c.offer([1], 0);
    c.offer([2], 5);
    expect(c.flush(6)).toEqual({ lengths: [2], at: 6 });
    expect(c.flush(7)).toBeNull();
    expect(c.tick(100)).toBeNull();
  });

  it('keeps every frame, in order, within one interval, at no more than ~62 events/s', () => {
    const seconds = 20;
    const traffic = liveTraffic(seconds);
    const frames = traffic.reduce((n, d) => n + d.frames.length, 0);
    const { batches, latencies } = run(traffic, seconds * 1000);
    expect(batches.flatMap((b) => b.lengths)).toEqual(traffic.flatMap((d) => d.frames));
    expect(Math.max(...latencies)).toBeLessThanOrEqual(DUML_BATCH_POLICY.intervalMs + 1e-9);
    const before = frames / seconds;
    const after = batches.length / seconds;
    // ~86 bridge events/s per-frame before; bounded by 1000 / 16 ms after.
    expect(before).toBeGreaterThan(80);
    expect(after).toBeLessThanOrEqual(1000 / DUML_BATCH_POLICY.intervalMs + 1);
    expect(after / before).toBeLessThan(0.7);
    if (process.env.DUML_BATCH_REPORT) {
      const mean = latencies.reduce((s, v) => s + v, 0) / latencies.length;
      console.log(
        `live model: ${before.toFixed(1)} frames/s → ${after.toFixed(1)} events/s ` +
          `(${((1 - after / before) * 100).toFixed(0)}% fewer), added latency mean ${mean.toFixed(1)} ms, ` +
          `max ${Math.max(...latencies).toFixed(1)} ms`,
      );
    }
  });

  it('caps the event rate however fast the camera pushes', () => {
    const seconds = 20;
    const traffic = liveTraffic(seconds, 11, 3);
    const before = traffic.length / seconds;
    const { batches, latencies } = run(traffic, seconds * 1000);
    const after = batches.length / seconds;
    expect(before).toBeGreaterThan(250);
    expect(after).toBeLessThanOrEqual(1000 / DUML_BATCH_POLICY.intervalMs + 1);
    expect(Math.max(...latencies)).toBeLessThanOrEqual(DUML_BATCH_POLICY.intervalMs + 1e-9);
    if (process.env.DUML_BATCH_REPORT) {
      console.log(`3x model: ${before.toFixed(1)} frames/s → ${after.toFixed(1)} events/s (${((1 - after / before) * 100).toFixed(0)}% fewer)`);
    }
  });

  it('turns a media-list burst into a handful of events', () => {
    // 300 chunk frames of ~1 KB in 120 ms, one per datagram.
    const burst: Datagram[] = Array.from({ length: 300 }, (_, i) => ({ at: i * 0.4, frames: [1040] }));
    const { batches } = run(burst, 200);
    expect(batches.flatMap((b) => b.lengths)).toHaveLength(300);
    expect(batches.length).toBeLessThanOrEqual(12);
    if (process.env.DUML_BATCH_REPORT) console.log(`media burst: 300 frames → ${batches.length} events`);
  });
});

describe('DUML batch events in JS', () => {
  it('splits a batch buffer into its frames and stops at a bad length', () => {
    const bytes = Uint8Array.from([0x55, 1, 2, 0x55, 3, 0x55, 4, 5, 6]);
    expect(splitDumlBatch(bytes, [3, 2, 4]).map((f) => Array.from(f))).toEqual([[0x55, 1, 2], [0x55, 3], [0x55, 4, 5, 6]]);
    expect(splitDumlBatch(bytes, [3, 20]).length).toBe(1);
    expect(splitDumlBatch(bytes, [0, 3]).length).toBe(0);
    expect(splitDumlBatch(bytes, [])).toEqual([]);
  });

  it('hands onDuml listeners batched and single frames alike, in order', () => {
    const listeners = new Map<string, ((e: unknown) => void)[]>();
    const module = {
      addListener(event: string, cb: (e: never) => void) {
        const list = listeners.get(event) ?? [];
        list.push(cb as (e: unknown) => void);
        listeners.set(event, list);
        return { remove: () => listeners.set(event, (listeners.get(event) ?? []).filter((f) => f !== cb)) };
      },
    };
    const emit = (event: string, e: unknown) => (listeners.get(event) ?? []).forEach((cb) => cb(e));
    const wrapped = withDumlBatches(module)!;
    const got: number[][] = [];
    const sub = wrapped.addListener('onDuml', ((e: { sessionId: string; bytes: Uint8Array }) => {
      expect(e.sessionId).toBe('s');
      got.push(Array.from(e.bytes));
    }) as never);
    emit('onDuml', { sessionId: 's', bytes: Uint8Array.from([1]) });
    emit('onDumlBatch', { sessionId: 's', bytes: Uint8Array.from([2, 3, 4]), lengths: [1, 2] });
    expect(got).toEqual([[1], [2], [3, 4]]);
    const other = wrapped.addListener('onState', (() => undefined) as never);
    expect(listeners.get('onState')).toHaveLength(1);
    other.remove();
    sub.remove();
    expect(listeners.get('onDuml')).toHaveLength(0);
    expect(listeners.get('onDumlBatch')).toHaveLength(0);
  });

  it('delivers the rest of a batch when a listener throws on one frame', () => {
    let batchListener: ((e: unknown) => void) | null = null;
    const module = {
      addListener(event: string, cb: (e: never) => void) {
        if (event === 'onDumlBatch') batchListener = cb as (e: unknown) => void;
        return { remove() {} };
      },
    };
    const got: number[] = [];
    withDumlBatches(module)!.addListener('onDuml', ((e: { bytes: Uint8Array }) => {
      if (e.bytes[0] === 2) throw new Error('bad frame');
      got.push(e.bytes[0]);
    }) as never);
    expect(() => batchListener!({ sessionId: 's', bytes: Uint8Array.from([1, 2, 3]), lengths: [1, 1, 1] })).toThrow('bad frame');
    expect(got).toEqual([1, 3]);
  });
});
