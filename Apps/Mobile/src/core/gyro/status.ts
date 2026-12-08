/**
 * Gyro take status and the monitor's gyro pill. Pure.
 *
 * Ported from OpenCine `Sources/OpenCineGyro/{GyroTakeStatus,GyroPill}.swift` (Apache-2.0,
 * cb2c865); the shared vectors in `fixtures/` are upstream's.
 */
import { hasGapWarning, type GyroLogDescriptor, type GyroLogSummary } from './gcsv';

export type GyroTakeStatus =
  | { kind: 'recording' }
  | { kind: 'mountMoved'; offsetSeconds: number }
  | { kind: 'cutShort' }
  | { kind: 'smallGaps' }
  | { kind: 'notCalibrated' }
  | { kind: 'ready' };

/** Precedence: recording, mount move, short or missing take, sample health, calibration. */
export function resolveTakeStatus(descriptor: GyroLogDescriptor, summary: GyroLogSummary | null, active: boolean): GyroTakeStatus {
  if (active) return { kind: 'recording' };
  if (!summary) return { kind: 'cutShort' };
  if (summary.mountMovedOffset != null) return { kind: 'mountMoved', offsetSeconds: summary.mountMovedOffset };
  if (summary.termination !== 'normal' || descriptor.isPartial) return { kind: 'cutShort' };
  if (summary.isPartial || hasGapWarning(summary) || summary.rejectedSampleCount > 0) return { kind: 'smallGaps' };
  if (!descriptor.mountCalibration) return { kind: 'notCalibrated' };
  return { kind: 'ready' };
}

export type GyroPillKind = 'hidden' | 'offline' | 'armed' | 'recording' | 'saving' | 'gaps' | 'mountMoved' | 'error';

export interface GyroPillState {
  kind: GyroPillKind;
  /** "Stabilisation is still on in the camera" mark; never on a hidden pill. */
  stabilizationWarning: boolean;
}

export interface GyroPillFacts {
  enabled: boolean;
  failed: boolean;
  armed: boolean;
  motionRunning: boolean;
  hasFirstSample: boolean;
  activeTake: boolean;
  cameraRecording: boolean | null;
  gapWarning: boolean;
  mountMoved: boolean;
  stabilizationWarning: boolean;
}

/** First match wins: hidden, error, mount moved, gaps, recording, saving, armed, offline. */
export function resolveGyroPill(f: GyroPillFacts): GyroPillState {
  let kind: GyroPillKind;
  if (!f.enabled && !f.failed) kind = 'hidden';
  else if (f.failed) kind = 'error';
  else if (f.activeTake && f.mountMoved) kind = 'mountMoved';
  else if (f.activeTake && f.gapWarning) kind = 'gaps';
  else if (f.activeTake && f.cameraRecording === true) kind = 'recording';
  else if (f.activeTake) kind = 'saving';
  else if (f.armed && f.motionRunning && f.hasFirstSample) kind = 'armed';
  else kind = 'offline';
  return { kind, stabilizationWarning: kind === 'hidden' ? false : f.stabilizationWarning };
}
