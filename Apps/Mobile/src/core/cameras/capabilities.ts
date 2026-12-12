/**
 * Camera vendors, models and the control-capability model that decides which controls a body
 * shows. Pure.
 *
 * The control families and their four states are upstream's capability vocabulary
 * (OpenCine `Sources/OpenCineCameraVocabulary`, `ControlCapability`), and the per-body tables
 * are the shared golden fixtures `Fixtures/control-capabilities-{dji,luna,nikon}.tsv`
 * (Apache-2.0, cb2c865), checked by `capabilities.test.ts`.
 */

export type CameraVendor = 'dji' | 'nikon' | 'insta360';

/** Every model id the app knows, mirrored from `src/camera/types.ts` `CameraModelId`. */
export type KnownModelId =
  | 'osmo-pocket-3'
  | 'osmo-pocket-4'
  | 'osmo-pocket-4-pro'
  | 'osmo-nano'
  | 'osmo-action-6'
  | 'nikon-zr'
  | 'nikon-z'
  | 'insta360-luna-ultra'
  | 'unknown';

export const CONTROL_FAMILIES = [
  'iso',
  'shutter',
  'whiteBalance',
  'tint',
  'iris',
  'ndFilter',
  'focus',
  'tapFocus',
  'faceMetering',
  'exposureCompensation',
  'codecColor',
  'recordingFormat',
  'audio',
  'liveAudioLevels',
  'zoom',
  'gimbal',
  'headTracking',
  'timecode',
  'recording',
  'photo',
  'media',
  'mediaDelete',
  'multiview',
] as const;
export type ControlFamily = (typeof CONTROL_FAMILIES)[number];

/**
 * `offered`: the operator can change it. `readout`: shown, not changeable. `unknown`: not yet
 * established on this body (treated as hidden). `unsupported`: the body has no such control.
 */
export type ControlSupport = 'offered' | 'readout' | 'unknown' | 'unsupported';
export type ControlCapabilityTable = Record<ControlFamily, ControlSupport>;

const CODE: Record<string, ControlSupport> = { o: 'offered', r: 'readout', u: 'unknown', x: 'unsupported' };

function table(code: string): ControlCapabilityTable {
  if (code.length !== CONTROL_FAMILIES.length) throw new Error(`capability code has ${code.length} entries`);
  return Object.fromEntries(CONTROL_FAMILIES.map((f, i) => [f, CODE[code[i]]])) as ControlCapabilityTable;
}

/** Upstream tables by integration and body, in `CONTROL_FAMILIES` order (see the fixtures). */
export const UPSTREAM_CAPABILITY_CODES: Record<string, string> = {
  'dji|Osmo Pocket 4 Pro': 'ooooxxoouoooorooorooooo',
  'dji|Osmo Pocket 4': 'ooooxxoouoooorooorooooo',
  'dji|Osmo Pocket 3': 'ooooxxoouoooorooorooooo',
  'dji|Osmo Nano': 'ooooxxxxuoooorxxxxooooo',
  'dji|Osmo Action 6': 'oooooxxxuoooorxxxroooou',
  'dji|Osmo Action 5 Pro': 'ooooxxxxuoooorxxxroooou',
  'dji|Osmo Action 4': 'ooooxxxxuoooorxxxroooou',
  'dji|Osmo 360': 'ooooxxxxuoooorxxxroooou',
  'luna|Luna Ultra': 'ooouxxooooooxxoooroooou',
  'nikon|ZR movie': 'ooouoxoouuooouuxxrooooo',
};

export function upstreamCapabilities(integration: string, body: string): ControlCapabilityTable | null {
  const code = UPSTREAM_CAPABILITY_CODES[`${integration}|${body}`];
  return code ? table(code) : null;
}

const UPSTREAM_BODY: Partial<Record<KnownModelId, string>> = {
  'osmo-pocket-3': 'dji|Osmo Pocket 3',
  'osmo-pocket-4': 'dji|Osmo Pocket 4',
  'osmo-pocket-4-pro': 'dji|Osmo Pocket 4 Pro',
  'osmo-nano': 'dji|Osmo Nano',
  'osmo-action-6': 'dji|Osmo Action 6',
  'nikon-zr': 'nikon|ZR movie',
  'nikon-z': 'nikon|ZR movie',
  'insta360-luna-ultra': 'luna|Luna Ultra',
};

/**
 * What Pocket Monitor builds for each family on non-DJI bodies today. Upstream offers more than
 * this app drives yet; a family the session cannot carry out is narrowed here, never shown dead.
 * See `docs/camera-integrations.md`.
 */
const POCKET_MONITOR_NARROWING: Partial<Record<CameraVendor, Partial<ControlCapabilityTable>>> = {
  nikon: {
    // Built: ISO, shutter (speed circuit), white balance, iris, focus mode, record, timecode,
    // level, sound meter; wave 2 adds tap focus (ChangeAfArea + AfDrive), EV in photo and video
    // (OpenCine d39f1d35: upstream's fixture still reads `unknown` for EV, but its session drives
    // it), and the codec / format pickers in the Camera sheet. Not yet: audio settings, stills,
    // media, Multiview.
    exposureCompensation: 'offered',
    codecColor: 'readout',
    audio: 'unknown',
    liveAudioLevels: 'readout',
    photo: 'unknown',
    media: 'unknown',
    mediaDelete: 'unknown',
    multiview: 'unknown',
  },
};

export function vendorOfModel(model: string): CameraVendor {
  if (model.startsWith('nikon-')) return 'nikon';
  if (model.startsWith('insta360-')) return 'insta360';
  return 'dji';
}

/** The control table this app uses for a model (upstream's, narrowed to what is built here). */
export function controlCapabilitiesFor(model: string): ControlCapabilityTable | null {
  const key = UPSTREAM_BODY[model as KnownModelId];
  if (!key) return null;
  const base = table(UPSTREAM_CAPABILITY_CODES[key]);
  const narrowing = POCKET_MONITOR_NARROWING[vendorOfModel(model)] ?? {};
  return { ...base, ...narrowing };
}

/** Shown at all (offered or readout). */
export const isShown = (s: ControlSupport | undefined) => s === 'offered' || s === 'readout';
export const isOffered = (s: ControlSupport | undefined) => s === 'offered';

/** Nikon DeviceInfo model string → model id ("ZR" is the qualified body; every other Z is `nikon-z`). */
export function nikonModelId(deviceModel: string): 'nikon-zr' | 'nikon-z' {
  return deviceModel.trim().toUpperCase() === 'ZR' ? 'nikon-zr' : 'nikon-z';
}

export function vendorDisplayName(vendor: CameraVendor): string {
  return vendor === 'nikon' ? 'Nikon' : vendor === 'insta360' ? 'Insta360' : 'DJI';
}
