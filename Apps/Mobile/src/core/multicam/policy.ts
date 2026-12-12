/**
 * Whether a camera may join a Multiview stage, whether the stage shows its picture, and the
 * admission check that runs before any step that disturbs a camera (moving it onto the shared
 * network). Every camera integration answers through one `MultiviewCameraPolicy`, so a later
 * integration (another make, a camera that joins networks from its own menus) declares its own
 * rules instead of the stage special-casing it.
 *
 * Source of truth (Apache-2.0): OpenCine `OpenCineCore/MultiviewCameraPolicy.swift` and
 * `MulticamQualification.swift` (`de636dd1`, `dbfbed4f`), `OpenCineDJI/MulticamCommands.swift`
 * (`MulticamSupport.qualification`) and `OpenCineMulticam/ResourceAdmission.swift`. Model ids are
 * this app's (`CameraModelId` strings); claims are reduced to what a phone stage has: one shared
 * network and one decoder per picture.
 */

export type MulticamRefusal = 'already-member' | 'unsupported-configuration' | 'operation-unavailable' | 'not-reachable';

/** An integration's verdict on adding this camera configuration to a stage. */
export type MulticamQualification = { kind: 'qualified' } | { kind: 'unknown' } | { kind: 'refused'; reason: MulticamRefusal };

export const QUALIFIED: MulticamQualification = { kind: 'qualified' };

export interface MultiviewCameraPolicy<Camera> {
  /** Whether this camera, in this configuration, may join a stage. */
  qualification(camera: Camera, experimental: boolean): MulticamQualification;
  /** Whether the stage shows this camera's picture (without it only the network join is checked). */
  hasPreview(camera: Camera): boolean;
  /** Whether the stage may find the camera by probing hosts on the shared network. */
  discoversByProbe: boolean;
  /** The form two addresses compare in (reserved, excluded and controlled hosts). */
  hostKey(address: string): string;
}

/** DJI bodies whose Multiview preview start is captured (OpenCine `MulticamSupport.hasPreview`). */
const DJI_PREVIEW = new Set(['osmo-pocket-3', 'osmo-pocket-4', 'osmo-pocket-4-pro', 'osmo-nano']);
/** DJI bodies the station join knows, with or without a preview (`MulticamSupport.appears`). */
const DJI_LISTED = new Set([...DJI_PREVIEW, 'osmo-action-6']);

/**
 * DJI's policy: a listed body with a captured preview is qualified; a listed body without one
 * only on the operator's experimental opt-in; an unreported model is unknown (it blocks
 * admission, as upstream). Members are found by probing the shared network.
 */
export const djiMultiviewPolicy: MultiviewCameraPolicy<{ model: string }> = {
  qualification({ model }, experimental) {
    if (!model || model === 'unknown') return { kind: 'unknown' };
    if (!DJI_LISTED.has(model) || !(DJI_PREVIEW.has(model) || experimental)) return { kind: 'refused', reason: 'unsupported-configuration' };
    return QUALIFIED;
  },
  hasPreview: ({ model }) => DJI_PREVIEW.has(model),
  discoversByProbe: true,
  hostKey: (address) => address.trim().toLowerCase(),
};

/**
 * A stage member or candidate as admission sees it. `network` is the infrastructure network the
 * route needs on this phone (null: none, e.g. a demo camera or a feed already on the phone's
 * network); `decoders` is 1 for a route that carries a picture.
 */
export interface AdmissionRequest {
  id: string;
  network: string | null;
  decoders: number;
  bitsPerSecond?: number;
}

/** The app's tested limits (`qualifiedEntries` is a product limit, never an engine constant). */
/** A stage's camera count in words, one to eight (digits past that). */
export const countWord = (n: number) => ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'][n - 1] ?? String(n);

export interface AdmissionBudget {
  entries: number | null;
  decoders?: number | null;
  bitsPerSecond?: number | null;
}

export type AdmissionReason =
  | { kind: 'qualification-unknown' }
  | { kind: 'refused'; reason: MulticamRefusal }
  | { kind: 'over-limit'; limit: number }
  | { kind: 'network-conflict'; with: string }
  | { kind: 'decoders'; needed: number; limit: number }
  | { kind: 'bandwidth'; needed: number; limit: number };

/**
 * Empty when the candidate may join next to `members`. It describes only: it never provisions,
 * joins or sends a command, and unknown qualification blocks (it never guesses camera state).
 */
export function admissionReasons(
  candidate: AdmissionRequest,
  qualification: MulticamQualification,
  members: AdmissionRequest[],
  budget: AdmissionBudget,
): AdmissionReason[] {
  const reasons: AdmissionReason[] = [];
  if (qualification.kind === 'unknown') reasons.push({ kind: 'qualification-unknown' });
  if (qualification.kind === 'refused') reasons.push({ kind: 'refused', reason: qualification.reason });
  const others = members.filter((m) => m.id !== candidate.id);
  if (budget.entries != null && others.length + 1 > budget.entries) reasons.push({ kind: 'over-limit', limit: budget.entries });
  // One phone joins one Wi-Fi: every route that needs a network needs the same one.
  if (candidate.network != null) {
    const clash = others.find((m) => m.network != null && m.network !== candidate.network);
    if (clash) reasons.push({ kind: 'network-conflict', with: clash.id });
  }
  const all = [...others, candidate];
  const decoders = all.reduce((n, m) => n + m.decoders, 0);
  if (budget.decoders != null && decoders > budget.decoders) reasons.push({ kind: 'decoders', needed: decoders, limit: budget.decoders });
  const bits = all.reduce((n, m) => n + (m.bitsPerSecond ?? 0), 0);
  if (budget.bitsPerSecond != null && bits > budget.bitsPerSecond) reasons.push({ kind: 'bandwidth', needed: bits, limit: budget.bitsPerSecond });
  return reasons;
}

/** The operator's words for the first reason (upstream `MultiviewCopy`). */
export function admissionText(reasons: AdmissionReason[]): string {
  const r = reasons[0];
  if (!r) return '';
  switch (r.kind) {
    case 'qualification-unknown':
    case 'refused':
      return r.kind === 'refused' && r.reason === 'already-member' ? 'This camera is already in Multiview.' : 'Multiview preview is not available for this camera model yet.';
    case 'over-limit':
      return `Multiview shows up to ${countWord(r.limit)} cameras.`;
    case 'network-conflict':
      return 'This camera needs a different Wi-Fi than the cameras on the stage.';
    case 'decoders':
      return 'This phone cannot show another picture.';
    case 'bandwidth':
      return 'The shared Wi-Fi cannot carry another picture.';
  }
}
