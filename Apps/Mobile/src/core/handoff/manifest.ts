/**
 * The hand-off manifest, `handoff.json` (`docs/clip-metadata.md` §6, contract v1): what a batch
 * of clips sent to AI Cut (Sondr) holds. One manifest per batch folder, next to the clips and
 * their `.pocketmeta.json` sidecars. Readers ignore unknown fields; a reader that cannot read it
 * pairs clips and sidecars in the folder by base name.
 *
 * Pure.
 */

export const HANDOFF_FORMAT = 'pocket-monitor.handoff';
export const HANDOFF_VERSION = 1;
/** The manifest's file name inside a batch folder. */
export const HANDOFF_MANIFEST = 'handoff.json';
/** The inbox folder in the App Group container (iOS) and under `Videos/Sondr` (desktop). */
export const HANDOFF_INBOX = 'Inbox';
/** A batch is written under this name, then renamed to its id. Readers skip folders starting with `.`. */
export const HANDOFF_PARTIAL_PREFIX = '.partial-';
/** iOS App Group both apps share (configurable per build: `PocketHandoffAppGroup` in Info.plist). */
export const DEFAULT_APP_GROUP = 'group.video.sondr.shared';
/** AI Cut's URL scheme (iOS `LSApplicationQueriesSchemes`). */
export const AI_CUT_SCHEME = 'sondr';
/** AI Cut's Android application id (`<queries><package>`). */
export const AI_CUT_ANDROID_PACKAGE = 'video.sondr.app';
/** Android intent extra naming the sender. */
export const AI_CUT_SOURCE_EXTRA = 'video.sondr.extra.SOURCE';
/** This app's name in `source=` and the source extra. */
export const HANDOFF_SOURCE = 'pocketmonitor';

export type HandoffPlatform = 'ios' | 'android' | 'windows' | 'macos' | 'linux';

export interface HandoffManifestItem {
  /** Clip file name, relative to the batch folder. */
  clip: string;
  /** Sidecar file name, relative to the batch folder; null when the clip has none. */
  sidecar: string | null;
  sizeBytes: number;
  /** Sidecar `shoot.folderPath`, else `shoot.name`, else null. */
  shootFolder: string | null;
  [extra: string]: unknown;
}

export interface HandoffManifestV1 {
  format: typeof HANDOFF_FORMAT;
  version: number;
  id: string;
  /** ISO 8601. */
  createdAt: string;
  source: { app: string; appVersion: string; platform: HandoffPlatform | string; [extra: string]: unknown };
  items: HandoffManifestItem[];
  [extra: string]: unknown;
}

/** `sondr://import?source=pocketmonitor&batch=<id>`: opens AI Cut on a batch in the inbox. */
export function importUrl(batchId: string): string {
  return `${AI_CUT_SCHEME}://import?source=${HANDOFF_SOURCE}&batch=${encodeURIComponent(batchId)}`;
}

/** `.partial-<id>`: where a batch is written before the rename. */
export function partialFolderName(batchId: string): string {
  return `${HANDOFF_PARTIAL_PREFIX}${batchId}`;
}

/**
 * A shoot's folder path as AI Cut's media folders take it: `/`-separated, no empty, `.` or `..`
 * parts, no surrounding blanks. Null when nothing is left.
 */
export function normalizeFolderPath(path: unknown): string | null {
  if (typeof path !== 'string') return null;
  const parts = path
    .split(/[\\/]+/)
    .map((p) => p.trim())
    .filter((p) => p && p !== '.' && p !== '..');
  return parts.length ? parts.join('/') : null;
}

/** The manifest's `shootFolder` for a sidecar (parsed JSON): `shoot.folderPath`, else `shoot.name`, else null. */
export function shootFolderOf(sidecar: unknown): string | null {
  if (!sidecar || typeof sidecar !== 'object') return null;
  const shoot = (sidecar as { shoot?: unknown }).shoot;
  if (!shoot || typeof shoot !== 'object') return null;
  const s = shoot as { folderPath?: unknown; name?: unknown };
  return normalizeFolderPath(s.folderPath) ?? normalizeFolderPath(s.name);
}

export interface ManifestInput {
  id: string;
  /** Epoch ms. */
  createdAt: number;
  appVersion: string;
  platform: HandoffPlatform;
  items: HandoffManifestItem[];
}

export function buildManifest(input: ManifestInput): HandoffManifestV1 {
  return {
    format: HANDOFF_FORMAT,
    version: HANDOFF_VERSION,
    id: input.id,
    createdAt: new Date(Number.isFinite(input.createdAt) ? input.createdAt : 0).toISOString(),
    source: { app: 'Pocket Monitor', appVersion: input.appVersion, platform: input.platform },
    items: input.items.map((i) => ({
      ...i,
      clip: i.clip,
      sidecar: i.sidecar ?? null,
      sizeBytes: Math.max(0, Math.round(i.sizeBytes || 0)),
      shootFolder: normalizeFolderPath(i.shootFolder),
    })),
  };
}

export function manifestJson(manifest: HandoffManifestV1): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

const isObj = (v: unknown): v is Record<string, unknown> => v != null && typeof v === 'object' && !Array.isArray(v);

/**
 * Reads a manifest as far as v1 goes (unknown fields kept, a newer version accepted). Null when it
 * is not one; the reader then pairs the folder's files by base name.
 */
export function parseManifest(input: string | unknown): HandoffManifestV1 | null {
  let raw: unknown = input;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input);
    } catch {
      return null;
    }
  }
  if (!isObj(raw) || raw.format !== HANDOFF_FORMAT) return null;
  const version = typeof raw.version === 'number' ? raw.version : 0;
  if (version < 1 || typeof raw.id !== 'string' || !raw.id) return null;
  const items: HandoffManifestItem[] = [];
  for (const it of Array.isArray(raw.items) ? raw.items : []) {
    if (!isObj(it) || typeof it.clip !== 'string' || !it.clip) continue;
    items.push({
      ...it,
      clip: it.clip,
      sidecar: typeof it.sidecar === 'string' && it.sidecar ? it.sidecar : null,
      sizeBytes: typeof it.sizeBytes === 'number' && Number.isFinite(it.sizeBytes) ? it.sizeBytes : 0,
      shootFolder: normalizeFolderPath(it.shootFolder),
    });
  }
  const source = isObj(raw.source) ? raw.source : {};
  return {
    ...raw,
    format: HANDOFF_FORMAT,
    version,
    id: raw.id,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    source: {
      ...source,
      app: typeof source.app === 'string' ? source.app : '',
      appVersion: typeof source.appVersion === 'string' ? source.appVersion : '',
      platform: typeof source.platform === 'string' ? source.platform : '',
    },
    items,
  };
}
