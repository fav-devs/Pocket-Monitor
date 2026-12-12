import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { SPLIT_CENTERED, clampSplit, sanitizeLutSplit, type LutSplitMode } from '@/core/monitor/lutSplit';
import { persistStorage } from './storage';

/**
 * The LUT split comparison (`src/core/monitor/lutSplit.ts`): off, graded top (`across`) or graded
 * right (`down`), and where the divider sits. Persisted (`pm.lutSplit.v1`) like the look itself.
 * Phones and the browser draw it in `LivePicture`; the desktop app's shader draws it from the
 * effects (`split`, `splitAt`).
 */
interface LutSplitState {
  mode: LutSplitMode;
  at: number;
  setMode: (mode: LutSplitMode) => void;
  setAt: (at: number) => void;
  center: () => void;
}

export const useLutSplit = create<LutSplitState>()(
  persist(
    (set) => ({
      mode: 'off',
      at: SPLIT_CENTERED,
      setMode: (mode) => set({ mode }),
      setAt: (at) => set({ at: clampSplit(at) }),
      center: () => set({ at: SPLIT_CENTERED }),
    }),
    {
      name: 'pm.lutSplit.v1',
      version: 1,
      storage: persistStorage,
      partialize: (s) => ({ mode: s.mode, at: s.at }),
      merge: (persisted, current) => ({ ...current, ...sanitizeLutSplit(persisted) }),
    },
  ),
);
