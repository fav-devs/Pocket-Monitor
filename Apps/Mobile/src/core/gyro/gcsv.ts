/**
 * Gyroflow GCSV 1.3 logs of the phone's own gyroscope, for a phone rigidly mounted on a camera.
 * Pure: storage, the IMU and camera sync stay with the platform.
 *
 * Ported from OpenCine `Sources/OpenCineGyro/{GyroGCSV,GyroLog,GyroMountPreset}.swift`
 * (Apache-2.0, cb2c865).
 */

/** Fixed phone mounts, screen parallel to the camera's back, viewed from behind the camera. */
export type GyroMountPreset =
  | 'unconfigured'
  | 'rearDown'
  | 'rearLeft'
  | 'rearRight'
  | 'rearUp'
  | 'frontDown'
  | 'frontLeft'
  | 'frontRight'
  | 'frontUp';

/** Raw-axis lookup for Gyroflow's camera-up, -left, -backward basis (lower case negates). */
export const GYRO_MOUNT_ORIENTATION: Record<GyroMountPreset, string> = {
  unconfigured: 'XYZ',
  rearRight: 'XYZ',
  rearDown: 'YxZ',
  rearLeft: 'xyZ',
  rearUp: 'yXZ',
  frontDown: 'YXz',
  frontLeft: 'Xyz',
  frontRight: 'xYz',
  frontUp: 'yxz',
};

/** Radians per second in fixed device axes, on the sensor clock (seconds). */
export interface GyroSample {
  timestamp: number;
  x: number;
  y: number;
  z: number;
}

/** A verified phone-to-camera rotation (row-major 3x3), frozen at REC start. */
export interface GyroMountCalibration {
  rotation: readonly number[];
}

export type GyroLogTermination =
  | 'normal'
  | 'interrupted'
  | 'disconnected'
  | 'backgrounded'
  | 'disabled'
  | 'sensorStalled'
  | 'bufferOverflow'
  | 'writeFailure'
  | 'recovered';

export interface GyroLogDescriptor {
  id: string;
  cameraLabel: string;
  writer?: string | null;
  startDate: number;
  filename: string;
  approximateStartOffset: number;
  isPartial: boolean;
  mountPreset?: GyroMountPreset | null;
  mountCalibration?: GyroMountCalibration | null;
}

export interface GyroLogSummary {
  descriptor: GyroLogDescriptor;
  sampleCount: number;
  duration: number;
  measuredRate: number;
  largestGap: number;
  rejectedSampleCount: number;
  termination: GyroLogTermination;
  isPartial: boolean;
  approximateStartOffset: number;
  mountMovedOffset?: number | null;
}

export class GyroGcsvError extends Error {
  constructor(readonly code: 'invalidSample' | 'invalidHeader') {
    super(code === 'invalidSample' ? 'The gyro sample has invalid values or timing.' : 'The partial gyro log has an invalid header.');
    this.name = 'GyroGcsvError';
  }
}

export const mountOf = (d: GyroLogDescriptor): GyroMountPreset => d.mountPreset ?? 'unconfigured';
/** Calibrated rows are already in camera axes; manual rows keep their remap. */
export const orientationOf = (d: GyroLogDescriptor) => (d.mountCalibration ? 'XYZ' : GYRO_MOUNT_ORIENTATION[mountOf(d)]);

/** Only ASCII letters and digits, so the name is safe in a filename and a CSV field. */
export function sanitizedAppName(name: string): string {
  const s = name.replace(/[^A-Za-z0-9]/g, '');
  return s || 'Gyro';
}

export function gyroFilename(appName: string, startDate: number, id: string): string {
  const iso = new Date(startDate).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  return `${sanitizedAppName(appName)}-${iso}-${id.toUpperCase()}.gcsv`;
}

export function gcsvHeader(d: GyroLogDescriptor): string {
  const camera = d.cameraLabel.replace(/[,\n\r]/g, ' ');
  const status = d.mountCalibration ? 'calibrated' : mountOf(d) === 'unconfigured' ? 'unverified' : 'operator_selected';
  return [
    'GYROFLOW IMU LOG',
    'version,1.3',
    `id,${d.writer ?? 'Gyro'}`,
    `orientation,${orientationOf(d)}`,
    `orientation_status,${status}`,
    `mount_preset,${mountOf(d)}`,
    `camera,${camera}`,
    `session_uuid,${d.id.toUpperCase()}`,
    'requested_sample_rate,100',
    'tscale,0.000001',
    'gscale,1',
    't,gx,gy,gz',
    '',
  ].join('\n');
}

function applyCalibration(c: GyroMountCalibration, s: GyroSample): GyroSample {
  const r = c.rotation;
  return {
    timestamp: s.timestamp,
    x: r[0] * s.x + r[1] * s.y + r[2] * s.z,
    y: r[3] * s.x + r[4] * s.y + r[5] * s.z,
    z: r[6] * s.x + r[7] * s.y + r[8] * s.z,
  };
}

/** One row relative to a fixed sensor-clock origin, applying a frozen calibration once. */
export function gcsvRow(sample: GyroSample, origin: number, calibration?: GyroMountCalibration | null): string {
  const s = calibration ? applyCalibration(calibration, sample) : sample;
  const micros = Math.round((s.timestamp - origin) * 1_000_000);
  const finite = [s.timestamp, s.x, s.y, s.z, origin, micros].every(Number.isFinite);
  if (!finite || micros < 0 || micros >= Number.MAX_SAFE_INTEGER) throw new GyroGcsvError('invalidSample');
  return `${micros},${s.x.toFixed(9)},${s.y.toFixed(9)},${s.z.toFixed(9)}\n`;
}

export const exceedsGapLimit = (interval: number) => Math.round(interval * 1_000_000) > 50_000;

export const hasGapWarning = (s: GyroLogSummary) => exceedsGapLimit(s.largestGap);

export class GyroStatistics {
  count = 0;
  first: number | null = null;
  last: number | null = null;
  largestGap = 0;
  rejected = 0;

  accept(timestamp: number) {
    if (this.last != null) this.largestGap = Math.max(this.largestGap, timestamp - this.last);
    if (this.first == null) this.first = timestamp;
    this.last = timestamp;
    this.count++;
  }

  summary(descriptor: GyroLogDescriptor, reason: GyroLogTermination, incompleteCoverage = false, origin = 0, mountMovedOffset: number | null = null): GyroLogSummary {
    const duration = Math.max(0, (this.last ?? 0) - (this.first ?? 0));
    const firstOffset = Math.round(((this.first ?? origin) - origin) * 1_000_000) / 1_000_000;
    return {
      descriptor,
      sampleCount: this.count,
      duration,
      measuredRate: this.count > 1 && duration > 0 ? (this.count - 1) / duration : 0,
      largestGap: this.largestGap,
      rejectedSampleCount: this.rejected,
      termination: reason,
      isPartial: descriptor.isPartial || reason !== 'normal' || this.rejected > 0 || incompleteCoverage || exceedsGapLimit(this.largestGap),
      approximateStartOffset: descriptor.approximateStartOffset - firstOffset,
      mountMovedOffset,
    };
  }
}

const ORIENTATIONS = new Set(Object.values(GYRO_MOUNT_ORIENTATION));

/** Validates an abandoned partial log chunk by chunk without keeping its contents. */
export class GyroGcsvRecovery {
  /** Valid prefix through the last complete line: truncate the source to this. */
  validByteCount = 0;
  private byteCount = 0;
  private line: number[] = [];
  private headerLines = 0;
  private hasTimeScale = false;
  private hasGyroScale = false;
  private orientation: string | null = null;
  private headerComplete = false;
  private halted = false;
  private stats = new GyroStatistics();

  /** A damaged data row ends the retained prefix; a damaged header throws. */
  accept(chunk: ArrayLike<number>) {
    if (this.halted) return;
    for (let i = 0; i < chunk.length; i++) {
      const byte = chunk[i];
      this.byteCount++;
      if (byte === 10) {
        this.acceptLine();
        this.line = [];
        if (this.halted) return;
        this.validByteCount = this.byteCount;
      } else {
        this.line.push(byte);
        if (this.line.length > 4096) {
          if (!this.headerComplete) throw new GyroGcsvError('invalidHeader');
          this.rejectRow();
          return;
        }
      }
    }
  }

  /** An unterminated final line is excluded. */
  finish(descriptor: GyroLogDescriptor, mountMovedOffset: number | null = null): GyroLogSummary {
    if (!this.headerComplete || this.orientation !== orientationOf(descriptor)) throw new GyroGcsvError('invalidHeader');
    return this.stats.summary(descriptor, 'recovered', false, 0, mountMovedOffset);
  }

  private acceptLine() {
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(this.line));
    } catch {
      if (!this.headerComplete) throw new GyroGcsvError('invalidHeader');
      this.rejectRow();
      return;
    }
    if (!this.headerComplete) {
      this.acceptHeader(text);
      return;
    }
    const fields = text.split(',');
    const numeric = (f: string) => f.trim() !== '' && Number.isFinite(Number(f));
    if (fields.length !== 4 || !/^\d+$/.test(fields[0]) || !fields.slice(1).every(numeric)) {
      this.rejectRow();
      return;
    }
    const t = Number(fields[0]) / 1_000_000;
    if (this.stats.last != null && !(t > this.stats.last)) {
      this.rejectRow();
      return;
    }
    this.stats.accept(t);
  }

  private acceptHeader(text: string) {
    const n = this.headerLines++;
    if (n >= 32) throw new GyroGcsvError('invalidHeader');
    if (n === 0) {
      if (text !== 'GYROFLOW IMU LOG') throw new GyroGcsvError('invalidHeader');
    } else if (n === 1) {
      if (text !== 'version,1.3') throw new GyroGcsvError('invalidHeader');
    } else if (text === 't,gx,gy,gz') {
      if (!this.hasTimeScale || !this.hasGyroScale || this.orientation == null) throw new GyroGcsvError('invalidHeader');
      this.headerComplete = true;
    } else if (text.startsWith('orientation,')) {
      const value = text.slice('orientation,'.length);
      if (!ORIENTATIONS.has(value) || this.orientation != null) throw new GyroGcsvError('invalidHeader');
      this.orientation = value;
    } else if (text.startsWith('tscale,')) {
      if (text !== 'tscale,0.000001' || this.hasTimeScale) throw new GyroGcsvError('invalidHeader');
      this.hasTimeScale = true;
    } else if (text.startsWith('gscale,')) {
      if (text !== 'gscale,1' || this.hasGyroScale) throw new GyroGcsvError('invalidHeader');
      this.hasGyroScale = true;
    } else if (!text.includes(',')) throw new GyroGcsvError('invalidHeader');
  }

  private rejectRow() {
    this.stats.rejected++;
    this.halted = true;
  }
}
