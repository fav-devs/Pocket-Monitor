/**
 * PTP/IP framing, the Init handshake, operation requests and responses, and transaction
 * collection. Pure.
 *
 * Ported from OpenCine `Sources/OpenCineNikon/PTPIPPacket.swift`, `PTPIPHandshake.swift`,
 * `PTPIPTransaction.swift`, `PTPIPReadBuffer.swift`, `PTPOperation.swift` (Apache-2.0, cb2c865).
 * The native transport (`modules/pocket-native` PocketPtpip) frames the same bytes; these are the
 * tested reference and what `NikonCameraSession` builds requests with.
 */
import { concat, putU16le, putU32le, u16le, u32le } from '../bytes';
import { PtpDataPhase, PtpIpPacketType, PtpOp, PtpResponse, PTPIP_PROTOCOL_VERSION, NikonProp } from './ptp';

export interface PtpIpPacket {
  type: number;
  payload: Uint8Array;
}

export class PtpIpError extends Error {
  constructor(
    readonly code:
      | 'shortHeader'
      | 'truncatedPayload'
      | 'invalidLength'
      | 'invalidGuidLength'
      | 'shortPayload'
      | 'shortDataPayload'
      | 'unexpectedPacketType'
      | 'missingOperationResponse',
    message: string,
  ) {
    super(message);
    this.name = 'PtpIpError';
  }
}

function putU64le(v: number): number[] {
  const lo = v >>> 0;
  const hi = Math.floor(v / 0x1_0000_0000) >>> 0;
  return [...putU32le(lo), ...putU32le(hi)];
}

/** `Length(4 LE) + Type(4 LE) + payload`. */
export function encodePacket(type: number, payload: ArrayLike<number> = []): Uint8Array {
  return concat(putU32le(8 + payload.length), putU32le(type), payload);
}

/** Parses one whole packet; throws on a short header, bad length or truncated payload. */
export function parsePacket(bytes: ArrayLike<number>): PtpIpPacket {
  if (bytes.length < 8) throw new PtpIpError('shortHeader', 'PTP-IP packet header was incomplete');
  const length = u32le(bytes, 0);
  if (length < 8) throw new PtpIpError('invalidLength', `PTP-IP packet declared ${length} bytes`);
  if (bytes.length < length) throw new PtpIpError('truncatedPayload', `expected ${length} bytes, got ${bytes.length}`);
  return { type: u32le(bytes, 4), payload: Uint8Array.from(Array.prototype.slice.call(bytes, 8, length)) };
}

/**
 * Accumulates stream chunks and yields whole packets (upstream `PTPIPReadBuffer` + the
 * transport's read loop). A declared length below 8 poisons the stream: `feed` throws.
 */
export class PtpIpStreamParser {
  private buffer: Uint8Array = new Uint8Array(0);

  get pending(): number {
    return this.buffer.length;
  }

  feed(chunk: ArrayLike<number>): PtpIpPacket[] {
    this.buffer = concat(this.buffer, chunk);
    const packets: PtpIpPacket[] = [];
    let offset = 0;
    while (this.buffer.length - offset >= 8) {
      const length = u32le(this.buffer, offset);
      if (length < 8) throw new PtpIpError('invalidLength', `PTP-IP packet declared ${length} bytes`);
      if (this.buffer.length - offset < length) break;
      packets.push({ type: u32le(this.buffer, offset + 4), payload: this.buffer.slice(offset + 8, offset + length) });
      offset += length;
    }
    if (offset > 0) this.buffer = this.buffer.slice(offset);
    return packets;
  }
}

// ── Initiator identity and the Init handshake ──

/**
 * The initiator GUID. Nikon bodies key their pairing profile to these 16 bytes and can reject an
 * unrecognised random GUID, so this is the identity upstream qualified on hardware
 * (`PTPIPInitiator.appGUID`). A persisted 16-byte identity always wins.
 */
export const NIKON_INITIATOR_GUID = Uint8Array.from([
  0x4f, 0x70, 0x65, 0x6e, 0x5a, 0x43, 0x69, 0x6e, 0x65, 0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66,
]);
/** Part of the paired initiator identity; keep stable (upstream `PTPIPInitiator.friendlyName`). */
export const NIKON_INITIATOR_NAME = 'WTU-iPhone';

export function resolvedInitiatorGuid(persisted: ArrayLike<number> | null | undefined): Uint8Array {
  return persisted && persisted.length === 16 ? Uint8Array.from(persisted) : NIKON_INITIATOR_GUID;
}

/** UTF-16LE plus a trailing NUL code unit. */
export function encodeFriendlyName(name: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < name.length; i++) out.push(...putU16le(name.charCodeAt(i)));
  out.push(0, 0);
  return Uint8Array.from(out);
}

export function decodeFriendlyName(bytes: ArrayLike<number>, start = 0): string {
  let s = '';
  for (let i = start; i + 1 < bytes.length; i += 2) {
    const unit = u16le(bytes, i);
    if (unit === 0) break;
    s += String.fromCharCode(unit);
  }
  return s;
}

export function initCommandRequestPayload(guid: ArrayLike<number>, friendlyName: string): Uint8Array {
  if (guid.length !== 16) throw new PtpIpError('invalidGuidLength', `Initiator GUID must be 16 bytes (got ${guid.length})`);
  return concat(guid, encodeFriendlyName(friendlyName), putU32le(PTPIP_PROTOCOL_VERSION));
}

export interface InitCommandAck {
  connectionNumber: number;
  cameraName: string | null;
}

export function parseInitCommandAck(payload: ArrayLike<number>): InitCommandAck {
  if (payload.length < 4) throw new PtpIpError('shortPayload', 'Init_Command_Ack payload was too short');
  return { connectionNumber: u32le(payload, 0), cameraName: payload.length >= 22 ? decodeFriendlyName(payload, 20) : null };
}

export type InitFailReason = 'rejectedInitiator' | 'busy' | 'unspecified' | 'unknown';

export function parseInitFail(payload: ArrayLike<number>): { raw: number; reason: InitFailReason } {
  if (payload.length < 4) throw new PtpIpError('shortPayload', 'Init_Fail payload was too short');
  const raw = u32le(payload, 0);
  const reason: InitFailReason = raw === 1 ? 'rejectedInitiator' : raw === 2 ? 'busy' : raw === 3 ? 'unspecified' : 'unknown';
  return { raw, reason };
}

export function initEventRequestPayload(connectionNumber: number): Uint8Array {
  return Uint8Array.from(putU32le(connectionNumber));
}

// ── Operations ──

export interface PtpOperationRequest {
  dataPhase: number;
  operationCode: number;
  transactionId: number;
  parameters?: number[];
}

export function operationRequestPayload(r: PtpOperationRequest): Uint8Array {
  const params = (r.parameters ?? []).flatMap((p) => putU32le(p));
  return concat(putU32le(r.dataPhase), putU16le(r.operationCode), putU32le(r.transactionId), params);
}

export interface PtpOperationResponse {
  responseCode: number;
  transactionId: number;
  parameters: number[];
}

export function parseOperationResponse(payload: ArrayLike<number>): PtpOperationResponse {
  if (payload.length < 6) throw new PtpIpError('shortPayload', 'PTP operation response payload was too short');
  const parameters: number[] = [];
  for (let o = 6; o + 4 <= payload.length; o += 4) parameters.push(u32le(payload, o));
  return { responseCode: u16le(payload, 0), transactionId: u32le(payload, 2), parameters };
}

/** `StartData` payload: transaction id + UINT64 total length. */
export function startDataPayload(transactionId: number, totalLength: number): Uint8Array {
  return concat(putU32le(transactionId), putU64le(totalLength));
}

/** `EndData` payload: transaction id + the whole data phase. */
export function endDataPayload(transactionId: number, data: ArrayLike<number>): Uint8Array {
  return concat(putU32le(transactionId), data);
}

export interface PtpTransactionResult {
  response: PtpOperationResponse;
  data: Uint8Array;
}

/** Collects the data phase until the matching `Operation_Response` (upstream `PTPIPTransactionCollector`). */
export function collectTransaction(packets: PtpIpPacket[]): PtpTransactionResult {
  const parts: Uint8Array[] = [];
  for (const p of packets) {
    switch (p.type) {
      case PtpIpPacketType.startData:
        continue;
      case PtpIpPacketType.data:
      case PtpIpPacketType.endData:
        if (p.payload.length < 4) throw new PtpIpError('shortDataPayload', `data payload was too short (${p.payload.length} bytes)`);
        parts.push(p.payload.subarray(4));
        break;
      case PtpIpPacketType.operationResponse:
        return { response: parseOperationResponse(p.payload), data: concat(...parts) };
      default:
        throw new PtpIpError('unexpectedPacketType', `unexpected PTP-IP packet type ${p.type}`);
    }
  }
  throw new PtpIpError('missingOperationResponse', 'transaction completed without an Operation_Response');
}

/** The pairing confirmation parameter. */
export const PAIRING_CONFIRM_VALUE = 0x2001;

/** The core open script (upstream `PTPIPSessionScript`): ids 0… in order. */
export function sessionScript(requestPairing: boolean): Required<PtpOperationRequest>[] {
  const ops: Array<[number, number, number[]]> = [[PtpDataPhase.noDataOrDataIn, PtpOp.openSession, [1]]];
  if (requestPairing) {
    ops.push([PtpDataPhase.dataIn, PtpOp.getPairingInfo, []]);
    ops.push([PtpDataPhase.noDataOrDataIn, PtpOp.confirmPairing, [PAIRING_CONFIRM_VALUE]]);
  }
  ops.push([PtpDataPhase.noDataOrDataIn, PtpOp.changeApplicationMode, [1]]);
  ops.push([PtpDataPhase.dataIn, PtpOp.getDevicePropValueEx, [NikonProp.movieRecProhibitionCondition]]);
  ops.push([PtpDataPhase.dataIn, PtpOp.getDeviceInfo, []]);
  return ops.map(([dataPhase, operationCode, parameters], transactionId) => ({ dataPhase, operationCode, transactionId, parameters }));
}

/** Pairing-info with bytes asks the operator to compare a code; empty means wait (upstream `PTPIPPairingInfoPolicy`). */
export function pairingInfoResult(responseCode: number, byteCount: number): 'promptUser' | 'waitForChallenge' {
  return responseCode === PtpResponse.ok && byteCount > 0 ? 'promptUser' : 'waitForChallenge';
}

/** A saved profile is accepted when the app-control switch answers OK. */
export function savedProfileProbe(applicationModeResponse: number): 'accepted' | 'requiresPairing' {
  return applicationModeResponse === PtpResponse.ok ? 'accepted' : 'requiresPairing';
}

// ── Pairing challenge ──

function firstFourDigitToken(text: string): string | null {
  let current = '';
  for (const ch of text) {
    if (ch >= '0' && ch <= '9') current += ch;
    else {
      if (current.length === 4) return current;
      current = '';
    }
  }
  return current.length === 4 ? current : null;
}

function decimalPin(v: number): string | null {
  return v >= 1000 && v <= 9999 ? String(v) : null;
}

function bcdPin(b: ArrayLike<number>, start: number): string | null {
  if (start + 1 >= b.length) return null;
  const d = [b[start] >> 4, b[start] & 0x0f, b[start + 1] >> 4, b[start + 1] & 0x0f];
  return d.every((x) => x <= 9) ? d.join('') : null;
}

function numberPin(b: ArrayLike<number>, start: number): string | null {
  if (start + 1 < b.length) {
    const p = decimalPin(u16le(b, start));
    if (p) return p;
  }
  if (start + 3 < b.length) return decimalPin(u32le(b, start));
  return null;
}

function lengthPrefixedStarts(b: ArrayLike<number>): number[] {
  if (b.length > 4 && u32le(b, 0) === 4) return [4];
  if (b.length > 2 && u16le(b, 0) === 4) return [2];
  return [];
}

/** The 4-digit code a pairing challenge carries, in any of the encodings bodies were seen to use. */
export function pairingPin(bytes: ArrayLike<number>): string | null {
  const b = bytes;
  const ascii = Array.from({ length: b.length }, (_, i) => (b[i] >= 0x30 && b[i] <= 0x39 ? String.fromCharCode(b[i]) : ' ')).join('');
  const fromAscii = firstFourDigitToken(ascii);
  if (fromAscii) return fromAscii;
  if (b.length >= 8) {
    for (const le of [true, false]) {
      for (let start = 0; start < 2; start++) {
        let text = '';
        for (let i = start; i + 1 < b.length; i += 2) {
          const unit = le ? b[i] | (b[i + 1] << 8) : (b[i] << 8) | b[i + 1];
          text += unit >= 0x30 && unit <= 0x39 ? String.fromCharCode(unit) : ' ';
        }
        const pin = firstFourDigitToken(text);
        if (pin) return pin;
      }
    }
  }
  for (const start of lengthPrefixedStarts(b)) {
    if (start + 3 < b.length) {
      const digits = [b[start], b[start + 1], b[start + 2], b[start + 3]];
      if (digits.every((d) => d <= 9)) return digits.join('');
    }
  }
  for (const start of lengthPrefixedStarts(b)) {
    const p = bcdPin(b, start);
    if (p) return p;
  }
  for (const start of lengthPrefixedStarts(b)) {
    const p = numberPin(b, start);
    if (p) return p;
  }
  if (b.length === 2 || b.length === 4) {
    const p = numberPin(b, 0);
    if (p) return p;
  }
  if (b.length >= 2) {
    for (let i = 0; i < b.length - 1; i++) {
      const p = bcdPin(b, i);
      if (p) return p;
    }
  }
  return null;
}
