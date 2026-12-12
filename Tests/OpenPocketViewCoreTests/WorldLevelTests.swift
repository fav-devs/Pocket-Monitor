import Foundation
import Testing

@testable import OpenPocketViewCore

/// The desktop status's world level angles. Vectors from OpenCine `fafc4fc4`
/// (`CameraAngleLevelTests`), matching `Apps/Mobile/src/core/gimbal/worldLevel.test.ts`.
@Suite struct WorldLevelTests {
    private func close(_ a: Double, _ b: Double, _ tolerance: Double = 1e-6) -> Bool {
        abs(a - b) <= tolerance
    }

    private func push(_ q: HeadTrack.Quat, count: Int = 50) -> [UInt8] {
        var p = [UInt8](repeating: 0, count: 50)
        for (offset, value) in [(24, q.x), (28, q.w), (32, q.y), (36, q.z)] {
            let bits = Float(value).bitPattern
            for i in 0..<4 { p[offset + i] = UInt8((bits >> (8 * UInt32(i))) & 0xFF) }
        }
        return Array(p.prefix(count))
    }

    @Test func anglesGiveTheSameGravityAsTheMatchingAttitude() {
        for (tilt, roll) in [(0.0, 0.0), (20, 10), (-35, -25), (-80, 30), (75, -120)] {
            let q = HeadTrack.Quat.axisAngle(x: 1, y: 0, z: 0, deg: -roll)
                .multiply(HeadTrack.Quat.axisAngle(x: 0, y: 0, z: 1, deg: -tilt))
            let a = WorldLevel.gravity(q)
            let b = WorldLevel.gravity(rollDeg: roll, tiltDeg: tilt)
            #expect(close(a.x, b.x) && close(a.y, b.y) && close(a.z, b.z))
            let back = WorldLevel.angles(gravity: b)
            #expect(close(back.rollDeg, roll) && close(back.tiltDeg, tilt))
        }
    }

    @Test func aPushReadsItsRollAndTilt() {
        let q = HeadTrack.Quat.axisAngle(x: 1, y: 0, z: 0, deg: -3)
            .multiply(HeadTrack.Quat.axisAngle(x: 0, y: 0, z: 1, deg: -12))
        let angles = WorldLevel.angles(push(q))
        #expect(angles != nil)
        #expect(close(angles?.rollDeg ?? .nan, 3, 1e-3))
        #expect(close(angles?.tiltDeg ?? .nan, 12, 1e-3))
    }

    @Test func shortOrNonUnitPushesCarryNoLevel() {
        #expect(WorldLevel.angles(push(.identity, count: 39)) == nil)
        #expect(WorldLevel.angles(push(HeadTrack.Quat(w: 2, x: 0, y: 0, z: 0))) == nil)
        #expect(WorldLevel.angles([UInt8](repeating: 0, count: 50)) == nil)
    }
}
