/**
 * Nikon timecode settings: Rec TC, count-up, drop frame and origin, and when each is writable.
 * Pure.
 *
 * Ported from OpenCine `Sources/OpenCineNikon/NikonTimecode.swift` (Apache-2.0, 0c0308d1),
 * checked against `fixtures/nikon-timecode.tsv`. Properties RecordTimeCodes 0xD1FB, CountUpMethod
 * 0xD1FC, TimeCodeOrigin 0xD1FD, DropFrame 0xD1FE (Nikon MTP spec (ZR, Z9, Z8)), cited, never copied.
 */
import { NikonProp } from './ptp';

export type TimecodeSetting = 'recording' | 'countUp' | 'dropFrame' | 'origin';

export interface NikonTimecodeSettings {
  recording: string | null;
  countUp: string | null;
  dropFrame: string | null;
  origin: string | null;
}

export const TIMECODE_PROPERTY: Record<TimecodeSetting, number> = {
  recording: NikonProp.recordTimeCodes,
  countUp: NikonProp.countUpMethod,
  dropFrame: NikonProp.dropFrame,
  origin: NikonProp.timeCodeOrigin,
};

export const TIMECODE_OPTIONS = {
  recording: ['Off', 'On', 'On + HDMI'],
  countUp: ['Rec Run', 'Free Run'],
  dropFrame: ['Off', 'On'],
  origin: ['00:00:00:00', '01:00:00:00', '10:00:00:00', 'Current time'],
} as const satisfies Record<TimecodeSetting, readonly string[]>;

export const TIMECODE_BASE: Record<TimecodeSetting, string> = {
  recording: 'Off',
  countUp: 'Rec Run',
  dropFrame: 'On',
  origin: 'Current time',
};

export const TIMECODE_REFUSED =
  'The camera refused the timecode setting. It refuses timecode changes during a take, while its clock is not set and while an ATOMOS AirGlu BT is connected.';

/** The origin picker: presets, with a manual origin the body reports slotted before Current time. */
export function originOptions(current: string | null | undefined): string[] {
  const presets: string[] = [...TIMECODE_OPTIONS.origin];
  if (!current || presets.includes(current)) return presets;
  return [...presets.slice(0, -1), current, presets[presets.length - 1]];
}

export function timecodeLockedReason(settings: Pick<NikonTimecodeSettings, 'recording'>, setting: TimecodeSetting, recording: boolean): string | null {
  if (recording) return 'The camera sets timecode only between takes.';
  if (setting !== 'recording' && settings.recording === 'Off') return 'Turn on Rec TC to set the run mode, drop frame and origin.';
  return null;
}

type Origin = { kind: 'reset' } | { kind: 'current' } | { kind: 'manual'; h: number; m: number; s: number; f: number };

function originLabel(o: Origin): string {
  if (o.kind === 'reset') return '00:00:00:00';
  if (o.kind === 'current') return 'Current time';
  return [o.h, o.m, o.s, o.f].map((v) => (v < 10 ? `0${v}` : String(v))).join(':');
}

function manual(h: number, m: number, s: number, f: number): Origin | null {
  return h >= 0 && h <= 23 && m >= 0 && m <= 59 && s >= 0 && s <= 59 && f >= 0 && f <= 29 ? { kind: 'manual', h, m, s, f } : null;
}

function parseOrigin(label: string): Origin | null {
  const t = label.trim();
  if (t === 'Reset' || t === '00:00:00:00') return { kind: 'reset' };
  if (t === 'Current time') return { kind: 'current' };
  const fields = t.split(':');
  if (fields.length !== 4 || !fields.every((x) => /^[0-9]{2}$/.test(x))) return null;
  const [h, m, s, f] = fields.map(Number);
  return manual(h, m, s, f);
}

/** The canonical label an origin text names, or null. */
export const canonicalOrigin = (label: string): string | null => {
  const o = parseOrigin(label);
  return o ? originLabel(o) : null;
};

/** TimeCodeOrigin is a UINT8 array: count 5, then mode (0 reset, 1 manual, 2 current time), h, m, s, f. */
export function originPayload(label: string): Uint8Array | null {
  const o = parseOrigin(label);
  if (!o) return null;
  const el = o.kind === 'reset' ? [0, 0, 0, 0, 0] : o.kind === 'current' ? [2, 0, 0, 0, 0] : [1, o.h, o.m, o.s, o.f];
  return Uint8Array.from([5, 0, 0, 0, ...el]);
}

export function originFromBytes(b: Uint8Array): string | null {
  if (b.length < 9) return null;
  const count = b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24);
  if (count < 5) return null;
  const o: Origin | null = b[4] === 0 ? { kind: 'reset' } : b[4] === 2 ? { kind: 'current' } : b[4] === 1 ? manual(b[5], b[6], b[7], b[8]) : null;
  return o ? originLabel(o) : null;
}

/** The bytes a setting writes, or null for a label it does not list. */
export function timecodeWrite(setting: TimecodeSetting, label: string): Uint8Array | null {
  if (setting === 'origin') return originPayload(label);
  const i = (TIMECODE_OPTIONS[setting] as readonly string[]).indexOf(label);
  return i < 0 ? null : Uint8Array.of(i);
}

/** A UINT8 setting read back as its label. */
export function timecodeLabel(setting: Exclude<TimecodeSetting, 'origin'>, value: number): string | null {
  const opts = TIMECODE_OPTIONS[setting] as readonly string[];
  return value >= 0 && value < opts.length ? opts[value] : null;
}

/** The highest manual origin frame at a frame rate, or null for a rate the body has no timecode for. */
export function maxTimecodeFrame(frameRate: number | null | undefined): number | null {
  if (!frameRate || frameRate <= 0) return null;
  const r = Math.round(frameRate);
  if (r === 24) return 23;
  if ([25, 50, 100, 200].includes(r)) return 24;
  if ([30, 60, 120, 240].includes(r)) return 29;
  return null;
}
