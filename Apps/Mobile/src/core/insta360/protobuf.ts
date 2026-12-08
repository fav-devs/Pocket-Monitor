/**
 * The small protobuf reader and writer the Luna wire needs. Pure.
 *
 * Ported from OpenCine `Sources/Insta360Protocol/Protobuf.swift` (Apache-2.0, cb2c865). Varints
 * are decoded exactly as `bigint`; `unsigned()` returns a `number` (exact up to 2^53).
 */
import { concat } from '../bytes';
import { LunaProtocolError } from './ucd2';

export type ProtoValue =
  | { kind: 'unsigned'; value: bigint }
  | { kind: 'fixed64'; bytes: Uint8Array }
  | { kind: 'bytes'; bytes: Uint8Array }
  | { kind: 'fixed32'; bytes: Uint8Array };

export interface ProtoField {
  number: number;
  value: ProtoValue;
}

function readVarint(data: ArrayLike<number>, at: { o: number }): bigint {
  let value = 0n;
  for (let shift = 0n; shift <= 63n; shift += 7n) {
    if (at.o >= data.length) throw new LunaProtocolError('malformedProtobuf');
    const byte = data[at.o++];
    if (shift === 63n && byte > 1) throw new LunaProtocolError('malformedProtobuf');
    value |= BigInt(byte & 127) << shift;
    if ((byte & 128) === 0) return value;
  }
  throw new LunaProtocolError('malformedProtobuf');
}

export class ProtoMessage {
  readonly fields: ProtoField[];

  constructor(data: ArrayLike<number>, maximumBytes = 1024 * 1024, maximumFields = 16384) {
    if (data.length > maximumBytes) throw new LunaProtocolError('malformedProtobuf');
    const fields: ProtoField[] = [];
    const at = { o: 0 };
    while (at.o < data.length) {
      if (fields.length >= maximumFields) throw new LunaProtocolError('malformedProtobuf');
      const tag = readVarint(data, at);
      const number = tag >> 3n;
      if (number <= 0n || number >= 1n << 29n) throw new LunaProtocolError('malformedProtobuf');
      const wire = Number(tag & 7n);
      let value: ProtoValue;
      if (wire === 0) value = { kind: 'unsigned', value: readVarint(data, at) };
      else if (wire === 1 || wire === 2 || wire === 5) {
        let count: number;
        if (wire === 2) {
          const length = readVarint(data, at);
          if (length > BigInt(data.length - at.o)) throw new LunaProtocolError('malformedProtobuf');
          count = Number(length);
        } else count = wire === 1 ? 8 : 4;
        if (count > data.length - at.o) throw new LunaProtocolError('malformedProtobuf');
        const bytes = Uint8Array.from(Array.prototype.slice.call(data, at.o, at.o + count));
        at.o += count;
        value = wire === 1 ? { kind: 'fixed64', bytes } : wire === 5 ? { kind: 'fixed32', bytes } : { kind: 'bytes', bytes };
      } else throw new LunaProtocolError('malformedProtobuf');
      fields.push({ number: Number(number), value });
    }
    this.fields = fields;
  }

  /** The last occurrence wins, as in proto3; a wrong wire type throws. */
  unsignedBig(number: number, fallback?: bigint): bigint {
    let result: bigint | undefined;
    for (const f of this.fields) {
      if (f.number !== number) continue;
      if (f.value.kind !== 'unsigned') throw new LunaProtocolError('invalidField', number);
      result = f.value.value;
    }
    const v = result ?? fallback;
    if (v === undefined) throw new LunaProtocolError('missingField', number);
    return v;
  }

  unsigned(number: number, fallback?: number): number {
    return Number(this.unsignedBig(number, fallback === undefined ? undefined : BigInt(fallback)));
  }

  optionalBytes(number: number): Uint8Array | null {
    let result: Uint8Array | null = null;
    for (const f of this.fields) {
      if (f.number !== number) continue;
      if (f.value.kind !== 'bytes') throw new LunaProtocolError('invalidField', number);
      result = f.value.bytes;
    }
    return result;
  }

  bytes(number: number): Uint8Array {
    const b = this.optionalBytes(number);
    if (!b) throw new LunaProtocolError('missingField', number);
    return b;
  }

  string(number: number): string {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(this.bytes(number));
    } catch (e) {
      if (e instanceof LunaProtocolError) throw e;
      throw new LunaProtocolError('invalidField', number);
    }
  }

  repeatedUnsigned(number: number, maximumValues = 16384): number[] {
    const out: number[] = [];
    for (const f of this.fields) {
      if (f.number !== number) continue;
      if (f.value.kind === 'unsigned') {
        if (out.length >= maximumValues) throw new LunaProtocolError('invalidField', number);
        out.push(Number(f.value.value));
      } else if (f.value.kind === 'bytes') {
        const at = { o: 0 };
        while (at.o < f.value.bytes.length) {
          if (out.length >= maximumValues) throw new LunaProtocolError('invalidField', number);
          out.push(Number(readVarint(f.value.bytes, at)));
        }
      } else throw new LunaProtocolError('invalidField', number);
    }
    return out;
  }

  double(number: number): number {
    let result: number | undefined;
    for (const f of this.fields) {
      if (f.number !== number) continue;
      if (f.value.kind !== 'fixed64') throw new LunaProtocolError('invalidField', number);
      result = new DataView(f.value.bytes.buffer, f.value.bytes.byteOffset, 8).getFloat64(0, true);
    }
    if (result === undefined) throw new LunaProtocolError('missingField', number);
    return result;
  }

  float(number: number): number {
    let result: number | undefined;
    for (const f of this.fields) {
      if (f.number !== number) continue;
      if (f.value.kind !== 'fixed32') throw new LunaProtocolError('invalidField', number);
      result = new DataView(f.value.bytes.buffer, f.value.bytes.byteOffset, 4).getFloat32(0, true);
    }
    if (result === undefined) throw new LunaProtocolError('missingField', number);
    return result;
  }
}

export function varint(value: number | bigint): Uint8Array {
  let v = BigInt(value);
  const out: number[] = [];
  while (v > 127n) {
    out.push(Number(v & 127n) | 128);
    v >>= 7n;
  }
  out.push(Number(v));
  return Uint8Array.from(out);
}

function tag(field: number, wire: number): Uint8Array {
  if (!Number.isInteger(field) || field <= 0 || field >= 1 << 29) throw new LunaProtocolError('invalidField', field);
  return varint((BigInt(field) << 3n) | BigInt(wire));
}

export const pbInteger = (field: number, value: number | bigint) => concat(tag(field, 0), varint(value));
export const zigzag32 = (v: number) => (((v << 1) ^ (v >> 31)) >>> 0);
export const unzigzag32 = (v: number) => ((v >>> 1) ^ -(v & 1)) | 0;
export const pbSigned32 = (field: number, value: number) => pbInteger(field, zigzag32(value));
export const pbBlob = (field: number, value: ArrayLike<number>) => concat(tag(field, 2), varint(value.length), value);

export function pbFloat(field: number, value: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setFloat32(0, value, true);
  return concat(tag(field, 5), b);
}

export function pbDouble(field: number, value: number): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, value, true);
  return concat(tag(field, 1), b);
}
