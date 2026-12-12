import { describe, expect, it } from 'vitest';
import {
  SPLIT_CENTERED,
  clampSplit,
  isGradedSide,
  sanitizeLutSplit,
  splitBand,
  splitBoundaryAt,
  splitShaderValue,
  splitSpokenValue,
  ungradedRect,
} from './lutSplit';

// OpenCine `MonitorSplitComparisonTests` (14bcd13c), on Pocket Monitor's sides (graded top, graded right).
describe('LUT split divider', () => {
  it('stays between 5 and 95 percent; anything unknown is the middle', () => {
    expect(SPLIT_CENTERED).toBe(0.5);
    expect(clampSplit(0.01)).toBe(0.05);
    expect(clampSplit(0.99)).toBe(0.95);
    expect(clampSplit(0.3)).toBe(0.3);
    expect(clampSplit(NaN)).toBe(0.5);
    expect(clampSplit(Infinity)).toBe(0.5);
  });

  it('grades the top part across and the right part down, split at the boundary', () => {
    expect(isGradedSide(0.5, 0.2, 'across', 0.3)).toBe(true);
    expect(isGradedSide(0.5, 0.3, 'across', 0.3)).toBe(false);
    expect(isGradedSide(0.3, 0.5, 'down', 0.3)).toBe(true);
    expect(isGradedSide(0.29, 0.5, 'down', 0.3)).toBe(false);
    expect(isGradedSide(0, 0.99, 'off', 0.3)).toBe(true);
  });

  it('a touch maps to the boundary along the axis', () => {
    expect(splitBoundaryAt(150, 100, 200)).toBe(0.25);
    expect(splitBoundaryAt(90, 100, 200)).toBe(0.05);
    expect(splitBoundaryAt(400, 100, 200)).toBe(0.95);
    expect(splitBoundaryAt(150, 100, 0)).toBe(0.5);
  });

  it('the shaders get 0 for off, else the clamped boundary', () => {
    expect(splitShaderValue('off', 0.3)).toBe(0);
    expect(splitShaderValue('across', 0.3)).toBe(0.3);
    expect(splitShaderValue('down', 0)).toBe(0.05);
  });

  it('reads its place in whole percent from the left or top', () => {
    expect(splitSpokenValue('down', 0.254)).toBe('25 percent from the left');
    expect(splitSpokenValue('across', 0.5)).toBe('50 percent from the top');
  });

  it('the ungraded side and the touch band follow the boundary', () => {
    const rect = { x: 10, y: 20, width: 200, height: 100 };
    expect(ungradedRect(rect, 'down', 0.25)).toEqual({ x: 10, y: 20, width: 50, height: 100 });
    expect(ungradedRect(rect, 'across', 0.25)).toEqual({ x: 10, y: 45, width: 200, height: 75 });
    expect(ungradedRect(rect, 'off', 0.25)).toBeNull();
    expect(splitBand(rect, 'down', 0.25)).toEqual({ x: 38, y: 20, width: 44, height: 100 });
    expect(splitBand(rect, 'across', 0.25)).toEqual({ x: 10, y: 23, width: 200, height: 44 });
  });

  it('reads back from storage safely', () => {
    expect(sanitizeLutSplit({ mode: 'down', at: 0.3 })).toEqual({ mode: 'down', at: 0.3 });
    expect(sanitizeLutSplit({ mode: 'diagonal', at: 'x' })).toEqual({ mode: 'off', at: 0.5 });
    expect(sanitizeLutSplit(undefined)).toEqual({ mode: 'off', at: 0.5 });
  });
});
