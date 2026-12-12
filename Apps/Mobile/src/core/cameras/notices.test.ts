import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isAnnouncedBlock,
  isTransientRefusal,
  noticeSeverity,
  noticeTone,
  primaryRecordBlock,
  recordBlockNotice,
  recordInterruptionNotice,
  refusalNotice,
  toggledValue,
  unavailabilityNotice,
  type ControlRefusal,
  type ControlUnavailability,
  type RecordBlock,
  type RecordInterruption,
} from './notices';

const rows = (file: string) =>
  readFileSync(path.join(__dirname, 'fixtures', file), 'utf8')
    .split('\n')
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => l.split('\t'));

describe('control notices (fixtures/control-notices.tsv)', () => {
  it('reads every refusal and greyed-tile row the same', () => {
    const all = rows('control-notices.tsv');
    expect(all.length).toBe(14);
    for (const [kind, c, setting, notice, transient] of all) {
      if (kind === 'refusal') {
        expect(refusalNotice(c as ControlRefusal, setting)).toBe(notice);
        expect(isTransientRefusal(c as ControlRefusal)).toBe(transient === 'true');
      } else {
        expect(unavailabilityNotice(c as ControlUnavailability, setting)).toBe(notice);
      }
    }
  });
});

describe('record notices (fixtures/record-notices.tsv)', () => {
  it('names blocks, interruptions and severities', () => {
    for (const [kind, c, a, b] of rows('record-notices.tsv')) {
      if (kind === 'block') {
        expect(recordBlockNotice(c as RecordBlock)).toBe(a);
        expect(isAnnouncedBlock(c as RecordBlock)).toBe(b === 'true');
      } else if (kind === 'interruption') {
        expect(recordInterruptionNotice(c as RecordInterruption)).toBe(a);
      } else if (kind === 'severity') {
        expect(noticeSeverity(c)).toBe(a);
      }
    }
  });

  it('names the most actionable reason first and colours notices', () => {
    expect(primaryRecordBlock(['stillWriting', 'cardFull', 'noCard'])).toBe('noCard');
    expect(primaryRecordBlock([])).toBeNull();
    expect(noticeTone('Not recording: The card is full.')).toBe('error');
    expect(noticeTone('ISO: Camera busy. Try again in a moment.')).toBe('warning');
    expect(noticeTone('ISO set to 800.')).toBe('info');
  });
});

describe('toggled value (CaptureLadder.toggledValue)', () => {
  it('toggles only a known unlocked two-value setting', () => {
    expect(toggledValue('OFF', ['OFF', 'ON'])).toBe('ON');
    expect(toggledValue('ON', ['OFF', 'ON'])).toBe('OFF');
    expect(toggledValue(null, ['OFF', 'ON'])).toBeNull();
    expect(toggledValue('AUTO', ['OFF', 'ON'])).toBeNull();
    expect(toggledValue('OFF', ['OFF', 'ON', 'SPORT'])).toBeNull();
    expect(toggledValue('OFF', ['OFF', 'ON'], true)).toBeNull();
  });
});
