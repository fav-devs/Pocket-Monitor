package com.favdevs.pocketnative.tcp

import com.favdevs.pocketnative.datalink.PocketDatalinkModule
import com.favdevs.pocketnative.wifi.PocketCameraNetwork
import io.github.expo.modules.v2.Event
import io.github.expo.modules.v2.ExpoModule
import io.github.expo.modules.v2.JS
import io.github.expo.modules.v2.Module
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * JS module `PocketTcp` (`src/camera/nikon/socket.ts`): plain TCP byte sockets for cameras whose
 * protocol is framed in TypeScript (Nikon PTP/IP). Bytes in, bytes out; no parsing here.
 *
 * The socket is bound to the camera Wi-Fi when one is held ([PocketCameraNetwork]), so a camera
 * access point without internet still carries it. Discovered by the v2 Gradle plugin.
 */
@ExpoModule("PocketTcp")
class PocketTcpModule : Module() {
  private class Connection(val socket: Socket, val output: OutputStream, val input: InputStream) {
    @Volatile var closed = false
    val writeLock = Any()
  }

  private val connections = ConcurrentHashMap<String, Connection>()

  /** `{ socketId, bytes }`: bytes in arrival order. */
  @Event("onData")
  val onData: io.github.expo.modules.v2.events.Event<Map<String, Any?>> = event()

  /** `{ socketId, reason }`: once, when the socket ends for any reason other than `close()`. */
  @Event("onClosed")
  val onClosed: io.github.expo.modules.v2.events.Event<Map<String, Any?>> = event()

  @JS("connect")
  suspend fun connect(socketId: String, host: String, port: Int, timeoutMs: Int) {
    connections.remove(socketId)?.let { shut(it) }
    val connection = withContext(Dispatchers.IO) {
      val socket = Socket()
      PocketCameraNetwork.bindSocket(socket)
      socket.tcpNoDelay = true
      socket.keepAlive = true
      socket.receiveBufferSize = 1 shl 20
      try {
        socket.connect(InetSocketAddress(host, port), timeoutMs.coerceIn(500, 60_000))
      } catch (error: Throwable) {
        runCatching { socket.close() }
        throw error
      }
      Connection(socket, socket.getOutputStream(), socket.getInputStream())
    }
    connections[socketId] = connection
    Thread({ readLoop(socketId, connection) }, "PocketTcp-$socketId").apply { isDaemon = true }.start()
  }

  @JS("write")
  suspend fun write(socketId: String, bytes: Any?) {
    val connection = connections[socketId] ?: throw IllegalStateException("socket is not open")
    val data = PocketDatalinkModule.bytesOf(bytes) ?: return
    withContext(Dispatchers.IO) {
      synchronized(connection.writeLock) {
        connection.output.write(data)
        connection.output.flush()
      }
    }
  }

  @JS("close")
  fun close(socketId: String) {
    connections.remove(socketId)?.let { shut(it) }
  }

  private fun shut(connection: Connection) {
    connection.closed = true
    runCatching { connection.socket.close() }
  }

  private fun readLoop(socketId: String, connection: Connection) {
    val buffer = ByteArray(256 * 1024)
    var reason = "The camera closed the connection"
    try {
      while (!connection.closed) {
        val n = connection.input.read(buffer)
        if (n < 0) break
        if (n > 0) onData.emit(mapOf("socketId" to socketId, "bytes" to buffer.copyOf(n)))
      }
    } catch (error: Throwable) {
      reason = error.message ?: "Connection error"
    }
    if (connection.closed) return
    connections.remove(socketId, connection)
    shut(connection)
    onClosed.emit(mapOf("socketId" to socketId, "reason" to reason))
  }
}
