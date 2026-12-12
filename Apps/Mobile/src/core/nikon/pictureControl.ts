/**
 * Picture Control names: the fixed labels, the custom and cloud slots the body names, and the
 * video Picture Control. Pure.
 *
 * Ported from OpenCine `Sources/OpenCineNikon/NikonPictureControlNames.swift` and
 * `PTPCameraPropertyDecoders.pictureControl` (Apache-2.0, 468bdb64, d785a0ac). GetPicCtrlDataList
 * 0x9443, ActivePicCtrlItem 0xD200 and MovieActivePicCtrlItem 0xD237 per the Nikon MTP spec (ZR),
 * cited, never copied.
 */

const FIXED: Record<number, string> = {
  1: 'Standard', 2: 'Neutral', 3: 'Vivid', 4: 'Monochrome', 5: 'Portrait', 6: 'Landscape', 7: 'Flat', 8: 'Auto',
  9: 'Flat Mono', 10: 'Deep Tone Mono', 11: 'Rich Tone Portrait',
  101: 'Dream', 102: 'Morning', 103: 'Pop', 104: 'Sunday', 105: 'Somber', 106: 'Drama', 107: 'Silence', 108: 'Bleach',
  109: 'Melancholic', 110: 'Pure', 111: 'Denim', 112: 'Toy', 113: 'Sepia', 114: 'Blue', 115: 'Red', 116: 'Pink',
  117: 'Charcoal', 118: 'Graphite', 119: 'Binary', 120: 'Carbon',
};

export function pictureControlLabel(item: number): string {
  if (FIXED[item]) return FIXED[item];
  if (item >= 201 && item <= 209) return `Custom ${item - 200}`;
  if (item >= 301 && item <= 309) return `Cloud ${item - 300}`;
  return `0x${item.toString(16)}`;
}

export const SAME_AS_PHOTO = 'Same as photo';
export const moviePictureControlLabel = (item: number) => (item === 100 ? SAME_AS_PHOTO : pictureControlLabel(item));

const RANGES: [number, number][] = [
  [1, 11],
  [101, 120],
  [201, 209],
  [301, 309],
];
export function pictureControlCode(label: string): number | null {
  if (label === SAME_AS_PHOTO) return 100;
  for (const [a, b] of RANGES) for (let i = a; i <= b; i++) if (pictureControlLabel(i) === label) return i;
  return null;
}

export const isNamedSlot = (item: number) => (item >= 201 && item <= 209) || (item >= 301 && item <= 309);

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const dataSetLength = (pairBytes: number) => (pairBytes === 72 ? 36 : pairBytes === 1228 ? 614 : null);

function registrationName(ds: Uint8Array): string | null {
  if (ds.length < 22 || u16(ds, 0) === 0) return null;
  let s = '';
  for (let i = 2; i < 22 && ds[i] !== 0; i++) s += ds[i] >= 0x20 && ds[i] <= 0x7e ? String.fromCharCode(ds[i]) : '?';
  s = s.trim();
  return s || null;
}

/**
 * GetPicCtrlDataList: UINT32 count, then per element UINT16 size, UINT16 item, the default and the
 * current DataSet (36 or 614 bytes each). The spec does not say whether size counts its own two
 * bytes, so both are accepted. Null for a list that does not parse.
 */
export function parsePictureControlNames(b: Uint8Array): Map<number, string> | null {
  if (b.length < 4) return null;
  const count = u32(b, 0);
  let o = 4;
  const names = new Map<number, string>();
  for (let i = 0; i < count; i++) {
    if (o + 4 > b.length) return null;
    const size = u16(b, o);
    let ds = dataSetLength(size - 4);
    let element = size;
    if (ds == null) {
      ds = dataSetLength(size - 2);
      element = size + 2;
    }
    if (ds == null || o + element > b.length) return null;
    const item = u16(b, o + 2);
    const current = o + 4 + ds;
    if (isNamedSlot(item)) {
      const name = registrationName(b.subarray(current, current + ds));
      if (name) names.set(item, name);
    }
    o += element;
  }
  return names;
}

const RESERVED = new Set(
  [...RANGES.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => pictureControlLabel(a + i).toLowerCase())), 'same as photo'],
);

/** Names shown for named slots; a name that collides gets its slot appended ("Film (Custom 3)"). */
function displayLabels(names: ReadonlyMap<number, string>): Map<number, string> {
  const counts = new Map<string, number>();
  for (const n of names.values()) counts.set(n.toLowerCase(), (counts.get(n.toLowerCase()) ?? 0) + 1);
  const shown = new Map<number, string>();
  for (const [item, name] of names) {
    const key = name.toLowerCase();
    shown.set(item, RESERVED.has(key) || (counts.get(key) ?? 0) > 1 ? `${name} (${pictureControlLabel(item)})` : name);
  }
  return shown;
}

/** The label to show for a fixed label ("Custom 2" → its stored name). */
export function displayPictureControl(label: string | null, names: ReadonlyMap<number, string>): string | null {
  if (label == null) return null;
  const item = pictureControlCode(label);
  return (item != null && displayLabels(names).get(item)) || label;
}

/** Back from a shown name to the fixed label a write uses. */
export function numberedPictureControl(shown: string, names: ReadonlyMap<number, string>): string {
  for (const [item, l] of displayLabels(names)) if (l === shown) return pictureControlLabel(item);
  return shown;
}
