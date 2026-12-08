import { describe, expect, it } from 'vitest';
import { FOCUS_BOX_HIT_MARGIN, focusBoxRect, hitsFocusBox } from './focusBox';
import { MonitorRotationHold, orientationName } from './rotationHold';

describe('focus box', () => {
  it('sits on the focus point, centred by default, inside the picture', () => {
    // 800 × 450: side round(450 × 0.17) = 77.
    expect(focusBoxRect(800, 450, null)).toEqual({ x: 400 - 38.5, y: 225 - 38.5, width: 77, height: 77 });
    expect(focusBoxRect(800, 450, { x: 0.25, y: 0.5 })).toEqual({ x: 200 - 38.5, y: 225 - 38.5, width: 77, height: 77 });
    // Corners keep the box 4 pt inside.
    expect(focusBoxRect(800, 450, { x: 0, y: 1 })).toEqual({ x: 4, y: 450 - 77 - 4, width: 77, height: 77 });
  });

  // OpenPocketCine `testPressOnTheFocusBoxHitsItWithAFingersMargin`, on Pocket Monitor's box.
  it('a press on the box hits it with a finger’s margin', () => {
    const box = focusBoxRect(800, 450, { x: 0.25, y: 0.5 }); // 161.5…238.5 × 186.5…263.5
    expect(hitsFocusBox(200, 225, box)).toBe(true);
    expect(hitsFocusBox(238.5 + FOCUS_BOX_HIT_MARGIN, 186.5 - FOCUS_BOX_HIT_MARGIN, box)).toBe(true);
    expect(hitsFocusBox(238.5 + FOCUS_BOX_HIT_MARGIN + 1, 225, box)).toBe(false);
    expect(hitsFocusBox(200, 263.5 + FOCUS_BOX_HIT_MARGIN + 1, box)).toBe(false);
    expect(hitsFocusBox(600, 225, box)).toBe(false);
  });
});

// OpenCine `MonitorRotationHoldTests`.
describe('MonitorRotationHold', () => {
  it('captures once on lock, keeps it through turns, drops it on unlock', () => {
    const hold = new MonitorRotationHold<string>();
    expect(hold.update(false, 'landscape-left')).toBe(false);
    expect(hold.held).toBeNull();
    expect(hold.update(true, 'landscape-left')).toBe(true);
    expect(hold.held).toBe('landscape-left');
    expect(hold.update(true, 'landscape-right')).toBe(false);
    expect(hold.held).toBe('landscape-left');
    expect(hold.update(false, 'landscape-right')).toBe(true);
    expect(hold.held).toBeNull();
  });

  it('waits for a known orientation while locked', () => {
    const hold = new MonitorRotationHold<string>();
    expect(hold.update(true, null)).toBe(false);
    expect(hold.held).toBeNull();
    expect(hold.update(true, 'portrait-up')).toBe(true);
    expect(hold.held).toBe('portrait-up');
  });

  it('names Expo orientations; unknown is null', () => {
    expect([0, 1, 2, 3, 4, 9].map(orientationName)).toEqual([null, 'portrait-up', 'portrait-down', 'landscape-left', 'landscape-right', null]);
  });
});
