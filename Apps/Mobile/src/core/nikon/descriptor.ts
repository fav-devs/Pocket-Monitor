/**
 * The DevicePropDesc dataset (PTP 1.1 §5.5.2; Nikon's Ex form carries a 4-byte property code):
 * the values a body lists for a property. Pure. Only scalar integer types are decoded; arrays and
 * strings return null so a caller keeps its fixed ladder.
 */

export interface PropertyDescriptor {
  property: number;
  dataType: number;
  settable: boolean;
  current: number | bigint;
  /** Enumeration values in the body's order, or null for a range or no form. */
  values: (number | bigint)[] | null;
  range: { min: number | bigint; max: number | bigint; step: number | bigint } | null;
}

const WIDTH: Record<number, { bytes: number; signed: boolean }> = {
  1: { bytes: 1, signed: true },
  2: { bytes: 1, signed: false },
  3: { bytes: 2, signed: true },
  4: { bytes: 2, signed: false },
  5: { bytes: 4, signed: true },
  6: { bytes: 4, signed: false },
  7: { bytes: 8, signed: true },
  8: { bytes: 8, signed: false },
};

function read(dv: DataView, o: number, t: { bytes: number; signed: boolean }): number | bigint {
  switch (t.bytes) {
    case 1:
      return t.signed ? dv.getInt8(o) : dv.getUint8(o);
    case 2:
      return t.signed ? dv.getInt16(o, true) : dv.getUint16(o, true);
    case 4:
      return t.signed ? dv.getInt32(o, true) : dv.getUint32(o, true);
    default:
      return t.signed ? dv.getBigInt64(o, true) : dv.getBigUint64(o, true);
  }
}

/** `ex`: the property code is 4 bytes (GetDevicePropDescEx). */
export function parsePropertyDescriptor(data: Uint8Array, ex = false): PropertyDescriptor | null {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let o = 0;
  const need = (n: number) => o + n <= data.length;
  if (!need(ex ? 4 : 2)) return null;
  const property = ex ? dv.getUint32(0, true) : dv.getUint16(0, true);
  o = ex ? 4 : 2;
  if (!need(3)) return null;
  const dataType = dv.getUint16(o, true);
  const settable = dv.getUint8(o + 2) === 1;
  o += 3;
  const t = WIDTH[dataType];
  if (!t) return null;
  if (!need(t.bytes * 2 + 1)) return null;
  o += t.bytes; // factory default
  const current = read(dv, o, t);
  o += t.bytes;
  const form = dv.getUint8(o);
  o += 1;
  if (form === 1 && need(t.bytes * 3)) {
    const min = read(dv, o, t);
    const max = read(dv, o + t.bytes, t);
    const step = read(dv, o + 2 * t.bytes, t);
    return { property, dataType, settable, current, values: null, range: { min, max, step } };
  }
  if (form === 2 && need(2)) {
    const count = dv.getUint16(o, true);
    o += 2;
    const values: (number | bigint)[] = [];
    for (let i = 0; i < count && need(t.bytes); i++, o += t.bytes) values.push(read(dv, o, t));
    return { property, dataType, settable, current, values, range: null };
  }
  return { property, dataType, settable, current, values: null, range: null };
}

/** Enumeration or range values as numbers (64-bit values stay bigint-free only when safe). */
export function descriptorNumbers(d: PropertyDescriptor | null): number[] {
  if (!d) return [];
  if (d.values) return d.values.map((v) => Number(v));
  if (d.range) {
    const [min, max, step] = [Number(d.range.min), Number(d.range.max), Number(d.range.step)];
    if (!(step > 0) || (max - min) / step > 512) return [];
    const out: number[] = [];
    for (let v = min; v <= max; v += step) out.push(v);
    return out;
  }
  return [];
}
