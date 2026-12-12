/**
 * Movie AF speed, when it applies, tracking sensitivity and the touch focus style. Pure.
 *
 * Ported from OpenCine `Sources/OpenCineNikon/NikonMovieAutofocus.swift` and
 * `StillCapture.focusPointNeedsAutofocusDrive` (Apache-2.0, abb352e3, 388d8dd4), checked against
 * the `focus.*` ladders in `fixtures/nikon-picker-ladders.tsv`. MovieAfSpeed 0xD17C (INT8 −5…+5),
 * MovieAfSpeedWhenToApply 0xD17D (0 always, 1 recording only), MovieAfTrackingSensitivity 0xD17E
 * (1…7) per the Nikon MTP spec (ZR), cited, never copied.
 */
import { NikonProp } from './ptp';

export type MovieAfSetting = 'speed' | 'apply' | 'tracking';

export const MOVIE_AF_PROPERTY: Record<MovieAfSetting, number> = {
  speed: NikonProp.movieAFSpeed,
  apply: NikonProp.movieAFSpeedWhenToApply,
  tracking: NikonProp.movieAFTrackingSensitivity,
};

export const afSpeedLabel = (v: number) => (v > 0 ? `+${v}` : String(v));
export const MOVIE_AF_OPTIONS: Record<MovieAfSetting, readonly string[]> = {
  speed: [-5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5].map(afSpeedLabel),
  apply: ['Always', 'REC only'],
  tracking: ['1', '2', '3', '4', '5', '6', '7'],
};
export const MOVIE_AF_BASE: Record<MovieAfSetting, string> = { speed: '0', apply: 'Always', tracking: '4' };

export const MOVIE_AF_LOCKED = 'The camera sets AF speed and tracking only between takes.';
export const MOVIE_AF_REFUSED = 'The camera refused the AF setting. It refuses AF speed and tracking during a take and in product review mode.';
export const movieAfLockedReason = (recording: boolean) => (recording ? MOVIE_AF_LOCKED : null);

/** The single byte a label writes, or null for a label the setting does not list. */
export function movieAfWrite(setting: MovieAfSetting, label: string): Uint8Array | null {
  const t = label.trim();
  if (setting === 'speed') {
    const digits = t.startsWith('+') ? t.slice(1) : t;
    if (!/^-?[0-9]$/.test(digits)) return null;
    const v = Number(digits);
    if (v < -5 || v > 5 || afSpeedLabel(v) !== t) return null;
    return Uint8Array.of(v & 0xff);
  }
  if (setting === 'apply') {
    const i = MOVIE_AF_OPTIONS.apply.indexOf(t);
    return i < 0 ? null : Uint8Array.of(i);
  }
  if (!/^[1-7]$/.test(t)) return null;
  return Uint8Array.of(Number(t));
}

/** A one-byte readback as its label, or null when it is not one the setting lists. */
export function movieAfLabel(setting: MovieAfSetting, byte: number): string | null {
  if (setting === 'speed') {
    const v = byte > 127 ? byte - 256 : byte;
    return v >= -5 && v <= 5 ? afSpeedLabel(v) : null;
  }
  if (setting === 'apply') return MOVIE_AF_OPTIONS.apply[byte] ?? null;
  return byte >= 1 && byte <= 7 ? String(byte) : null;
}

/** How a tap focuses: Auto follows the mode, Instant always drives, Cinematic lets continuous AF rack. */
export type TouchFocusStyle = 'Auto' | 'Instant' | 'Cinematic';
export const TOUCH_FOCUS_STYLES: readonly TouchFocusStyle[] = ['Auto', 'Instant', 'Cinematic'];

const isContinuous = (m: string) => m === 'AF-C' || m === 'AF-F';

/**
 * Whether a tap that moved the AF area must also fire AfDrive. Moving the area is not focusing:
 * AF-S has no loop to chase the box. Photo live view drives in every AF mode in Auto; MF never
 * drives; an unknown mode drives only in photo.
 */
export function tapNeedsAfDrive(focusMode: string | null | undefined, photo: boolean, style: TouchFocusStyle = 'Auto'): boolean {
  const known = focusMode || null;
  if (known === 'MF') return false;
  if (style === 'Instant') return true;
  if (!known) return photo;
  if (style === 'Cinematic') return !isContinuous(known);
  return photo || !isContinuous(known);
}
