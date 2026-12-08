import Foundation

/// How the gimbal reads the native pitch of a `0x04/0x14` absolute target, per `0x04/0x05`
/// attitude layout. Native pitch is about 180° at level, so small tilts cross the ±180° wrap of
/// the reported value.
///
/// Ported from OpenCine `GimbalNativePitchWire` (`f1e46d00`, OpenPocketCine#621, Apache-2.0).
/// The desktop facade carries the attitude length across the ABI so the Rust shell picks the
/// same convention (`pm-controller` `moves.rs`).
public enum GimbalNativePitchWire: Sendable, Equatable {
    /// Targets go out in ±180°; this firmware turns the short way across the wrap.
    case wrapped
    /// This firmware drives straight to the number it is sent: a target stays continuous with
    /// the reference it is relative to, never wrapped to the far side.
    case continuous

    /// The Pocket 3's compact attitude layout on current firmware. Yaw `@4`, native pitch `@0`
    /// and display pitch `@20` match the 50-byte layout.
    public static let compactAttitudeLength = 49

    /// The convention a body pushing `attitudeLength`-byte attitude reads. Only the compact
    /// layout is continuous; every other length keeps the wrapped wire it always had.
    public init(attitudeLength: Int) {
        self = attitudeLength == Self.compactAttitudeLength ? .continuous : .wrapped
    }

    /// The farthest a native target may sit from its reference or the live pitch: the declared
    /// tilt reach, as native pitch moves 1° per 1° of display tilt. Under half a turn, so the
    /// continuous value is unambiguous.
    public static let maxOffsetDeg = HeadTrack.Reach.tiltMaxDeg - HeadTrack.Reach.tiltMinDeg

    /// Native pitch values the wire accepts in this convention.
    public var range: ClosedRange<Double> {
        switch self {
        case .wrapped: -180...180
        case .continuous: (-180 - Self.maxOffsetDeg)...(180 + Self.maxOffsetDeg)
        }
    }

    /// `target` expressed beside `reference`, the reported native pitch it is relative to (the
    /// pose at Start). `.wrapped` keeps it as is. `nil` when the reference is outside the
    /// reported range or the offset exceeds `maxOffsetDeg`.
    public func target(_ target: Double, around reference: Double) -> Double? {
        guard target.isFinite, reference.isFinite else { return nil }
        switch self {
        case .wrapped:
            return target
        case .continuous:
            guard (-180...180).contains(reference) else { return nil }
            let offset = GimbalMoveEngine.wrapAngle(target - reference)
            guard abs(offset) <= Self.maxOffsetDeg else { return nil }
            return reference + offset
        }
    }

    /// The native pitch to send for `target` while the gimbal reports `live`. `.wrapped` folds a
    /// continuous target back into ±180°, so its bytes match a wrapped one. `.continuous` sends
    /// the target as is when it lies within `maxOffsetDeg` of `live`; otherwise `nil`.
    public func wireDeg(_ target: Double, live: Double) -> Double? {
        guard target.isFinite, live.isFinite else { return nil }
        switch self {
        case .wrapped:
            return (-180...180).contains(target) ? target : GimbalMoveEngine.wrapAngle(target)
        case .continuous:
            guard (-180...180).contains(live), range.contains(target),
                abs(GimbalMoveEngine.wrapAngle(target - live)) <= Self.maxOffsetDeg
            else { return nil }
            return target
        }
    }
}
