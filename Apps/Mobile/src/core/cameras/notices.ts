/**
 * One set of operator notices for every camera: why the camera refused a change, why a control is
 * greyed, why a camera will not record, why a take stopped, and how loud each notice is. Pure.
 *
 * Ported from OpenCine `Sources/OpenCineCameraVocabulary/ControlNotices.swift`,
 * `RecordNotices.swift` and `CaptureLadder.toggledValue` (Apache-2.0, ab80fddb, afa49d25,
 * e20d1ad1, b53a44ad), checked against the shared fixtures `control-notices.tsv` and
 * `record-notices.tsv`. An integration maps its own protocol answers onto these cases (Nikon:
 * `src/core/nikon/refusal.ts`, `recordProhibition.ts`), so "the camera was busy" never reads as
 * "the setting is locked", whichever camera said it.
 */

/** Why the camera refused a control change, or did not keep it. */
export type ControlRefusal =
  | 'cameraBusy'
  | 'notAllowedNow'
  | 'controlLocked'
  | 'valueNotAccepted'
  | 'notSupported'
  | 'notApplied'
  | 'setOnCameraDial'
  | 'refused';

export const CONTROL_REFUSALS: readonly ControlRefusal[] = [
  'cameraBusy',
  'notAllowedNow',
  'controlLocked',
  'valueNotAccepted',
  'notSupported',
  'notApplied',
  'setOnCameraDial',
  'refused',
];

const REFUSAL_DETAIL: Record<ControlRefusal, string> = {
  cameraBusy: 'Camera busy. Try again in a moment.',
  notAllowedNow: "Not allowed in the camera's current mode.",
  controlLocked: 'Locked on the camera (Control lock).',
  valueNotAccepted: 'The camera does not accept that value.',
  notSupported: 'Not supported by this camera.',
  notApplied: 'The camera did not apply the change.',
  setOnCameraDial: 'Set on the camera dial.',
  refused: 'The camera refused the change.',
};

export const refusalDetail = (r: ControlRefusal) => REFUSAL_DETAIL[r];
/** "ISO: Camera busy. Try again in a moment." */
export const refusalNotice = (r: ControlRefusal, setting: string) => `${setting}: ${REFUSAL_DETAIL[r]}`;
/** Only a busy camera can take the same request unchanged a moment later. */
export const isTransientRefusal = (r: ControlRefusal) => r === 'cameraBusy';

/** Why a control tile is greyed; shown as a visible one-line notice when tapped. */
export type ControlUnavailability =
  | 'notReported'
  | 'cameraControlled'
  | 'readOnlyInMode'
  | 'setOnCameraDial'
  | 'lockedWhileRecording'
  | 'noEffectInMode';

export const CONTROL_UNAVAILABILITIES: readonly ControlUnavailability[] = [
  'notReported',
  'cameraControlled',
  'readOnlyInMode',
  'setOnCameraDial',
  'lockedWhileRecording',
  'noEffectInMode',
];

const UNAVAILABLE_DETAIL: Record<ControlUnavailability, string> = {
  notReported: 'Not reported by the camera.',
  cameraControlled: 'Controlled by the camera in this mode.',
  readOnlyInMode: "Read-only in the camera's current mode.",
  setOnCameraDial: 'Set on the camera dial.',
  lockedWhileRecording: 'Locked while recording.',
  noEffectInMode: "No effect in the camera's current mode.",
};

export const unavailabilityDetail = (u: ControlUnavailability) => UNAVAILABLE_DETAIL[u];
/** "Mode: Set on the camera dial." */
export const unavailabilityNotice = (u: ControlUnavailability, setting: string) => `${setting}: ${UNAVAILABLE_DETAIL[u]}`;

/** Why a camera will not start recording, most actionable first. */
export type RecordBlock =
  | 'noCard'
  | 'cardError'
  | 'cardUnformatted'
  | 'cardWriteProtected'
  | 'cardFull'
  | 'codecNeedsFasterCard'
  | 'photoMode'
  | 'liveViewZoomed'
  | 'remoteNotAllowed'
  | 'waitingForRecorder'
  | 'logOutputOn'
  | 'hdmiOverload'
  | 'sequenceError'
  | 'lensError'
  | 'stillWriting'
  | 'alreadyRecording'
  | 'cameraBusy'
  | 'liveViewOff'
  | 'notAllowedNow'
  | 'refused';

/** In priority order: the first of several is the one a notice names. */
export const RECORD_BLOCKS: readonly RecordBlock[] = [
  'noCard',
  'cardError',
  'cardUnformatted',
  'cardWriteProtected',
  'cardFull',
  'codecNeedsFasterCard',
  'photoMode',
  'liveViewZoomed',
  'remoteNotAllowed',
  'waitingForRecorder',
  'logOutputOn',
  'hdmiOverload',
  'sequenceError',
  'lensError',
  'stillWriting',
  'alreadyRecording',
  'cameraBusy',
  'liveViewOff',
  'notAllowedNow',
  'refused',
];

const BLOCK_DETAIL: Record<RecordBlock, string> = {
  noCard: 'No card in the camera.',
  cardError: 'Card error. Check the card.',
  cardUnformatted: 'Format the card in the camera.',
  cardWriteProtected: 'The card is write-protected.',
  cardFull: 'The card is full.',
  codecNeedsFasterCard: 'This codec needs a CFexpress or exFAT card.',
  photoMode: 'Switch the camera to video.',
  liveViewZoomed: 'Exit zoom on the camera.',
  remoteNotAllowed: 'The camera does not allow remote recording now.',
  waitingForRecorder: 'Waiting for the external recorder, and no card.',
  logOutputOn: 'Turn off N-Log HDMI output on the camera.',
  hdmiOverload: '10-bit HDMI output at this frame size blocks card recording.',
  sequenceError: 'The camera reported a sequence error.',
  lensError: 'Lens error. Check the lens.',
  stillWriting: 'Still writing to the card.',
  alreadyRecording: 'The camera is already recording.',
  cameraBusy: 'Camera busy. Try again in a moment.',
  liveViewOff: 'Live view is off.',
  notAllowedNow: "Not allowed in the camera's current mode.",
  refused: 'The camera refused it.',
};

export const RECORD_BLOCK_PREFIX = 'Not recording: ';
export const recordBlockDetail = (b: RecordBlock) => BLOCK_DETAIL[b];
/** The red notice for a start this reason blocked. */
export const recordBlockNotice = (b: RecordBlock) => RECORD_BLOCK_PREFIX + BLOCK_DETAIL[b];
/** Short-lived states dim the record control but are not announced. */
export const isAnnouncedBlock = (b: RecordBlock) => b !== 'stillWriting' && b !== 'alreadyRecording' && b !== 'cameraBusy';
/** The reason a notice names among several: the most actionable one. */
export const primaryRecordBlock = (blocks: Iterable<RecordBlock>): RecordBlock | null => {
  const set = new Set(blocks);
  return RECORD_BLOCKS.find((b) => set.has(b)) ?? null;
};

/** Why a running take stopped without the operator asking. */
export type RecordInterruption = 'cardTooSlow' | 'cameraError';
export const RECORD_INTERRUPTION_PREFIX = 'Recording stopped: ';
const INTERRUPTION_DETAIL: Record<RecordInterruption, string> = {
  cardTooSlow: 'The card is too slow.',
  cameraError: 'The camera reported an error.',
};
export const recordInterruptionNotice = (i: RecordInterruption) => RECORD_INTERRUPTION_PREFIX + INTERRUPTION_DETAIL[i];

/** How loud a notice is, derived from the shared sentences. */
export type NoticeSeverity = 'neutral' | 'warning' | 'failure';

const WARNING_DETAILS = [...Object.values(REFUSAL_DETAIL), ...Object.values(UNAVAILABLE_DETAIL)];

export function noticeSeverity(notice: string): NoticeSeverity {
  if (notice.startsWith(RECORD_BLOCK_PREFIX) || notice.startsWith(RECORD_INTERRUPTION_PREFIX)) return 'failure';
  if (WARNING_DETAILS.some((d) => notice.endsWith(`: ${d}`))) return 'warning';
  return 'neutral';
}

/** The app's toast tone for a notice: failures red, refusals yellow, the rest neutral. */
export function noticeTone(notice: string): 'info' | 'warning' | 'error' {
  const s = noticeSeverity(notice);
  return s === 'failure' ? 'error' : s === 'warning' ? 'warning' : 'info';
}

/**
 * What a tap on a two-value tile writes: the other of exactly two values when the current one is
 * known and listed and nothing locks the setting. Null opens the picker instead.
 */
export function toggledValue(current: string | null | undefined, values: readonly string[], locked = false): string | null {
  if (locked || values.length !== 2 || current == null || values[0] === values[1]) return null;
  const i = values.indexOf(current);
  return i < 0 ? null : values[1 - i];
}
