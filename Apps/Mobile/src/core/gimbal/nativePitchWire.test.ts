/**
 * Vectors from OpenCine `GimbalAttitudeLayoutTests` (`f1e46d00`, OpenPocketCine#621): the Pocket 3's
 * 49-byte attitude reads continuous native pitch. SYNTHETIC payloads built from the documented
 * offsets (native pitch `@0`, yaw `@4`, display pitch `-@20`) on a captured 50-byte push.
 */
import { describe, expect, it } from 'vitest';
import { Commands } from '../commands/commands';
import { nativePitchTarget, nativePitchWireDeg, NATIVE_PITCH_MAX_OFFSET_DEG } from './reach';
import { GimbalStick } from './stick';

const captured50 = '0807000000008600000000020219CD05B3C5000000000200AA10D73532D7763F15BB873E1FB8B43600000000010000000000';

function attitude(native: number, yaw: number, pitch: number, count: number): Uint8Array {
  const bytes = Uint8Array.from(captured50.match(/../g)!.map((h) => parseInt(h, 16)));
  const put = (value: number, at: number) => {
    const bits = value & 0xffff;
    bytes[at] = bits & 0xff;
    bytes[at + 1] = bits >> 8;
  };
  put(native, 0);
  put(yaw, 4);
  put(-pitch, 20);
  if (count <= bytes.length) return bytes.slice(0, count);
  const out = new Uint8Array(count);
  out.set(bytes);
  return out;
}

describe('native pitch wire', () => {
  it('reads the compact layout like the full one and names its wire', () => {
    const compact = attitude(1744, -123, 56, 49);
    const full = attitude(1744, -123, 56, 50);
    expect(GimbalStick.attitudeLayout(compact)).toBe('pocket3Compact');
    expect(GimbalStick.attitudeLayout(full)).toBe('full');
    for (const p of [compact, full]) {
      expect(GimbalStick.yawTenthDeg(p)).toBe(-123);
      expect(GimbalStick.pitchTenthDeg(p)).toBe(56);
      expect(GimbalStick.nativePitchTenthDeg(p)).toBe(1744);
    }
    expect(GimbalStick.nativePitchWire('pocket3Compact')).toBe('continuous');
    expect(GimbalStick.nativePitchWire('full')).toBe('wrapped');
    for (const n of [0, 22, 40, 48, 51, 52, 64]) expect(GimbalStick.attitudeLayout(attitude(1744, 300, 56, n))).toBeNull();
  });

  it('stops continuous targets when the reference or live pose is implausible', () => {
    expect(NATIVE_PITCH_MAX_OFFSET_DEG).toBe(114);
    expect(nativePitchTarget('continuous', -176.6, 174.4)).toBeCloseTo(183.4, 9);
    expect(nativePitchTarget('continuous', 169.4, 174.4)).toBeCloseTo(169.4, 9);
    expect(nativePitchTarget('continuous', -178.3, 174.4)).toBeCloseTo(181.7, 9);
    expect(nativePitchTarget('continuous', 0, 174.4)).toBeNull();
    expect(nativePitchTarget('continuous', 10, 190)).toBeNull();
    expect(nativePitchTarget('continuous', 10, Number.NaN)).toBeNull();
    expect(nativePitchWireDeg('continuous', 183.4, -178.3)).toBe(183.4);
    expect(nativePitchWireDeg('continuous', 183.4, 20)).toBeNull();
    expect(nativePitchWireDeg('continuous', 183.4, 200)).toBeNull();
    expect(nativePitchWireDeg('continuous', 400, 179)).toBeNull();
    expect(Math.round(nativePitchWireDeg('wrapped', 183.4, 174.4)! * 10)).toBe(-1766);
    expect(nativePitchTarget('wrapped', -176.6, 174.4)).toBe(-176.6);
    expect(Commands.gimbalTimedTarget(0, 183.4, 0.1)).toBeNull();
    expect(Commands.gimbalTimedTarget(0, 183.4, 0.1, 0, 'continuous')).not.toBeNull();
  });
});
