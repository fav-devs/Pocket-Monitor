/**
 * Multiview layouts and the operator's tile order: which layouts a stage of N slots offers, how
 * many tiles each shows, the slot at each position (drag order), tile letters, and the rule that
 * keeps every camera on a shown tile when the layout or the membership changes.
 *
 * Source of truth (Apache-2.0): OpenCine `MonitorPresentation/MultiviewPresentationLayout.swift`
 * (`Arrangement.capacity`, `cells`, `positions`) and `OpenCineAppKit/MultiviewStageState.swift`
 * (`MultiviewStageLayout.offered`, `fits`, `move`, `choose`, `reveal`), commit `de3c4ba3`.
 * Layout keys are this app's stored strings ('grid' and 'center' predate wave 2).
 */
import type { StageLayout } from './stageJournal';

/** Every layout, in picker order (upstream `offered` order). */
export const STAGE_LAYOUTS: StageLayout[] = ['center', 'side', 'grid', 'grid3x2', 'grid4x2'];

export const isStageLayout = (v: unknown): v is StageLayout => typeof v === 'string' && (STAGE_LAYOUTS as string[]).includes(v);

/** The picker's name for a layout. */
export const STAGE_LAYOUT_TITLE: Record<StageLayout, string> = {
  center: 'Center stage',
  side: 'Side by side',
  grid: '2 × 2',
  grid3x2: '3 × 2',
  grid4x2: '4 × 2',
};

/** The rail button's caption (one short word). */
export const STAGE_LAYOUT_CAPTION: Record<StageLayout, string> = {
  center: 'Stage',
  side: 'Side',
  grid: '2×2',
  grid3x2: '3×2',
  grid4x2: '4×2',
};

/**
 * How many slots `layout` shows on a stage of `slots`. A tiled layout hides the slots past it;
 * Center stage and 4 × 2 (which adds rows) show every slot.
 */
export function layoutCapacity(layout: StageLayout, slots: number): number {
  const n = Math.max(1, Math.floor(slots));
  switch (layout) {
    case 'grid':
      return Math.min(4, n);
    case 'side':
      return Math.min(2, n);
    case 'grid3x2':
      return Math.min(6, n);
    case 'grid4x2':
    case 'center':
      return n;
  }
}

/**
 * Columns and rows of a tiled layout (null for Center stage). Portrait turns the landscape grid
 * on its side; 2 × 2 is one column of four on a portrait phone.
 */
export function layoutCells(layout: StageLayout, slots: number, portrait: boolean): { columns: number; rows: number } | null {
  const n = Math.max(1, Math.floor(slots));
  switch (layout) {
    case 'center':
      return null;
    case 'grid':
      return portrait ? { columns: 1, rows: 4 } : { columns: 2, rows: 2 };
    case 'side':
      return portrait ? { columns: 1, rows: 2 } : { columns: 2, rows: 1 };
    case 'grid3x2':
      return portrait ? { columns: 2, rows: 3 } : { columns: 3, rows: 2 };
    case 'grid4x2':
      return portrait ? { columns: 2, rows: Math.max(4, Math.ceil(n / 2)) } : { columns: 4, rows: Math.max(2, Math.ceil(n / 4)) };
  }
}

/** The layouts a stage of `slots` offers: 3 × 2 needs more than four slots, 4 × 2 more than six. */
export function offeredLayouts(slots: number): StageLayout[] {
  return STAGE_LAYOUTS.filter((l) => (l === 'grid3x2' ? slots > 4 : l === 'grid4x2' ? slots > 6 : true));
}

/** Whether `layout` has a tile for each of `cameras` cameras. */
export const layoutFits = (layout: StageLayout, slots: number, cameras: number) => layoutCapacity(layout, slots) >= cameras;

/** The slot at each position: `order` when it is a permutation of the slots, else slot order. */
export function positions(order: readonly number[] | null | undefined, slots: number): number[] {
  const n = Math.max(1, Math.floor(slots));
  const plain = Array.from({ length: n }, (_, i) => i);
  if (!order || order.length !== n) return plain;
  const seen = new Set(order);
  return seen.size === n && order.every((s) => Number.isInteger(s) && s >= 0 && s < n) ? [...order] : plain;
}

/** Slot order is stored as no order, so a stage nobody rearranged keeps saving the same. */
export function storedOrder(order: readonly number[], slots: number): number[] {
  const p = positions(order, slots);
  return p.every((s, i) => s === i) ? [] : p;
}

/** Where `slot` is shown, counted from the first tile. */
export const positionOf = (order: readonly number[], slots: number, slot: number) => {
  const i = positions(order, slots).indexOf(slot);
  return i < 0 ? slot : i;
};

/** A tile's letter by position: A, B, … Z, then AA, AB (upstream `MultiviewTile.letter`). */
export function tileLetter(position: number): string {
  let n = Math.max(0, Math.floor(position));
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

/** The slots `layout` shows, in position order. */
export const shownSlots = (layout: StageLayout, order: readonly number[], slots: number) => positions(order, slots).slice(0, layoutCapacity(layout, slots));

export interface StagePresentation {
  layout: StageLayout;
  selected: number;
  /** The slot at each position; empty is slot order. */
  order: number[];
}

/** A drag: `slot` trades places with the slot at `position` (a camera or an empty tile). */
export function moveSlot(p: StagePresentation, slots: number, slot: number, position: number): StagePresentation {
  const order = positions(p.order, slots);
  const from = order.indexOf(slot);
  if (from < 0 || position < 0 || position >= order.length || !Number.isInteger(position) || from === position) return p;
  [order[from], order[position]] = [order[position], order[from]];
  return { ...p, order: storedOrder(order, slots) };
}

/**
 * Keeps every camera in `occupied` on screen: a layout too small for them gives way to the
 * smallest grid that fits (Center stage past that), and a camera at a hidden position trades
 * places with the first empty tile shown. The selection stays on a shown tile.
 */
export function revealOccupied(p: StagePresentation, slots: number, occupied: Iterable<number>): StagePresentation {
  const n = Math.max(1, Math.floor(slots));
  const taken = new Set([...occupied].filter((s) => Number.isInteger(s) && s >= 0 && s < n));
  let layout = p.layout;
  if (!layoutFits(layout, n, taken.size)) {
    const offered = offeredLayouts(n);
    layout = (['grid', 'grid3x2', 'grid4x2'] as StageLayout[]).find((l) => offered.includes(l) && layoutFits(l, n, taken.size)) ?? 'center';
  }
  const order = positions(p.order, n);
  const capacity = layoutCapacity(layout, n);
  for (let position = capacity; position < n; position++) {
    if (!taken.has(order[position])) continue;
    const free = order.findIndex((s, i) => i < capacity && !taken.has(s));
    if (free < 0) break;
    [order[free], order[position]] = [order[position], order[free]];
  }
  const shown = order.slice(0, capacity);
  let selected = Math.min(n - 1, Math.max(0, Math.round(p.selected || 0)));
  if (!shown.includes(selected)) selected = shown.find((s) => taken.has(s)) ?? order[0];
  return { layout, selected, order: storedOrder(order, n) };
}

/** The layout picker: `layout`, with every camera in `occupied` kept on a tile. */
export const chooseLayout = (p: StagePresentation, slots: number, layout: StageLayout, occupied: Iterable<number>) =>
  revealOccupied({ ...p, layout }, slots, occupied);

/** The first free slot in the operator's order (Add camera, Reconnect last cameras). */
export function firstFreeSlot(order: readonly number[], slots: number, isFree: (slot: number) => boolean): number | null {
  return positions(order, slots).find(isFree) ?? null;
}
