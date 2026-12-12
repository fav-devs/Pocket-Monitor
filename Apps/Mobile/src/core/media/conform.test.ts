import { describe, expect, it } from 'vitest';
import { conformTargets } from './conform';

describe('conformTargets', () => {
  it('offers the cinema rates below a 48p or 60p clip', () => {
    expect(conformTargets(60)).toEqual([30, 25, 24]);
    expect(conformTargets(50)).toEqual([30, 25, 24]);
    expect(conformTargets(48)).toEqual([30, 25, 24]);
  });

  it('also conforms a 100p or 120p clip to 50p and 60p timelines (OpenCine e9bd4d6a)', () => {
    expect(conformTargets(100)).toEqual([60, 50, 48, 30, 25, 24]);
    expect(conformTargets(120)).toEqual([60, 50, 48, 30, 25, 24]);
    expect(conformTargets(119.88)).toContain(60);
    expect(conformTargets(240)).toEqual([60, 50, 48, 30, 25, 24]);
  });

  it('only offers slower rates and nothing for real-time clips', () => {
    expect(conformTargets(30)).toEqual([]);
    expect(conformTargets(25)).toEqual([]);
    expect(conformTargets(undefined)).toEqual([]);
    expect(conformTargets(Number.NaN)).toEqual([]);
    expect(conformTargets(30.2)).toEqual([25, 24]);
  });
});
