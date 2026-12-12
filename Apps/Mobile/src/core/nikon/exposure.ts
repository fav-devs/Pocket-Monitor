/**
 * What the exposure program decides on a Nikon body: the program a U bank runs, the movie aperture
 * the camera owns, exposure compensation in photo and video, and the movie ISO drum. Pure.
 *
 * Ported from OpenCine `Sources/OpenCineNikon/NikonExposureProgram.swift`,
 * `NikonMovieAperture.swift`, `NikonExposureCompensation.swift` and `ISOPickerPolicy.swift`
 * (Apache-2.0, 871780a6, d39f1d35, 41f72404, 93e7399d), checked against `fixtures/nikon-exposure-program.tsv`,
 * `nikon-movie-aperture.tsv`, `nikon-exposure-compensation.tsv` and `nikon-iso-picker.tsv`.
 * Property codes per the Nikon MTP spec (ZR), cited, never copied.
 */
import type { ControlUnavailability } from '../cameras/notices';
import { bodyToken } from './bodies';
import { NikonProp } from './ptp';

// ---------------------------------------------------------------------------------------------
// Program

export const AUTO_PROGRAM = 'Auto';
const isUserBank = (mode: string) => mode.length === 2 && mode[0] === 'U' && /[0-9]/.test(mode[1]);

/** The program in force: a U bank runs its UserMode (0xD0FC) program. */
export function effectiveProgram(mode: string | null | undefined, userModeProgram: string | null | undefined): string | null {
  if (!mode) return null;
  return isUserBank(mode) ? (userModeProgram ?? null) : mode;
}

/** "R3D NE", "R3D NE 12-bit R3D" and the like: the codec that runs the dual-base ISO circuits. */
export function isR3DNECodec(codec: string | null | undefined): boolean {
  if (!codec) return false;
  return codec.trim().replace(/\s+\d+-bit\s+\S+$/, '').trim() === 'R3D NE';
}

/** The video MODE chip: hidden in R3D NE (the body runs it in M) and until a codec is reported. */
export const showsVideoModeReadout = (codec: string | null | undefined) => !!codec?.trim() && !isR3DNECodec(codec);

/** No body changes its program during a take. */
export const programUnavailability = (recording: boolean): ControlUnavailability | null => (recording ? 'lockedWhileRecording' : null);

/** R3D NE in Auto refuses every movie ISO write. */
export function isoUnavailability(codec: string | null | undefined, mode: string | null | undefined, userModeProgram: string | null | undefined): ControlUnavailability | null {
  return isR3DNECodec(codec) && effectiveProgram(mode, userModeProgram) === AUTO_PROGRAM ? 'readOnlyInMode' : null;
}

// ---------------------------------------------------------------------------------------------
// Movie aperture

export const MOVIE_APERTURE_OWNED_REASON = 'The camera sets the aperture in this mode.';

/** MovieFnumber (0xD1A9) answers Access_Denied outside A and M; an unread mode is never greyed. */
export function isMovieApertureCameraOwned(mode: string | null | undefined, userModeProgram: string | null | undefined): boolean {
  const m = mode?.trim();
  if (!m) return false;
  const program = m.startsWith('U') ? userModeProgram : m;
  if (!program) return false;
  return program !== 'A' && program !== 'M';
}

// ---------------------------------------------------------------------------------------------
// Exposure compensation: photo 0x5010 (±5 EV), video 0xD1AB (±3 EV), INT16 EV × 1000 with thirds
// as 333 / 666 (Nikon MTP spec (ZR)).

export const MINUS_SIGN = '−';
export type Fraction = { num: number; den: number };

const gcd = (a: number, b: number): number => (b === 0 ? Math.abs(a) || 1 : gcd(b, a % b));
export function fraction(num: number, den = 1): Fraction {
  const g = gcd(Math.abs(num), Math.abs(den));
  const sign = den < 0 ? -1 : 1;
  return { num: (sign * num) / g || 0, den: (sign * den) / g };
}

export const evProperty = (photo: boolean) => (photo ? NikonProp.exposureBiasCompensation : NikonProp.movieExposureBiasCompensation);
export const evLimit = (photo: boolean) => (photo ? 5000 : 3000);

function thousandths(f: Fraction): number | null {
  const mag = Math.abs(f.num);
  const whole = Math.floor(mag / f.den);
  const rem = mag % f.den;
  let frac: number;
  if (f.den === 1) frac = 0;
  else if (f.den === 2 && rem === 1) frac = 500;
  else if (f.den === 3 && rem === 1) frac = 333;
  else if (f.den === 3 && rem === 2) frac = 666;
  else return null;
  const v = whole * 1000 + frac;
  return f.num < 0 ? -v : v;
}

function stopsFromThousandths(value: number): Fraction | null {
  const mag = Math.abs(value);
  const whole = Math.floor(mag / 1000);
  let f: Fraction;
  switch (mag % 1000) {
    case 0: f = fraction(0); break;
    case 333: f = fraction(1, 3); break;
    case 500: f = fraction(1, 2); break;
    case 666: f = fraction(2, 3); break;
    default: return null;
  }
  const m = fraction(whole * f.den + f.num, f.den);
  return value < 0 ? fraction(-m.num, m.den) : m;
}

/** "+1.7", "−0.3", "0.0": one decimal, U+2212 for minus. */
export function evLabelFromStops(stops: number): string {
  const magnitude = Math.abs(stops).toFixed(1);
  return magnitude === '0.0' ? magnitude : (stops < 0 ? MINUS_SIGN : '+') + magnitude;
}

export function evStopsFromLabel(label: string): Fraction | null {
  const text = label.trim();
  if (text === '0.0') return fraction(0);
  const negative = text.startsWith(MINUS_SIGN) || text.startsWith('-');
  if (!negative && !text.startsWith('+')) return null;
  const parts = text.slice(1).split('.');
  if (parts.length !== 2 || parts[1].length !== 1 || !/^[0-9]+$/.test(parts[0]) || !/^[0-9]$/.test(parts[1])) return null;
  const whole = Number(parts[0]);
  if (whole > 5) return null;
  let m: Fraction;
  switch (Number(parts[1])) {
    case 0: m = fraction(whole); break;
    case 3: m = fraction(whole * 3 + 1, 3); break;
    case 5: m = fraction(whole * 2 + 1, 2); break;
    case 7: m = fraction(whole * 3 + 2, 3); break;
    default: return null;
  }
  return negative ? fraction(-m.num, m.den) : m;
}

export function evLabelFromFraction(f: Fraction): string | null {
  return thousandths(f) == null ? null : evLabelFromStops(f.num / f.den);
}

/** The label an INT16 reads as, or null when it is not a step the body lists. */
export function evLabelFromRaw(raw: number): string | null {
  if (Math.abs(raw) > 5000) return null;
  const f = stopsFromThousandths(raw);
  return f ? evLabelFromFraction(f) : null;
}

/** The INT16 a label writes, or null when it is not a step. */
export function evRawFromLabel(label: string): number | null {
  const f = evStopsFromLabel(label);
  const v = f ? thousandths(f) : null;
  return v == null || Math.abs(v) > 5000 ? null : v;
}

/** EV in stops (the app's number) to the INT16 thirds or halves code, or null off the grid. */
export function evRawFromStops(stops: number): number | null {
  for (const den of [1, 2, 3]) {
    const num = Math.round(stops * den);
    if (Math.abs(num / den - stops) < 0.05) {
      const v = thousandths(fraction(num, den));
      if (v != null && Math.abs(v) <= 5000) return v;
    }
  }
  return null;
}

/** The INT16 code read back to stops, or null. */
export function evStopsFromRaw(raw: number): number | null {
  if (Math.abs(raw) > 5000) return null;
  const f = stopsFromThousandths(raw);
  return f ? f.num / f.den : null;
}

/** For a body that lists no values: halves when ExposureEVStep (0xD056) is 3, thirds otherwise. */
export function evLadder(evStep: number | null | undefined, photo: boolean): string[] {
  const den = evStep === 3 ? 2 : 3;
  const whole = evLimit(photo) / 1000;
  const out: string[] = [];
  for (let n = -whole * den; n <= whole * den; n++) {
    const l = evLabelFromFraction(fraction(n, den));
    if (l) out.push(l);
  }
  return out;
}

/** The ladder as stops (the app's EV numbers). */
export const evLadderStops = (evStep: number | null | undefined, photo: boolean) =>
  evLadder(evStep, photo).map((l) => {
    const f = evStopsFromLabel(l)!;
    return f.num / f.den;
  });

/** A descriptor's values as labels: steps only, unique, ascending. */
export function evLabelsFromAdvertised(raw: readonly number[]): string[] {
  return [...new Set(raw)].filter((r) => evLabelFromRaw(r) != null).sort((a, b) => a - b).map((r) => evLabelFromRaw(r)!);
}

/** Greyed only in M with manual ISO: with Auto ISO the body applies it in M too. */
export function evUnavailability(mode: string | null | undefined, userModeProgram: string | null | undefined, isoAutoActive: boolean | null | undefined): ControlUnavailability | null {
  return effectiveProgram(mode, userModeProgram) === 'M' && isoAutoActive === false ? 'noEffectInMode' : null;
}

// ---------------------------------------------------------------------------------------------
// Movie ISO drum. The body's list is its MovieExposureIndex (0xD1AA) descriptor in every codec but
// R3D NE, and its dual-base MovieISOSensitivity (0x1D09E) descriptor in R3D NE (ZR only), which
// describes only the active base circuit (Nikon MTP spec (ZR)).

export const ISO_LOW_BASE = ['200', '250', '320', '400', '500', '640', '800', '1000', '1250', '1600', '2000', '2500', '3200'];
export const ISO_HIGH_BASE = ['1600', '2000', '2500', '3200', '4000', '5000', '6400', '8000', '10000', '12800', '16000', '20000', '25600'];
export const ISO_LOW_MARK = '800';
export const ISO_HIGH_MARK = '6400';
export const ISO_UNIFIED = [...new Set([...ISO_LOW_BASE, ...ISO_HIGH_BASE])];

export const isoDescriptorProperty = (codec: string | null | undefined) => (isR3DNECodec(codec) ? NikonProp.movieISOSensitivity : NikonProp.movieExposureIndex);

/** Positive values only, unique, ascending, as labels. */
export const isoLabelsFromAdvertised = (raw: readonly number[]) => [...new Set(raw.filter((v) => v > 0))].sort((a, b) => a - b).map(String);

/** The body's list, unless a dual-base circuit's list does not fit that circuit (a stale descriptor). */
function bodyList(advertised: readonly string[] | null | undefined, circuit: readonly string[] | null): readonly string[] | null {
  if (!advertised?.length) return null;
  if (!circuit) return advertised;
  const low = Number(circuit[0]);
  const high = Number(circuit[circuit.length - 1]);
  return advertised.every((v) => /^[0-9]+$/.test(v) && Number(v) >= low && Number(v) <= high) ? advertised : null;
}

/**
 * The drum's values. Tab 0/1 are Low/High Base in R3D NE; elsewhere tab 0 is the only fixed ladder
 * (the app's Auto ISO switch picks auto, not a tab). A live value the list lacks is slotted in.
 */
export function isoOptions(codec: string | null | undefined, tab: number, opts: { live?: string | null; advertised?: readonly string[] | null } = {}): string[] {
  const dual = isR3DNECodec(codec);
  const ladder = dual ? (tab === 1 ? ISO_HIGH_BASE : tab === 0 ? ISO_LOW_BASE : ISO_UNIFIED) : ISO_UNIFIED;
  const base = [...(bodyList(opts.advertised, dual ? ladder : null) ?? ladder)];
  const live = opts.live?.trim();
  if (live && /^[0-9]+$/.test(live) && !base.includes(live)) {
    const at = base.findIndex((v) => Number(v) > Number(live));
    if (at < 0) base.push(live);
    else base.splice(at, 0, live);
  }
  return base;
}

/** The values the drum marks as native bases: the circuit's base in R3D NE, both bases on a ZR. */
export function isoMarks(codec: string | null | undefined, tab: number, cameraName: string | null | undefined): string[] {
  if (isR3DNECodec(codec)) return tab === 0 ? [ISO_LOW_MARK] : tab === 1 ? [ISO_HIGH_MARK] : [];
  return bodyToken(cameraName)?.token === 'ZR' ? [ISO_LOW_MARK, ISO_HIGH_MARK] : [];
}

/** "A3200" while Auto ISO runs (never in R3D NE), otherwise null. */
export function autoIsoLabel(iso: number | null | undefined, isoAuto: boolean | null | undefined, codec: string | null | undefined): string | null {
  if (isR3DNECodec(codec) || isoAuto !== true || !iso || iso <= 0) return null;
  return `A${iso}`;
}
