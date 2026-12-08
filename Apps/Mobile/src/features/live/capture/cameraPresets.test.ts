import { describe, expect, it } from 'vitest';
import { DemoCameraSession } from '@/camera/demo/DemoCameraSession';
import { capturePreset, PresetCopy } from '@/core/presets/exposurePreset';
import { presetSnapshot, recallPreset } from './cameraPresets';

describe('recalling an exposure preset through the session', () => {
  it('saves the current values, then puts them back one at a time', async () => {
    const session = new DemoCameraSession();
    const c = session.control;
    await c.setExposureMode('manual');
    await c.setIso(800);
    await c.setShutter(session.getState().exposure.shutterOptions[1]);
    await c.setWhiteBalance({ kelvin: 4300 });
    const saved = capturePreset('Day', 'd', presetSnapshot(session.getState()))!;
    expect(saved.values.mode).toBe('manual');
    expect(saved.values.iso).toBe(800);
    expect(saved.values.wb).toEqual({ kelvin: 4300 });

    await c.setExposureMode('auto');
    await c.setWhiteBalance({ preset: 'auto' });
    const entries = await recallPreset(session, saved);
    const s = session.getState();
    expect(s.exposure.mode).toBe('manual');
    expect(s.exposure.iso).toBe(800);
    expect(s.exposure.isoAuto).toBe(false);
    expect(s.whiteBalance.kelvin).toBe(4300);
    expect(entries.find((e) => e.key === 'wb')?.outcome).toBe('applied');
    expect(PresetCopy.result('Day', entries)).toMatch(/^Recalled Day\./);

    // Recalling again sends nothing: every value already matches.
    const again = await recallPreset(session, saved);
    expect(again.filter((e) => e.outcome === 'applied')).toHaveLength(0);
  });
});
