/**
 * A read-only capability scan for diagnostics: DeviceInfo, the vendor operation and property
 * lists, the live-view compressed size and every property descriptor, rendered as text the
 * operator can copy into a report. Nothing is written to the camera; it never runs while recording.
 *
 * Ported from OpenCine `Sources/OpenCineNikon/NikonCapabilityScan.swift` (Apache-2.0, 515ae5c4).
 * GetVendorCodes 0x9439 (p1 0x09 operations, 0x0D properties), legacy GetVendorPropCodes 0x90CA,
 * GetLiveViewCompressedSize 0x9423, GetDevicePropDesc 0x1014 / Ex 0x943A per the Nikon MTP spec,
 * cited, never copied.
 */
import { parseDeviceInfo } from './dataset';
import { parsePropertyDescriptor, type PropertyDescriptor } from './descriptor';
import { PtpOp, PtpResponse, responseName } from './ptp';

export const SCAN_DESCRIPTOR_LIMIT = 640;
export const SCAN_TIME_BUDGET_MS = 20_000;
const LISTED_ENUM_VALUES = 64;

export type ScanStop = 'recording' | 'deviceInfoRefused' | 'linkLost' | 'timeBudget' | 'readLimit';

export interface CapabilityScanReport {
  model: string | null;
  deviceVersion: string | null;
  operations: number[];
  standardProperties: number[];
  vendorOperations: number[] | null;
  vendorProperties: number[] | null;
  liveViewCompressedSize: number | null;
  descriptors: PropertyDescriptor[];
  refusals: Map<number, number>;
  unread: number;
  stop: ScanStop | null;
}

export type ScanTransact = (op: number, params: number[]) => Promise<{ responseCode: number; data: Uint8Array }>;

const hex = (v: number, width = 4) => `0x${v.toString(16).toUpperCase().padStart(width, '0')}`;

function u32Array(b: Uint8Array): number[] | null {
  if (b.length < 4) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const n = dv.getUint32(0, true);
  if (4 + n * 4 > b.length) return null;
  return Array.from({ length: n }, (_, i) => dv.getUint32(4 + i * 4, true));
}

function u16Array(b: Uint8Array): number[] | null {
  if (b.length < 4) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const n = dv.getUint32(0, true);
  if (4 + n * 2 > b.length) return null;
  return Array.from({ length: n }, (_, i) => dv.getUint16(4 + i * 2, true));
}

export async function runCapabilityScan(transact: ScanTransact, opts: { recording: boolean; now?: () => number }): Promise<CapabilityScanReport> {
  const now = opts.now ?? Date.now;
  const report: CapabilityScanReport = {
    model: null,
    deviceVersion: null,
    operations: [],
    standardProperties: [],
    vendorOperations: null,
    vendorProperties: null,
    liveViewCompressedSize: null,
    descriptors: [],
    refusals: new Map(),
    unread: 0,
    stop: null,
  };
  if (opts.recording) {
    report.stop = 'recording';
    return report;
  }
  const started = now();
  const ask = async (op: number, params: number[]) => {
    try {
      return await transact(op, params);
    } catch {
      report.stop = 'linkLost';
      return null;
    }
  };
  const info = await ask(PtpOp.getDeviceInfo, []);
  if (!info) return report;
  if (info.responseCode !== PtpResponse.ok) {
    report.stop = 'deviceInfoRefused';
    return report;
  }
  const device = parseDeviceInfo(info.data);
  report.model = device.model || null;
  report.deviceVersion = device.deviceVersion || null;
  report.operations = [...device.operationsSupported].sort((a, b) => a - b);
  report.standardProperties = [...device.propertiesSupported].sort((a, b) => a - b);
  const has = (op: number) => device.operationsSupported.has(op);

  if (has(PtpOp.getVendorCodes)) {
    const ops = await ask(PtpOp.getVendorCodes, [0x09]);
    if (!ops) return report;
    if (ops.responseCode === PtpResponse.ok) report.vendorOperations = u32Array(ops.data);
    const props = await ask(PtpOp.getVendorCodes, [0x0d]);
    if (!props) return report;
    if (props.responseCode === PtpResponse.ok) report.vendorProperties = u32Array(props.data);
  } else if (has(PtpOp.getVendorPropCodes)) {
    const props = await ask(PtpOp.getVendorPropCodes, []);
    if (!props) return report;
    if (props.responseCode === PtpResponse.ok) report.vendorProperties = u16Array(props.data);
  }
  if (has(PtpOp.getLiveViewCompressedSize)) {
    const size = await ask(PtpOp.getLiveViewCompressedSize, []);
    if (!size) return report;
    if (size.responseCode === PtpResponse.ok && size.data.length >= 4) report.liveViewCompressedSize = new DataView(size.data.buffer, size.data.byteOffset).getUint32(0, true);
  }

  const codes = [...new Set([...report.standardProperties, ...(report.vendorProperties ?? [])])];
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i];
    if (i >= SCAN_DESCRIPTOR_LIMIT) {
      report.stop = 'readLimit';
      report.unread = codes.length - i;
      break;
    }
    if (now() - started > SCAN_TIME_BUDGET_MS) {
      report.stop = 'timeBudget';
      report.unread = codes.length - i;
      break;
    }
    const ex = code > 0xffff;
    if (ex && !has(PtpOp.getDevicePropDescEx)) {
      report.unread++;
      continue;
    }
    const r = await ask(ex ? PtpOp.getDevicePropDescEx : PtpOp.getDevicePropDesc, [code]);
    if (!r) {
      report.unread += codes.length - i;
      break;
    }
    if (r.responseCode !== PtpResponse.ok) {
      report.refusals.set(code, r.responseCode);
      continue;
    }
    const d = parsePropertyDescriptor(r.data, ex);
    if (d) report.descriptors.push(d);
    else report.unread++;
  }
  return report;
}

const TYPE_NAMES = ['i8', 'u8', 'i16', 'u16', 'i32', 'u32', 'i64', 'u64'];
const typeName = (t: number) => TYPE_NAMES[t - 1] ?? hex(t);
const value = (v: number | bigint) => `0x${v.toString(16).toUpperCase()}`;

function renderDescriptor(d: PropertyDescriptor): string {
  const fields = [hex(d.property), typeName(d.dataType), d.settable ? 'rw' : 'ro'];
  if (d.range) fields.push(`range=${value(d.range.min)}..${value(d.range.max)}/${value(d.range.step)}`);
  else if (d.values) {
    const shown = d.values.slice(0, LISTED_ENUM_VALUES).map(value).join(',');
    const rest = d.values.length > LISTED_ENUM_VALUES ? `,+${d.values.length - LISTED_ENUM_VALUES}` : '';
    fields.push(`enum[${d.values.length}]${d.values.length ? `{${shown}${rest}}` : ''}`);
  } else fields.push('none');
  fields.push(`cur=${value(d.current)}`);
  return fields.join(' ');
}

const list = (name: string, codes: readonly number[]) => `${name}(${codes.length}): ${codes.map((c) => hex(c)).join(' ')}`;

/** The text a diagnostics report carries. */
export function renderCapabilityScan(r: CapabilityScanReport): string {
  const lines = ['Pocket Monitor Nikon capability scan v1'];
  if (r.stop) lines.push(`stop=${r.stop}`);
  if (r.model || r.deviceVersion) {
    lines.push(`model=${r.model ?? 'unknown'} version=${r.deviceVersion ?? 'unknown'}`);
    lines.push(list('operations', r.operations), list('standardProperties', r.standardProperties));
  }
  if (r.vendorOperations) lines.push(list('vendorOperations', r.vendorOperations));
  if (r.vendorProperties) lines.push(list('vendorProperties', r.vendorProperties));
  if (r.liveViewCompressedSize != null) lines.push(`liveViewCompressedSize=${r.liveViewCompressedSize}`);
  if (r.descriptors.length || r.refusals.size || r.unread) lines.push(`descriptors=${r.descriptors.length} refused=${r.refusals.size} unread=${r.unread}`);
  lines.push(...r.descriptors.map(renderDescriptor));
  for (const code of [...r.refusals.keys()].sort((a, b) => a - b)) lines.push(`${hex(code)} refused=${responseName(r.refusals.get(code)!)}`);
  return lines.join('\n');
}
