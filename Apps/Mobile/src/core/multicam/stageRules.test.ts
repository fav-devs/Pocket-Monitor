import { describe, expect, it } from 'vitest';
import {
  AddressMemory,
  PATH_LOSS_LIMIT_MS,
  PathLossClock,
  QUALIFIED,
  admissionReasons,
  admissionText,
  djiMultiviewPolicy,
  hostHeldElsewhere,
  repairAllowed,
  type AdmissionRequest,
} from './index';

describe('djiMultiviewPolicy (OpenCine MulticamSupport.qualification)', () => {
  it('qualifies the bodies with a captured preview', () => {
    for (const model of ['osmo-pocket-3', 'osmo-pocket-4', 'osmo-pocket-4-pro', 'osmo-nano']) {
      expect(djiMultiviewPolicy.qualification({ model }, false)).toEqual(QUALIFIED);
      expect(djiMultiviewPolicy.hasPreview({ model })).toBe(true);
    }
  });
  it('a listed body without preview joins only experimentally', () => {
    expect(djiMultiviewPolicy.qualification({ model: 'osmo-action-6' }, false)).toEqual({ kind: 'refused', reason: 'unsupported-configuration' });
    expect(djiMultiviewPolicy.qualification({ model: 'osmo-action-6' }, true)).toEqual(QUALIFIED);
    expect(djiMultiviewPolicy.hasPreview({ model: 'osmo-action-6' })).toBe(false);
  });
  it('an unreported model is unknown, an unlisted one refused', () => {
    expect(djiMultiviewPolicy.qualification({ model: 'unknown' }, true)).toEqual({ kind: 'unknown' });
    expect(djiMultiviewPolicy.qualification({ model: 'mavic' }, true).kind).toBe('refused');
    expect(djiMultiviewPolicy.discoversByProbe).toBe(true);
    expect(djiMultiviewPolicy.hostKey(' 10.0.0.4 ')).toBe('10.0.0.4');
  });
});

const req = (id: string, network: string | null = 'Studio', decoders = 1): AdmissionRequest => ({ id, network, decoders });

describe('admissionReasons (OpenCine ResourceAdmission)', () => {
  it('admits a qualified camera within the budget', () => {
    expect(admissionReasons(req('c'), QUALIFIED, [req('a'), req('b')], { entries: 4, decoders: 4 })).toEqual([]);
  });
  it('unknown qualification blocks, a refusal carries its reason', () => {
    expect(admissionReasons(req('c'), { kind: 'unknown' }, [], { entries: 4 })).toEqual([{ kind: 'qualification-unknown' }]);
    const refused = admissionReasons(req('c'), { kind: 'refused', reason: 'unsupported-configuration' }, [], { entries: 4 });
    expect(admissionText(refused)).toBe('Multiview preview is not available for this camera model yet.');
  });
  it('counts entries, decoders and bandwidth, the candidate itself excluded from the others', () => {
    const four = [req('a'), req('b'), req('c'), req('d')];
    expect(admissionReasons(req('e'), QUALIFIED, four, { entries: 4 })).toEqual([{ kind: 'over-limit', limit: 4 }]);
    expect(admissionReasons(req('a'), QUALIFIED, four, { entries: 4 })).toEqual([]);
    expect(admissionText(admissionReasons(req('e'), QUALIFIED, four, { entries: 4 }))).toBe('Multiview shows up to four cameras.');
    expect(admissionReasons(req('c'), QUALIFIED, [req('a'), req('b')], { entries: null, decoders: 2 })).toEqual([{ kind: 'decoders', needed: 3, limit: 2 }]);
    expect(
      admissionReasons({ ...req('c'), bitsPerSecond: 8e6 }, QUALIFIED, [{ ...req('a'), bitsPerSecond: 8e6 }], { entries: null, bitsPerSecond: 12e6 }),
    ).toEqual([{ kind: 'bandwidth', needed: 16e6, limit: 12e6 }]);
  });
  it('one phone joins one Wi-Fi: a second network conflicts, a route without one never does', () => {
    expect(admissionReasons(req('c', 'Other'), QUALIFIED, [req('a', 'Studio')], { entries: 4 })).toEqual([{ kind: 'network-conflict', with: 'a' }]);
    expect(admissionReasons(req('c', null), QUALIFIED, [req('a', 'Studio')], { entries: 4 })).toEqual([]);
    expect(admissionReasons(req('c', 'Studio'), QUALIFIED, [req('a', null)], { entries: 4 })).toEqual([]);
  });
});

describe('stage monitor rules (OpenCine MultiviewCoordinator.monitorPreview)', () => {
  it('repairs only in the foreground, past the 3 s grace, not while closing or busy', () => {
    const ok = { active: true, sinceForegroundMs: Infinity, closing: false };
    expect(repairAllowed(ok)).toBe(true);
    expect(repairAllowed({ ...ok, active: false })).toBe(false);
    expect(repairAllowed({ ...ok, sinceForegroundMs: 3000 })).toBe(false);
    expect(repairAllowed({ ...ok, sinceForegroundMs: 3001 })).toBe(true);
    expect(repairAllowed({ ...ok, closing: true })).toBe(false);
    expect(repairAllowed({ ...ok, busy: true })).toBe(false);
    expect(repairAllowed({ ...ok, showsPicture: false })).toBe(false);
  });
  it('holds while the shared network is gone and gives up after 45 s', () => {
    const clock = new PathLossClock();
    expect(clock.observe(true, 0)).toBe('ready');
    expect(clock.observe(false, 1000)).toBe('holding');
    expect(clock.observe(false, 1000 + PATH_LOSS_LIMIT_MS)).toBe('holding');
    expect(clock.observe(false, 1001 + PATH_LOSS_LIMIT_MS)).toBe('lost');
    expect(clock.observe(null, 50_000)).toBe('ready');
    expect(clock.observe(false, 60_000)).toBe('holding');
  });
  it('offers a removed camera its address back only for the same camera, once', () => {
    const m = new AddressMemory();
    m.remember('a', '10.0.0.4');
    m.remember('b', undefined);
    expect(m.take('b')).toBeUndefined();
    expect(m.take('a')).toBe('10.0.0.4');
    expect(m.take('a')).toBeUndefined();
  });
  it('finds a host another member already holds', () => {
    const members = [
      { id: 'a', host: '10.0.0.4' },
      { id: 'b', host: undefined },
    ];
    expect(hostHeldElsewhere('10.0.0.4', 'b', members)).toBe(true);
    expect(hostHeldElsewhere('10.0.0.4', 'a', members)).toBe(false);
    expect(hostHeldElsewhere(' 10.0.0.4', 'b', members, djiMultiviewPolicy.hostKey)).toBe(true);
  });
});
