import { Add01Icon, EyeIcon, MoreHorizontalIcon, RefreshIcon } from '@hugeicons/core-free-icons';
import { memo, useMemo, useState } from 'react';
import { Pressable, Text, View, type LayoutRectangle } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { CameraSessionScope, useCamera, useCameraSession } from '@/camera';
import type { TileLook, TileSnapshot } from '@/camera/multiview/types';
import { WatcherCameraSession } from '@/camera/watcher/WatcherCameraSession';
import { Icon } from '@/components/icon';
import { Spinner } from '@/components/spinner';
import { Squircle } from '@/components/squircle';
import { fonts, type ThemeColors, useThemedStyles } from '@/constants/theme';
import { recordRed } from '@/constants/monitor';
import { GuidesOverlay } from '@/features/assists/overlays/Framing';
import { AudioMeter, useAudioBallistics } from '@/features/assists/overlays/Meters';
import { onVideo, rectStyle, textShadow } from '@/features/live/chrome/primitives';
import { elapsedLabel, formatChip } from '@/features/live/format';
import { haptics } from '@/features/live/haptics';
import type { Rect } from '@/features/live/layout/fieldMonitorLayout';
import { CameraBatteryGauge, LinkGauge } from '@/features/live/status/LiveTelemetry';
import LivePicture from '@/features/picture/LivePicture';
import { useAssists } from '@/state/assists';
import { lookBadge, useTileEffects } from './tileLook';

/** Thumbnails say what the link is doing in one word; the large tile says it in full. */
const COMPACT_STATUS: Record<TileSnapshot['phase'], string> = {
  empty: '',
  connecting: 'Connecting',
  waiting: 'Waiting for video',
  live: 'Live',
  reconnecting: 'Reconnecting',
  failed: 'Failed',
};

interface TileProps {
  tile: TileSnapshot;
  rect: Rect;
  look: TileLook;
  fill: boolean;
  /** The selected camera: its picture feeds the scopes; a grid tile shows a white edge. */
  selected: boolean;
  /** Center stage's large picture. */
  large: boolean;
  /** The tile's letter by position (A, B, …), after OpenCine's tile letters. */
  letter: string;
  onPress: () => void;
  onLongPress: () => void;
  /** The tile's camera options (look, record, reconnect, remove). */
  onOptions: () => void;
  onReconnect: () => void;
  /** A drag ended at window point (x, y): the stage swaps this tile with the one under it. */
  onDrop: (slot: number, x: number, y: number) => void;
  /** Move earlier (-1) or later (+1) by one position (accessibility actions). */
  onStep: (slot: number, step: -1 | 1) => void;
}

/** How far a held tile may move before release still counts as a long press (options). */
const STILL = 10;

/**
 * Long press, then drag: the tile lifts and follows the finger, and the stage swaps it with the
 * tile it is dropped on (OpenCine `de3c4ba3` drag to reorder). A long press without a drag opens
 * the camera's options; a tap is the tile's press.
 */
function useTileGesture(props: TileProps) {
  const { tile, onPress, onLongPress, onDrop } = props;
  const dx = useSharedValue(0);
  const dy = useSharedValue(0);
  const lift = useSharedValue(0);
  const [dragging, setDragging] = useState(false);
  const gesture = useMemo(() => {
    const pan = Gesture.Pan()
      .runOnJS(true)
      .activateAfterLongPress(400)
      .onStart(() => {
        haptics.selection();
        setDragging(true);
        lift.value = withTiming(1, { duration: 120 });
      })
      .onUpdate((e) => {
        dx.value = e.translationX;
        dy.value = e.translationY;
      })
      .onEnd((e) => {
        if (Math.hypot(e.translationX, e.translationY) < STILL) onLongPress();
        else onDrop(tile.slot, e.absoluteX, e.absoluteY);
      })
      .onFinalize(() => {
        dx.value = withTiming(0, { duration: 160 });
        dy.value = withTiming(0, { duration: 160 });
        lift.value = withTiming(0, { duration: 160 });
        setDragging(false);
      });
    const tap = Gesture.Tap()
      .runOnJS(true)
      .maxDuration(400)
      .onEnd((_e, ok) => {
        if (ok) onPress();
      });
    return Gesture.Race(pan, tap);
  }, [tile.slot, onPress, onLongPress, onDrop, dx, dy, lift]);
  const moving = useAnimatedStyle(() => ({
    transform: [{ translateX: dx.value }, { translateY: dy.value }, { scale: 1 + lift.value * 0.04 }],
    opacity: 1 - lift.value * 0.1,
  }));
  return { gesture, moving, dragging };
}

/**
 * One Multiview slot: the camera's own picture (its look), letter, name, REC tally and link health
 * over it, its guides and audio meter when the tile shows them, and its connection state when it
 * is not live. A recording camera gets the tally border. Empty slots are an Add well (and a place
 * to drop a dragged tile).
 */
export const MultiviewTile = memo(function MultiviewTile(props: TileProps) {
  const styles = useThemedStyles(createStyles);
  const { tile, rect } = props;
  const { gesture, moving, dragging } = useTileGesture(props);
  if (!tile.session || !tile.camera) {
    const compact = rect.width < 160;
    return (
      <Pressable
        testID={`multiview.tile.${tile.slot}.add`}
        accessibilityRole="button"
        accessibilityLabel="Add camera"
        onPress={props.onPress}
        style={({ pressed }) => [rectStyle(rect), styles.empty, pressed && styles.pressed]}
      >
        <Squircle width={compact ? 36 : 44} height={compact ? 36 : 44} radius={compact ? 12 : 15} color={onVideo.well} style={styles.center}>
          <Icon icon={Add01Icon} size={compact ? 18 : 22} color={onVideo.ink} strokeWidth={1.8} />
        </Squircle>
        {!compact ? <Text style={styles.emptyCaption}>Add camera</Text> : null}
      </Pressable>
    );
  }
  return (
    <Animated.View testID={`multiview.tile.${tile.slot}`} style={[rectStyle(rect), styles.tile, dragging && styles.lifted, moving]}>
      <CameraSessionScope session={tile.session}>
        <TileBody {...props} gesture={gesture} />
      </CameraSessionScope>
    </Animated.View>
  );
});

function TileBody({ tile, rect, look, fill, selected, large, letter, onPress, onLongPress, onOptions, onReconnect, onStep, gesture }: TileProps & { gesture: ReturnType<typeof useTileGesture>['gesture'] }) {
  const styles = useThemedStyles(createStyles);
  const session = useCameraSession();
  // `session.video` changes with the link phase; re-render on it.
  useCamera((s) => s.connection.phase);
  const elapsed = useCamera((s) => (s.recording.recording ? s.recording.elapsedSec : -1));
  const timecode = useCamera((s) => s.recording.timecode);
  const format = useCamera((s) => formatChip(s.format.resolution, s.format.fps));
  const effects = useTileEffects(look);
  const guides = useAssists((s) => s.options.guides);
  const [picture, setPicture] = useState<LayoutRectangle | null>(null);
  const compact = rect.width < 200;
  // Thumbnails: name and REC dot; the take time and format belong to the large picture.
  const small = !large && rect.width < 300;
  const recording = tile.recording;
  const live = tile.phase === 'live';
  const badge = lookBadge(look);
  const busy = tile.phase === 'connecting' || tile.phase === 'waiting' || tile.phase === 'reconnecting';
  const note = tile.recordNote && tile.recordNote !== 'Recording' && tile.recordNote !== 'Recording stopped' ? tile.recordNote : null;
  // The meter needs room for its two bars and the name and options around it.
  const meterHeight = Math.min(large ? 120 : 84, rect.height - 84);
  const showMeter = live && look.meters && rect.width >= 150 && meterHeight >= 48;
  // Battery and link need room beside the name; a small tile keeps the name.
  const gauges = live && rect.width >= 260;
  const showTimecode = live && !!timecode && !small;

  return (
    <>
      <GestureDetector gesture={gesture}>
        <View
          accessible
          accessibilityRole="button"
          accessibilityLabel={`${letter} ${tile.camera!.name}`}
          accessibilityValue={{ text: recording ? 'Recording' : tile.status }}
          accessibilityHint={large ? undefined : 'Shows this camera large'}
          accessibilityState={{ selected }}
          accessibilityActions={[
            { name: 'activate' },
            { name: 'longpress', label: 'Options' },
            { name: 'moveEarlier', label: 'Move earlier' },
            { name: 'moveLater', label: 'Move later' },
          ]}
          onAccessibilityAction={(e) => {
            const name = e.nativeEvent.actionName;
            if (name === 'activate') onPress();
            else if (name === 'longpress') onLongPress();
            else if (name === 'moveEarlier') onStep(tile.slot, -1);
            else if (name === 'moveLater') onStep(tile.slot, 1);
          }}
          style={styles.fill}
        >
          <View pointerEvents="none" style={styles.fill}>
            <LivePicture
              source={session.video}
              resizeMode={fill ? 'fill' : 'fit'}
              effects={effects}
              publishSamples={selected}
              onPictureRect={setPicture}
              demoScene={session instanceof WatcherCameraSession && session.simulated ? 'studio' : undefined}
            />
          </View>
        </View>
      </GestureDetector>

      {/* The app's frame guides, compact: the primary ratio's tag only, no safe areas. */}
      {live && look.guides && picture ? (
        <View pointerEvents="none" style={styles.fill}>
          <GuidesOverlay
            feed={picture}
            size={{ width: rect.width, height: rect.height }}
            selected={guides.selected}
            mask={guides.mask}
            style={guides.style}
            last={guides.last}
            compact
          />
        </View>
      ) : null}

      {showMeter ? (
        <View pointerEvents="none" style={[styles.meter, { top: (rect.height - meterHeight) / 2 }]}>
          <TileAudioMeter height={meterHeight} />
        </View>
      ) : null}

      {/* Name and tally, top leading. */}
      <View pointerEvents="none" style={[styles.topRow, small && styles.topRowSmall, !gauges && styles.topRowBare, compact && styles.topRowCompact]}>
        <View style={[styles.namePill, compact && styles.namePillCompact]}>
          {recording ? <View style={[styles.recDot, { backgroundColor: recordRed }]} /> : null}
          {tile.feed && !recording ? <Icon icon={EyeIcon} size={compact ? 11 : 13} color={onVideo.ink} /> : null}
          <Text style={[styles.letter, compact && styles.nameCompact]}>{letter}</Text>
          <Text numberOfLines={1} style={[styles.name, compact && styles.nameCompact]}>
            {tile.camera!.name}
          </Text>
          {recording && elapsed >= 0 && !small ? <Text style={styles.elapsed}>{elapsedLabel(elapsed)}</Text> : null}
        </View>
      </View>

      {/* Battery and link, top trailing (large tiles also show the format). */}
      {gauges ? (
        <View pointerEvents="box-none" style={styles.topTrailing}>
          {large ? (
            <View style={styles.smallPill}>
              <Text style={styles.smallPillText}>{format}</Text>
            </View>
          ) : null}
          <CameraBatteryGauge />
          <LinkGauge />
        </View>
      ) : null}


      {/* Look and record note, bottom leading. */}
      {(badge && !compact && live) || note || showTimecode ? (
        <View pointerEvents="none" style={styles.bottomRow}>
          {showTimecode ? (
            <View style={styles.smallPill}>
              <Text numberOfLines={1} style={[styles.smallPillText, styles.mono]}>
                {timecode}
              </Text>
            </View>
          ) : null}
          {note ? (
            <View style={styles.smallPill}>
              <Text numberOfLines={1} style={styles.smallPillText}>
                {note}
              </Text>
            </View>
          ) : null}
          {badge && !compact && live ? (
            <View style={styles.smallPill}>
              <Text numberOfLines={1} style={styles.smallPillText}>
                {badge}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}

      {/* Not live: what the link is doing, or why it stopped. */}
      {!live ? (
        <View pointerEvents="box-none" style={[styles.status, session.video.kind === 'none' && styles.statusBlank]}>
          {busy ? <Spinner size={compact ? 14 : 18} color={onVideo.ink} opacity={0.3} /> : null}
          <Text numberOfLines={compact ? 1 : 2} style={[styles.statusText, compact && styles.statusTextCompact]}>
            {compact ? COMPACT_STATUS[tile.phase] : tile.status}
          </Text>
          {tile.phase === 'failed' && tile.failure && !compact ? (
            <Text numberOfLines={rect.height > 220 ? 3 : 2} style={styles.failure}>
              {tile.failure}
            </Text>
          ) : null}
          {tile.phase === 'failed' ? (
            <Pressable
              testID={`multiview.tile.${tile.slot}.reconnect`}
              accessibilityRole="button"
              accessibilityLabel={`Reconnect ${tile.camera!.name}`}
              onPress={onReconnect}
              hitSlop={10}
              style={({ pressed }) => [styles.reconnect, compact && styles.reconnectCompact, pressed && styles.pressed]}
            >
              <Icon icon={RefreshIcon} size={14} color={onVideo.dark} strokeWidth={2} />
              {!compact ? <Text style={styles.reconnectText}>Reconnect</Text> : null}
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {/* The camera's options, on every occupied tile (long press opens them too). */}
      <Pressable
        testID={`multiview.tile.${tile.slot}.options`}
        accessibilityRole="button"
        accessibilityLabel={`${tile.camera!.name} options`}
        onPress={onOptions}
        hitSlop={compact ? 12 : 8}
        style={({ pressed }) => [styles.options, compact && styles.optionsCompact, pressed && styles.pressed]}
      >
        <Icon icon={MoreHorizontalIcon} size={compact ? 14 : 18} color={onVideo.ink} strokeWidth={2} />
      </Pressable>

      {/* Tally border while recording; a white edge on the selected grid tile. */}
      {recording ? (
        <View pointerEvents="none" style={[styles.border, { borderColor: recordRed, borderWidth: large ? 3 : 2.5 }]} />
      ) : selected && !large ? (
        <View pointerEvents="none" style={[styles.border, { borderColor: onVideo.ink, borderWidth: 2 }]} />
      ) : null}
    </>
  );
}

/** Camera audio through the meter ballistics, its own 20 Hz tick (only the meter re-renders). */
function TileAudioMeter({ height }: { height: number }) {
  const audio = useCamera((s) => s.audio);
  const levels = useAudioBallistics(audio);
  return <AudioMeter left={levels.left} right={levels.right} orientation="Vertical" showDB={false} width={26} height={height} />;
}

function createStyles(colors: ThemeColors) {
  return {
    tile: { backgroundColor: colors.preview, borderRadius: 12, overflow: 'hidden' as const },
    lifted: { zIndex: 10, elevation: 12 },
    letter: { fontFamily: fonts.bold, fontSize: 12, color: onVideo.inkMuted },
    mono: { fontVariant: ['tabular-nums' as const] },
    meter: { position: 'absolute' as const, left: 8 },
    fill: { position: 'absolute' as const, left: 0, top: 0, right: 0, bottom: 0 },
    center: { alignItems: 'center' as const, justifyContent: 'center' as const },
    empty: {
      borderRadius: 12,
      backgroundColor: 'rgba(255,255,255,0.06)',
      alignItems: 'center' as const,
      justifyContent: 'center' as const,
      gap: 8,
    },
    emptyCaption: { fontFamily: fonts.medium, fontSize: 12, color: onVideo.inkMuted },
    topRow: { position: 'absolute' as const, left: 8, top: 8, right: 96, flexDirection: 'row' as const },
    topRowSmall: { right: 128 },
    topRowBare: { right: 8 },
    topRowCompact: { left: 5, top: 5, right: 5 },
    namePill: {
      flexDirection: 'row' as const,
      alignItems: 'center' as const,
      gap: 6,
      height: 26,
      maxWidth: '100%' as const,
      paddingHorizontal: 10,
      borderRadius: 999,
      backgroundColor: onVideo.pill,
    },
    namePillCompact: { height: 20, paddingHorizontal: 7, gap: 4 },
    recDot: { width: 7, height: 7, borderRadius: 3.5 },
    name: { flexShrink: 1, fontFamily: fonts.semibold, fontSize: 12, color: onVideo.ink },
    nameCompact: { fontSize: 10 },
    elapsed: { fontFamily: fonts.semibold, fontSize: 12, color: onVideo.ink, fontVariant: ['tabular-nums' as const] },
    topTrailing: { position: 'absolute' as const, right: 8, top: 8, flexDirection: 'row' as const, gap: 6, alignItems: 'center' as const },
    bottomRow: { position: 'absolute' as const, left: 8, bottom: 8, right: 48, flexDirection: 'row' as const, gap: 6 },
    options: {
      position: 'absolute' as const,
      right: 8,
      bottom: 8,
      width: 32,
      height: 32,
      borderRadius: 16,
      alignItems: 'center' as const,
      justifyContent: 'center' as const,
      backgroundColor: onVideo.pill,
    },
    optionsCompact: { right: 5, bottom: 5, width: 24, height: 24, borderRadius: 12 },
    smallPill: { height: 24, justifyContent: 'center' as const, paddingHorizontal: 9, borderRadius: 999, backgroundColor: onVideo.pill, flexShrink: 1 },
    smallPillText: { fontFamily: fonts.medium, fontSize: 11, color: onVideo.ink },
    status: {
      ...{ position: 'absolute' as const, left: 0, top: 0, right: 0, bottom: 0 },
      alignItems: 'center' as const,
      justifyContent: 'center' as const,
      gap: 8,
      paddingHorizontal: 16,
      backgroundColor: 'rgba(0,0,0,0.35)',
    },
    statusBlank: { backgroundColor: 'rgba(255,255,255,0.08)' },
    statusText: { fontFamily: fonts.semibold, fontSize: 13, color: onVideo.ink, textAlign: 'center' as const, ...textShadow },
    statusTextCompact: { fontSize: 10 },
    failure: { fontFamily: fonts.regular, fontSize: 12, lineHeight: 16, color: onVideo.inkMuted, textAlign: 'center' as const, maxWidth: 360 },
    reconnect: {
      flexDirection: 'row' as const,
      alignItems: 'center' as const,
      gap: 6,
      height: 30,
      paddingHorizontal: 12,
      borderRadius: 999,
      backgroundColor: onVideo.chosen,
    },
    reconnectCompact: { height: 26, paddingHorizontal: 8 },
    reconnectText: { fontFamily: fonts.semibold, fontSize: 12, color: onVideo.dark },
    border: { position: 'absolute' as const, left: 0, top: 0, right: 0, bottom: 0, borderRadius: 12 },
    pressed: { opacity: 0.7 },
  };
}
