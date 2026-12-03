import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  DEFAULT_HANDOFF_MODE,
  type HandoffMode,
  type HandoffRoute,
  type Outbox,
  type OutboxEntry,
  emptyOutbox,
  enqueue,
  isHandoffMode,
  markFailed,
  markSending,
  markSent,
  mergeWaiting,
  parseOutbox,
  prune,
  removeEntries,
  restore,
} from '@/core/handoff';
import { persistStorage } from './storage';

/**
 * Settings → Media → "Send to AI Cut" and the hand-off outbox (`src/core/handoff`,
 * `docs/clip-metadata.md` §6). Persisted (`pm.handoff.v1`), additive only. The outbox keeps
 * batches that wait for the operator (Ask, Android) or failed, across restarts; sent batches are
 * kept 14 days for the status line, then forgotten.
 */
interface HandoffState {
  mode: HandoffMode;
  outbox: Outbox;
  setMode: (mode: HandoffMode) => void;
  add: (entry: OutboxEntry) => void;
  sending: (id: string) => void;
  sent: (id: string, result: { route: HandoffRoute; opened?: boolean; installed?: boolean | null }) => void;
  failed: (id: string, error: string) => void;
  remove: (ids: string[]) => void;
  /** Every waiting batch as one (Android: one intent). Returns it, or null when none waits. */
  mergeWaiting: (id: string) => OutboxEntry | null;
}

export const useHandoff = create<HandoffState>()(
  persist(
    (set, get) => ({
      mode: DEFAULT_HANDOFF_MODE,
      outbox: emptyOutbox,
      setMode: (mode) => set({ mode }),
      add: (entry) => set((s) => ({ outbox: prune(enqueue(s.outbox, entry), Date.now()) })),
      sending: (id) => set((s) => ({ outbox: markSending(s.outbox, id, Date.now()) })),
      sent: (id, result) => set((s) => ({ outbox: prune(markSent(s.outbox, id, result, Date.now()), Date.now()) })),
      failed: (id, error) => set((s) => ({ outbox: markFailed(s.outbox, id, error, Date.now()) })),
      remove: (ids) => set((s) => ({ outbox: removeEntries(s.outbox, ids) })),
      mergeWaiting: (id) => {
        const merged = mergeWaiting(get().outbox, id, Date.now());
        if (merged.entry) set({ outbox: merged.outbox });
        return merged.entry;
      },
    }),
    {
      name: 'pm.handoff.v1',
      storage: persistStorage,
      version: 1,
      partialize: (s) => ({ mode: s.mode, outbox: s.outbox }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as { mode?: unknown; outbox?: unknown };
        return {
          ...current,
          mode: isHandoffMode(p.mode) ? p.mode : current.mode,
          // A batch that was being sent when the app stopped waits again.
          outbox: prune(restore(parseOutbox(p.outbox), Date.now()), Date.now()),
        };
      },
    },
  ),
);
