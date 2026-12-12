import COpcDesktop
import Foundation
import Testing

/// The Rust host declares its own `#[repr(C)]` mirrors of these records. Its `layout`
/// tests assert the same numbers, so a field added on one side fails on both.
@Suite
struct DesktopAbiLayoutTests {
    @Test
    func messageHeaderLayoutIsStable() {
        #expect(MemoryLayout<OpcRelayMessageHeader>.size == 16)
        #expect(MemoryLayout<OpcRelayMessageHeader>.alignment == 4)
        #expect(MemoryLayout<OpcRelayMessageHeader>.offset(of: \.kind) == 0)
        #expect(MemoryLayout<OpcRelayMessageHeader>.offset(of: \.payload_offset) == 4)
        #expect(MemoryLayout<OpcRelayMessageHeader>.offset(of: \.payload_len) == 8)
        #expect(MemoryLayout<OpcRelayMessageHeader>.offset(of: \.consumed) == 12)
    }

    @Test
    func blobSplitAndFrameMetaLayoutIsStable() {
        #expect(MemoryLayout<OpcRelayBlobSplit>.size == 16)
        #expect(MemoryLayout<OpcRelayFrameMeta>.size == 32)
        #expect(MemoryLayout<OpcRelayFrameMeta>.alignment == 8)
        #expect(MemoryLayout<OpcRelayFrameMeta>.offset(of: \.encoded_at) == 24)
    }

    @Test
    func stateLayoutIsStable() {
        #expect(OPC_RELAY_TEXT_CAP == 64)
        #expect(OPC_RELAY_REASON_CAP == 256)
        #expect(OPC_RELAY_OPTIONS_CAP == 64)
        #expect(MemoryLayout<OpcRelayState>.size == 1312)
        #expect(MemoryLayout<OpcRelayState>.offset(of: \.iso_indices) == 32)
        #expect(MemoryLayout<OpcRelayState>.offset(of: \.format) == 800)
    }

    @Test
    func smallRecordLayoutIsStable() {
        #expect(MemoryLayout<OpcRelayJoinDenied>.size == 260)
        #expect(MemoryLayout<OpcRelayControlToken>.size == 68)
        #expect(MemoryLayout<OpcRelayHello>.size == 132)
        #expect(MemoryLayout<OpcRelayFocusPoint>.size == 8)
        #expect(MemoryLayout<OpcRelayProtocolInfo>.size == 112)
    }

    /// The numbers `opc-core-sys`'s layout tests assert for the status and watchdog records.
    @Test
    func statusAndWatchdogLayoutIsStable() {
        #expect(MemoryLayout<OpcCameraStatus>.size == 968)
        #expect(MemoryLayout<OpcCameraStatus>.offset(of: \.gimbal_attitude_length) == 952)
        #expect(MemoryLayout<OpcCameraStatus>.offset(of: \.level_roll_hundredth) == 956)
        #expect(MemoryLayout<OpcCameraStatus>.offset(of: \.level_seq) == 964)
        #expect(MemoryLayout<OpcWatchdogSnapshot>.size == 144)
        #expect(MemoryLayout<OpcWatchdogSnapshot>.alignment == 8)
        #expect(MemoryLayout<OpcWatchdogSnapshot>.offset(of: \.seconds_since_last_irap) == 96)
        #expect(MemoryLayout<OpcWatchdogSnapshot>.offset(of: \.flow_healthy) == 104)
        #expect(MemoryLayout<OpcWatchdogSnapshot>.offset(of: \.repair_blocked) == 140)
    }
}
