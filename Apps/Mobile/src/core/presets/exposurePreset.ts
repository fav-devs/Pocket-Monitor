/**
 * Exposure and white balance presets: save what the connected camera can set right now under a
 * name, recall it later one value at a time, and say what the camera skipped.
 *
 * Source (Apache-2.0): OpenCine `473c5c89` (`CameraSettingsPreset`, `CameraSettingsPresetRecall`,
 * `CameraSettingsPresetCopy`, `CameraSettingsPresetStore`, `CameraSettingsPresetScope`) and
 * OpenPocketCine `b804bcb` (one list per camera model, stored with the operator's storage).
 *
 * Rules kept from upstream:
 * - A preset holds only values the camera reported and offers now (each inside its own options).
 *   Nothing settable → no preset.
 * - Recall order: white balance before its tint, then exposure. Pocket Monitor adds the program
 *   (M / AUTO) first among the exposure values and the auto-ISO ceiling after ISO, because DJI bodies
 *   expose them as separate settings.
 * - A value the camera already reports is not sent (`unchanged`); a value the camera cannot take is
 *   skipped with a reason and never sent.
 * - Saving under a name that exists (ignoring case) replaces that preset in place, keeping its id.
 * - Presets are kept per camera model: another model never offers values it was not saved from.
 * - Stored data that does not parse is skipped value by value, so a list written by a later version
 *   still loads what this one understands.
 */

export type PresetWhiteBalance = 'auto' | 'daylight' | 'cloudy' | 'incandescent' | 'fluorescent' | { kelvin: number };

export interface ExposurePresetValues {
  wb?: PresetWhiteBalance;
  tint?: number;
  mode?: 'auto' | 'manual';
  iso?: number | 'auto';
  isoLimit?: number;
  shutter?: number | 'auto';
  aperture?: number;
  ev?: number;
}

export type PresetKey = keyof ExposurePresetValues;

/** Recall order. */
export const PRESET_KEYS: readonly PresetKey[] = ['wb', 'tint', 'mode', 'iso', 'isoLimit', 'shutter', 'aperture', 'ev'];

export interface ExposurePreset {
  id: string;
  name: string;
  values: ExposurePresetValues;
}

/** What the camera reports and offers now. Structurally a subset of the app's camera state. */
export interface PresetSnapshot {
  exposure: {
    mode: 'auto' | 'manual';
    iso: number | null;
    isoAuto: boolean;
    isoOptions: number[];
    isoLimit?: number;
    isoLimitOptions?: number[];
    shutterDenom: number | null;
    shutterAuto: boolean;
    shutterOptions: number[];
    ev: number;
    evOptions: number[];
    aperture?: number | null;
    apertureOptions?: number[];
  };
  whiteBalance: {
    preset: string;
    kelvin: number | null;
    tint: number | null;
    kelvinMin: number;
    kelvinMax: number;
    tintMin: number;
    tintMax: number;
  };
  /** The body has an iris. */
  aperture: boolean;
}

const WB_PRESETS = ['daylight', 'cloudy', 'incandescent', 'fluorescent'] as const;
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
const offered = (options: number[] | undefined, v: number) => !!options?.some((o) => near(o, v));
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** EV biases the camera's own exposure: it applies while anything is automatic. */
function evApplies(mode: 'auto' | 'manual', isoAuto: boolean, shutterAuto: boolean) {
  return mode !== 'manual' || isoAuto || shutterAuto;
}

function wbOf(s: PresetSnapshot): PresetWhiteBalance | undefined {
  const wb = s.whiteBalance;
  if (wb.preset === 'auto') return 'auto';
  if ((WB_PRESETS as readonly string[]).includes(wb.preset)) return wb.preset as PresetWhiteBalance;
  if (finite(wb.kelvin) && wb.kelvin >= wb.kelvinMin && wb.kelvin <= wb.kelvinMax) return { kelvin: wb.kelvin };
  return undefined;
}

/** The values a preset would hold from `s` now. Empty when nothing is settable. */
export function captureValues(s: PresetSnapshot): ExposurePresetValues {
  const e = s.exposure;
  const out: ExposurePresetValues = {};
  const wb = wbOf(s);
  if (wb) out.wb = wb;
  const wbs = s.whiteBalance;
  if (wb && typeof wb === 'object' && finite(wbs.tint) && wbs.tintMax > wbs.tintMin && wbs.tint >= wbs.tintMin && wbs.tint <= wbs.tintMax) out.tint = wbs.tint;
  out.mode = e.mode;
  if (e.isoAuto) {
    out.iso = 'auto';
    if (finite(e.isoLimit) && offered(e.isoLimitOptions ?? e.isoOptions, e.isoLimit)) out.isoLimit = e.isoLimit;
  } else if (finite(e.iso) && offered(e.isoOptions, e.iso)) out.iso = e.iso;
  if (e.shutterAuto) out.shutter = 'auto';
  else if (finite(e.shutterDenom) && offered(e.shutterOptions, e.shutterDenom)) out.shutter = e.shutterDenom;
  if (s.aperture && finite(e.aperture) && offered(e.apertureOptions, e.aperture)) out.aperture = e.aperture;
  if (evApplies(e.mode, e.isoAuto, e.shutterAuto) && offered(e.evOptions, e.ev)) out.ev = e.ev;
  return out;
}

export function capturePreset(name: string, id: string, s: PresetSnapshot): ExposurePreset | null {
  const values = captureValues(s);
  // The program alone is not worth a preset: something else must be settable too.
  const keys = Object.keys(values).filter((k) => k !== 'mode');
  return keys.length === 0 ? null : { id, name: name.trim(), values };
}

export type PresetSkip = 'unsupported' | 'outOfDomain' | 'unavailable';

export type RecallStep =
  | { key: PresetKey; outcome: 'send'; values: ExposurePresetValues }
  | { key: PresetKey; outcome: 'unchanged' }
  | { key: PresetKey; outcome: 'skipped'; skip: PresetSkip };

/**
 * `recall`'s plan against the camera's current values: which values go out (in recall order),
 * which already match and which the camera cannot take. Each `send` carries the one value it sets.
 */
export function planRecall(preset: ExposurePreset, s: PresetSnapshot): RecallStep[] {
  const v = preset.values;
  const e = s.exposure;
  const steps: RecallStep[] = [];
  const send = (key: PresetKey) => steps.push({ key, outcome: 'send', values: { [key]: v[key] } as ExposurePresetValues });
  const same = (key: PresetKey) => steps.push({ key, outcome: 'unchanged' });
  const skip = (key: PresetKey, why: PresetSkip) => steps.push({ key, outcome: 'skipped', skip: why });
  // The state after the earlier values of this recall, for the rules that depend on them.
  const after = { mode: v.mode ?? e.mode, isoAuto: v.iso != null ? v.iso === 'auto' : e.isoAuto, shutterAuto: v.shutter != null ? v.shutter === 'auto' : e.shutterAuto };
  let wbIsKelvin = typeof wbOf(s) === 'object';

  for (const key of PRESET_KEYS) {
    if (v[key] === undefined) continue;
    switch (key) {
      case 'wb': {
        const want = v.wb!;
        const now = wbOf(s);
        if (typeof want === 'object') {
          wbIsKelvin = true;
          if (!(want.kelvin >= s.whiteBalance.kelvinMin && want.kelvin <= s.whiteBalance.kelvinMax)) {
            skip(key, 'outOfDomain');
            wbIsKelvin = typeof now === 'object';
          } else if (typeof now === 'object' && near(now.kelvin, want.kelvin)) same(key);
          else send(key);
        } else {
          wbIsKelvin = false;
          if (now === want) same(key);
          else send(key);
        }
        break;
      }
      case 'tint': {
        const w = s.whiteBalance;
        if (!(w.tintMax > w.tintMin)) skip(key, 'unsupported');
        else if (!wbIsKelvin) skip(key, 'unavailable');
        else if (v.tint! < w.tintMin || v.tint! > w.tintMax) skip(key, 'outOfDomain');
        else if (finite(w.tint) && near(w.tint, v.tint!) && typeof wbOf(s) === 'object') same(key);
        else send(key);
        break;
      }
      case 'mode':
        if (v.mode === e.mode) same(key);
        else send(key);
        break;
      case 'iso':
        if (v.iso === 'auto') {
          if (e.isoAuto) same(key);
          else send(key);
        } else if (!offered(e.isoOptions, v.iso!)) skip(key, 'outOfDomain');
        else if (!e.isoAuto && finite(e.iso) && near(e.iso, v.iso!)) same(key);
        else send(key);
        break;
      case 'isoLimit':
        if (!after.isoAuto) skip(key, 'unavailable');
        else if (!(e.isoLimitOptions ?? e.isoOptions).length) skip(key, 'unsupported');
        else if (!offered(e.isoLimitOptions ?? e.isoOptions, v.isoLimit!)) skip(key, 'outOfDomain');
        else if (finite(e.isoLimit) && near(e.isoLimit, v.isoLimit!)) same(key);
        else send(key);
        break;
      case 'shutter':
        if (v.shutter === 'auto') {
          if (e.shutterAuto) same(key);
          else send(key);
        } else if (!offered(e.shutterOptions, v.shutter!)) skip(key, 'outOfDomain');
        else if (!e.shutterAuto && finite(e.shutterDenom) && near(e.shutterDenom, v.shutter!)) same(key);
        else send(key);
        break;
      case 'aperture':
        if (!s.aperture || !e.apertureOptions?.length) skip(key, 'unsupported');
        else if (!offered(e.apertureOptions, v.aperture!)) skip(key, 'outOfDomain');
        else if (finite(e.aperture) && near(e.aperture, v.aperture!)) same(key);
        else send(key);
        break;
      case 'ev':
        if (!evApplies(after.mode, after.isoAuto, after.shutterAuto)) skip(key, 'unavailable');
        else if (!offered(e.evOptions, v.ev!)) skip(key, 'outOfDomain');
        else if (near(e.ev, v.ev!)) same(key);
        else send(key);
        break;
    }
  }
  return steps;
}

export type RecallOutcome = 'applied' | 'unchanged' | { skipped: PresetSkip } | { failed: string };

export interface RecallEntry {
  key: PresetKey;
  outcome: RecallOutcome;
}

// ─────────────────────────── Copy ───────────────────────────

export const PresetCopy = {
  title(key: PresetKey): string {
    switch (key) {
      case 'wb':
        return 'White balance';
      case 'tint':
        return 'Tint';
      case 'mode':
        return 'Exposure';
      case 'iso':
        return 'ISO';
      case 'isoLimit':
        return 'ISO max';
      case 'shutter':
        return 'Shutter';
      case 'aperture':
        return 'Aperture';
      case 'ev':
        return 'EV';
    }
  },

  skip(skip: PresetSkip): string {
    switch (skip) {
      case 'unsupported':
        return 'not offered by this camera';
      case 'outOfDomain':
        return 'value not offered by this camera';
      case 'unavailable':
        return 'not available in this mode';
    }
  },

  /** "Recalled Day. Skipped: Tint (not offered by this camera). Not applied: ISO (no answer)." */
  result(name: string, entries: RecallEntry[]): string {
    let text = `Recalled ${name}.`;
    const skipped = entries.flatMap((e) => (typeof e.outcome === 'object' && 'skipped' in e.outcome ? [`${PresetCopy.title(e.key)} (${PresetCopy.skip(e.outcome.skipped)})`] : []));
    if (skipped.length) text += ` Skipped: ${skipped.join(', ')}.`;
    const failed = entries.flatMap((e) => (typeof e.outcome === 'object' && 'failed' in e.outcome ? [`${PresetCopy.title(e.key)} (${e.outcome.failed})`] : []));
    if (failed.length) text += ` Not applied: ${failed.join(', ')}.`;
    return text;
  },

  ev(ev: number): string {
    if (near(ev, 0)) return '0';
    return `${ev > 0 ? '+' : '−'}${Math.abs(ev).toFixed(1)}`;
  },

  /** One line naming what a preset holds: "M · ISO 800 · 1/50 · WB 5600K". */
  summary(values: ExposurePresetValues): string {
    const parts: string[] = [];
    if (values.mode) parts.push(values.mode === 'manual' ? 'M' : 'Auto');
    if (values.iso != null) parts.push(values.iso === 'auto' ? (values.isoLimit ? `ISO A≤${values.isoLimit}` : 'ISO A') : `ISO ${values.iso}`);
    if (values.shutter != null) parts.push(values.shutter === 'auto' ? 'Shutter A' : `1/${values.shutter}`);
    if (values.aperture != null) parts.push(`f/${values.aperture}`);
    if (values.ev != null && !near(values.ev, 0)) parts.push(`EV ${PresetCopy.ev(values.ev)}`);
    if (values.wb != null) parts.push(typeof values.wb === 'object' ? `${values.wb.kelvin}K` : values.wb === 'auto' ? 'AWB' : `WB ${values.wb[0].toUpperCase()}${values.wb.slice(1)}`);
    if (values.tint != null && !near(values.tint, 0)) parts.push(`Tint ${values.tint > 0 ? '+' : ''}${values.tint}`);
    return parts.join(' · ');
  },
};

// ─────────────────────────── List and storage ───────────────────────────

/** One list per camera model; an unknown model has none. */
export function presetScope(model: string | null | undefined): string | null {
  const m = (model ?? '').trim();
  return m === '' || m === 'unknown' ? null : m;
}

export const MAX_PRESETS_PER_MODEL = 12;
export const PRESET_NAME_MAX = 24;

/** The name a new preset gets when the operator leaves it empty. */
export function suggestedName(list: readonly ExposurePreset[]): string {
  const taken = new Set(list.map((p) => p.name.toLowerCase()));
  for (let n = list.length + 1; ; n++) if (!taken.has(`preset ${n}`)) return `Preset ${n}`;
}

export function cleanName(name: string): string {
  return name.replace(/[\t\r\n]+/g, ' ').trim().slice(0, PRESET_NAME_MAX);
}

/** Adds `preset`, or replaces the one with the same name (ignoring case) in place, keeping its id. */
export function savePreset(list: readonly ExposurePreset[], preset: ExposurePreset): ExposurePreset[] {
  const name = cleanName(preset.name);
  const i = list.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());
  if (i >= 0) return list.map((p, j) => (j === i ? { id: p.id, name, values: preset.values } : p));
  return [...list, { ...preset, name }].slice(-MAX_PRESETS_PER_MODEL);
}

export function deletePreset(list: readonly ExposurePreset[], id: string): ExposurePreset[] {
  return list.filter((p) => p.id !== id);
}

export function renamePreset(list: readonly ExposurePreset[], id: string, name: string): ExposurePreset[] {
  const clean = cleanName(name);
  if (!clean || list.some((p) => p.id !== id && p.name.toLowerCase() === clean.toLowerCase())) return [...list];
  return list.map((p) => (p.id === id ? { ...p, name: clean } : p));
}

function readValues(raw: unknown): ExposurePresetValues {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: ExposurePresetValues = {};
  const wb = r.wb;
  if (typeof wb === 'string' && (wb === 'auto' || (WB_PRESETS as readonly string[]).includes(wb))) out.wb = wb as PresetWhiteBalance;
  else if (wb && typeof wb === 'object' && finite((wb as { kelvin?: unknown }).kelvin)) out.wb = { kelvin: (wb as { kelvin: number }).kelvin };
  if (finite(r.tint)) out.tint = r.tint;
  if (r.mode === 'auto' || r.mode === 'manual') out.mode = r.mode;
  if (r.iso === 'auto' || (finite(r.iso) && r.iso > 0)) out.iso = r.iso as number | 'auto';
  if (finite(r.isoLimit) && r.isoLimit > 0) out.isoLimit = r.isoLimit;
  if (r.shutter === 'auto' || (finite(r.shutter) && r.shutter > 0)) out.shutter = r.shutter as number | 'auto';
  if (finite(r.aperture) && r.aperture > 0) out.aperture = r.aperture;
  if (finite(r.ev)) out.ev = r.ev;
  return out;
}

/**
 * Stored presets, read tolerantly: unknown values drop out, a duplicate id or an entry without an id
 * or with nothing known is skipped, and the rest is kept in order.
 */
export function readPresets(raw: unknown): ExposurePreset[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: ExposurePreset[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const { id, name, values } = item as { id?: unknown; name?: unknown; values?: unknown };
    if (typeof id !== 'string' || id === '' || seen.has(id)) continue;
    const v = readValues(values);
    if (Object.keys(v).length === 0) continue;
    seen.add(id);
    out.push({ id, name: typeof name === 'string' ? cleanName(name) : '', values: v });
  }
  return out;
}
