/**
 * What goes into a hand-off batch: batch ids, which library items travel (clips only, each once,
 * with a file on this device where the route needs one), their names inside the batch folder,
 * and when a run of downloads from the camera ends ("one batch per download session").
 *
 * Pure.
 */
import { SIDECAR_SUFFIX, sidecarFileName } from '../markers/sidecar';
import { shootFolderOf } from './manifest';

/** A UUID v4 for a batch. `random` (0 ≤ r < 1) is for tests; otherwise the platform's UUID. */
export function newBatchId(random?: () => number): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (!random && typeof c?.randomUUID === 'function') return c.randomUUID();
  const rnd = random ?? Math.random;
  const bytes = Array.from({ length: 16 }, () => Math.floor(rnd() * 256) & 0xff);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** A batch id safe to use as a folder name and in a URL. */
export function isBatchId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(id);
}

/** A file name safe in any file system: no folders, no reserved characters, no leading dot. */
export function safeFileName(name: string, fallback = 'clip'): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|]/g, '_')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '_')
    .trim()
    .replace(/^\.+/, '')
    .trim();
  return (cleaned || fallback).slice(0, 160);
}

/** `name` unless taken (case-insensitively), else `stem (2).ext`, `stem (3).ext`, … Adds it to `taken`. */
export function uniqueName(name: string, taken: Set<string>): string {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let candidate = name;
  for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${stem} (${n})${ext}`;
  taken.add(candidate.toLowerCase());
  return candidate;
}

/** A library item offered for a batch. */
export interface HandoffCandidate {
  /** Media id (the same for the camera's listing and the phone's copy). */
  id: string;
  fileName: string;
  kind: 'video' | 'photo';
  sizeBytes: number;
  /** The file on this device, when there is one. */
  localUri?: string | null;
  /** The clip's sidecar JSON; null when it has none. */
  sidecarJson?: string | null;
}

/** One clip in a planned batch. */
export interface PlannedItem {
  mediaId: string;
  /** Clip file name inside the batch folder. */
  clip: string;
  /** Sidecar file name inside the batch folder, or null. */
  sidecar: string | null;
  sidecarJson: string | null;
  sizeBytes: number;
  shootFolder: string | null;
  /** The file on this device ('' when the route resolves it itself, e.g. the desktop's cache). */
  sourceUri: string;
}

export type SkipReason = 'photo' | 'not-on-device' | 'duplicate';

export interface PlannedBatch {
  items: PlannedItem[];
  skipped: { id: string; fileName: string; reason: SkipReason }[];
}

function parsedShoot(json: string | null | undefined): string | null {
  if (!json) return null;
  try {
    return shootFolderOf(JSON.parse(json));
  } catch {
    return null;
  }
}

/**
 * Which items go in a batch and under which names: videos only (AI Cut imports clips), each media
 * id once, with a local file when `requireLocal` (phones copy or link the file; the desktop finds
 * it in its own cache). Names are unique inside the batch, case-insensitively; a clip renamed for
 * that keeps its sidecar beside it under the matching base name.
 */
export function planBatch(candidates: HandoffCandidate[], options: { requireLocal: boolean }): PlannedBatch {
  const items: PlannedItem[] = [];
  const skipped: PlannedBatch['skipped'] = [];
  const seen = new Set<string>();
  const taken = new Set<string>();
  for (const c of candidates) {
    if (seen.has(c.id)) {
      skipped.push({ id: c.id, fileName: c.fileName, reason: 'duplicate' });
      continue;
    }
    seen.add(c.id);
    if (c.kind !== 'video') {
      skipped.push({ id: c.id, fileName: c.fileName, reason: 'photo' });
      continue;
    }
    const local = c.localUri ?? '';
    if (options.requireLocal && !local) {
      skipped.push({ id: c.id, fileName: c.fileName, reason: 'not-on-device' });
      continue;
    }
    let clip = uniqueName(safeFileName(c.fileName), taken);
    let sidecar = c.sidecarJson ? sidecarFileName(clip) : null;
    // A sidecar name that collides with a clip (a clip literally named `x.pocketmeta.json`) moves on.
    while (sidecar && taken.has(sidecar.toLowerCase())) {
      clip = uniqueName(clip, taken);
      sidecar = sidecarFileName(clip);
    }
    if (sidecar) taken.add(sidecar.toLowerCase());
    items.push({
      mediaId: c.id,
      clip,
      sidecar,
      sidecarJson: c.sidecarJson ?? null,
      sizeBytes: Math.max(0, c.sizeBytes || 0),
      shootFolder: parsedShoot(c.sidecarJson),
      sourceUri: local,
    });
  }
  return { items, skipped };
}

export function batchBytes(items: { sizeBytes: number }[]): number {
  return items.reduce((n, i) => n + Math.max(0, i.sizeBytes || 0), 0);
}

/** True for a file name a batch writes as a sidecar. */
export function isSidecarName(name: string): boolean {
  return name.toLowerCase().endsWith(SIDECAR_SUFFIX);
}

/**
 * Downloads that land close together are one batch. A session ends once nothing is downloading
 * and `quietMs` passed since the last download landed.
 */
export class DownloadSession {
  private ids: string[] = [];
  private lastAt = 0;

  constructor(private readonly quietMs = 2500) {}

  /** A download finished. */
  add(id: string, now: number): void {
    if (!this.ids.includes(id)) this.ids.push(id);
    this.lastAt = now;
  }

  get size(): number {
    return this.ids.length;
  }

  /** The session is over and has something in it. */
  due(now: number, downloading: number): boolean {
    return this.ids.length > 0 && downloading === 0 && now - this.lastAt >= this.quietMs;
  }

  /** Ends the session: its media ids, in the order they landed. */
  take(): string[] {
    const out = this.ids;
    this.ids = [];
    return out;
  }
}
