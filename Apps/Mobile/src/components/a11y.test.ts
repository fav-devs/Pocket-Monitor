import { describe, expect, it } from 'vitest';
import { MIN_TARGET, accessibleStep, hitSlopFor, joinLabel, withKeyHint } from './a11y';

describe('joinLabel', () => {
  it('joins parts with a pause', () => {
    expect(joinLabel('Resolution', '4K · 30')).toBe('Resolution, 4K · 30');
  });

  it('drops blanks, nulls and false', () => {
    expect(joinLabel('Clip', null, undefined, false, '', '  ', 'favorite')).toBe('Clip, favorite');
  });

  it('keeps numbers, including zero', () => {
    expect(joinLabel('Battery', 0, 'percent')).toBe('Battery, 0, percent');
  });

  it('is empty with nothing to say', () => {
    expect(joinLabel()).toBe('');
    expect(joinLabel(null, '')).toBe('');
  });
});

describe('withKeyHint', () => {
  it('adds the key only with a hardware keyboard', () => {
    expect(withKeyHint('Hand view', 'y', true)).toBe('Hand view (Y)');
    expect(withKeyHint('Hand view', 'y', false)).toBe('Hand view');
  });

  it('ignores a missing key', () => {
    expect(withKeyHint('Gestures', null, true)).toBe('Gestures');
    expect(withKeyHint('Gestures', ' ', true)).toBe('Gestures');
  });
});

describe('hitSlopFor', () => {
  it('grows a small visual to the minimum target on both axes', () => {
    expect(hitSlopFor(30)).toEqual({ top: 7, bottom: 7, left: 7, right: 7 });
    expect(hitSlopFor(20, 28)).toEqual({ top: 8, bottom: 8, left: 12, right: 12 });
  });

  it('leaves a big enough visual alone', () => {
    expect(hitSlopFor(MIN_TARGET)).toBeUndefined();
    expect(hitSlopFor(60, 50)).toBeUndefined();
  });

  it('grows only the short axis', () => {
    expect(hitSlopFor(120, 26)).toEqual({ top: 9, bottom: 9, left: 0, right: 0 });
  });

  it('rounds odd gaps up so the target is never short', () => {
    const s = hitSlopFor(31)!;
    expect(31 + s.left + s.right).toBeGreaterThanOrEqual(MIN_TARGET);
  });
});

describe('accessibleStep', () => {
  it('moves one step on a coarse slider', () => {
    expect(accessibleStep(5, 1, 0, 10, 1)).toBe(6);
    expect(accessibleStep(5, -1, 0, 10, 1)).toBe(4);
  });

  it('moves a twentieth of the range on a fine slider, in whole steps', () => {
    expect(accessibleStep(50, 1, 0, 100, 1)).toBe(55);
    expect(accessibleStep(0.5, -1, 0, 1, 0.01)).toBe(0.45);
  });

  it('clamps at the ends', () => {
    expect(accessibleStep(9.5, 1, 0, 10, 1)).toBe(10);
    expect(accessibleStep(0, -1, 0, 10, 1)).toBe(0);
  });

  it('works on ranges that go both ways', () => {
    expect(accessibleStep(0, -1, -2, 2, 0.1)).toBe(-0.2);
  });

  it('copes with a zero step and an empty range', () => {
    expect(accessibleStep(0.5, 1, 0, 1, 0)).toBe(0.55);
    expect(accessibleStep(3, 1, 3, 3, 1)).toBe(3);
  });
});
