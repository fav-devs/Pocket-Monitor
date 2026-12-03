/**
 * The hand-off to AI Cut in the desktop app and the browser (one web bundle). Phones: `sender.ts`.
 *
 * - Desktop app: Rust writes `Videos/Sondr/Inbox/<id>/` (`handoff_send`, pm-controller
 *   `handoff.rs`): each clip hard-linked from the media cache when on the same volume, else copied,
 *   its sidecar and `handoff.json`, through `.partial-<id>/` and a rename. It finds the clips by
 *   media id in its own cache, so nothing but names and sidecars crosses IPC.
 * - Browser: a stand-in that writes nothing, so the settings, the Library action, the Ask toast and
 *   the outbox can be seen and checked.
 */
import { invoke, isTauri } from '@/camera/desktop/tauri';
import type { HandoffSender } from './senderTypes';

interface HandoffStatusPayload {
  inbox: string;
}

interface HandoffSentPayload {
  path: string;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const handoffSender: HandoffSender = {
  // The desktop needs the original in its cache (it is downloaded first); the browser stand-in does not.
  requiresLocalFiles: isTauri(),

  async availability() {
    if (!isTauri()) return { route: 'demo', appGroup: null, installed: null };
    try {
      const status = await invoke<HandoffStatusPayload>('handoff_status');
      return { route: 'folder', appGroup: null, installed: null, inbox: status.inbox };
    } catch {
      return { route: 'folder', appGroup: null, installed: null };
    }
  },

  async send(entry, { manifest, route }) {
    if (!isTauri()) {
      await wait(500);
      return { route: 'demo', opened: false, installed: null };
    }
    await invoke<HandoffSentPayload>('handoff_send', {
      request: {
        id: entry.id,
        createdAt: manifest.createdAt,
        appVersion: manifest.source.appVersion,
        items: entry.items.map((i) => ({ mediaId: i.mediaId, clip: i.clip, sidecar: i.sidecarJson ? i.sidecar : null, sidecarJson: i.sidecarJson })),
      },
    });
    return { route, opened: false, installed: null };
  },

  async keepExport(uri) {
    return uri;
  },

  async discardSources() {},

  sizeOf() {
    return 0;
  },
};
