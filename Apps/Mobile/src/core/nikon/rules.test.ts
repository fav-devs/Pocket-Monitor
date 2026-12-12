/**
 * Upstream's shared vectors for the Nikon rules ported in OpenCine cb2c8653..09ac86b4: refusals,
 * record prohibition, exposure program / aperture / compensation / ISO drum, card slots,
 * timecode, focus stacking and open capture. Rows are the files upstream's Swift and Kotlin suites
 * read (Apache-2.0); a rule changed on one side fails here instead of drifting.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { bodyToken, fallbackOperations, GENERATION1_FALLBACK_OPERATIONS } from './bodies';
import { cardEntries, cardSlotLabel, cardSwitchTarget, movieRecordSlot, movieRecordSlotFromLabel } from './cardSlots';
import {
  autoIsoLabel,
  effectiveProgram,
  evLabelFromRaw,
  evLadder,
  evRawFromLabel,
  evRawFromStops,
  evStopsFromLabel,
  evUnavailability,
  isMovieApertureCameraOwned,
  isoMarks,
  isoOptions,
  isoUnavailability,
  ISO_HIGH_BASE,
  ISO_LOW_BASE,
  ISO_UNIFIED,
  programUnavailability,
  showsVideoModeReadout,
} from './exposure';
import { FocusStackRun, stackBlockedReason, stackOutcomeMessage, stackSettings, stackStepAfter, type StackAction, type StackOutcome } from './focusStack';
import { captureSkipMessage, openCaptureCompleteMessage, openCaptureCompletion, openCaptureRefusal, openCaptureStarted, parseOpenCaptureInfo, type OpenCaptureSort } from './openCapture';
import { recordBlocks, recordInterruption, startRefusal } from './recordProhibition';
import { isControlDialOwned, isDialOwned, nikonRefusal, NIKON_REMOTE_MODE_TEXT, type NikonDialControl } from './refusal';
import {
  canonicalOrigin,
  maxTimecodeFrame,
  originFromBytes,
  originPayload,
  timecodeLockedReason,
  TIMECODE_BASE,
  TIMECODE_OPTIONS,
  type TimecodeSetting,
} from './timecode';

const fixtureRows = (file: string) =>
  readFileSync(path.join(__dirname, 'fixtures', file), 'utf8')
    .split('\n')
    .filter((l) => l.trim() && !l.startsWith('#'))
    .map((l) => l.split('\t'));
const opt = (s: string | undefined) => (s === undefined || s === '-' || s === '' ? null : s);
const hex = (s: string) => parseInt(s.replace(/^0x/i, ''), 16);

describe('bodies', () => {
  it('matches the longest token and rewrites USB generation marks', () => {
    expect(bodyToken('Nikon Z 6_3')?.token).toBe('Z6III');
    expect(bodyToken('Z50_2')?.token).toBe('Z50II');
    expect(bodyToken('Z 5_2C')?.token).toBe('Z5IIC');
    expect(bodyToken('Z5IIC')?.token).toBe('Z5IIC');
    expect(bodyToken('Nikon Z fc')?.token).toBe('ZFC');
    expect(bodyToken('NIKON ZR')).toEqual({ token: 'ZR', generation: 3 });
    expect(bodyToken('Nikon DSC')).toBeNull();
    expect(bodyToken('Z 6_1234567')?.token).toBe('Z6');
  });
  it('gives an original Z 5 / 6 / 7 / 50 the gen-1 surface only without DeviceInfo', () => {
    expect(fallbackOperations(new Set(), 'Nikon Z 6')).toBe(GENERATION1_FALLBACK_OPERATIONS);
    expect(fallbackOperations(new Set(), 'Nikon ZR').size).toBe(0);
    expect(fallbackOperations(new Set([1]), 'Nikon Z 6').size).toBe(1);
  });
});

describe('control refusals (fixtures/nikon-control-refusals.tsv)', () => {
  const all = fixtureRows('nikon-control-refusals.tsv');
  it('reads every row the same', () => {
    let n = 0;
    for (const r of all) {
      const cam = opt(r[1]);
      if (r[0] === 'response') {
        expect(nikonRefusal(hex(r[1]), { controlLockEngaged: r[2] === 'true', dialOwned: r[3] === 'true' }), r.join(' ')).toBe(opt(r[4]));
      } else if (r[0] === 'dial') {
        expect(isDialOwned(hex(r[2]), cam), r.join(' ')).toBe(r[3] === 'true');
      } else if (r[0] === 'control') {
        expect(isControlDialOwned(r[2] as NikonDialControl, cam), r.join(' ')).toBe(r[3] === 'true');
      } else if (r[0] === 'remote') {
        expect(NIKON_REMOTE_MODE_TEXT[r[1] as keyof typeof NIKON_REMOTE_MODE_TEXT]).toBe(r[2]);
      } else continue;
      n++;
    }
    expect(n).toBe(all.length);
  });
});

describe('record prohibition (fixtures/nikon-record-prohibition.tsv)', () => {
  it('reads every row the same', () => {
    for (const r of fixtureRows('nikon-record-prohibition.tsv')) {
      const want = opt(r[3]) ? r[3].split(',') : [];
      if (r[0] === 'prohibition') expect(recordBlocks(hex(r[2]), r[1]), r.join(' ')).toEqual(want);
      else if (r[0] === 'start') expect(startRefusal(hex(r[2]), opt(r[3]) ? hex(r[3]) : null, r[1]), r.join(' ')).toEqual(r[4].split(','));
      else if (r[0] === 'interruption') expect(recordInterruption(opt(r[1]) ? Number(r[1]) : null)).toBe(r[2]);
    }
  });
});

describe('exposure program (fixtures/nikon-exposure-program.tsv)', () => {
  it('reads every row the same', () => {
    for (const r of fixtureRows('nikon-exposure-program.tsv')) {
      if (r[0] === 'effective') expect(effectiveProgram(opt(r[1]), opt(r[2]))).toBe(opt(r[3]));
      else if (r[0] === 'videoReadout') expect(showsVideoModeReadout(opt(r[1]))).toBe(r[2] === 'true');
      else if (r[0] === 'iso') expect(isoUnavailability(opt(r[1]), opt(r[2]), opt(r[3])), r.join(' ')).toBe(opt(r[4]));
      else if (r[0] === 'mode') expect(programUnavailability(r[1] === 'true')).toBe(opt(r[2]));
    }
  });
  it('greys the movie aperture where the camera sets it (fixtures/nikon-movie-aperture.tsv)', () => {
    for (const r of fixtureRows('nikon-movie-aperture.tsv')) expect(isMovieApertureCameraOwned(opt(r[0]), opt(r[1])), r.join(' ')).toBe(r[2] === 'true');
  });
});

describe('exposure compensation (fixtures/nikon-exposure-compensation.tsv)', () => {
  it('reads every row the same', () => {
    for (const r of fixtureRows('nikon-exposure-compensation.tsv')) {
      if (r[0] === 'raw') expect(evRawFromLabel(r[1]), r.join(' ')).toBe(opt(r[2]) == null ? null : Number(r[2]));
      else if (r[0] === 'label') expect(evLabelFromRaw(Number(r[1])), r.join(' ')).toBe(opt(r[2]));
      else if (r[0] === 'stops') {
        const f = evStopsFromLabel(r[1]);
        expect(f ? `${f.num}/${f.den}` : null, r.join(' ')).toBe(opt(r[2]));
      } else if (r[0] === 'ladder') {
        const [side, step] = r[1].split(',');
        const l = evLadder(opt(step) ? Number(step) : null, side === 'photo');
        expect(`${l.length}|${l[0]}|${l[l.length - 1]}`, r.join(' ')).toBe(r[2]);
      } else if (r[0] === 'unavailable') {
        const [p, u, iso] = r[1].split(',');
        expect(evUnavailability(opt(p), opt(u), opt(iso) == null ? null : iso === 'true'), r.join(' ')).toBe(opt(r[2]));
      }
    }
  });
  it('maps the app’s EV stops onto INT16 codes', () => {
    expect(evRawFromStops(1.7)).toBe(1666);
    expect(evRawFromStops(-1 / 3)).toBe(-333);
    expect(evRawFromStops(0.5)).toBe(500);
    expect(evRawFromStops(0.25)).toBeNull();
  });
});

describe('ISO drum (fixtures/nikon-iso-picker.tsv)', () => {
  const ladders: Record<string, string[]> = { unified: ISO_UNIFIED, low: ISO_LOW_BASE, high: ISO_HIGH_BASE };
  it('reads every row the same', () => {
    for (const r of fixtureRows('nikon-iso-picker.tsv')) {
      if (r[0] === 'options') {
        const want = ladders[r[4]] ?? r[4].split(',');
        expect(isoOptions(r[1], Number(r[2]), { advertised: opt(r[3])?.split(',') }), r.join(' ')).toEqual(want);
      } else if (r[0] === 'marks') {
        expect(isoMarks(r[1], Number(r[2]), opt(r[3])), r.join(' ')).toEqual(opt(r[4]) ? r[4].split(',') : []);
      }
    }
  });
  it('slots a live value in and labels Auto ISO', () => {
    expect(isoOptions('H.265 10-bit MOV', 0, { live: '720' }).slice(4, 8)).toEqual(['500', '640', '720', '800']);
    expect(autoIsoLabel(3200, true, 'H.265 10-bit MOV')).toBe('A3200');
    expect(autoIsoLabel(3200, true, 'R3D NE')).toBeNull();
  });
});

describe('card slots (fixtures/nikon-card-slots.tsv)', () => {
  it('reads every row the same', () => {
    for (const r of fixtureRows('nikon-card-slots.tsv')) {
      if (r[0] === 'raw') expect(movieRecordSlot(Number(r[1]))).toBe(opt(r[2]) == null ? null : Number(r[2]));
      else if (r[0] === 'label') {
        expect(movieRecordSlotFromLabel(r[1])).toBe(opt(r[2]) == null ? null : Number(r[2]));
        if (opt(r[2]) && r[1].startsWith('S')) expect(cardSlotLabel(Number(r[2]))).toBe(r[1]);
      } else if (r[0] === 'slots') {
        const cards = opt(r[1])
          ? r[1].split(',').map((c) => {
              const [slot, free] = c.split(':');
              return { slot: Number(slot), freeBytes: Number(free) };
            })
          : [];
        const active = opt(r[2]) == null ? null : Number(r[2]);
        const shown = cardEntries(cards, active).map((e) => `${e.slot}${e.active ? '*' : ''}:${e.free}`).join(' ');
        expect(shown || '-', r.join(' ')).toBe(r[5]);
        const target = cardSwitchTarget(cards, active, r[3] === '1', r[4] === '1');
        expect(target, r.join(' ')).toBe(opt(r[6]) == null ? null : Number(r[6]));
      }
    }
  });
});

describe('timecode (fixtures/nikon-timecode.tsv)', () => {
  it('reads every row the same', () => {
    for (const r of fixtureRows('nikon-timecode.tsv')) {
      if (r[0] === 'options') expect([...TIMECODE_OPTIONS[r[1] as TimecodeSetting]]).toEqual(r.slice(2));
      else if (r[0] === 'base') expect(TIMECODE_BASE[r[1] as TimecodeSetting]).toBe(r[2]);
      else if (r[0] === 'lock') expect(timecodeLockedReason({ recording: opt(r[2]) }, r[3] as TimecodeSetting, r[1] === '1') != null, r.join(' ')).toBe(r[4] === '1');
      else if (r[0] === 'maxFrame') expect(maxTimecodeFrame(Number(r[1]))).toBe(opt(r[2]) == null ? null : Number(r[2]));
      else if (r[0] === 'origin') expect(canonicalOrigin(r[1]), r.join(' ')).toBe(opt(r[2]));
    }
  });
  it('round-trips the origin array', () => {
    const p = originPayload('10:20:30:12')!;
    expect([...p]).toEqual([5, 0, 0, 0, 1, 10, 20, 30, 12]);
    expect(originFromBytes(p)).toBe('10:20:30:12');
    expect(originFromBytes(originPayload('Current time')!)).toBe('Current time');
  });
});

const stackAction = (a: StackAction | null): string => {
  if (!a) return '-';
  if (a.kind === 'shoot') return `shoot:${a.frame}`;
  if (a.kind === 'drive') return `drive:${a.towardNear ? 'near' : 'infinity'}:${a.pulses}`;
  if (a.kind === 'pause') return 'pause';
  const o = a.outcome;
  const kind = o.kind === 'failed' ? o.reason : o.kind;
  return `done:${kind}:${o.frames}`;
};

describe('focus stack (fixtures/nikon-focus-stack.tsv)', () => {
  it('reads every row the same', () => {
    for (const r of fixtureRows('nikon-focus-stack.tsv')) {
      if (r[0] === 'default') {
        const s = stackSettings();
        expect([s.frames, s.step, s.direction === 'infinity' ? 'Infinity' : 'Near']).toEqual([Number(r[1]), Number(r[2]), r[3]]);
      } else if (r[0] === 'frames') expect(stackSettings(Number(r[1])).frames).toBe(Number(r[2]));
      else if (r[0] === 'step') {
        const s = stackSettings(5, Number(r[1]));
        expect([s.step, s.step * 10]).toEqual([Number(r[2]), Number(r[3])]);
      } else if (r[0] === 'stepBy') expect(stackStepAfter(Number(r[1]), Number(r[2]))).toBe(Number(r[3]));
      else if (r[0] === 'block') expect(stackBlockedReason(r[1] === '1', opt(r[2]))).toBe(opt(r[3]));
      else if (r[0] === 'message') {
        const frames = Number(r[2]);
        const o: StackOutcome =
          r[1] === 'completed' || r[1] === 'limit' || r[1] === 'cancelled'
            ? { kind: r[1], frames }
            : { kind: 'failed', frames, reason: r[1] as 'release' | 'lens' | 'step' };
        expect(stackOutcomeMessage(o)).toBe(r[3]);
      } else if (r[0] === 'run') {
        const run = new FocusStackRun(stackSettings(Number(r[2]), Number(r[3]), r[4] === 'Near' ? 'near' : 'infinity'));
        const out = r[5].split(' ').map((e) => {
          switch (e) {
            case 'start': return stackAction(run.start());
            case 'shot': return stackAction(run.shotEnded(true));
            case 'shotFailed': return stackAction(run.shotEnded(false));
            case 'moved': return stackAction(run.driveEnded('moved'));
            case 'limit': return stackAction(run.driveEnded('reachedLimit'));
            case 'tooSmall': return stackAction(run.driveEnded('stepTooSmall'));
            case 'refused': return stackAction(run.driveEnded('refused'));
            case 'paused': return stackAction(run.pauseEnded());
            case 'cancel': run.cancel(); return '-';
            default: throw new Error(e);
          }
        });
        expect(out.join(' '), r[1]).toBe(r[6]);
      }
    }
  });
});

describe('open capture (fixtures/nikon-open-capture.tsv)', () => {
  it('reads every row the same', () => {
    for (const r of fixtureRows('nikon-open-capture.tsv')) {
      const sort = r[1] as OpenCaptureSort;
      if (r[0] === 'info') {
        const bytes = Uint8Array.from(r[1].match(/../g)!.map((h) => parseInt(h, 16)));
        const info = parseOpenCaptureInfo(bytes);
        expect(info ? [info.condition, info.shots, info.seconds] : ['-', 0, 0], r.join(' ')).toEqual([r[2], Number(r[3]), Number(r[4])]);
      } else if (r[0] === 'started') expect(openCaptureStarted(sort, [Number(r[2]), Number(r[3])])).toBe(r[4]);
      else if (r[0] === 'complete') {
        const c = openCaptureCompletion([Number(r[2]), hex(r[3])]);
        expect(c.startedOnCamera).toBe(r[4] === '1');
        expect(openCaptureCompleteMessage(sort, c.endFactor)).toBe(r[5]);
      } else if (r[0] === 'refusal') expect(openCaptureRefusal(sort, hex(r[2]))).toBe(r[3]);
      else if (r[0] === 'skip') expect(captureSkipMessage(Number(r[1]))).toBe(r[2]);
    }
  });
});
