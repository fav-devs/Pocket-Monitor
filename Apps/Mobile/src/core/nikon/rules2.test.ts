/**
 * The rest of the Nikon rules ported from OpenCine cb2c8653..09ac86b4: interval sequences (shared
 * vectors), movie AF, focus punch and power zoom, lens line, Picture Control names, recording
 * formats, the version 1.0 live-view header, live-view entry and pacing, focus pull and rack,
 * connect failures, the capability scan and media rules.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCapabilityScan, renderCapabilityScan } from './capabilityScan';
import { classifyConnectFailure, connectFailureHeadline } from './connectFailure';
import { parsePropertyDescriptor, descriptorNumbers } from './descriptor';
import { FocusPullPlan, FocusPullRun, resolvePullRoute, type PullAction } from './focusPull';
import { isPowerZoomLens, powerZoomParams, punchLabel, punchLadder, punchStepLabel, needsPunchExitBeforeRecording } from './focusPunch';
import { FocusRackDrive, FocusRackRegistry } from './focusRack';
import {
  clipSeconds,
  clockDuration,
  clockText,
  estimatedSeconds,
  intervalBlockedReason,
  intervalOutcomeMessage,
  intervalSettings,
  intervalSettingsFromSpec,
  intervalSpec,
  intervalSummary,
  IntervalRun,
  plannedFrames,
  setIntervalField,
  shutterLabelSeconds,
  stepIntervalField,
  type IntervalAction,
  type IntervalField,
} from './intervalSequence';
import { lensDiffers, lensLine, EMPTY_LENS } from './lens';
import { compressionFallback, EventPollCadence, liveViewBias, liveViewGate, liveViewProhibitionMessage, liveViewReadiness } from './liveViewEntry';
import { isZoomEnlarged, parseLiveViewHeader, zoomedFocus, zoomedWholePoint } from './liveView';
import { deletionCaptureCount, deletionFileCount, isRawVideoMaster, listsAsCard } from './media';
import { MOVIE_AF_OPTIONS, MOVIE_AF_BASE, movieAfLabel, movieAfWrite, tapNeedsAfDrive, TOUCH_FOCUS_STYLES } from './movieAutofocus';
import { displayPictureControl, moviePictureControlLabel, numberedPictureControl, parsePictureControlNames, pictureControlCode } from './pictureControl';
import { PtpOp, PtpResponse } from './ptp';
import { fileTypeLabel, isRawFileType, pixelSizeLabel, rateLabel, resolutionClass, screenSize } from './recordingFormat';

const fixtureRows = (file: string) =>
  readFileSync(path.join(__dirname, 'fixtures', file), 'utf8')
    .split('\n')
    .filter((l) => l.trim() && !l.startsWith('#'))
    .map((l) => l.split('\t'));
const opt = (s: string | undefined) => (s === undefined || s === '-' || s === '' ? null : s);

describe('interval sequence (fixtures/nikon-interval-sequence.tsv)', () => {
  const act = (a: IntervalAction | null) => {
    if (!a) return '-';
    if (a.kind === 'expose') return `expose:${a.frame}${a.open != null ? `:${a.open}` : ''}`;
    if (a.kind === 'wait') return `wait:${Math.round(a.until * 1000) / 1000}`;
    if (a.kind === 'close') return 'close';
    if (a.kind === 'paused') return 'paused';
    return `done:${a.outcome.reason}:${a.outcome.frames}:${a.outcome.failedReleases}`;
  };
  const play = (spec: string, events: string) => {
    const run = new IntervalRun(intervalSettingsFromSpec(spec));
    const out = events.split(' ').map((e) => {
      const [name, at] = e.split('@');
      const t = Number(at);
      switch (name) {
        case 'start': return act(run.start(t));
        case 'done': return act(run.exposureEnded(true, t));
        case 'fail': return act(run.exposureEnded(false, t));
        case 'waited': return act(run.waitEnded(t));
        case 'pause': return act(run.pause(t));
        case 'resume': return act(run.resume(t));
        case 'stop': return act(run.stop());
        default: throw new Error(name);
      }
    });
    return { run, out };
  };
  it('reads every row the same', () => {
    let rows = 0;
    for (const r of fixtureRows('nikon-interval-sequence.tsv')) {
      rows++;
      const where = r.join(' | ');
      switch (r[0]) {
        case 'default':
          expect(intervalSpec(intervalSettings())).toBe(r[1]);
          break;
        case 'clamp':
          expect(setIntervalField(intervalSettings(), r[1] as IntervalField, Number(r[2]))[r[1] as IntervalField], where).toBe(Number(r[3]));
          break;
        case 'stepBy': {
          const s = setIntervalField(intervalSettings(), r[1] as IntervalField, Number(r[2]));
          expect(stepIntervalField(s, r[1] as IntervalField, Number(r[3]))[r[1] as IntervalField], where).toBe(Number(r[4]));
          break;
        }
        case 'duration':
          expect(clockDuration(Number(r[1])), where).toBe(r[2]);
          break;
        case 'clock':
          expect(clockText(Number(r[1])), where).toBe(r[2]);
          break;
        case 'exposure':
          expect(shutterLabelSeconds(r[1]), where).toBe(opt(r[2]) == null ? null : Number(r[2]));
          break;
        case 'estimate': {
          const s = intervalSettingsFromSpec(r[1]);
          const cam = opt(r[2]) == null ? null : Number(r[2]);
          const frames = plannedFrames(s, cam);
          const secs = estimatedSeconds(s, cam);
          const clip = clipSeconds(s, cam);
          expect(frames == null ? '-' : String(frames), where).toBe(r[3]);
          expect(secs == null ? '-' : clockDuration(secs), where).toBe(r[4]);
          expect(clip == null ? '-' : clockDuration(clip), where).toBe(r[5]);
          break;
        }
        case 'summary':
          expect(intervalSummary(intervalSettingsFromSpec(r[1])), where).toBe(r[2]);
          break;
        case 'block':
          expect(intervalBlockedReason(intervalSettings({ shutter: r[4] as 'camera' }), r[1] === '1', opt(r[2]), r[3] === '1'), where).toBe(opt(r[5]));
          break;
        case 'message':
          expect(intervalOutcomeMessage({ reason: r[1] as 'completed', frames: Number(r[2]), failedReleases: Number(r[3]) })).toBe(r[4]);
          break;
        case 'run':
          expect(play(r[2], r[3]).out.join(' '), r[1]).toBe(r[4]);
          break;
        case 'status':
          expect(play(r[1], r[2]).run.statusLabel(Number(r[3])), where).toBe(r[4]);
          break;
        case 'overlay':
          expect(play(r[1], r[2]).run.overlayLabel(Number(r[3]), r[4] === '1', r[5] === '1') ?? '-', where).toBe(r[6]);
          break;
        default:
          throw new Error(`unknown row ${r[0]}`);
      }
    }
    expect(rows).toBe(130);
  });
});

describe('movie AF and touch style (fixtures/nikon-picker-ladders.tsv)', () => {
  const rows = fixtureRows('nikon-picker-ladders.tsv');
  const ladder = (k: string) => rows.find((r) => r[0] === 'ladder' && r[1] === k)!.slice(2);
  const base = (k: string) => rows.find((r) => r[0] === 'base' && r[1] === k)![2];
  it('matches the shared ladders and bases', () => {
    expect([...MOVIE_AF_OPTIONS.speed]).toEqual(ladder('focus.afSpeed'));
    expect([...MOVIE_AF_OPTIONS.apply]).toEqual(ladder('focus.afSpeedApply'));
    expect([...MOVIE_AF_OPTIONS.tracking]).toEqual(ladder('focus.afTracking'));
    expect([...TOUCH_FOCUS_STYLES]).toEqual(ladder('focus.touchStyle'));
    expect(MOVIE_AF_BASE.speed).toBe(base('focus.afSpeed'));
    expect(MOVIE_AF_BASE.apply).toBe(base('focus.afSpeedApply'));
    expect(MOVIE_AF_BASE.tracking).toBe(base('focus.afTracking'));
  });
  it('writes and reads single bytes', () => {
    expect([...movieAfWrite('speed', '-3')!]).toEqual([0xfd]);
    expect(movieAfWrite('speed', '3')).toBeNull();
    expect(movieAfLabel('speed', 0xfd)).toBe('-3');
    expect(movieAfLabel('apply', 1)).toBe('REC only');
    expect(movieAfWrite('tracking', '8')).toBeNull();
  });
  it('decides when a tap also drives AF', () => {
    expect(tapNeedsAfDrive('AF-S', false)).toBe(true);
    expect(tapNeedsAfDrive('AF-F', false)).toBe(false);
    expect(tapNeedsAfDrive('AF-C', true)).toBe(true);
    expect(tapNeedsAfDrive('AF-C', true, 'Cinematic')).toBe(false);
    expect(tapNeedsAfDrive('AF-F', false, 'Instant')).toBe(true);
    expect(tapNeedsAfDrive('MF', true, 'Instant')).toBe(false);
    expect(tapNeedsAfDrive(null, false)).toBe(false);
  });
});

describe('focus punch, power zoom', () => {
  it('builds a ladder from the descriptor', () => {
    const l = punchLadder([0, 1600, 1200, 800, 320, 99]);
    expect(l.map(punchStepLabel)).toEqual(['Off', '100%', '200%', '400%']);
    expect(l[1].zoomArea).toBe(1600);
    expect(punchLadder([99])).toEqual([]);
    expect(punchLabel(640)).toBe('200%');
    expect(punchLabel(777)).toBe('On');
    expect(needsPunchExitBeforeRecording('Off', false)).toBe(false);
    expect(needsPunchExitBeforeRecording('200%', false)).toBe(true);
  });
  it('drives power zoom', () => {
    expect(isPowerZoomLens(0x100n)).toBe(true);
    expect(isPowerZoomLens(0)).toBe(false);
    expect(powerZoomParams('tele', 3)).toEqual([1, 2, 8]);
    expect(powerZoomParams(null, 9)).toEqual([0, 1, 10]);
  });
  it('maps the magnified picture', () => {
    const w = { wholeWidth: 6000, wholeHeight: 4000, width: 1500, height: 1000, centerX: 3000, centerY: 2000 };
    expect(isZoomEnlarged(w)).toBe(true);
    const f = zoomedFocus(w, { coordinateWidth: 6000, coordinateHeight: 4000, focusResult: 'focused', subjectDetectionActive: true, trackingAFActive: false, selectedBoxIndex: 1, boxes: [{ centerX: 100, centerY: 100, width: 50, height: 50 }, { centerX: 3000, centerY: 2000, width: 100, height: 100 }] });
    expect(f.boxes).toEqual([{ centerX: 750, centerY: 500, width: 100, height: 100 }]);
    expect(f.selectedBoxIndex).toBe(0);
    expect(zoomedWholePoint(w, 750, 500)).toEqual({ x: 3000, y: 2000 });
  });
});

describe('lens line', () => {
  const zoom = { ...EMPTY_LENS, focalMinX100: 2400, focalMaxX100: 12000, apertureMinX100: 400, apertureMaxX100: 400, focalLengthX100: 3500, lensId: 7, cpuLensMounted: true };
  it('names the lens with its focal length', () => {
    expect(lensLine(zoom)).toBe('24-120mm f/4 · 35mm');
    expect(lensLine({ ...zoom, apertureMaxX100: 630 })).toBe('24-120mm f/4-6.3 · 35mm');
    expect(lensLine({ ...zoom, focalMinX100: 5000, focalMaxX100: 5000, apertureMinX100: 180, apertureMaxX100: 180 })).toBe('50mm f/1.8');
    expect(lensLine({ ...zoom, cpuLensMounted: false })).toBe('No CPU lens');
    expect(lensLine(EMPTY_LENS)).toBeNull();
  });
  it('treats a different lens ID as a swap', () => {
    expect(lensDiffers(zoom, { ...zoom, focalLengthX100: 7000 })).toBe(false);
    expect(lensDiffers(zoom, { ...zoom, lensId: 8 })).toBe(true);
    expect(lensDiffers(zoom, { ...zoom, lensId: null })).toBe(false);
    expect(lensDiffers(zoom, { ...zoom, focalMaxX100: 7000 })).toBe(true);
  });
});

describe('picture control names', () => {
  const element = (item: number, name: string) => {
    const ds = new Uint8Array(36);
    ds[0] = 1;
    for (let i = 0; i < name.length; i++) ds[2 + i] = name.charCodeAt(i);
    const e = new Uint8Array(4 + 72);
    e[0] = 76;
    e[2] = item & 0xff;
    e[3] = item >> 8;
    e.set(ds, 4 + 36);
    return e;
  };
  it('reads custom slot names and numbers collisions', () => {
    const parts = [element(201, 'FILM'), element(202, 'Standard'), element(5, 'X')];
    const list = new Uint8Array(4 + parts.reduce((n, p) => n + p.length, 0));
    list[0] = parts.length;
    let o = 4;
    for (const p of parts) {
      list.set(p, o);
      o += p.length;
    }
    const names = parsePictureControlNames(list)!;
    expect([...names]).toEqual([[201, 'FILM'], [202, 'Standard']]);
    expect(displayPictureControl('Custom 1', names)).toBe('FILM');
    expect(displayPictureControl('Custom 2', names)).toBe('Standard (Custom 2)');
    expect(numberedPictureControl('FILM', names)).toBe('Custom 1');
    expect(moviePictureControlLabel(100)).toBe('Same as photo');
    expect(pictureControlCode('Flat')).toBe(7);
  });
});

describe('recording format', () => {
  it('reads slow motion and exact sizes', () => {
    const raw = (w: number, h: number, fps: number, special = 0, sup = 0) => (BigInt(w) << 48n) | (BigInt(h) << 32n) | (BigInt(fps) << 16n) | (BigInt(special) << 8n) | BigInt(sup);
    const s = screenSize(raw(1920, 1080, 30, 1, 40));
    expect(rateLabel(s)).toBe('30p ×4');
    expect(pixelSizeLabel(screenSize(raw(3840, 2160, 60)))).toBe('3840×2160');
    expect(resolutionClass(6048, 3402)).toBe('6K');
    expect(fileTypeLabel(0x010a00)).toBe('H.265 10-bit MOV');
    expect(isRawFileType(0x020c02)).toBe(true);
    expect(isRawFileType(0x010a00)).toBe(false);
  });
});

describe('live view header, version 1.0 and remaining time', () => {
  it('reads a version 1.0 512-byte header at its own offsets', () => {
    const b = new Array(512).fill(0);
    b[1] = 1;
    b[392] = 1;
    b[384] = 0; b[385] = 0x0f; b[386] = 0x42; b[387] = 0x40; // 1,000,000 ms
    b[395] = 1; b[396] = 10;
    b[403] = 2;
    const h = parseLiveViewHeader([...b, 0xff, 0xd8, 0xff, 0]);
    expect(h.isRecording).toBe(true);
    expect(h.remainingRecordMs).toBe(1_000_000);
    expect(h.timecode?.hour).toBe(10);
    expect(h.rotation).toBe('portraitGripDown');
  });
  it('reads remaining time only while recording and below the cap', () => {
    const b = new Array(1024).fill(0);
    b[816] = 0x00; b[817] = 0x72; b[818] = 0x70; b[819] = 0xe0; // 7,500,000
    expect(parseLiveViewHeader(b).remainingRecordMs).toBeNull();
    b[828] = 1;
    expect(parseLiveViewHeader(b).remainingRecordMs).toBe(7_500_000);
    b[819] = 0xe1;
    expect(parseLiveViewHeader(b).remainingRecordMs).toBeNull();
  });
});

describe('live view entry and pacing', () => {
  it('gates on the prohibition and readiness', () => {
    expect(liveViewGate(null, 0)).toBe('start');
    expect(liveViewGate(1 << 15, 3)).toBe('wait');
    expect(liveViewGate(1 << 15, 40)).toBe('refuse');
    expect(liveViewGate((1 << 15) | (1 << 8), 0)).toBe('refuse');
    expect(liveViewProhibitionMessage((1 << 2) | (1 << 17))).toMatch(/too warm/);
    expect(liveViewProhibitionMessage(1 << 30)).toBe('The camera does not allow live view in its current state.');
    expect(liveViewReadiness(PtpResponse.deviceBusy)).toBe('keepPolling');
    expect(liveViewReadiness(PtpResponse.accessDenied)).toBe('refused');
  });
  it('tunes per transport', () => {
    expect(liveViewBias('accessPoint')).toBe('latency');
    expect(liveViewBias('usb')).toBe('detail');
    expect(liveViewBias('network')).toBe('balanced');
    expect(compressionFallback(3)).toBe(2);
    expect(compressionFallback(2)).toBeNull();
  });
  it('paces event polls by the poll round trip', () => {
    const c = new EventPollCadence(66);
    const polls = Array.from({ length: 8 }, (_, i) => c.frameDelivered(i * 66));
    expect(polls.filter(Boolean)).toHaveLength(2);
    c.pollCompleted(200);
    expect(c.stride).toBe(20);
  });
});

describe('focus pull', () => {
  const at = (a: PullAction) => (a.kind === 'moveArea' ? `move:${a.index}:${a.drive}` : a.kind === 'finished' ? `done:${a.outcome.kind}` : a.kind === 'setFocusMode' || a.kind === 'restoreFocusMode' ? `${a.kind}:${a.mode}` : a.kind);
  it('resolves the route', () => {
    expect(resolvePullRoute(null, false)).toEqual({ kind: 'unavailable', reason: 'Focus mode not read yet.' });
    expect(resolvePullRoute('MF', false).kind).toBe('unavailable');
    expect(resolvePullRoute('AF-S', true)).toEqual({ kind: 'drivePerPoint' });
    expect(resolvePullRoute('AF-S', false)).toEqual({ kind: 'continuous', restoresAFS: true });
  });
  it('runs SEQ from AF-S through AF-F and back', () => {
    const plan = new FocusPullPlan();
    plan.add(0.2, 0.5);
    plan.setNewHold(1);
    plan.add(0.8, 0.5);
    const run = FocusPullRun.create(plan.marks, resolvePullRoute('AF-S', false), 'sequence')!;
    const seen: string[] = [at(run.next(0, 'AF-S'))];
    run.handle({ kind: 'commandSucceeded' }, 0.1);
    seen.push(at(run.next(0.1, 'AF-F')));
    run.handle({ kind: 'commandSucceeded' }, 0.2);
    run.handle({ kind: 'frame', driving: true }, 0.3);
    run.handle({ kind: 'frame', driving: false }, 0.4);
    seen.push(at(run.next(1, 'AF-F')), at(run.next(2.5, 'AF-F')));
    run.handle({ kind: 'commandSucceeded' }, 2.6);
    run.handle({ kind: 'frame', driving: false }, 3.1);
    seen.push(at(run.next(3.2, 'AF-F')));
    run.handle({ kind: 'commandSucceeded' }, 3.3);
    seen.push(at(run.next(3.4, 'AF-S')));
    expect(seen).toEqual(['setFocusMode:AF-F', 'move:0:false', 'wait', 'move:1:false', 'restoreFocusMode:AF-S', 'done:completed']);
  });
  it('waits for the operator in PULL and keeps at most six marks', () => {
    const plan = new FocusPullPlan();
    for (let i = 0; i < 8; i++) plan.add(i / 8, 0.5);
    expect(plan.marks).toHaveLength(6);
    const run = FocusPullRun.create(plan.marks, { kind: 'drivePerPoint' }, 'pull')!;
    expect(at(run.next(0, 'AF-S'))).toBe('move:0:true');
    run.handle({ kind: 'afResult', landed: false }, 0.5);
    expect(at(run.next(10, 'AF-S'))).toBe('wait');
    run.handle({ kind: 'nextMark' }, 10);
    expect(at(run.next(10, 'AF-S'))).toBe('move:1:true');
    run.handle({ kind: 'cancel' }, 10.1);
    run.handle({ kind: 'commandSucceeded' }, 10.2);
    expect(at(run.next(10.3, 'AF-S'))).toBe('done:cancelled');
    expect(run.missed).toEqual([0]);
  });
});

describe('focus rack', () => {
  it('drives one chunk and confirms a cancel', () => {
    const d = new FocusRackDrive();
    expect(d.next(false).kind).toBe('activate');
    d.received(PtpResponse.ok);
    expect(d.next(false).kind).toBe('poll');
    d.received(PtpResponse.deviceBusy);
    expect(d.next(false)).toEqual({ kind: 'wait', ms: 20 });
    expect(d.next(true).kind).toBe('cancel');
    d.received(PtpResponse.ok);
    expect(d.next(false).kind).toBe('poll');
    d.received(PtpResponse.ok);
    expect(d.next(false)).toEqual({ kind: 'finished', outcome: 'cancelledReady' });
  });
  it('reads the end of travel', () => {
    const d = new FocusRackDrive();
    d.next(false);
    d.received(PtpResponse.ok);
    d.next(false);
    d.received(PtpResponse.mfDriveStepEnd);
    expect(d.next(false)).toEqual({ kind: 'finished', outcome: 'endOfTravel' });
  });
  it('lets only the newest run drive', () => {
    const r = new FocusRackRegistry();
    expect(r.prepare(1)).toBe(true);
    const first = r.receipt(1)!;
    expect(r.prepare(1)).toBe(false);
    expect(r.prepare(2)).toBe(true);
    expect(first.value).toBe(true);
    expect(r.receipt(1)).toBeNull();
    r.requestStop(2);
    expect(r.receipt(2)!.value).toBe(true);
  });
});

describe('connect failures', () => {
  it('heads the failure with its cause', () => {
    expect(connectFailureHeadline(classifyConnectFailure({ code: 'initFailed', initReason: 'rejectedInitiator', message: '' }))).toBe('The camera refused the pairing');
    expect(connectFailureHeadline(classifyConnectFailure({ code: 'initFailed', initReason: 'busy', message: '' }))).toBe('Camera in use');
    expect(connectFailureHeadline(classifyConnectFailure({ code: 'timeout', message: 'No Init_Command_Ack' }))).toBe("The camera didn't answer");
    expect(connectFailureHeadline(classifyConnectFailure({ code: 'closed', message: 'x' }))).toBe('The camera stopped responding');
    expect(connectFailureHeadline(classifyConnectFailure({ message: 'connect ECONNREFUSED 192.168.1.1' }))).toBe('Camera not found');
    expect(connectFailureHeadline('connectionClosed', true)).toBe('The camera dropped off USB');
    expect(connectFailureHeadline('other')).toBe("Couldn't connect");
  });
});

describe('descriptors and the capability scan', () => {
  const desc = (code: number, type: number, values: number[], width: number) => {
    const b: number[] = [code & 0xff, code >> 8, type, 0, 1];
    const v = (n: number) => Array.from({ length: width }, (_, i) => (n >> (8 * i)) & 0xff);
    b.push(...v(0), ...v(values[0]), 2, values.length, 0);
    for (const n of values) b.push(...v(n));
    return Uint8Array.from(b);
  };
  it('parses an enumeration', () => {
    const d = parsePropertyDescriptor(desc(0xd1bd, 4, [0, 1600, 800], 2))!;
    expect(d.property).toBe(0xd1bd);
    expect(d.settable).toBe(true);
    expect(descriptorNumbers(d)).toEqual([0, 1600, 800]);
  });
  it('scans read-only and renders the report', async () => {
    const info = (() => {
      const s = (t: string) => [t.length + 1, ...[...t, '\0'].flatMap((c) => [c.charCodeAt(0), 0])];
      const arr16 = (xs: number[]) => [xs.length, 0, 0, 0, ...xs.flatMap((x) => [x & 0xff, x >> 8])];
      return Uint8Array.from([100, 0, 0x0a, 0, 0, 0, 100, 0, 0, 0, 0, ...arr16([0x1001, 0x1014]), ...arr16([]), ...arr16([0xd1bd]), ...arr16([]), ...arr16([]), ...s('Nikon'), ...s('ZR'), ...s('1.0'), ...s('X')]);
    })();
    const ops: number[] = [];
    const report = await runCapabilityScan(
      async (op) => {
        ops.push(op);
        if (op === PtpOp.getDeviceInfo) return { responseCode: PtpResponse.ok, data: info };
        return { responseCode: PtpResponse.ok, data: desc(0xd1bd, 4, [0, 1600], 2) };
      },
      { recording: false },
    );
    expect(ops).toEqual([PtpOp.getDeviceInfo, PtpOp.getDevicePropDesc]);
    const text = renderCapabilityScan(report);
    expect(text.split('\n')[0]).toBe('Pocket Monitor Nikon capability scan v1');
    expect(text).toContain('model=ZR');
    expect(text).toContain('0xD1BD u16 rw enum[2]{0x0,0x640} cur=0x0');
    expect((await runCapabilityScan(async () => ({ responseCode: 0, data: new Uint8Array() }), { recording: true })).stop).toBe('recording');
  });
});

describe('media', () => {
  it('lists RAW masters as cards that cannot play, unless a proxy stands in', () => {
    expect(isRawVideoMaster('DSC_0001.NEV')).toBe(true);
    expect(isRawVideoMaster('A001.R3D')).toBe(true);
    expect(listsAsCard('DSC_0001.NEV', ['DSC_0001.NEV'])).toBe(true);
    expect(listsAsCard('DSC_0001.NEV', ['DSC_0001.NEV', 'DSC_0001.MP4'])).toBe(false);
    expect(deletionCaptureCount({ targets: 5, pairs: 1, masters: 1, backups: 0 })).toBe(3);
    expect(deletionFileCount({ targets: 5, pairs: 1, masters: 1, backups: 0 })).toBe(5);
  });
});
