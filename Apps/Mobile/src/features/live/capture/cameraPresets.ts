import type { CameraSession, CameraState } from '@/camera';
import {
  type ExposurePreset,
  type ExposurePresetValues,
  type PresetKey,
  type PresetSnapshot,
  planRecall,
  type RecallEntry,
} from '@/core/presets/exposurePreset';

/** The camera state a preset reads, as `src/core/presets` takes it. */
export function presetSnapshot(s: CameraState): PresetSnapshot {
  return { exposure: s.exposure, whiteBalance: s.whiteBalance, aperture: s.capabilities.aperture };
}

/** How long one write may take before it counts as not applied. */
const WRITE_TIMEOUT_MS = 3000;
/** After a program change the camera re-reports its values; give it a moment before the next. */
const MODE_SETTLE_MS = 250;

function write(session: CameraSession, key: PresetKey, v: ExposurePresetValues): Promise<void> {
  const c = session.control;
  switch (key) {
    case 'wb':
      return typeof v.wb === 'object' ? c.setWhiteBalance({ kelvin: v.wb!.kelvin }) : c.setWhiteBalance({ preset: v.wb! });
    case 'tint':
      return c.setWhiteBalance({ tint: v.tint! });
    case 'mode':
      return c.setExposureMode(v.mode!);
    case 'iso':
      return c.setIso(v.iso!);
    case 'isoLimit':
      return c.setIsoLimit(v.isoLimit!);
    case 'shutter':
      return c.setShutter(v.shutter!);
    case 'aperture':
      return c.setAperture(v.aperture!);
    case 'ev':
      return c.setEv(v.ev!);
  }
}

function withTimeout(p: Promise<void>): Promise<'ok' | 'timeout'> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve('timeout'), WRITE_TIMEOUT_MS);
    p.then(
      () => {
        clearTimeout(t);
        resolve('ok');
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

/**
 * Recall through the session's ordinary controls, one value at a time in recall order, each
 * planned against a fresh read of the camera (a program change can move what is offered).
 */
export async function recallPreset(session: CameraSession, preset: ExposurePreset): Promise<RecallEntry[]> {
  const entries: RecallEntry[] = [];
  const keys = planRecall(preset, presetSnapshot(session.getState())).map((s) => s.key);
  for (const key of keys) {
    const step = planRecall(preset, presetSnapshot(session.getState())).find((s) => s.key === key);
    if (!step) continue;
    if (step.outcome === 'unchanged') {
      entries.push({ key, outcome: 'unchanged' });
      continue;
    }
    if (step.outcome === 'skipped') {
      entries.push({ key, outcome: { skipped: step.skip } });
      continue;
    }
    try {
      const r = await withTimeout(write(session, key, step.values));
      entries.push({ key, outcome: r === 'ok' ? 'applied' : { failed: 'no answer from the camera' } });
    } catch {
      entries.push({ key, outcome: { failed: 'refused by the camera' } });
    }
    if (key === 'mode') await new Promise((r) => setTimeout(r, MODE_SETTLE_MS));
  }
  return entries;
}
