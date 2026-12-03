/**
 * The hand-off outbox: every batch made for AI Cut and where it stands. Persisted (it survives a
 * restart); every change is a pure function of the old outbox.
 *
 * - `pending`: made, not yet handed over (Ask, Android, or retried after a restart);
 * - `sending`: being written or handed to the system now (a restart turns it back to pending;
 *   writers treat an already-written batch id as done, so a retry is safe);
 * - `sent`: in AI Cut's inbox / handed to AI Cut (or the share sheet);
 * - `failed`: the last try failed (`error`); can be sent again.
 *
 * "Waiting for AI Cut" counts the clips in pending and failed batches.
 *
 * Pure.
 */
import { uniqueName } from './batch';
import { sidecarFileName } from '../markers/sidecar';
import type { HandoffOrigin, HandoffRoute } from './mode';

export type OutboxStatus = 'pending' | 'sending' | 'sent' | 'failed';

export interface OutboxItem {
  mediaId: string;
  clip: string;
  sidecar: string | null;
  /** The sidecar as it was when the batch was made (dropped once sent). */
  sidecarJson: string | null;
  sizeBytes: number;
  shootFolder: string | null;
  /** The file on this device ('' when the route finds it, e.g. the desktop cache). */
  sourceUri: string;
}

export interface OutboxEntry {
  /** The batch id (UUID). */
  id: string;
  createdAt: number;
  updatedAt: number;
  origin: HandoffOrigin;
  status: OutboxStatus;
  items: OutboxItem[];
  /** How it went, once sent. */
  route?: HandoffRoute;
  /** iOS: AI Cut was opened on it. */
  opened?: boolean;
  /** iOS / Android: whether AI Cut was found installed at send time. */
  installed?: boolean | null;
  error?: string;
  /** The batch owns its source files (an editor export kept for it): remove them once sent. */
  ownsSources?: boolean;
}

export interface Outbox {
  entries: OutboxEntry[];
}

export const emptyOutbox: Outbox = { entries: [] };
/** Sent batches are forgotten after this long. */
export const OUTBOX_KEEP_SENT_MS = 14 * 24 * 3600 * 1000;
/** And at most this many are kept. */
export const OUTBOX_KEEP_SENT = 30;
/** At most this many waiting batches; the oldest go first. */
export const OUTBOX_MAX_WAITING = 50;

const patch = (outbox: Outbox, id: string, change: (e: OutboxEntry) => OutboxEntry): Outbox => ({
  entries: outbox.entries.map((e) => (e.id === id ? change(e) : e)),
});

export function enqueue(outbox: Outbox, entry: OutboxEntry): Outbox {
  const rest = outbox.entries.filter((e) => e.id !== entry.id);
  return { entries: [...rest, entry] };
}

export function findEntry(outbox: Outbox, id: string): OutboxEntry | undefined {
  return outbox.entries.find((e) => e.id === id);
}

export function markSending(outbox: Outbox, id: string, now: number): Outbox {
  return patch(outbox, id, (e) => ({ ...e, status: 'sending', error: undefined, updatedAt: now }));
}

export function markSent(outbox: Outbox, id: string, result: { route: HandoffRoute; opened?: boolean; installed?: boolean | null }, now: number): Outbox {
  return patch(outbox, id, (e) => ({
    ...e,
    status: 'sent',
    route: result.route,
    opened: result.opened ?? false,
    installed: result.installed ?? null,
    error: undefined,
    updatedAt: now,
    // The sidecar text is only needed to send; the clip's own copy stays in the app.
    items: e.items.map((i) => ({ ...i, sidecarJson: null })),
  }));
}

export function markFailed(outbox: Outbox, id: string, error: string, now: number): Outbox {
  return patch(outbox, id, (e) => ({ ...e, status: 'failed', error: error || 'Failed', updatedAt: now }));
}

export function removeEntries(outbox: Outbox, ids: string[]): Outbox {
  return { entries: outbox.entries.filter((e) => !ids.includes(e.id)) };
}

export function isWaiting(e: OutboxEntry): boolean {
  return e.status === 'pending' || e.status === 'failed';
}

export function waitingEntries(outbox: Outbox): OutboxEntry[] {
  return outbox.entries.filter(isWaiting);
}

/** Clips in batches not yet handed over. */
export function waitingClipCount(outbox: Outbox): number {
  return waitingEntries(outbox).reduce((n, e) => n + e.items.length, 0);
}

export function sendingCount(outbox: Outbox): number {
  return outbox.entries.filter((e) => e.status === 'sending').length;
}

/** After a restart: a batch that was being sent is waiting again. */
export function restore(outbox: Outbox, now: number): Outbox {
  return { entries: outbox.entries.map((e) => (e.status === 'sending' ? { ...e, status: 'pending', updatedAt: now } : e)) };
}

/**
 * Every waiting batch as one new pending batch `id` (Android sends one intent; the toast sends
 * everything at once). Each media id once (the newest copy wins), names unique again. Returns the
 * merged entry (null when nothing waits) and the ids it replaced.
 */
export function mergeWaiting(outbox: Outbox, id: string, now: number): { outbox: Outbox; entry: OutboxEntry | null; replaced: string[] } {
  const waiting = waitingEntries(outbox);
  if (!waiting.length) return { outbox, entry: null, replaced: [] };
  if (waiting.length === 1) return { outbox, entry: waiting[0], replaced: [] };
  const byMedia = new Map<string, OutboxItem>();
  for (const e of [...waiting].sort((a, b) => a.createdAt - b.createdAt)) for (const i of e.items) byMedia.set(i.mediaId, i);
  const taken = new Set<string>();
  const items: OutboxItem[] = [];
  for (const i of byMedia.values()) {
    const clip = uniqueName(i.clip, taken);
    const sidecar = i.sidecar ? sidecarFileName(clip) : null;
    if (sidecar) taken.add(sidecar.toLowerCase());
    items.push({ ...i, clip, sidecar });
  }
  const replaced = waiting.map((e) => e.id);
  const entry: OutboxEntry = {
    id,
    createdAt: now,
    updatedAt: now,
    origin: waiting.every((e) => e.origin === waiting[0].origin) ? waiting[0].origin : 'download',
    status: 'pending',
    items,
    ownsSources: waiting.some((e) => e.ownsSources),
  };
  return { outbox: enqueue(removeEntries(outbox, replaced), entry), entry, replaced };
}

/** Drops old sent batches and caps the list. Waiting batches stay (up to {@link OUTBOX_MAX_WAITING}). */
export function prune(outbox: Outbox, now: number): Outbox {
  const sent = outbox.entries.filter((e) => e.status === 'sent' && now - e.updatedAt <= OUTBOX_KEEP_SENT_MS).slice(-OUTBOX_KEEP_SENT);
  const rest = outbox.entries.filter((e) => e.status !== 'sent').slice(-OUTBOX_MAX_WAITING);
  const keep = new Set([...sent, ...rest].map((e) => e.id));
  return { entries: outbox.entries.filter((e) => keep.has(e.id)) };
}

const isObj = (v: unknown): v is Record<string, unknown> => v != null && typeof v === 'object' && !Array.isArray(v);
const STATUSES: OutboxStatus[] = ['pending', 'sending', 'sent', 'failed'];
const ORIGINS: HandoffOrigin[] = ['download', 'manual', 'export'];
const ROUTES: HandoffRoute[] = ['inbox', 'intent', 'folder', 'share', 'demo'];

/** Reads a persisted outbox defensively: a damaged entry is dropped, never thrown. */
export function parseOutbox(raw: unknown): Outbox {
  if (!isObj(raw) || !Array.isArray(raw.entries)) return emptyOutbox;
  const entries: OutboxEntry[] = [];
  for (const e of raw.entries) {
    if (!isObj(e) || typeof e.id !== 'string' || !Array.isArray(e.items)) continue;
    const items: OutboxItem[] = [];
    for (const i of e.items) {
      if (!isObj(i) || typeof i.mediaId !== 'string' || typeof i.clip !== 'string' || !i.clip) continue;
      items.push({
        mediaId: i.mediaId,
        clip: i.clip,
        sidecar: typeof i.sidecar === 'string' ? i.sidecar : null,
        sidecarJson: typeof i.sidecarJson === 'string' ? i.sidecarJson : null,
        sizeBytes: typeof i.sizeBytes === 'number' && Number.isFinite(i.sizeBytes) ? i.sizeBytes : 0,
        shootFolder: typeof i.shootFolder === 'string' ? i.shootFolder : null,
        sourceUri: typeof i.sourceUri === 'string' ? i.sourceUri : '',
      });
    }
    if (!items.length) continue;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    entries.push({
      id: e.id,
      createdAt: num(e.createdAt),
      updatedAt: num(e.updatedAt),
      origin: ORIGINS.includes(e.origin as HandoffOrigin) ? (e.origin as HandoffOrigin) : 'download',
      status: STATUSES.includes(e.status as OutboxStatus) ? (e.status as OutboxStatus) : 'pending',
      items,
      ...(ROUTES.includes(e.route as HandoffRoute) ? { route: e.route as HandoffRoute } : {}),
      ...(typeof e.opened === 'boolean' ? { opened: e.opened } : {}),
      ...(typeof e.installed === 'boolean' ? { installed: e.installed } : {}),
      ...(typeof e.error === 'string' ? { error: e.error } : {}),
      ...(e.ownsSources === true ? { ownsSources: true } : {}),
    });
  }
  return { entries };
}
