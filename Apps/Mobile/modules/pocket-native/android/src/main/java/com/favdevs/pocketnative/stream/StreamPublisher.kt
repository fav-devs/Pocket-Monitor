package com.favdevs.pocketnative.stream

import android.util.Log
import com.favdevs.pocketnative.video.PocketVideoSessionHub
import java.security.SecureRandom
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/**
 * One live stream from the phone: drives [StreamRun] with a [StreamConnection], the picture
 * ([StreamVideo]) and the microphone ([StreamAudio]), on one serial thread (OpenCine
 * `StreamPublisher`, Apache-2.0, adapted). It sends no camera command and touches no monitor state,
 * so a stream failure stays inside the stream. The key goes to the engine and nowhere else; no log
 * line here carries it.
 */
internal class StreamPublisher(private val options: Options, private val onStatus: (Map<String, Any?>) -> Unit) {
  class Options(
    val sessionId: String,
    val target: StreamTarget,
    val width: Int,
    val height: Int,
    val frameRate: Double,
    val videoBitrateBps: Int,
    val keyframeIntervalSeconds: Int,
    val audio: Boolean,
    val audioBitrateBps: Int,
    val audioSampleRate: Int,
    val audioChannels: Int,
    val crop: Boolean,
  )

  private val executor = Executors.newSingleThreadScheduledExecutor { Thread(it, "pocket.stream").apply { isDaemon = true } }
  private val random = SecureRandom()
  // Confined to the executor.
  private var run: StreamRun? = null
  private var connection: StreamConnection? = null
  private var generation = 0
  private var video: StreamVideo? = null
  private var audio: StreamAudio? = null
  private var tick: ScheduledFuture<*>? = null
  private val wakes = mutableListOf<ScheduledFuture<*>>()
  private var finished = false
  private var session: com.favdevs.pocketnative.video.PocketVideoSession? = null

  /** Starts the encoders, then connects. Throws (operator text) when the picture or sound cannot start. */
  fun start() {
    val start = System.nanoTime()
    val picture = PocketVideoSessionHub.acquire(options.sessionId)
    session = picture
    try {
      val v = StreamVideo(
        picture, options.width, options.height, options.frameRate, options.videoBitrateBps, options.keyframeIntervalSeconds,
        options.crop, start,
        output = { packet -> post { publish(packet) } },
        failed = { reason -> post { fail(reason) } },
      )
      video = v
      v.start()
      if (options.audio) {
        val a = StreamAudio(options.audioSampleRate, options.audioChannels, options.audioBitrateBps, start) { packet -> post { publish(packet) } }
        audio = a
        a.start()
      }
    } catch (e: Exception) {
      Log.w(TAG, "stream encoders did not start: ${e.javaClass.simpleName}")
      release()
      throw IllegalStateException(e.message?.let { redactKey(it, options.target.streamKey) } ?: "the encoder did not start")
    }
    post {
      val r = StreamRun(options.target, options.videoBitrateBps, System.nanoTime(), random = { n -> ByteArray(n).also(random::nextBytes) })
      run = r
      apply(r.start())
    }
    tick = runCatching {
      executor.scheduleWithFixedDelay({ run?.let { apply(it.tick(System.nanoTime())) } }, 1, 1, TimeUnit.SECONDS)
    }.getOrNull()
  }

  /** Ends politely. Safe at any time and more than once. */
  fun stop() = post {
    val r = run
    if (r == null) release() else apply(r.stop())
  }

  private fun post(task: () -> Unit) {
    runCatching {
      executor.execute {
        try {
          task()
        } catch (t: Throwable) {
          Log.e(TAG, "stream task failed: ${t.javaClass.simpleName}")
        }
      }
    }
  }

  private fun publish(packet: StreamPacket) {
    val r = run ?: return
    apply(r.publish(packet, System.nanoTime()))
  }

  private fun fail(reason: String) {
    val r = run ?: return
    apply(r.fail(reason))
  }

  private fun handle(event: ConnectionEvent, from: Int) {
    val r = run ?: return
    if (from != generation) return
    val now = System.nanoTime()
    when (event) {
      ConnectionEvent.Opened -> apply(r.connected())
      is ConnectionEvent.Received -> apply(r.received(event.bytes, now))
      is ConnectionEvent.Wrote -> apply(r.wrote(event.count, now))
      ConnectionEvent.Lost -> {
        connection = null
        apply(r.connectionLost(now))
      }
    }
  }

  private var lastSent: Map<String, Any?>? = null
  private var lastEmitNs = 0L

  private fun apply(actions: List<RunAction>) {
    if (finished) return
    val r = run ?: return
    for (action in actions) {
      when (action) {
        RunAction.Connect -> {
          connection?.close()
          generation += 1
          val from = generation
          val opened = StreamConnection(options.target.host, options.target.port, options.target.encrypted)
          connection = opened
          opened.open { event -> post { handle(event, from) } }
        }
        is RunAction.Write -> connection?.write(action.bytes)
        RunAction.Disconnect -> {
          generation += 1
          connection?.close()
          connection = null
        }
        is RunAction.SetVideoBitrate -> video?.setBitrate(action.bps)
        RunAction.RequestKeyframe -> video?.requestKeyframe()
        is RunAction.Wake -> runCatching {
          wakes += executor.schedule({ run?.let { apply(it.tick(System.nanoTime())) } }, (action.at - System.nanoTime()).coerceAtLeast(0), TimeUnit.NANOSECONDS)
        }
      }
    }
    emit(r)
    if (r.ended) release()
  }

  /** Every phase change at once; otherwise about once a second. */
  private fun emit(r: StreamRun) {
    val now = System.nanoTime()
    val phase = when (r.phase) {
      RunPhase.Connecting -> "connecting"
      RunPhase.Live -> "live"
      is RunPhase.Reconnecting -> "reconnecting"
      is RunPhase.Ended -> "ended"
    }
    val ended = r.phase as? RunPhase.Ended
    val status = mapOf(
      "phase" to phase,
      "attempt" to ((r.phase as? RunPhase.Reconnecting)?.attempt ?: 0),
      "end" to ended?.end,
      "reason" to ended?.reason?.let { redactKey(it, options.target.streamKey) },
      "wasLive" to (r.liveSince != null),
      "liveSeconds" to (r.liveSince?.let { ((now - it) / 1_000_000_000L).toInt() } ?: 0),
      "sentBitrateBps" to r.sentBitrateBps,
      "videoBitrateBps" to r.videoBitrateBps,
      "droppedVideoGroups" to r.droppedVideoGroups,
      "droppedAudioPackets" to r.droppedAudioPackets,
      "health" to r.health.wire,
    )
    val phaseChanged = lastSent?.get("phase") != phase || lastSent?.get("attempt") != status["attempt"]
    if (!phaseChanged && now - lastEmitNs < 900_000_000L) return
    lastSent = status
    lastEmitNs = now
    onStatus(status)
  }

  private fun release() {
    if (finished) return
    finished = true
    tick?.cancel(false)
    wakes.forEach { it.cancel(false) }
    wakes.clear()
    generation += 1
    connection?.close()
    connection = null
    runCatching { video?.release() }
    runCatching { audio?.release() }
    video = null
    audio = null
    session?.let { PocketVideoSessionHub.release(it) }
    session = null
    executor.shutdown()
  }

  private companion object {
    const val TAG = "PocketStream"
  }
}
