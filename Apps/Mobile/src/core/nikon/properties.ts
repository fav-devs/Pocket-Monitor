/**
 * Nikon movie property values: decode what the body reports and build the writes a control
 * sends. Pure.
 *
 * Ported from OpenCine `Sources/OpenCineNikon/PTPCameraProperties.swift`
 * (`PTPCameraPropertyDecoders`, `PTPCameraPropertyWrite`), `NikonPickerLadders.swift` and the shared
 * `Fixtures/nikon-picker-ladders.tsv` (Apache-2.0, cb2c865). Values the camera has not reported are
 * null, never a guess.
 */
import { i16le, i32le, putU16le, putU32le, u16le, u32le } from '../bytes';
import { NikonProp } from './ptp';

export interface NikonPropertyWrite {
  property: number;
  data: Uint8Array;
}

// ── Ladders (Fixtures/nikon-picker-ladders.tsv) ──

export const NIKON_SHUTTER_SPEED_LADDER = [
  '1/6', '1/8', '1/10', '1/13', '1/15', '1/20', '1/25', '1/30', '1/40', '1/50', '1/60', '1/80', '1/100', '1/125', '1/160', '1/200',
  '1/250', '1/320', '1/400', '1/500', '1/640', '1/800', '1/1000', '1/1250', '1/1600', '1/2000', '1/2500', '1/3200', '1/4000', '1/5000',
  '1/6400', '1/8000', '1/10000', '1/13000', '1/16000',
];
export const NIKON_SHUTTER_ANGLE_LADDER = ['5.6°', '11.2°', '22.5°', '45°', '72°', '86.4°', '90°', '108°', '144°', '172°', '180°', '216°', '288°', '346°', '360°'];
export const NIKON_ISO_LADDER = [
  100, 125, 160, 200, 250, 320, 400, 500, 640, 800, 1000, 1250, 1600, 2000, 2500, 3200, 4000, 5000, 6400, 8000, 10000, 12800, 16000, 20000,
  25600, 32000, 40000, 51200,
];
export const NIKON_IRIS_LADDER = [
  'f/1.2', 'f/1.4', 'f/1.8', 'f/2.0', 'f/2.2', 'f/2.5', 'f/2.8', 'f/3.2', 'f/3.5', 'f/4.0', 'f/4.5', 'f/5.0', 'f/5.6', 'f/6.3', 'f/7.1', 'f/8.0',
  'f/9.0', 'f/10.0', 'f/11.0', 'f/13.0', 'f/14.0', 'f/16.0', 'f/18.0', 'f/20.0', 'f/22.0',
];
export const NIKON_FOCUS_MODE_LADDER = ['MF', 'AF-S', 'AF-C', 'AF-F'];

/** Shutter denominators for the UI's `1/x` picker, from the speed ladder. */
export const NIKON_SHUTTER_DENOMS = NIKON_SHUTTER_SPEED_LADDER.map((l) => Number(l.slice(2)));
export const NIKON_APERTURES = NIKON_IRIS_LADDER.map((l) => Number(l.slice(2)));

// ── Decoders ──

const trimmed = (v: number) => {
  const s = v.toFixed(1);
  return s.endsWith('.0') ? s.slice(0, -2) : s;
};

/** `MovieShutterSpeed` (UINT32 `numerator << 16 | denominator`) → label. */
export function shutterSpeedLabel(raw: number): string {
  const num = (raw >>> 16) & 0xffff;
  const den = raw & 0xffff;
  if (den === 0) return '—';
  if (den === 1) return `${num}s`;
  if (num === 1) return `1/${den}`;
  return `${num}/${den}`;
}

/** The denominator of a `1/x` shutter, or null for whole seconds and fractions not over 1. */
export function shutterDenom(raw: number): number | null {
  const num = (raw >>> 16) & 0xffff;
  const den = raw & 0xffff;
  if (den === 0 || num === 0) return null;
  return Math.round(den / num);
}

/** `MovieShutterAngle` (INT32, degrees × 100) → "180°". */
export function shutterAngleLabel(raw: number): string {
  return `${trimmed(raw / 100)}°`;
}

/** f-number (UINT16 × 100) for the iris readout; 0xFFFF is "no value". */
export function fNumber(raw: number): number | null {
  if (raw === 0xffff || raw === 0) return null;
  return raw / 100;
}

export function irisLabel(raw: number): string {
  const f = fNumber(raw);
  return f == null ? '—' : `f/${f.toFixed(1)}`;
}

export const WB_MODE_NAMES: Record<number, string> = {
  0x0002: 'Auto',
  0x0004: 'Sunny',
  0x0005: 'Fluorescent',
  0x0006: 'Incandescent',
  0x0007: 'Flash',
  0x8010: 'Cloudy',
  0x8011: 'Shade',
  0x8012: 'Color temp',
  0x8013: 'Preset',
  0x8016: 'Natural auto',
};

export function whiteBalanceModeLabel(raw: number): string {
  return WB_MODE_NAMES[raw] ?? `0x${raw.toString(16)}`;
}

export function whiteBalanceModeCode(label: string): number | null {
  for (const [k, v] of Object.entries(WB_MODE_NAMES)) if (v === label) return Number(k);
  return null;
}

/** `MovieFocusMode` (UINT8): 0 AF-S, 1 AF-C, 2 AF-F, 3/4 MF. */
export function movieFocusModeLabel(raw: number): string {
  switch (raw) {
    case 0:
      return 'AF-S';
    case 1:
      return 'AF-C';
    case 2:
      return 'AF-F';
    case 3:
    case 4:
      return 'MF';
    default:
      return `0x${raw.toString(16)}`;
  }
}

export function movieFocusModeCode(label: string): number | null {
  return ({ 'AF-S': 0, 'AF-C': 1, 'AF-F': 2, MF: 4 } as Record<string, number>)[label] ?? null;
}

/** Exposure bias (INT16, stops × 1000); out-of-range values are not a stop count. */
export function exposureBiasStops(raw: number): number | null {
  const ev = raw / 1000;
  return Math.abs(ev) > 5 ? null : ev;
}

/** `ExposureProgramMode` 0x500E short label. */
export function exposureProgramShort(raw: number): string {
  const names: Record<number, string> = {
    1: 'M', 2: 'P', 3: 'A', 4: 'S', 0x8010: 'Auto', 0x8011: 'Portrait', 0x8012: 'Landscape', 0x8013: 'Macro', 0x8014: 'Sports',
    0x8015: 'Night', 0x8016: 'Night LS', 0x8017: 'Kids', 0x8018: 'Scene', 0x8019: 'Effects',
    // The U banks run their UserMode (0xD0FC) program (OpenCine 871780a6).
    0x8050: 'U1', 0x8051: 'U2', 0x8052: 'U3', 0x8053: 'U4',
  };
  return names[raw] ?? `0x${raw.toString(16)}`;
}

/** `MovieShutterMode` (UINT8): 1 speed, 2 angle. */
export function shutterModeOf(raw: number): 'speed' | 'angle' {
  return raw === 2 ? 'angle' : 'speed';
}

/** Battery (UINT8). The ZR reports 1/20/40/60/80/100 only. */
export function batteryPercent(raw: number): number {
  return Math.max(0, Math.min(100, raw));
}

/** Reads a property value of the given byte width from a `GetDevicePropValue` reply. */
export function readValue(data: ArrayLike<number>, width: 1 | 2 | 4, signed = false): number | null {
  if (data.length < width) return null;
  if (width === 1) return signed ? ((data[0] << 24) >> 24) : data[0];
  if (width === 2) return signed ? i16le(data, 0) : u16le(data, 0);
  return signed ? i32le(data, 0) : u32le(data, 0);
}

/** Value byte width per property this app reads. */
export const NIKON_PROPERTY_WIDTH: Record<number, { width: 1 | 2 | 4; signed?: boolean }> = {
  [NikonProp.batteryLevel]: { width: 1 },
  [NikonProp.acPower]: { width: 1 },
  [NikonProp.movieExposureIndex]: { width: 4 },
  [NikonProp.movieISOAutoControl]: { width: 1 },
  [NikonProp.movieShutterSpeed]: { width: 4 },
  [NikonProp.movieShutterAngle]: { width: 4, signed: true },
  [NikonProp.movieShutterMode]: { width: 1 },
  [NikonProp.movieFNumber]: { width: 2 },
  [NikonProp.movieWhiteBalance]: { width: 2 },
  [NikonProp.movieWBColorTemp]: { width: 2 },
  [NikonProp.movieFocusMode]: { width: 1 },
  [NikonProp.exposureBiasCompensation]: { width: 2, signed: true },
  [NikonProp.exposureProgramMode]: { width: 2 },
  [NikonProp.movieRecProhibitionCondition]: { width: 4 },
};

// ── Writes ──

const u8 = (v: number) => Uint8Array.of(v & 0xff);
const u16 = (v: number) => Uint8Array.from(putU16le(v));
const u32 = (v: number) => Uint8Array.from(putU32le(v));

export function isoAutoWrite(enabled: boolean): NikonPropertyWrite {
  return { property: NikonProp.movieISOAutoControl, data: u8(enabled ? 1 : 0) };
}

/**
 * Movie ISO: auto off first when auto ISO is on (the body refuses a manual value otherwise), then
 * `MovieExposureIndex`. Dual-base R3D NE (`MovieISOSensitivity`) is not handled here.
 */
export function isoWrites(iso: number, isoAutoActive: boolean): NikonPropertyWrite[] {
  const writes: NikonPropertyWrite[] = [];
  if (isoAutoActive) writes.push(isoAutoWrite(false));
  writes.push({ property: NikonProp.movieExposureIndex, data: u32(Math.round(iso)) });
  return writes;
}

/**
 * A shutter write in the body's current circuit. Writing the other circuit's property silently
 * switches the body's shutter mode, so a known mode must match the value kind (upstream refuses).
 */
export function shutterWrite(value: { denom: number } | { angle: number }, mode: 'speed' | 'angle' | null): NikonPropertyWrite | null {
  if ('angle' in value) {
    if (mode === 'speed') return null;
    return { property: NikonProp.movieShutterAngle, data: Uint8Array.from(putU32le(Math.round(value.angle * 100) | 0)) };
  }
  if (mode === 'angle') return null;
  const den = Math.round(value.denom);
  if (den <= 0 || den > 0xffff) return null;
  return { property: NikonProp.movieShutterSpeed, data: u32(((1 << 16) | den) >>> 0) };
}

export function apertureWrite(fNumberValue: number): NikonPropertyWrite {
  return { property: NikonProp.movieFNumber, data: u16(Math.round(fNumberValue * 100)) };
}

/** Kelvin needs two writes: colour-temperature mode, then the temperature. */
export function kelvinWrites(kelvin: number): NikonPropertyWrite[] {
  return [
    { property: NikonProp.movieWhiteBalance, data: u16(0x8012) },
    { property: NikonProp.movieWBColorTemp, data: u16(Math.round(kelvin)) },
  ];
}

export function whiteBalanceModeWrite(label: string): NikonPropertyWrite | null {
  const code = whiteBalanceModeCode(label);
  return code == null ? null : { property: NikonProp.movieWhiteBalance, data: u16(code) };
}

export function focusModeWrite(label: string): NikonPropertyWrite | null {
  const code = movieFocusModeCode(label);
  return code == null ? null : { property: NikonProp.movieFocusMode, data: u8(code) };
}

/** Live view size and compression bytes (`configureLiveView`: 2 and 2 upstream). */
export function liveViewConfigWrites(size = 2, compression = 2): NikonPropertyWrite[] {
  return [
    { property: NikonProp.liveViewImageSize, data: u8(size) },
    { property: NikonProp.liveViewImageCompression, data: u8(compression) },
  ];
}

/** Gen-1 app control: write 1 to `ApplicationMode` (the operation does not exist there). */
export function applicationModeWrite(): NikonPropertyWrite {
  return { property: NikonProp.applicationMode, data: u8(1) };
}

// ── Mapping to the UI's white balance presets ──

export type UiWhiteBalancePreset = 'auto' | 'daylight' | 'cloudy' | 'incandescent' | 'fluorescent' | 'custom';

export function uiPresetForWbLabel(label: string): UiWhiteBalancePreset {
  switch (label) {
    case 'Auto':
    case 'Natural auto':
      return 'auto';
    case 'Sunny':
      return 'daylight';
    case 'Cloudy':
    case 'Shade':
      return 'cloudy';
    case 'Incandescent':
      return 'incandescent';
    case 'Fluorescent':
      return 'fluorescent';
    default:
      return 'custom';
  }
}

export function wbLabelForUiPreset(preset: UiWhiteBalancePreset): string | null {
  return ({ auto: 'Auto', daylight: 'Sunny', cloudy: 'Cloudy', incandescent: 'Incandescent', fluorescent: 'Fluorescent', custom: null } as const)[preset];
}
