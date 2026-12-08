import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { type SmoothZoomSpeed, SMOOTH_ZOOM_SPEEDS, ZOOM_AB_DEFAULT_S, ZoomAB, ZoomPresets } from '@/core/zoom/zoomRamp';
import { persistStorage } from '@/state/storage';

/** The zoom panel's own settings: the timed ramp's A, B and time, and the hold-to-zoom speed. */
interface ZoomPanelState {
  a: number | null;
  b: number | null;
  seconds: number;
  speed: SmoothZoomSpeed;
  setPoint: (slot: 'a' | 'b', factor: number | null) => void;
  setSeconds: (seconds: number) => void;
  setSpeed: (speed: SmoothZoomSpeed) => void;
}

export const useZoomPanel = create<ZoomPanelState>()(
  persist(
    (set) => ({
      a: null,
      b: null,
      seconds: ZOOM_AB_DEFAULT_S,
      speed: 'normal',
      setPoint: (slot, factor) => set({ [slot]: factor == null ? null : ZoomPresets.shown(factor) }),
      setSeconds: (seconds) => set({ seconds: ZoomAB.snapSeconds(seconds) }),
      setSpeed: (speed) => set({ speed: SMOOTH_ZOOM_SPEEDS.includes(speed) ? speed : 'normal' }),
    }),
    {
      name: 'pm.zoomPanel.v1',
      storage: persistStorage,
      // Stored values are read tolerantly: anything unreadable falls back to the default.
      merge: (stored, current) => {
        const s = (stored ?? {}) as Partial<ZoomPanelState>;
        return {
          ...current,
          a: typeof s.a === 'number' ? ZoomPresets.shown(s.a) : null,
          b: typeof s.b === 'number' ? ZoomPresets.shown(s.b) : null,
          seconds: typeof s.seconds === 'number' ? ZoomAB.snapSeconds(s.seconds) : current.seconds,
          speed: SMOOTH_ZOOM_SPEEDS.includes(s.speed as SmoothZoomSpeed) ? (s.speed as SmoothZoomSpeed) : current.speed,
        };
      },
    },
  ),
);
