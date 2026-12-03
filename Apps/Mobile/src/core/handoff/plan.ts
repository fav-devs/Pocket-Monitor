/**
 * From a planned batch to an outbox entry, and from an entry to the files a batch folder holds:
 * each clip (copied or linked from its source), each sidecar (written from its JSON) and the
 * manifest, `handoff.json`, last.
 *
 * Pure.
 */
import type { PlannedItem } from './batch';
import { buildManifest, HANDOFF_MANIFEST, type HandoffManifestV1, type HandoffPlatform } from './manifest';
import type { HandoffOrigin } from './mode';
import type { OutboxEntry } from './outbox';

export function entryFromPlan(id: string, items: PlannedItem[], origin: HandoffOrigin, now: number, options?: { ownsSources?: boolean }): OutboxEntry {
  return {
    id,
    createdAt: now,
    updatedAt: now,
    origin,
    status: 'pending',
    items: items.map((i) => ({ ...i })),
    ...(options?.ownsSources ? { ownsSources: true } : {}),
  };
}

export function manifestFor(entry: OutboxEntry, app: { appVersion: string; platform: HandoffPlatform }): HandoffManifestV1 {
  return buildManifest({
    id: entry.id,
    createdAt: entry.createdAt,
    appVersion: app.appVersion,
    platform: app.platform,
    items: entry.items.map((i) => ({ clip: i.clip, sidecar: i.sidecarJson ? i.sidecar : null, sizeBytes: i.sizeBytes, shootFolder: i.shootFolder })),
  });
}

/** A file in a batch folder: copied from `source`, or written from `text`. */
export type BatchFile = { name: string; source: string; sizeBytes: number } | { name: string; text: string };

/** The batch folder's files, the manifest last. A sidecar without its JSON is left out (and null in the manifest). */
export function batchFiles(entry: OutboxEntry, manifest: HandoffManifestV1): BatchFile[] {
  const files: BatchFile[] = [];
  for (const i of entry.items) {
    files.push({ name: i.clip, source: i.sourceUri, sizeBytes: i.sizeBytes });
    if (i.sidecar && i.sidecarJson) files.push({ name: i.sidecar, text: i.sidecarJson });
  }
  files.push({ name: HANDOFF_MANIFEST, text: `${JSON.stringify(manifest, null, 2)}\n` });
  return files;
}
