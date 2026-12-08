import { describe, expect, it } from 'vitest';
import {
  capturePreset,
  captureValues,
  deletePreset,
  planRecall,
  PresetCopy,
  presetScope,
  type PresetSnapshot,
  readPresets,
  renamePreset,
  savePreset,
  suggestedName,
} from './exposurePreset';

// Rules from OpenCine `473c5c89` (`CameraSettingsPresetTests`, `CameraSettingsPresetsTests`).

function snap(patch: { exposure?: Partial<PresetSnapshot['exposure']>; whiteBalance?: Partial<PresetSnapshot['whiteBalance']>; aperture?: boolean } = {}): PresetSnapshot {
  return {
    exposure: {
      mode: 'manual',
      iso: 800,
      isoAuto: false,
      isoOptions: [100, 200, 400, 800, 1600, 3200],
      isoLimit: 3200,
      isoLimitOptions: [800, 1600, 3200, 6400],
      shutterDenom: 50,
      shutterAuto: false,
      shutterOptions: [25, 50, 60, 100, 120],
      ev: 0,
      evOptions: [-1, -0.7, -0.3, 0, 0.3, 0.7, 1],
      aperture: null,
      apertureOptions: [],
      ...patch.exposure,
    },
    whiteBalance: { preset: 'custom', kelvin: 5600, tint: 3, kelvinMin: 2000, kelvinMax: 10000, tintMin: -10, tintMax: 10, ...patch.whiteBalance },
    aperture: patch.aperture ?? false,
  };
}

describe('capture', () => {
  it('keeps only settable reported values', () => {
    const p = capturePreset(' Day ', 'a', snap())!;
    expect(p.name).toBe('Day');
    expect(p.values).toEqual({ wb: { kelvin: 5600 }, tint: 3, mode: 'manual', iso: 800, shutter: 50 });
    // EV does not apply in full manual; no iris; nothing off the camera's options.
    const off = captureValues(snap({ exposure: { iso: 640, shutterDenom: 33 } }));
    expect(off.iso).toBeUndefined();
    expect(off.shutter).toBeUndefined();
  });

  it('auto keeps the ISO ceiling and the EV bias', () => {
    const v = captureValues(snap({ exposure: { mode: 'auto', isoAuto: true, shutterAuto: true, ev: -0.3 }, whiteBalance: { preset: 'auto', tint: null } }));
    expect(v).toEqual({ wb: 'auto', mode: 'auto', iso: 'auto', isoLimit: 3200, shutter: 'auto', ev: -0.3 });
  });

  it('nothing settable means no preset', () => {
    const s = snap({ exposure: { iso: null, shutterDenom: null, evOptions: [] }, whiteBalance: { preset: 'custom', kelvin: null } });
    expect(capturePreset('None', 'x', s)).toBeNull();
  });
});

describe('recall', () => {
  it('sends only what the camera takes and reports the rest', () => {
    // Saved on a body with an iris and wider EV; this one has neither.
    const preset = { id: 'p', name: 'Day', values: { wb: { kelvin: 4300 }, tint: 3, mode: 'auto' as const, iso: 'auto' as const, shutter: 50, aperture: 2.8, ev: 3 } };
    const steps = planRecall(preset, snap());
    expect(steps.map((s) => [s.key, s.outcome === 'skipped' ? s.skip : s.outcome])).toEqual([
      ['wb', 'send'],
      ['tint', 'unchanged'],
      ['mode', 'send'],
      ['iso', 'send'],
      ['shutter', 'unchanged'],
      ['aperture', 'unsupported'],
      ['ev', 'outOfDomain'],
    ]);
    const entries = steps.map((s) => ({ key: s.key, outcome: s.outcome === 'skipped' ? { skipped: s.skip } : s.outcome === 'send' ? ('applied' as const) : ('unchanged' as const) }));
    expect(PresetCopy.result('Day', entries)).toBe('Recalled Day. Skipped: Aperture (not offered by this camera), EV (value not offered by this camera).');
  });

  it('tint rides on a kelvin white balance and EV only applies while something is automatic', () => {
    const preset = { id: 'p', name: 'N', values: { wb: 'daylight' as const, tint: 2, mode: 'manual' as const, iso: 400, shutter: 100, ev: 0.3 } };
    const steps = planRecall(preset, snap());
    const by = Object.fromEntries(steps.map((s) => [s.key, s.outcome === 'skipped' ? s.skip : s.outcome]));
    expect(by.tint).toBe('unavailable');
    expect(by.ev).toBe('unavailable');
    expect(by.iso).toBe('send');
  });

  it('a failure names the value and why', () => {
    expect(PresetCopy.result('Night', [{ key: 'iso', outcome: { failed: 'no answer from the camera' } }])).toBe(
      'Recalled Night. Not applied: ISO (no answer from the camera).',
    );
  });

  it('summarises a preset in one line', () => {
    expect(PresetCopy.summary({ wb: { kelvin: 5600 }, tint: -3, mode: 'manual', iso: 800, shutter: 50, ev: 0 })).toBe('M · ISO 800 · 1/50 · 5600K · Tint -3');
    expect(PresetCopy.summary({ wb: 'auto', mode: 'auto', iso: 'auto', isoLimit: 6400, shutter: 'auto', ev: -0.3 })).toBe('Auto · ISO A≤6400 · Shutter A · EV −0.3 · AWB');
  });
});

describe('list and storage', () => {
  it('keeps one list per model and replaces a saved name in place', () => {
    expect(presetScope('osmo-pocket-3')).toBe('osmo-pocket-3');
    expect(presetScope('unknown')).toBeNull();
    expect(presetScope('  ')).toBeNull();
    let list = savePreset([], { id: 'd', name: 'Day', values: { iso: 100 } });
    list = savePreset(list, { id: 'n', name: 'Night', values: { iso: 3200 } });
    list = savePreset(list, { id: 'x', name: 'day', values: { iso: 200 } });
    expect(list).toEqual([
      { id: 'd', name: 'day', values: { iso: 200 } },
      { id: 'n', name: 'Night', values: { iso: 3200 } },
    ]);
    expect(deletePreset(list, 'd').map((p) => p.id)).toEqual(['n']);
    expect(suggestedName(list)).toBe('Preset 3');
    expect(renamePreset(list, 'n', 'day')).toEqual(list); // a taken name changes nothing
    expect(renamePreset(list, 'n', ' Dusk\t').map((p) => p.name)).toEqual(['day', 'Dusk']);
  });

  it('stored data skips what it does not understand', () => {
    const raw = [
      { id: 'p1', name: 'Kept', values: { iso: 400, focus: 'near', shutter: 0, ev: 'x' } },
      { id: 'p1', name: 'Duplicate id', values: { iso: 800 } },
      { id: '', name: 'No id', values: { iso: 800 } },
      { id: 'p2', name: 'Nothing known', values: { lut: 'rec709' } },
      { id: 'p3', name: 'Later', values: { wb: { kelvin: 6500 } } },
      'junk',
    ];
    expect(readPresets(raw)).toEqual([
      { id: 'p1', name: 'Kept', values: { iso: 400 } },
      { id: 'p3', name: 'Later', values: { wb: { kelvin: 6500 } } },
    ]);
    expect(readPresets(null)).toEqual([]);
  });
});
