import { useState, type ReactNode } from 'react';
import { View, type GestureResponderEvent } from 'react-native';
import { splitBand, splitBoundaryAt, splitSpokenValue, SPLIT_STEP, ungradedRect, type SplitRect } from '@/core/monitor/lutSplit';
import { usePictureEffects } from '@/state/assists';
import { useLutSplit } from '@/state/lutSplit';
import type { PictureEffects } from '@modules/pocket-native/src/types';

/** A look is on: the display transform or a cube changes the picture, so a split shows something. */
export const isGraded = (effects: PictureEffects) => effects.lutId != null || effects.sourceColor !== 'rec709';

/** The same picture without the look (no display transform, no cube): the split's ungraded side. */
export function ungradedEffects(effects: PictureEffects): PictureEffects {
  return { ...effects, signal: effects.signal ?? effects.sourceColor, sourceColor: 'rec709', lutId: null, lutExposureStops: 0 };
}

/**
 * The LUT split on phones and in the browser: the graded picture, with the same picture drawn
 * without the look over its ungraded side, cut at the divider. `render` draws one picture
 * filling the view (the second one publishes no samples). The desktop app's shader draws its own
 * split from the effects instead.
 */
export function LutSplitPicture({ effects, rect, render }: { effects: PictureEffects; rect: SplitRect; render: (effects: PictureEffects, main: boolean) => ReactNode }) {
  const mode = useLutSplit((s) => s.mode);
  const at = useLutSplit((s) => s.at);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const cut = isGraded(effects) && rect.width > 1 ? ungradedRect(rect, mode, at) : null;
  return (
    <View style={{ flex: 1 }} pointerEvents="none" onLayout={(e) => setSize({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}>
      {render(effects, true)}
      {cut && size.width > 0 ? (
        <View style={{ position: 'absolute', left: cut.x, top: cut.y, width: cut.width, height: cut.height, overflow: 'hidden' }}>
          <View style={{ position: 'absolute', left: -cut.x, top: -cut.y, width: size.width, height: size.height }}>{render(ungradedEffects(effects), false)}</View>
        </View>
      ) : null}
    </View>
  );
}

const intersect = (a: SplitRect, b: SplitRect): SplitRect | null => {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const r = Math.min(a.x + a.width, b.x + b.width);
  const bt = Math.min(a.y + a.height, b.y + b.height);
  return r > x && bt > y ? { x, y, width: r - x, height: bt - y } : null;
};

/**
 * The LUT split's divider over the live picture: a thin line where the look stops, and a 44 pt
 * band along it to drag (screen readers step it 5 %). Nothing else takes touches.
 */
export function LutSplitHandle({ clip, picture, enabled }: { clip: SplitRect; picture: SplitRect; enabled: boolean }) {
  const mode = useLutSplit((s) => s.mode);
  const at = useLutSplit((s) => s.at);
  const setAt = useLutSplit((s) => s.setAt);
  const effects = usePictureEffects('live');
  const visible = intersect(picture, clip);
  if (mode === 'off' || !isGraded(effects) || !visible) return null;
  const band = splitBand(picture, mode, at);
  if (!band) return null;
  const down = mode === 'down';
  const line = down ? { left: band.x + band.width / 2 - 0.5, top: visible.y, width: 1, height: visible.height } : { left: visible.x, top: band.y + band.height / 2 - 0.5, width: visible.width, height: 1 };
  const drag = (e: GestureResponderEvent) =>
    setAt(down ? splitBoundaryAt(e.nativeEvent.pageX, picture.x, picture.width) : splitBoundaryAt(e.nativeEvent.pageY, picture.y, picture.height));
  const clipped = intersect(band, visible);
  return (
    <>
      <View pointerEvents="none" style={{ position: 'absolute', ...line, backgroundColor: 'rgba(255,255,255,0.55)' }} />
      {enabled && clipped ? (
        <View
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel="Split divider"
          accessibilityValue={{ text: splitSpokenValue(mode, at) }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={(e) => setAt(at + (e.nativeEvent.actionName === 'increment' ? SPLIT_STEP : -SPLIT_STEP))}
          testID="lut-split-divider"
          onStartShouldSetResponder={() => true}
          onMoveShouldSetResponder={() => true}
          onResponderTerminationRequest={() => false}
          onResponderMove={drag}
          style={{ position: 'absolute', left: clipped.x, top: clipped.y, width: clipped.width, height: clipped.height }}
        />
      ) : null}
    </>
  );
}
