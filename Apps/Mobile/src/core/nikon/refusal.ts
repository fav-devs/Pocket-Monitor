/**
 * How a Nikon write refusal reads, which values a body keeps on its dial in PC camera mode, and
 * the Remote Mode offer. Pure.
 *
 * Ported from OpenCine `Sources/OpenCineNikon/NikonControlRefusal.swift` (Apache-2.0, 9e38cc0f,
 * 388d8dd4), checked against `fixtures/nikon-control-refusals.tsv`. Codes per the Nikon MTP spec
 * (Remote SDK 2.1), cited, never copied.
 */
import type { ControlRefusal } from '../cameras/notices';
import { bodyToken } from './bodies';
import { PtpResponse } from './ptp';

/**
 * The refusal a property-write answer names, or null for OK. Access_Denied is a state refusal,
 * never busy; it reads as the Control lock only when the lock readback is on, and as a dial
 * value only on a body that refuses the property in PC camera mode.
 */
export function nikonRefusal(response: number, opts: { controlLockEngaged?: boolean; dialOwned?: boolean } = {}): ControlRefusal | null {
  switch (response) {
    case PtpResponse.ok:
    case PtpResponse.sessionAlreadyOpen:
      return null;
    case PtpResponse.deviceBusy:
    case PtpResponse.bulbReleaseBusy:
    case PtpResponse.silentReleaseBusy:
    case PtpResponse.movieFrameReleaseBusy:
      return 'cameraBusy';
    case PtpResponse.accessDenied:
      return opts.controlLockEngaged ? 'controlLocked' : opts.dialOwned ? 'setOnCameraDial' : 'notAllowedNow';
    case PtpResponse.invalidDevicePropValue:
    case PtpResponse.invalidDevicePropFormat:
      return 'valueNotAccepted';
    case PtpResponse.devicePropNotSupported:
      return 'notSupported';
    case PtpResponse.invalidStatus:
    case PtpResponse.notLiveView:
    case PtpResponse.storeNotAvailable:
    case PtpResponse.cameraModeNotAdjustFnumber:
      return 'notAllowedNow';
    default:
      return 'refused';
  }
}

const EXPOSURE_PROGRAM = 0x500e;
/** Exposure program, shutter, ISO, Auto ISO and movie exposure compensation (Zf). */
const ZF = [EXPOSURE_PROGRAM, 0xd0b4, 0xd16a, 0xd1aa, 0xd100, 0xd1a8, 0xd1ab];

/**
 * Raw property codes a body refuses in PC camera mode (the state a host session starts in): the
 * dials keep them until Remote Mode. ZR, Z 9 and Z 8 list none (Nikon MTP spec, per body).
 */
export function dialOwnedProperties(cameraName: string | null | undefined): ReadonlySet<number> {
  switch (bodyToken(cameraName)?.token) {
    case 'ZF':
      return new Set(ZF);
    case 'ZFC':
      return new Set([...ZF, 0x500d, 0x500f, 0x5010]);
    case 'Z6III':
    case 'Z5II':
    case 'Z50II':
      return new Set([EXPOSURE_PROGRAM]);
    default:
      return new Set();
  }
}

export const isDialOwned = (property: number, cameraName: string | null | undefined) => dialOwnedProperties(cameraName).has(property);

/** The app's controls a body keeps on its dial in PC camera mode (fixture `control` rows). */
export type NikonDialControl = 'EXPOSURE_MODE' | 'ISO' | 'SHUTTER' | 'STILL_ISO' | 'STILL_SHUTTER' | 'IRIS' | 'WHITE_BALANCE' | 'STILL_IRIS';
const CONTROL_PROPERTIES: Record<NikonDialControl, number[]> = {
  EXPOSURE_MODE: [EXPOSURE_PROGRAM],
  ISO: [0xd1aa],
  SHUTTER: [0xd1a8],
  STILL_ISO: [0xd0b4],
  STILL_SHUTTER: [0xd100],
  IRIS: [0xd1a9],
  WHITE_BALANCE: [0xd23a],
  STILL_IRIS: [0x5007],
};
export const isControlDialOwned = (control: NikonDialControl, cameraName: string | null | undefined) =>
  CONTROL_PROPERTIES[control].some((p) => isDialOwned(p, cameraName));

/** The Remote Mode offer's words, shared by every shell. */
export const NIKON_REMOTE_MODE_TEXT = {
  offer:
    "Remote Mode lets the app set it. The camera's dials stop working until you disconnect, and leaving Remote Mode returns every setting to the dial positions.",
  action: 'Use Remote Mode',
  held: "Remote Mode on. The camera's dials are off until you disconnect.",
  refused: 'The camera could not switch to Remote Mode now. Try again.',
} as const;
