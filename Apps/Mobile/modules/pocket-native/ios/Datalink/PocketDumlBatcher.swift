import Foundation

/// Coalesces inbound DUML frames into `onDumlBatch` events so JS is not woken once per frame.
///
/// The policy is `src/dumlBatch.ts` `DumlCoalescer`, which is where it is tested; keep the two
/// line for line:
/// - a datagram's frames are offered together and stay in arrival order; nothing is dropped;
/// - at most one batch per `interval`: a datagram after a quiet interval goes at once, one sooner
///   waits for the interval to end (worst added latency `interval`);
/// - a batch at `maxFrames` or `maxBytes` goes at once;
/// - `flush()` before a state event and on close.
///
/// Threading: every call, and the scheduled flush, runs on the session's queue `q` (hence
/// `@unchecked Sendable`, like the session).
final class PocketDumlBatcher: @unchecked Sendable {
  static let intervalNs: UInt64 = 16_000_000
  static let maxFrames = 64
  static let maxBytes = 64 * 1024

  private let queue: DispatchQueue
  private let now: () -> UInt64
  private let emit: (Data, [Int]) -> Void
  private var bytes = Data()
  private var lengths: [Int] = []
  private var lastFlushAt: UInt64?
  private var scheduled: DispatchWorkItem?

  init(queue: DispatchQueue, now: @escaping () -> UInt64, emit: @escaping (Data, [Int]) -> Void) {
    self.queue = queue
    self.now = now
    self.emit = emit
  }

  /// One datagram's frames, in arrival order. Call on `queue`.
  func offer(_ frames: [[UInt8]]) {
    guard !frames.isEmpty else { return }
    for frame in frames {
      bytes.append(contentsOf: frame)
      lengths.append(frame.count)
    }
    if lengths.count >= Self.maxFrames || bytes.count >= Self.maxBytes { return flush() }
    if scheduled != nil { return }
    let t = now()
    guard let last = lastFlushAt, t &- last < Self.intervalNs else { return flush() }
    let item = DispatchWorkItem { [weak self] in self?.flush() }
    scheduled = item
    let wait = Int(last &+ Self.intervalNs &- t)
    queue.asyncAfter(deadline: .now() + .nanoseconds(wait), execute: item)
  }

  /// Everything pending, now. Call on `queue`.
  func flush() {
    scheduled?.cancel()
    scheduled = nil
    guard !lengths.isEmpty else { return }
    let out = bytes
    let sizes = lengths
    bytes = Data()
    lengths = []
    lastFlushAt = now()
    emit(out, sizes)
  }
}
