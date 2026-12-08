import Foundation
import Testing

@testable import OpenPocketViewCore

/// Vectors from OpenCine `GimbalAttitudeLayoutTests` (`f1e46d00`, OpenPocketCine#621): the
/// Pocket 3's 49-byte attitude reads continuous native pitch. The desktop facade passes the
/// attitude length to the Rust shell and accepts the continuous range on `0x04/0x14`.
@Suite struct GimbalNativePitchWireTests {
    private func near(_ value: Double?, _ expected: Double) -> Bool {
        value.map { abs($0 - expected) < 1e-9 } == true
    }

    @Test func onlyTheCompactLayoutIsContinuous() {
        #expect(GimbalNativePitchWire(attitudeLength: 49) == .continuous)
        for length in [0, 22, 48, 50, 64] {
            #expect(GimbalNativePitchWire(attitudeLength: length) == .wrapped)
        }
        #expect(GimbalNativePitchWire.maxOffsetDeg == 114)
    }

    @Test func continuousTargetsStopWhenTheReferenceOrLivePoseIsImplausible() {
        let wire = GimbalNativePitchWire.continuous
        #expect(near(wire.target(-176.6, around: 174.4), 183.4))
        #expect(near(wire.target(169.4, around: 174.4), 169.4))
        #expect(near(wire.target(-178.3, around: 174.4), 181.7))
        #expect(wire.target(0, around: 174.4) == nil)
        #expect(wire.target(10, around: 190) == nil)
        #expect(wire.target(10, around: .nan) == nil)
        #expect(wire.wireDeg(183.4, live: -178.3) == 183.4)
        #expect(wire.wireDeg(183.4, live: 20) == nil)
        #expect(wire.wireDeg(183.4, live: 200) == nil)
        #expect(wire.wireDeg(400, live: 179) == nil)
        #expect(
            GimbalNativePitchWire.wrapped.wireDeg(183.4, live: 174.4).map { ($0 * 10).rounded() }
                == -1766)
        #expect(GimbalNativePitchWire.wrapped.target(-176.6, around: 174.4) == -176.6)
    }

    @Test func theTimedTargetKeepsTheWrappedRangeUnlessContinuous() {
        #expect(Commands.gimbalTimedTarget(yawDeg: 0, nativePitchDeg: 183.4, duration: 0.1) == nil)
        let frame = Commands.gimbalTimedTarget(
            yawDeg: 0, nativePitchDeg: 183.4, duration: 0.1, nativePitch: .continuous)
        #expect(frame != nil)
        #expect(frame.map { Int16(bitPattern: UInt16($0.payload[4]) | UInt16($0.payload[5]) << 8) } == 1834)
        #expect(
            Commands.gimbalTimedTarget(
                yawDeg: 0, nativePitchDeg: 300, duration: 0.1, nativePitch: .continuous) == nil)
    }
}
