/**
 * The hand-off to AI Cut on phones (`docs/clip-metadata.md` §6). The desktop app and the browser:
 * `sender.web.ts`.
 *
 * Each batch's sidecars and `handoff.json` are written into `<cache>/handoff/<batch id>/`, then:
 * - iOS with the App Group: `PocketHandoff.writeBatch` clones the clips and those files into
 *   `Inbox/.partial-<id>/` and renames it to `Inbox/<id>/`; a send the operator asked for then
 *   opens `sondr://import?…`. The staging folder is removed afterwards.
 * - iOS without it (a build not signed with the group): the share sheet, clip then sidecar.
 * - Android: `PocketHandoff.send` links the clips into the staging folder under their batch names
 *   and sends the folder's files to AI Cut (or the chooser). The folder stays for the receiver to
 *   read; the native side removes folders older than two days.
 */
import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';
import { type BatchFile, batchFiles, HANDOFF_MANIFEST } from '@/core/handoff';
import { PocketHandoffAndroid, PocketHandoffIos } from '@modules/pocket-native/src/handoff';
import type { HandoffSender } from './senderTypes';

const STAGING = 'handoff';
const KEPT = 'handoff-exports';

function folder(base: Directory, ...names: string[]): Directory {
  const dir = new Directory(base, ...names);
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return dir;
}

function mimeFor(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.json')) return 'application/json';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.mp4') || lower.endsWith('.m4v')) return 'video/mp4';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  return 'application/octet-stream';
}

/** Writes the batch's text files into `dir`; returns every file as (source, name), in batch order. */
async function stage(dir: Directory, files: BatchFile[]): Promise<{ sources: string[]; names: string[] }> {
  const sources: string[] = [];
  const names: string[] = [];
  for (const f of files) {
    if ('text' in f) {
      const file = new File(dir, f.name);
      if (file.exists) file.delete();
      file.create({ overwrite: true });
      await file.write(f.text);
      sources.push(file.uri);
    } else {
      if (!f.source) throw new Error(`${f.name} is not on this phone.`);
      sources.push(f.source);
    }
    names.push(f.name);
  }
  return { sources, names };
}

function removeFolder(dir: Directory) {
  try {
    if (dir.exists) dir.delete();
  } catch {
    // The cache is the system's to clear too.
  }
}

/** Without the App Group (or without the native module): the share sheet, one file after another. */
async function shareSheet(files: BatchFile[], dir: Directory): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing is not available on this device.');
  const shareable = files.filter((f) => f.name !== HANDOFF_MANIFEST);
  const { sources, names } = await stage(dir, shareable);
  for (let i = 0; i < sources.length; i++) {
    await Sharing.shareAsync(sources[i], { mimeType: mimeFor(names[i]), dialogTitle: names[i] });
  }
}

export const handoffSender: HandoffSender = {
  requiresLocalFiles: true,

  async availability() {
    if (Platform.OS === 'ios') {
      if (!PocketHandoffIos) return { route: 'share', appGroup: false, installed: null };
      try {
        const s = await PocketHandoffIos.status();
        return { route: s.available ? 'inbox' : 'share', appGroup: s.available, installed: s.aiCutInstalled };
      } catch {
        return { route: 'share', appGroup: false, installed: null };
      }
    }
    let installed: boolean | null = null;
    try {
      installed = PocketHandoffAndroid ? PocketHandoffAndroid.status().aiCutInstalled : null;
    } catch {
      installed = null;
    }
    return { route: PocketHandoffAndroid ? 'intent' : 'share', appGroup: null, installed };
  },

  async send(entry, { manifest, route, open, title }) {
    const files = batchFiles(entry, manifest);
    const dir = folder(Paths.cache, STAGING, entry.id);
    if (route === 'inbox' && PocketHandoffIos) {
      try {
        const { sources, names } = await stage(dir, files);
        await PocketHandoffIos.writeBatch({ id: entry.id, sources, names });
      } finally {
        removeFolder(dir);
      }
      const installed = await PocketHandoffIos.status().then((s) => s.aiCutInstalled, () => null);
      const opened = open && installed !== false ? await PocketHandoffIos.openAiCut(entry.id).catch(() => false) : false;
      return { route, opened, installed };
    }
    if (route === 'intent' && PocketHandoffAndroid) {
      const { sources, names } = await stage(dir, files);
      const how = await PocketHandoffAndroid.send({ id: entry.id, folder: dir.uri, sources, names, mimeTypes: names.map(mimeFor), title });
      return { route, opened: how === 'direct', installed: how === 'direct' };
    }
    try {
      await shareSheet(files, dir);
    } finally {
      removeFolder(dir);
    }
    return { route: 'share', opened: false, installed: null };
  },

  async keepExport(uri, batchId, fileName) {
    const src = new File(uri);
    const dest = new File(folder(Paths.document, KEPT, batchId), fileName);
    if (dest.exists) dest.delete();
    await src.move(dest);
    return dest.uri;
  },

  async discardSources(entry) {
    for (const item of entry.items) {
      if (!item.sourceUri.includes(`/${KEPT}/`)) continue;
      try {
        const f = new File(item.sourceUri);
        const parent = f.parentDirectory;
        if (f.exists) f.delete();
        if (parent.exists && parent.list().length === 0) parent.delete();
      } catch {
        // Already gone.
      }
    }
  },

  sizeOf(uri) {
    try {
      return new File(uri).size ?? 0;
    } catch {
      return 0;
    }
  },
};
