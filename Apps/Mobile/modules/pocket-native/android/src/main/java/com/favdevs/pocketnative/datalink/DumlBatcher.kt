package com.favdevs.pocketnative.datalink

import java.io.ByteArrayOutputStream
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/**
 * Coalesces inbound DUML frames into `onDumlBatch` events so JS is not woken once per frame.
 *
 * The policy is `src/dumlBatch.ts` `DumlCoalescer`, which is where it is tested; keep the two line
 * for line:
 * - a datagram's frames are offered together and stay in arrival order; nothing is dropped;
 * - at most one batch per [INTERVAL_NS]: a datagram after a quiet interval goes at once, one sooner
 *   waits for the interval to end (worst added latency 16 ms);
 * - a batch at [MAX_FRAMES] or [MAX_BYTES] goes at once;
 * - [flush] before a state event and on close.
 *
 * Threading: [offer] runs on the receive thread, [flush] on whichever thread changes state, and the
 * scheduled flush on [timer]. Every entry point is synchronized and emits under the lock, so
 * batches leave in arrival order.
 */
internal class DumlBatcher(
  private val timer: ScheduledExecutorService,
  private val now: () -> Long = System::nanoTime,
  private val emit: (ByteArray, IntArray) -> Unit,
) {
  private val bytes = ByteArrayOutputStream(4096)
  private val lengths = ArrayList<Int>(16)
  private var flushedOnce = false
  private var lastFlushAt = 0L
  private var scheduled: ScheduledFuture<*>? = null

  /** One datagram's frames, in arrival order. */
  @Synchronized
  fun offer(frames: List<ByteArray>) {
    if (frames.isEmpty()) return
    for (frame in frames) {
      bytes.write(frame, 0, frame.size)
      lengths.add(frame.size)
    }
    if (lengths.size >= MAX_FRAMES || bytes.size() >= MAX_BYTES) return flush()
    if (scheduled != null) return
    val t = now()
    if (!flushedOnce || t - lastFlushAt >= INTERVAL_NS) return flush()
    // A timer that is already shut down (session closing) cannot hold frames back.
    scheduled = runCatching {
      timer.schedule({ flush() }, lastFlushAt + INTERVAL_NS - t, TimeUnit.NANOSECONDS)
    }.getOrNull()
    if (scheduled == null) flush()
  }

  /** Everything pending, now. */
  @Synchronized
  fun flush() {
    scheduled?.cancel(false)
    scheduled = null
    if (lengths.isEmpty()) return
    val out = bytes.toByteArray()
    val sizes = lengths.toIntArray()
    bytes.reset()
    lengths.clear()
    flushedOnce = true
    lastFlushAt = now()
    emit(out, sizes)
  }

  companion object {
    const val INTERVAL_NS = 16_000_000L
    const val MAX_FRAMES = 64
    const val MAX_BYTES = 64 * 1024
  }
}
