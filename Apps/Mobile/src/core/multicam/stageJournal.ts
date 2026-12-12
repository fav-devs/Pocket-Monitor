/**
 * The saved Multiview stage: what the app writes so a relaunch restores the operator's layout and
 * finishes a pending camera network cleanup. Values and rules only; storage stays in the app.
 * Network credentials never belong here.
 * Source of truth: OpenCine `OpenCineAppKit/MultiviewStageJournal.swift`, `MultiviewStageState`
 * (presentation) and `MultiviewCoordinator.restoreStage` (a saved stage supplies presentation and
 * cleanup obligations; it never reconnects cameras by itself).
 */
/**
 * The stage's layout: 'grid' (2 × 2) and 'center' (Center stage) since wave 1; Side by side, 3 × 2
 * and 4 × 2 since wave 2 (OpenCine `de3c4ba3`). See `stageLayout.ts`.
 */
export type StageLayout = 'grid' | 'center' | 'side' | 'grid3x2' | 'grid4x2';
const LAYOUTS: StageLayout[] = ['grid', 'center', 'side', 'grid3x2', 'grid4x2'];

export interface JournalCamera {
  slot: number;
  id: string;
  name: string;
  /** UI model id (`CameraModelId`). */
  model: string;
  /** Last address the camera answered at on the shared network. */
  host?: string;
  experimental: boolean;
  lutEnabled: boolean;
  /** Demo cameras: the scene they show. */
  demoScene?: string;
}

export interface JournalStage {
  version: 1;
  /** Shared network; empty for a demo-only stage or a cleanup-only ledger. */
  ssid: string;
  hotspot: boolean;
  layout: StageLayout;
  focusedIndex: number;
  fill: boolean;
  cameras: JournalCamera[];
  /** Cameras moved onto the shared network that still have to return to their own Wi-Fi. */
  pendingReset: JournalCamera[];
  /**
   * The cameras of the last stage that had any, kept for Reconnect last cameras while this stage's
   * own `cameras` are empty. Never reconnected without the operator (OpenCine `3c0c1c2a`).
   */
  remembered?: JournalCamera[];
}

/** Slots on a phone stage: the tested four cameras (`AdmissionBudget.entries`). */
export const MULTIVIEW_TILE_COUNT = 4;
/** The most slots any stage has (the demo stage); stored values are checked against it. */
export const MULTIVIEW_MAX_SLOTS = 8;

/** The stage when it is safe to restore with `tileCount` tiles, else null. */
export function validateStage(stage: unknown, tileCount = MULTIVIEW_TILE_COUNT): JournalStage | null {
  if (!stage || typeof stage !== 'object') return null;
  const s = stage as Partial<JournalStage>;
  const cameras = Array.isArray(s.cameras) ? s.cameras : null;
  const cleanup = Array.isArray(s.pendingReset) ? s.pendingReset : [];
  if (s.version !== 1 || !cameras || typeof s.ssid !== 'string') return null;
  if (!LAYOUTS.includes(s.layout as StageLayout)) return null;
  const focused = s.focusedIndex;
  if (typeof focused !== 'number' || !Number.isInteger(focused) || focused < 0 || focused >= tileCount) return null;
  if (cameras.length > tileCount) return null;
  const validCamera = (c: JournalCamera) => !!c && typeof c.id === 'string' && !!c.id && typeof c.name === 'string' && !!c.name;
  if (!cameras.every((c) => validCamera(c) && Number.isInteger(c.slot) && c.slot >= 0 && c.slot < tileCount)) return null;
  if (new Set(cameras.map((c) => c.slot)).size !== cameras.length) return null;
  if (new Set(cameras.map((c) => c.id)).size !== cameras.length) return null;
  if (!cleanup.every(validCamera) || new Set(cleanup.map((c) => c.id)).size !== cleanup.length) return null;
  const out: JournalStage = { version: 1, ssid: s.ssid, hotspot: !!s.hotspot, layout: s.layout as StageLayout, focusedIndex: focused, fill: !!s.fill, cameras, pendingReset: cleanup };
  // Remembered cameras that do not fit are dropped, never the stage.
  if (Array.isArray(s.remembered)) out.remembered = fittingCameras(s.remembered, tileCount);
  return out;
}

/** `cameras` that a stage of `tileCount` tiles can hold: named, in range, one per slot and id. */
export function fittingCameras(cameras: JournalCamera[], tileCount: number): JournalCamera[] {
  const slots = new Set<number>();
  const ids = new Set<string>();
  return cameras.filter((c) => {
    if (!c || typeof c.id !== 'string' || !c.id || typeof c.name !== 'string' || !c.name) return false;
    if (!Number.isInteger(c.slot) || c.slot < 0 || c.slot >= tileCount || slots.has(c.slot) || ids.has(c.id)) return false;
    slots.add(c.slot);
    ids.add(c.id);
    return true;
  });
}

/** `pending` with each of `cameras` replacing the entry of the same id, or appended when new. */
export function cleanupTargets(pending: JournalCamera[], including: JournalCamera[]): JournalCamera[] {
  const out = [...pending];
  for (const c of including) {
    const i = out.findIndex((p) => p.id === c.id);
    if (i >= 0) out[i] = c;
    else out.push(c);
  }
  return out;
}

/** Operator copy for the stage (`MultiviewCopy`, `MultiviewNetworkRestore`). */
export const MultiviewCopy = {
  addCamera: 'Add camera',
  approveOnCamera: 'Connecting · approve on camera',
  connectingPreview: 'Connecting',
  waitingForVideo: 'Waiting for video',
  live: 'Live',
  reconnecting: 'Reconnecting…',
  restoring: 'Restoring picture…',
  couldNotConnect: 'Could not connect',
  connectionFailed: 'Connection failed',
  couldNotRestore: 'Could not restore preview. Tap Reconnect to try again.',
  duplicate: 'This camera is already in Multiview.',
  notQualified: 'Multiview preview is not available for this camera model yet.',
  sharedNetworkLost: 'Shared network unavailable. Rejoin it, then reconnect this camera.',
  pairingDeferred: 'Camera is not ready to pair again. Please try again.',
  closeAnyway: 'Close anyway',
  full: 'Multiview shows up to four cameras.',
  reconnectLast: 'Reconnect last cameras',
  lastCamerasFound: (n: number) => (n === 1 ? '1 camera found' : `${n} cameras found`),
  notFound:
    'Could not find this camera on the shared Wi-Fi. Check that both devices use the same network and that client isolation is off, then tap Reconnect.',
  checkNetwork: 'Check the network name and password.',
  closeCleanupFailed: 'Some cameras could not return to their own Wi-Fi. Keep them powered on and close Multiview again to retry.',
  closeQuestion: (restore: boolean) => (restore ? 'Cameras return to their own Wi-Fi. Recording continues.' : 'Recording continues.'),
  closingProgress: (restore: boolean) => (restore ? 'Returning cameras to their Wi-Fi…' : 'Closing Multiview…'),
  pickerFooter: (network: string) => `Each camera joins ${network}. Approve on the camera if asked.`,
};

export type RestoreResult = 'restored' | 'deferred' | 'failed';

/**
 * One Exit handles the post-session `00 06` (pairing deferred) reply: at most three attempts,
 * waiting between them only after a deferred pairing. Any other failure ends at once.
 * Source: OpenCine `OpenCineDJI/MultiviewExit.swift` (`restoreCameraWiFiWithRetry`).
 */
export async function restoreWithRetry(attempt: () => Promise<RestoreResult>, waitBetween: () => Promise<void>): Promise<boolean> {
  for (let i = 0; i < 3; i++) {
    let result: RestoreResult;
    try {
      result = await attempt();
    } catch {
      return false;
    }
    if (result === 'restored') return true;
    if (result !== 'deferred' || i === 2) return false;
    await waitBetween();
  }
  return false;
}
