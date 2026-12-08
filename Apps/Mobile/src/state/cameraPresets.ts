import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { deletePreset, type ExposurePreset, readPresets, renamePreset, savePreset } from '@/core/presets/exposurePreset';
import { persistStorage } from './storage';

/**
 * Exposure and white balance presets, one list per camera model (`presetScope`). Persisted
 * (`pm.cameraPresets.v1`); read back tolerantly with `readPresets`, so an entry a later version
 * wrote keeps what this one understands. Presets stay on this device; the camera is unchanged.
 */
interface CameraPresetsState {
  byModel: Record<string, ExposurePreset[]>;
  save: (scope: string, preset: ExposurePreset) => void;
  remove: (scope: string, id: string) => void;
  rename: (scope: string, id: string, name: string) => void;
}

export const useCameraPresets = create<CameraPresetsState>()(
  persist(
    (set) => ({
      byModel: {},
      save: (scope, preset) => set((s) => ({ byModel: { ...s.byModel, [scope]: savePreset(s.byModel[scope] ?? [], preset) } })),
      remove: (scope, id) => set((s) => ({ byModel: { ...s.byModel, [scope]: deletePreset(s.byModel[scope] ?? [], id) } })),
      rename: (scope, id, name) => set((s) => ({ byModel: { ...s.byModel, [scope]: renamePreset(s.byModel[scope] ?? [], id, name) } })),
    }),
    {
      name: 'pm.cameraPresets.v1',
      storage: persistStorage,
      partialize: (s) => ({ byModel: s.byModel }),
      merge: (stored, current) => {
        const raw = (stored as { byModel?: unknown } | undefined)?.byModel;
        const byModel: Record<string, ExposurePreset[]> = {};
        if (raw && typeof raw === 'object') {
          for (const [scope, list] of Object.entries(raw as Record<string, unknown>)) {
            const presets = readPresets(list);
            if (presets.length) byModel[scope] = presets;
          }
        }
        return { ...current, byModel };
      },
    },
  ),
);

const EMPTY: ExposurePreset[] = [];

/** The presets of one model, stable while unchanged. */
export function useModelPresets(scope: string | null): ExposurePreset[] {
  return useCameraPresets((s) => (scope ? (s.byModel[scope] ?? EMPTY) : EMPTY));
}
