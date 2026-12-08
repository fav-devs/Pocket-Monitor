import { ZoomInAreaIcon, ZoomOutAreaIcon } from '@hugeicons/core-free-icons';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { useCamera, useCameraSession } from '@/camera';
import { fonts, radius, spacing, type ThemeColors, useTheme, useThemedStyles } from '@/constants/theme';
import { Icon } from '@/components/icon';
import { Squircle } from '@/components/squircle';
import { SMOOTH_ZOOM_SPEEDS, smoothZoomRate, ZOOM_AB_MAX_S, ZOOM_AB_MIN_S, ZOOM_AB_STEP_S, ZoomAB, ZoomPresets } from '@/core/zoom/zoomRamp';
import { FieldLabel, Hint, ModeBar, StepperRow } from '../capture/controls';
import { isDigitalZoom, zoomCaption, zoomLabel } from '../format';
import { haptics } from '../haptics';
import { ZOOM_RAMP_CHOICES, rampLabel, useZoomPresets } from '../liveUiStore';
import { cancelZoomRamp, rampZoom, runZoomAB, unitToZoom, useZoomRun, zoomToUnit } from './zoom';
import { useZoomPanel } from './zoomPanelStore';

const THUMB = 22;

/** `MonitorZoomRulerChrome`: drag along the log-scale ruler for continuous zoom. */
function ZoomRuler() {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const session = useCameraSession();
  const zoom = useCamera((s) => s.zoom);
  const [width, setWidth] = useState(240);
  const widthRef = useRef(width);
  widthRef.current = width;
  const lastSend = useRef(0);
  const opticalU = zoomToUnit(zoom, Math.min(zoom.max, Math.max(zoom.min, zoom.opticalMax)));
  const u = zoomToUnit(zoom, zoom.factor);

  const pan = useMemo(() => {
    const send = (x: number, force = false) => {
      const now = Date.now();
      if (!force && now - lastSend.current < 50) return;
      lastSend.current = now;
      const z = session.getState().zoom;
      cancelZoomRamp();
      const unit = Math.min(1, Math.max(0, x / Math.max(1, widthRef.current)));
      session.control.setZoom(Math.round(unitToZoom(z, unit) * 10) / 10).catch(() => {});
    };
    return Gesture.Pan()
      .runOnJS(true)
      .minDistance(0)
      .onBegin((e) => send(e.x, true))
      .onUpdate((e) => send(e.x))
      .onEnd((e) => send(e.x, true));
  }, [session]);

  return (
    <GestureDetector gesture={pan}>
      <View
        collapsable={false}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Continuous zoom"
        accessibilityValue={{ text: zoomLabel(zoom.factor) }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) => {
          // A tenth of the ruler per swipe, as the zoom chip does.
          const z = session.getState().zoom;
          const next = Math.min(1, Math.max(0, zoomToUnit(z, z.factor) + (e.nativeEvent.actionName === 'increment' ? 0.1 : -0.1)));
          cancelZoomRamp();
          session.control.setZoom(Math.round(unitToZoom(z, next) * 10) / 10).catch(() => {});
        }}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        style={styles.ruler}
      >
        <View style={styles.track}>
          <View style={[styles.digital, { left: opticalU * width, backgroundColor: colors.warning }]} />
          <View style={[styles.fill, { width: u * width }]} />
        </View>
        {zoom.stops.map((s) => {
          const x = zoomToUnit(zoom, s) * width;
          return (
            <View key={s} pointerEvents="none" style={[styles.stop, { left: x - 14 }]}>
              <View style={styles.stopTick} />
              <Text style={styles.stopLabel}>{s}×</Text>
            </View>
          );
        })}
        <View pointerEvents="none" style={[styles.thumb, { left: u * width - THUMB / 2 }]} />
      </View>
    </GestureDetector>
  );
}

/**
 * Continuous zoom with the preset strip (`MonitorZoomDial`, `MonitorZoomPresetStrip`): tap a
 * preset to go (over the ramp time), hold to save the current zoom there. Shown in a Sheet.
 */
export function MonitorZoomDial() {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const session = useCameraSession();
  const zoom = useCamera((s) => s.zoom);
  const { slots, rampSeconds, save, setRamp } = useZoomPresets();
  const caption = zoomCaption(zoom.factor, zoom.opticalMax, zoom.stops);
  const digital = isDigitalZoom(zoom.factor, zoom.opticalMax);
  const rampIndex = ZOOM_RAMP_CHOICES.indexOf(rampSeconds);

  return (
    <View style={styles.stack}>
      <View style={styles.readout}>
        <Text style={[styles.value, digital && { color: colors.warning }]}>{zoomLabel(zoom.factor)}</Text>
        <Text style={[styles.caption, digital && { color: colors.warning }]}>{caption}</Text>
      </View>
      <ZoomRuler />
      <View style={styles.group}>
        <FieldLabel>Presets · hold to save</FieldLabel>
        <View style={styles.presets}>
          {slots.map((slot, i) => {
            const target = ZoomPresets.target(slots, i, zoom.max);
            const usable = target != null;
            return (
              <Pressable
                key={i}
                accessibilityRole="button"
                accessibilityLabel={slot != null ? `Zoom preset ${i + 1}, ${zoomLabel(slot)}` : `Empty zoom preset ${i + 1}`}
                accessibilityHint="Hold to save the current zoom here"
                onPress={() => {
                  if (target == null) return;
                  haptics.selection();
                  rampZoom(session, target, rampSeconds);
                }}
                onLongPress={() => {
                  haptics.medium();
                  save(i, session.getState().zoom.factor);
                }}
                delayLongPress={450}
                style={({ pressed }) => [
                  styles.preset,
                  slot == null && styles.presetEmpty,
                  slot != null && !usable && styles.faint,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.presetLabel, slot == null && styles.presetLabelEmpty]}>{slot != null ? zoomLabel(slot) : `P${i + 1}`}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      <StepperRow
        title="Preset ramp"
        value={rampLabel(rampSeconds)}
        minusLabel="Shorter ramp"
        plusLabel="Longer ramp"
        minusDisabled={rampIndex <= 0}
        plusDisabled={rampIndex >= ZOOM_RAMP_CHOICES.length - 1}
        onMinus={() => setRamp(ZOOM_RAMP_CHOICES[Math.max(0, rampIndex - 1)])}
        onPlus={() => setRamp(ZOOM_RAMP_CHOICES[Math.min(ZOOM_RAMP_CHOICES.length - 1, rampIndex + 1)])}
      />
      <SmoothZoom />
      <TimedRamp />
    </View>
  );
}

const SPEED_LABEL = { slow: 'Slow', normal: 'Normal', fast: 'Fast' } as const;

/** Hold W or T to zoom at the chosen speed (the body's continuous zoom); let go to stop. */
function SmoothZoom() {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const session = useCameraSession();
  const { speed, setSpeed } = useZoomPanel();
  const [held, setHeld] = useState<1 | -1 | null>(null);
  const heldRef = useRef(held);
  heldRef.current = held;
  // Closing the panel mid-hold must not leave the lens moving.
  useEffect(
    () => () => {
      if (heldRef.current != null) session.control.zoomBy(0);
    },
    [session],
  );
  const key = (direction: 1 | -1) => {
    const on = held === direction;
    const label = direction > 0 ? 'Zoom in' : 'Zoom out';
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}, hold`}
        onPressIn={() => {
          cancelZoomRamp();
          haptics.light();
          setHeld(direction);
          session.control.zoomBy(smoothZoomRate(speed, direction));
        }}
        onPressOut={() => {
          setHeld(null);
          session.control.zoomBy(0);
        }}
        style={styles.holdKey}
      >
        <Squircle width={52} height={44} radius={14} color={on ? colors.ink : colors.surface}>
          <Icon icon={direction > 0 ? ZoomInAreaIcon : ZoomOutAreaIcon} size={22} color={on ? colors.inkForeground : colors.foreground} strokeWidth={on ? 2 : 1.7} />
        </Squircle>
      </Pressable>
    );
  };
  return (
    <View style={styles.group}>
      <FieldLabel>Smooth zoom · hold</FieldLabel>
      <View style={styles.smoothRow}>
        {key(-1)}
        <View style={styles.flex}>
          <ModeBar
            accessibilityLabel="Smooth zoom speed"
            tabs={SMOOTH_ZOOM_SPEEDS.map((s) => SPEED_LABEL[s])}
            selected={SMOOTH_ZOOM_SPEEDS.indexOf(speed)}
            onSelect={(i) => setSpeed(SMOOTH_ZOOM_SPEEDS[i])}
          />
        </View>
        {key(1)}
      </View>
    </View>
  );
}

/** A zoom point of the timed ramp: the slot, its amount, and Set (the current zoom). */
function RampPoint({ slot, value, disabled }: { slot: 'a' | 'b'; value: number | null; disabled: boolean }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const session = useCameraSession();
  const setPoint = useZoomPanel((s) => s.setPoint);
  const max = useCamera((s) => s.zoom.max);
  const name = slot.toUpperCase();
  const set = value != null;
  const past = set && value > max + 0.05;
  return (
    <View style={[styles.point, disabled && styles.faint]}>
      <Squircle width={36} height={36} radius={12} color={set ? colors.ink : colors.surface}>
        <Text style={[styles.slot, set && { color: colors.inkForeground }]}>{name}</Text>
      </Squircle>
      <Text numberOfLines={1} style={[styles.pointValue, !set && styles.pointUnset, past && { color: colors.warning }]}>
        {set ? zoomLabel(value) : 'Not set'}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Set zoom ${name} to the current zoom`}
        disabled={disabled}
        hitSlop={4}
        onPress={() => {
          haptics.medium();
          setPoint(slot, session.getState().zoom.factor);
        }}
        style={({ pressed }) => [styles.setKey, !set && styles.setKeyPrimary, pressed && styles.pressed]}
      >
        <Text style={[styles.setLabel, !set && styles.setLabelPrimary]}>{set ? 'Reset' : 'Set'}</Text>
      </Pressable>
    </View>
  );
}

/** Timed ramp: zoom from A to B (or back) over the chosen time, linearly. */
function TimedRamp() {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const session = useCameraSession();
  const { a, b, seconds, setSeconds } = useZoomPanel();
  const run = useZoomRun((s) => s.run);
  const [error, setError] = useState<string | null>(null);
  const timed = run != null && run.kind !== 'preset';
  const ready = a != null && b != null && Math.abs(a - b) >= 0.05;
  const go = (kind: 'ab' | 'ba') => {
    haptics.medium();
    const why = kind === 'ab' ? runZoomAB(session, a, b, seconds, 'ab') : runZoomAB(session, b, a, seconds, 'ba');
    setError(why);
  };
  const runKey = (kind: 'ab' | 'ba') => {
    const label = kind === 'ab' ? 'A → B' : 'B → A';
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Zoom ${label} over ${ZoomAB.secondsLabel(seconds)}`}
        accessibilityState={{ disabled: !ready }}
        disabled={!ready}
        onPress={() => go(kind)}
        style={({ pressed }) => [styles.runKey, { backgroundColor: kind === 'ab' ? colors.ink : colors.surface }, !ready && styles.faint, pressed && styles.pressed]}
      >
        <Text style={[styles.runLabel, { color: kind === 'ab' ? colors.inkForeground : colors.foreground }]}>{label}</Text>
      </Pressable>
    );
  };
  return (
    <View style={styles.group}>
      <FieldLabel>Timed ramp</FieldLabel>
      <View style={styles.points}>
        <RampPoint slot="a" value={a} disabled={timed} />
        <RampPoint slot="b" value={b} disabled={timed} />
      </View>
      <StepperRow
        title="Time"
        value={ZoomAB.secondsLabel(seconds)}
        valueLabel={`Ramp time ${seconds} seconds`}
        minusLabel="Shorter"
        plusLabel="Longer"
        disabled={timed}
        minusDisabled={seconds <= ZOOM_AB_MIN_S}
        plusDisabled={seconds >= ZOOM_AB_MAX_S}
        onMinus={() => setSeconds(seconds - (seconds > 10 ? 1 : ZOOM_AB_STEP_S))}
        onPlus={() => setSeconds(seconds + (seconds >= 10 ? 1 : ZOOM_AB_STEP_S))}
      />
      {timed ? (
        <View style={styles.progress}>
          <Text style={styles.progressLabel}>
            {run.phase === 'approach' ? `To ${run.kind === 'ab' ? 'A' : 'B'}…` : `${run.kind === 'ab' ? 'A → B' : 'B → A'} ${Math.round(run.progress * 100)}%`}
          </Text>
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${Math.round(run.progress * 100)}%` }]} />
          </View>
        </View>
      ) : null}
      {error && !timed ? <Hint tone="warning">{error}</Hint> : null}
      <View style={styles.runRow}>
        {timed ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Stop the zoom ramp"
            onPress={() => {
              haptics.heavy();
              cancelZoomRamp();
            }}
            style={({ pressed }) => [styles.runKey, { backgroundColor: colors.dotPink }, pressed && styles.pressed]}
          >
            <Text style={[styles.runLabel, { color: '#ffffff' }]}>Stop</Text>
          </Pressable>
        ) : (
          <>
            {runKey('ab')}
            {runKey('ba')}
          </>
        )}
      </View>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return {
    stack: { gap: spacing.md },
    group: { gap: spacing.sm },
    readout: { flexDirection: 'row' as const, alignItems: 'baseline' as const, gap: spacing.sm },
    value: { fontFamily: fonts.bold, fontSize: 28, color: colors.foreground, fontVariant: ['tabular-nums' as const] },
    caption: { fontFamily: fonts.semibold, fontSize: 11, letterSpacing: 1.2, color: colors.mutedForeground },
    ruler: { height: 52, justifyContent: 'flex-start' as const, paddingTop: 14, marginHorizontal: THUMB / 2 },
    track: { height: 6, borderRadius: 3, backgroundColor: colors.surfaceStrong, overflow: 'hidden' as const },
    digital: { position: 'absolute' as const, right: 0, top: 0, bottom: 0, opacity: 0.22 },
    fill: { height: 6, borderRadius: 3, backgroundColor: colors.ink },
    stop: { position: 'absolute' as const, top: 24, width: 28, alignItems: 'center' as const },
    stopTick: { width: 1.5, height: 6, borderRadius: 1, backgroundColor: colors.borderStrong },
    stopLabel: { marginTop: 3, fontFamily: fonts.medium, fontSize: 11, color: colors.mutedForeground },
    thumb: {
      position: 'absolute' as const,
      top: 6,
      width: THUMB,
      height: THUMB,
      borderRadius: THUMB / 2,
      backgroundColor: colors.background,
      borderWidth: 2,
      borderColor: colors.ink,
    },
    presets: { flexDirection: 'row' as const, gap: spacing.sm },
    preset: {
      flex: 1,
      minHeight: 44,
      borderRadius: radius.md - 2,
      alignItems: 'center' as const,
      justifyContent: 'center' as const,
      backgroundColor: colors.surface,
    },
    presetEmpty: { backgroundColor: 'transparent', borderWidth: 1, borderStyle: 'dashed' as const, borderColor: colors.borderStrong },
    presetLabel: { fontFamily: fonts.semibold, fontSize: 14, color: colors.foreground, fontVariant: ['tabular-nums' as const] },
    presetLabelEmpty: { color: colors.mutedForeground },
    faint: { opacity: 0.4 },
    pressed: { opacity: 0.7 },
    flex: { flex: 1, minWidth: 0 },
    smoothRow: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: spacing.sm },
    holdKey: { minWidth: 52, minHeight: 44, alignItems: 'center' as const, justifyContent: 'center' as const },
    points: { gap: spacing.xs },
    point: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: spacing.sm + 2, minHeight: 44 },
    slot: { fontFamily: fonts.bold, fontSize: 14, color: colors.foreground },
    pointValue: { flex: 1, fontFamily: fonts.semibold, fontSize: 15, color: colors.foreground, fontVariant: ['tabular-nums' as const] },
    pointUnset: { color: colors.mutedForeground, fontFamily: fonts.medium },
    setKey: {
      minWidth: 64,
      height: 36,
      paddingHorizontal: 12,
      borderRadius: 12,
      alignItems: 'center' as const,
      justifyContent: 'center' as const,
      backgroundColor: colors.surface,
    },
    setKeyPrimary: { backgroundColor: colors.ink },
    setLabel: { fontFamily: fonts.semibold, fontSize: 13, color: colors.foreground },
    setLabelPrimary: { color: colors.inkForeground },
    runRow: { flexDirection: 'row' as const, gap: spacing.sm },
    runKey: { flex: 1, minHeight: 48, borderRadius: radius.md, alignItems: 'center' as const, justifyContent: 'center' as const },
    runLabel: { fontFamily: fonts.semibold, fontSize: 15 },
    progress: { gap: 6 },
    progressLabel: { fontFamily: fonts.medium, fontSize: 13, color: colors.mutedForeground, fontVariant: ['tabular-nums' as const] },
    progressTrack: { height: 4, borderRadius: 2, backgroundColor: colors.surfaceStrong, overflow: 'hidden' as const },
    progressFill: { height: 4, borderRadius: 2, backgroundColor: colors.primary },
  };
}
