import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AC_SYMBOLS,
  AC_COUNTS,
  DC_COUNTS,
  DC_SYMBOLS,
  huffmanCodes,
  quantTables,
} from './jpeg';
import {
  DEFAULT_REFERENCE_SETTINGS,
  REFERENCE_COPY,
  REFERENCE_LIMIT,
  activeReference,
  aspectsMatch,
  blinkSeconds,
  blinkTenths,
  clampDivider,
  clampedBlinkInterval,
  dividerBand,
  dividerFraction,
  dividerLine,
  dividerValue,
  encodeJpeg,
  fitEdge,
  forgetReference,
  intervalValue,
  keepReference,
  newReferenceId,
  referenceOpacity,
  referenceTapAction,
  sanitizeList,
  sanitizeSettings,
  savingDropsOldest,
  showsReference,
  splitRect,
  stateLabel,
  stepDivider,
  type Rect,
  type SavedReference,
} from './index';

const area = (r: Rect) => r.width * r.height;

// OpenCine `MonitorReferenceLayoutTests`.
describe('reference layout', () => {
  it('a preview and a proxy of the same framing compare; other shapes and unknowns do not', () => {
    expect(aspectsMatch(1920 / 1080, 1280 / 720)).toBe(true);
    expect(aspectsMatch(16 / 9, 4 / 3)).toBe(false);
    expect(aspectsMatch(Infinity, 16 / 9)).toBe(false);
    expect(aspectsMatch(16 / 9, 0)).toBe(false);
    expect(aspectsMatch(NaN, 16 / 9)).toBe(false);
    // 1.5 % either way.
    expect(aspectsMatch(1.78, 1.78 * 1.014)).toBe(true);
    expect(aspectsMatch(1.78, 1.78 * 1.02)).toBe(false);
  });

  it('the split stays on the left when the feed rotates', () => {
    const rect = { x: 10, y: 20, width: 200, height: 100 };
    expect(splitRect(rect, 0.25, 0)).toEqual({ x: 10, y: 20, width: 50, height: 100 });
    expect(splitRect(rect, 0.25, 1)).toEqual({ x: 10, y: 95, width: 200, height: 25 });
    expect(splitRect(rect, 0.25, -1)).toEqual({ x: 10, y: 20, width: 200, height: 25 });
    expect(dividerFraction({ x: 10, y: 95 }, rect, 1)).toBe(0.25);
    expect(dividerFraction({ x: 60, y: 50 }, rect, 0)).toBe(0.25);
    expect(dividerFraction({ x: 500, y: 50 }, rect, 0)).toBe(1);
    expect(dividerFraction({ x: 0, y: 0 }, { x: 0, y: 0, width: 0, height: 10 })).toBe(0.5);
  });

  it.each([0, 1, 2, 3, -1])('swapping the reference side keeps the divider (%i turns)', (turns) => {
    const rect = { x: 10, y: 20, width: 200, height: 100 };
    const left = splitRect(rect, 0.25, turns);
    const right = splitRect(rect, 0.25, turns, true);
    // Together they cover the picture without overlapping.
    expect(area(left) + area(right)).toBeCloseTo(area(rect));
    expect(area(left)).toBeCloseTo(area(rect) * 0.25);
    expect(area(right)).toBeCloseTo(area(rect) * 0.75);
    const ix = Math.max(0, Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x));
    const iy = Math.max(0, Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y));
    expect(ix * iy).toBe(0);
  });

  it('the divider line and its 44 pt band sit on the split', () => {
    const rect = { x: 10, y: 20, width: 200, height: 100 };
    expect(dividerLine(rect, 0.25)).toEqual({ start: { x: 60, y: 20 }, end: { x: 60, y: 120 } });
    expect(dividerBand(rect, 0.25)).toEqual({ x: 38, y: 20, width: 44, height: 100 });
    expect(dividerLine(rect, 0.25, 1)).toEqual({ start: { x: 10, y: 95 }, end: { x: 210, y: 95 } });
    expect(dividerBand(rect, 0.25, 1)).toEqual({ x: 10, y: 73, width: 200, height: 44 });
  });

  it('the divider clamps and steps by 5 %', () => {
    expect(clampDivider(1.2)).toBe(1);
    expect(clampDivider(-0.1)).toBe(0);
    expect(clampDivider(NaN)).toBe(0.5);
    expect(stepDivider(0.5, 1)).toBe(0.55);
    expect(stepDivider(0.98, 1)).toBe(1);
    expect(stepDivider(0.02, -1)).toBe(0);
  });
});

// OpenCine `MonitorReferencePolicyTests` (issue #466).
describe('reference policy', () => {
  const tap = (hasReference: boolean, compatible: boolean, canCapture: boolean, saving = false) =>
    referenceTapAction({ hasReference, compatible, canCapture, saving });

  it('a first tap captures, then taps show or hide, and a mismatch opens the options', () => {
    expect(tap(false, false, true)).toBe('capture');
    expect(tap(false, false, false)).toBe('options');
    expect(tap(false, false, true, true)).toBe('options');
    expect(tap(true, true, true)).toBe('toggle');
    expect(tap(true, false, true)).toBe('options');
    expect(tap(true, true, false)).toBe('options');
  });

  it('the blink interval stays in tenths from a tenth to ten seconds', () => {
    expect(clampedBlinkInterval(0.04)).toBe(0.1);
    expect(clampedBlinkInterval(2.46)).toBe(2.5);
    expect(clampedBlinkInterval(12)).toBe(10);
    expect(clampedBlinkInterval(NaN)).toBe(1);
    expect(blinkTenths(1)).toBe(10);
    expect(blinkSeconds(25)).toBe(2.5);
    expect(blinkSeconds(0)).toBe(0.1);
    expect(blinkSeconds(400)).toBe(10);
  });

  it('the blink shows the reference first, then the live picture, each for one interval', () => {
    expect([0, 0.45, 0.55, 1.05, 1.49, 1.51].map((t) => showsReference(t, 0.5))).toEqual([true, true, false, true, true, false]);
    expect(showsReference(2.5, 1)).toBe(true);
    expect(showsReference(1.5, 1)).toBe(false);
    expect(showsReference(-1, 1)).toBe(true);
    expect(showsReference(NaN, 1)).toBe(true);
  });

  it('blend and split keep their own opacity; blink is full or nothing', () => {
    // Upstream 295b8534: Split starts at 100 %, Blend at 50 %, and one does not move the other.
    expect(DEFAULT_REFERENCE_SETTINGS.blend).toBe(0.5);
    expect(DEFAULT_REFERENCE_SETTINGS.splitOpacity).toBe(1);
    const s = { ...DEFAULT_REFERENCE_SETTINGS, splitOpacity: 0.25 };
    expect(referenceOpacity({ ...s, mode: 'blend' })).toBe(0.5);
    expect(referenceOpacity({ ...s, mode: 'split' })).toBe(0.25);
    expect(referenceOpacity({ ...s, mode: 'blink', blinkInterval: 1 }, 0.4)).toBe(1);
    expect(referenceOpacity({ ...s, mode: 'blink', blinkInterval: 1 }, 1.4)).toBe(0);
    expect(referenceOpacity({ ...s, mode: 'blend', blend: 7 })).toBe(1);
  });

  it('settings read back from storage take defaults for anything broken', () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULT_REFERENCE_SETTINGS);
    expect(sanitizeSettings({ mode: 'wipe', blend: 'x', divider: 3, blinkInterval: 0.04, visible: true })).toEqual({
      ...DEFAULT_REFERENCE_SETTINGS,
      divider: 1,
      blinkInterval: 0.1,
      visible: true,
    });
  });
});

describe('kept references', () => {
  const ref = (id: string, createdAt = 0): SavedReference => ({ id, aspect: 16 / 9, width: 1600, height: 900, createdAt, source: 'live' });

  it('keeps a few, newest first, and drops the oldest past the limit', () => {
    expect(REFERENCE_LIMIT).toBe(4);
    let list: SavedReference[] = [];
    const dropped: string[] = [];
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) {
      const next = keepReference(list, ref(id));
      list = next.list;
      dropped.push(...next.dropped.map((r) => r.id));
    }
    expect(list.map((r) => r.id)).toEqual(['f', 'e', 'd', 'c']);
    expect(dropped).toEqual(['a', 'b']);
    expect(savingDropsOldest(list)).toBe(true);
    expect(savingDropsOldest(list.slice(1))).toBe(false);
    // Saving the same id again moves it to the front without a duplicate.
    expect(keepReference(list, ref('d')).list.map((r) => r.id)).toEqual(['d', 'f', 'e', 'c']);
  });

  it('the shown one is the chosen one, else the newest; forgetting it shows the next', () => {
    const list = [ref('c'), ref('b'), ref('a')];
    expect(activeReference(list, 'b')?.id).toBe('b');
    expect(activeReference(list, 'zz')?.id).toBe('c');
    expect(activeReference([], null)).toBeNull();
    expect(forgetReference(list, 'b', 'b')).toEqual({ list: [ref('c'), ref('a')], activeId: 'c' });
    expect(forgetReference(list, 'c', 'a')).toEqual({ list: [ref('b'), ref('a')], activeId: 'a' });
    expect(forgetReference([ref('a')], 'a', 'a')).toEqual({ list: [], activeId: null });
  });

  it('entries read back from storage drop malformed ones and keep the limit', () => {
    const raw = [ref('a'), { id: 'b' }, { id: 'c', aspect: -1 }, ref('a'), 'x', { ...ref('d'), source: 'playback' }, ref('e'), ref('f'), ref('g')];
    expect(sanitizeList(raw).map((r) => `${r.id}:${r.source}`)).toEqual(['a:live', 'd:playback', 'e:live', 'f:live']);
    expect(sanitizeList({})).toEqual([]);
  });

  it('stores at most 1600 on the longest edge and never enlarges', () => {
    expect(fitEdge(3840, 2160)).toEqual({ width: 1600, height: 900 });
    expect(fitEdge(1080, 1920)).toEqual({ width: 900, height: 1600 });
    expect(fitEdge(1280, 720)).toEqual({ width: 1280, height: 720 });
    expect(fitEdge(0, 720)).toEqual({ width: 0, height: 0 });
  });

  it('ids sort by time', () => {
    const a = newReferenceId(1_700_000_000_000, 0.1);
    const b = newReferenceId(1_700_000_000_001, 0.9);
    expect(a < b).toBe(true);
    expect(a).toMatch(/^ref-[0-9a-z]+-[0-9a-z]{4}$/);
  });
});

// OpenCine `MonitorReferenceCopyVectorTests`: one table for every label.
describe('reference copy', () => {
  const rows = readFileSync(path.join(__dirname, 'fixtures/reference-copy.tsv'), 'utf8')
    .split('\n')
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => l.split('\t'));
  const num = (s: string) => (s === 'nan' ? NaN : Number(s));

  it('every text row is a constant and every constant has a row', () => {
    const texts = rows.filter((r) => r[0] === 'text');
    for (const [, key, text] of texts) expect(REFERENCE_COPY[key as keyof typeof REFERENCE_COPY], key).toBe(text);
    expect(new Set(texts.map((r) => r[1]))).toEqual(new Set(Object.keys(REFERENCE_COPY)));
  });

  it('divider, state and interval values read as the table says', () => {
    let checked = 0;
    for (const r of rows) {
      if (r[0] === 'divider') expect(dividerValue(num(r[1]))).toBe(r[2]);
      else if (r[0] === 'state') expect(stateLabel(r[1] === '1', r[2] === '1')).toBe(r[3]);
      else if (r[0] === 'interval') expect(intervalValue(num(r[1]))).toBe(r[2]);
      else continue;
      checked++;
    }
    expect(checked).toBe(13);
  });
});

describe('reference JPEG', () => {
  it('the Huffman tables cover every run and size, and form a prefix code', () => {
    const symbols = new Set(AC_SYMBOLS);
    expect(AC_SYMBOLS).toHaveLength(162);
    expect(symbols.size).toBe(162);
    for (let run = 0; run < 16; run++) for (let size = 1; size <= 10; size++) expect(symbols.has((run << 4) | size)).toBe(true);
    expect(symbols.has(0x00) && symbols.has(0xf0)).toBe(true);
    expect(AC_COUNTS.reduce((a, b) => a + b, 0)).toBe(162);
    expect(DC_COUNTS.reduce((a, b) => a + b, 0)).toBe(DC_SYMBOLS.length);
    for (const [counts, syms] of [
      [AC_COUNTS, AC_SYMBOLS],
      [DC_COUNTS, DC_SYMBOLS],
    ] as const) {
      const codes = [...huffmanCodes(counts, syms).values()];
      for (const [c, l] of codes) expect(c).toBeLessThan(1 << l);
      // No code is the prefix of another.
      for (const a of codes) for (const b of codes) if (a !== b && a[1] <= b[1]) expect(b[0] >> (b[1] - a[1])).not.toBe(a[0]);
    }
  });

  it('quality scales the Annex K tables and stays in 1…255', () => {
    const q50 = quantTables([16, ...Array(63).fill(99)], 50).zigzag;
    expect(q50[0]).toBe(16);
    expect(quantTables([16, ...Array(63).fill(99)], 100).zigzag[0]).toBe(1);
    expect(Math.max(...quantTables(Array(64).fill(255), 1).zigzag)).toBe(255);
  });

  it('writes a baseline JPEG: SOI, the frame size, EOI, and stuffed entropy bytes', () => {
    const w = 21;
    const h = 13;
    const rgba = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) rgba.set([(i * 37) & 255, (i * 11) & 255, (i * 5) & 255, 255], i * 4);
    const jpg = encodeJpeg(rgba, w, h, 90);
    expect([...jpg.slice(0, 2)]).toEqual([0xff, 0xd8]);
    expect([...jpg.slice(-2)]).toEqual([0xff, 0xd9]);
    const sof = jpg.findIndex((b, i) => b === 0xff && jpg[i + 1] === 0xc0);
    expect((jpg[sof + 5] << 8) | jpg[sof + 6]).toBe(h);
    expect((jpg[sof + 7] << 8) | jpg[sof + 8]).toBe(w);
    const sos = jpg.findIndex((b, i) => b === 0xff && jpg[i + 1] === 0xda);
    // After SOS every 0xFF in the scan is stuffed (followed by 0) until EOI.
    for (let i = sos + 14; i < jpg.length - 2; i++) if (jpg[i] === 0xff) expect(jpg[i + 1]).toBe(0);
    expect(() => encodeJpeg(rgba, 0, h)).toThrow();
  });
});
