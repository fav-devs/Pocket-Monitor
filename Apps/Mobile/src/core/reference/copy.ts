/**
 * The Reference tool's words, one table for every screen that shows it (live REF item, the
 * inspector, the playback well, screen-reader values).
 *
 * Ported from OpenCine `MonitorReferenceCopy` (`Sources/MonitorPresentation/MonitorReferenceCopy.swift`,
 * Apache-2.0, upstream 1fde95bc and 27326326) and checked against `fixtures/reference-copy.tsv`.
 * The last rows are Pocket Monitor's own: it keeps a few references, so it has Clear and Clear all.
 */
import { clampedBlinkInterval } from './reference';

export const REFERENCE_COPY = {
  title: 'Reference',
  chipLabel: 'REF',
  savedReference: 'Saved reference',
  noReference: 'No reference saved',
  noReferenceHint: 'Save a live frame or use a paused clip frame from Playback.',
  saveLiveFrame: 'Save live frame',
  replaceReference: 'Replace reference',
  showReference: 'Show reference',
  mode: 'Mode',
  blend: 'Blend',
  split: 'Split',
  blink: 'Blink',
  blinkInterval: 'Blink interval',
  side: 'Reference side',
  left: 'Left',
  right: 'Right',
  opacity: 'Opacity',
  framingDiffers: 'Reference framing differs. Match the source aspect and desqueeze, or replace the reference.',
  waitingForPicture: 'Waiting for live picture',
  replaceTitle: 'Replace reference?',
  replaceConfirm: 'Replace',
  cancel: 'Cancel',
  unavailableTitle: 'Reference unavailable',
  unavailableLive: 'Wait for a fresh live picture and try again.',
  unavailablePlayback: 'Wait for the paused frame and try again.',
  ok: 'OK',
  saving: 'Saving reference',
  saved: 'Reference saved',
  empty: 'No saved reference',
  divider: 'Reference divider',
  useAsReference: 'Use as reference',
  // Pocket Monitor
  clear: 'Clear',
  clearAll: 'Clear all',
  replaceOldest: 'The oldest saved reference goes.',
} as const;

export type ReferenceCopyKey = keyof typeof REFERENCE_COPY;

/** The divider's position read after its label, in whole percent from the left (NaN reads as the middle). */
export function dividerValue(fraction: number): string {
  const f = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0.5;
  return `${Math.round(f * 100)} percent`;
}

/** What the save action reads as its value. */
export function stateLabel(saving: boolean, hasReference: boolean): string {
  if (saving) return REFERENCE_COPY.saving;
  return hasReference ? REFERENCE_COPY.saved : REFERENCE_COPY.empty;
}

/** The blink interval as the inspector shows it: "1.0 s". */
export function intervalValue(seconds: number): string {
  return `${clampedBlinkInterval(seconds).toFixed(1)} s`;
}
