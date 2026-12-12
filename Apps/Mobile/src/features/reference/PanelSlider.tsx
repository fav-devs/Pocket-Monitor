import { useRef, useState } from 'react';
import { Text, View, type GestureResponderEvent } from 'react-native';
import { monitorPanel as P } from '@/constants/monitor';
import { fonts, useThemedStyles } from '@/constants/theme';

/**
 * A slider for the live view's dark panels (fixed dark colours, like the rest of the panel kit):
 * a label and its value over a 44 pt track. Drags hold the touch, so the panel's scroll does not
 * take it, and screen readers step it.
 */
export function PanelSlider({
  label,
  value,
  min,
  max,
  step,
  format,
  onChange,
  disabled,
  testID,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
  onChange: (value: number) => void;
  disabled?: boolean;
  testID?: string;
}) {
  const styles = useThemedStyles(createStyles);
  const [width, setWidth] = useState(0);
  const origin = useRef({ local: 0, page: 0 });
  const span = max - min || 1;
  const clamped = Math.min(max, Math.max(min, value));
  const fraction = (clamped - min) / span;
  const snap = (v: number) => Math.min(max, Math.max(min, Math.round((v - min) / step) * step + min));
  const at = (x: number) => snap(min + (width > 0 ? Math.min(1, Math.max(0, x / width)) : fraction) * span);
  const grant = (e: GestureResponderEvent) => {
    origin.current = { local: e.nativeEvent.locationX, page: e.nativeEvent.pageX };
    onChange(at(e.nativeEvent.locationX));
  };
  const move = (e: GestureResponderEvent) => onChange(at(origin.current.local + e.nativeEvent.pageX - origin.current.page));
  return (
    <View style={[styles.wrap, disabled && styles.dim]} testID={testID}>
      <View style={styles.head}>
        <Text style={styles.label}>{label}</Text>
        <Text style={styles.value}>{format(clamped)}</Text>
      </View>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityValue={{ min, max, now: clamped, text: format(clamped) }}
        accessibilityState={{ disabled }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) => onChange(snap(clamped + (e.nativeEvent.actionName === 'increment' ? step : -step)))}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        onStartShouldSetResponder={() => !disabled}
        onMoveShouldSetResponder={() => !disabled}
        onResponderTerminationRequest={() => false}
        onResponderGrant={grant}
        onResponderMove={move}
        style={styles.track}
      >
        <View pointerEvents="none" style={styles.rail}>
          <View style={[styles.fill, { width: `${fraction * 100}%` }]} />
        </View>
        <View pointerEvents="none" style={[styles.thumb, { left: fraction * Math.max(0, width) - 10 }]} />
      </View>
    </View>
  );
}

function createStyles() {
  return {
    wrap: { paddingHorizontal: 16, paddingTop: 6 },
    head: { flexDirection: 'row' as const, alignItems: 'center' as const, minHeight: 20 },
    label: { flex: 1, fontFamily: fonts.semibold, fontSize: 13, color: P.muted },
    value: { fontFamily: fonts.medium, fontSize: 13, color: P.text, fontVariant: ['tabular-nums' as const] },
    track: { height: 44, justifyContent: 'center' as const },
    rail: { height: 4, borderRadius: 2, backgroundColor: P.switchOff, overflow: 'hidden' as const },
    fill: { height: 4, backgroundColor: P.chosen },
    thumb: { position: 'absolute' as const, top: 12, width: 20, height: 20, borderRadius: 10, backgroundColor: '#ffffff' },
    dim: { opacity: 0.4 },
  };
}
