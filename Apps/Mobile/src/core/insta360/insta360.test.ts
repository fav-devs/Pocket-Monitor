/**
 * Vectors from OpenCine `Tests/Insta360ProtocolTests/{ProtocolTests,LunaControlTests}.swift`
 * (Apache-2.0, cb2c865). Sanitized captures: no camera or client identifiers, passwords or key
 * material. The scheme-3 vector checks byte placement only; no crypto runs here.
 */
import { describe, expect, it } from 'vitest';
import { concat, fromHex, utf8Encode } from '../bytes';
import {
  authorizationCheck,
  authorizationStatus,
  cameraPublicKey,
  captureStatus,
  deviceInformation,
  deviceStatus,
  deviceInformationRequest,
  encryptionSchemes,
  exposureBiasStops,
  fileListRequest,
  fileListURIs,
  getOptions,
  getPhotographyOptions,
  gimbalAngle,
  gimbalControl,
  gimbalFlipRequest,
  gimbalGetAngleRequest,
  gimbalMove,
  gimbalRecenterRequest,
  gimbalReleaseRequest,
  gimbalSetAngle,
  gimbalStick,
  heartbeat,
  keyExchangeRequest,
  LunaCommand,
  LunaMediaPacket,
  LunaPhotographyType,
  LunaRequest,
  LUNA_MODEL,
  LUNA_TCP_PREFACE,
  openTracking,
  photographyReading,
  remainingTimeRequest,
  requestAuthorization,
  setAFMode,
  setExposureBias,
  setFaceMetering,
  setManualExposure,
  setPhotographyOptions,
  setPhotographyValue,
  setRecordResolution,
  setTapFocus,
  setVideoExposure,
  setZoomScale,
  shootingModeProbe,
  startCaptureFor,
  startLiveRequest,
  statusRequest,
  stopCaptureFor,
  validateAuthorizationNotification,
  wifiCredentials,
  wifiCredentialsRequest,
} from './luna';
import { pbBlob, pbDouble, pbInteger, ProtoMessage, zigzag32 } from './protobuf';
import { LunaRequestCounter, ucd2Checksum, Ucd2Frame, Ucd2Message, Ucd2Reassembler } from './ucd2';
import { identifyLuna, LUNA_ULTRA } from './lunaModel';

const hex = (s: string) => fromHex(s.replace(/\s+/g, ''));
const toHex = (b: ArrayLike<number>) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

const getOptionsFrame = hex('55434432010c04100f0000000800020100008000000830080f080b7c008e7c');
const greeting = hex('55434432010c050100000000112834b2');
const liveStart = hex('55434432010c0452150000000100024d000080000010012080f702382b500e6001e497c1ce');

/** Independent bit-round implementation, used only to build malformed synthetic inputs. */
function referenceChecksum(data: ArrayLike<number>): number {
  let v = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    v = (v ^ data[i]) >>> 0;
    for (let r = 0; r < 32; r++) v = ((v << 1) ^ (v & 0x80000000 ? 0x04c11db7 : 0)) >>> 0;
  }
  return v;
}

function checked(data: Uint8Array): Uint8Array {
  const c = referenceChecksum(data);
  return concat(data, [c & 0xff, (c >>> 8) & 0xff, (c >>> 16) & 0xff, c >>> 24]);
}

function syntheticFrame(type = 4, payload: Uint8Array = new Uint8Array(), extra: Uint8Array = new Uint8Array()): Uint8Array {
  const n = payload.length;
  const packet = Uint8Array.from([0x55, 0x43, 0x44, 0x32, 1, 12 + extra.length, type, 0, n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, n >>> 24]);
  return checked(concat(packet, extra, payload));
}

describe('UCD2 framing', () => {
  it('reads the captured checksums and messages', () => {
    expect(ucd2Checksum(getOptionsFrame, 0, getOptionsFrame.length - 4)).toBe(0x7c8e007c);
    const frame = Ucd2Frame.validating(getOptionsFrame);
    const message = frame.plainMessage()!;
    expect(message.code).toBe(8);
    expect(message.identifier).toBe(1);
    expect(message.identifierFlags).toBe(0x80000000);
    expect(message.contentType).toBe(2);
    expect(message.reserved).toBe(0);
    expect(toHex(message.body)).toBe('0830080f080b');
    expect(toHex(message.payload)).toBe(toHex(frame.payload));
    expect(toHex(Ucd2Frame.plain(4, 0x10, message.payload).raw)).toBe(toHex(getOptionsFrame));
  });

  it('encodes the captured live request, heartbeat and preface exactly', () => {
    expect(toHex(startLiveRequest.plainFrame(77, 0x52).raw)).toBe(toHex(liveStart));
    expect(toHex(heartbeat(1).raw)).toBe(toHex(greeting));
    expect(toHex(LUNA_TCP_PREFACE)).toBe('11000000060000affaaffaaffaaffaaffa');
  });

  it('matches the independent checksum vector', () => {
    const data = Uint8Array.from({ length: 65536 }, (_, i) => i & 0xff);
    expect(ucd2Checksum(data)).toBe(0x582a0f28);
    for (const count of [0, 1, 7, 257]) expect(ucd2Checksum(data, 0, count)).toBe(referenceChecksum(data.subarray(0, count)));
  });

  it('reassembles at every fragmentation point and from coalesced frames', () => {
    for (let split = 1; split < getOptionsFrame.length; split++) {
      const parser = new Ucd2Reassembler();
      expect(parser.feed(getOptionsFrame.subarray(0, split))).toEqual([]);
      const frames = parser.feed(concat(getOptionsFrame.subarray(split), greeting, liveStart));
      expect(frames.map((f) => toHex(f.raw))).toEqual([getOptionsFrame, greeting, liveStart].map(toHex));
      expect(parser.pendingByteCount).toBe(0);
      expect(parser.badChecksums).toBe(0);
    }
    const byteParser = new Ucd2Reassembler();
    const frames = Array.from(concat(getOptionsFrame, liveStart)).flatMap((b) => byteParser.feed([b]));
    expect(frames.map((f) => toHex(f.raw))).toEqual([getOptionsFrame, liveStart].map(toHex));
  });

  it('accepts non-zero-based slices', () => {
    const padded = concat([0, 0, 0], getOptionsFrame);
    const slice = padded.subarray(3);
    expect(Ucd2Frame.validating(slice).plainMessage()?.code).toBe(8);
    expect(new Ucd2Reassembler().feed(slice).map((f) => toHex(f.raw))).toEqual([toHex(getOptionsFrame)]);
    expect(new ProtoMessage(concat([0], hex('0803')).subarray(1)).unsigned(1)).toBe(3);
  });

  it('recovers from corruption and noise with exact diagnostics', () => {
    const damaged = getOptionsFrame.slice();
    damaged[21] ^= 1;
    const parser = new Ucd2Reassembler();
    const frames = parser.feed(concat(utf8Encode('noise'), damaged, liveStart));
    expect(frames.map((f) => toHex(f.raw))).toEqual([toHex(liveStart)]);
    expect(parser.badChecksums).toBe(1);
    expect(parser.discardedBytes).toBe(5 + damaged.length);
    expect(parser.pendingByteCount).toBe(0);
  });

  it('does not let oversized or invalid headers hold the following frame', () => {
    for (const header of ['55434432010c0400ffffffff', '55434432020c040000000000', '55434432010b040000000000']) {
      const parser = new Ucd2Reassembler(128);
      expect(parser.feed(concat(hex(header), greeting)).map((f) => toHex(f.raw))).toEqual([toHex(greeting)]);
      expect(parser.rejectedHeaders).toBe(1);
    }
  });

  it('keeps pending state bounded on large input', () => {
    const parser = new Ucd2Reassembler(128);
    const input = concat(new Uint8Array(20000), new Uint8Array(1000).fill(0x55), ...Array.from({ length: 100 }, () => getOptionsFrame), liveStart.subarray(0, 17));
    expect(parser.feed(input).length).toBe(100);
    expect(parser.pendingByteCount).toBe(17);
    expect(parser.feed(liveStart.subarray(17)).map((f) => toHex(f.raw))).toEqual([toHex(liveStart)]);
  });

  it('validates frames and messages strictly', () => {
    for (const raw of [new Uint8Array(), getOptionsFrame.subarray(0, -1), concat(getOptionsFrame, greeting), checked(hex('55434432010b040000000000'))]) {
      expect(() => Ucd2Frame.validating(raw)).toThrow();
    }
    const corrupted = greeting.slice();
    corrupted[15] ^= 1;
    expect(() => Ucd2Frame.validating(corrupted)).toThrow('invalidChecksum');
    expect(() => Ucd2Frame.plain(1, 0, new Uint8Array(17), 32)).toThrow();
    expect(() => new Ucd2Reassembler(15)).toThrow();
    expect(() => Ucd2Frame.validating(syntheticFrame(4, new Uint8Array(8))).plainMessage()).toThrow();
    expect(() => new Ucd2Message(8, 0x40000000)).toThrow();
    expect(() => new Ucd2Message(8, 1, new Uint8Array(), 2, 1)).toThrow();
    expect(() => startLiveRequest.message(0)).toThrow();
  });

  it('places the scheme-3 envelope exactly', () => {
    const aad = hex('55434432012b04010d000000');
    const nonce = hex('000102030405060708090a0b');
    const tag = hex('7173624439c47060d937e9e93c8385a0');
    const ciphertext = hex('dd28d4cce260a45d70b8a9e399');
    const raw = checked(concat(aad, hex('401d03'), nonce, tag, ciphertext));
    const frame = Ucd2Frame.validating(raw);
    expect(frame.isScheme3Encrypted).toBe(true);
    expect(() => frame.plainMessage()).toThrow();
    const env = frame.scheme3Envelope();
    expect(toHex(env.associatedData)).toBe(toHex(aad));
    expect(toHex(env.nonce)).toBe(toHex(nonce));
    expect(toHex(env.tag)).toBe(toHex(tag));
    expect(toHex(env.ciphertext)).toBe(toHex(ciphertext));
    expect(toHex(Ucd2Frame.scheme3AssociatedData(1, 13))).toBe(toHex(aad));
    expect(toHex(Ucd2Frame.scheme3(1, ciphertext, nonce, tag).raw)).toBe(toHex(raw));
    expect(() => Ucd2Frame.scheme3(1, ciphertext, new Uint8Array(), tag)).toThrow();
    expect(() => Ucd2Frame.scheme3(1, ciphertext, nonce, new Uint8Array())).toThrow();
    const unknown = Ucd2Frame.validating(syntheticFrame(4, ciphertext, Uint8Array.from([0, 0, 0])));
    expect(() => unknown.plainMessage()).toThrow();
    expect(() => unknown.scheme3Envelope()).toThrow();
  });

  it('matches responses, encryption and camera failure', () => {
    const response = new Ucd2Message(200, 2, hex('12020801'));
    expect(toHex(response.successfulResponseBody(2, true, true))).toBe('12020801');
    expect(() => response.successfulResponseBody(1, true, true)).toThrow();
    expect(() => response.successfulResponseBody(2, false, true)).toThrow('responseEncryptionMismatch');
    expect(() => new Ucd2Message(500, 2).successfulResponseBody(2, false, false)).toThrow('cameraRejectedRequest');
    expect(() => new Ucd2Message(8209, 2).successfulResponseBody(2, false, false)).toThrow();
    expect(() => wifiCredentialsRequest.plainFrame(1, 1)).toThrow();
  });

  it('round-trips unknown flags and reserved bytes', () => {
    const m = new Ucd2Message(8215, 123, Uint8Array.from([8, 1]), 7, 0xc0000000, 0xabcd);
    expect(Ucd2Message.fromPayload(m.payload)).toEqual(m);
  });

  it('wraps the sequence and keeps request ids independent', () => {
    const c = new LunaRequestCounter();
    expect(c.nextIdentifier()).toBe(1);
    for (let expected = 1; expected <= 255; expected++) expect(c.nextSequence()).toBe(expected);
    expect(c.nextSequence()).toBe(0);
    expect(c.nextSequence()).toBe(1);
    expect(c.nextIdentifier()).toBe(2);
  });
});

describe('protobuf', () => {
  it('handles integer limits and every supported wire type', () => {
    for (const v of [0n, 127n, 128n, 16384n, 0xffffffffffffffffn]) expect(new ProtoMessage(pbInteger(1, v)).unsignedBig(1)).toBe(v);
    const fields = new ProtoMessage(concat(pbInteger(1, 3), pbBlob(2, [1, 2, 3]), hex('1900010203040506072500010203'))).fields;
    expect(fields.length).toBe(4);
    expect(fields[2].value.kind).toBe('fixed64');
    expect(fields[3].value.kind).toBe('fixed32');
  });

  it('rejects malformed varints, lengths, tags and groups', () => {
    for (const f of ['0880', '120561', '00', '0b', '09616263', '08ffffffffffffffffff02', '08ffffffffffffffffff81', '12ffffffffffffffffff01', '8080808010', '0e']) {
      expect(() => new ProtoMessage(hex(f)), f).toThrow();
    }
    for (const n of [0, -1, 1 << 29, Number.MAX_SAFE_INTEGER]) expect(() => pbInteger(n, 1)).toThrow();
    expect(() => new ProtoMessage(hex('0801'), 1)).toThrow();
    expect(() => new ProtoMessage(hex('08010802'), 1024, 1)).toThrow();
  });

  it('applies proto3 defaults, last-wins and strict types', () => {
    expect(new ProtoMessage([]).unsigned(1, 0)).toBe(0);
    expect(new ProtoMessage(hex('08010800')).unsigned(1)).toBe(0);
    expect(() => new ProtoMessage(hex('0a000800')).unsigned(1)).toThrow();
    expect(() => new ProtoMessage([]).bytes(2)).toThrow();
    expect(new ProtoMessage([]).optionalBytes(2)).toBeNull();
    expect(() => new ProtoMessage(hex('0801')).bytes(1)).toThrow();
    expect(() => new ProtoMessage(hex('0a01ff')).string(1)).toThrow();
  });

  it('reads packed and unpacked capabilities', () => {
    expect(encryptionSchemes(hex('0a03030201'))).toEqual([3, 2, 1]);
    expect(encryptionSchemes(hex('080308020801'))).toEqual([3, 2, 1]);
    expect(encryptionSchemes(hex('08030a020201'))).toEqual([3, 2, 1]);
    expect(() => encryptionSchemes([])).toThrow();
    expect(() => encryptionSchemes(hex('0a0180'))).toThrow();
    expect(() => encryptionSchemes(hex('0d00000000'))).toThrow();
    expect(() => new ProtoMessage(hex('0a03030201')).repeatedUnsigned(1, 2)).toThrow();
  });
});

describe('Luna commands', () => {
  // Public NIST P-256 generator; not an owner's key.
  const generator = hex(
    '046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2964fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5',
  );

  it('builds the bootstrap bodies and encryption policy', () => {
    expect(toHex(deviceInformationRequest(false, true).body)).toBe('0830080f081e');
    expect(toHex(deviceInformationRequest(true).body)).toBe('0830081e');
    expect(deviceInformationRequest(true).requiresEncryption).toBe(true);
    expect(toHex(wifiCredentialsRequest.body)).toBe('08240825082b');
    expect(wifiCredentialsRequest.requiresEncryption).toBe(true);
    expect(toHex(requestAuthorization.body)).toBe('0801');
    const exchange = keyExchangeRequest(generator);
    expect(exchange.code).toBe(LunaCommand.keyExchange);
    expect(toHex(exchange.body)).toBe(toHex(concat(pbInteger(1, 3), pbBlob(2, generator))));
    expect(() => getOptions([])).toThrow();
    expect(() => getOptions([0])).toThrow();
    expect(toHex(getPhotographyOptions([73]).body)).toBe('08491007');
    expect(toHex(setPhotographyOptions([73], pbInteger(73, 1)).body)).toBe('0a01491203c804011807');
    expect(toHex(setPhotographyOptions([73], pbInteger(73, 0)).body)).toBe('0a01491203c804001807');
    expect(new LunaRequest(9, hex('0a01491203c804011807')).message(1).code).toBe(9);
  });

  it('matches the official-app VirtualRC gimbal bodies', () => {
    expect(zigzag32(99)).toBe(198);
    expect(zigzag32(-99)).toBe(197);
    expect(toHex(gimbalMove(0, 99).body)).toBe('0801120310c6012004');
    expect(toHex(gimbalMove(99, 0).body)).toBe('0801120308c6012004');
    expect(toHex(gimbalMove(-99, 0).body)).toBe('0801120308c5012004');
    expect(toHex(gimbalRecenterRequest().body)).toBe('08021200');
    expect(toHex(gimbalFlipRequest().body)).toBe('08031200');
    expect(toHex(gimbalReleaseRequest().body)).toBe('080112002004');
    expect(() => gimbalMove(100, 0)).toThrow();
    expect(() => gimbalMove(0, -100)).toThrow();
    expect(toHex(gimbalStick(1, 0).body)).toBe('0801120310c6012004');
    expect(toHex(gimbalStick(0, 1).body)).toBe('0801120308c6012004');
    expect(toHex(gimbalControl(1, 99, 41, 4).body)).toBe('0801120508c60110522004');
  });

  it('builds absolute gimbal angles and reads the reply', () => {
    expect(toHex(gimbalSetAngle(10, -20).body)).toBe('08052a0a15000020411d0000a0c1');
    expect(toHex(gimbalSetAngle(0, 0).body)).toBe('08052a00');
    expect(toHex(gimbalGetAngleRequest().body)).toBe('0806');
    const reply = gimbalAngle(hex('080015000000001da57100c125738a04c0'));
    expect(reply.grf).toBe(0);
    expect(reply.roll).toBe(0);
    expect(reply.pitch).toBeCloseTo(-8.03, 2);
    expect(reply.yaw).toBeCloseTo(-2.07, 2);
    expect(gimbalAngle([])).toEqual({ grf: 0, roll: 0, pitch: 0, yaw: 0 });
    expect(() => gimbalSetAngle(Number.NaN, 0)).toThrow();
  });

  it('matches the captured photography SETs', () => {
    expect(toHex(setAFMode(1).body)).toBe('0a015d120fa20100aa0100f80101c00501e805011807');
    expect(toHex(setAFMode(3).body)).toBe('0a015d120fa20100aa0100f80101c00501e805031807');
    expect(toHex(setAFMode(6, 6).body)).toBe('0a015d120fa20100aa0100f80101c00501e805061806');
    expect(toHex(setFaceMetering(true).body)).toBe('0a012e120fa20100aa0100f80101f00201c005011807');
    expect(toHex(setFaceMetering(false).body)).toBe('0a012e120fa20100aa0100f80101f00200c005011807');
    expect(toHex(setPhotographyValue(LunaPhotographyType.gammaMode, 17).body)).toBe('0a0112120f900111a20100aa0100f80101c005011807');
    expect(toHex(setPhotographyValue(LunaPhotographyType.fovType, 0).body)).toBe('0a0121120fa20100aa0100f80101880200c005011807');
    expect(toHex(setManualExposure(400, 0.02).body)).toBe('0a021564121da20100aa010e0803109003197b14ae47e17a943ff80101c00501a006021807');
  });

  it('round-trips exposure, EV and zoom through the photography reader', () => {
    const nested = (r: LunaRequest) => photographyReading(concat(pbBlob(1, []), pbBlob(2, new ProtoMessage(r.body).bytes(2))));
    const manual = nested(setManualExposure(400, 0.01));
    expect(manual.exposureProgram).toBe(3);
    expect(manual.iso).toBe(400);
    expect(manual.shutterSeconds).toBe(0.01);
    expect(manual.integers.has(24)).toBe(false);
    expect(exposureBiasStops(nested(setExposureBias(-1)).integers.get(7)!)).toBe(-1);
    expect(exposureBiasStops(nested(setExposureBias(-0.3)).integers.get(7)!)).toBe(-0.3);
    expect(nested(setZoomScale(15)).zoom).toBe(15);
    expect(() => setExposureBias(5)).toThrow();
    expect(() => setZoomScale(0.5)).toThrow();
    expect(() => setZoomScale(15.5)).toThrow();
    expect(() => setVideoExposure(2, null, 0)).toThrow();
    expect(() => setTapFocus(1.5, 0)).toThrow();
    expect(toHex(pbDouble(53, 2))).toBe('a9030000000000000040');
  });

  it('writes photo-mode exposure, EV and 240p colour alongside', () => {
    const still = new ProtoMessage(setVideoExposure(2, null, 1 / 8000, 6).body);
    const video = new ProtoMessage(setVideoExposure(2, null, 1 / 8000).body);
    expect(toHex(still.bytes(1))).toBe('14151864');
    expect(toHex(video.bytes(1))).toBe('151864');
    expect(toHex(new ProtoMessage(setExposureBias(1, 6).body).bytes(1))).toBe('074d');
    expect(toHex(new ProtoMessage(setRecordResolution(27).body).bytes(1))).toBe('1f3f23');
  });

  it('builds capture bodies per mode', () => {
    const stop = '0a196a0230019a0100aa0100ba0100d20100e20200ba0400820a00';
    expect(toHex(startCaptureFor('video').body)).toBe('0801');
    expect(toHex(startCaptureFor('timeShift').body)).toBe('0804');
    expect(toHex(startCaptureFor('slowMotion').body)).toBe('0809');
    expect(toHex(stopCaptureFor('video').body)).toBe(stop + '1001');
    expect(toHex(stopCaptureFor('slowMotion').body)).toBe(stop + '1009');
    expect(startCaptureFor('timelapse').code).toBe(LunaCommand.startTimelapse);
    expect(toHex(stopCaptureFor('timelapse').body)).toBe('080112196a0230019a0100aa0100ba0100d20100e20200ba0400820a00');
  });

  it('builds tracking, media and poll requests', () => {
    const f32 = (bits: number) => new DataView(Uint32Array.of(bits).buffer).getFloat32(0, true);
    const track = openTracking(f32(0x3f053c82), 0, f32(0x3e04a790), f32(0x3e6809a7), 1_789_558_454_687);
    expect(toHex(track.body)).toBe('089ff3fbcf8a3415823c053f2590a7043e2da709683e');
    expect(toHex(fileListRequest().body)).toBe('080218ffffffff072002');
    expect(toHex(fileListRequest(3, 0, 0x7fffffff, 3).body)).toBe('080318ffffffff072003');
    expect(toHex(statusRequest().body)).toBe('0a050b1455b401');
    expect(toHex(shootingModeProbe().body)).toBe('0a0d2928417c8401528701a901ad01');
    expect(toHex(remainingTimeRequest().body)).toBe('0a01631007');
    expect(toHex(remainingTimeRequest(67).body)).toBe('0a01631043');
    expect(fileListURIs(pbBlob(1, utf8Encode('/storage_internal/DCIM/Camera01/VID.mp4')))).toEqual(['/storage_internal/DCIM/Camera01/VID.mp4']);
  });

  it('requires success 1 and an uncompressed key from the key exchange', () => {
    expect(toHex(cameraPublicKey(concat(pbInteger(1, 1), pbBlob(2, generator))))).toBe(toHex(generator));
    for (const status of [0, 2, 3, 4, 5, 100]) {
      expect(() => cameraPublicKey(concat(pbInteger(1, status), pbBlob(2, generator)))).toThrow('keyExchangeRejected');
    }
    expect(() => cameraPublicKey(pbBlob(2, generator))).toThrow();
    for (const invalid of [new Uint8Array(), concat([4], new Uint8Array(64)), concat([2], new Uint8Array(32).fill(1))]) {
      expect(() => keyExchangeRequest(invalid)).toThrow();
      expect(() => cameraPublicKey(concat(pbInteger(1, 1), pbBlob(2, invalid)))).toThrow();
    }
  });

  it('repeats our own identity and reads authorization', () => {
    const identity = '00000000-0000-4000-8000-000000000001';
    const body = new ProtoMessage(authorizationCheck(identity).body);
    expect(body.string(1)).toBe(identity.toUpperCase());
    expect(body.string(3)).toBe(identity.toUpperCase());
    expect(body.unsigned(2)).toBe(1);
    expect(authorizationStatus([])).toBe('authorized');
    expect(authorizationStatus(hex('0801'))).toBe('approvalRequired');
    expect(() => authorizationStatus(hex('0802'))).toThrow();
    expect(() => authorizationStatus(hex('0a00'))).toThrow();
    validateAuthorizationNotification(new Ucd2Message(8209, 0, hex('0800')));
    validateAuthorizationNotification(new Ucd2Message(8228, 0, hex('1001')));
    validateAuthorizationNotification(new Ucd2Message(8209, 7));
    expect(() => validateAuthorizationNotification(new Ucd2Message(8209, 0, hex('0801')))).toThrow();
    expect(() => validateAuthorizationNotification(new Ucd2Message(8209, 0, hex('1002')))).toThrow();
    expect(() => validateAuthorizationNotification(new Ucd2Message(200, 0))).toThrow();
  });

  it('names any camera in device information and leaves the gate to identifyLuna', () => {
    const options = concat(pbBlob(48, utf8Encode(LUNA_MODEL)), pbBlob(30, utf8Encode('test-only')));
    const info = deviceInformation(concat(hex('0a02301e'), pbBlob(2, options)));
    expect(info).toEqual({ model: LUNA_MODEL, firmware: 'test-only', serial: null });
    const other = deviceInformation(pbBlob(2, concat(pbBlob(48, utf8Encode('Insta360 ONE RS')), pbBlob(30, utf8Encode('test')))));
    expect(other.model).toBe('Insta360 ONE RS');
    expect(identifyLuna(other.model)).toBeNull();
    expect(identifyLuna(info.model)).toBe(LUNA_ULTRA);
    expect(() => deviceInformation(pbBlob(2, concat(pbBlob(48, new Uint8Array()), pbBlob(30, utf8Encode('test')))))).toThrow();
    expect(deviceInformation(concat(pbInteger(1, 48), pbInteger(1, 30), pbBlob(2, options)))).toEqual(info);
    expect(() => deviceInformation(concat(hex('0d00000000'), pbBlob(2, options)))).toThrow();
    expect(() => deviceInformation(concat(pbBlob(2, options), [0x80]))).toThrow();
  });

  it('validates credentials and never prints them', () => {
    const response = (ssid = utf8Encode('synthetic-ssid'), password = utf8Encode('synthetic-password')) =>
      pbBlob(2, pbBlob(36, concat(pbBlob(1, ssid), pbBlob(2, password))));
    const creds = wifiCredentials(concat(hex('0a0324252b'), response()));
    expect(creds.ssid).toBe('synthetic-ssid');
    expect(creds.password).toBe('synthetic-password');
    expect(String(creds)).toBe('LunaWifiCredentials(<redacted>)');
    expect(JSON.stringify({ creds })).not.toContain('synthetic');
    expect(() => wifiCredentials(response(new Uint8Array()))).toThrow();
    expect(() => wifiCredentials(response(new Uint8Array(33).fill(65)))).toThrow();
    expect(() => wifiCredentials(response(undefined, utf8Encode('short')))).toThrow();
    expect(() => wifiCredentials(response(undefined, new Uint8Array(8).fill(0xff)))).toThrow();
    expect(() => wifiCredentials(pbBlob(2, pbBlob(36, pbBlob(1, utf8Encode('ssid')))))).toThrow();
    expect(() => wifiCredentials(concat(hex('0a0180'), response()))).toThrow();
  });

  it('reads media headers, timestamps and unknown substreams', () => {
    const nal = hex('00000001260100010203');
    const packet = new LunaMediaPacket(Ucd2Frame.validating(syntheticFrame(1, concat(hex('200807060504030201'), nal))));
    expect(packet.subtype).toBe(0x20);
    expect(packet.timestamp).toBe(0x0102030405060708n);
    expect(toHex(packet.hevcAnnexB!)).toBe(toHex(nal));
    const unknown = new LunaMediaPacket(Ucd2Frame.validating(syntheticFrame(1, concat(hex('300000000000000000'), nal))));
    expect(unknown.hevcAnnexB).toBeNull();
    expect(toHex(unknown.bytes)).toBe(toHex(nal));
    expect(() => new LunaMediaPacket(Ucd2Frame.validating(syntheticFrame(1, new Uint8Array(8))))).toThrow();
    expect(() => new LunaMediaPacket(Ucd2Frame.validating(syntheticFrame(1, hex('200000000000000000'))))).toThrow();
    expect(() => new LunaMediaPacket(Ucd2Frame.validating(greeting))).toThrow();
  });

  it('reads Deep Track frames', () => {
    const packet = (p: string) => new LunaMediaPacket(Ucd2Frame.plain(1, 0, hex(p)));
    expect(packet('85f83881020000000008c0919ac69c011005180022140d8988e03e1519357c3e1defee1e3e25dc14a33e').trackFrame?.state).toBe('idle');
    const locked = packet('852a4c83020000000008908886879d011002180022140d2222b23e15316af83e1dabaa1a3e25b6608b3e').trackFrame!;
    expect(locked.state).toBe('tracking');
    expect(locked.x).toBeCloseTo(0.348, 3);
    expect(locked.y).toBeCloseTo(0.485, 3);
    expect(locked.width).toBeCloseTo(0.151, 3);
    expect(locked.height).toBeCloseTo(0.272, 3);
    expect(packet('40ea4a830200000000277576f01b78843f').trackFrame).toBeNull();
  });

  it('reads capture and device status', () => {
    const idle = captureStatus(hex('0a06080010005000'));
    expect(idle.isIdle).toBe(true);
    expect(idle.isRecording).toBe(false);
    const recording = captureStatus(hex('0a06080110005005'));
    expect(recording.isRecording).toBe(true);
    expect(recording.submode).toBe(5);
    const photo = captureStatus(hex('0a06080410005000'));
    expect(photo.isRecording).toBe(false);
    expect(photo.isIdle).toBe(false);
    expect(captureStatus([]).isIdle).toBe(true);
    const charging = deviceStatus(hex('080b0814085508b40112265a06080110642000a201120800108080b0d9bb01188080f88bbc012002a20b06080110631801'));
    expect(charging.battery).toEqual({ percent: 100, powerType: 1 });
    expect(charging.screenBattery?.percent).toBe(99);
    const mode = deviceStatus(hex('082908280841087c08840108520887011221c00200c80264880401900503e2070c080010001800200028003000a00801b80800'));
    expect(mode.shootingMode).toBe('photo');
  });
});
