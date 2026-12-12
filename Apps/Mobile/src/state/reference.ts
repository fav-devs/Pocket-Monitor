import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  DEFAULT_REFERENCE_SETTINGS,
  activeReference,
  forgetReference,
  keepReference,
  sanitizeList,
  sanitizeSettings,
  type ReferenceSettings,
  type SavedReference,
} from '@/core/reference';
import { persistStorage } from './storage';

/**
 * The continuity references (`src/core/reference`): which stills are kept (newest first), which
 * one is shown and how it is compared. Only this list and the settings are persisted
 * (`pm.reference.v1`); the pictures themselves are files in app storage
 * (`src/features/reference/files`), never uploaded. `visible` starts off at every launch: nothing
 * is drawn over the picture until the operator asks.
 */
interface ReferenceState {
  list: SavedReference[];
  activeId: string | null;
  settings: ReferenceSettings;
  /** Transient: the Reference inspector is open over the live view. */
  inspectorOpen: boolean;
  /** Transient: a capture or write is under way. */
  saving: boolean;
  /** Transient: the last save found no picture or could not be written ("Reference unavailable"). */
  failed: 'live' | 'playback' | null;

  update: (patch: Partial<ReferenceSettings>) => void;
  setInspector: (open: boolean) => void;
  choose: (id: string) => void;
  /** Adds a saved still, newest first; returns the ones dropped past the limit (their files go). */
  keep: (ref: SavedReference, show: boolean) => SavedReference[];
  /** Forgets one; returns it so its file can go. */
  forget: (id: string) => SavedReference | null;
  /** Forgets every one; returns them. */
  forgetAll: () => SavedReference[];
  setSaving: (saving: boolean) => void;
  setFailed: (failed: 'live' | 'playback' | null) => void;
}

export const useReference = create<ReferenceState>()(
  persist(
    (set, get) => ({
      list: [],
      activeId: null,
      settings: { ...DEFAULT_REFERENCE_SETTINGS },
      inspectorOpen: false,
      saving: false,
      failed: null,
      update: (patch) => set((s) => ({ settings: sanitizeSettings({ ...s.settings, ...patch }) })),
      setInspector: (inspectorOpen) => set({ inspectorOpen }),
      choose: (id) => set((s) => (s.list.some((r) => r.id === id) ? { activeId: id } : {})),
      keep: (ref, show) => {
        const { list, dropped } = keepReference(get().list, ref);
        set((s) => ({ list, activeId: ref.id, settings: show ? { ...s.settings, visible: true } : s.settings }));
        return dropped;
      },
      forget: (id) => {
        const s = get();
        const gone = s.list.find((r) => r.id === id) ?? null;
        if (!gone) return null;
        const next = forgetReference(s.list, id, s.activeId);
        set({ list: next.list, activeId: next.activeId, settings: next.list.length ? s.settings : { ...s.settings, visible: false } });
        return gone;
      },
      forgetAll: () => {
        const gone = get().list;
        set((s) => ({ list: [], activeId: null, settings: { ...s.settings, visible: false } }));
        return gone;
      },
      setSaving: (saving) => set({ saving }),
      setFailed: (failed) => set({ failed }),
    }),
    {
      name: 'pm.reference.v1',
      version: 1,
      storage: persistStorage,
      partialize: (s) => ({ list: s.list, activeId: s.activeId, settings: { ...s.settings, visible: false } }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<Pick<ReferenceState, 'list' | 'activeId' | 'settings'>>;
        const list = sanitizeList(p.list);
        const active = activeReference(list, typeof p.activeId === 'string' ? p.activeId : null);
        return { ...current, list, activeId: active?.id ?? null, settings: { ...sanitizeSettings(p.settings), visible: false } };
      },
    },
  ),
);

/** The shown reference (the chosen one, else the newest), or null. */
export function useActiveReference(): SavedReference | null {
  return useReference((s) => activeReference(s.list, s.activeId));
}
