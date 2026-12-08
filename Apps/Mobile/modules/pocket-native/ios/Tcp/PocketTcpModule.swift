import ExpoModulesCore
import Foundation
import Network

@Record
struct PocketTcpDataEvent {
  var socketId: String
  var bytes: Data
}

@Record
struct PocketTcpClosedEvent {
  var socketId: String
  var reason: String
}

final class PocketTcpException: Exception, @unchecked Sendable {
  private let text: String
  init(_ text: String) {
    self.text = text
    super.init()
  }
  override var reason: String { text }
}

/// JS module `PocketTcp` (src/camera/nikon/socket.ts): plain TCP byte sockets for cameras whose
/// protocol is framed in TypeScript (Nikon PTP/IP). Bytes in, bytes out; no parsing here.
@ExpoModule("PocketTcp")
public final class PocketTcpModule: Module {
  private let queue = DispatchQueue(label: "PocketTcp")
  private let lock = NSLock()
  private var connections: [String: NWConnection] = [:]

  @Event("onData")
  var onData: (PocketTcpDataEvent) -> Void

  @Event("onClosed")
  var onClosed: (PocketTcpClosedEvent) -> Void

  private func locked<T>(_ body: () -> T) -> T {
    lock.lock()
    defer { lock.unlock() }
    return body()
  }

  @JS("connect")
  func connect(socketId: String, host: String, port: Int, timeoutMs: Int) async throws {
    locked { connections.removeValue(forKey: socketId) }?.cancel()
    guard let nwPort = NWEndpoint.Port(rawValue: UInt16(clamping: port)) else {
      throw PocketTcpException("Invalid port")
    }
    let tcp = NWProtocolTCP.Options()
    tcp.noDelay = true
    tcp.connectionTimeout = max(1, timeoutMs / 1000)
    let parameters = NWParameters(tls: nil, tcp: tcp)
    // The camera's own access point has no internet; never fall back to cellular for it.
    parameters.prohibitedInterfaceTypes = [.cellular]
    let connection = NWConnection(host: NWEndpoint.Host(host), port: nwPort, using: parameters)
    try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
      var resumed = false
      let finish: (Error?) -> Void = { error in
        guard !resumed else { return }
        resumed = true
        if let error { c.resume(throwing: error) } else { c.resume() }
      }
      connection.stateUpdateHandler = { [weak self] state in
        switch state {
        case .ready:
          finish(nil)
        case .failed(let error):
          finish(PocketTcpException("Could not reach the camera: \(error.localizedDescription)"))
          self?.ended(socketId, connection, reason: error.localizedDescription)
        case .waiting(let error):
          finish(PocketTcpException("Could not reach the camera: \(error.localizedDescription)"))
          connection.cancel()
        case .cancelled:
          finish(PocketTcpException("Connection cancelled"))
        default:
          break
        }
      }
      connection.start(queue: queue)
      queue.asyncAfter(deadline: .now() + .milliseconds(max(500, timeoutMs))) {
        if !resumed {
          finish(PocketTcpException("The camera did not answer"))
          connection.cancel()
        }
      }
    }
    locked { connections[socketId] = connection }
    receive(socketId, connection)
  }

  private func receive(_ socketId: String, _ connection: NWConnection) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 256 * 1024) { [weak self] data, _, isComplete, error in
      guard let self else { return }
      if let data, !data.isEmpty {
        self.onData(PocketTcpDataEvent(socketId: socketId, bytes: data))
      }
      if let error {
        self.ended(socketId, connection, reason: error.localizedDescription)
      } else if isComplete {
        self.ended(socketId, connection, reason: "The camera closed the connection")
      } else {
        self.receive(socketId, connection)
      }
    }
  }

  /// Reports a socket that ended by itself; a `close()` from JS is silent.
  private func ended(_ socketId: String, _ connection: NWConnection, reason: String) {
    let wasOpen = locked { () -> Bool in
      guard connections[socketId] === connection else { return false }
      connections.removeValue(forKey: socketId)
      return true
    }
    connection.cancel()
    if wasOpen { onClosed(PocketTcpClosedEvent(socketId: socketId, reason: reason)) }
  }

  @JS("write")
  func write(socketId: String, bytes: Data) async throws {
    guard let connection = locked({ connections[socketId] }) else {
      throw PocketTcpException("The socket is not open")
    }
    try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
      connection.send(content: bytes, completion: .contentProcessed { error in
        if let error { c.resume(throwing: PocketTcpException(error.localizedDescription)) } else { c.resume() }
      })
    }
  }

  @JS("close")
  func close(socketId: String) {
    locked { connections.removeValue(forKey: socketId) }?.cancel()
  }
}
