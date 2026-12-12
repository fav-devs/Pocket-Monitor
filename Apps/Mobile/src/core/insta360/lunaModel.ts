/**
 * The Luna bodies this app connects to: the model string each reports in device-information
 * option 48, its name for the operator and what its lenses can do. Insta360's Bluetooth service
 * BE80 is shared by more of its cameras, so only a body in `LUNA_SUPPORTED` gets the Luna profile.
 *
 * Ported from OpenCine `LunaModel` (d547ac5c, 7d54e830; Erik Sutton, MIT). Luna Ultra is
 * hardware-qualified upstream (firmware 1.1.15 to 1.2.7). Luna Pro is untested: its model string
 * and lens figures come from Insta360's public Luna Pro manual (one main camera, no telephoto;
 * 1x, 2x and 4x, 4x maximum), not from a camera. Pure.
 */

export interface LunaModel {
  /** What the camera reports in option 48, for example "Insta360 Luna Ultra". */
  reportedName: string;
  /** The operator's name for the body, for example "Luna Ultra". */
  name: string;
  /** A separate telephoto camera (Ultra's 3x). Without one every factor past 1x is a crop. */
  hasTelephoto: boolean;
  /** The highest zoom factor the body takes. */
  maximumZoom: number;
  /** The zoom presets the official app offers, ascending, 1x first. */
  zoomPresets: number[];
  /** Whether the body has been tried on hardware upstream. */
  hardwareQualified: boolean;
}

/** Main camera and 3x telephoto; presets as the official app offered them on fw 1.1.15. */
export const LUNA_ULTRA: LunaModel = {
  reportedName: 'Insta360 Luna Ultra',
  name: 'Luna Ultra',
  hasTelephoto: true,
  maximumZoom: 15,
  zoomPresets: [1, 2, 3, 6, 15],
  hardwareQualified: true,
};

/** The Ultra's main camera without the telephoto. Untested: no Luna Pro has connected yet. */
export const LUNA_PRO: LunaModel = {
  reportedName: 'Insta360 Luna Pro',
  name: 'Luna Pro',
  hasTelephoto: false,
  maximumZoom: 4,
  zoomPresets: [1, 2, 4],
  hardwareQualified: false,
};

/** Every body the integration connects to. */
export const LUNA_SUPPORTED: readonly LunaModel[] = [LUNA_ULTRA, LUNA_PRO];

/** The name for a Luna whose body is not known yet: a Bluetooth sighting carries no model. */
export const LUNA_FAMILY_NAME = 'Luna';

/** The factors a lens gives without a crop: 1x, and 3x on a body with a telephoto. */
export function lunaOpticalZoomStops(model: LunaModel): number[] {
  return model.hasTelephoto ? [1, 3] : [1];
}

function comparable(value: string): string {
  const words = value.toLowerCase().split(/\s+/).filter(Boolean);
  if (words[0] === 'insta360') words.shift();
  return words.join(' ');
}

/**
 * The supported body that reported `reported`, compared without case, surrounding or repeated
 * spaces and the "Insta360" prefix. `null` for any other camera, an unlisted Luna variant
 * included: its wire behaviour is unverified, so it is refused rather than guessed.
 */
export function identifyLuna(reported: string): LunaModel | null {
  const key = comparable(reported);
  if (!key) return null;
  return LUNA_SUPPORTED.find((m) => comparable(m.reportedName) === key) ?? null;
}

/** Whether `reported` names a Luna at all ("Insta360 Luna ..."), supported or not. */
export function isLunaFamily(reported: string): boolean {
  const key = comparable(reported);
  return key === 'luna' || key.startsWith('luna ');
}

/** "Insta360 Luna Ultra and Luna Pro": the supported bodies for operator copy. */
export function lunaSupportedNames(): string {
  const names = LUNA_SUPPORTED.map((m) => m.name);
  const list = names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `Insta360 ${list}`;
}

/** The copy for a refused camera: which camera it is and what `appName` supports. */
export function lunaUnsupportedMessage(reported: string, appName: string): string {
  const model = reported.split(/\s+/).filter(Boolean).join(' ');
  const supports = `${appName} currently supports the ${lunaSupportedNames()}.`;
  if (!model) return `This camera did not report its model. ${supports}`;
  if (isLunaFamily(model)) return `This camera is ${model}, a Luna model ${appName} does not support yet. ${supports}`;
  return `This camera is ${model}. ${supports}`;
}
