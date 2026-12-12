/**
 * Which Insta360 bodies the Luna integration connects to, what each is called and what its lenses
 * can do. Vectors from OpenCine `Tests/Insta360ProtocolTests/LunaModelTests.swift` (d547ac5c).
 */
import { describe, expect, it } from 'vitest';
import { LUNA_MAX_ZOOM } from './luna';
import {
  identifyLuna,
  isLunaFamily,
  LUNA_FAMILY_NAME,
  LUNA_PRO,
  LUNA_SUPPORTED,
  LUNA_ULTRA,
  lunaOpticalZoomStops,
  lunaUnsupportedMessage,
} from './lunaModel';

describe('LunaModel', () => {
  it('supports the Luna Ultra and the Luna Pro', () => {
    expect(identifyLuna('Insta360 Luna Ultra')).toBe(LUNA_ULTRA);
    expect(identifyLuna('Insta360 Luna Pro')).toBe(LUNA_PRO);
    expect(identifyLuna('  insta360  LUNA pro ')).toBe(LUNA_PRO);
    expect(identifyLuna('Luna Pro')).toBe(LUNA_PRO);
    expect(LUNA_SUPPORTED).toEqual([LUNA_ULTRA, LUNA_PRO]);
  });

  it('refuses other cameras and unknown Luna variants', () => {
    for (const reported of ['Insta360 ONE RS', 'Insta360 X4', '', 'Insta360', 'Insta360 Luna', 'Insta360 Luna Max', 'Insta360 Luna Ultra 2']) {
      expect(identifyLuna(reported), reported).toBeNull();
    }
    expect(isLunaFamily('Insta360 ONE RS')).toBe(false);
    expect(isLunaFamily('Insta360 Lunar')).toBe(false);
    expect(isLunaFamily('Insta360 Luna Max')).toBe(true);
  });

  it('names the camera and the supported bodies when it refuses one', () => {
    expect(lunaUnsupportedMessage('Insta360 ONE RS', 'Pocket Monitor')).toBe(
      'This camera is Insta360 ONE RS. Pocket Monitor currently supports the Insta360 Luna Ultra and Luna Pro.',
    );
    expect(lunaUnsupportedMessage('Insta360  Luna Max', 'Pocket Monitor')).toBe(
      'This camera is Insta360 Luna Max, a Luna model Pocket Monitor does not support yet. ' +
        'Pocket Monitor currently supports the Insta360 Luna Ultra and Luna Pro.',
    );
    expect(lunaUnsupportedMessage(' ', 'This app')).toBe(
      'This camera did not report its model. This app currently supports the Insta360 Luna Ultra and Luna Pro.',
    );
  });

  it('gives each body its name and lenses', () => {
    expect(LUNA_ULTRA.name).toBe('Luna Ultra');
    expect(LUNA_PRO.name).toBe('Luna Pro');
    expect(LUNA_FAMILY_NAME).toBe('Luna');
    expect(LUNA_ULTRA.hasTelephoto).toBe(true);
    expect(LUNA_ULTRA.zoomPresets).toEqual([1, 2, 3, 6, 15]);
    expect(LUNA_ULTRA.maximumZoom).toBe(LUNA_MAX_ZOOM);
    expect(lunaOpticalZoomStops(LUNA_ULTRA)).toEqual([1, 3]);
    expect(LUNA_ULTRA.hardwareQualified).toBe(true);
    expect(LUNA_PRO.hasTelephoto).toBe(false);
    expect(LUNA_PRO.zoomPresets).toEqual([1, 2, 4]);
    expect(LUNA_PRO.maximumZoom).toBe(4);
    expect(lunaOpticalZoomStops(LUNA_PRO)).toEqual([1]);
    expect(LUNA_PRO.hardwareQualified).toBe(false);
    for (const m of LUNA_SUPPORTED) {
      expect(m.zoomPresets[0]).toBe(1);
      expect(m.zoomPresets[m.zoomPresets.length - 1]).toBe(m.maximumZoom);
    }
  });
});
