/**
 * The continuity reference: a still the operator saves (from the live picture or a paused clip)
 * and compares the live picture against, as a blend, a split with a draggable divider, or an
 * A/B blink. Pure maths and rules; the store is `src/state/reference.ts`, the screens are
 * `src/features/reference`.
 *
 * Ported from OpenCine (Apache-2.0): `MonitorReferenceLayout` (b6c30f9a, cc8fd43d),
 * `MonitorReferenceTapAction` and `MonitorReferenceBlink` (27326326), the store's defaults
 * (`MonitorReferenceStore`, 295b8534: blend and split keep their own opacity). Upstream keeps one
 * saved frame; Pocket Monitor keeps a few (`REFERENCE_LIMIT`), newest first, one of them shown.
 */

export type ReferenceMode = 'blend' | 'split' | 'blink';
export const REFERENCE_MODES: readonly ReferenceMode[] = ['blend', 'split', 'blink'];

export interface ReferenceSettings {
  /** The comparison is on the picture. */
  visible: boolean;
  mode: ReferenceMode;
  /** Blend's opacity, 0…1 (default 0.5). */
  blend: number;
  /** Split's opacity on the reference side, 0…1 (default 1): its own, not Blend's. */
  splitOpacity: number;
  /** Where the split's divider sits, 0…1 from the left of the upright picture. */
  divider: number;
  /** The reference fills the right of the divider instead of the left. */
  referenceOnRight: boolean;
  /** Seconds each side of the blink shows, 0.1…10 in tenths. */
  blinkInterval: number;
}

export const DEFAULT_REFERENCE_SETTINGS: ReferenceSettings = Object.freeze({
  visible: false,
  mode: 'blend',
  blend: 0.5,
  splitOpacity: 1,
  divider: 0.5,
  referenceOnRight: false,
  blinkInterval: 1,
});

const unit = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;

/** An opacity in range; anything that is not a finite number reads as `fallback`. */
export function clampOpacity(value: number, fallback = 1): number {
  return unit(value, fallback);
}

/** The divider in range (0…1); a non-finite value is the middle. */
export function clampDivider(value: number): number {
  return unit(value, 0.5);
}

/** One adjustable step of the divider (screen readers, keys). */
export const DIVIDER_STEP = 0.05;

export function stepDivider(divider: number, direction: 1 | -1): number {
  return clampDivider(Math.round((clampDivider(divider) + direction * DIVIDER_STEP) * 100) / 100);
}

/** Settings read back from storage: unknown or broken fields take their defaults. */
export function sanitizeSettings(value: unknown): ReferenceSettings {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<Record<keyof ReferenceSettings, unknown>>;
  const d = DEFAULT_REFERENCE_SETTINGS;
  return {
    visible: typeof v.visible === 'boolean' ? v.visible : d.visible,
    mode: REFERENCE_MODES.includes(v.mode as ReferenceMode) ? (v.mode as ReferenceMode) : d.mode,
    blend: unit(v.blend, d.blend),
    splitOpacity: unit(v.splitOpacity, d.splitOpacity),
    divider: unit(v.divider, d.divider),
    referenceOnRight: typeof v.referenceOnRight === 'boolean' ? v.referenceOnRight : d.referenceOnRight,
    blinkInterval: clampedBlinkInterval(typeof v.blinkInterval === 'number' ? v.blinkInterval : NaN),
  };
}

// ───────────────────────────── Layout ─────────────────────────────

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

/** How far a saved and a live display aspect may differ and still compare (a preview and a proxy round differently). */
export const ASPECT_TOLERANCE = 0.015;

/** Whether a saved reference fits the live picture. An unknown (non-finite or zero) aspect never does. */
export function aspectsMatch(saved: number, live: number): boolean {
  return (
    Number.isFinite(saved) && Number.isFinite(live) && saved > 0 && live > 0 && Math.abs(saved - live) <= Math.max(saved, live) * ASPECT_TOLERANCE
  );
}

const turn4 = (turns: number) => (((Math.trunc(turns) % 4) + 4) % 4);

/**
 * The reference's side of the split, in the unrotated picture's coordinates. `fraction` runs
 * left to right across the picture as the operator sees it, whatever the feed's quarter turns.
 */
export function splitRect(rect: Rect, fraction: number, clockwiseTurns = 0, referenceOnRight = false): Rect {
  const left = clampDivider(fraction);
  const amount = referenceOnRight ? 1 - left : left;
  switch ((turn4(clockwiseTurns) + (referenceOnRight ? 2 : 0)) % 4) {
    case 1:
      return { x: rect.x, y: rect.y + rect.height - rect.height * amount, width: rect.width, height: rect.height * amount };
    case 2:
      return { x: rect.x + rect.width - rect.width * amount, y: rect.y, width: rect.width * amount, height: rect.height };
    case 3:
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height * amount };
    default:
      return { x: rect.x, y: rect.y, width: rect.width * amount, height: rect.height };
  }
}

/** A touch in the picture's coordinates, projected onto the left-to-right divider axis (0…1). */
export function dividerFraction(point: Point, rect: Rect, clockwiseTurns = 0): number {
  if (!(rect.width > 0) || !(rect.height > 0)) return 0.5;
  const x = (point.x - rect.x) / rect.width;
  const y = (point.y - rect.y) / rect.height;
  let value: number;
  switch (turn4(clockwiseTurns)) {
    case 1:
      value = 1 - y;
      break;
    case 2:
      value = 1 - x;
      break;
    case 3:
      value = y;
      break;
    default:
      value = x;
  }
  return clampDivider(value);
}

/** The divider's segment across the picture: vertical when upright, horizontal when quarter-turned. */
export function dividerLine(rect: Rect, fraction: number, clockwiseTurns = 0): { start: Point; end: Point } {
  const left = splitRect(rect, fraction, clockwiseTurns);
  switch (turn4(clockwiseTurns)) {
    case 0:
      return { start: { x: left.x + left.width, y: rect.y }, end: { x: left.x + left.width, y: rect.y + rect.height } };
    case 2:
      return { start: { x: left.x, y: rect.y }, end: { x: left.x, y: rect.y + rect.height } };
    case 1:
      return { start: { x: rect.x, y: left.y }, end: { x: rect.x + rect.width, y: left.y } };
    default:
      return { start: { x: rect.x, y: left.y + left.height }, end: { x: rect.x + rect.width, y: left.y + left.height } };
  }
}

/** The divider's touch band (44 pt across the line, the picture's length along it): the only part that takes touches. */
export const DIVIDER_BAND = 44;

export function dividerBand(rect: Rect, fraction: number, clockwiseTurns = 0, band = DIVIDER_BAND): Rect {
  const line = dividerLine(rect, fraction, clockwiseTurns);
  if (turn4(clockwiseTurns) % 2 === 0) return { x: line.start.x - band / 2, y: rect.y, width: band, height: rect.height };
  return { x: rect.x, y: line.start.y - band / 2, width: rect.width, height: band };
}

// ───────────────────────────── Policy ─────────────────────────────

export type ReferenceTapAction = 'capture' | 'toggle' | 'options';

/**
 * What a tap on REF does. With nothing saved the first tap captures the live frame and shows it;
 * later taps show or hide it. A reference whose framing differs, or a tap while no picture can be
 * captured, opens the options instead, so a wrong-shape ghost is never trusted. A long-press
 * always opens the options.
 */
export function referenceTapAction(state: { hasReference: boolean; compatible: boolean; canCapture: boolean; saving: boolean }): ReferenceTapAction {
  if (state.hasReference) return state.compatible && state.canCapture ? 'toggle' : 'options';
  return state.canCapture && !state.saving ? 'capture' : 'options';
}

// ───────────────────────────── Blink ─────────────────────────────

/** The blink's interval range and default, in seconds. */
export const BLINK_RANGE = { min: 0.1, max: 10 } as const;
export const BLINK_DEFAULT = 1;

/** The interval in range and rounded to a tenth; a non-finite value is the default. */
export function clampedBlinkInterval(seconds: number): number {
  if (!Number.isFinite(seconds)) return BLINK_DEFAULT;
  return Math.min(100, Math.max(1, Math.round(seconds * 10))) / 10;
}

/** The slider position, in tenths of a second. */
export function blinkTenths(seconds: number): number {
  return Math.round(clampedBlinkInterval(seconds) * 10);
}

/** The interval a slider position names, in range. */
export function blinkSeconds(tenths: number): number {
  return Math.min(100, Math.max(1, Math.round(tenths))) / 10;
}

/** Whether the reference shows `elapsed` seconds after the blink began: it starts on the reference. */
export function showsReference(elapsed: number, interval: number): boolean {
  if (!Number.isFinite(elapsed) || elapsed <= 0) return true;
  return Math.floor(elapsed / clampedBlinkInterval(interval)) % 2 === 0;
}

/** The reference layer's opacity: Blend and Split keep their own; Blink is full or nothing. */
export function referenceOpacity(settings: Pick<ReferenceSettings, 'mode' | 'blend' | 'splitOpacity' | 'blinkInterval'>, blinkElapsed = 0): number {
  switch (settings.mode) {
    case 'blink':
      return showsReference(blinkElapsed, settings.blinkInterval) ? 1 : 0;
    case 'split':
      return clampOpacity(settings.splitOpacity, 1);
    default:
      return clampOpacity(settings.blend, 0.5);
  }
}

// ───────────────────────────── Kept references ─────────────────────────────

/** A saved still. The picture itself lives in app storage under `id`; this is what the list keeps. */
export interface SavedReference {
  id: string;
  /** Display aspect of the picture it was taken from (desqueezed). */
  aspect: number;
  width: number;
  height: number;
  /** Milliseconds since 1970. */
  createdAt: number;
  source: 'live' | 'playback';
}

/** How many references the app keeps. Saving another drops the oldest. */
export const REFERENCE_LIMIT = 4;

/** The longest edge a saved reference is stored at (upstream's 1600). */
export const REFERENCE_MAX_EDGE = 1600;

/** Newest first; at the limit the oldest are dropped (returned so their pictures can be deleted). */
export function keepReference(list: readonly SavedReference[], ref: SavedReference, limit = REFERENCE_LIMIT): { list: SavedReference[]; dropped: SavedReference[] } {
  const rest = list.filter((r) => r.id !== ref.id);
  const all = [ref, ...rest];
  const keep = Math.max(1, Math.floor(limit));
  return { list: all.slice(0, keep), dropped: all.slice(keep) };
}

/** Whether saving one more would drop the oldest. */
export function savingDropsOldest(list: readonly SavedReference[], limit = REFERENCE_LIMIT): boolean {
  return list.length >= Math.max(1, Math.floor(limit));
}

/** The shown reference: the chosen one, else the newest. */
export function activeReference(list: readonly SavedReference[], activeId: string | null): SavedReference | null {
  return list.find((r) => r.id === activeId) ?? list[0] ?? null;
}

/** After removing `id`: the list, and which is shown (the next newest when the shown one went). */
export function forgetReference(list: readonly SavedReference[], id: string, activeId: string | null): { list: SavedReference[]; activeId: string | null } {
  const next = list.filter((r) => r.id !== id);
  const keepActive = activeId != null && activeId !== id && next.some((r) => r.id === activeId);
  return { list: next, activeId: keepActive ? activeId : (next[0]?.id ?? null) };
}

/** Entries read back from storage: malformed ones are dropped, the order and limit kept. */
export function sanitizeList(value: unknown, limit = REFERENCE_LIMIT): SavedReference[] {
  if (!Array.isArray(value)) return [];
  const out: SavedReference[] = [];
  for (const v of value) {
    if (!v || typeof v !== 'object') continue;
    const r = v as Partial<SavedReference>;
    if (typeof r.id !== 'string' || !r.id || !(typeof r.aspect === 'number' && r.aspect > 0 && Number.isFinite(r.aspect))) continue;
    if (out.some((o) => o.id === r.id)) continue;
    out.push({
      id: r.id,
      aspect: r.aspect,
      width: typeof r.width === 'number' && r.width > 0 ? r.width : 0,
      height: typeof r.height === 'number' && r.height > 0 ? r.height : 0,
      createdAt: typeof r.createdAt === 'number' ? r.createdAt : 0,
      source: r.source === 'playback' ? 'playback' : 'live',
    });
  }
  return out.slice(0, Math.max(1, Math.floor(limit)));
}

/** A raster's size fitted inside `maxEdge` on its longest side (never enlarged), whole pixels. */
export function fitEdge(width: number, height: number, maxEdge = REFERENCE_MAX_EDGE): { width: number; height: number } {
  if (!(width > 0) || !(height > 0)) return { width: 0, height: 0 };
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** A new reference's id: time first, so file names sort by age. */
export function newReferenceId(now: number, random: number): string {
  return `ref-${Math.max(0, Math.floor(now)).toString(36)}-${Math.floor(Math.abs(random) * 36 ** 4)
    .toString(36)
    .padStart(4, '0')}`;
}
