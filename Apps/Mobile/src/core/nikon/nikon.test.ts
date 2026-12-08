/**
 * Vectors from OpenCine `Tests/OpenCineNikonTests` (PTPIPPacketTests, PTPIPHandshakeTests,
 * PTPIPTransactionTests, PTPDeviceInfoTests, LiveViewHeaderTests) and the shared
 * `Fixtures/nikon-picker-ladders.tsv` (Apache-2.0, cb2c865).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  NIKON_INITIATOR_GUID,
  NIKON_INITIATOR_NAME,
  NIKON_IRIS_LADDER,
  NIKON_ISO_LADDER,
  NIKON_SHUTTER_ANGLE_LADDER,
  NIKON_SHUTTER_SPEED_LADDER,
  NikonOperationPolicy,
  NikonProp,
  PtpDataPhase,
  PtpIpError,
  PtpIpPacketType,
  PtpIpStreamParser,
  PtpOp,
  cameraDisplayName,
  collectTransaction,
  encodeFriendlyName,
  encodePacket,
  endDataPayload,
  eventRecordState,
  exposureBiasStops,
  initCommandRequestPayload,
  initEventRequestPayload,
  isoWrites,
  kelvinWrites,
  liveViewJpegRange,
  movieFocusModeLabel,
  operationRequestPayload,
  pairingInfoResult,
  pairingPin,
  parseDeviceInfo,
  parseInitCommandAck,
  parseInitFail,
  parseLiveViewHeader,
  parseNikonEventList,
  parseOperationResponse,
  parsePacket,
  parseStorageInfo,
  resolvedInitiatorGuid,
  savedProfileProbe,
  sessionScript,
  shutterAngleLabel,
  shutterDenom,
  shutterSpeedLabel,
  shutterWrite,
  signedDegrees,
  startDataPayload,
  whiteBalanceModeCode,
  whiteBalanceModeLabel,
  irisLabel,
  rotationDisplayDegrees,
} from './index';

const arr = (u: Uint8Array) => Array.from(u);

describe('PTP/IP packets', () => {
  it('serializes length, type and payload little-endian', () => {
    expect(arr(encodePacket(PtpIpPacketType.initCommandRequest, [0xaa, 0xbb]))).toEqual([10, 0, 0, 0, 1, 0, 0, 0, 0xaa, 0xbb]);
  });
  it('parses type and payload', () => {
    const p = parsePacket([12, 0, 0, 0, 5, 0, 0, 0, 1, 0, 0, 0]);
    expect(p.type).toBe(PtpIpPacketType.initFail);
    expect(arr(p.payload)).toEqual([1, 0, 0, 0]);
  });
  it('parses a liveness probe and builds its answer', () => {
    const probe = parsePacket([8, 0, 0, 0, 0x0d, 0, 0, 0]);
    expect(probe.type).toBe(PtpIpPacketType.probeRequest);
    expect(probe.payload.length).toBe(0);
    expect(arr(encodePacket(PtpIpPacketType.probeResponse))).toEqual([8, 0, 0, 0, 0x0e, 0, 0, 0]);
  });
  it('rejects a short header and a truncated payload', () => {
    expect(() => parsePacket([1, 2, 3, 4])).toThrow(PtpIpError);
    expect(() => parsePacket([12, 0, 0, 0, 5, 0, 0, 0, 1, 0])).toThrow(/expected 12 bytes, got 10/);
  });
  it('reassembles packets from arbitrary stream chunks', () => {
    const a = encodePacket(PtpIpPacketType.operationResponse, [0x01, 0x20, 2, 0, 0, 0]);
    const b = encodePacket(PtpIpPacketType.event, [0x06, 0x40, 0, 0, 0, 0, 0xaa, 0xd1, 0, 0]);
    const stream = new Uint8Array([...a, ...b]);
    const parser = new PtpIpStreamParser();
    expect(parser.feed(stream.slice(0, 5))).toEqual([]);
    const first = parser.feed(stream.slice(5, a.length + 3));
    expect(first.map((p) => p.type)).toEqual([PtpIpPacketType.operationResponse]);
    const second = parser.feed(stream.slice(a.length + 3));
    expect(second.map((p) => p.type)).toEqual([PtpIpPacketType.event]);
    expect(parser.pending).toBe(0);
  });
});

describe('PTP/IP Init handshake', () => {
  it('encodes the friendly name as UTF-16LE with a terminator', () => {
    expect(arr(encodeFriendlyName('ZR'))).toEqual([0x5a, 0x00, 0x52, 0x00, 0x00, 0x00]);
  });
  it('builds the Init_Command_Request payload', () => {
    const guid = Uint8Array.from({ length: 16 }, (_, i) => i);
    const p = initCommandRequestPayload(guid, 'ZR');
    expect(arr(p.slice(0, 16))).toEqual(arr(guid));
    expect(arr(p.slice(16, 22))).toEqual([0x5a, 0x00, 0x52, 0x00, 0x00, 0x00]);
    expect(arr(p.slice(22, 26))).toEqual([0x00, 0x00, 0x01, 0x00]);
  });
  it('keeps the qualified initiator identity and a valid persisted one', () => {
    expect(arr(NIKON_INITIATOR_GUID)).toEqual([0x4f, 0x70, 0x65, 0x6e, 0x5a, 0x43, 0x69, 0x6e, 0x65, 0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66]);
    expect(NIKON_INITIATOR_NAME).toBe('WTU-iPhone');
    const legacy = [0x5a, 0x43, 0x69, 0x6e, 0x65, 0x43, 0x74, 0x72, 0x6c, 0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66];
    expect(arr(resolvedInitiatorGuid(legacy))).toEqual(legacy);
    expect(resolvedInitiatorGuid(null)).toBe(NIKON_INITIATOR_GUID);
    expect(resolvedInitiatorGuid(new Uint8Array(8))).toBe(NIKON_INITIATOR_GUID);
  });
  it('rejects a GUID that is not 16 bytes', () => {
    expect(() => initCommandRequestPayload(new Uint8Array(8), 'ZR')).toThrow(/16 bytes \(got 8\)/);
  });
  it('parses the Init_Command_Ack connection number and camera name', () => {
    const payload = [0x78, 0x56, 0x34, 0x12, ...Array.from({ length: 16 }, (_, i) => i), 0x5a, 0x00, 0x52, 0x00, 0x5f, 0x00, 0x36, 0x00, 0x00, 0x00];
    expect(parseInitCommandAck(payload)).toEqual({ connectionNumber: 0x12345678, cameraName: 'ZR_6' });
    expect(() => parseInitCommandAck([1, 2, 3])).toThrow(PtpIpError);
  });
  it('maps Init_Fail reasons', () => {
    expect(parseInitFail([1, 0, 0, 0]).reason).toBe('rejectedInitiator');
    expect(parseInitFail([2, 0, 0, 0]).reason).toBe('busy');
    expect(parseInitFail([0x7f, 0, 0, 0]).reason).toBe('unknown');
    expect(() => parseInitFail([1, 2])).toThrow(PtpIpError);
  });
  it('builds the Init_Event_Request payload', () => {
    expect(arr(initEventRequestPayload(0x12345678))).toEqual([0x78, 0x56, 0x34, 0x12]);
  });
  it('builds the session script without and with pairing', () => {
    const plain = sessionScript(false);
    expect(plain.map((r) => r.operationCode)).toEqual([PtpOp.openSession, PtpOp.changeApplicationMode, PtpOp.getDevicePropValueEx, PtpOp.getDeviceInfo]);
    expect(plain.map((r) => r.transactionId)).toEqual([0, 1, 2, 3]);
    expect(plain[0].parameters).toEqual([1]);
    expect(plain[2].parameters).toEqual([NikonProp.movieRecProhibitionCondition]);
    const pairing = sessionScript(true);
    expect(pairing.map((r) => r.operationCode)).toEqual([
      PtpOp.openSession,
      PtpOp.getPairingInfo,
      PtpOp.confirmPairing,
      PtpOp.changeApplicationMode,
      PtpOp.getDevicePropValueEx,
      PtpOp.getDeviceInfo,
    ]);
    expect(pairing[1].dataPhase).toBe(PtpDataPhase.dataIn);
    expect(pairing[2].parameters).toEqual([0x2001]);
  });
  it('resolves the saved-profile probe and the pairing-info wait', () => {
    expect(savedProfileProbe(0x2001)).toBe('accepted');
    expect(savedProfileProbe(0xffff)).toBe('requiresPairing');
    expect(pairingInfoResult(0x2001, 0)).toBe('waitForChallenge');
    expect(pairingInfoResult(0x2001, 8)).toBe('promptUser');
  });
  it('extracts the pairing code in every observed encoding', () => {
    expect(pairingPin([0x5a, 0x52, 0x20, 0x31, 0x32, 0x33, 0x34])).toBe('1234');
    expect(pairingPin([0x31, 0, 0x32, 0, 0x33, 0, 0x34, 0])).toBe('1234');
    expect(pairingPin([0, 0x36, 0, 0x37, 0, 0x38, 0, 0x39])).toBe('6789');
    expect(pairingPin([4, 0, 0, 0, 1, 2, 3, 4])).toBe('1234');
    expect(pairingPin([4, 0, 0, 0, 0xe1, 0x10])).toBe('4321');
    expect(pairingPin([0x12, 0x34])).toBe('1234');
    expect(pairingPin([0xff, 0xfe, 0xfd])).toBeNull();
  });
});

describe('PTP operations and transactions', () => {
  it('encodes an operation request', () => {
    const p = operationRequestPayload({ dataPhase: PtpDataPhase.dataIn, operationCode: PtpOp.getDevicePropValue, transactionId: 7, parameters: [0xd1aa] });
    expect(arr(p)).toEqual([3, 0, 0, 0, 0x15, 0x10, 7, 0, 0, 0, 0xaa, 0xd1, 0, 0]);
  });
  it('parses an operation response with parameters', () => {
    expect(parseOperationResponse([0x01, 0x20, 2, 0, 0, 0, 9, 0, 0, 0])).toEqual({ responseCode: 0x2001, transactionId: 2, parameters: [9] });
  });
  it('strips data prefixes and returns the response', () => {
    const r = collectTransaction([
      { type: PtpIpPacketType.startData, payload: Uint8Array.from([2, 0, 0, 0, 5, 0, 0, 0, 0, 0, 0, 0]) },
      { type: PtpIpPacketType.data, payload: Uint8Array.from([2, 0, 0, 0, 0xaa, 0xbb]) },
      { type: PtpIpPacketType.endData, payload: Uint8Array.from([2, 0, 0, 0, 0xcc]) },
      { type: PtpIpPacketType.operationResponse, payload: Uint8Array.from([0x01, 0x20, 2, 0, 0, 0]) },
    ]);
    expect(r.response.responseCode).toBe(0x2001);
    expect(r.response.transactionId).toBe(2);
    expect(arr(r.data)).toEqual([0xaa, 0xbb, 0xcc]);
  });
  it('rejects short data, unexpected packets and a missing response', () => {
    expect(() => collectTransaction([{ type: PtpIpPacketType.data, payload: Uint8Array.from([1, 2, 3]) }])).toThrow(/too short \(3 bytes\)/);
    expect(() => collectTransaction([{ type: PtpIpPacketType.event, payload: new Uint8Array() }])).toThrow(/unexpected/);
    expect(() => collectTransaction([{ type: PtpIpPacketType.startData, payload: new Uint8Array(12) }])).toThrow(/without an Operation_Response/);
  });
  it('builds the data-out phase payloads', () => {
    expect(arr(startDataPayload(5, 2))).toEqual([5, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0]);
    expect(arr(endDataPayload(5, [0x34, 0x12]))).toEqual([5, 0, 0, 0, 0x34, 0x12]);
  });
});

function ptpString(value: string): number[] {
  if (!value) return [0];
  const out = [value.length + 1];
  for (const ch of value) out.push(ch.charCodeAt(0) & 0xff, ch.charCodeAt(0) >> 8);
  return [...out, 0, 0];
}

describe('PTP datasets', () => {
  it('extracts the DeviceInfo identity strings', () => {
    const bytes = [100, 0, 10, 0, 0, 0, 100, 0, ...ptpString(''), 0, 0];
    bytes.push(2, 0, 0, 0, 0x01, 0x10, 0x35, 0x94); // operations: 0x1001, 0x9435
    for (let i = 0; i < 4; i++) bytes.push(0, 0, 0, 0);
    bytes.push(...ptpString('Nikon'), ...ptpString('ZR'), ...ptpString('1.0'), ...ptpString('ABC123'));
    const info = parseDeviceInfo(bytes);
    expect(info).toMatchObject({ manufacturer: 'Nikon', model: 'ZR', deviceVersion: '1.0', serialNumber: 'ABC123' });
    expect(info.operationsSupported.has(0x9435)).toBe(true);
    const policy = new NikonOperationPolicy(info.operationsSupported);
    expect(policy.appModeViaOperation).toBe(true);
    expect(policy.supportsPairing).toBe(false);
    expect(new NikonOperationPolicy(new Set()).supportsPairing).toBe(true);
  });
  it('prefers the camera-assigned name and normalises Nikon Corporation', () => {
    expect(cameraDisplayName('ZR_6001234', 'Nikon Corporation', 'ZR')).toBe('ZR_6001234');
    expect(cameraDisplayName('', 'Nikon Corporation', 'ZR')).toBe('Nikon ZR');
  });
  it('parses storage info and the Nikon event list', () => {
    const si = new Array(26).fill(0);
    si[6] = 0x00; si[7] = 0x00; si[8] = 0x00; si[9] = 0x40; // 0x40000000
    si[14] = 0x00; si[15] = 0x00; si[16] = 0x00; si[17] = 0x10;
    si[22] = 0xff; si[23] = 0xff; si[24] = 0xff; si[25] = 0xff;
    expect(parseStorageInfo(si)).toEqual({ totalBytes: 0x40000000, freeBytes: 0x10000000, freeImages: null });
    expect(parseStorageInfo([1, 2])).toBeNull();
    const events = parseNikonEventList([2, 0, 0, 0, 0x0a, 0xc1, 0, 0, 0x06, 0x40, 1, 0, 0xaa, 0xd1, 0, 0]);
    expect(events.map((e) => e.code)).toEqual([0xc10a, 0x4006]);
    expect(events[1].parameters).toEqual([0xd1aa]);
    expect(eventRecordState(events[0])).toBe('recording');
    expect(eventRecordState({ code: 0xc108, transactionId: 0, parameters: [] })).toBe('standby');
  });
});

function header(recState: number, roll: number, pitch: number, yaw: number): number[] {
  const b = new Array(1024).fill(0);
  b[828] = recState;
  const be = (v: number, o: number) => {
    b[o] = (v >>> 24) & 0xff;
    b[o + 1] = (v >>> 16) & 0xff;
    b[o + 2] = (v >>> 8) & 0xff;
    b[o + 3] = v & 0xff;
  };
  be(roll >>> 0, 840);
  be(pitch >>> 0, 844);
  be(yaw >>> 0, 848);
  return b;
}
const fixed = (d: number) => Math.round(d * 65536) >>> 0;

describe('Live view object', () => {
  it('reads the record state byte', () => {
    expect(parseLiveViewHeader(header(1, 0, 0, 0)).isRecording).toBe(true);
    expect(parseLiveViewHeader(header(0, 0, 0, 0)).isRecording).toBe(false);
  });
  it('decodes 16.16 level angles and marks missing ones', () => {
    const l = parseLiveViewHeader(header(0, fixed(10.5), fixed(2), fixed(3.25))).level!;
    expect(l.roll).toBeCloseTo(10.5, 3);
    expect(l.pitch).toBeCloseTo(2, 3);
    expect(l.yaw).toBeCloseTo(3.25, 3);
    expect(parseLiveViewHeader(header(0, 0xffffffff, fixed(2), 0)).level).toBeNull();
    const missing = parseLiveViewHeader(header(0, fixed(10), 0xffffffff, 0xffffffff)).level!;
    expect(missing).toMatchObject({ roll: 10, pitch: 0, yaw: 0, hasPitch: false, hasYaw: false });
    expect(parseLiveViewHeader(header(0, 0x00ffffff, 0, 0)).level!.roll).toBeCloseTo(0x00ffffff / 65536, 4);
  });
  it('wraps signed degrees and maps rotation', () => {
    expect(signedDegrees(0.5)).toBeCloseTo(0.5);
    expect(signedDegrees(359.5)).toBeCloseTo(-0.5);
    expect(signedDegrees(180)).toBe(180);
    expect(signedDegrees(270)).toBe(-90);
    const rot = (v: number, len = 1024) => {
      const b = new Array(len).fill(0);
      if (len > 839) b[839] = v;
      return parseLiveViewHeader(b).rotation;
    };
    expect([0, 1, 2, 3].map((v) => rot(v))).toEqual(['landscape', 'portraitGripUp', 'portraitGripDown', 'upsideDown']);
    expect(rot(7)).toBe('landscape');
    expect(rot(1, 512)).toBe('landscape');
    expect(rotationDisplayDegrees('portraitGripUp')).toBe(-90);
  });
  it('caps a gen-1 header at its JPEG', () => {
    const b = new Array(1024).fill(0x02);
    b.fill(0, 0, 512);
    b[512] = 0xff;
    b[513] = 0xd8;
    b[828] = 1;
    const h = parseLiveViewHeader(b);
    expect(h.rotation).toBe('landscape');
    expect(h.isRecording).toBeNull();
    expect(h.sound).toBeNull();
    expect(h.level).toBeNull();
  });
  it('finds the JPEG after a gen-1 or gen-3 header and reads timecode', () => {
    const obj = (len: number, edit: (b: number[]) => void = () => {}) => {
      const b = new Array(len).fill(0);
      edit(b);
      return [...b, 0xff, 0xd8, 0xff, ...new Array(1024).fill(1)];
    };
    const gen1 = obj(512);
    expect(liveViewJpegRange(gen1)).toEqual({ start: 512, end: gen1.length });
    expect(parseLiveViewHeader(gen1).timecode).toBeNull();
    const gen3 = obj(1024, (b) => {
      b[828] = 1;
      b[831] = 1;
      b[832] = 1; b[833] = 2; b[834] = 3; b[835] = 4;
    });
    expect(liveViewJpegRange(gen3)!.start).toBe(1024);
    expect(parseLiveViewHeader(gen3)).toMatchObject({ isRecording: true, timecode: { on: true, hour: 1, minute: 2, second: 3, frame: 4 } });
    expect(parseLiveViewHeader(obj(1024)).timecode!.on).toBe(false);
  });
});

describe('Nikon properties', () => {
  const ladders = new Map<string, string[]>();
  for (const line of readFileSync(path.join(__dirname, 'fixtures/nikon-picker-ladders.tsv'), 'utf8').split('\n')) {
    const cols = line.split('\t');
    if (cols[0] === 'ladder') ladders.set(cols[1], cols.slice(2));
  }
  it('matches the shared picker ladders', () => {
    expect(NIKON_SHUTTER_SPEED_LADDER).toEqual(ladders.get('shutter.speed'));
    expect(NIKON_SHUTTER_ANGLE_LADDER).toEqual(ladders.get('shutter.angle'));
    expect(NIKON_ISO_LADDER.map(String)).toEqual(ladders.get('still.iso'));
    expect(NIKON_IRIS_LADDER).toEqual(ladders.get('still.iris'));
  });
  it('decodes shutter, iris, WB and focus values', () => {
    expect(shutterSpeedLabel((1 << 16) | 50)).toBe('1/50');
    expect(shutterSpeedLabel((2 << 16) | 1)).toBe('2s');
    expect(shutterSpeedLabel(0)).toBe('—');
    expect(shutterDenom((1 << 16) | 13000)).toBe(13000);
    expect(shutterAngleLabel(18000)).toBe('180°');
    expect(shutterAngleLabel(560)).toBe('5.6°');
    expect(irisLabel(280)).toBe('f/2.8');
    expect(irisLabel(0xffff)).toBe('—');
    expect(whiteBalanceModeLabel(0x8012)).toBe('Color temp');
    expect(whiteBalanceModeCode('Cloudy')).toBe(0x8010);
    expect(movieFocusModeLabel(3)).toBe('MF');
    expect(exposureBiasStops(-700)).toBeCloseTo(-0.7);
    expect(exposureBiasStops(9000)).toBeNull();
  });
  it('builds writes the body accepts', () => {
    const iso = isoWrites(800, true);
    expect(iso.map((w) => w.property)).toEqual([NikonProp.movieISOAutoControl, NikonProp.movieExposureIndex]);
    expect(arr(iso[1].data)).toEqual([0x20, 0x03, 0, 0]);
    expect(isoWrites(800, false)).toHaveLength(1);
    const kelvin = kelvinWrites(5600);
    expect(kelvin.map((w) => [w.property, arr(w.data)])).toEqual([
      [NikonProp.movieWhiteBalance, [0x12, 0x80]],
      [NikonProp.movieWBColorTemp, [0xe0, 0x15]],
    ]);
    expect(arr(shutterWrite({ denom: 50 }, 'speed')!.data)).toEqual([50, 0, 1, 0]);
    expect(shutterWrite({ denom: 50 }, 'angle')).toBeNull();
    expect(shutterWrite({ angle: 180 }, 'speed')).toBeNull();
    expect(arr(shutterWrite({ angle: 180 }, null)!.data)).toEqual([0x50, 0x46, 0, 0]);
  });
});
