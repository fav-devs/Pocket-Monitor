/**
 * MovieRecProhibitionCondition (0xD0A4, UINT32 bit field, 0 = recording allowed) decoded into the
 * shared RecordBlock reasons, per body, and why a refused StartMovieRecInCard did not start. Pure.
 *
 * Ported from OpenCine `Sources/OpenCineNikon/NikonRecordProhibition.swift` (Apache-2.0, a2b6578b,
 * e20d1ad1), checked against `fixtures/nikon-record-prohibition.tsv`. Bit layouts per body from each
 * body's Nikon MTP spec (Remote SDK 2.1), cited, never copied:
 * - every Z body: 0 no card, 1 card error, 2 unformatted, 3 full, 9 still writing, 10 already
 *   recording, 12 live view zoomed, 13 photo mode, 14 not in application mode;
 * - all but Z 6 / Z 7: 11 card protected;
 * - Z 6 / Z 7: 15 log output on, 16 waiting for an external recorder with no card;
 * - Z 6II / Z 7II: 15 log output on, 17 10-bit HDMI under heavy load;
 * - all but Z 6 / Z 7 / Z 50: 18 sequence error, 19 lens error;
 * - ZR, Z 9, Z 8, Z 6III, Z 5II: 20 a codec the card cannot take.
 * The value is only defined while live view runs, so it is read during live view.
 */
import { RECORD_BLOCKS, type RecordBlock, type RecordInterruption } from '../cameras/notices';
import { bodyToken } from './bodies';
import { PtpResponse } from './ptp';

type Bit = [number, RecordBlock];

const COMMON: Bit[] = [
  [0, 'noCard'],
  [1, 'cardError'],
  [2, 'cardUnformatted'],
  [3, 'cardFull'],
  [9, 'stillWriting'],
  [10, 'alreadyRecording'],
  [12, 'liveViewZoomed'],
  [13, 'photoMode'],
  [14, 'remoteNotAllowed'],
];
const CARD_PROTECTED: Bit[] = [[11, 'cardWriteProtected']];
const SEQUENCE_AND_LENS: Bit[] = [
  [18, 'sequenceError'],
  [19, 'lensError'],
];
const CODEC_CARD: Bit[] = [[20, 'codecNeedsFasterCard']];

function layout(cameraName: string | null | undefined): Bit[] {
  switch (bodyToken(cameraName)?.token) {
    case 'Z6':
    case 'Z7':
      return [...COMMON, [15, 'logOutputOn'], [16, 'waitingForRecorder']];
    case 'Z6II':
    case 'Z7II':
      return [...COMMON, ...CARD_PROTECTED, [15, 'logOutputOn'], [17, 'hdmiOverload'], ...SEQUENCE_AND_LENS];
    case 'Z50':
      return [...COMMON, ...CARD_PROTECTED];
    case 'ZR':
    case 'Z9':
    case 'Z8':
    case 'Z6III':
    case 'Z5II':
      return [...COMMON, ...CARD_PROTECTED, ...SEQUENCE_AND_LENS, ...CODEC_CARD];
    default:
      return [...COMMON, ...CARD_PROTECTED, ...SEQUENCE_AND_LENS];
  }
}

/** The reasons `raw` names for this body, most actionable first. Reserved bits are ignored. */
export function recordBlocks(raw: number, cameraName: string | null | undefined): RecordBlock[] {
  const named = new Set(layout(cameraName).filter(([bit]) => ((raw >>> bit) & 1) === 1).map(([, b]) => b));
  return RECORD_BLOCKS.filter((b) => named.has(b));
}

/**
 * Why a refused StartMovieRecInCard did not start: the prohibition read right after the refusal
 * when it names a reason, otherwise the response. Never empty.
 */
export function startRefusal(response: number | null, prohibition: number | null, cameraName: string | null | undefined): RecordBlock[] {
  if (prohibition != null) {
    const named = recordBlocks(prohibition, cameraName);
    if (named.length) return named;
  }
  switch (response) {
    case PtpResponse.deviceBusy:
    case PtpResponse.bulbReleaseBusy:
    case PtpResponse.silentReleaseBusy:
    case PtpResponse.movieFrameReleaseBusy:
      return ['cameraBusy'];
    case PtpResponse.notLiveView:
      return ['liveViewOff'];
    case PtpResponse.accessDenied:
      return ['notAllowedNow'];
    default:
      return ['refused'];
  }
}

/** MovieRecordInterrupted (0xC105) parameter 1: 2 is a slow card, anything else a camera error (Nikon MTP spec, ZR). */
export const recordInterruption = (code: number | null | undefined): RecordInterruption => (code === 2 ? 'cardTooSlow' : 'cameraError');
