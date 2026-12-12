/**
 * The body's own open capture runs: focus shift and the interval timer, started with
 * InitiateOpenCaptureV (0x9445), stopped with TerminateOpenCaptureV (0x9446), read with
 * GetOpenCaptureInfo (0x9447) and ended by OpenCaptureComplete (0xC10F). Pure.
 *
 * Ported from OpenCine `Sources/OpenCineNikon/NikonOpenCapture.swift` (Apache-2.0, 88308547,
 * 6977d92c), checked against `fixtures/nikon-open-capture.tsv`. Source: Nikon MTP spec (ZR, Z9,
 * Z8, Z6III, Zf, Z5II, Z50II), cited, never copied.
 */

export type OpenCaptureSort = 'intervalTimer' | 'focusShift';
/** CaptureSort parameter: 1 interval timer, 2 focus shift. */
export const OPEN_CAPTURE_SORT_CODE: Record<OpenCaptureSort, number> = { intervalTimer: 1, focusShift: 2 };
export const OPEN_CAPTURE_TITLE: Record<OpenCaptureSort, string> = {
  intervalTimer: 'Camera interval timer',
  focusShift: 'Camera focus shift',
};

export function openCaptureRefusal(sort: OpenCaptureSort, code: number | null | undefined): string {
  const title = OPEN_CAPTURE_TITLE[sort];
  if (code == null) return `${title}: the camera did not answer.`;
  switch (code) {
    case 0x200f:
      return `${title} refused. Check the camera is in photo mode with Bulb, Time, HDR, bracketing, pixel shift and high-speed frame capture off.`;
    case 0x200c:
      return `${title} refused: the card is full.`;
    case 0x2013:
      return `${title} refused: no memory card.`;
    case 0x200e:
      return `${title} refused: the card is write-protected.`;
    case 0xa022:
      return `${title} refused: the card is not formatted.`;
    case 0xa021:
      return `${title} refused: the card could not be read.`;
    case 0x2019:
      return `${title} refused: the camera is busy. Try again.`;
    case 0x2005:
    case 0x2006:
      return `${title} is not available on this camera.`;
    default:
      return `${title} refused (0x${code.toString(16).toUpperCase().padStart(4, '0')}).`;
  }
}

function duration(seconds: number): string {
  const parts: [number, string][] = [
    [Math.floor(seconds / 3600), 'h'],
    [Math.floor((seconds % 3600) / 60), 'min'],
    [seconds % 60, 's'],
  ];
  return parts
    .filter(([v]) => v > 0)
    .map(([v, u]) => `${v} ${u}`)
    .join(' ');
}

/** The start answer: response p1 shots, p2 seconds. */
export function openCaptureStarted(sort: OpenCaptureSort, params: readonly number[]): string {
  const shots = params[0] ?? 0;
  const seconds = params[1] ?? 0;
  let text = `${OPEN_CAPTURE_TITLE[sort]} started: ${shots} shot${shots === 1 ? '' : 's'}`;
  if (seconds > 0) text += ` over ${duration(seconds)}`;
  return `${text}.`;
}

/** SpecialShootingMode (0x1D002) / the info dataset's condition. */
export type SpecialShootingMode = 'stopped' | 'intervalTimer' | 'focusShift' | 'other';
export const specialShootingMode = (raw: number): SpecialShootingMode => (raw === 0 ? 'stopped' : raw === 1 ? 'intervalTimer' : raw === 2 ? 'focusShift' : 'other');

export interface OpenCaptureInfo {
  condition: SpecialShootingMode;
  shots: number;
  seconds: number;
}

/** GetOpenCaptureInfo's dataset: UINT16 at 2 the condition, UINT32 at 4 shots, UINT32 at 8 seconds. */
export function parseOpenCaptureInfo(b: Uint8Array): OpenCaptureInfo | null {
  if (b.length < 12) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return { condition: specialShootingMode(Math.min(dv.getUint16(2, true), 0xff)), shots: dv.getUint32(4, true), seconds: dv.getUint32(8, true) };
}

/** OpenCaptureComplete: p1 the start TransactionID (0 when started on the body), p2 the end factor. */
export function openCaptureCompletion(params: readonly number[]): { startedOnCamera: boolean; endFactor: number } {
  return { startedOnCamera: (params[0] ?? 0) === 0, endFactor: params.length > 1 ? params[1] : 0xffffffff };
}

export function openCaptureCompleteMessage(sort: OpenCaptureSort, endFactor: number): string {
  const title = OPEN_CAPTURE_TITLE[sort];
  switch (endFactor) {
    case 0:
      return `${title} done.`;
    case 1:
      return `${title} stopped: the card is full.`;
    case 2:
      return `${title} stopped: the camera's buffer is full.`;
    default:
      return `${title} stopped.`;
  }
}

/** CaptureSkip (0xC103), p1 the count. */
export const captureSkipMessage = (count: number) => `${OPEN_CAPTURE_TITLE.intervalTimer} skipped ${count} frame${count === 1 ? '' : 's'}.`;
