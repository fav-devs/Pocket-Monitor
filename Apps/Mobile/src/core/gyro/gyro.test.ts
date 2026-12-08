/**
 * Vectors from OpenCine `Tests/OpenCineGyroTests` (GyroTakeStatusTests, GyroPillTests,
 * GyroLogTests, GyroCameraGravityTests) and the shared `Fixtures/gyro-*-vectors.tsv`
 * (Apache-2.0, cb2c865).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  angleBetween,
  cameraDown,
  gcsvHeader,
  gcsvRow,
  GyroGcsvRecovery,
  gyroFilename,
  resolveGyroPill,
  resolveTakeStatus,
  type GyroLogDescriptor,
  type GyroLogSummary,
  type GyroLogTermination,
} from './index';

function rows(name: string): string[][] {
  const text = readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
  return text
    .split('\n')
    .filter((l) => l.length > 0)
    .map((l) => l.split('\t'));
}

const bool = (s: string) => {
  if (s !== 'true' && s !== 'false') throw new Error(`bad bool ${s}`);
  return s === 'true';
};
const opt = (s: string) => (s === '-' ? null : Number(s));

function descriptor(over: Partial<GyroLogDescriptor> = {}): GyroLogDescriptor {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    cameraLabel: 'Test camera',
    writer: 'ExampleApp',
    startDate: 0,
    filename: 'x.gcsv',
    approximateStartOffset: 2,
    isPartial: false,
    mountPreset: 'unconfigured',
    ...over,
  };
}

describe('gyro take status', () => {
  it('resolves every shared vector', () => {
    const [head, ...data] = rows('gyro-take-status-vectors.tsv');
    expect(head).toEqual(['active', 'hasSummary', 'termination', 'descriptorPartial', 'summaryPartial', 'largestGapMs', 'rejected', 'calibrated', 'mountMovedOffset', 'expected']);
    expect(data.length).toBeGreaterThanOrEqual(14);
    const labels = new Set<string>();
    for (const f of data) {
      const calibrated = bool(f[7]);
      const d = descriptor({ isPartial: bool(f[3]), mountPreset: calibrated ? 'unconfigured' : 'rearDown', mountCalibration: calibrated ? { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] } : null });
      let summary: GyroLogSummary | null = null;
      if (bool(f[1])) {
        summary = {
          descriptor: d,
          sampleCount: 100,
          duration: 1,
          measuredRate: 100,
          largestGap: (opt(f[5]) ?? 0) / 1000,
          rejectedSampleCount: opt(f[6]) ?? 0,
          termination: f[2] as GyroLogTermination,
          isPartial: bool(f[4]),
          approximateStartOffset: 2,
          mountMovedOffset: opt(f[8]),
        };
      }
      const r = resolveTakeStatus(d, summary, bool(f[0]));
      const label = r.kind === 'mountMoved' ? `mountMoved:${r.offsetSeconds}` : r.kind;
      expect(label, f.join(' ')).toBe(f[9].startsWith('mountMoved:') ? `mountMoved:${Number(f[9].slice(11))}` : f[9]);
      labels.add(f[9].split(':')[0]);
    }
    for (const k of ['recording', 'cutShort', 'smallGaps', 'notCalibrated', 'ready', 'mountMoved']) expect(labels.has(k)).toBe(true);
  });
});

describe('gyro pill', () => {
  it('resolves every shared vector', () => {
    const [head, ...data] = rows('gyro-pill-vectors.tsv');
    expect(head[10]).toBe('kind');
    expect(data.length).toBeGreaterThan(5);
    for (const f of data) {
      const state = resolveGyroPill({
        enabled: bool(f[0]),
        failed: bool(f[1]),
        armed: bool(f[2]),
        motionRunning: bool(f[3]),
        hasFirstSample: bool(f[4]),
        activeTake: bool(f[5]),
        cameraRecording: f[6] === '-' ? null : bool(f[6]),
        gapWarning: bool(f[7]),
        mountMoved: bool(f[8]),
        stabilizationWarning: bool(f[9]),
      });
      expect(state, f.join(' ')).toEqual({ kind: f[10], stabilizationWarning: bool(f[11]) });
    }
  });
});

describe('GCSV', () => {
  it('declares unverified axes and writes radians and microseconds', () => {
    const header = gcsvHeader(descriptor());
    expect(header.startsWith('GYROFLOW IMU LOG\nversion,1.3\n')).toBe(true);
    expect(header).toContain('\nid,ExampleApp\n');
    expect(header).toContain('orientation,XYZ\norientation_status,unverified\n');
    expect(header).toContain('tscale,0.000001\ngscale,1\nt,gx,gy,gz\n');
    expect(gcsvRow({ timestamp: 42.01, x: 1.25, y: -2.5, z: 3.75 }, 42)).toBe('10000,1.250000000,-2.500000000,3.750000000\n');
    expect(() => gcsvRow({ timestamp: Number.NaN, x: 0, y: 0, z: 0 }, 42)).toThrow();
    expect(gcsvHeader(descriptor({ cameraLabel: 'Camera,\nA' }))).toContain('camera,Camera  A\n');
    expect(gcsvHeader(descriptor({ mountPreset: 'rearDown' }))).toContain('orientation,YxZ\norientation_status,operator_selected\n');
  });

  it('names files safely', () => {
    const name = gyroFilename('Example App!', 0, '00000000-0000-4000-8000-00000000000a');
    expect(name).toBe('ExampleApp-19700101T000000Z-00000000-0000-4000-8000-00000000000A.gcsv');
    expect(gyroFilename('***', 0, 'x').startsWith('Gyro-')).toBe(true);
  });

  const enc = (s: string) => new TextEncoder().encode(s);

  it('recovers only complete monotonic rows across chunk boundaries', () => {
    const d = descriptor();
    const valid = enc(gcsvHeader(d) + '0,1,2,3\n10000,1,2,3\n');
    const r = new GyroGcsvRecovery();
    for (const b of [...valid, ...enc('20000,1,2')]) r.accept([b]);
    const s = r.finish(d);
    expect(r.validByteCount).toBe(valid.length);
    expect(s.sampleCount).toBe(2);
    expect(s.measuredRate).toBe(100);
    expect(s.isPartial).toBe(true);
    expect(s.termination).toBe('recovered');
  });

  it.each(['10000,1,2,3\n', '20000,nan,2,3\n', '20000,1,2\n'])('stops at the first invalid row %j', (row) => {
    const d = descriptor();
    const valid = enc(gcsvHeader(d) + '0,1,2,3\n10000,1,2,3\n');
    const r = new GyroGcsvRecovery();
    r.accept([...valid, ...enc(row + '30000,1,2,3\n')]);
    expect(r.validByteCount).toBe(valid.length);
    const s = r.finish(d);
    expect(s.sampleCount).toBe(2);
    expect(s.rejectedSampleCount).toBe(1);
  });

  it('rejects headers with wrong units', () => {
    const r = new GyroGcsvRecovery();
    expect(() => r.accept(enc(gcsvHeader(descriptor()).replace('gscale,1', 'gscale,0.001')))).toThrow();
  });

  it.each([[[255, 10]], [new Array(4097).fill(49)]])('bounds damaged rows and counts the rejection', (row) => {
    const d = descriptor();
    const valid = enc(gcsvHeader(d) + '0,1,2,3\n');
    const r = new GyroGcsvRecovery();
    r.accept([...valid, ...row]);
    const s = r.finish(d);
    expect(r.validByteCount).toBe(valid.length);
    expect(s.sampleCount).toBe(1);
    expect(s.rejectedSampleCount).toBe(1);
  });
});

describe('camera gravity', () => {
  it('knows the camera directions', () => {
    const level = cameraDown(0, 0)!;
    expect(level.x).toBeCloseTo(-1, 12);
    expect(Math.abs(level.y)).toBeLessThan(1e-12);
    expect(cameraDown(30, 0)!.y).toBeGreaterThan(0);
    expect(cameraDown(-30, 0)!.y).toBeLessThan(0);
    expect(cameraDown(0, 30)!.z).toBeGreaterThan(0);
    expect(cameraDown(0, -30)!.z).toBeLessThan(0);
  });

  it('recovers physical down from compound inclinations', () => {
    const g = cameraDown(-45, 30)!;
    expect(Math.abs(g.x + Math.sqrt(3 / 7))).toBeLessThan(1e-12);
    expect(Math.abs(g.y + Math.sqrt(3 / 7))).toBeLessThan(1e-12);
    expect(Math.abs(g.z - 1 / Math.sqrt(7))).toBeLessThan(1e-12);
  });

  it('round-trips projected angles in both hemispheres', () => {
    for (const x of [-2, 2])
      for (const y of [-1, 1])
        for (const z of [-3, 3]) {
          const actual = cameraDown((Math.atan2(y, -x) * 180) / Math.PI, (Math.atan2(z, -x) * 180) / Math.PI)!;
          expect(angleBetween(actual, { x, y, z })).toBeLessThan(1e-10);
        }
  });

  it('handles poles and rejects ambiguity', () => {
    expect(angleBetween(cameraDown(90, 0)!, { x: 0, y: 1, z: 0 })).toBeLessThan(1e-7);
    expect(angleBetween(cameraDown(0, 90)!, { x: 0, y: 0, z: 1 })).toBeLessThan(1e-7);
    expect(cameraDown(90, 90)).toBeNull();
    expect(cameraDown(-90, 90)).toBeNull();
    expect(cameraDown(30, 120)).toBeNull();
    expect(cameraDown(Number.NaN, 0)).toBeNull();
    expect(cameraDown(0, Number.POSITIVE_INFINITY)).toBeNull();
  });
});
