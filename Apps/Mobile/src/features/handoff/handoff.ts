/**
 * The hand-off to AI Cut as the app uses it (`docs/clip-metadata.md` §6): manual sends from the
 * Library and playback, what happens after a run of downloads (Settings → Media → "Send to AI
 * Cut"), editor exports, and the outbox (`useHandoff`). Decisions are `src/core/handoff`'s; the
 * platform half is `sender(.web).ts`.
 */
import { Platform } from 'react-native';
import { create } from 'zustand';
import type { CameraMediaItem, CameraMediaService } from '@/camera';
import {
  type HandoffCandidate,
  type HandoffPlatform,
  type HandoffRoute,
  type OutboxEntry,
  afterDownloads,
  clipCount,
  entryFromPlan,
  findEntry,
  manifestFor,
  newBatchId,
  opensAiCut,
  planBatch,
  waitingEntries,
  writesUnattended,
} from '@/core/handoff';
import { appInfo, sidecarFileFor } from '@/features/markers/sidecarFor';
import { useMediaLibrary } from '@/features/media/libraryStore';
import { useHandoff } from '@/state/handoff';
import { phoneClipItem, usePhoneMedia } from '@/state/media';
import { handoffSender } from './sender';
import type { HandoffAvailability, HandoffSendResult } from './senderTypes';

// ── The toast: the Ask offer, or a short result line ─────────────────────────────────────────────

export type HandoffToast = { kind: 'offer' } | { kind: 'notice'; text: string } | null;

interface ToastState {
  toast: HandoffToast;
  show: (toast: HandoffToast) => void;
}

export const useHandoffToast = create<ToastState>()((set) => ({
  toast: null,
  show: (toast) => set({ toast }),
}));

function notice(text: string) {
  useHandoffToast.getState().show({ kind: 'notice', text });
}

// ── Availability ─────────────────────────────────────────────────────────────────────────────────

let availability: Promise<HandoffAvailability> | null = null;

export const useHandoffAvailability = create<{ value: HandoffAvailability | null }>()(() => ({ value: null }));

/** How this device reaches AI Cut (cached; `refresh` asks again, e.g. after AI Cut was installed). */
export function handoffAvailability(refresh = false): Promise<HandoffAvailability> {
  if (!availability || refresh) {
    availability = handoffSender
      .availability()
      .catch((): HandoffAvailability => ({ route: 'share', appGroup: null, installed: null }))
      .then((value) => {
        useHandoffAvailability.setState({ value });
        return value;
      });
  }
  return availability;
}

function platform(): HandoffPlatform {
  if (Platform.OS === 'ios' || Platform.OS === 'android') return Platform.OS;
  const ua = typeof navigator === 'undefined' ? '' : `${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`;
  if (/Win/i.test(ua)) return 'windows';
  if (/Mac/i.test(ua)) return 'macos';
  return 'linux';
}

// ── Candidates ───────────────────────────────────────────────────────────────────────────────────

/** The file on this device for a library item, if any. */
function localUriOf(item: CameraMediaItem): string {
  const phone = usePhoneMedia.getState().clips.find((c) => c.id === item.id)?.localUri;
  return phone || useMediaLibrary.getState().localFiles[item.id] || item.localUri || '';
}

function candidateFor(item: CameraMediaItem): HandoffCandidate {
  return {
    id: item.id,
    fileName: item.fileName,
    kind: item.kind === 'video' ? 'video' : 'photo',
    sizeBytes: item.sizeBytes,
    localUri: localUriOf(item),
    // Every clip carries its sidecar: identity for AI Cut's dedupe, plus markers, tags and shoot.
    sidecarJson: item.kind === 'video' ? sidecarFileFor(item).json : null,
  };
}

function itemById(id: string): CameraMediaItem | undefined {
  const phone = usePhoneMedia.getState().clips.find((c) => c.id === id);
  return phone ? phoneClipItem(phone) : useMediaLibrary.getState().items.find((i) => i.id === id);
}

/** Downloads made for a manual send: the download session ignores them. */
export const manualDownloads = new Set<string>();

// ── Sending ──────────────────────────────────────────────────────────────────────────────────────

const inFlight = new Set<string>();

function resultNotice(result: HandoffSendResult, entry: OutboxEntry, byUser: boolean): string | null {
  const n = clipCount(entry.items.length);
  switch (result.route) {
    case 'inbox':
      if (byUser && result.installed === false) return "AI Cut isn't installed · clips wait in its inbox";
      return byUser ? `Sent ${n} to AI Cut` : `${n} in AI Cut's inbox`;
    case 'folder':
    case 'demo':
      return byUser ? `Sent ${n} to AI Cut` : `${n} in AI Cut's inbox`;
    default:
      // The share sheet and Android's intent show for themselves.
      return null;
  }
}

/**
 * Sends one outbox batch now. `byUser`: the operator asked (a button), so iOS opens AI Cut after
 * writing its inbox; an automatic write never does. Returns whether it went.
 */
export async function sendEntry(id: string, byUser: boolean): Promise<boolean> {
  const entry = findEntry(useHandoff.getState().outbox, id);
  if (!entry || inFlight.has(id) || entry.status === 'sent') return false;
  inFlight.add(id);
  try {
    const avail = await handoffAvailability(true);
    useHandoff.getState().sending(id);
    const manifest = manifestFor(entry, { appVersion: appInfo().version, platform: platform() });
    const result = await handoffSender.send(entry, {
      manifest,
      route: avail.route,
      open: opensAiCut(byUser ? 'manual' : entry.origin, avail.route),
      title: 'Send to AI Cut',
    });
    useHandoff.getState().sent(id, result);
    if (entry.ownsSources) await handoffSender.discardSources(entry);
    const text = resultNotice(result, entry, byUser);
    if (text) notice(text);
    return true;
  } catch (e) {
    const message = e instanceof Error && e.message ? e.message : 'Something went wrong.';
    useHandoff.getState().failed(id, message);
    notice(`Couldn't send to AI Cut. ${message}`);
    return false;
  } finally {
    inFlight.delete(id);
  }
}

/** Everything waiting, as one batch (Android: one intent), sent now. */
export async function sendWaiting(): Promise<boolean> {
  useHandoffToast.getState().show(null);
  const entry = useHandoff.getState().mergeWaiting(newBatchId());
  if (!entry) return false;
  return sendEntry(entry.id, true);
}

/** Drops everything waiting (and the exports kept for it). */
export async function discardWaiting(): Promise<void> {
  const waiting = waitingEntries(useHandoff.getState().outbox);
  useHandoff.getState().remove(waiting.map((e) => e.id));
  for (const e of waiting) if (e.ownsSources) await handoffSender.discardSources(e);
  const t = useHandoffToast.getState().toast;
  if (t?.kind === 'offer') useHandoffToast.getState().show(null);
}

/**
 * Library selection → More → "Send to AI Cut", and playback's share menu. Clips not on this device
 * are downloaded first (phones); photos stay behind.
 */
export async function sendItems(items: CameraMediaItem[], service: CameraMediaService | null): Promise<void> {
  const clips = items.filter((i) => i.kind === 'video');
  if (!clips.length) return notice('Only clips go to AI Cut');
  const missing = handoffSender.requiresLocalFiles && service ? clips.filter((i) => !localUriOf(i)) : [];
  if (missing.length) {
    notice(missing.length === 1 ? 'Downloading 1 clip for AI Cut…' : `Downloading ${missing.length} clips for AI Cut…`);
    for (const item of missing) {
      manualDownloads.add(item.id);
      try {
        await useMediaLibrary.getState().download(service!, item.id);
      } catch (e) {
        return notice(`Download failed. ${e instanceof Error ? e.message : ''}`.trim());
      } finally {
        manualDownloads.delete(item.id);
      }
    }
  }
  const plan = planBatch(clips.map(candidateFor), { requireLocal: handoffSender.requiresLocalFiles });
  if (!plan.items.length) return notice('Download the clips first');
  const entry = entryFromPlan(newBatchId(), plan.items, 'manual', Date.now());
  useHandoff.getState().add(entry);
  await sendEntry(entry.id, true);
}

/** A run of downloads ended (`HandoffHost`): nothing, the Ask offer, or a write, by the setting. */
export async function afterDownloadSession(ids: string[]): Promise<void> {
  const { mode } = useHandoff.getState();
  if (mode === 'off' || !ids.length) return;
  const avail = await handoffAvailability();
  const action = afterDownloads(mode, avail.route);
  if (action === 'none') return;
  const items = ids.map(itemById).filter((i): i is CameraMediaItem => !!i);
  const plan = planBatch(items.map(candidateFor), { requireLocal: handoffSender.requiresLocalFiles });
  if (!plan.items.length) return;
  const entry = entryFromPlan(newBatchId(), plan.items, 'download', Date.now());
  useHandoff.getState().add(entry);
  if (action === 'write') await sendEntry(entry.id, false);
  else useHandoffToast.getState().show({ kind: 'offer' });
}

/**
 * An editor export landed (`edit/exporter.ts`), with its sidecar. Automatic writes it to the inbox
 * now (a copy: the caller removes its file); Ask and Android keep the file for a batch that waits.
 * Returns true when the hand-off kept the file (the caller must not remove it).
 */
export async function handoffExport(uri: string, fileName: string, sidecar: { fileName: string; json: string }): Promise<boolean> {
  const { mode } = useHandoff.getState();
  if (mode === 'off' || !uri) return false;
  const avail = await handoffAvailability();
  const action = afterDownloads(mode, avail.route);
  if (action === 'none') return false;
  const id = newBatchId();
  const keep = action !== 'write';
  const source = keep ? await handoffSender.keepExport(uri, id, fileName) : uri;
  const candidate: HandoffCandidate = { id: `export:${id}`, fileName, kind: 'video', sizeBytes: handoffSender.sizeOf(source), localUri: source, sidecarJson: sidecar.json };
  const plan = planBatch([candidate], { requireLocal: true });
  if (!plan.items.length) return keep;
  useHandoff.getState().add(entryFromPlan(id, plan.items, 'export', Date.now(), { ownsSources: keep }));
  if (keep) useHandoffToast.getState().show({ kind: 'offer' });
  else await sendEntry(id, false);
  return keep;
}

/** At start: in Automatic on a route that writes unattended, batches left pending (an interrupted write) go now. */
export async function resumePending(): Promise<void> {
  const { mode, outbox } = useHandoff.getState();
  if (mode !== 'automatic') return;
  const avail = await handoffAvailability();
  if (!writesUnattended(avail.route as HandoffRoute)) return;
  for (const e of outbox.entries) if (e.status === 'pending' && e.origin !== 'manual') await sendEntry(e.id, false);
}
