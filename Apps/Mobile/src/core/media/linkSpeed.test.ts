import { describe, expect, it } from 'vitest';
import { cardReadReadout, cardReadSpeedLabel, classifyMediaLink, MEDIA_LINK_CLASSES, MediaReadSpeedLog, mediaLinkLabel, transferRateLabel } from './linkSpeed';

/** OpenCine `a6b02f38` `MediaLinkSpeedTests` (#464). */
describe('media link speed', () => {
  it('splits USB and Wi-Fi at the shared floors', () => {
    expect(classifyMediaLink(45_000_000, true)).toBe('usb3');
    expect(classifyMediaLink(44_999_999, true)).toBe('usb2');
    expect(classifyMediaLink(8_000_000, false)).toBe('fastWiFi');
    expect(classifyMediaLink(7_999_999, false)).toBe('typicalWiFi');
    expect(classifyMediaLink(3_000_000, false)).toBe('typicalWiFi');
    expect(classifyMediaLink(2_999_999, false)).toBe('constrainedWiFi');
    expect(classifyMediaLink(200_000_000, false)).toBe('fastWiFi');
    expect(MEDIA_LINK_CLASSES.map(mediaLinkLabel)).toEqual(['USB 3', 'USB 2', 'Fast Wi-Fi', 'Typical Wi-Fi', 'Constrained Wi-Fi']);
  });

  it('keeps the latest read and the session peak', () => {
    const log = new MediaReadSpeedLog();
    expect(cardReadSpeedLabel(log.speed)).toBeNull();
    expect(log.record(84_000_000, 2, true)).toBe(42_000_000);
    expect(cardReadSpeedLabel(log.speed)).toBe('42 MB/s · USB 2');
    log.record(122_000_000, 2, true);
    log.record(40_000_000, 1, true);
    expect(log.latest).toBe(40_000_000);
    expect(log.peak).toBe(61_000_000);
    expect(log.linkClass).toBe('usb2');
    expect(cardReadSpeedLabel(log.speed)).toBe('40 MB/s · USB 2 · peak 61 MB/s');
    expect(cardReadReadout(log.speed)).toEqual({ value: '40 MB/s · USB 2', peak: '61 MB/s' });
  });

  it('ignores reads too small or short to measure the link', () => {
    const log = new MediaReadSpeedLog();
    expect(log.record(3_999_999, 1, false)).toBeNull();
    expect(log.record(8_000_000, 0.2, false)).toBeNull();
    expect(log.record(8_000_000, Number.NaN, false)).toBeNull();
    expect(cardReadSpeedLabel(log.speed)).toBeNull();
    expect(log.record(4_000_000, 0.25, false)).toBe(16_000_000);
    expect(cardReadSpeedLabel(log.speed)).toBe('16 MB/s · Fast Wi-Fi');
  });

  it('starts over on another transport or a reset', () => {
    const log = new MediaReadSpeedLog();
    log.record(300_000_000, 1, true);
    log.record(10_000_000, 2, false);
    expect(log.peak).toBe(5_000_000);
    expect(cardReadSpeedLabel(log.speed)).toBe('5.0 MB/s · Typical Wi-Fi');
    log.reset();
    expect(log.latest).toBeNull();
    expect(log.peak).toBeNull();
    expect(log.speed).toBeNull();
  });

  it('labels rates in decimal units', () => {
    expect(transferRateLabel(999_499)).toBe('999 KB/s');
    expect(transferRateLabel(999_500)).toBe('1.0 MB/s');
    expect(transferRateLabel(9_949_999)).toBe('9.9 MB/s');
    expect(transferRateLabel(9_950_000)).toBe('10 MB/s');
    expect(transferRateLabel(42_000_000)).toBe('42 MB/s');
  });
});
