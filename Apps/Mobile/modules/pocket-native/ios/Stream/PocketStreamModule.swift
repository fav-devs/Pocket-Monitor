import AVFoundation
import ExpoModulesCore
import Foundation

@Record
struct PocketStreamStartOptions {
  var sessionId: String
  var host: String
  var port: Int = 443
  var app: String = ""
  var tcUrl: String
  var streamKey: String
  var encrypted: Bool = true
  var width: Int = 1280
  var height: Int = 720
  var frameRate: Double = 30
  var videoBitrateBps: Int = 4_500_000
  var keyframeIntervalSeconds: Int = 2
  var audio: Bool = false
  var audioBitrateBps: Int = 128_000
  var audioSampleRate: Int = 48_000
  var audioChannels: Int = 2
  var fit: String = "fit"
}

@Record
struct PocketStreamStatusEvent {
  var phase: String
  var attempt: Int = 0
  var end: String?
  var reason: String?
  var wasLive: Bool = false
  var liveSeconds: Int = 0
  var sentBitrateBps: Int = 0
  var videoBitrateBps: Int = 0
  var droppedVideoGroups: Int = 0
  var droppedAudioPackets: Int = 0
  var health: String = "offline"
}

final class PocketStreamException: Exception, @unchecked Sendable {
  private let text: String
  init(_ text: String) {
    self.text = text
    super.init()
  }
  override var reason: String { text }
}

/// JS module `PocketStream` (`src/types.ts` `PocketStreamNativeModule`): the camera's decoded
/// picture (a frame tap on the shared `PocketVideoSession`) and this phone's microphone, published
/// over RTMPS by the ported OpenCine engine in this folder (docs/live-streaming.md). One stream at a
/// time; a new start replaces a running one. The stream key goes to the publisher only: it is never
/// logged, and server text in `onStatus` has it removed by the engine.
@ExpoModule("PocketStream")
public final class PocketStreamModule: Module {
  @Event("onStatus")
  var onStatus: (PocketStreamStatusEvent) -> Void

  private let lock = NSLock()
  private var current: Running?

  private final class Running {
    let publisher: StreamPublisher
    let session: PocketVideoSession
    let tap: UUID
    let microphone: StreamMicrophone?
    var ended = false
    // Status throttle, touched only on the publisher's queue.
    var lastPhase: String?
    var lastAttempt = 0
    var lastEmit = MonotonicInstant.zero
    init(publisher: StreamPublisher, session: PocketVideoSession, tap: UUID, microphone: StreamMicrophone?) {
      self.publisher = publisher
      self.session = session
      self.tap = tap
      self.microphone = microphone
    }
  }

  /// VideoToolbox H.264 and Network.framework TLS are on every supported iPhone.
  @JS
  func isAvailable() -> Bool {
    true
  }

  @JS
  func start(options: PocketStreamStartOptions) async throws {
    stopCurrent()
    guard (1...65_535).contains(options.port) else { throw PocketStreamException("invalid port") }
    let destination = StreamDestination(
      host: options.host, port: UInt16(options.port), app: options.app, tcURL: options.tcUrl,
      streamKey: options.streamKey, isEncrypted: options.encrypted)
    let format = StreamOutputFormat(
      width: options.width & ~1, height: options.height & ~1, frameRate: StreamFrameRate(max(1, min(60, options.frameRate))),
      videoBitrateBps: options.videoBitrateBps, keyframeIntervalSeconds: max(1, options.keyframeIntervalSeconds),
      audioBitrateBps: options.audioBitrateBps, audioSampleRate: options.audioSampleRate,
      audioChannels: max(1, min(2, options.audioChannels)))
    let publisher = StreamPublisher(
      destination: destination, format: format, fitting: options.fit == "centerCrop" ? .centerCrop : .fit)

    var microphone: StreamMicrophone?
    if options.audio {
      let mic = StreamMicrophone()
      do {
        try mic.start { [weak publisher] buffer in publisher?.submitAudio(buffer) }
      } catch StreamMicrophoneError.permissionDenied {
        throw PocketStreamException("microphone permission denied")
      } catch {
        throw PocketStreamException("the microphone did not start")
      }
      microphone = mic
    }

    let session = PocketVideoSessionHub.shared.acquire(options.sessionId)
    // Decoder thread: hand the reference over, never block.
    let tap = session.addFrameTap { [weak publisher] buffer in publisher?.submitVideo(buffer) }
    let running = Running(publisher: publisher, session: session, tap: tap, microphone: microphone)
    lock.lock()
    current = running
    lock.unlock()

    publisher.onStatus { [weak self, weak running] status in
      guard let self, let running else { return }
      let event = Self.event(status)
      // The publisher reports after every write; JS gets each change at once, else about 1 Hz.
      let now = MonotonicInstant.now()
      let changed = event.phase != running.lastPhase || event.attempt != running.lastAttempt
      guard changed || now - running.lastEmit >= .milliseconds(900) else { return }
      running.lastPhase = event.phase
      running.lastAttempt = event.attempt
      running.lastEmit = now
      self.onStatus(event)
      if event.phase == "ended" { self.finish(running) }
    }
    publisher.start()
  }

  @JS
  func stop() {
    lock.lock()
    let running = current
    lock.unlock()
    running?.publisher.stop()
  }

  public override func willDestroy() {
    stopCurrent()
  }

  private func stopCurrent() {
    lock.lock()
    let running = current
    lock.unlock()
    guard let running else { return }
    running.publisher.stop()
    finish(running)
  }

  /// Releases the picture tap and the microphone once the run has ended (any thread).
  private func finish(_ running: Running) {
    lock.lock()
    if running.ended {
      lock.unlock()
      return
    }
    running.ended = true
    if current === running { current = nil }
    lock.unlock()
    running.session.removeFrameTap(running.tap)
    PocketVideoSessionHub.shared.release(running.session)
    running.microphone?.stop()
    // Cancels the frame and tick timers (the run itself has already ended or is ending).
    running.publisher.stop()
  }

  private static func event(_ s: StreamRun.Status) -> PocketStreamStatusEvent {
    var e = PocketStreamStatusEvent(phase: "connecting")
    switch s.phase {
    case .connecting: e.phase = "connecting"
    case .live: e.phase = "live"
    case .reconnecting(let attempt):
      e.phase = "reconnecting"
      e.attempt = attempt
    case .ended(let end):
      e.phase = "ended"
      switch end {
      case .stopped: e.end = "stopped"
      case .refused(let reason):
        e.end = "refused"
        e.reason = reason
      case .gaveUp: e.end = "gaveUp"
      }
    }
    e.wasLive = s.liveSince != nil
    if let since = s.liveSince {
      let (seconds, _) = (MonotonicInstant.now() - since).components
      e.liveSeconds = Int(max(0, seconds))
    }
    e.sentBitrateBps = s.sentBitrateBps
    e.videoBitrateBps = s.videoBitrateBps
    e.droppedVideoGroups = s.droppedVideoGroups
    e.droppedAudioPackets = s.droppedAudioPackets
    switch s.health {
    case .good: e.health = "good"
    case .congested: e.health = "congested"
    case .offline: e.health = "offline"
    }
    return e
  }
}
