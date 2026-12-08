import { describe, expect, it } from 'vitest';
import {
  ZEBRA_HIGHLIGHT_CEILING_PERCENT,
  clipShelfByte,
  monitorPercent,
  signalNative,
  zebraDisplayMax,
  zebraDisplayValue,
  zebraHighlightNative,
  zebraHighlightPercent,
  zebraHighlightSignal,
  zebraHighlightSoftNative,
  zebraIreFromDisplay,
  type MonitorTransfer,
} from './index';

// Ported from OpenCine `aecb190c` `zebraHighlightReachesThroughTheHeadroomAboveTheCeiling`
// (upstream runs it on N-Log over a 234 ceiling; the same rule on D-Log M with that ceiling).
describe('zebra highlight headroom above the ceiling', () => {
  const t: MonitorTransfer = 'dlogm';
  const clip = 234;
  const signal = (p: number, clipByte = clip) => zebraHighlightSignal(p, t, clipByte);
  const percent = (code: number) => zebraHighlightPercent(code / 255, t, clip);
  const zebra = (p: number, transfer: MonitorTransfer = t, clipByte = clip) => zebraHighlightNative(p, transfer, clipByte);

  it('reaches code 255 at the ceiling percentage', () => {
    expect(Math.abs(ZEBRA_HIGHLIGHT_CEILING_PERCENT - (100 + (100 * 0.05) / 0.9))).toBeLessThan(1e-9);
    expect(Math.abs(signal(ZEBRA_HIGHLIGHT_CEILING_PERCENT) - 1)).toBeLessThan(1e-9);
    expect(Math.abs(signal(100) * 255 - 234)).toBeLessThan(1e-9);
    expect(signal(200)).toBe(1);
  });

  it('round-trips codes above the ceiling and paints from exactly them', () => {
    for (const code of [235, 240, 245, 250, 255]) {
      const p = percent(code);
      expect(p).toBeGreaterThan(100);
      expect(Math.abs(signal(p) * 255 - code)).toBeLessThan(1e-6);
      expect(Math.abs(zebra(p) * 255 - code)).toBeLessThan(1e-6);
    }
  });

  it('changes nothing at or below 100', () => {
    for (const code of [40, 120, 200, 230, 234]) expect(percent(code)).toBe(monitorPercent(code / 255, t, clip));
    for (const p of [0, 55, 90, 100]) expect(signal(p)).toBe(signalNative(p, t, clip));
    expect(zebra(100) * 255).toBeLessThanOrEqual(227.0001);
  });

  it('a source whose ceiling is code 255 has no headroom', () => {
    expect(zebraHighlightPercent(1, 'rec709', 255)).toBe(100);
    expect(zebra(ZEBRA_HIGHLIGHT_CEILING_PERCENT, 'rec709', 255)).toBe(clipShelfByte(255) / 255);
  });

  it('the soft edge of a headroom threshold stays above the ceiling', () => {
    expect(zebraHighlightSoftNative(100.5, t, clip) * 255).toBeCloseTo(234, 6);
    expect(zebraHighlightSoftNative(104, t, clip)).toBeCloseTo(signal(103), 9);
    expect(zebraHighlightSoftNative(60, t, clip)).toBe(zebraHighlightNative(59, t, clip));
  });

  it('the threshold menu reaches the headroom for the highlight only', () => {
    expect(zebraDisplayMax('Native', t, clip, 'highlight')).toBe(255);
    expect(zebraDisplayMax('Native', t, clip, 'midtone')).toBe(234);
    expect(zebraDisplayMax('IRE', t, clip, 'highlight')).toBe(105.6);
    expect(zebraDisplayMax('IRE', t, clip, 'midtone')).toBe(100);
    // Code 245 in 0–255 names the headroom percentage and reads back as 245.
    const ire = zebraIreFromDisplay(245, 'Native', t, clip, 'highlight');
    expect(ire).toBeGreaterThan(100);
    expect(zebraDisplayValue(ire, 'Native', t, clip, 'highlight')).toBe(245);
    // The midtone clamps at 100, as before.
    expect(zebraIreFromDisplay(103, 'IRE', t, clip, 'midtone')).toBe(100);
    expect(zebraIreFromDisplay(103, 'IRE', t, clip, 'highlight')).toBe(103);
    expect(zebraIreFromDisplay(500, 'IRE', t, clip, 'highlight')).toBe(ZEBRA_HIGHLIGHT_CEILING_PERCENT);
    expect(zebraDisplayValue(103.24, 'IRE', t, clip, 'highlight')).toBe(103.2);
  });
});
