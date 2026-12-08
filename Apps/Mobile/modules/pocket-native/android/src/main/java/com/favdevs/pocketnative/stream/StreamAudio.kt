package com.favdevs.pocketnative.stream

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaRecorder
import android.util.Log

/**
 * The stream's sound: this phone's microphone (16-bit PCM, read on its own thread in 20 ms blocks)
 * encoded as AAC-LC raw frames (no ADTS). Frame times follow the sample count from the first
 * block's stream time, so audio never drifts against the stream clock. Adapted from OpenCine
 * `StreamMicrophone` and `AacStreamEncoder` (Apache-2.0). The JS side asks for `RECORD_AUDIO`
 * before it starts a stream with sound.
 */
internal class StreamAudio(
  private val sampleRate: Int,
  private val channels: Int,
  private val bitrateBps: Int,
  private val startNs: Long,
  private val output: (StreamPacket) -> Unit,
) {
  private val codec: MediaCodec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
  private val info = MediaCodec.BufferInfo()
  @Volatile private var record: AudioRecord? = null
  @Volatile private var running = false
  private var samples = 0L
  private var offsetMs: Long? = null
  private var configSent = false

  /** Throws [IllegalStateException] with operator text when the microphone cannot start. */
  @SuppressLint("MissingPermission")
  fun start() {
    val media = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, sampleRate, channels)
    media.setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
    media.setInteger(MediaFormat.KEY_BIT_RATE, bitrateBps)
    media.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 16 * 1024)
    codec.configure(media, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
    codec.start()

    val mask = if (channels == 2) AudioFormat.CHANNEL_IN_STEREO else AudioFormat.CHANNEL_IN_MONO
    val minimum = AudioRecord.getMinBufferSize(sampleRate, mask, AudioFormat.ENCODING_PCM_16BIT)
    if (minimum <= 0) throw IllegalStateException("the microphone does not take this format")
    val block = sampleRate / 50
    val created = try {
      AudioRecord(MediaRecorder.AudioSource.CAMCORDER, sampleRate, mask, AudioFormat.ENCODING_PCM_16BIT, maxOf(minimum, block * channels * 2 * 4))
    } catch (_: SecurityException) {
      throw IllegalStateException("microphone permission denied")
    }
    if (created.state != AudioRecord.STATE_INITIALIZED) {
      created.release()
      throw IllegalStateException("the microphone is in use")
    }
    record = created
    running = true
    created.startRecording()
    Thread({
      val buffer = ShortArray(block * channels)
      while (running) {
        val read = created.read(buffer, 0, buffer.size)
        if (read < 0) break
        if (read > 0) encode(buffer, read / channels)
      }
    }, "pocket.stream.mic").apply { isDaemon = true }.start()
  }

  fun release() {
    running = false
    record?.let {
      runCatching { it.stop() }
      it.release()
    }
    record = null
    synchronized(this) {
      runCatching { codec.stop() }
      runCatching { codec.release() }
    }
  }

  @Synchronized
  private fun encode(pcm: ShortArray, frames: Int) {
    if (!running) return
    val offset = offsetMs ?: ((System.nanoTime() - startNs) / 1_000_000 - frames * 1000L / sampleRate).coerceAtLeast(0).also { offsetMs = it }
    try {
      var written = 0
      while (written < frames) {
        val index = codec.dequeueInputBuffer(10_000)
        if (index < 0) break
        val buffer = codec.getInputBuffer(index) ?: break
        buffer.clear()
        val count = minOf(frames - written, buffer.capacity() / (2 * channels))
        buffer.asShortBuffer().put(pcm, written * channels, count * channels)
        codec.queueInputBuffer(index, 0, count * channels * 2, samples * 1_000_000 / sampleRate, 0)
        samples += count
        written += count
      }
      drain(offset)
    } catch (e: IllegalStateException) {
      Log.w("PocketStream", "AAC encoder failed", e)
    }
  }

  private fun drain(offset: Long) {
    while (true) {
      val index = codec.dequeueOutputBuffer(info, 0)
      if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
        val csd = codec.outputFormat.getByteBuffer("csd-0")
        if (csd != null && !configSent) {
          output(StreamPacket.AudioConfig(csd.duplicate().let { ByteArray(it.remaining()).also { out -> it.get(out) } }))
          configSent = true
        }
        continue
      }
      if (index < 0) return
      val buffer = codec.getOutputBuffer(index)
      if (buffer != null && info.size > 0) {
        buffer.position(info.offset)
        buffer.limit(info.offset + info.size)
        val bytes = ByteArray(info.size).also { buffer.get(it) }
        if (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) {
          if (!configSent) output(StreamPacket.AudioConfig(bytes))
          configSent = true
        } else {
          val sample = info.presentationTimeUs * sampleRate / 1_000_000
          output(StreamPacket.Audio(bytes, offset + sample * 1000 / sampleRate))
        }
      }
      codec.releaseOutputBuffer(index, false)
    }
  }
}
