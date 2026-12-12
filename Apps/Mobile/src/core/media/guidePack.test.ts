import { describe, expect, it } from 'vitest';
import { DESQUEEZE_PRESETS } from './assistOptions';
import {
  FOUR_BY_FOUR_FRACTIONS,
  GUIDE_FRAME_SCALE_STEPS,
  GUIDE_MASK_OPACITY_STEPS,
  GUIDE_OPACITY_STEPS,
  GUIDE_RATIOS,
  STANDARD_GUIDE_STYLE,
  STANDARD_SAFE_AREAS,
  aspectRatio,
  customRatioLabel,
  gridSegments,
  guideAlpha,
  guideChipLabel,
  guideFrames,
  guideLabel,
  migrateSafeAreas,
  normalizeGuideStyle,
  parseCustomRatio,
  primaryGuide,
  scaledFrame,
} from './framing';

/** OpenCine `d7117d65` (the frame guide pack): `MonitorGuideStyleTests`, `MonitorGuideSafeAreasTests`. */
describe('frame guide pack', () => {
  it("defaults keep today's balance with a mid-step matte", () => {
    expect(STANDARD_GUIDE_STYLE).toEqual({ opacity: 100, maskOpacity: 50, frameScale: 100, customRatio: 1.9 });
    expect(GUIDE_OPACITY_STEPS).toEqual([100, 75, 50, 25]);
    expect(GUIDE_MASK_OPACITY_STEPS).toEqual([25, 50, 75, 100]);
    expect(GUIDE_FRAME_SCALE_STEPS).toEqual([100, 95, 90, 85, 80, 75, 70]);
    expect(guideAlpha(STANDARD_GUIDE_STYLE, 0.22)).toBe(0.22);
  });

  it('values snap to their steps and scale the guides', () => {
    const style = normalizeGuideStyle({ opacity: 60, maskOpacity: 90, frameScale: 83 });
    expect([style.opacity, style.maskOpacity, style.frameScale]).toEqual([50, 100, 85]);
    expect(guideAlpha(style, 0.85)).toBeCloseTo(0.425, 9);
    const small = normalizeGuideStyle({ frameScale: 10 });
    expect(small.frameScale).toBe(70);
    const f = scaledFrame({ x: 0, y: 140, width: 1000, height: 420 }, small);
    expect(f.width).toBeCloseTo(700, 9);
    expect(f.height).toBeCloseTo(294, 9);
    expect(f.x).toBeCloseTo(150, 9);
    expect(f.y).toBeCloseTo(203, 9);
  });

  it('a saved style snaps and missing fields keep defaults', () => {
    expect(normalizeGuideStyle({ opacity: 74, frameScale: 91, customRatio: 9 })).toEqual({ opacity: 75, maskOpacity: 50, frameScale: 90, customRatio: 4 });
    expect(normalizeGuideStyle(undefined)).toEqual(STANDARD_GUIDE_STYLE);
  });

  it('the custom ratio parses w:h or a decimal in range', () => {
    expect(parseCustomRatio('1.9')).toBe(1.9);
    expect(parseCustomRatio(' 2.2:1 ')).toBe(2.2);
    expect(parseCustomRatio('37:20')).toBe(1.85);
    expect(parseCustomRatio('1,37')).toBe(1.37);
    expect(parseCustomRatio('0.25')).toBe(0.25);
    expect(parseCustomRatio('4')).toBe(4);
    for (const bad of ['', 'abc', '0.2', '4.5', '1:0', '1:2:3', ':1', 'nan']) expect(parseCustomRatio(bad), bad).toBeNull();
    expect(customRatioLabel(1.9)).toBe('1.90:1');
  });

  it('3:2 and Custom join the frame lines', () => {
    expect(GUIDE_RATIOS.Film).toEqual(['2.76:1', '2.39:1', '2.35:1', '2.00:1', '1.85:1', '16:9', '1.66:1', '3:2', '1.43:1', '4:3']);
    expect(aspectRatio('3:2')).toBe(1.5);
    expect(GUIDE_RATIOS.Film).not.toContain('Custom');
    expect(aspectRatio('Custom', 2.2)).toBe(2.2);
    expect(aspectRatio('Custom')).toBe(1.9);
    expect(guideLabel('Custom', 2.2)).toBe('2.20:1');
    expect(guideLabel('2.39:1', 2.2)).toBe('2.39:1');
  });

  it('the badge shows the primary ratio and how many more draw', () => {
    expect(guideChipLabel('2.39:1', ['2.39:1'])).toBe('2.39');
    expect(guideChipLabel('16:9', ['16:9'])).toBe('16:9');
    expect(guideChipLabel('Custom', ['Custom', '2.39:1', '1.85:1'], 2.2)).toBe('2.20+2');
  });

  it('the primary is the last chosen ratio, or the widest still drawn; it draws solid', () => {
    expect(primaryGuide('16:9', ['16:9', '1.85:1'])).toBe('16:9');
    expect(primaryGuide('2.39:1', ['16:9', '1.85:1'])).toBe('1.85:1');
    expect(primaryGuide('2.39:1', [])).toBe('2.39:1');
    const frames = guideFrames({ x: 0, y: 0, width: 1600, height: 900 }, ['16:9', '2.39:1'], STANDARD_GUIDE_STYLE, '2.39:1');
    expect(frames.map((f) => [f.aspect, f.primary])).toEqual([
      ['16:9', false],
      ['2.39:1', true],
    ]);
  });

  it('4x4 is its own row at quarter lines', () => {
    expect(FOUR_BY_FOUR_FRACTIONS).toEqual([0.25, 0.5, 0.75]);
    expect(gridSegments({ x: 0, y: 0, width: 100, height: 100 }, { thirds: false, phi: false, diagonal: false, fourByFour: true })).toHaveLength(6);
  });

  it('safe areas default to the SMPTE HD 93% and 90%; old defaults move once', () => {
    expect([STANDARD_SAFE_AREAS.actionPercent, STANDARD_SAFE_AREAS.titlePercent]).toEqual([93, 90]);
    const moved = migrateSafeAreas({ actionSafe: true, actionPercent: 90, titleSafe: false, titlePercent: 80 });
    expect([moved.actionSafe, moved.actionPercent, moved.titlePercent, moved.revision]).toEqual([true, 93, 90, 2]);
    const kept = migrateSafeAreas({ actionPercent: 88, titlePercent: 80 });
    expect([kept.actionPercent, kept.titlePercent]).toEqual([88, 90]);
    const again = migrateSafeAreas({ actionPercent: 90, titlePercent: 80, revision: 2 });
    expect([again.actionPercent, again.titlePercent]).toEqual([90, 80]);
  });

  it('desqueeze gains 1.25x', () => {
    expect(DESQUEEZE_PRESETS).toContain(1.25);
  });
});
