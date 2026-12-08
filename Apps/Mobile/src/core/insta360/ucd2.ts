/**
 * UCD2 framing for the Insta360 Luna (Bluetooth and TCP 6666). Pure.
 *
 * Ported from OpenCine `Sources/Insta360Protocol/UCD2.swift` (Apache-2.0, cb2c865). The Luna
 * bootstrap and framing research upstream used `diamondfsd/luna-ai-cut` (MIT) as a reference; see
 * THIRD-PARTY-NOTICES.md. No crypto here: scheme-3 envelopes are exposed for a platform AES-GCM.
 */
import { concat, putU16le, putU32le, u16le, u32le } from '../bytes';

export type LunaProtocolErrorCode =
  | 'malformedFrame'
  | 'invalidChecksum'
  | 'frameTooLarge'
  | 'unsupportedEnvelope'
  | 'malformedMessage'
  | 'invalidIdentifier'
  | 'malformedProtobuf'
  | 'invalidField'
  | 'missingField'
  | 'invalidPublicKey'
  | 'unexpectedModel'
  | 'unexpectedResponse'
  | 'responseEncryptionMismatch'
  | 'cameraRejectedRequest'
  | 'cameraBusySwitchingWiFi'
  | 'unsupportedAuthorizationStatus'
  | 'authorizationRejected'
  | 'unexpectedAuthorizationOperation'
  | 'keyExchangeRejected'
  | 'malformedMedia';

/** Carries no wire payloads or credentials. */
export class LunaProtocolError extends Error {
  constructor(
    readonly code: LunaProtocolErrorCode,
    readonly field?: number,
  ) {
    super(field != null ? `${code}(${field})` : code);
    this.name = 'LunaProtocolError';
  }
}

// UCD2's word-fed polynomial checksum, NOT standard CRC-32.
const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let byte = 0; byte < 256; byte++) {
    let v = (byte << 24) >>> 0;
    for (let i = 0; i < 8; i++) v = ((v << 1) ^ (v & 0x80000000 ? 0x04c11db7 : 0)) >>> 0;
    t[byte] = v;
  }
  return t;
})();

export function ucd2Checksum(data: ArrayLike<number>, start = 0, end = data.length): number {
  let v = 0xffffffff;
  for (let i = start; i < end; i++) {
    v = (v ^ (data[i] & 0xff)) >>> 0;
    // Four byte-table rounds are 32 polynomial bit rounds.
    v = ((v << 8) ^ TABLE[v >>> 24]) >>> 0;
    v = ((v << 8) ^ TABLE[v >>> 24]) >>> 0;
    v = ((v << 8) ^ TABLE[v >>> 24]) >>> 0;
    v = ((v << 8) ^ TABLE[v >>> 24]) >>> 0;
  }
  return v;
}

export const UCD2_MIN_SIZE = 16;
export const UCD2_DEFAULT_MAX = 4 * 1024 * 1024;
export const UCD2_TYPE_MESSAGE = 4;
export const UCD2_TYPE_MEDIA = 1;
export const UCD2_TYPE_HEARTBEAT = 5;
const MAGIC = [0x55, 0x43, 0x44, 0x32];

export class Ucd2Frame {
  constructor(readonly raw: Uint8Array) {}

  get type() {
    return this.raw[6];
  }
  get sequence() {
    return this.raw[7];
  }
  get headerLength() {
    return this.raw[5];
  }
  get payload(): Uint8Array {
    return this.raw.subarray(this.headerLength, this.raw.length - 4);
  }
  get associatedData(): Uint8Array {
    return this.raw.subarray(0, 12);
  }
  get isPlain() {
    return this.headerLength === 12;
  }
  get isScheme3Encrypted() {
    return this.headerLength === 43 && this.raw[12] === 0x40 && this.raw[13] === 0x1d && this.raw[14] === 3;
  }

  /** Parses exactly one frame (use `Ucd2Reassembler` for stream chunks). */
  static validating(input: ArrayLike<number>, maximumSize = UCD2_DEFAULT_MAX): Ucd2Frame {
    const raw = Uint8Array.from(input);
    if (maximumSize < UCD2_MIN_SIZE || raw.length > maximumSize) throw new LunaProtocolError('frameTooLarge');
    if (raw.length < UCD2_MIN_SIZE || !MAGIC.every((m, i) => raw[i] === m) || raw[4] !== 1 || raw[5] < 12) throw new LunaProtocolError('malformedFrame');
    if (raw[5] + u32le(raw, 8) + 4 !== raw.length) throw new LunaProtocolError('malformedFrame');
    if (ucd2Checksum(raw, 0, raw.length - 4) !== u32le(raw, raw.length - 4)) throw new LunaProtocolError('invalidChecksum');
    return new Ucd2Frame(raw);
  }

  static plain(type: number, sequence: number, payload: ArrayLike<number> = [], maximumSize = UCD2_DEFAULT_MAX): Ucd2Frame {
    return finish(concat(header(type, sequence, payload.length, false, maximumSize), payload));
  }

  /** The bytes AES-GCM authenticates (build before encrypting). */
  static scheme3AssociatedData(sequence: number, plaintextLength: number, maximumSize = UCD2_DEFAULT_MAX): Uint8Array {
    return header(UCD2_TYPE_MESSAGE, sequence, plaintextLength, true, maximumSize);
  }

  static scheme3(sequence: number, ciphertext: ArrayLike<number>, nonce: ArrayLike<number>, tag: ArrayLike<number>, maximumSize = UCD2_DEFAULT_MAX): Ucd2Frame {
    if (nonce.length !== 12 || tag.length !== 16) throw new LunaProtocolError('unsupportedEnvelope');
    return finish(concat(Ucd2Frame.scheme3AssociatedData(sequence, ciphertext.length, maximumSize), [0x40, 0x1d, 3], nonce, tag, ciphertext));
  }

  /** Never reads an encrypted payload as a plain message. */
  plainMessage(): Ucd2Message | null {
    if (this.type !== UCD2_TYPE_MESSAGE) return null;
    if (!this.isPlain) throw new LunaProtocolError('unsupportedEnvelope');
    return Ucd2Message.fromPayload(this.payload);
  }

  scheme3Envelope(): { associatedData: Uint8Array; nonce: Uint8Array; tag: Uint8Array; ciphertext: Uint8Array } {
    if (this.type !== UCD2_TYPE_MESSAGE || !this.isScheme3Encrypted) throw new LunaProtocolError('unsupportedEnvelope');
    return { associatedData: this.associatedData, nonce: this.raw.subarray(15, 27), tag: this.raw.subarray(27, 43), ciphertext: this.payload };
  }
}

function header(type: number, sequence: number, payloadLength: number, encrypted: boolean, maximumSize: number): Uint8Array {
  const headerSize = encrypted ? 43 : 12;
  if (payloadLength < 0 || maximumSize < headerSize + 4 || payloadLength > maximumSize - headerSize - 4) throw new LunaProtocolError('frameTooLarge');
  return concat(MAGIC, [1, headerSize, type & 0xff, sequence & 0xff], putU32le(payloadLength));
}

function finish(packet: Uint8Array): Ucd2Frame {
  return new Ucd2Frame(concat(packet, putU32le(ucd2Checksum(packet))));
}

/** The nine-byte message header: code u16, content type u8, identifier (+flags) u32, reserved u16. */
export class Ucd2Message {
  static readonly identifierMask = 0x3fffffff;
  static readonly requestFlags = 0x80000000;

  constructor(
    readonly code: number,
    readonly identifier: number,
    readonly body: Uint8Array = new Uint8Array(),
    readonly contentType = 2,
    readonly identifierFlags = 0,
    readonly reserved = 0,
  ) {
    if (identifier > Ucd2Message.identifierMask || identifier < 0 || (identifierFlags & Ucd2Message.identifierMask) !== 0) {
      throw new LunaProtocolError('invalidIdentifier');
    }
  }

  static fromPayload(payload: ArrayLike<number>): Ucd2Message {
    if (payload.length < 9) throw new LunaProtocolError('malformedMessage');
    const tagged = u32le(payload, 3);
    return new Ucd2Message(
      u16le(payload, 0),
      tagged & Ucd2Message.identifierMask,
      Uint8Array.from(Array.prototype.slice.call(payload, 9)),
      payload[2],
      (tagged & ~Ucd2Message.identifierMask) >>> 0,
      u16le(payload, 7),
    );
  }

  get payload(): Uint8Array {
    return concat(putU16le(this.code), [this.contentType], putU32le((this.identifier | this.identifierFlags) >>> 0), putU16le(this.reserved), this.body);
  }

  /** Matches the outstanding request before its body is read; 505 is "still switching Wi-Fi". */
  successfulResponseBody(identifier: number, encrypted: boolean, requiresEncryption: boolean): Uint8Array {
    const okCode = this.code === 200 || this.code === 500 || this.code === LUNA_WIFI_BUSY_SWITCHING;
    if (this.identifier !== identifier || (this.contentType !== 1 && this.contentType !== 2) || this.reserved !== 0 || !okCode) {
      throw new LunaProtocolError('unexpectedResponse');
    }
    if (encrypted !== requiresEncryption) throw new LunaProtocolError('responseEncryptionMismatch');
    if (this.code === LUNA_WIFI_BUSY_SWITCHING) throw new LunaProtocolError('cameraBusySwitchingWiFi');
    if (this.code !== 200) throw new LunaProtocolError('cameraRejectedRequest');
    return this.body;
  }
}

/** Reply 505 (`INS_ERRORCODE_WIFI_BUSY_SWITCHING`). */
export const LUNA_WIFI_BUSY_SWITCHING = 505;

/**
 * One ordered directional stream; discard on disconnect. Bad frames are counted and skipped
 * while the next magic, header and checksum are sought.
 */
export class Ucd2Reassembler {
  rejectedHeaders = 0;
  badChecksums = 0;
  discardedBytes = 0;
  private buffer: Uint8Array = new Uint8Array(0);

  constructor(readonly maximumFrameSize = UCD2_DEFAULT_MAX) {
    if (maximumFrameSize < UCD2_MIN_SIZE) throw new LunaProtocolError('frameTooLarge');
  }

  get pendingByteCount() {
    return this.buffer.length;
  }

  feed(chunk: ArrayLike<number>): Ucd2Frame[] {
    const frames: Ucd2Frame[] = [];
    let input = 0;
    while (input < chunk.length) {
      const room = this.maximumFrameSize - this.buffer.length;
      const count = Math.min(room, chunk.length - input);
      this.buffer = concat(this.buffer, Array.prototype.slice.call(chunk, input, input + count));
      input += count;
      this.drain(frames);
    }
    return frames;
  }

  private discard(n: number) {
    this.buffer = this.buffer.slice(n);
    this.discardedBytes += n;
  }

  private drain(frames: Ucd2Frame[]) {
    while (this.buffer.length >= 4) {
      const b = this.buffer;
      let start = 0;
      while (start <= b.length - 4 && !(b[start] === 0x55 && b[start + 1] === 0x43 && b[start + 2] === 0x44 && b[start + 3] === 0x32)) start++;
      if (start > b.length - 4) {
        this.discard(b.length - 3);
        break;
      }
      if (start > 0) this.discard(start);
      if (this.buffer.length < 12) break;
      const c = this.buffer;
      const headerLength = c[5];
      const total = headerLength + u32le(c, 8) + 4;
      if (c[4] !== 1 || headerLength < 12 || total > this.maximumFrameSize) {
        this.rejectedHeaders++;
        this.discard(1);
        continue;
      }
      if (c.length < total) break;
      if (ucd2Checksum(c, 0, total - 4) !== u32le(c, total - 4)) {
        this.badChecksums++;
        this.discard(1);
        continue;
      }
      frames.push(new Ucd2Frame(c.slice(0, total)));
      this.buffer = c.slice(total);
    }
  }
}

/** Request ids wrap within the 30-bit mask (never 0); frame sequence wraps at 256. */
export class LunaRequestCounter {
  private id = 0;
  private seq = 0;
  nextIdentifier(): number {
    this.id = this.id === Ucd2Message.identifierMask ? 1 : this.id + 1;
    return this.id;
  }
  nextSequence(): number {
    this.seq = (this.seq + 1) & 0xff;
    return this.seq;
  }
}
