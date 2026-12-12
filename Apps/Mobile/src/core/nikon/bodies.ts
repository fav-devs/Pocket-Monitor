/**
 * Which Nikon Z body a name belongs to, and what the first-generation bodies support when their
 * DeviceInfo was not read. Pure.
 *
 * Ported from OpenCine `Sources/OpenCineNikon/ZCameraCapabilityProfile.swift`
 * (`ZCameraBodyGeneration`, `generation1FallbackOperations`) (Apache-2.0, f48c820b: the Z5IIC
 * token, movie record and focus drive on gen-1 bodies).
 */
import { PtpOp } from './ptp';

/** 1: Z 5 / Z 6 / Z 7 / Z 50. 2: Z 6II / Z 7II / Z fc / Z 30. 3: Z 8 / Z 9 / Z 6III / Z f / Z 5II / Z 50II / ZR. */
export type ZBodyGeneration = 1 | 2 | 3;

/** Longest tokens first so "Z6III" is not read as the original Z 6. */
const MODEL_TOKENS: [string, ZBodyGeneration][] = [
  ['Z6III', 3],
  ['Z7III', 3],
  // The Z 5IIC ("Z5_2C") is a Z 5II with film-grain controls; its own entry keeps its name.
  ['Z5IIC', 3],
  ['Z50II', 3],
  ['Z5II', 3],
  ['Z6II', 2],
  ['Z7II', 2],
  ['ZFC', 2],
  ['Z30', 2],
  ['Z50', 1],
  ['ZR', 3],
  ['Z8', 3],
  ['Z9', 3],
  ['ZF', 3],
  ['Z5', 1],
  ['Z6', 1],
  ['Z7', 1],
];

/** USB product generation marks, longest needles first so `Z50_2` is not eaten as `Z5_2`. */
const USB_MARKS: [string, string][] = [
  ['Z50_2', 'Z50II'],
  ['Z 50_2', 'Z50II'],
  ['Z7_3', 'Z7III'],
  ['Z 7_3', 'Z7III'],
  ['Z6_3', 'Z6III'],
  ['Z 6_3', 'Z6III'],
  ['Z5_2', 'Z5II'],
  ['Z 5_2', 'Z5II'],
  ['Z7_2', 'Z7II'],
  ['Z 7_2', 'Z7II'],
  ['Z6_2', 'Z6II'],
  ['Z 6_2', 'Z6II'],
];

function applyUsbMarks(raw: string): string {
  let result = raw;
  for (const [needle, token] of USB_MARKS) {
    let from = 0;
    for (;;) {
      const at = result.indexOf(needle, from);
      if (at < 0) break;
      const after = at + needle.length;
      // A following digit starts a serial ("Z 6_1234567"), not a generation suffix.
      if (after < result.length && /[0-9]/.test(result[after])) {
        from = after;
        continue;
      }
      result = result.slice(0, at) + token + result.slice(after);
      from = at + token.length;
    }
  }
  return result;
}

/** A name reduced to letters and digits after the USB generation marks are rewritten. */
export function compactBodyName(raw: string): string {
  let s = raw.toUpperCase().split('NIKON').join('').split('DSC').join('');
  s = applyUsbMarks(s);
  return s.replace(/[^A-Z0-9]/g, '');
}

/** The model token that wins the longest match ("Z6III", "ZR"), or null. Never carries a serial. */
export function bodyToken(name: string | null | undefined): { token: string; generation: ZBodyGeneration } | null {
  if (!name) return null;
  const compact = compactBodyName(name);
  if (!compact) return null;
  for (const [token, generation] of MODEL_TOKENS) if (compact.includes(token)) return { token, generation };
  return null;
}

export const bodyGeneration = (name: string | null | undefined): ZBodyGeneration | null => bodyToken(name)?.generation ?? null;

/**
 * Operations a first-generation body is assumed to have when DeviceInfo failed: app mode by
 * property, live view, events, still capture, and (f48c820b) movie record and focus drive, which
 * all four gen-1 specs list (Nikon MTP spec, Z 5, Z 6, Z 7, Z 50).
 */
export const GENERATION1_FALLBACK_OPERATIONS: ReadonlySet<number> = new Set([
  0x90ca, 0x90c2, 0x9201, 0x9202, 0x9203, 0x9428, 0x90c7, 0x941c, 0x90c8, 0x100e, 0x9207, 0x90c0, 0x90cb, 0x920c,
  PtpOp.startMovieRecInCard,
  PtpOp.endMovieRec,
  PtpOp.afDrive,
  PtpOp.mfDrive,
  PtpOp.changeAfArea,
  PtpOp.afDriveCancel,
]);

/** Without DeviceInfo, an original Z 5 / 6 / 7 / 50 name gets the gen-1 surface; everything else stays unknown. */
export function fallbackOperations(known: ReadonlySet<number>, cameraName: string | null | undefined): ReadonlySet<number> {
  if (known.size > 0) return known;
  return bodyGeneration(cameraName) === 1 ? GENERATION1_FALLBACK_OPERATIONS : known;
}
