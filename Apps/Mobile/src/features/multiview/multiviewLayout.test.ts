import { describe, expect, it } from 'vitest';
import { intersects, isEmptyRect, maxX, maxY, type Rect } from '@/features/live/layout/fieldMonitorLayout';
import { addChoices } from './addChoices';
import { computeMultiviewLayout, type Arrangement } from './multiviewLayout';

const VIEWPORTS = [
  { name: 'phone landscape', width: 844, height: 390, safeArea: { top: 0, leading: 47, bottom: 21, trailing: 47 } },
  { name: 'phone portrait', width: 390, height: 844, safeArea: { top: 47, leading: 0, bottom: 34, trailing: 0 } },
  { name: 'tablet landscape', width: 1366, height: 1024, safeArea: { top: 24, leading: 0, bottom: 20, trailing: 0 } },
  { name: 'tablet portrait', width: 1024, height: 1366, safeArea: { top: 24, leading: 0, bottom: 20, trailing: 0 } },
];

const inside = (r: Rect, w: number, h: number) => r.x >= -0.5 && r.y >= -0.5 && maxX(r) <= w + 0.5 && maxY(r) <= h + 0.5;

describe('computeMultiviewLayout', () => {
  for (const vp of VIEWPORTS) {
    for (const arrangement of ['grid', 'center'] as Arrangement[]) {
      for (const selected of [0, 2]) {
        it(`${vp.name} ${arrangement} selected ${selected}: four separate tiles clear of the chrome`, () => {
          const l = computeMultiviewLayout({ ...vp, arrangement, selected, valueCount: 7 });
          expect(l.tiles).toHaveLength(4);
          l.tiles.forEach((t) => {
            expect(isEmptyRect(t)).toBe(false);
            expect(inside(t, vp.width, vp.height)).toBe(true);
          });
          for (let a = 0; a < 4; a++) for (let b = a + 1; b < 4; b++) expect(intersects(l.tiles[a], l.tiles[b])).toBe(false);
          const chrome = [l.record, l.exit, l.layoutButton, l.fitButton, l.cameraButton, l.addButton];
          chrome.forEach((c) => {
            expect(inside(c, vp.width, vp.height)).toBe(true);
            l.tiles.forEach((t) => expect(intersects(c, t)).toBe(false));
          });
          if (arrangement === 'center') {
            expect(l.main).toBe(selected);
            const main = l.tiles[selected];
            // The selected camera is the large one, and keeps 16:9.
            l.tiles.forEach((t, i) => i !== selected && expect(t.width * t.height).toBeLessThan(main.width * main.height));
            expect(main.width / main.height).toBeCloseTo(16 / 9, 3);
            // Its readouts sit clear of every picture.
            expect(isEmptyRect(l.values)).toBe(false);
            l.tiles.forEach((t) => expect(intersects(l.values, t)).toBe(false));
            expect(isEmptyRect(l.zoom)).toBe(false);
          } else {
            expect(l.main).toBeNull();
            expect(isEmptyRect(l.values)).toBe(true);
          }
        });
      }
    }
  }

  it('phone portrait grid is four full-width rows; tablets use 2 × 2', () => {
    const phone = computeMultiviewLayout({ width: 390, height: 844, arrangement: 'grid', selected: 0 });
    expect(new Set(phone.tiles.map((t) => Math.round(t.x))).size).toBe(1);
    expect(phone.tiles[0].width).toBeCloseTo(358, 0);
    const tablet = computeMultiviewLayout({ width: 1024, height: 1366, arrangement: 'grid', selected: 0 });
    expect(new Set(tablet.tiles.map((t) => Math.round(t.x))).size).toBe(2);
    const landscape = computeMultiviewLayout({ width: 844, height: 390, arrangement: 'grid', selected: 0 });
    expect(landscape.tiles[0].width / landscape.tiles[0].height).toBeCloseTo(16 / 9, 3);
  });

  // Wave 2 (OpenCine de3c4ba3, MultiviewPresentationLayoutTests).
  for (const vp of VIEWPORTS) {
    for (const arrangement of ['side', 'grid', 'grid3x2', 'grid4x2', 'center'] as Arrangement[]) {
      for (const slots of [4, 6, 8]) {
        it(`${vp.name} ${arrangement} ${slots} slots: shown tiles apart, inside and clear of the chrome`, () => {
          const l = computeMultiviewLayout({ ...vp, arrangement, selected: 1, slots, valueCount: 7 });
          expect(l.tiles).toHaveLength(slots);
          const shown = l.tiles.filter((t) => !isEmptyRect(t));
          const capacity = { side: 2, grid: 4, grid3x2: 6, grid4x2: slots, center: slots }[arrangement];
          expect(shown).toHaveLength(Math.min(capacity, slots));
          shown.forEach((t, i) => {
            expect(inside(t, vp.width, vp.height)).toBe(true);
            shown.slice(i + 1).forEach((o) => expect(intersects(t, o)).toBe(false));
            [l.record, l.exit, l.network, l.layoutButton, l.fitButton, l.cameraButton, l.addButton, l.tcButton].forEach((c) => expect(intersects(c, t)).toBe(false));
          });
        });
      }
    }
  }

  it('side by side shows two 16:9 feeds, centred, and hides the rest', () => {
    const vp = { width: 852, height: 393, safeArea: { top: 0, leading: 59, bottom: 21, trailing: 0 } };
    const side = computeMultiviewLayout({ ...vp, arrangement: 'side', selected: 0 });
    const grid = computeMultiviewLayout({ ...vp, arrangement: 'grid', selected: 0 });
    const [a, b] = side.tiles;
    expect(a.y).toBeCloseTo(b.y, 6);
    expect(b.x).toBeGreaterThan(maxX(a));
    expect(a.width / a.height).toBeCloseTo(16 / 9, 3);
    // Our 2 × 2 cells keep 16:9 (upstream's fill the stage), so a pair is at least as large.
    expect(a.width * a.height).toBeGreaterThanOrEqual(grid.tiles[0].width * grid.tiles[0].height - 0.01);
    // The pair sits centred in the stage.
    expect((a.y + maxY(b)) / 2).toBeCloseTo(side.stage.y + side.stage.height / 2, 3);
    expect(isEmptyRect(side.tiles[2]) && isEmptyRect(side.tiles[3])).toBe(true);
    const portrait = computeMultiviewLayout({ width: 393, height: 852, safeArea: { top: 59, leading: 0, bottom: 34, trailing: 0 }, arrangement: 'side', selected: 1 });
    expect(portrait.tiles[0].x).toBeCloseTo(portrait.tiles[1].x, 6);
    expect(portrait.tiles[1].y).toBeGreaterThan(maxY(portrait.tiles[0]));
    expect(portrait.tiles[0].width / portrait.tiles[0].height).toBeCloseTo(16 / 9, 3);
  });

  it('3 × 2 and 4 × 2 turn in portrait, and 4 × 2 adds rows', () => {
    const cols = (l: ReturnType<typeof computeMultiviewLayout>) => new Set(l.tiles.filter((t) => !isEmptyRect(t)).map((t) => Math.round(t.x))).size;
    const rows = (l: ReturnType<typeof computeMultiviewLayout>) => new Set(l.tiles.filter((t) => !isEmptyRect(t)).map((t) => Math.round(t.y))).size;
    const wide = computeMultiviewLayout({ width: 1194, height: 834, arrangement: 'grid3x2', selected: 0, slots: 6 });
    expect([cols(wide), rows(wide)]).toEqual([3, 2]);
    const tall = computeMultiviewLayout({ width: 834, height: 1194, arrangement: 'grid3x2', selected: 0, slots: 6 });
    expect([cols(tall), rows(tall)]).toEqual([2, 3]);
    const eight = computeMultiviewLayout({ width: 1194, height: 834, arrangement: 'grid4x2', selected: 0, slots: 8 });
    expect([cols(eight), rows(eight)]).toEqual([4, 2]);
    const twelve = computeMultiviewLayout({ width: 1194, height: 834, arrangement: 'grid4x2', selected: 0, slots: 12 });
    expect([cols(twelve), rows(twelve)]).toEqual([4, 3]);
    const grid = computeMultiviewLayout({ width: 1194, height: 834, arrangement: 'grid', selected: 0, slots: 6 });
    expect(grid.tiles.slice(0, 4).every((t) => !isEmptyRect(t))).toBe(true);
    expect(isEmptyRect(grid.tiles[4]) && isEmptyRect(grid.tiles[5])).toBe(true);
  });

  it('the drag order places each slot at its position', () => {
    const plain = computeMultiviewLayout({ width: 852, height: 393, arrangement: 'grid', selected: 0 });
    const moved = computeMultiviewLayout({ width: 852, height: 393, arrangement: 'grid', selected: 0, order: [2, 0, 3, 1] });
    expect(moved.tiles[2]).toEqual(plain.tiles[0]);
    expect(moved.tiles[0]).toEqual(plain.tiles[1]);
    expect(moved.tiles[3]).toEqual(plain.tiles[2]);
    expect(moved.tiles[1]).toEqual(plain.tiles[3]);
    const pair = computeMultiviewLayout({ width: 852, height: 393, arrangement: 'side', selected: 2, order: [2, 0, 3, 1] });
    expect(pair.tiles[2].x).toBeLessThan(pair.tiles[0].x);
    expect(isEmptyRect(pair.tiles[1]) && isEmptyRect(pair.tiles[3])).toBe(true);
    for (const [width, height] of [
      [852, 393],
      [393, 852],
    ]) {
      const c = computeMultiviewLayout({ width, height, arrangement: 'center', selected: 0, order: [0, 3, 1, 2] });
      const strip = [3, 1, 2].map((s) => c.tiles[s].y);
      expect(strip).toEqual([...strip].sort((a, b) => a - b));
    }
    for (const order of [[0, 1], [0, 0, 1, 2], [0, 1, 2, 4]]) expect(computeMultiviewLayout({ width: 852, height: 393, arrangement: 'grid', selected: 0, order })).toEqual(plain);
  });

  it('center stage lists the cameras and one empty tile, not every empty slot', () => {
    const occupied = [true, false, true, false, false, true, false, false];
    for (const [width, height] of [[1440, 900], [393, 852], [852, 393]]) {
      const l = computeMultiviewLayout({ width, height, arrangement: 'center', selected: 0, slots: 8, occupied, order: [0, 3, 1, 2, 4, 5, 6, 7] });
      const shown = l.tiles.flatMap((t, slot) => (t.width > 0 ? [slot] : []));
      // The cameras (0, 2, 5) and the first empty slot in the drag order (3).
      expect(shown).toEqual([0, 2, 3, 5]);
    }
  });

  it('docks sheets beside the picture in landscape and under it in portrait', () => {
    expect(computeMultiviewLayout({ width: 844, height: 390, arrangement: 'center', selected: 0 }).sheet.dock).not.toBeNull();
    const p = computeMultiviewLayout({ width: 390, height: 844, arrangement: 'center', selected: 0 });
    expect(p.sheet.dock).toBeNull();
    expect(p.sheet.topInset).toBeGreaterThanOrEqual(maxY(p.tiles[0]));
  });
});


describe('addChoices', () => {
  it('lists saved cameras on the network first, then cameras to move, skipping the stage', () => {
    const groups = addChoices(
      [
        { id: 'a', name: 'A', model: 'osmo-pocket-3', path: { kind: 'station', ssid: 'Studio', host: '10.0.0.4' } },
        { id: 'b', name: 'B', model: 'osmo-nano', path: { kind: 'softap', ssid: 'OsmoNano-1' } },
        { id: 'c', name: 'C', model: 'osmo-pocket-4', path: { kind: 'station', ssid: 'Studio' } },
      ],
      [
        { id: 'b', name: 'B', model: 'osmo-nano', rssi: -50, pairable: true, saved: true },
        { id: 'd', name: 'D', model: 'osmo-pocket-4-pro', rssi: -60, pairable: true, saved: false },
      ],
      { ssid: 'Studio', hotspot: false },
      ['c'],
    );
    expect(groups.onNetwork.map((g) => [g.camera.id, g.camera.path])).toEqual([['a', { kind: 'station', ssid: 'Studio', host: '10.0.0.4' }]]);
    expect(groups.toMove.map((g) => g.camera.id)).toEqual(['b', 'd']);
    expect(groups.toMove[0].camera.path).toEqual({ kind: 'station', ssid: 'Studio' });
  });
});
