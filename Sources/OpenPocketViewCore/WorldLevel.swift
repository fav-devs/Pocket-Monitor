import Foundation

/// The camera's attitude against gravity from the `0x04/0x05` push, for the LEVEL assist.
///
/// `@24…@39` are float32 LE `x, w, y, z` of a unit quaternion that maps world to camera
/// (camera x forward, y up; world gravity −y). Heading is free (IMU) and unused. Ported from
/// OpenPocketCine #419 (`07384f8`, `WorldLevel.swift`); the angle form, roll and look-up tilt
/// in degrees, is OpenCine `fafc4fc4` (`WorldLevel.gravity(rollDeg:tiltDeg:)`, Apache-2.0).
/// The desktop status carries the angles; the shell's level reading smooths them. TypeScript
/// twin: `Apps/Mobile/src/core/gimbal/worldLevel.ts`.
public enum WorldLevel {
    /// The attitude quaternion, or nil when the push is short or not a unit quaternion.
    public static func attitude(_ payload: [UInt8]) -> HeadTrack.Quat? {
        guard payload.count >= 40 else { return nil }
        func f32(_ offset: Int) -> Double {
            var bits: UInt32 = 0
            for i in 0..<4 { bits |= UInt32(payload[offset + i]) << (8 * i) }
            return Double(Float(bitPattern: bits))
        }
        let q = HeadTrack.Quat(w: f32(28), x: f32(24), y: f32(32), z: f32(36))
        let norm = (q.w * q.w + q.x * q.x + q.y * q.y + q.z * q.z).squareRoot()
        guard norm.isFinite, abs(norm - 1) <= 1e-3 else { return nil }
        return q
    }

    /// Unit gravity (down) in the camera frame.
    public static func gravity(_ q: HeadTrack.Quat) -> (x: Double, y: Double, z: Double) {
        q.rotate((0, -1, 0))
    }

    /// Unit gravity in the camera frame from a roll and look-up tilt in degrees: the inverse
    /// of `angles(gravity:)`.
    public static func gravity(rollDeg: Double, tiltDeg: Double) -> (x: Double, y: Double, z: Double) {
        let roll = rollDeg * .pi / 180
        let tilt = tiltDeg * .pi / 180
        return (-sin(tilt), -cos(tilt) * cos(roll), cos(tilt) * sin(roll))
    }

    /// Picture roll and look-up tilt of a gravity vector in degrees, unsmoothed and unflipped:
    /// the level gauges' own maths.
    public static func angles(gravity g: (x: Double, y: Double, z: Double)) -> (
        rollDeg: Double, tiltDeg: Double
    ) {
        let roll = atan2(g.z, -g.y) * 180 / .pi
        let tilt = -asin(min(1, max(-1, g.x))) * 180 / .pi
        return (roll, tilt)
    }

    /// The push's roll and look-up tilt, or nil when it carries no unit quaternion.
    public static func angles(_ payload: [UInt8]) -> (rollDeg: Double, tiltDeg: Double)? {
        attitude(payload).map { angles(gravity: gravity($0)) }
    }
}
