/**
 * The lens line ("24-120mm f/4 · 35mm", "No CPU lens") and lens swap detection. Pure.
 *
 * Ported from OpenCine `PTPCameraPropertyDecoders.lens` / `lensLine` and
 * `PTPCameraPropertySnapshot.lensDiffers` (Apache-2.0, 0fbe06f5, 785d721a). FocalLength 0x5008
 * (mm × 100), LensID 0xD0E0, LensSort 0xD0E1 (1 CPU lens), focal and aperture limits 0xD0E3–0xD0E6
 * per the Nikon MTP spec (ZR), cited, never copied.
 */

export interface NikonLensState {
  focalMinX100: number | null;
  focalMaxX100: number | null;
  apertureMinX100: number | null;
  apertureMaxX100: number | null;
  focalLengthX100: number | null;
  lensId: number | null;
  cpuLensMounted: boolean | null;
}

export const EMPTY_LENS: NikonLensState = {
  focalMinX100: null,
  focalMaxX100: null,
  apertureMinX100: null,
  apertureMaxX100: null,
  focalLengthX100: null,
  lensId: null,
  cpuLensMounted: null,
};

const trimmed = (v: number) => {
  const s = v.toFixed(1);
  return s.endsWith('.0') ? s.slice(0, -2) : s;
};
const fNumber = (x100: number) => (x100 === 0xffff ? '—' : `f/${trimmed(x100 / 100)}`);

/** "24-120mm f/4", "50mm f/1.8", or null before the limits are read. */
export function lensName(l: Pick<NikonLensState, 'focalMinX100' | 'focalMaxX100' | 'apertureMinX100'>): string | null {
  if (l.focalMinX100 == null || l.focalMaxX100 == null) return null;
  if (l.focalMinX100 === 0 && l.focalMaxX100 === 0) return null;
  const lo = trimmed(l.focalMinX100 / 100);
  const hi = trimmed(l.focalMaxX100 / 100);
  const range = lo === hi ? `${lo}mm` : `${lo}-${hi}mm`;
  return l.apertureMinX100 ? `${range} ${fNumber(l.apertureMinX100)}` : range;
}

/** The lens line: the tele aperture on a variable-aperture zoom, and the current focal length on a zoom. */
export function lensLine(l: NikonLensState): string | null {
  if (l.cpuLensMounted === false) return 'No CPU lens';
  let line = lensName(l);
  if (!line) return null;
  const wide = l.apertureMinX100;
  const tele = l.apertureMaxX100;
  if (wide && tele != null && tele > wide && tele !== 0xffff) line += `-${fNumber(tele).replace('f/', '')}`;
  const { focalMinX100: min, focalMaxX100: max, focalLengthX100: f } = l;
  if (min != null && max != null && min < max && f != null && f >= min && f <= max) line += ` · ${trimmed(f / 100)}mm`;
  return line;
}

/** A different name, lens ID or CPU state is a swap; a value not yet read on either side is not. */
export function lensDiffers(a: NikonLensState, b: NikonLensState): boolean {
  if (lensName(a) !== lensName(b)) return true;
  if (a.lensId != null && b.lensId != null && a.lensId !== b.lensId) return true;
  if (a.cpuLensMounted != null && b.cpuLensMounted != null && a.cpuLensMounted !== b.cpuLensMounted) return true;
  return false;
}
