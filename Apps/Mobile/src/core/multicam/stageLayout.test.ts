import { describe, expect, it } from 'vitest';
import {
  STAGE_LAYOUTS,
  STAGE_LAYOUT_TITLE,
  chooseLayout,
  firstFreeSlot,
  layoutCapacity,
  layoutCells,
  layoutFits,
  moveSlot,
  offeredLayouts,
  positionOf,
  positions,
  revealOccupied,
  shownSlots,
  tileLetter,
  type StagePresentation,
} from './stageLayout';
import { fittingCameras, validateStage, type JournalCamera } from './stageJournal';
import { SIGHTING_LIFETIME_MS, SightingBook, planReconnectLast, rememberedCameras } from './sightings';

const p = (layout: StagePresentation['layout'], selected = 0, order: number[] = []): StagePresentation => ({ layout, selected, order });

describe('stage layouts (OpenCine de3c4ba3 MultiviewStageLayout / MultiviewStageState)', () => {
  it('a four-slot stage offers Side by side; larger stages the big grids', () => {
    expect(offeredLayouts(4)).toEqual(['center', 'side', 'grid']);
    expect(offeredLayouts(6)).toEqual(['center', 'side', 'grid', 'grid3x2']);
    expect(offeredLayouts(8)).toEqual(['center', 'side', 'grid', 'grid3x2', 'grid4x2']);
    expect(layoutFits('side', 4, 2) && !layoutFits('side', 4, 3)).toBe(true);
    expect(layoutFits('grid', 4, 4) && layoutFits('center', 4, 4)).toBe(true);
    expect(STAGE_LAYOUT_TITLE.side).toBe('Side by side');
    expect(STAGE_LAYOUT_TITLE.grid).toBe('2 × 2');
    expect(STAGE_LAYOUTS).toHaveLength(5);
  });

  it('capacity and cells: portrait turns each grid; 4 × 2 adds rows past eight', () => {
    expect(layoutCapacity('grid', 6)).toBe(4);
    expect(layoutCapacity('side', 6)).toBe(2);
    expect(layoutCapacity('grid3x2', 8)).toBe(6);
    expect(layoutCapacity('grid4x2', 12)).toBe(12);
    expect(layoutCapacity('center', 6)).toBe(6);
    expect(layoutCells('grid3x2', 6, false)).toEqual({ columns: 3, rows: 2 });
    expect(layoutCells('grid3x2', 6, true)).toEqual({ columns: 2, rows: 3 });
    expect(layoutCells('grid4x2', 8, false)).toEqual({ columns: 4, rows: 2 });
    expect(layoutCells('grid4x2', 12, false)).toEqual({ columns: 4, rows: 3 });
    expect(layoutCells('grid4x2', 8, true)).toEqual({ columns: 2, rows: 4 });
    expect(layoutCells('grid', 4, true)).toEqual({ columns: 1, rows: 4 });
    expect(layoutCells('side', 4, true)).toEqual({ columns: 1, rows: 2 });
    expect(layoutCells('center', 4, false)).toBeNull();
  });

  it('a drag trades places and the letters follow the position', () => {
    let s = p('grid');
    expect(positions(s.order, 4)).toEqual([0, 1, 2, 3]);
    expect(tileLetter(positionOf(s.order, 4, 2))).toBe('C');
    // The camera in slot 2 is the B camera: drag it onto the second tile.
    s = moveSlot(s, 4, 2, 1);
    expect(positions(s.order, 4)).toEqual([0, 2, 1, 3]);
    expect(tileLetter(positionOf(s.order, 4, 2))).toBe('B');
    expect(tileLetter(positionOf(s.order, 4, 1))).toBe('C');
    // Dropping on its own tile or past the stage changes nothing.
    expect(moveSlot(s, 4, 2, 1)).toBe(s);
    expect(moveSlot(s, 4, 2, 9)).toBe(s);
    // Dragging back to slot order stores no order; a stored order that is not a permutation is slot order.
    expect(moveSlot(s, 4, 2, 2).order).toEqual([]);
    expect(positions([0, 1, 1, 3], 4)).toEqual([0, 1, 2, 3]);
    for (const bad of [[0, 1], [0, 0, 1, 2], [0, 1, 2, 4]]) expect(positions(bad, 4)).toEqual([0, 1, 2, 3]);
    expect([0, 25, 26, 27].map(tileLetter)).toEqual(['A', 'Z', 'AA', 'AB']);
  });

  it('choosing a layout keeps every camera on a tile', () => {
    // Cameras in the first and last tiles: Side by side moves the last onto the second tile.
    let s = chooseLayout(p('grid', 3), 4, 'side', [0, 3]);
    expect(s.layout).toBe('side');
    expect(shownSlots(s.layout, s.order, 4)).toEqual([0, 3]);
    expect(s.selected).toBe(3);
    // Back to 2 × 2: nothing moves.
    s = chooseLayout(s, 4, 'grid', [0, 3]);
    expect(positions(s.order, 4)).toEqual([0, 3, 2, 1]);
    expect(shownSlots(s.layout, s.order, 4)).toEqual([0, 3, 2, 1]);
  });

  it('a camera past the layout grows it or moves onto a shown tile', () => {
    let s = revealOccupied(p('side'), 4, [0, 2]);
    expect(s.layout).toBe('side');
    expect(shownSlots(s.layout, s.order, 4)).toEqual([0, 2]);
    // A third camera does not fit two tiles: the stage becomes 2 × 2.
    s = revealOccupied(s, 4, [0, 1, 2]);
    expect(s.layout).toBe('grid');
    expect(shownSlots(s.layout, s.order, 4)).toEqual(expect.arrayContaining([0, 1, 2]));
    // A selection off the shown tiles moves to the first camera shown.
    s = revealOccupied({ ...s, layout: 'side', selected: 3 }, 4, [1]);
    expect(shownSlots(s.layout, s.order, 4)).toContain(1);
    expect(s.selected).toBe(1);
    // A six-slot stage in 2 × 2 grows to 3 × 2 for a fifth camera; eight to 4 × 2 for a seventh.
    expect(revealOccupied(p('grid'), 6, [0, 1, 2, 3, 4]).layout).toBe('grid3x2');
    expect(revealOccupied(p('grid'), 8, [0, 1, 2, 3, 4, 5, 6]).layout).toBe('grid4x2');
    // Center stage shows every slot and never changes.
    const center = revealOccupied(p('center'), 4, [0, 1, 2, 3]);
    expect(center).toEqual({ layout: 'center', selected: 0, order: [] });
  });

  it('the first free slot follows the order', () => {
    expect(firstFreeSlot([2, 0, 3, 1], 4, (s) => s !== 2)).toBe(0);
    expect(firstFreeSlot([], 4, (s) => s > 1)).toBe(2);
    expect(firstFreeSlot([], 4, () => false)).toBeNull();
  });

  it('stored stages take the new layouts; remembered cameras that do not fit are dropped', () => {
    const cam = (slot: number, id: string): JournalCamera => ({ slot, id, name: id, model: 'osmo-pocket-3', experimental: false, lutEnabled: true });
    const stage = { version: 1, ssid: '', hotspot: false, layout: 'grid3x2', focusedIndex: 5, fill: false, cameras: [], pendingReset: [], remembered: [cam(0, 'a'), cam(7, 'b'), cam(0, 'c')] };
    expect(validateStage(stage, 6)).toMatchObject({ layout: 'grid3x2', remembered: [{ id: 'a' }] });
    expect(validateStage({ ...stage, layout: 'mosaic' }, 6)).toBeNull();
    expect(fittingCameras([cam(1, 'x'), cam(1, 'y'), cam(2, 'x')], 4).map((c) => c.id)).toEqual(['x']);
  });
});

describe('sightings and Reconnect last cameras (OpenCine 3c0c1c2a)', () => {
  const cam = (slot: number, id: string): JournalCamera => ({ slot, id, name: id, model: 'osmo-pocket-3', experimental: false, lutEnabled: true });

  it('a camera unheard for its lifetime leaves the list until heard again; one without a time stays', () => {
    const book = new SightingBook<{ id: string; lastSeen?: number }>();
    book.update([{ id: 'a', lastSeen: 100 }, { id: 'b', lastSeen: 100 }, { id: 'c' }], 0);
    // b is heard again at 5 s (its scanner clock moved); a is not.
    book.update([{ id: 'a', lastSeen: 100 }, { id: 'b', lastSeen: 5100 }, { id: 'c' }], 5_000);
    expect(book.fresh(SIGHTING_LIFETIME_MS).map((c) => c.id)).toEqual(['a', 'b', 'c']);
    expect(book.fresh(SIGHTING_LIFETIME_MS + 1).map((c) => c.id)).toEqual(['b', 'c']);
    expect(book.fresh(30_000).map((c) => c.id)).toEqual(['c']);
    book.update([{ id: 'a', lastSeen: 31_000 }, { id: 'b', lastSeen: 5100 }, { id: 'c' }], 31_000);
    expect(book.fresh(31_000).map((c) => c.id)).toEqual(['a', 'c']);
  });

  it('remembers the last stage that had cameras', () => {
    expect(rememberedCameras([], [cam(2, 'b'), cam(0, 'a')]).map((c) => c.id)).toEqual(['a', 'b']);
    expect(rememberedCameras([cam(1, 'x')], [cam(0, 'a')]).map((c) => c.id)).toEqual(['x']);
  });

  it('opens remembered cameras seen nearby, in their old slot when free, else the first free in order', () => {
    const remembered = [cam(0, 'a'), cam(1, 'b'), cam(2, 'c'), cam(3, 'd')];
    const plan = planReconnectLast({
      remembered,
      seen: (r) => r.id !== 'c',
      onStage: (id) => id === 'd',
      freeSlot: (s) => s !== 0,
      order: [3, 2, 1, 0],
      slots: 4,
    });
    // a's slot 0 is taken: it goes to the first free slot in the order (3); b keeps slot 1.
    expect(plan.map((e) => [e.record.id, e.slot])).toEqual([
      ['b', 1],
      ['a', 3],
    ]);
    expect(planReconnectLast({ remembered, seen: () => false, onStage: () => false, freeSlot: () => true, order: [], slots: 4 })).toEqual([]);
    // No free slot left: the rest wait.
    expect(planReconnectLast({ remembered, seen: () => true, onStage: () => false, freeSlot: (s) => s === 2, order: [], slots: 4 }).map((e) => e.record.id)).toEqual(['c']);
  });
});
