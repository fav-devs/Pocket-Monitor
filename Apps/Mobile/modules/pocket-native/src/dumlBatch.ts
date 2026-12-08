/**
 * DUML frame batching between the native datalink and JS.
 *
 * Each inbound DUML frame used to cross the bridge as its own `onDuml` event: a live Pocket pushes
 * status, attitude, tracking boxes and meters many times a second, and every event is a separate
 * hop onto the JS thread. In the spirit of OpenCine `4503d2dd` (one main-actor hop drains the
 * status backlog in arrival order), the native sessions now coalesce frames into `onDumlBatch`
 * events: one buffer with the frames back to back, and their lengths.
 *
 * The policy, identical in Swift (`ios/Datalink/PocketDumlBatcher.swift`) and Kotlin
 * (`datalink/DumlBatcher.kt`), and modelled here by `DumlCoalescer` so it is tested in one place:
 *
 * - Frames of one datagram always travel together, in arrival order. Nothing is ever dropped or
 *   reordered, so control replies, SET ACKs and media chunks arrive exactly as before.
 * - At most one batch per `intervalMs` (16 ms, about one display frame). A datagram arriving after
 *   a quiet interval is sent at once (no added latency on an idle link); one arriving sooner waits
 *   for the interval to end, so the worst added latency is `intervalMs`.
 * - A batch that reaches `maxFrames` or `maxBytes` (a media list burst) goes at once.
 * - Pending frames are flushed before any `onState` event and on close, so a frame never arrives
 *   after the state change that followed it.
 *
 * JS stays compatible with single events: `withDumlBatches` hands every listener of `onDuml` the
 * frames of `onDumlBatch` one by one, and an older native build that still emits `onDuml` works
 * unchanged.
 */

export const DUML_BATCH_POLICY = {
  /** At most one batch per this many ms (≈ one 60 Hz display frame). */
  intervalMs: 16,
  /** A batch with this many frames goes at once. */
  maxFrames: 64,
  /** A batch with this many bytes goes at once. */
  maxBytes: 64 * 1024,
} as const;

export interface DumlBatchPolicy {
  intervalMs: number;
  maxFrames: number;
  maxBytes: number;
}

/** One flushed batch: frame lengths in arrival order, and when it went. */
export interface DumlBatch {
  lengths: number[];
  at: number;
}

/**
 * The native batching policy as a pure state machine on an injected clock (ms). The native
 * implementations follow it line for line; `offer` and `tick` return the batches due.
 */
export class DumlCoalescer {
  private pending: number[] = [];
  private pendingBytes = 0;
  private lastFlushAt = Number.NEGATIVE_INFINITY;
  /** When the scheduled flush is due; null when none is scheduled. */
  dueAt: number | null = null;

  constructor(private readonly policy: DumlBatchPolicy = DUML_BATCH_POLICY) {}

  /** One datagram's frames (their lengths) at `now`. Returns the batch sent at once, if any. */
  offer(frameLengths: readonly number[], now: number): DumlBatch | null {
    if (frameLengths.length === 0) return null;
    for (const n of frameLengths) {
      this.pending.push(n);
      this.pendingBytes += n;
    }
    if (this.pending.length >= this.policy.maxFrames || this.pendingBytes >= this.policy.maxBytes) return this.flush(now);
    if (this.dueAt != null) return null;
    if (now - this.lastFlushAt >= this.policy.intervalMs) return this.flush(now);
    this.dueAt = this.lastFlushAt + this.policy.intervalMs;
    return null;
  }

  /** The scheduled flush, when it is due. */
  tick(now: number): DumlBatch | null {
    if (this.dueAt == null || now < this.dueAt) return null;
    return this.flush(now);
  }

  /** Everything pending, now (before a state event, on close). */
  flush(now: number): DumlBatch | null {
    this.dueAt = null;
    if (this.pending.length === 0) return null;
    const batch = { lengths: this.pending, at: now };
    this.pending = [];
    this.pendingBytes = 0;
    this.lastFlushAt = now;
    return batch;
  }
}

/**
 * The frames of one `onDumlBatch` event, as views into its buffer. A malformed batch (lengths that
 * do not add up to the buffer) yields the frames that fit and stops: a DUML frame is self-checked
 * (CRC) further up, so a short read is refused there rather than guessed at here.
 */
export function splitDumlBatch(bytes: Uint8Array, lengths: readonly number[]): Uint8Array[] {
  const frames: Uint8Array[] = [];
  let offset = 0;
  for (const raw of lengths) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n <= 0 || offset + n > bytes.length) break;
    frames.push(bytes.subarray(offset, offset + n));
    offset += n;
  }
  return frames;
}

type Subscription = { remove(): void };
type BatchEvent = { sessionId: string; bytes: Uint8Array; lengths: readonly number[] };
type FrameEvent = { sessionId: string; bytes: Uint8Array };
type Emitter = { addListener(event: string, cb: (e: never) => void): Subscription };

/**
 * Wraps a datalink module so an `onDuml` listener also receives every frame of `onDumlBatch`, one
 * call per frame in order. Listeners of other events are untouched. `bytes` must already be
 * normalized to `Uint8Array` (see `withByteEvents`).
 */
export function withDumlBatches<T extends Emitter>(module: T | null): T | null {
  if (!module) return null;
  const addListener = module.addListener.bind(module);
  const wrapped = Object.create(module) as T;
  wrapped.addListener = ((event: string, cb: (e: FrameEvent) => void) => {
    if (event !== 'onDuml') return addListener(event, cb as (e: never) => void);
    const single = addListener('onDuml', cb as (e: never) => void);
    const batch = addListener('onDumlBatch', ((e: BatchEvent) => {
      // A listener that throws on one frame must not cost the frames behind it.
      let failure: unknown = null;
      for (const bytes of splitDumlBatch(e.bytes, e.lengths ?? [])) {
        try {
          cb({ sessionId: e.sessionId, bytes });
        } catch (error) {
          failure ??= error;
        }
      }
      if (failure != null) throw failure;
    }) as (e: never) => void);
    return {
      remove() {
        single.remove();
        batch.remove();
      },
    };
  }) as T['addListener'];
  return wrapped;
}
