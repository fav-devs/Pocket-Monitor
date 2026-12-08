package com.favdevs.pocketnative.stream

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The Kotlin port of the OpenCine streaming engine against upstream's own vectors
 * (Tests/OpenCineStreamingTests: RTMPGoldenTests, RTMPPublishSessionTests, StreamSendQueue and
 * policy tests). `stream/rtmp-ffmpeg-publish.hex` is upstream's recording of FFmpeg's RTMP sender
 * after the handshake (Fixtures/, Apache-2.0).
 */
class StreamEngineTest {
  private fun golden(): ByteArray {
    val text = javaClass.classLoader!!.getResource("stream/rtmp-ffmpeg-publish.hex")!!.readText().filterNot { it.isWhitespace() }
    return ByteArray(text.length / 2) { text.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
  }

  private fun commandNames(messages: List<RtmpMessage>) =
    messages.filter { it.typeId == 20 }.mapNotNull { (Amf0.decode(it.payload).firstOrNull() as? Amf.Str)?.value }

  @Test fun readerDecodesARealSender() {
    val messages = RtmpChunkReader().push(golden())
    val names = commandNames(messages)
    assertEquals(listOf("connect", "releaseStream", "FCPublish", "createStream"), names.take(4))
    assertTrue("publish" in names)
    assertTrue(messages.any { it.typeId == 9 && it.payload[0].toInt() == 0x17 && it.payload[1].toInt() == 0 })
    assertTrue(messages.any { it.typeId == 8 && (it.payload[0].toInt() and 0xFF) == 0xAF && it.payload[1].toInt() == 0 })
  }

  @Test fun readerTakesOneByteAtATime() {
    val bytes = golden()
    val reader = RtmpChunkReader()
    val messages = bytes.flatMap { reader.push(byteArrayOf(it)) }
    assertEquals(RtmpChunkReader().push(bytes).size, messages.size)
  }

  @Test fun amfReencodesARealSenderExactly() {
    for (m in RtmpChunkReader().push(golden())) {
      if (m.typeId == 20 || m.typeId == 18) assertArrayEquals(m.payload, Amf0.encode(Amf0.decode(m.payload)))
    }
  }

  @Test fun writerOutputReadsBack() {
    val writer = RtmpChunkWriter().apply { chunkSize = 100 }
    val reader = RtmpChunkReader().apply { chunkSize = 100 }
    val payloads = listOf(ByteArray(250) { it.toByte() }, ByteArray(250) { (it * 3).toByte() }, ByteArray(7))
    val wire = Bytes()
    payloads.forEachIndexed { i, p -> wire.bytes(writer.encode(RtmpMessage(6, 9, 1, 40L * i + 0xFFFFF0L, p))) }
    val back = reader.push(wire.out())
    assertEquals(3, back.size)
    back.forEachIndexed { i, m ->
      assertArrayEquals(payloads[i], m.payload)
      assertEquals(40L * i + 0xFFFFF0L, m.timestamp)
      assertEquals(1L, m.messageStreamId)
    }
  }

  @Test fun flvVideoUsesLengthPrefixes() {
    val annexB = byteArrayOf(0, 0, 0, 1, 0x65, 1, 2, 0, 0, 1, 0x06, 9)
    val tag = Flv.video(annexB, true, 0)!!
    assertArrayEquals(byteArrayOf(0x17, 1, 0, 0, 0, 0, 0, 0, 3, 0x65, 1, 2, 0, 0, 0, 2, 0x06, 9), tag)
    assertNull(Flv.videoConfig(byteArrayOf(0x67, 0x64), byteArrayOf(0x68)))
  }

  // ─── a tiny server for the publish conversation ───

  private class Server {
    val reader = RtmpChunkReader()
    val writer = RtmpChunkWriter()
    val messages = mutableListOf<RtmpMessage>()
    var handshakeDone = false
    private var c0c1 = Bytes()

    fun reply(fromClient: ByteArray): ByteArray {
      val out = Bytes()
      var bytes = fromClient
      if (!handshakeDone) {
        c0c1.bytes(bytes)
        val all = c0c1.out()
        if (all.size < 1 + 1536 * 2) {
          if (all.size >= 1537 && all.size - bytes.size < 1537) {
            out.u8(3); out.bytes(ByteArray(1536)); out.bytes(ByteArray(1536))
          }
          return out.out()
        }
        handshakeDone = true
        bytes = all.copyOfRange(1 + 1536 * 2, all.size)
      }
      for (m in reader.push(bytes)) {
        messages += m
        if (m.typeId != 20) continue
        val values = Amf0.decode(m.payload)
        val name = (values[0] as Amf.Str).value
        val tx = values[1]
        val result = when (name) {
          "connect" -> listOf(Amf.Str("_result"), tx, Amf.Null, Amf.Obj(listOf("level" to Amf.Str("status"), "code" to Amf.Str("NetConnection.Connect.Success"))))
          "createStream" -> listOf(Amf.Str("_result"), tx, Amf.Null, Amf.Num(1.0))
          "publish" -> listOf(Amf.Str("onStatus"), Amf.Num(0.0), Amf.Null, Amf.Obj(listOf("level" to Amf.Str("status"), "code" to Amf.Str("NetStream.Publish.Start"))))
          else -> null
        } ?: continue
        out.bytes(writer.encode(RtmpMessage(3, 20, if (name == "publish") 1 else 0, 0, Amf0.encode(result))))
      }
      return out.out()
    }
  }

  private val target = StreamTarget("live.example.com", 443, "app", "rtmps://live.example.com:443/app", "SECRETKEY", true)

  @Test fun sessionReachesLiveAndKeepsTheKeyOutOfConnect() {
    val session = RtmpPublishSession(target) { ByteArray(it) }
    val server = Server()
    var toServer = session.start()
    var live = false
    repeat(10) {
      val back = server.reply(toServer)
      val output = session.receive(back)
      live = live || output.live
      toServer = output.outbound.out()
    }
    server.reply(toServer)
    assertTrue(live)
    assertEquals(RtmpPublishSession.State.LIVE, session.state)
    assertEquals(listOf("connect", "releaseStream", "FCPublish", "createStream", "publish"), commandNames(server.messages))
    val connect = server.messages.first { it.typeId == 20 }
    assertFalse(String(connect.payload, Charsets.ISO_8859_1).contains("SECRETKEY"))
    assertEquals(1, server.messages.first { it.typeId == 1 }.let { if (it.payload.contentEquals(byteArrayOf(0, 0, 0x10, 0))) 1 else 0 })
    assertEquals(1L, server.messages.last { it.typeId == 20 }.messageStreamId)
  }

  @Test fun refusalRedactsTheKey() {
    assertEquals("NetStream.Publish.BadName: [key] is taken", redactKey("NetStream.Publish.BadName: secretkey is taken", "SECRETKEY"))
  }

  @Test fun queueDropsWholeGroupsAndWaitsForAKeyframe() {
    val q = StreamSendQueue(maxBytes = 25)
    q.enqueue(StreamPacket.VideoConfig(ByteArray(4), ByteArray(1)))
    q.enqueue(StreamPacket.Video(ByteArray(10), true, 0, 0))
    q.enqueue(StreamPacket.Video(ByteArray(10), false, 33, 33))
    q.enqueue(StreamPacket.Audio(ByteArray(2), 20))
    q.enqueue(StreamPacket.Video(ByteArray(10), false, 66, 66))
    assertEquals(1, q.droppedVideoGroups)
    q.enqueue(StreamPacket.Video(ByteArray(3), false, 99, 99))
    q.enqueue(StreamPacket.Video(ByteArray(3), true, 132, 132))
    val out = generateSequence { q.next() }.toList()
    assertTrue(out[0] is StreamPacket.VideoConfig)
    assertTrue(out[1] is StreamPacket.Audio)
    assertTrue((out[2] as StreamPacket.Video).isKeyframe)
    assertEquals(3, out.size)
  }

  @Test fun reconnectBacksOffAndGivesUp() {
    val p = StreamReconnectPolicy(0)
    val s = 1_000_000_000L
    assertEquals(1 * s, p.decide(null, 0))
    assertEquals(2 * s, p.decide(null, 1 * s))
    assertEquals(4 * s, p.decide(null, 3 * s))
    assertNull(p.decide(SessionFailure.Refused("no"), 4 * s))
    assertNull(p.decide(null, 120 * s))
    p.wentLive()
    assertEquals(1 * s, p.decide(null, 200 * s))
  }

  @Test fun bitrateStepsDownThenRecovers() {
    val p = StreamBitratePolicy(4_000_000, 1_000_000)
    val s = 1_000_000_000L
    assertEquals(3_000_000, p.observe(1500, 0))
    assertEquals(3_000_000, p.observe(1500, s))
    assertEquals(2_250_000, p.observe(1500, 2 * s))
    assertEquals(2_250_000, p.observe(100, 3 * s))
    assertEquals(2_650_000, p.observe(100, 13 * s))
  }
}
