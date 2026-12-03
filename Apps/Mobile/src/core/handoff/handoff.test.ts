import { describe, expect, it } from 'vitest';
import {
  DownloadSession,
  HANDOFF_FORMAT,
  HANDOFF_MANIFEST,
  afterDownloads,
  batchBytes,
  batchFiles,
  buildManifest,
  emptyOutbox,
  enqueue,
  entryFromPlan,
  importUrl,
  isBatchId,
  isHandoffMode,
  manifestFor,
  manifestJson,
  markFailed,
  markSending,
  markSent,
  mergeWaiting,
  newBatchId,
  normalizeFolderPath,
  opensAiCut,
  parseManifest,
  parseOutbox,
  partialFolderName,
  planBatch,
  prune,
  restore,
  safeFileName,
  sendLabel,
  shootFolderOf,
  uniqueName,
  waitingClipCount,
  waitingLabel,
  OUTBOX_KEEP_SENT_MS,
  type HandoffCandidate,
  type Outbox,
} from '.';

const sidecar = (shoot: { name: string; folderPath: string } | null) =>
  JSON.stringify({ format: 'pocket-monitor.clip-metadata', version: 1, clip: { fileName: 'x' }, shoot: shoot ? { id: 's1', ...shoot } : null });

const clip = (n: number, extra: Partial<HandoffCandidate> = {}): HandoffCandidate => ({
  id: `sd:/DCIM/DJI_000${n}.MP4`,
  fileName: `DJI_000${n}.MP4`,
  kind: 'video',
  sizeBytes: 1000 * n,
  localUri: `file:///docs/media/DJI_000${n}.MP4`,
  sidecarJson: sidecar(null),
  ...extra,
});

describe('manifest (contract v1)', () => {
  it('builds the contract shape with ISO time and the source', () => {
    const m = buildManifest({
      id: 'b5b0c1c2-0000-4000-8000-000000000001',
      createdAt: Date.UTC(2026, 10, 27, 10, 0, 0),
      appVersion: '0.1.0',
      platform: 'ios',
      items: [{ clip: 'DJI_20261127_0019_D.MP4', sidecar: 'DJI_20261127_0019_D.pocketmeta.json', sizeBytes: 123456789.4, shootFolder: ' Vlog//Tokyo/Day 2/ ' }],
    });
    expect(m).toEqual({
      format: 'pocket-monitor.handoff',
      version: 1,
      id: 'b5b0c1c2-0000-4000-8000-000000000001',
      createdAt: '2026-11-27T10:00:00.000Z',
      source: { app: 'Pocket Monitor', appVersion: '0.1.0', platform: 'ios' },
      items: [{ clip: 'DJI_20261127_0019_D.MP4', sidecar: 'DJI_20261127_0019_D.pocketmeta.json', sizeBytes: 123456789, shootFolder: 'Vlog/Tokyo/Day 2' }],
    });
    expect(manifestJson(m).endsWith('}\n')).toBe(true);
  });

  it('reads its own manifest back, keeps unknown fields and accepts a newer version', () => {
    const m = buildManifest({ id: 'abcdefgh', createdAt: 0, appVersion: '1', platform: 'android', items: [{ clip: 'a.MP4', sidecar: null, sizeBytes: 1, shootFolder: null }] });
    const newer = { ...m, version: 2, future: { x: 1 }, items: [{ ...m.items[0], later: true }, { nope: 1 }] };
    const parsed = parseManifest(JSON.stringify(newer));
    expect(parsed?.version).toBe(2);
    expect(parsed?.future).toEqual({ x: 1 });
    expect(parsed?.items).toEqual([{ clip: 'a.MP4', sidecar: null, sizeBytes: 1, shootFolder: null, later: true }]);
    expect(parseManifest('{')).toBeNull();
    expect(parseManifest({ format: 'other', version: 1, id: 'x' })).toBeNull();
    expect(parseManifest({ format: HANDOFF_FORMAT, version: 0, id: 'x' })).toBeNull();
  });

  it('picks the shoot folder: folderPath, else name, else null', () => {
    expect(shootFolderOf(JSON.parse(sidecar({ name: 'Tokyo', folderPath: 'Vlog/Tokyo/Day 2' })))).toBe('Vlog/Tokyo/Day 2');
    expect(shootFolderOf(JSON.parse(sidecar({ name: 'Tokyo', folderPath: '' })))).toBe('Tokyo');
    expect(shootFolderOf(JSON.parse(sidecar({ name: ' ', folderPath: ' / ' })))).toBeNull();
    expect(shootFolderOf(JSON.parse(sidecar(null)))).toBeNull();
    expect(shootFolderOf(null)).toBeNull();
    expect(normalizeFolderPath('../a/./b\\c')).toBe('a/b/c');
  });

  it('names the import URL and the partial folder', () => {
    expect(importUrl('1234-abcd')).toBe('sondr://import?source=pocketmonitor&batch=1234-abcd');
    expect(partialFolderName('1234-abcd')).toBe('.partial-1234-abcd');
  });
});

describe('batches', () => {
  it('makes v4 UUIDs that are safe folder names', () => {
    let n = 0;
    const id = newBatchId(() => ((n += 37) % 256) / 256);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(isBatchId(id)).toBe(true);
    expect(isBatchId(newBatchId())).toBe(true);
    expect(isBatchId('../etc')).toBe(false);
    expect(isBatchId('.partial-x')).toBe(false);
  });

  it('takes clips only, each once, with a local file when the route needs one', () => {
    const plan = planBatch(
      [clip(1), clip(1), { ...clip(2), kind: 'photo', fileName: 'DJI_0002.JPG' }, clip(3, { localUri: null }), clip(4, { sidecarJson: null })],
      { requireLocal: true },
    );
    expect(plan.items.map((i) => [i.clip, i.sidecar])).toEqual([
      ['DJI_0001.MP4', 'DJI_0001.pocketmeta.json'],
      ['DJI_0004.MP4', null],
    ]);
    expect(plan.skipped.map((s) => s.reason)).toEqual(['duplicate', 'photo', 'not-on-device']);
    expect(planBatch([clip(3, { localUri: null })], { requireLocal: false }).items).toHaveLength(1);
    expect(batchBytes(plan.items)).toBe(5000);
  });

  it('keeps names unique inside a batch and the sidecar beside its renamed clip', () => {
    const a = clip(1);
    const b = { ...clip(1), id: 'internal:/DCIM/DJI_0001.MP4', fileName: 'dji_0001.mp4', sidecarJson: sidecar({ name: 'Day', folderPath: '' }) };
    const plan = planBatch([a, b], { requireLocal: true });
    expect(plan.items.map((i) => [i.clip, i.sidecar, i.shootFolder])).toEqual([
      ['DJI_0001.MP4', 'DJI_0001.pocketmeta.json', null],
      ['dji_0001 (2).mp4', 'dji_0001 (2).pocketmeta.json', 'Day'],
    ]);
    const taken = new Set<string>();
    expect([uniqueName('a.MP4', taken), uniqueName('A.mp4', taken), uniqueName('a.MP4', taken)]).toEqual(['a.MP4', 'A (2).mp4', 'a (3).MP4']);
    expect(safeFileName('../../x:y.MP4')).toBe('_.._x_y.MP4');
    expect(safeFileName('...')).toBe('clip');
  });

  it('lists the batch files, the manifest last, sidecars only when they have JSON', () => {
    const plan = planBatch([clip(1), clip(4, { sidecarJson: null })], { requireLocal: true });
    const entry = entryFromPlan('abcdefgh-1', plan.items, 'manual', 0);
    const manifest = manifestFor(entry, { appVersion: '0.1.0', platform: 'ios' });
    expect(manifest.items.map((i) => i.sidecar)).toEqual(['DJI_0001.pocketmeta.json', null]);
    const files = batchFiles(entry, manifest);
    expect(files.map((f) => f.name)).toEqual(['DJI_0001.MP4', 'DJI_0001.pocketmeta.json', 'DJI_0004.MP4', HANDOFF_MANIFEST]);
    expect('source' in files[0] && files[0].source).toBe('file:///docs/media/DJI_0001.MP4');
    expect(JSON.parse('text' in files[3] ? files[3].text : '').id).toBe('abcdefgh-1');
  });

  it('ends a download session once nothing downloads and it has been quiet', () => {
    const s = new DownloadSession(2000);
    expect(s.due(0, 0)).toBe(false);
    s.add('a', 1000);
    s.add('b', 1500);
    s.add('a', 1600);
    expect(s.size).toBe(2);
    expect(s.due(5000, 1)).toBe(false);
    expect(s.due(3000, 0)).toBe(false);
    expect(s.due(3600, 0)).toBe(true);
    expect(s.take()).toEqual(['a', 'b']);
    expect(s.size).toBe(0);
  });
});

describe('mode', () => {
  it('writes unattended only where the route can, and asks elsewhere', () => {
    expect(afterDownloads('off', 'inbox')).toBe('none');
    expect(afterDownloads('ask', 'folder')).toBe('ask');
    expect(afterDownloads('automatic', 'inbox')).toBe('write');
    expect(afterDownloads('automatic', 'folder')).toBe('write');
    expect(afterDownloads('automatic', 'intent')).toBe('ask');
    expect(afterDownloads('automatic', 'share')).toBe('ask');
    expect(opensAiCut('manual', 'inbox')).toBe(true);
    expect(opensAiCut('download', 'inbox')).toBe(false);
    expect(opensAiCut('manual', 'folder')).toBe(false);
    expect(isHandoffMode('ask')).toBe(true);
    expect(isHandoffMode('on')).toBe(false);
    expect(sendLabel(3)).toBe('Send 3 to AI Cut');
    expect(waitingLabel(3)).toBe('3 waiting for AI Cut');
  });
});

describe('outbox', () => {
  const entry = (id: string, n: number[], createdAt = 0) => entryFromPlan(id, planBatch(n.map((k) => clip(k)), { requireLocal: true }).items, 'download', createdAt);

  it('moves a batch through sending to sent and drops the sidecar text once sent', () => {
    let o: Outbox = enqueue(emptyOutbox, entry('b1', [1, 2]));
    expect(waitingClipCount(o)).toBe(2);
    o = markSending(o, 'b1', 10);
    expect(waitingClipCount(o)).toBe(0);
    o = markSent(o, 'b1', { route: 'inbox', opened: false, installed: false }, 20);
    expect(o.entries[0]).toMatchObject({ status: 'sent', route: 'inbox', opened: false, installed: false, updatedAt: 20 });
    expect(o.entries[0].items.every((i) => i.sidecarJson === null)).toBe(true);
  });

  it('counts failed batches as waiting and retries them after a restart', () => {
    let o = enqueue(enqueue(emptyOutbox, entry('b1', [1])), entry('b2', [2, 3]));
    o = markFailed(markSending(o, 'b1', 1), 'b1', 'No space', 2);
    o = markSending(o, 'b2', 3);
    expect(waitingClipCount(o)).toBe(1);
    o = restore(o, 4);
    expect(o.entries.map((e) => e.status)).toEqual(['failed', 'pending']);
    expect(waitingClipCount(o)).toBe(3);
  });

  it('merges waiting batches into one, newest copy of a clip winning', () => {
    let o = enqueue(enqueue(emptyOutbox, entry('b1', [1, 2], 1)), entry('b2', [2, 3], 2));
    o = enqueue(o, { ...entry('b3', [4], 3), status: 'sent' });
    const merged = mergeWaiting(o, 'm1', 9);
    expect(merged.replaced).toEqual(['b1', 'b2']);
    expect(merged.entry?.items.map((i) => i.clip)).toEqual(['DJI_0001.MP4', 'DJI_0002.MP4', 'DJI_0003.MP4']);
    expect(merged.outbox.entries.map((e) => e.id)).toEqual(['b3', 'm1']);
    const single = mergeWaiting(enqueue(emptyOutbox, entry('only', [1])), 'm2', 9);
    expect(single.entry?.id).toBe('only');
    expect(mergeWaiting(emptyOutbox, 'm3', 0).entry).toBeNull();
  });

  it('forgets old sent batches and survives a damaged store', () => {
    const now = OUTBOX_KEEP_SENT_MS * 2;
    let o = enqueue(emptyOutbox, { ...entry('old', [1]), status: 'sent', updatedAt: 0 });
    o = enqueue(o, { ...entry('new', [2]), status: 'sent', updatedAt: now - 1000 });
    o = enqueue(o, { ...entry('wait', [3]), updatedAt: 0 });
    expect(prune(o, now).entries.map((e) => e.id)).toEqual(['new', 'wait']);
    const parsed = parseOutbox(JSON.parse(JSON.stringify({ entries: [...o.entries, { id: 'x' }, null, { id: 'y', items: [{ mediaId: 1 }] }] })));
    expect(parsed.entries.map((e) => e.id)).toEqual(['old', 'new', 'wait']);
    expect(parseOutbox('nope')).toEqual(emptyOutbox);
  });
});
