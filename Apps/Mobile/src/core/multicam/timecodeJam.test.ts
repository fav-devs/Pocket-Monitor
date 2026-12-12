import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_JAM_REQUEST,
  JAM_SETTLE_MS,
  TIMECODE_JAM_MODES,
  TIMECODE_JAM_MODE_LABEL,
  TIMECODE_JAM_PRESETS,
  TimecodeJamRefusal,
  isJammed,
  jamRowStatus,
  jamSummary,
  jamTitle,
  jamValue,
  orderedOutcomes,
  outcomeLabel,
  parseStart,
  parseTimecode,
  readinessReason,
  runTimecodeJam,
  startLabel,
  timecodeLabel,
  timecodeRate,
  verifyJam,
  type CameraTimecode,
  type JamClock,
  type TimecodeJamMode,
  type TimecodeJamOutcome,
  type TimecodeJamReadiness,
  type TimecodeJamTarget,
} from './timecodeJam';

/** Upstream's vectors (OpenCine `Fixtures/multicam-timecode-jam.tsv`), read as upstream's tests do. */
const ROWS = readFileSync(path.join(__dirname, 'fixtures/multicam-timecode-jam.tsv'), 'utf8')
  .split('\n')
  .filter((l) => l && !l.startsWith('#'))
  .map((l) => l.split('\t'));
const rows = (kind: string) => ROWS.filter((r) => r[0] === kind);

const fields = (text: string): Record<string, string> =>
  Object.fromEntries(
    text.split(',').map((pair) => {
      const i = pair.indexOf('=');
      return i < 0 ? [pair, ''] : [pair.slice(0, i), pair.slice(i + 1)];
    }),
  );
const fps = (t: string | undefined) => (t && /^\d+$/.test(t) ? Number(t) : null);
const modeOf = (label: string) => TIMECODE_JAM_MODES.find((m) => TIMECODE_JAM_MODE_LABEL[m] === label)!;
const ZERO: CameraTimecode = { hours: 0, minutes: 0, seconds: 0, frames: 0 };
const flag = (t: string | undefined) => (t === 'yes' ? true : t === 'no' ? false : null);

function outcomeOf(text: string): TimecodeJamOutcome {
  const [kind, arg] = text.split(':');
  switch (kind) {
    case 'verified':
      return { kind: 'verified', written: ZERO, offsetFrames: Number(arg) };
    case 'skipped':
      return { kind: 'skipped', readiness: arg as TimecodeJamReadiness };
    case 'stored':
      return { kind: 'stored', written: ZERO };
    case 'written':
      return { kind: 'written', written: ZERO };
    case 'mismatch':
      return { kind: 'mismatch', expected: ZERO, observed: ZERO };
    default:
      return { kind: 'refused', message: TimecodeJamRefusal.generic };
  }
}

function short(o: TimecodeJamOutcome): string {
  switch (o.kind) {
    case 'verified':
      return `verified ${o.offsetFrames}`;
    case 'mismatch':
      return `mismatch ${timecodeLabel(o.expected)}`;
    case 'skipped':
      return `skipped ${o.readiness}`;
    default:
      return o.kind;
  }
}

/** A clock whose sleep waits for the test to advance it (upstream `ManualHostClock`). */
function manualClock() {
  let t = 0;
  const sleeps: { until: number; resolve: () => void }[] = [];
  let onSleep: (() => void) | null = null;
  const clock: JamClock = {
    now: () => t,
    sleep: (ms) =>
      new Promise<void>((resolve) => {
        sleeps.push({ until: t + ms, resolve });
        onSleep?.();
      }),
  };
  return {
    clock,
    sleepCount: () => sleeps.length,
    waitForSleep: () => new Promise<void>((r) => (sleeps.length ? r() : (onSleep = r))),
    advance(ms: number) {
      t += ms;
      sleeps.filter((s) => s.until <= t).forEach((s) => s.resolve());
    },
  };
}

/** `<name>:<readiness>[:<fps>:<ok or refuse>[:<running tc or none>:<stored>]]` */
class ScriptedTarget implements TimecodeJamTarget {
  name: string;
  readiness: TimecodeJamReadiness;
  framesPerSecond: number | null;
  refuses: boolean;
  running: CameraTimecode | null;
  stored: boolean | null;
  writes: { mode: TimecodeJamMode; origin: CameraTimecode }[] = [];
  readBacks = 0;
  constructor(
    public slot: number,
    script: string,
  ) {
    const p = script.split(':');
    this.name = p[0];
    this.readiness = p[1] as TimecodeJamReadiness;
    this.framesPerSecond = p.length > 2 ? fps(p[2]) : null;
    this.refuses = p.length > 3 && p[3] === 'refuse';
    if (p.length > 4 && p[4] !== 'none') {
      this.running = parseTimecode(p.slice(4, 8).join(':'));
      this.stored = flag(p[8]);
    } else {
      this.running = null;
      this.stored = flag(p[5]);
    }
  }
  prepare() {
    return { slot: this.slot, name: this.name, readiness: this.readiness, framesPerSecond: this.framesPerSecond };
  }
  async write(mode: TimecodeJamMode, origin: CameraTimecode) {
    this.writes.push({ mode, origin });
    if (this.refuses) throw new TimecodeJamRefusal('The camera refused the timecode.');
  }
  readBack() {
    this.readBacks += 1;
    return { running: this.running, stored: this.stored };
  }
}

describe('timecode jam (OpenCine TimecodeJam, fixture vectors)', () => {
  it('starts parse and label as the fixture says', () => {
    expect(rows('start').length).toBeGreaterThanOrEqual(10);
    for (const r of rows('start')) {
      const parsed = parseStart(r[1]);
      expect(parsed ? startLabel(parsed) : 'invalid', r.join(' ')).toBe(r[2]);
    }
    expect(TIMECODE_JAM_PRESETS.map(startLabel).join('|')).toBe(rows('presets')[0][2]);
    expect(TIMECODE_JAM_MODES.map((m) => TIMECODE_JAM_MODE_LABEL[m]).join('|')).toBe(rows('mode')[0][2]);
    expect(DEFAULT_JAM_REQUEST).toEqual({ mode: 'freeRun', start: { kind: 'currentTime' } });
  });

  it("each camera is written its rate's value", () => {
    expect(rows('value').length).toBeGreaterThanOrEqual(8);
    for (const r of rows('value')) {
      const start = parseStart(r[1])!;
      const input = fields(r[2]);
      expect(timecodeLabel(jamValue(start, fps(input.fps), Number(input.phone))), r.join(' ')).toBe(r[3]);
    }
  });

  it('read-backs verify as the fixture says', () => {
    expect(rows('verify').length).toBeGreaterThanOrEqual(12);
    for (const r of rows('verify')) {
      const input = fields(r[1]);
      const outcome = verifyJam({
        written: parseTimecode(input.written)!,
        mode: modeOf(input.mode),
        framesPerSecond: fps(input.fps),
        elapsedMs: Math.round(Number(input.elapsed) * 1000),
        observed: parseTimecode(input.observed),
        stored: flag(input.stored),
      });
      expect(short(outcome), r.join(' ')).toBe(r[2]);
    }
  });

  it('readiness and outcomes read as the fixture says', () => {
    for (const r of rows('readiness')) expect(readinessReason(r[1] as TimecodeJamReadiness) ?? '').toBe(r[2] ?? '');
    expect(rows('outcome').length).toBeGreaterThanOrEqual(10);
    for (const r of rows('outcome')) {
      const [kind, rest] = [r[1].split(',')[0], r[1].slice(r[1].indexOf(',') + 1)];
      const input = r[1].includes(',') ? fields(rest) : {};
      const outcome: TimecodeJamOutcome =
        kind === 'verified'
          ? { kind, written: ZERO, offsetFrames: Number(input.offset) }
          : kind === 'mismatch'
            ? { kind, expected: parseTimecode(input.expected)!, observed: parseTimecode(input.observed)! }
            : kind === 'stored' || kind === 'written'
              ? { kind, written: parseTimecode(input.written)! }
              : kind === 'refused'
                ? { kind, message: input.message }
                : { kind: 'skipped', readiness: input.readiness as TimecodeJamReadiness };
      expect(outcomeLabel(outcome), r.join(' ')).toBe(r[2]);
    }
  });

  it('summaries read as the fixture says', () => {
    expect(rows('summary').length).toBeGreaterThanOrEqual(7);
    for (const r of rows('summary')) {
      const outcomes = r[1] ? r[1].split('|').map(outcomeOf) : [];
      expect(jamSummary(outcomes), r.join(' ')).toBe(r[2]);
    }
  });

  it('jams run over scripted cameras as the fixture says', async () => {
    expect(rows('run').length).toBeGreaterThanOrEqual(4);
    for (const r of rows('run')) {
      const input = fields(r[1]);
      const request = { mode: modeOf(input.mode), start: parseStart(input.start)! };
      const targets = r[2].split('|').map((s, slot) => new ScriptedTarget(slot, s));
      const manual = manualClock();
      const run = runTimecodeJam(request, targets, manual.clock, () => Number(input.phone));
      if (targets.some((t) => t.readiness === 'ready' && !t.refuses)) {
        await manual.waitForSleep();
        manual.advance(JAM_SETTLE_MS);
      }
      const report = await run;
      expect(targets.map((t) => `${t.name}=${short(report.outcomes[t.slot])}`).join('|'), r.join(' ')).toBe(r[3]);
      expect(jamSummary(orderedOutcomes(report))).toBe(r[4]);
      for (const t of targets) {
        if (t.readiness !== 'ready') expect(t.writes).toEqual([]);
        else expect(t.writes.map((w) => w.mode)).toEqual([request.mode]);
      }
    }
  });

  it('writes every ready camera before it waits and reads back', async () => {
    const a = new ScriptedTarget(0, 'A:ready:24:ok:01:00:01:12:none');
    const b = new ScriptedTarget(1, 'B:ready:25:ok:01:00:01:12:none');
    const manual = manualClock();
    const run = runTimecodeJam({ mode: 'freeRun', start: parseStart('01:00:00:00')! }, [a, b], manual.clock, () => 0);
    await manual.waitForSleep();
    expect(a.writes).toHaveLength(1);
    expect(b.writes).toHaveLength(1);
    expect(a.readBacks + b.readBacks).toBe(0);
    manual.advance(JAM_SETTLE_MS);
    const report = await run;
    expect(a.readBacks).toBe(1);
    expect(b.readBacks).toBe(1);
    expect(report.cameras.map((c) => c.name)).toEqual(['A', 'B']);
    expect(orderedOutcomes(report).every(isJammed)).toBe(true);
  });
});

describe('timecode jam, this app', () => {
  it('an integration without a timecode write is skipped and says so', () => {
    expect(readinessReason('unsupported')).toBe("Can't set timecode");
    expect(outcomeLabel({ kind: 'skipped', readiness: 'unsupported' })).toBe("Skipped: can't set timecode");
    expect(jamSummary([{ kind: 'skipped', readiness: 'unsupported' }])).toBe('No camera was ready to jam.');
  });
  it('counts at 24, 25 or 30 for every rate of those families', () => {
    expect([23.976, 24, 48, 25, 50, 100, 29.97, 30, 60, 120].map(timecodeRate)).toEqual([24, 24, 24, 25, 25, 25, 30, 30, 30, 30]);
    expect(timecodeRate(0)).toBeNull();
    expect(timecodeRate(null)).toBeNull();
  });
  it('the panel titles and rows', () => {
    expect([jamTitle(0, false), jamTitle(1, false), jamTitle(3, false), jamTitle(3, true)]).toEqual(['No camera ready', 'Jam 1 camera', 'Jam 3 cameras', 'Jamming…']);
    const cam = { slot: 0, name: 'A', readiness: 'ready' as const, framesPerSecond: 25 };
    expect(jamRowStatus(cam, null)).toBe('Ready');
    expect(jamRowStatus({ ...cam, readiness: 'recording' }, null)).toBe('Recording');
    expect(jamRowStatus(cam, { request: DEFAULT_JAM_REQUEST, cameras: [cam], outcomes: { 0: { kind: 'verified', written: ZERO, offsetFrames: 0 } } })).toBe('Verified, on time');
  });
});
