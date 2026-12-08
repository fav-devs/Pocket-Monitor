/**
 * PTP datasets: DeviceInfo, StorageInfo, events, and the Nikon `GetEvent` list. Pure.
 *
 * Ported from OpenCine `Sources/OpenCineNikon/PTPDeviceInfo.swift`, `PTPEvent.swift`,
 * `PTPOperation.swift` (`PTPStorageInfo`, `PTPStorageIDs`), `ZCameraCapabilityProfile.swift`
 * (`ZCameraOperationPolicy`) (Apache-2.0, cb2c865).
 */
import { u16le, u32le } from '../bytes';
import { PtpEventCode, PtpOp } from './ptp';

export class PtpDatasetError extends Error {
  constructor(message = 'Camera dataset was shorter than expected') {
    super(message);
    this.name = 'PtpDatasetError';
  }
}

class Reader {
  offset = 0;
  constructor(private readonly b: ArrayLike<number>) {}
  skip(n: number) {
    if (this.offset + n > this.b.length) throw new PtpDatasetError();
    this.offset += n;
  }
  u8(): number {
    if (this.offset >= this.b.length) throw new PtpDatasetError();
    return this.b[this.offset++];
  }
  u32(): number {
    if (this.offset + 4 > this.b.length) throw new PtpDatasetError();
    const v = u32le(this.b, this.offset);
    this.offset += 4;
    return v;
  }
  u16Array(): number[] {
    const count = this.u32();
    if (this.offset + count * 2 > this.b.length) throw new PtpDatasetError();
    const out: number[] = [];
    for (let i = 0; i < count; i++, this.offset += 2) out.push(u16le(this.b, this.offset));
    return out;
  }
  skipU16Array() {
    const count = this.u32();
    this.skip(count * 2);
  }
  /** PTP string: UINT8 code-unit count (with the NUL), then UTF-16LE units. */
  string(): string {
    const count = this.u8();
    if (count === 0) return '';
    if (this.offset + count * 2 > this.b.length) throw new PtpDatasetError();
    const units: number[] = [];
    for (let i = 0; i < count; i++, this.offset += 2) units.push(u16le(this.b, this.offset));
    if (units[units.length - 1] === 0) units.pop();
    return String.fromCharCode(...units);
  }
}

export interface PtpDeviceInfo {
  manufacturer: string;
  model: string;
  deviceVersion: string;
  serialNumber: string;
  operationsSupported: Set<number>;
  propertiesSupported: Set<number>;
}

export function parseDeviceInfo(data: ArrayLike<number>): PtpDeviceInfo {
  const r = new Reader(data);
  r.skip(2); // StandardVersion
  r.skip(4); // VendorExtensionID
  r.skip(2); // VendorExtensionVersion
  r.string(); // VendorExtensionDesc
  r.skip(2); // FunctionalMode
  const operationsSupported = new Set(r.u16Array());
  r.skipU16Array(); // EventsSupported
  const propertiesSupported = new Set(r.u16Array());
  r.skipU16Array(); // CaptureFormats
  r.skipU16Array(); // ImageFormats
  return {
    manufacturer: r.string(),
    model: r.string(),
    deviceVersion: r.string(),
    serialNumber: r.string(),
    operationsSupported,
    propertiesSupported,
  };
}

/** A camera-assigned name wins; else "Nikon <model>" (upstream `CameraDisplayNamePolicy`). */
export function cameraDisplayName(cameraName: string | null | undefined, manufacturer: string, model: string, fallback = 'Nikon camera'): string {
  const name = (cameraName ?? '').trim();
  if (name && name.toLowerCase() !== 'ptp-ip camera') return name;
  let maker = manufacturer.trim();
  if (['nikon corporation', 'nikon corp.', 'nikon corp'].includes(maker.toLowerCase())) maker = 'Nikon';
  const m = model.trim();
  if (m) {
    if (!maker) return m;
    return m.toLowerCase().includes(maker.toLowerCase()) ? m : `${maker} ${m}`;
  }
  if (maker) return maker;
  return fallback.trim() || 'Camera';
}

/**
 * Which operations a body advertises (upstream `ZCameraOperationPolicy`). An empty list is
 * "unknown" and answers yes to the gen-3 paths, as upstream does.
 */
export class NikonOperationPolicy {
  constructor(readonly operations: Set<number>) {}
  get isKnown() {
    return this.operations.size > 0;
  }
  supports(op: number) {
    return this.operations.has(op);
  }
  get appModeViaOperation() {
    return !this.isKnown || this.supports(PtpOp.changeApplicationMode);
  }
  get supportsPairing() {
    return !this.isKnown || this.supports(PtpOp.getPairingInfo);
  }
  get supportsExtendedPropertyOps() {
    return !this.isKnown || this.supports(PtpOp.getDevicePropValueEx);
  }
}

export interface PtpStorageInfo {
  totalBytes: number;
  freeBytes: number;
  freeImages: number | null;
}

/** `GetStorageInfo` (0x1005): capacity @6, free @14, free images @22. Null when short. */
export function parseStorageInfo(b: ArrayLike<number>): PtpStorageInfo | null {
  if (b.length < 22) return null;
  const u64 = (o: number) => u32le(b, o) + u32le(b, o + 4) * 0x1_0000_0000;
  const max = u64(6);
  const unknown = u32le(b, 6) === 0xffffffff && u32le(b, 10) === 0xffffffff;
  const images = b.length >= 26 ? u32le(b, 22) : 0xffffffff;
  return { totalBytes: unknown ? 0 : max, freeBytes: u64(14), freeImages: images === 0xffffffff ? null : images };
}

export function parseStorageIds(b: ArrayLike<number>): number[] {
  if (b.length < 4) return [];
  const count = Math.min(u32le(b, 0), Math.floor((b.length - 4) / 4));
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(u32le(b, 4 + i * 4));
  return out;
}

export interface PtpEvent {
  code: number;
  transactionId: number;
  parameters: number[];
}

/** An event packet payload: code u16, transaction u32, params u32*. */
export function parseEvent(payload: ArrayLike<number>): PtpEvent {
  if (payload.length < 6) throw new PtpDatasetError('PTP event payload was too short');
  const parameters: number[] = [];
  for (let o = 6; o + 4 <= payload.length; o += 4) parameters.push(u32le(payload, o));
  return { code: u16le(payload, 0), transactionId: u32le(payload, 2), parameters };
}

/** Nikon `GetEvent` (0x90C7) list: count u32, then code u16, nParams u16, params u32* each. */
export function parseNikonEventList(b: ArrayLike<number>): PtpEvent[] {
  if (b.length < 4) return [];
  const count = Math.min(u32le(b, 0), 2048);
  const events: PtpEvent[] = [];
  let o = 4;
  for (let i = 0; i < count; i++) {
    if (o + 4 > b.length) break;
    const code = u16le(b, o);
    const n = u16le(b, o + 2);
    o += 4;
    const parameters: number[] = [];
    for (let k = 0; k < n; k++) {
      if (o + 4 > b.length) break;
      parameters.push(u32le(b, o));
      o += 4;
    }
    events.push({ code, transactionId: 0, parameters });
  }
  return events;
}

/** Record state an event implies (upstream `PTPEvent.inferredRecordState`). */
export function eventRecordState(e: PtpEvent): 'recording' | 'standby' | null {
  if (e.code === PtpEventCode.movieRecordStarted) return 'recording';
  if (e.code === PtpEventCode.movieRecordComplete || e.code === PtpEventCode.movieRecordInterrupted) return 'standby';
  return null;
}
