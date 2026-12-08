package com.favdevs.pocketnative.stream

import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SNIHostName
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

/** What a stream connection reports, in order, from its own threads. */
internal sealed interface ConnectionEvent {
  data object Opened : ConnectionEvent
  class Received(val bytes: ByteArray) : ConnectionEvent
  /** One earlier write reached the socket, all [count] bytes of it. */
  class Wrote(val count: Int) : ConnectionEvent
  /** Failed or closed by the peer. At most once, never after [StreamConnection.close]. */
  data object Lost : ConnectionEvent
}

/**
 * One TCP connection to an ingest server: TLS for `rtmps://` (system trust store, SNI and host name
 * verification, no pinning), plain only for an `rtmp://` Custom server. Connecting and reading run
 * on one thread, writing on another. Adapted from OpenCine `SocketStreamConnection` (Apache-2.0).
 */
internal class StreamConnection(
  private val host: String,
  private val port: Int,
  private val tls: Boolean,
  private val connectTimeoutMs: Int = 10_000,
) {
  private val writer = Executors.newSingleThreadExecutor { Thread(it, "pocket.stream.write").apply { isDaemon = true } }
  private val ended = AtomicBoolean(false)
  private val silenced = AtomicBoolean(false)
  @Volatile private var socket: Socket? = null
  @Volatile private var onEvent: (ConnectionEvent) -> Unit = {}

  fun open(onEvent: (ConnectionEvent) -> Unit) {
    this.onEvent = onEvent
    Thread({ connectAndRead() }, "pocket.stream.read").apply { isDaemon = true }.start()
  }

  fun write(bytes: ByteArray) {
    if (ended.get() || silenced.get()) return
    runCatching {
      writer.execute {
        val output = socket?.takeUnless { ended.get() }?.getOutputStream() ?: return@execute
        try {
          output.write(bytes)
          output.flush()
          report(ConnectionEvent.Wrote(bytes.size))
        } catch (_: IOException) {
          lose()
        }
      }
    }
  }

  /** Closes after the writes already queued (a polite goodbye); reports nothing more. */
  fun close() {
    if (!silenced.compareAndSet(false, true)) return
    val closed = runCatching {
      writer.execute {
        ended.set(true)
        runCatching { socket?.close() }
      }
      writer.shutdown()
    }
    if (closed.isFailure) {
      ended.set(true)
      runCatching { socket?.close() }
    }
  }

  private fun connectAndRead() {
    val opened = try {
      connect()
    } catch (_: IOException) {
      lose()
      return
    } catch (_: SecurityException) {
      lose()
      return
    }
    socket = opened
    if (ended.get() || silenced.get()) {
      ended.set(true)
      runCatching { opened.close() }
      return
    }
    report(ConnectionEvent.Opened)
    val buffer = ByteArray(64 * 1024)
    try {
      val input = opened.getInputStream()
      while (!ended.get()) {
        val count = input.read(buffer)
        if (count < 0) break
        if (count > 0 && !ended.get()) report(ConnectionEvent.Received(buffer.copyOf(count)))
      }
    } catch (_: IOException) {
      // Lost below.
    }
    lose()
  }

  private fun connect(): Socket {
    val plain = Socket()
    try {
      plain.tcpNoDelay = true
      plain.connect(InetSocketAddress(host, port), connectTimeoutMs)
      if (!tls) return plain
      val secure = (SSLSocketFactory.getDefault() as SSLSocketFactory).createSocket(plain, host, port, true) as SSLSocket
      secure.sslParameters = secure.sslParameters.apply {
        if (host.any { it.isLetter() } && !host.contains(':')) serverNames = listOf(SNIHostName(host))
      }
      secure.startHandshake()
      if (!HttpsURLConnection.getDefaultHostnameVerifier().verify(host, secure.session)) {
        secure.close()
        throw IOException("server certificate does not name the host")
      }
      return secure
    } catch (error: IOException) {
      runCatching { plain.close() }
      throw error
    }
  }

  private fun lose() {
    if (!ended.compareAndSet(false, true)) return
    runCatching { socket?.close() }
    report(ConnectionEvent.Lost)
    writer.shutdown()
  }

  private fun report(event: ConnectionEvent) {
    if (!silenced.get()) onEvent(event)
  }
}
