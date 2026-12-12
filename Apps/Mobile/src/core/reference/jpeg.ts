/**
 * A small baseline JPEG encoder for top-down RGBA8 rasters: 4:4:4, the Annex K quantisation
 * tables scaled by quality, one Huffman table pair (the Annex K luminance tables) for all three
 * components, the AAN forward DCT. Phones use it to keep a paused clip's frame as a reference
 * (`PocketEdit.grabFrame` hands back RGBA, and nothing native writes it as a picture); the
 * browser and the desktop app use the canvas encoder instead.
 */

/** Natural (row-major) index → position in zigzag order. */
const ZIGZAG = [
  0, 1, 5, 6, 14, 15, 27, 28, 2, 4, 7, 13, 16, 26, 29, 42, 3, 8, 12, 17, 25, 30, 41, 43, 9, 11, 18, 24, 31, 40, 44, 53, 10, 19, 23, 32, 39, 45, 52, 54,
  20, 22, 33, 38, 46, 51, 55, 60, 21, 34, 37, 47, 50, 56, 59, 61, 35, 36, 48, 49, 57, 58, 62, 63,
];

/** Annex K.1, natural order. */
const LUMA_Q = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109,
  103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];
const CHROMA_Q = [
  17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99, ...Array<number>(32).fill(99),
];

/** Annex K.3: code counts by length (index 1…16) and the symbols in code order. */
export const DC_COUNTS = [0, 0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
export const DC_SYMBOLS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
export const AC_COUNTS = [0, 0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
export const AC_SYMBOLS = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42,
  0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35,
  0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67,
  0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98,
  0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7,
  0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4,
  0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
];

type Code = [code: number, length: number];

/** Canonical Huffman codes from counts and symbols (Annex C). */
export function huffmanCodes(counts: readonly number[], symbols: readonly number[]): Map<number, Code> {
  const out = new Map<number, Code>();
  let code = 0;
  let k = 0;
  for (let length = 1; length <= 16; length++) {
    for (let j = 0; j < counts[length]; j++) out.set(symbols[k++], [code++, length]);
    code <<= 1;
  }
  return out;
}

const AAN = [1.0, 1.387039845, 1.306562965, 1.175875602, 1.0, 0.785694958, 0.5411961, 0.275899379];

/** The quantiser at `quality` (1…100), in zigzag order as DQT stores it, and the DCT's divisors in natural order. */
export function quantTables(base: readonly number[], quality: number): { zigzag: Uint8Array; divisors: Float64Array } {
  const q = Math.min(100, Math.max(1, Math.round(quality)));
  const scale = q < 50 ? 5000 / q : 200 - q * 2;
  const zigzag = new Uint8Array(64);
  for (let i = 0; i < 64; i++) zigzag[ZIGZAG[i]] = Math.min(255, Math.max(1, Math.floor((base[i] * scale + 50) / 100)));
  const divisors = new Float64Array(64);
  for (let row = 0, k = 0; row < 8; row++) for (let col = 0; col < 8; col++, k++) divisors[k] = 1 / (zigzag[ZIGZAG[k]] * AAN[row] * AAN[col] * 8);
  return { zigzag, divisors };
}

/** In-place AAN forward DCT of an 8×8 block, then quantisation into `out` (natural order). */
function fdctQuant(d: Float64Array, divisors: Float64Array, out: Int32Array) {
  for (let pass = 0; pass < 2; pass++) {
    const step = pass === 0 ? 1 : 8;
    const stride = pass === 0 ? 8 : 1;
    for (let i = 0; i < 8; i++) {
      const o = i * stride;
      const d0 = d[o],
        d1 = d[o + step],
        d2 = d[o + 2 * step],
        d3 = d[o + 3 * step],
        d4 = d[o + 4 * step],
        d5 = d[o + 5 * step],
        d6 = d[o + 6 * step],
        d7 = d[o + 7 * step];
      const t0 = d0 + d7,
        t7 = d0 - d7,
        t1 = d1 + d6,
        t6 = d1 - d6,
        t2 = d2 + d5,
        t5 = d2 - d5,
        t3 = d3 + d4,
        t4 = d3 - d4;
      let t10 = t0 + t3;
      const t13 = t0 - t3;
      let t11 = t1 + t2;
      let t12 = t1 - t2;
      d[o] = t10 + t11;
      d[o + 4 * step] = t10 - t11;
      const z1 = (t12 + t13) * 0.707106781;
      d[o + 2 * step] = t13 + z1;
      d[o + 6 * step] = t13 - z1;
      t10 = t4 + t5;
      t11 = t5 + t6;
      t12 = t6 + t7;
      const z5 = (t10 - t12) * 0.382683433;
      const z2 = 0.5411961 * t10 + z5;
      const z4 = 1.306562965 * t12 + z5;
      const z3 = t11 * 0.707106781;
      const z11 = t7 + z3;
      const z13 = t7 - z3;
      d[o + 5 * step] = z13 + z2;
      d[o + 3 * step] = z13 - z2;
      d[o + step] = z11 + z4;
      d[o + 7 * step] = z11 - z4;
    }
  }
  for (let i = 0; i < 64; i++) {
    const v = d[i] * divisors[i];
    out[i] = v > 0 ? Math.trunc(v + 0.5) : Math.trunc(v - 0.5);
  }
}

class Writer {
  buf = new Uint8Array(1 << 16);
  len = 0;
  private acc = 0;
  private bits = 0;

  private ensure(n: number) {
    if (this.len + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.len + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }

  byte(b: number) {
    this.ensure(1);
    this.buf[this.len++] = b & 0xff;
  }

  word(w: number) {
    this.byte(w >> 8);
    this.byte(w);
  }

  bytes(list: ArrayLike<number>) {
    for (let i = 0; i < list.length; i++) this.byte(list[i]);
  }

  /** Entropy-coded bits, most significant first, with 0xFF stuffing. */
  put(code: number, length: number) {
    for (let i = length - 1; i >= 0; i--) {
      this.acc = (this.acc << 1) | ((code >> i) & 1);
      if (++this.bits === 8) {
        this.byte(this.acc);
        if (this.acc === 0xff) this.byte(0);
        this.acc = 0;
        this.bits = 0;
      }
    }
  }

  /** Pads the last byte with ones. */
  flush() {
    if (this.bits > 0) this.put((1 << (8 - this.bits)) - 1, 8 - this.bits);
  }
}

/** Bits needed for |v| and the value's code in that many bits (Annex F). */
function magnitude(v: number): Code {
  const a = Math.abs(v);
  let n = 0;
  while (a >> n) n++;
  return [v < 0 ? v + (1 << n) - 1 : v, n];
}

/**
 * Encodes a top-down RGBA8 raster (alpha ignored) as a baseline JPEG. `quality` 1…100 (default 90).
 */
export function encodeJpeg(rgba: ArrayLike<number>, width: number, height: number, quality = 90): Uint8Array {
  const w = Math.floor(width);
  const h = Math.floor(height);
  if (!(w > 0) || !(h > 0) || w > 65535 || h > 65535 || rgba.length < w * h * 4) throw new Error('encodeJpeg: bad raster');
  const luma = quantTables(LUMA_Q, quality);
  const chroma = quantTables(CHROMA_Q, quality);
  const dc = huffmanCodes(DC_COUNTS, DC_SYMBOLS);
  const ac = huffmanCodes(AC_COUNTS, AC_SYMBOLS);
  const out = new Writer();

  out.word(0xffd8);
  // APP0 JFIF 1.1, square pixels.
  out.word(0xffe0);
  out.word(16);
  out.bytes([0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  // DQT: 0 luma, 1 chroma.
  out.word(0xffdb);
  out.word(2 + 2 * 65);
  out.byte(0);
  out.bytes(luma.zigzag);
  out.byte(1);
  out.bytes(chroma.zigzag);
  // SOF0: 8-bit, three components, no subsampling.
  out.word(0xffc0);
  out.word(17);
  out.byte(8);
  out.word(h);
  out.word(w);
  out.byte(3);
  out.bytes([1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]);
  // DHT: DC 0 and AC 0, shared by every component.
  out.word(0xffc4);
  out.word(2 + 1 + 16 + DC_SYMBOLS.length + 1 + 16 + AC_SYMBOLS.length);
  out.byte(0x00);
  out.bytes(DC_COUNTS.slice(1));
  out.bytes(DC_SYMBOLS);
  out.byte(0x10);
  out.bytes(AC_COUNTS.slice(1));
  out.bytes(AC_SYMBOLS);
  // SOS
  out.word(0xffda);
  out.word(12);
  out.byte(3);
  out.bytes([1, 0x00, 2, 0x00, 3, 0x00]);
  out.bytes([0, 63, 0]);

  const eob = ac.get(0x00)!;
  const zrl = ac.get(0xf0)!;
  const block = new Float64Array(64);
  const coef = new Int32Array(64);
  const zz = new Int32Array(64);
  const previous = [0, 0, 0];

  const code = (unit: number, divisors: Float64Array) => {
    fdctQuant(block, divisors, coef);
    for (let j = 0; j < 64; j++) zz[ZIGZAG[j]] = coef[j];
    const diff = zz[0] - previous[unit];
    previous[unit] = zz[0];
    const [dcBits, dcSize] = magnitude(diff);
    const dcCode = dc.get(dcSize)!;
    out.put(dcCode[0], dcCode[1]);
    if (dcSize) out.put(dcBits, dcSize);
    let last = 63;
    while (last > 0 && zz[last] === 0) last--;
    let i = 1;
    while (i <= last) {
      const start = i;
      while (zz[i] === 0 && i <= last) i++;
      let zeros = i - start;
      while (zeros >= 16) {
        out.put(zrl[0], zrl[1]);
        zeros -= 16;
      }
      const [bits, size] = magnitude(zz[i]);
      const symbol = ac.get((zeros << 4) + size)!;
      out.put(symbol[0], symbol[1]);
      out.put(bits, size);
      i++;
    }
    if (last !== 63) out.put(eob[0], eob[1]);
  };

  const y = new Float64Array(64);
  const cb = new Float64Array(64);
  const cr = new Float64Array(64);
  for (let by = 0; by < h; by += 8) {
    for (let bx = 0; bx < w; bx += 8) {
      for (let row = 0; row < 8; row++) {
        const py = Math.min(h - 1, by + row);
        for (let col = 0; col < 8; col++) {
          const px = Math.min(w - 1, bx + col);
          const p = (py * w + px) * 4;
          const r = rgba[p];
          const g = rgba[p + 1];
          const b = rgba[p + 2];
          const k = row * 8 + col;
          y[k] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
          cb[k] = -0.16874 * r - 0.33126 * g + 0.5 * b;
          cr[k] = 0.5 * r - 0.41869 * g - 0.08131 * b;
        }
      }
      block.set(y);
      code(0, luma.divisors);
      block.set(cb);
      code(1, chroma.divisors);
      block.set(cr);
      code(2, chroma.divisors);
    }
  }
  out.flush();
  out.word(0xffd9);
  return out.buf.slice(0, out.len);
}
