/**
 * Nikon card media rules: RAW video masters (R3D NE `.R3D`, N-RAW `.NEV`) list as cards that
 * cannot play, and a deletion states the captures and files it removes. Pure.
 *
 * Ported from OpenCine `MediaClipFilename.isRawVideoMaster` and the Android
 * `NikonMediaDeletionPlan.captureCount` / `fileCount` (Apache-2.0, ebc233b6, 802f21f8). Recording
 * N-RAW writes the NEV master and, with proxies on, an MP4 of the same stem (Nikon MTP spec (ZR)).
 */

const extensionOf = (name: string) => {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
};
const stemOf = (name: string) => {
  const dot = name.lastIndexOf('.');
  return (dot < 0 ? name : name.slice(0, dot)).toLowerCase();
};

export const isNRaw = (fileName: string) => extensionOf(fileName) === 'nev';
export const isR3D = (fileName: string) => extensionOf(fileName) === 'r3d';
/** A master no phone decodes. */
export const isRawVideoMaster = (fileName: string) => isR3D(fileName) || isNRaw(fileName);

const PLAYABLE_PROXY = new Set(['mp4', 'mov']);

/** A master is hidden when a playable proxy of the same stem is on the card: the proxy stands in for it. */
export function listsAsCard(fileName: string, siblings: readonly string[]): boolean {
  if (!isRawVideoMaster(fileName)) return true;
  const stem = stemOf(fileName);
  return !siblings.some((s) => s !== fileName && stemOf(s) === stem && PLAYABLE_PROXY.has(extensionOf(s)));
}

export interface DeletionPlanCounts {
  /** Every camera object the plan removes. */
  targets: number;
  /** RAW halves taken along with their JPEG. */
  pairs: number;
  /** Masters taken along with their proxy. */
  masters: number;
  /** Second-slot backup copies taken along. */
  backups: number;
}

/** Shots the request removes: a RAW+JPEG pair is one capture. */
export const deletionCaptureCount = (p: DeletionPlanCounts) => p.targets - p.pairs - p.masters - p.backups;
export const deletionFileCount = (p: DeletionPlanCounts) => p.targets;
