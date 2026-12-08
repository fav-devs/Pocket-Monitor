package com.favdevs.pocketnative.stream

import java.io.ByteArrayOutputStream

/*
 * The RTMP publish engine without I/O: AMF0, chunking, the publish conversation, FLV tag bodies,
 * the bounded send queue, the bitrate and reconnect policies, and one stream's run controller.
 *
 * A Kotlin port of OpenCine's Swift `OpenCineStreaming` (AMF0.swift, RTMPChunkStream.swift,
 * RTMPPublishSession.swift, StreamMediaPacket.swift, StreamSendQueue.swift, StreamPolicies.swift,
 * StreamRun.swift; Apache-2.0, see THIRD-PARTY-NOTICES.md). Upstream runs the Swift engine on
 * Android through JNI; here it is plain Kotlin with the same rules and numbers. iOS keeps the Swift
 * (ios/Stream). Times are nanoseconds on one monotonic clock (`System.nanoTime`); media times are
 * milliseconds on the stream's own timeline.
 */

// ───────────────────────────── bytes ─────────────────────────────

internal class Bytes(capacity: Int = 64) : ByteArrayOutputStream(capacity) {
  fun u8(v: Int) = write(v and 0xFF)
  fun u16(v: Int) { u8(v ushr 8); u8(v) }
  fun u24(v: Long) { u8((v ushr 16).toInt()); u8((v ushr 8).toInt()); u8(v.toInt()) }
  fun u32(v: Long) { u8((v ushr 24).toInt()); u8((v ushr 16).toInt()); u8((v ushr 8).toInt()); u8(v.toInt()) }
  fun u64(v: Long) { u32(v ushr 32); u32(v and 0xFFFFFFFFL) }
  fun bytes(b: ByteArray, from: Int = 0, to: Int = b.size) = write(b, from, to - from)
  fun out(): ByteArray = toByteArray()
}

internal class EngineError(message: String) : Exception(message)

private class Cursor(private val bytes: ByteArray) {
  var offset = 0
  val atEnd get() = offset >= bytes.size
  fun peek(): Int = if (offset < bytes.size) bytes[offset].toInt() and 0xFF else throw EngineError("truncated")
  fun byte(): Int = peek().also { offset += 1 }
  fun take(count: Int): ByteArray {
    if (count < 0 || bytes.size - offset < count) throw EngineError("truncated")
    return bytes.copyOfRange(offset, offset + count).also { offset += count }
  }
  fun big(count: Int): Long = take(count).fold(0L) { acc, b -> (acc shl 8) or (b.toLong() and 0xFF) }
  fun string(length: Int) = String(take(length), Charsets.UTF_8)
}

// ───────────────────────────── AMF0 ─────────────────────────────

internal sealed interface Amf {
  data class Num(val value: Double) : Amf
  data class Bool(val value: Boolean) : Amf
  data class Str(val value: String) : Amf
  data class Obj(val properties: List<Pair<String, Amf>>) : Amf
  data class Ecma(val properties: List<Pair<String, Amf>>) : Amf
  data object Null : Amf
  data object Undefined : Amf
}

/** AMF0 encoding and decoding; decoding is bounds checked and limits nesting. */
internal object Amf0 {
  private const val MAX_DEPTH = 32

  fun encode(values: List<Amf>): ByteArray = Bytes().also { out -> values.forEach { encode(it, out) } }.out()

  fun decode(bytes: ByteArray): List<Amf> {
    val cursor = Cursor(bytes)
    val values = mutableListOf<Amf>()
    while (!cursor.atEnd) values += value(cursor, 0)
    return values
  }

  private fun encode(value: Amf, out: Bytes) {
    when (value) {
      is Amf.Num -> { out.u8(0x00); out.u64(java.lang.Double.doubleToRawLongBits(value.value)) }
      is Amf.Bool -> { out.u8(0x01); out.u8(if (value.value) 1 else 0) }
      is Amf.Str -> {
        val utf8 = value.value.toByteArray(Charsets.UTF_8)
        if (utf8.size > 0xFFFF) { out.u8(0x0C); out.u32(utf8.size.toLong()) } else { out.u8(0x02); out.u16(utf8.size) }
        out.bytes(utf8)
      }
      is Amf.Obj -> { out.u8(0x03); properties(value.properties, out) }
      is Amf.Ecma -> { out.u8(0x08); out.u32(value.properties.size.toLong()); properties(value.properties, out) }
      Amf.Null -> out.u8(0x05)
      Amf.Undefined -> out.u8(0x06)
    }
  }

  private fun properties(list: List<Pair<String, Amf>>, out: Bytes) {
    for ((name, value) in list) {
      val utf8 = name.toByteArray(Charsets.UTF_8).let { if (it.size > 0xFFFF) it.copyOf(0xFFFF) else it }
      out.u16(utf8.size)
      out.bytes(utf8)
      encode(value, out)
    }
    out.u8(0); out.u8(0); out.u8(0x09)
  }

  private fun value(c: Cursor, depth: Int): Amf {
    if (depth >= MAX_DEPTH) throw EngineError("nested too deep")
    return when (val marker = c.byte()) {
      0x00 -> Amf.Num(java.lang.Double.longBitsToDouble(c.big(8)))
      0x01 -> Amf.Bool(c.byte() != 0)
      0x02 -> Amf.Str(c.string(c.big(2).toInt()))
      0x0C -> Amf.Str(c.string(c.big(4).toInt()))
      0x03 -> Amf.Obj(props(c, depth + 1))
      0x08 -> { c.big(4); Amf.Ecma(props(c, depth + 1)) }
      0x05 -> Amf.Null
      0x06 -> Amf.Undefined
      else -> throw EngineError("unsupported AMF0 marker $marker")
    }
  }

  private fun props(c: Cursor, depth: Int): List<Pair<String, Amf>> {
    if (depth >= MAX_DEPTH) throw EngineError("nested too deep")
    val list = mutableListOf<Pair<String, Amf>>()
    while (true) {
      val name = c.string(c.big(2).toInt())
      if (name.isEmpty() && c.peek() == 0x09) {
        c.byte()
        return list
      }
      list += name to value(c, depth)
    }
  }
}

// ───────────────────────────── chunk stream ─────────────────────────────

internal class RtmpMessage(val chunkStreamId: Int, val typeId: Int, val messageStreamId: Long, val timestamp: Long, val payload: ByteArray)

private const val EXTENDED_TIMESTAMP = 0xFFFFFFL

/** Splits messages into chunks, compressing headers (type 1/2) against the last one per chunk stream. */
internal class RtmpChunkWriter {
  var chunkSize = 128
  private class Last(val streamId: Long, val length: Int, val typeId: Int, val timestamp: Long)
  private val last = HashMap<Int, Last>()

  fun encode(m: RtmpMessage): ByteArray {
    val length = m.payload.size
    val out = Bytes(length + 18 + length / maxOf(chunkSize, 1))
    val prior = last[m.chunkStreamId]
    val format: Int
    val field: Long
    if (prior != null && prior.streamId == m.messageStreamId && m.timestamp >= prior.timestamp) {
      field = m.timestamp - prior.timestamp
      format = if (prior.length == length && prior.typeId == m.typeId) 2 else 1
    } else {
      format = 0
      field = m.timestamp
    }
    val extended = field >= EXTENDED_TIMESTAMP
    basic(format, m.chunkStreamId, out)
    out.u24(if (extended) EXTENDED_TIMESTAMP else field)
    if (format <= 1) { out.u24(length.toLong()); out.u8(m.typeId) }
    if (format == 0) {
      val id = m.messageStreamId
      out.u8(id.toInt()); out.u8((id ushr 8).toInt()); out.u8((id ushr 16).toInt()); out.u8((id ushr 24).toInt())
    }
    if (extended) out.u32(field)
    val size = maxOf(chunkSize, 1)
    var offset = 0
    do {
      if (offset > 0) {
        basic(3, m.chunkStreamId, out)
        if (extended) out.u32(field)
      }
      val end = minOf(offset + size, length)
      out.bytes(m.payload, offset, end)
      offset = end
    } while (offset < length)
    last[m.chunkStreamId] = Last(m.messageStreamId, length, m.typeId, m.timestamp)
    return out.out()
  }

  private fun basic(format: Int, csid: Int, out: Bytes) {
    when {
      csid in 2..63 -> out.u8((format shl 6) or csid)
      csid in 64..319 -> { out.u8(format shl 6); out.u8(csid - 64) }
      else -> { val v = csid - 64; out.u8((format shl 6) or 1); out.u8(v and 0xFF); out.u8((v ushr 8) and 0xFF) }
    }
  }
}

/** Reassembles messages from chunks in pieces of any size; applies Set Chunk Size and Abort. */
internal class RtmpChunkReader(private val maxMessageBytes: Int = 16 * 1024 * 1024) {
  var chunkSize = 128
  private class State {
    var timestamp = 0L
    var timestampField = 0L
    var length = 0
    var typeId = 0
    var messageStreamId = 0L
    var hasExtended = false
    fun copy() = State().also {
      it.timestamp = timestamp; it.timestampField = timestampField; it.length = length
      it.typeId = typeId; it.messageStreamId = messageStreamId; it.hasExtended = hasExtended
    }
  }
  private var buffer = ByteArray(0)
  private var start = 0
  private val streams = HashMap<Int, State>()
  private val partials = HashMap<Int, Bytes>()
  private var partialBytes = 0

  fun push(bytes: ByteArray): List<RtmpMessage> {
    buffer = if (start > 0) buffer.copyOfRange(start, buffer.size) + bytes else buffer + bytes
    start = 0
    val messages = mutableListOf<RtmpMessage>()
    while (true) {
      val result = readChunk() ?: break
      if (result !== NONE) messages += result
    }
    return messages
  }

  private val NONE = RtmpMessage(0, 0, 0, 0, ByteArray(0))

  /** null: no whole chunk yet; NONE: a chunk taken without completing a message. */
  private fun readChunk(): RtmpMessage? {
    var at = start
    fun need(n: Int) = buffer.size - at >= n
    fun read(n: Int): Long {
      var v = 0L
      repeat(n) { v = (v shl 8) or (buffer[at + it].toLong() and 0xFF) }
      at += n
      return v
    }
    if (!need(1)) return null
    val first = buffer[at].toInt() and 0xFF
    at += 1
    val format = first ushr 6
    var csid = first and 0x3F
    if (csid == 0) {
      if (!need(1)) return null
      csid = 64 + read(1).toInt()
    } else if (csid == 1) {
      if (!need(2)) return null
      val low = read(1).toInt()
      csid = 64 + low + read(1).toInt() * 256
    }
    val state = streams[csid]?.copy() ?: if (format == 0) State() else throw EngineError("missing prior header")
    val headerSize = intArrayOf(11, 7, 3, 0)[format]
    if (!need(headerSize)) return null
    var field = state.timestampField
    if (format <= 2) field = read(3)
    if (format <= 1) {
      state.length = read(3).toInt()
      state.typeId = read(1).toInt()
    }
    if (format == 0) {
      val raw = read(4)
      state.messageStreamId = java.lang.Integer.reverseBytes(raw.toInt()).toLong() and 0xFFFFFFFFL
    }
    val extended = if (format == 3) state.hasExtended else field == EXTENDED_TIMESTAMP
    if (extended) {
      if (!need(4)) return null
      val value = read(4)
      if (format != 3) field = value
    }
    val continuing = format == 3 && partials[csid] != null
    var abandoned = 0
    if (!continuing) {
      if (state.length > maxMessageBytes) throw EngineError("message too large")
      abandoned = partials[csid]?.size() ?: 0
      state.timestamp = when (format) {
        0 -> field
        1, 2 -> (state.timestamp + field) and 0xFFFFFFFFL
        else -> (state.timestamp + state.timestampField) and 0xFFFFFFFFL
      }
      if (format != 3) {
        state.timestampField = field
        state.hasExtended = extended
      }
    }
    val have = if (continuing) partials[csid]?.size() ?: 0 else 0
    val take = minOf(maxOf(chunkSize, 1), state.length - have)
    if (!need(take)) return null
    if (partialBytes - abandoned + take > maxMessageBytes) throw EngineError("message too large")
    partialBytes -= abandoned
    val partial = if (continuing) partials[csid]!! else Bytes(state.length).also { partials[csid] = it }
    partial.bytes(buffer, at, at + take)
    at += take
    partialBytes += take
    start = at
    streams[csid] = state
    if (partial.size() != state.length) return NONE
    partials.remove(csid)
    partialBytes -= partial.size()
    val message = RtmpMessage(csid, state.typeId, state.messageStreamId, state.timestamp, partial.out())
    applyControl(message)
    return message
  }

  private fun applyControl(m: RtmpMessage) {
    if (m.messageStreamId != 0L || m.payload.size < 4) return
    val value = m.payload.take(4).fold(0L) { acc, b -> (acc shl 8) or (b.toLong() and 0xFF) }
    when (m.typeId) {
      1 -> {
        if (value <= 0 || value and 0x80000000L != 0L) throw EngineError("invalid chunk size")
        chunkSize = value.toInt()
      }
      2 -> partials.remove(value.toInt())?.let { partialBytes -= it.size() }
    }
  }
}

// ───────────────────────────── media ─────────────────────────────

/** One unit of encoded media; times in ms on the stream's timeline. */
internal sealed interface StreamPacket {
  class VideoConfig(val sps: ByteArray, val pps: ByteArray) : StreamPacket
  class Video(val annexB: ByteArray, val isKeyframe: Boolean, val decodeMs: Long, val presentMs: Long) : StreamPacket
  class AudioConfig(val config: ByteArray) : StreamPacket
  class Audio(val raw: ByteArray, val presentMs: Long) : StreamPacket

  val byteCount: Int
    get() = when (this) {
      is VideoConfig -> sps.size + pps.size
      is Video -> annexB.size
      is AudioConfig -> config.size
      is Audio -> raw.size
    }
  val mediaMs: Long?
    get() = when (this) {
      is Video -> decodeMs
      is Audio -> presentMs
      else -> null
    }
}

/** FLV tag bodies for RTMP video (9) and audio (8) messages. */
internal object Flv {
  private const val KEY_AVC = 0x17
  private const val INTER_AVC = 0x27
  /** AAC, 44 kHz flag, 16 bit, stereo: FLV's fixed header for AAC at any real rate. */
  private const val AAC = 0xAF

  fun videoConfig(sps: ByteArray, pps: ByteArray): ByteArray? {
    if (sps.size < 4 || pps.isEmpty() || sps.size > 0xFFFF || pps.size > 0xFFFF) return null
    val out = Bytes(16 + sps.size + pps.size)
    out.u8(KEY_AVC); out.u8(0); out.u24(0)
    out.u8(1); out.u8(sps[1].toInt()); out.u8(sps[2].toInt()); out.u8(sps[3].toInt()); out.u8(0xFF); out.u8(0xE1)
    out.u16(sps.size); out.bytes(sps)
    out.u8(1); out.u16(pps.size); out.bytes(pps)
    return out.out()
  }

  fun video(annexB: ByteArray, isKeyframe: Boolean, compositionMs: Int): ByteArray? {
    val units = nalUnits(annexB)
    if (units.isEmpty()) return null
    val out = Bytes(annexB.size + 5 + units.size * 4)
    out.u8(if (isKeyframe) KEY_AVC else INTER_AVC); out.u8(1)
    out.u24(compositionMs.toLong() and 0xFFFFFF)
    for ((from, to) in units) {
      out.u32((to - from).toLong())
      out.bytes(annexB, from, to)
    }
    return out.out()
  }

  fun audioConfig(config: ByteArray) = byteArrayOf(AAC.toByte(), 0) + config
  fun audio(raw: ByteArray) = byteArrayOf(AAC.toByte(), 1) + raw

  /** NAL unit ranges between Annex-B start codes, without the zero bytes before a start code. */
  fun nalUnits(bytes: ByteArray): List<Pair<Int, Int>> {
    val starts = mutableListOf<Pair<Int, Int>>()
    var i = 0
    while (i + 2 < bytes.size) {
      if (bytes[i].toInt() == 0 && bytes[i + 1].toInt() == 0 && bytes[i + 2].toInt() == 1) {
        starts += i to i + 3
        i += 3
      } else i += 1
    }
    val units = mutableListOf<Pair<Int, Int>>()
    for ((index, s) in starts.withIndex()) {
      var end = if (index + 1 < starts.size) starts[index + 1].first else bytes.size
      while (end > s.second && bytes[end - 1].toInt() == 0) end -= 1
      if (end > s.second) units += s.second to end
    }
    return units
  }
}

// ───────────────────────────── publish session ─────────────────────────────

internal class StreamTarget(val host: String, val port: Int, val app: String, val tcUrl: String, val streamKey: String, val encrypted: Boolean)

internal sealed interface SessionFailure {
  /** Wrong key, rejected stream: never retried. Text holds no key. */
  data class Refused(val reason: String) : SessionFailure
  data object ProtocolError : SessionFailure
  data object ClosedByServer : SessionFailure
}

/** The RTMP publish conversation without I/O: bytes in, bytes and events out. */
internal class RtmpPublishSession(private val target: StreamTarget, private val random: (Int) -> ByteArray) {
  enum class State { IDLE, HANDSHAKING, CONNECTING, PUBLISHING, LIVE, CLOSED }
  class Output {
    val outbound = Bytes()
    var live = false
    var failure: SessionFailure? = null
  }

  var state = State.IDLE
    private set
  private val writer = RtmpChunkWriter()
  private val reader = RtmpChunkReader()
  private var handshake = Bytes()
  private var sentC2 = false
  private var nextTransaction = 1.0
  private val pending = HashMap<Double, String>()
  private var streamId: Long? = null
  private var bytesReceived = 0L
  private var lastAcknowledged = 0L
  private var serverWindow: Long? = null
  private var announcedWindow: Long? = null
  private var videoConfigSent = false
  private var keyframeSent = false
  private var audioConfigSent = false
  private var lastVideoMs: Long? = null
  private var lastAudioMs: Long? = null

  companion object {
    private const val HANDSHAKE = 1536
    private const val OUT_CHUNK = 4096
    private const val CSID_CONTROL = 2
    private const val CSID_COMMAND = 3
    private const val CSID_AUDIO = 4
    private const val CSID_VIDEO = 6
  }

  /** C0 and C1. */
  fun start(): ByteArray {
    if (state != State.IDLE) return ByteArray(0)
    state = State.HANDSHAKING
    return byteArrayOf(3, 0, 0, 0, 0, 0, 0, 0, 0) + random(HANDSHAKE - 8)
  }

  fun receive(bytes: ByteArray): Output {
    val output = Output()
    when (state) {
      State.IDLE, State.CLOSED -> Unit
      State.HANDSHAKING -> {
        handshake.bytes(bytes)
        val all = handshake.out()
        if (all.size < 1 + HANDSHAKE) return output
        if (all[0].toInt() != 3) {
          fail(SessionFailure.ProtocolError, output)
          return output
        }
        if (!sentC2) {
          sentC2 = true
          output.outbound.bytes(all, 1, 1 + HANDSHAKE)
        }
        if (all.size < 1 + 2 * HANDSHAKE) return output
        val rest = all.copyOfRange(1 + 2 * HANDSHAKE, all.size)
        handshake = Bytes()
        state = State.CONNECTING
        output.outbound.bytes(sendConnect())
        readMessages(rest, output)
      }
      else -> readMessages(bytes, output)
    }
    return output
  }

  /** Bytes for one media packet; empty until live and before the configs and first keyframe. */
  fun send(packet: StreamPacket): ByteArray {
    val stream = streamId
    if (state != State.LIVE || stream == null) return ByteArray(0)
    return when (packet) {
      is StreamPacket.VideoConfig -> {
        val payload = Flv.videoConfig(packet.sps, packet.pps) ?: return ByteArray(0)
        videoConfigSent = true
        media(9, payload, lastVideoMs ?: 0, stream)
      }
      is StreamPacket.Video -> {
        if (!videoConfigSent || !(keyframeSent || packet.isKeyframe)) return ByteArray(0)
        val decode = maxOf(packet.decodeMs, lastVideoMs ?: 0)
        val composition = (packet.presentMs - decode).coerceIn(-0x800000L, 0x7FFFFFL).toInt()
        val payload = Flv.video(packet.annexB, packet.isKeyframe, composition) ?: return ByteArray(0)
        keyframeSent = true
        lastVideoMs = decode
        media(9, payload, decode, stream)
      }
      is StreamPacket.AudioConfig -> {
        audioConfigSent = true
        media(8, Flv.audioConfig(packet.config), lastAudioMs ?: 0, stream)
      }
      is StreamPacket.Audio -> {
        if (!audioConfigSent) return ByteArray(0)
        val time = maxOf(packet.presentMs, lastAudioMs ?: 0)
        lastAudioMs = time
        media(8, Flv.audio(packet.raw), time, stream)
      }
    }
  }

  /** `FCUnpublish` and `deleteStream` when a stream exists; the host writes them, then closes. */
  fun close(): ByteArray {
    if (state == State.CLOSED) return ByteArray(0)
    val publishing = state == State.LIVE || state == State.PUBLISHING
    state = State.CLOSED
    val stream = streamId
    if (!publishing || stream == null) return ByteArray(0)
    return command("FCUnpublish", listOf(Amf.Null, Amf.Str(target.streamKey))) +
      command("deleteStream", listOf(Amf.Null, Amf.Num(stream.toDouble())))
  }

  private fun readMessages(bytes: ByteArray, output: Output) {
    if (bytes.isEmpty()) return
    bytesReceived = (bytesReceived + bytes.size) and 0xFFFFFFFFL
    val messages = try {
      reader.push(bytes)
    } catch (_: EngineError) {
      fail(SessionFailure.ProtocolError, output)
      return
    }
    for (m in messages) {
      if (state == State.CLOSED) return
      handle(m, output)
    }
    val window = serverWindow
    if (window != null && state != State.CLOSED && ((bytesReceived - lastAcknowledged) and 0xFFFFFFFFL) >= window) {
      lastAcknowledged = bytesReceived
      output.outbound.bytes(control(3, u32(bytesReceived)))
    }
  }

  private fun handle(m: RtmpMessage, output: Output) {
    when (m.typeId) {
      5 -> uint32(m.payload)?.takeIf { it > 0 }?.let { serverWindow = it }
      6 -> uint32(m.payload)?.takeIf { it > 0 && it != announcedWindow }?.let {
        announcedWindow = it
        output.outbound.bytes(control(5, u32(it)))
      }
      4 -> if (m.payload.size >= 6 && m.payload[0].toInt() == 0 && m.payload[1].toInt() == 6) {
        output.outbound.bytes(control(4, byteArrayOf(0, 7) + m.payload.copyOfRange(2, 6)))
      }
      20, 17 -> {
        val payload = if (m.typeId == 17) m.payload.copyOfRange(minOf(1, m.payload.size), m.payload.size) else m.payload
        val values = try { Amf0.decode(payload) } catch (_: EngineError) { null }
        val name = (values?.firstOrNull() as? Amf.Str)?.value
        if (values == null || name == null) {
          fail(SessionFailure.ProtocolError, output)
          return
        }
        command(name, values, output)
      }
    }
  }

  private fun command(name: String, values: List<Amf>, output: Output) {
    val transaction = (values.getOrNull(1) as? Amf.Num)?.value
    when (name) {
      "_result" -> {
        val method = transaction?.let { pending.remove(it) } ?: return
        when (method) {
          "connect" -> {
            val info = info(values)
            if (info?.code != null && info.code != "NetConnection.Connect.Success") {
              fail(SessionFailure.Refused(redacted(info.text)), output)
              return
            }
            state = State.PUBLISHING
            output.outbound.bytes(command("releaseStream", listOf(Amf.Null, Amf.Str(target.streamKey))))
            pending.remove(nextTransaction - 1)
            output.outbound.bytes(command("FCPublish", listOf(Amf.Null, Amf.Str(target.streamKey))))
            pending.remove(nextTransaction - 1)
            output.outbound.bytes(command("createStream", listOf(Amf.Null)))
          }
          "createStream" -> {
            val id = (values.getOrNull(3) as? Amf.Num)?.value
            if (id == null || id < 0 || id > 4294967295.0) {
              fail(SessionFailure.ProtocolError, output)
              return
            }
            val stream = id.toLong()
            streamId = stream
            output.outbound.bytes(command("publish", listOf(Amf.Null, Amf.Str(target.streamKey), Amf.Str("live")), stream))
          }
        }
      }
      "_error" -> {
        val method = transaction?.let { pending.remove(it) } ?: return
        fail(SessionFailure.Refused(redacted(info(values)?.text ?: "$method failed")), output)
      }
      "onStatus" -> {
        val info = info(values) ?: return
        val code = info.code ?: return
        when {
          code == "NetStream.Publish.Start" -> {
            if (state != State.PUBLISHING) return
            state = State.LIVE
            output.live = true
          }
          code == "NetConnection.Connect.Closed" -> fail(SessionFailure.ClosedByServer, output)
          info.level == "error" || code.endsWith(".BadName") || code.endsWith(".Rejected") || code.endsWith(".Failed") ->
            fail(SessionFailure.Refused(redacted(info.text)), output)
        }
      }
      "close" -> fail(SessionFailure.ClosedByServer, output)
    }
  }

  private fun fail(failure: SessionFailure, output: Output) {
    state = State.CLOSED
    if (output.failure == null) output.failure = failure
  }

  private fun sendConnect(): ByteArray {
    val out = control(1, u32(OUT_CHUNK.toLong()))
    writer.chunkSize = OUT_CHUNK
    return out + command(
      "connect",
      listOf(
        Amf.Obj(
          listOf(
            "app" to Amf.Str(target.app),
            "type" to Amf.Str("nonprivate"),
            "flashVer" to Amf.Str("FMLE/3.0 (compatible; PocketMonitor)"),
            "tcUrl" to Amf.Str(target.tcUrl),
          ),
        ),
      ),
    )
  }

  private fun command(name: String, args: List<Amf>, stream: Long = 0): ByteArray {
    val transaction = nextTransaction
    nextTransaction += 1
    pending[transaction] = name
    val payload = Amf0.encode(listOf(Amf.Str(name), Amf.Num(transaction)) + args)
    return writer.encode(RtmpMessage(CSID_COMMAND, 20, stream, 0, payload))
  }

  private fun control(type: Int, payload: ByteArray) = writer.encode(RtmpMessage(CSID_CONTROL, type, 0, 0, payload))

  private fun media(type: Int, payload: ByteArray, time: Long, stream: Long) =
    writer.encode(RtmpMessage(if (type == 9) CSID_VIDEO else CSID_AUDIO, type, stream, time, payload))

  private class Info(val level: String?, val code: String?, val description: String?) {
    val text: String get() = listOfNotNull(code, description).filter { it.isNotEmpty() }.joinToString(": ")
  }

  private fun info(values: List<Amf>): Info? {
    val objects = values.drop(2).mapNotNull { (it as? Amf.Obj)?.properties }
    val chosen = objects.lastOrNull { list -> list.any { it.first == "code" || it.first == "level" } } ?: objects.lastOrNull() ?: return null
    fun string(key: String) = (chosen.firstOrNull { it.first == key }?.second as? Amf.Str)?.value
    return Info(string("level"), string("code"), string("description"))
  }

  /** Server text with every form of the stream key removed. */
  private fun redacted(text: String): String = redactKey(text, target.streamKey)

  private fun uint32(bytes: ByteArray): Long? =
    if (bytes.size >= 4) bytes.take(4).fold(0L) { acc, b -> (acc shl 8) or (b.toLong() and 0xFF) } else null

  private fun u32(v: Long) = Bytes(4).also { it.u32(v) }.out()
}

/** Removes the key, raw and percent-encoded, from any text before it leaves the engine. */
internal fun redactKey(text: String, key: String): String {
  if (key.isEmpty()) return text
  val forms = linkedSetOf(key, java.net.URLEncoder.encode(key, "UTF-8"), java.net.URLEncoder.encode(key, "UTF-8").replace("+", "%20"))
  var result = text
  for (form in forms.sortedByDescending { it.length }) {
    if (form.isNotEmpty()) result = result.replace(form, "[key]", ignoreCase = true)
  }
  return result
}

// ───────────────────────────── send queue and policies ─────────────────────────────

/**
 * The bounded queue between the encoders and a slow network: past [maxBytes], whole video groups
 * go first (oldest first), video after a dropped group waits for a keyframe, audio goes only when
 * no video is left to drop, codec configuration never goes.
 */
internal class StreamSendQueue(val maxBytes: Int) {
  var queuedBytes = 0
    private set
  var droppedVideoGroups = 0
    private set
  var droppedAudioPackets = 0
    private set
  private var packets = ArrayList<StreamPacket>()
  private var awaitingKeyframe = false

  /** Media time from the oldest to the newest queued packet, in ms. */
  val queuedMs: Long
    get() {
      var low = Long.MAX_VALUE
      var high = Long.MIN_VALUE
      for (p in packets) p.mediaMs?.let { low = minOf(low, it); high = maxOf(high, it) }
      return if (low == Long.MAX_VALUE) 0 else high - low
    }

  fun enqueue(packet: StreamPacket) {
    if (packet is StreamPacket.Video) {
      if (awaitingKeyframe && !packet.isKeyframe) return
      awaitingKeyframe = false
    }
    packets.add(packet)
    queuedBytes += packet.byteCount
    while (queuedBytes > maxBytes && (dropOldestVideoGroup() || dropOldestAudio())) Unit
  }

  fun next(): StreamPacket? {
    if (packets.isEmpty()) return null
    val p = packets.removeAt(0)
    queuedBytes -= p.byteCount
    return p
  }

  private fun dropOldestVideoGroup(): Boolean {
    val first = packets.indexOfFirst { it is StreamPacket.Video }
    if (first < 0) return false
    var nextKey = -1
    for (i in first + 1 until packets.size) {
      val p = packets[i]
      if (p is StreamPacket.Video && p.isKeyframe) { nextKey = i; break }
    }
    val end = if (nextKey < 0) packets.size else nextKey
    val kept = ArrayList<StreamPacket>(packets.size)
    kept.addAll(packets.subList(0, first))
    for (p in packets.subList(first, end)) if (p is StreamPacket.Video) queuedBytes -= p.byteCount else kept.add(p)
    kept.addAll(packets.subList(end, packets.size))
    packets = kept
    droppedVideoGroups += 1
    if (nextKey < 0) awaitingKeyframe = true
    return true
  }

  private fun dropOldestAudio(): Boolean {
    val index = packets.indexOfFirst { it is StreamPacket.Audio }
    if (index < 0) return false
    queuedBytes -= packets.removeAt(index).byteCount
    droppedAudioPackets += 1
    return true
  }
}

/**
 * Encoder bitrate from how far the queue is behind: over 1 s, a quarter down at most every 2 s
 * (never under the floor); under 250 ms for 10 s, a tenth of the target up; else hold.
 */
internal class StreamBitratePolicy(val targetBps: Int, floorBps: Int) {
  val floorBps = minOf(floorBps, targetBps)
  var currentBps = targetBps
    private set
  private var lastDecrease: Long? = null
  private var clearSince: Long? = null

  fun observe(queuedMs: Long, now: Long): Int {
    if (queuedMs > 1000) {
      clearSince = null
      if (lastDecrease?.let { now - it >= 2_000_000_000L } != false) {
        currentBps = maxOf(floorBps, currentBps * 3 / 4)
        lastDecrease = now
      }
    } else if (queuedMs < 250) {
      val since = clearSince
      if (since == null) {
        clearSince = now
        return currentBps
      }
      if (now - since >= 10_000_000_000L && currentBps < targetBps) {
        currentBps = minOf(targetBps, currentBps + targetBps / 10)
        clearSince = now
      }
    } else {
      clearSince = null
    }
    return currentBps
  }
}

/**
 * Backoff from 1 s doubling to 15 s; retries stop 2 minutes after the window opens (at start until
 * first live, then at the first failure after each time live). A refusal never retries.
 */
internal class StreamReconnectPolicy(startedAt: Long) {
  private var windowStart: Long? = startedAt
  private var nextDelay = FIRST

  companion object {
    const val WINDOW = 120_000_000_000L
    const val FIRST = 1_000_000_000L
    const val MAX = 15_000_000_000L
  }

  /** The delay before retrying, or null to give up. */
  fun decide(failure: SessionFailure?, now: Long): Long? {
    if (failure is SessionFailure.Refused) return null
    val start = windowStart ?: now
    windowStart = start
    if (now - start >= WINDOW) return null
    val delay = nextDelay
    nextDelay = minOf(nextDelay * 2, MAX)
    return delay
  }

  fun wentLive() {
    windowStart = null
    nextDelay = FIRST
  }
}

// ───────────────────────────── run ─────────────────────────────

internal sealed interface RunAction {
  data object Connect : RunAction
  class Write(val bytes: ByteArray) : RunAction
  data object Disconnect : RunAction
  data class SetVideoBitrate(val bps: Int) : RunAction
  data object RequestKeyframe : RunAction
  data class Wake(val at: Long) : RunAction
}

internal enum class RunHealth(val wire: String) { GOOD("good"), CONGESTED("congested"), OFFLINE("offline") }

internal sealed interface RunPhase {
  data object Connecting : RunPhase
  data object Live : RunPhase
  data class Reconnecting(val attempt: Int) : RunPhase
  data class Ended(val end: String, val reason: String? = null) : RunPhase
}

/**
 * One stream from go-live to stop, without I/O: connection, reconnects, the send queue, the
 * encoder bitrate and the status. The shell applies the returned actions in order and reports
 * connection events, write completions and ticks (at each wake and about once a second).
 * Media while not live is dropped, never queued; the latest configs go first whenever it goes live.
 */
internal class StreamRun(
  private val target: StreamTarget,
  videoBitrateBps: Int,
  now: Long,
  private val maxQueueBytes: Int = 4 * 1024 * 1024,
  private val maxInFlightBytes: Int = 256 * 1024,
  private val random: (Int) -> ByteArray,
) {
  var phase: RunPhase = RunPhase.Connecting
    private set
  var liveSince: Long? = null
    private set
  var sentBitrateBps = 0
    private set
  var videoBitrateBps = videoBitrateBps
    private set
  var droppedVideoGroups = 0
    private set
  var droppedAudioPackets = 0
    private set
  var health = RunHealth.OFFLINE
    private set

  private var session: RtmpPublishSession? = null
  private var queue = StreamSendQueue(maxQueueBytes)
  private val bitrate = StreamBitratePolicy(videoBitrateBps, videoBitrateBps / 3)
  private val reconnect = StreamReconnectPolicy(now)
  private var videoConfig: StreamPacket? = null
  private var audioConfig: StreamPacket? = null
  private var inFlight = 0
  private val acknowledged = ArrayDeque<Pair<Long, Int>>()
  private var wakeAt: Long? = null
  private var attempts = 0
  private var groupsBefore = 0
  private var audioBefore = 0
  private var lastDrop: Long? = null

  val ended: Boolean get() = phase is RunPhase.Ended

  fun start(): List<RunAction> = if (phase == RunPhase.Connecting && session == null) listOf(RunAction.Connect) else emptyList()

  fun connected(): List<RunAction> {
    if (ended || session != null) return emptyList()
    val fresh = RtmpPublishSession(target, random)
    session = fresh
    return write(fresh.start())
  }

  fun received(bytes: ByteArray, now: Long): List<RunAction> {
    val current = session
    if (ended || current == null) return emptyList()
    val output = current.receive(bytes)
    val actions = write(output.outbound.out()).toMutableList()
    if (output.live) actions += wentLive(now)
    when (val failure = output.failure) {
      null -> Unit
      is SessionFailure.Refused -> {
        end(RunPhase.Ended("refused", failure.reason))
        actions += RunAction.Disconnect
      }
      else -> actions += lost(failure, now)
    }
    return actions
  }

  fun connectionLost(now: Long): List<RunAction> = lost(null, now)

  fun publish(packet: StreamPacket, now: Long): List<RunAction> {
    when (packet) {
      is StreamPacket.VideoConfig -> videoConfig = packet
      is StreamPacket.AudioConfig -> audioConfig = packet
      else -> Unit
    }
    if (phase != RunPhase.Live) return emptyList()
    queue.enqueue(packet)
    noteDrops(now)
    return drain() + observe(now)
  }

  fun wrote(count: Int, now: Long): List<RunAction> {
    inFlight = maxOf(0, inFlight - count)
    acknowledged.addLast(now to count)
    updateSent(now)
    if (phase != RunPhase.Live) return emptyList()
    return drain() + observe(now)
  }

  fun tick(now: Long): List<RunAction> {
    updateSent(now)
    val due = wakeAt
    if (phase is RunPhase.Reconnecting && due != null) {
      if (now < due) return emptyList()
      wakeAt = null
      return listOf(RunAction.Connect)
    }
    if (phase != RunPhase.Live) return emptyList()
    return observe(now)
  }

  fun stop(): List<RunAction> {
    if (ended) return emptyList()
    val goodbye = session?.close() ?: ByteArray(0)
    session = null
    end(RunPhase.Ended("stopped"))
    return (if (goodbye.isEmpty()) emptyList() else listOf(RunAction.Write(goodbye))) + RunAction.Disconnect
  }

  /** Ends with a platform failure (encoder, microphone). */
  fun fail(reason: String): List<RunAction> {
    if (ended) return emptyList()
    val goodbye = session?.close() ?: ByteArray(0)
    session = null
    end(RunPhase.Ended("failed", reason))
    return (if (goodbye.isEmpty()) emptyList() else listOf(RunAction.Write(goodbye))) + RunAction.Disconnect
  }

  private fun wentLive(now: Long): List<RunAction> {
    phase = RunPhase.Live
    liveSince = liveSince ?: now
    health = RunHealth.GOOD
    attempts = 0
    reconnect.wentLive()
    val actions = mutableListOf<RunAction>()
    for (config in listOfNotNull(videoConfig, audioConfig)) {
      val bytes = session?.send(config) ?: continue
      if (bytes.isEmpty()) continue
      inFlight += bytes.size
      actions += RunAction.Write(bytes)
    }
    actions += RunAction.RequestKeyframe
    return actions
  }

  private fun lost(failure: SessionFailure?, now: Long): List<RunAction> {
    if (ended) return emptyList()
    session = null
    inFlight = 0
    queue = StreamSendQueue(maxQueueBytes)
    groupsBefore = 0
    audioBefore = 0
    val delay = reconnect.decide(failure, now)
    if (delay != null) {
      attempts += 1
      phase = RunPhase.Reconnecting(attempts)
      health = RunHealth.OFFLINE
      val due = now + delay
      wakeAt = due
      return listOf(RunAction.Disconnect, RunAction.Wake(due))
    }
    end(if (failure is SessionFailure.Refused) RunPhase.Ended("refused", failure.reason) else RunPhase.Ended("gaveUp"))
    return listOf(RunAction.Disconnect)
  }

  private fun end(reason: RunPhase.Ended) {
    phase = reason
    health = RunHealth.OFFLINE
    session = null
    wakeAt = null
    queue = StreamSendQueue(maxQueueBytes)
  }

  private fun write(bytes: ByteArray): List<RunAction> {
    if (bytes.isEmpty()) return emptyList()
    inFlight += bytes.size
    return listOf(RunAction.Write(bytes))
  }

  private fun drain(): List<RunAction> {
    val current = session ?: return emptyList()
    val actions = mutableListOf<RunAction>()
    while (inFlight < maxInFlightBytes) {
      val packet = queue.next() ?: break
      val bytes = current.send(packet)
      if (bytes.isEmpty()) continue
      inFlight += bytes.size
      actions += RunAction.Write(bytes)
    }
    return actions
  }

  private fun noteDrops(now: Long) {
    if (queue.droppedVideoGroups > groupsBefore) {
      droppedVideoGroups += queue.droppedVideoGroups - groupsBefore
      groupsBefore = queue.droppedVideoGroups
      lastDrop = now
    }
    if (queue.droppedAudioPackets > audioBefore) {
      droppedAudioPackets += queue.droppedAudioPackets - audioBefore
      audioBefore = queue.droppedAudioPackets
    }
  }

  private fun observe(now: Long): List<RunAction> {
    val behind = queue.queuedMs
    val rate = bitrate.observe(behind, now)
    val recentDrop = lastDrop?.let { now - it < 5_000_000_000L } ?: false
    health = if (behind > 1000 || recentDrop) RunHealth.CONGESTED else RunHealth.GOOD
    if (rate == videoBitrateBps) return emptyList()
    videoBitrateBps = rate
    return listOf(RunAction.SetVideoBitrate(rate))
  }

  private fun updateSent(now: Long) {
    while (acknowledged.isNotEmpty() && now - acknowledged.first().first >= 2_000_000_000L) acknowledged.removeFirst()
    sentBitrateBps = (acknowledged.sumOf { it.second.toLong() } * 8 / 2).toInt()
  }
}
