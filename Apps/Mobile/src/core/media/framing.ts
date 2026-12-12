/**
 * Framing geometry: composition grids, aspect guide frames, safe areas, crosshair, level gauges,
 * desqueeze picture rects. Port of OpenCine `MonitorFramingValues`, `MonitorFeedMarks`,
 * `MonitorLevelOverlay`, `MonitorLevelGauge`, `Framing.swift`.
 */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

// ───────────────────────────── Grid ─────────────────────────────

export type GridOption = 'thirds' | 'phi' | 'diagonal';
export const THIRDS_FRACTIONS = [1 / 3, 2 / 3];
export const PHI_FRACTIONS = [0.382, 0.618];
/** The 4x4 row (OpenCine `d7117d65`): a switch beside the three patterns, not a pattern. */
export const FOUR_BY_FOUR_FRACTIONS = [0.25, 0.5, 0.75];
export const GRID_STROKE_OPACITY = 0.22;

export function gridSegments(feed: Rect, o: { thirds: boolean; phi: boolean; diagonal: boolean; fourByFour?: boolean }): Segment[] {
  const lines: Segment[] = [];
  const add = (fractions: number[]) => {
    for (const f of fractions) {
      const x = feed.x + feed.width * f;
      const y = feed.y + feed.height * f;
      lines.push({ x1: x, y1: feed.y, x2: x, y2: feed.y + feed.height });
      lines.push({ x1: feed.x, y1: y, x2: feed.x + feed.width, y2: y });
    }
  };
  if (o.thirds) add(THIRDS_FRACTIONS);
  if (o.phi) add(PHI_FRACTIONS);
  if (o.fourByFour) add(FOUR_BY_FOUR_FRACTIONS);
  if (o.diagonal) {
    lines.push({ x1: feed.x, y1: feed.y, x2: feed.x + feed.width, y2: feed.y + feed.height });
    lines.push({ x1: feed.x + feed.width, y1: feed.y, x2: feed.x, y2: feed.y + feed.height });
  }
  return lines;
}

// ───────────────────────────── Guides ─────────────────────────────

export type GuideFamily = 'Film' | 'Social';
export type GuideAspect =
  | '2.76:1'
  | '2.39:1'
  | '2.35:1'
  | '2.00:1'
  | '1.85:1'
  | '16:9'
  | '1.66:1'
  | '3:2'
  | '1.43:1'
  | '4:3'
  | '9:16'
  | '4:5'
  | '1:1'
  | '2:3'
  | '1.91:1'
  /** The operator's own ratio (`GuideStyle.customRatio`); offered beside the family's ratios. */
  | 'Custom';

export const GUIDE_RATIOS: Record<GuideFamily, GuideAspect[]> = {
  // 3:2 (the full-frame stills shape) joins Film in OpenCine `d7117d65`.
  Film: ['2.76:1', '2.39:1', '2.35:1', '2.00:1', '1.85:1', '16:9', '1.66:1', '3:2', '1.43:1', '4:3'],
  Social: ['9:16', '4:5', '1:1', '2:3', '16:9', '1.91:1'],
};

/** Width over height; `Custom` reads `custom` (the style's ratio, 1.90 by default). */
export function aspectRatio(a: GuideAspect, custom = CUSTOM_RATIO.standard): number {
  if (a === 'Custom') return clampCustomRatio(custom);
  const [w, h] = a.split(':').map(Number);
  return h > 0 ? w / h : 1;
}

/** A custom frame ratio typed as w:h ("2.2:1", "37:20") or a decimal ("1.9"), 0.25 to 4.0. */
export const CUSTOM_RATIO: { min: number; max: number; standard: number } = { min: 0.25, max: 4, standard: 1.9 };
export const clampCustomRatio = (r: number) => (Number.isFinite(r) ? Math.min(CUSTOM_RATIO.max, Math.max(CUSTOM_RATIO.min, r)) : CUSTOM_RATIO.standard);
/** The ratio `text` names, rounded to hundredths, or null when it is not one or out of range. */
export function parseCustomRatio(text: string): number | null {
  const parts = text.trim().replace(/,/g, '.').split(':').map((p) => p.trim());
  const num = (t: string) => (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : NaN);
  let value: number;
  if (parts.length === 1) value = num(parts[0]);
  else if (parts.length === 2) {
    const w = num(parts[0]);
    const h = num(parts[1]);
    if (!(h > 0)) return null;
    value = w / h;
  } else return null;
  if (!Number.isFinite(value) || value < CUSTOM_RATIO.min || value > CUSTOM_RATIO.max) return null;
  return Math.round(value * 100) / 100;
}
export const customRatioLabel = (r: number) => `${clampCustomRatio(r).toFixed(2)}:1`;

/** The tag drawn on a frame line: the ratio, and Custom as its value ("1.90:1"). */
export const guideLabel = (a: GuideAspect, custom = CUSTOM_RATIO.standard) => (a === 'Custom' ? customRatioLabel(custom) : a);
/** The short form on a badge: "2.39", "16:9", "1.90". */
export const guideShortLabel = (a: GuideAspect, custom = CUSTOM_RATIO.standard) => {
  const full = guideLabel(a, custom);
  return full.endsWith(':1') ? full.slice(0, -2) : full;
};

/**
 * The taking frame: the last chosen ratio while it draws (or before any draws), otherwise the
 * widest ratio still selected. It draws solid; the other selected ratios draw dashed.
 */
export function primaryGuide(last: GuideAspect | undefined, selected: GuideAspect[], custom = CUSTOM_RATIO.standard): GuideAspect {
  const fallback = last ?? selected[0] ?? '2.39:1';
  if (!selected.length || (last && selected.includes(last))) return fallback;
  return [...selected].sort((a, b) => aspectRatio(b, custom) - aspectRatio(a, custom) || (a < b ? 1 : -1))[0];
}

/** The GUIDES badge: the primary ratio, and how many more draw with it ("2.39", "2.39+2"). */
export function guideChipLabel(primary: GuideAspect, selected: GuideAspect[], custom = CUSTOM_RATIO.standard): string {
  const others = selected.filter((a) => a !== primary).length;
  const lead = guideShortLabel(primary, custom);
  return others ? `${lead}+${others}` : lead;
}

/**
 * How the guides draw (OpenCine `MonitorGuideStyle`, `d7117d65`): one opacity for the grid,
 * crosshair, frame lines and safe areas; the matte's opacity; a scale for every frame line; and
 * the custom ratio. Saved values snap to the nearest step.
 */
export interface GuideStyle {
  opacity: number;
  maskOpacity: number;
  frameScale: number;
  customRatio: number;
}
export const GUIDE_OPACITY_STEPS = [100, 75, 50, 25];
export const GUIDE_MASK_OPACITY_STEPS = [25, 50, 75, 100];
export const GUIDE_FRAME_SCALE_STEPS = [100, 95, 90, 85, 80, 75, 70];
export const STANDARD_GUIDE_STYLE: GuideStyle = { opacity: 100, maskOpacity: 50, frameScale: 100, customRatio: CUSTOM_RATIO.standard };
const nearestStep = (v: unknown, steps: number[], fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? steps.reduce((best, s) => (Math.abs(s - v) < Math.abs(best - v) ? s : best), steps[0]) : fallback;
/** A saved style back, each value snapped to its steps (a missing one keeps its default). */
export function normalizeGuideStyle(raw: Partial<GuideStyle> | null | undefined): GuideStyle {
  const r = raw ?? {};
  return {
    opacity: nearestStep(r.opacity, GUIDE_OPACITY_STEPS, STANDARD_GUIDE_STYLE.opacity),
    maskOpacity: nearestStep(r.maskOpacity, GUIDE_MASK_OPACITY_STEPS, STANDARD_GUIDE_STYLE.maskOpacity),
    frameScale: nearestStep(r.frameScale, GUIDE_FRAME_SCALE_STEPS, STANDARD_GUIDE_STYLE.frameScale),
    customRatio: typeof r.customRatio === 'number' ? clampCustomRatio(r.customRatio) : CUSTOM_RATIO.standard,
  };
}
/** A guide's own opacity (the grid's 0.22, the frame lines' 0.85) at this style. */
export const guideAlpha = (style: GuideStyle, base: number) => (base * style.opacity) / 100;
/** `frame` shrunk about its centre to the style's frame scale. */
export function scaledFrame(frame: Rect, style: GuideStyle): Rect {
  const share = style.frameScale / 100;
  const width = frame.width * share;
  const height = frame.height * share;
  return { x: frame.x + (frame.width - width) / 2, y: frame.y + (frame.height - height) / 2, width, height };
}

/** Largest centred rect of `ratio` inside `feed`. */
export function rectForRatio(feed: Rect, ratio: number): Rect {
  let width: number;
  let height: number;
  if (feed.width / feed.height > ratio) {
    height = feed.height;
    width = feed.height * ratio;
  } else {
    width = feed.width;
    height = feed.width / ratio;
  }
  return { x: feed.x + (feed.width - width) / 2, y: feed.y + (feed.height - height) / 2, width, height };
}

export const SAFE_PERCENT_RANGE: [number, number] = [50, 99];
export const clampSafePercent = (p: number) => Math.min(SAFE_PERCENT_RANGE[1], Math.max(SAFE_PERCENT_RANGE[0], Math.round(p)));

export interface GuideSafeAreas {
  actionSafe: boolean;
  actionPercent: number;
  titleSafe: boolean;
  titlePercent: number;
  /** Saved with every value since the HD defaults (`SAFE_AREAS_REVISION`); absent before. */
  revision?: number;
}
/** Off at the SMPTE ST 2046-1 HD values, action 93% and title 90% (OpenCine `d7117d65`). */
export const STANDARD_SAFE_AREAS: GuideSafeAreas = { actionSafe: false, actionPercent: 93, titleSafe: false, titlePercent: 90, revision: 2 };
/** The SD defaults saved before; a saved size still equal to one moves once to the HD value. */
export const LEGACY_SAFE_PERCENT = { action: 90, title: 80 } as const;
/** Written with every save (`GuideSafeAreas.revision`), so a migrated size is never migrated twice. */
export const SAFE_AREAS_REVISION = 2;
/**
 * Saved safe areas back: sizes clamp, a missing one keeps its default, and a size saved before
 * revision 2 that still equals its old default moves to the HD default (a chosen size stays).
 */
export function migrateSafeAreas(raw: (Partial<GuideSafeAreas> & { revision?: number }) | null | undefined): GuideSafeAreas & { revision: number } {
  const r = raw ?? {};
  const legacy = (typeof r.revision === 'number' ? r.revision : 1) < SAFE_AREAS_REVISION;
  let action = typeof r.actionPercent === 'number' ? r.actionPercent : STANDARD_SAFE_AREAS.actionPercent;
  let title = typeof r.titlePercent === 'number' ? r.titlePercent : STANDARD_SAFE_AREAS.titlePercent;
  if (legacy && action === LEGACY_SAFE_PERCENT.action) action = STANDARD_SAFE_AREAS.actionPercent;
  if (legacy && title === LEGACY_SAFE_PERCENT.title) title = STANDARD_SAFE_AREAS.titlePercent;
  return { actionSafe: !!r.actionSafe, actionPercent: clampSafePercent(action), titleSafe: !!r.titleSafe, titlePercent: clampSafePercent(title), revision: SAFE_AREAS_REVISION };
}

/** Centred `percent` share of a frame line's width and height. */
export function safeRect(frame: Rect, percent: number): Rect {
  const share = clampSafePercent(percent) / 100;
  const width = frame.width * share;
  const height = frame.height * share;
  return { x: frame.x + (frame.width - width) / 2, y: frame.y + (frame.height - height) / 2, width, height };
}

export function guideSummaryLabel(selected: GuideAspect[]): string {
  if (selected.length === 1) return selected[0];
  return selected.length === 0 ? '—' : `${selected.length} ratios`;
}

/**
 * Frames sorted narrow → wide with their rects, each scaled to the style's frame scale. `primary`
 * marks the taking frame (drawn solid; the others dashed).
 */
export function guideFrames(
  feed: Rect,
  selected: GuideAspect[],
  style: GuideStyle = STANDARD_GUIDE_STYLE,
  last?: GuideAspect,
): { aspect: GuideAspect; label: string; rect: Rect; primary: boolean }[] {
  const custom = style.customRatio;
  const primary = primaryGuide(last, selected, custom);
  return [...selected]
    .sort((a, b) => aspectRatio(a, custom) - aspectRatio(b, custom))
    .map((aspect) => ({
      aspect,
      label: guideLabel(aspect, custom),
      rect: scaledFrame(rectForRatio(feed, aspectRatio(aspect, custom)), style),
      primary: selected.length < 2 || aspect === primary,
    }));
}

// ───────────────────────────── Crosshair ─────────────────────────────

export const CROSSHAIR = { arm: 40, stroke: 1.4, opacity: 0.65 };

// ───────────────────────────── Level ─────────────────────────────

export const LEVEL_GAUGE = {
  thickness: 28,
  maxLength: 180,
  spanDeg: 8,
  levelDeg: 0.6,
  band: 8,
  rollLiftLandscape: 84,
  rollLiftPortrait: 22,
  bubbleRadius: 64,
  bubbleSpanDeg: 10,
};

export function levelLabel(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const v = Math.abs(value) < 0.05 ? 0 : value;
  const s = v.toFixed(1);
  return `${v >= 0 ? '+' : '−'}${s.replace('-', '')}°`;
}

/** Roll strip along the lower picture and tilt strip at the side, kept on the visible picture. */
export function levelFrames(feed: Rect, portrait: boolean): { roll: Rect; tilt: Rect } {
  const t = LEVEL_GAUGE.thickness;
  const rollWidth = Math.max(0, Math.min(LEVEL_GAUGE.maxLength, feed.width - 24));
  const rollMidY = feed.y + feed.height - (portrait ? LEVEL_GAUGE.rollLiftPortrait : LEVEL_GAUGE.rollLiftLandscape);
  const tiltHeight = Math.max(0, Math.min(LEVEL_GAUGE.maxLength, feed.height - 12));
  const midX = feed.x + feed.width / 2;
  const midY = feed.y + feed.height / 2;
  const tiltMidX = Math.min(midX + (rollMidY - midY), feed.x + feed.width - 6 - t / 2);
  return {
    roll: { x: midX - rollWidth / 2, y: rollMidY - t / 2, width: rollWidth, height: t },
    tilt: { x: tiltMidX - t / 2, y: midY - tiltHeight / 2, width: t, height: tiltHeight },
  };
}

/** Marker position 0…1 along a gauge (positive right / up). */
export function levelGaugeFraction(deg: number): number {
  const s = LEVEL_GAUGE.spanDeg;
  return (Math.min(s, Math.max(-s, deg)) + s) / (2 * s);
}

// ───────────────────────────── Picture fit ─────────────────────────────

/** Where a picture of `aspect` lands inside a container, fit (letterbox) or fill (crop). */
export function fitRect(container: { width: number; height: number }, aspect: number, mode: 'fit' | 'fill'): Rect {
  const cw = container.width;
  const ch = container.height;
  if (!(cw > 0) || !(ch > 0) || !(aspect > 0)) return { x: 0, y: 0, width: cw, height: ch };
  const containerAspect = cw / ch;
  const wider = aspect > containerAspect;
  let width: number;
  let height: number;
  if ((mode === 'fit') === wider) {
    width = cw;
    height = cw / aspect;
  } else {
    height = ch;
    width = ch * aspect;
  }
  return { x: (cw - width) / 2, y: (ch - height) / 2, width, height };
}

/** Feed aspect from a raster; degenerate sizes keep 16:9. */
export const rasterAspect = (w?: number, h?: number, fallback = 16 / 9) => (w && h && w > 1 && h > 1 ? w / h : fallback);

/** EV meter strip on the picture's left edge (`MonitorOperatorExposureGeometry`). */
export function evMeterFrame(feed: Rect): Rect | null {
  const width = 28;
  const minimumHeight = 72;
  if (feed.width < width + 12 || feed.height < minimumHeight + 12) return null;
  const top = feed.y + 6;
  const bottom = feed.y + feed.height - 6;
  const height = Math.min(180, bottom - top);
  const preferredY = feed.y + feed.height / 2 - 16 - height / 2;
  return { x: feed.x + 6, y: Math.min(Math.max(preferredY, top), bottom - height), width, height };
}
