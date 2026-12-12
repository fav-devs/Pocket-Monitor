import { describe, expect, it } from 'vitest';
import { recordingTimeLabel, remainingRecordLabel } from './recordingTime';

/** OpenCine `ce74f569` `Fixtures/recording-time.tsv`; under an hour in Pocket Monitor's `47m`. */
const VECTORS: [number | null, boolean, string | null][] = [
  [0, true, '~0m'],
  [47, true, '~47m'],
  [47, false, '47m'],
  [59, false, '59m'],
  [60, false, '1h00m'],
  [85, false, '1h25m'],
  [85, true, '~1h25m'],
  [125, false, '2h05m'],
  [605, true, '~10h05m'],
  [-1, false, null],
  [null, true, null],
];

describe('recordingTimeLabel', () => {
  it.each(VECTORS)('%s min (estimated %s) reads %s', (minutes, estimated, label) => {
    expect(recordingTimeLabel(minutes, estimated)).toBe(label);
  });

  it('reads the status seconds in whole minutes', () => {
    expect(remainingRecordLabel(85 * 60 + 59)).toBe('1h25m');
    expect(remainingRecordLabel(59)).toBe('0m');
    expect(remainingRecordLabel(-1)).toBeNull();
  });
});
