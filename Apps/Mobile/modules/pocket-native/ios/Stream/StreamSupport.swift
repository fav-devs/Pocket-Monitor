import Foundation

// The few OpenCine core types the ported streaming engine (this folder) uses, reduced to what it
// needs. The destination is parsed and checked in JavaScript (src/core/streaming/destination.ts),
// so here it is plain data. Upstream: OpenCineCore `MonotonicInstant`, OpenCineStreaming
// `StreamDestination` and `StreamOutputFormat` (Apache-2.0).

/// An instant on the process's continuous clock (keeps counting through device sleep).
public struct MonotonicInstant: Hashable, Comparable, Sendable {
    public var sinceReference: Duration
    public init(_ sinceReference: Duration) { self.sinceReference = sinceReference }
    public static let zero = Self(.zero)

    private static let reference = ContinuousClock.now
    public static func now() -> Self { Self(reference.duration(to: .now)) }

    public static func + (lhs: Self, rhs: Duration) -> Self { Self(lhs.sinceReference + rhs) }
    public static func - (lhs: Self, rhs: Self) -> Duration { lhs.sinceReference - rhs.sinceReference }
    public static func < (lhs: Self, rhs: Self) -> Bool { lhs.sinceReference < rhs.sinceReference }
}

/// Where a stream goes. `streamKey` is secret: never logged, never in an error's text.
public struct StreamDestination: Sendable, CustomStringConvertible {
    public let host: String
    public let port: UInt16
    public let app: String
    public let tcURL: String
    public let streamKey: String
    /// `rtmps://` (TLS); false only for a plain `rtmp://` Custom server.
    public let isEncrypted: Bool

    public init(host: String, port: UInt16, app: String, tcURL: String, streamKey: String, isEncrypted: Bool) {
        self.host = host
        self.port = port
        self.app = app
        self.tcURL = tcURL
        self.streamKey = streamKey
        self.isEncrypted = isEncrypted
    }

    /// Never prints the key.
    public var description: String { "\(isEncrypted ? "rtmps" : "rtmp")://\(host):\(port)/\(app)" }
}

/// A frame rate as the encoders read it.
public struct StreamFrameRate: Hashable, Sendable {
    public let doubleValue: Double
    public init(_ value: Double) { doubleValue = value }
}

/// The encoded stream's shape, fixed for the stream's life.
public struct StreamOutputFormat: Hashable, Sendable {
    public var width: Int
    public var height: Int
    public var frameRate: StreamFrameRate
    public var videoBitrateBps: Int
    public var keyframeIntervalSeconds: Int
    public var audioBitrateBps: Int
    public var audioSampleRate: Int
    public var audioChannels: Int

    public init(
        width: Int, height: Int, frameRate: StreamFrameRate, videoBitrateBps: Int, keyframeIntervalSeconds: Int,
        audioBitrateBps: Int, audioSampleRate: Int, audioChannels: Int
    ) {
        self.width = width
        self.height = height
        self.frameRate = frameRate
        self.videoBitrateBps = videoBitrateBps
        self.keyframeIntervalSeconds = keyframeIntervalSeconds
        self.audioBitrateBps = audioBitrateBps
        self.audioSampleRate = audioSampleRate
        self.audioChannels = audioChannels
    }
}
