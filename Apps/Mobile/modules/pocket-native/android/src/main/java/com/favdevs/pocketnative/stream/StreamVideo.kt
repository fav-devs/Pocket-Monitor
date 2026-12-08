package com.favdevs.pocketnative.stream

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaFormat
import android.opengl.EGLSurface
import android.opengl.GLES11Ext
import android.opengl.GLES30
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.util.Log
import android.view.Surface
import com.favdevs.pocketnative.video.PocketGlTarget
import com.favdevs.pocketnative.video.PocketVideoGl
import com.favdevs.pocketnative.video.PocketVideoSession

/**
 * The stream's picture: the camera's decoded frames drawn into an H.264 encoder's input surface at
 * one fixed rate (OpenCine `H264StreamEncoder` + `StreamPictureSource` + `StreamFramePacer`,
 * Apache-2.0, adapted to Pocket Monitor's shared GL thread).
 *
 * - The session's [PocketVideoSession.FrameTap] only notes that a picture arrived (GL thread).
 * - A [PocketGlTarget] on the same thread draws one output frame per period at the output size:
 *   the newest picture (a slower camera repeats, a faster one skips), fitted with black bars or
 *   centre-cropped, or a black slate once no picture has arrived for 2 s. The stream and its audio
 *   stay up meanwhile.
 * - MediaCodec (H.264 High when offered, CBR when offered, no B-frames, the format's keyframe
 *   interval) runs async on its own thread; output goes to [output] as Annex-B access units and
 *   one SPS/PPS config before the first frame.
 */
internal class StreamVideo(
  private val session: PocketVideoSession,
  private val width: Int,
  private val height: Int,
  frameRate: Double,
  private val bitrateBps: Int,
  private val keyframeIntervalSeconds: Int,
  private val crop: Boolean,
  private val startNs: Long,
  private val output: (StreamPacket) -> Unit,
  private val failed: (String) -> Unit,
) : PocketVideoSession.FrameTap, PocketGlTarget {
  companion object {
    private const val TAG = "PocketStream"
    private const val MIME = MediaFormat.MIMETYPE_VIDEO_AVC
    private const val SLATE_AFTER_NS = 2_000_000_000L

    fun isAvailable(): Boolean = runCatching {
      MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.any { info ->
        info.isEncoder && info.supportedTypes.any { it.equals(MIME, ignoreCase = true) }
      }
    }.getOrDefault(false)
  }

  private val periodNs = (1_000_000_000.0 / frameRate.coerceIn(1.0, 60.0)).toLong()
  private val thread = HandlerThread("pocket.stream.h264").apply { start() }
  private val handler = Handler(thread.looper)
  private val codec: MediaCodec = MediaCodec.createEncoderByType(MIME)
  private var surface: Surface? = null
  private var lastConfig: ByteArray? = null
  @Volatile private var released = false

  // GL thread.
  private var egl: EGLSurface? = null
  private var newestPictureNs: Long? = null
  private var dueNs = 0L

  /** Configures the codec and joins the GL thread. Throws when the encoder refuses the format. */
  fun start() {
    codec.setCallback(callback, handler)
    codec.configure(mediaFormat(), null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
    val input = codec.createInputSurface()
    surface = input
    codec.start()
    PocketVideoGl.post {
      if (released) return@post
      egl = PocketVideoGl.createWindowSurface(input)
      if (egl == null) {
        failed("no drawing surface for the encoder")
        return@post
      }
      dueNs = System.nanoTime()
    }
    session.addFrameTap(this)
    PocketVideoGl.register(this)
  }

  fun setBitrate(bps: Int) = handler.post {
    if (!released) runCatching { codec.setParameters(Bundle().apply { putInt(MediaCodec.PARAMETER_KEY_VIDEO_BITRATE, bps) }) }
  }

  fun requestKeyframe() = handler.post {
    if (!released) runCatching { codec.setParameters(Bundle().apply { putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0) }) }
  }

  fun release() {
    if (released) return
    released = true
    session.removeFrameTap(this)
    PocketVideoGl.unregister(this)
    PocketVideoGl.post {
      egl?.let { PocketVideoGl.destroySurface(it) }
      egl = null
      handler.post {
        runCatching { codec.stop() }
        runCatching { codec.release() }
        runCatching { surface?.release() }
        surface = null
        thread.quitSafely()
      }
    }
  }

  // ─── GL thread ───────────────────────────────────────────────────────────────────

  override fun onFrame(session: PocketVideoSession) {
    if (session.oesTexture != 0) newestPictureNs = System.nanoTime()
  }

  override fun onGlFrame(frameTimeNanos: Long) {
    if (released) return
    val target = egl ?: return
    val now = System.nanoTime()
    if (now < dueNs) return
    // A late run does not bunch up the next ones: more than two periods behind restarts the grid.
    dueNs = if (now - dueNs > 2 * periodNs) now + periodNs else dueNs + periodNs
    val programs = PocketVideoGl.programs ?: return
    if (!PocketVideoGl.makeCurrent(target)) return
    GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0)
    GLES30.glViewport(0, 0, width, height)
    GLES30.glDisable(GLES30.GL_BLEND)
    GLES30.glClearColor(0f, 0f, 0f, 1f)
    GLES30.glClear(GLES30.GL_COLOR_BUFFER_BIT)
    val newest = newestPictureNs
    val picture = newest != null && now - newest < SLATE_AFTER_NS && session.oesTexture != 0 && session.width > 0 && session.height > 0
    if (picture) {
      val scale = if (crop) maxOf(width.toDouble() / session.width, height.toDouble() / session.height)
      else minOf(width.toDouble() / session.width, height.toDouble() / session.height)
      val w = (session.width * scale).toInt()
      val h = (session.height * scale).toInt()
      GLES30.glViewport((width - w) / 2, (height - h) / 2, w, h)
      val p = programs.ingestOes
      p.use()
      GLES30.glActiveTexture(GLES30.GL_TEXTURE3)
      GLES30.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, session.oesTexture)
      GLES30.glUniform1i(p.loc("uTex"), 3)
      GLES30.glUniformMatrix4fv(p.loc("uSt"), 1, false, session.transform, 0)
      GLES30.glBindVertexArray(programs.vao)
      GLES30.glDrawArrays(GLES30.GL_TRIANGLES, 0, 3)
    }
    PocketVideoGl.setPresentationTime(target, now)
    PocketVideoGl.swap(target)
    PocketVideoGl.makeOffscreenCurrent()
  }

  // ─── Encoder thread ──────────────────────────────────────────────────────────────

  private val callback = object : MediaCodec.Callback() {
    override fun onInputBufferAvailable(mc: MediaCodec, index: Int) = Unit

    override fun onOutputBufferAvailable(mc: MediaCodec, index: Int, info: MediaCodec.BufferInfo) {
      if (released) return
      try {
        val buffer = mc.getOutputBuffer(index)
        if (buffer != null && info.size > 0) {
          buffer.position(info.offset)
          buffer.limit(info.offset + info.size)
          val bytes = ByteArray(info.size).also { buffer.get(it) }
          if (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) {
            config(bytes)
          } else {
            val ms = ((info.presentationTimeUs - startNs / 1000).coerceAtLeast(0)) / 1000
            val key = info.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME != 0 || hasIdr(bytes)
            output(StreamPacket.Video(bytes, key, ms, ms))
          }
        }
        mc.releaseOutputBuffer(index, false)
      } catch (e: IllegalStateException) {
        Log.w(TAG, "encoder output after release", e)
      }
    }

    override fun onOutputFormatChanged(mc: MediaCodec, format: MediaFormat) {
      val sps = format.getByteBuffer("csd-0") ?: return
      val pps = format.getByteBuffer("csd-1") ?: return
      config(bytesOf(sps) + bytesOf(pps))
    }

    override fun onError(mc: MediaCodec, e: MediaCodec.CodecException) {
      Log.w(TAG, "H.264 encoder error transient=${e.isTransient}", e)
      if (!e.isTransient && !released) failed("the video encoder stopped")
    }
  }

  private fun bytesOf(buffer: java.nio.ByteBuffer): ByteArray = buffer.duplicate().let { ByteArray(it.remaining()).also { out -> it.get(out) } }

  private fun config(annexB: ByteArray) {
    val units = Flv.nalUnits(annexB).map { annexB.copyOfRange(it.first, it.second) }
    val sps = units.firstOrNull { it.isNotEmpty() && (it[0].toInt() and 0x1F) == 7 } ?: return
    val pps = units.firstOrNull { it.isNotEmpty() && (it[0].toInt() and 0x1F) == 8 } ?: return
    val joined = sps + pps
    if (lastConfig?.contentEquals(joined) == true) return
    lastConfig = joined
    output(StreamPacket.VideoConfig(sps, pps))
  }

  private fun hasIdr(annexB: ByteArray) = Flv.nalUnits(annexB).any { (from, to) -> to > from && (annexB[from].toInt() and 0x1F) == 5 }

  private fun mediaFormat(): MediaFormat {
    val media = MediaFormat.createVideoFormat(MIME, width, height)
    media.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
    media.setInteger(MediaFormat.KEY_BIT_RATE, bitrateBps)
    media.setFloat(MediaFormat.KEY_FRAME_RATE, (1_000_000_000.0 / periodNs).toFloat())
    media.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, keyframeIntervalSeconds.coerceAtLeast(1))
    media.setInteger(MediaFormat.KEY_MAX_B_FRAMES, 0)
    media.setInteger(MediaFormat.KEY_PRIORITY, 0)
    val capabilities = runCatching { codec.codecInfo.getCapabilitiesForType(MIME) }.getOrNull()
    val high = capabilities?.profileLevels
      ?.filter { it.profile == MediaCodecInfo.CodecProfileLevel.AVCProfileHigh }
      ?.maxByOrNull { it.level }
    if (high != null) {
      media.setInteger(MediaFormat.KEY_PROFILE, high.profile)
      media.setInteger(MediaFormat.KEY_LEVEL, high.level)
    }
    val cbr = MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR
    if (capabilities?.encoderCapabilities?.isBitrateModeSupported(cbr) == true) media.setInteger(MediaFormat.KEY_BITRATE_MODE, cbr)
    return media
  }
}
