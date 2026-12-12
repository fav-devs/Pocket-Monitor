import { Layers01Icon } from '@hugeicons/core-free-icons';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Image, Pressable, Text, View, type GestureResponderEvent } from 'react-native';
import { useCamera, useCameraSession } from '@/camera';
import { Icon } from '@/components/icon';
import { monitorPanel as P } from '@/constants/monitor';
import { fonts, useThemedStyles } from '@/constants/theme';
import {
  REFERENCE_COPY as COPY,
  aspectsMatch,
  blinkSeconds,
  blinkTenths,
  dividerBand,
  dividerFraction,
  dividerLine,
  dividerValue,
  intervalValue,
  referenceOpacity,
  savingDropsOldest,
  splitRect,
  stateLabel,
  stepDivider,
  type Rect,
  type ReferenceMode,
} from '@/core/reference';
import { usePictureEffects } from '@/state/assists';
import { useActiveReference, useReference } from '@/state/reference';
import { MonitorPanel } from '@/features/live/panel/MonitorPanel';
import { useLiveUi } from '@/features/live/liveUiStore';
import { PanelHint, PanelLabel, PanelRow, PanelSegments, PanelSwitch, ValueButton } from '@/features/live/panel/kit';
import type { MonitorSheetPlacement } from '@/features/live/layout/fieldMonitorLayout';
import { forgetAllReferences, forgetReference, saveReference, tapReference } from './actions';
import { canCaptureLive, captureLive } from './capture';
import type { CapturedStill } from './capture.types';
import { referencePictureUri, referencePictureUriNow } from './files';
import { PanelSlider } from './PanelSlider';

/** What the live view's reference controls need to know about the picture right now. */
export interface LiveReferenceController {
  /** The live picture's display aspect, or 0 while unknown. */
  liveAspect: number;
  /** The shown reference fits the live picture. */
  compatible: boolean;
  /** A live picture is there to take. */
  canCapture: boolean;
  capture: () => Promise<CapturedStill | null>;
  /** REF's tap (and the desktop's D). */
  tap: () => void;
}

export function useLiveReference(picture: Rect): LiveReferenceController {
  const session = useCameraSession();
  const live = useCamera((s) => s.connection.phase === 'live');
  const streamWidth = useCamera((s) => s.connection.streamWidth);
  const streamHeight = useCamera((s) => s.connection.streamHeight);
  const active = useActiveReference();
  const liveAspect = picture.width > 1 && picture.height > 1 ? picture.width / picture.height : 0;
  const compatible = !!active && aspectsMatch(active.aspect, liveAspect);
  const canCapture = live && liveAspect > 0 && canCaptureLive(session.video);
  const latest = useRef({ session, liveAspect, streamWidth, streamHeight });
  latest.current = { session, liveAspect, streamWidth, streamHeight };
  const capture = useCallback(() => {
    const l = latest.current;
    return captureLive({ source: l.session.video, aspect: l.liveAspect, streamWidth: l.streamWidth, streamHeight: l.streamHeight });
  }, []);
  const state = useRef({ compatible, canCapture });
  state.current = { compatible, canCapture };
  const tap = useCallback(() => tapReference({ ...state.current, capture }), [capture]);
  return useMemo(() => ({ liveAspect, compatible, canCapture, capture, tap }), [liveAspect, compatible, canCapture, capture, tap]);
}

/** The picture of a saved reference (a file on phones, IndexedDB in the browser), or null. */
export function useReferencePicture(id: string | null): string | null {
  const [uri, setUri] = useState<{ id: string; uri: string } | null>(() => {
    const now = id ? referencePictureUriNow(id) : null;
    return id && now ? { id, uri: now } : null;
  });
  useEffect(() => {
    if (!id) return;
    const now = referencePictureUriNow(id);
    if (now) {
      setUri({ id, uri: now });
      return;
    }
    let alive = true;
    void referencePictureUri(id).then((found) => {
      if (!alive) return;
      if (found) setUri({ id, uri: found });
      // The picture is gone (the system cleared the cache): forget the entry too.
      else void forgetReference(id);
    });
    return () => {
      alive = false;
    };
  }, [id]);
  return id && uri?.id === id ? uri.uri : null;
}

const intersect = (a: Rect, b: Rect): Rect | null => {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const r = Math.min(a.x + a.width, b.x + b.width);
  const bt = Math.min(a.y + a.height, b.y + b.height);
  return r > x && bt > y ? { x, y, width: r - x, height: bt - y } : null;
};

/** Blink's phase: the reference first, then the live picture, each for one interval, restarting when the interval changes. */
function useBlinkShowing(on: boolean, interval: number): boolean {
  const [showing, setShowing] = useState(true);
  useEffect(() => {
    setShowing(true);
    if (!on) return;
    const id = setInterval(() => setShowing((v) => !v), Math.max(100, interval * 1000));
    return () => clearInterval(id);
  }, [on, interval]);
  return showing;
}

/**
 * The comparison over the live picture: the saved still at the picture's place (mirrored with
 * it), faded (Blend), cut at the divider (Split) or taking turns (Blink). Display only: it takes
 * no touches (`ReferenceDividerHandle` is the divider's touch band). `clip` is the picture's
 * slot, `picture` the drawn picture (larger than the slot when it fills).
 */
export function ReferenceOverlay({ clip, picture }: { clip: Rect; picture: Rect }) {
  const settings = useReference((s) => s.settings);
  const active = useActiveReference();
  const effects = usePictureEffects('live');
  const uri = useReferencePicture(active?.id ?? null);
  const liveAspect = picture.width > 1 && picture.height > 1 ? picture.width / picture.height : 0;
  const shown = settings.visible && !!active && !!uri && aspectsMatch(active.aspect, liveAspect);
  const showing = useBlinkShowing(shown && settings.mode === 'blink', settings.blinkInterval);
  const visible = intersect(picture, clip);
  if (!shown || !visible) return null;
  const split = settings.mode === 'split';
  const mask = split ? splitRect(visible, settings.divider, 0, settings.referenceOnRight) : visible;
  const opacity = settings.mode === 'blink' ? (showing ? 1 : 0) : referenceOpacity(settings);
  const line = split ? dividerLine(visible, settings.divider) : null;
  const rel = (r: Rect) => ({ position: 'absolute' as const, left: r.x - clip.x, top: r.y - clip.y, width: r.width, height: r.height });
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[rel(clip), { left: clip.x, top: clip.y, overflow: 'hidden' }]}>
      <View style={[rel(mask), { overflow: 'hidden', opacity }]}>
        <Image
          source={{ uri }}
          resizeMode="stretch"
          style={{
            position: 'absolute',
            left: picture.x - mask.x,
            top: picture.y - mask.y,
            width: picture.width,
            height: picture.height,
            transform: [{ scaleX: effects.mirror ? -1 : 1 }, { scaleY: effects.mirrorVertical ? -1 : 1 }],
          }}
        />
      </View>
      {line ? (
        <>
          <View style={{ position: 'absolute', left: line.start.x - clip.x - 1.5, top: visible.y - clip.y, width: 3, height: visible.height, backgroundColor: 'rgba(0,0,0,0.75)' }} />
          <View style={{ position: 'absolute', left: line.start.x - clip.x - 0.5, top: visible.y - clip.y, width: 1, height: visible.height, backgroundColor: '#ffffff' }} />
          <View
            style={{ position: 'absolute', left: line.start.x - clip.x - 6, top: visible.y - clip.y + visible.height / 2 - 6, width: 12, height: 12, borderRadius: 6, backgroundColor: '#ffffff' }}
          />
        </>
      ) : null}
    </View>
  );
}

/**
 * The split divider's touch band: 44 pt along the line, nothing else, so taps beside it reach the
 * picture (focus, tracking) or close an open inspector. Drag to move; screen readers step it 5 %.
 */
export function ReferenceDividerHandle({ clip, picture, enabled }: { clip: Rect; picture: Rect; enabled: boolean }) {
  const settings = useReference((s) => s.settings);
  const update = useReference((s) => s.update);
  const active = useActiveReference();
  const liveAspect = picture.width > 1 && picture.height > 1 ? picture.width / picture.height : 0;
  const visible = intersect(picture, clip);
  if (!enabled || !visible || !settings.visible || settings.mode !== 'split' || !active || !aspectsMatch(active.aspect, liveAspect)) return null;
  const band = dividerBand(visible, settings.divider);
  const drag = (e: GestureResponderEvent) => update({ divider: dividerFraction({ x: e.nativeEvent.pageX, y: e.nativeEvent.pageY }, visible) });
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={COPY.divider}
      accessibilityValue={{ text: dividerValue(settings.divider) }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => update({ divider: stepDivider(settings.divider, e.nativeEvent.actionName === 'increment' ? 1 : -1) })}
      testID="reference-divider"
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderMove={drag}
      style={{ position: 'absolute', left: band.x, top: band.y, width: band.width, height: band.height }}
    />
  );
}

/** REF over the picture (movable, `reference` in the layout): tap to take or show, hold for the options. */
export function ReferenceButton({ controller, ghost }: { controller: LiveReferenceController; ghost?: boolean }) {
  const styles = useThemedStyles(createStyles);
  const visible = useReference((s) => s.settings.visible);
  const saving = useReference((s) => s.saving);
  const has = useReference((s) => s.list.length > 0);
  const on = visible && has && controller.compatible;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={COPY.title}
      accessibilityValue={{ text: stateLabel(saving, has) }}
      accessibilityState={{ selected: on, busy: saving }}
      accessibilityHint="Hold for options"
      disabled={ghost}
      onPress={controller.tap}
      onLongPress={() => useReference.getState().setInspector(true)}
      delayLongPress={300}
      hitSlop={4}
      style={({ pressed }) => [styles.button, on && styles.on, (pressed || saving) && styles.pressed]}
    >
      <Icon icon={Layers01Icon} size={20} color={on ? '#111111' : '#ffffff'} strokeWidth={on ? 2 : 1.8} />
      <Text style={[styles.caption, on && styles.captionOn]}>{COPY.chipLabel}</Text>
    </Pressable>
  );
}

/**
 * One docked panel at a time: opening the inspector closes the live panels (exposure, camera,
 * assists, zoom) and opening one of them closes the inspector.
 */
export function useReferencePanelExclusion() {
  const open = useReference((s) => s.inspectorOpen);
  const other = useLiveUi((s) => s.captureSheet != null || s.gimbalPanel === 'sheet' || s.gimbalPanel === 'editor' || s.zoomDialOpen);
  const wasOpen = useRef(open);
  useEffect(() => {
    const opened = open && !wasOpen.current;
    wasOpen.current = open;
    if (opened && other) {
      const u = useLiveUi.getState();
      u.set({ captureSheet: null, zoomDialOpen: false, gimbalPanel: u.gimbalPanel === 'runPill' ? 'runPill' : 'none' });
    } else if (open && other) useReference.getState().setInspector(false);
  }, [open, other]);
}

const MODES: ReferenceMode[] = ['blend', 'split', 'blink'];
const MODE_TITLES: Record<ReferenceMode, string> = { blend: COPY.blend, split: COPY.split, blink: COPY.blink };
const pct = (v: number) => `${Math.round(v)}%`;

/**
 * The Reference inspector (one panel, as the other live panels): the shown still and the others
 * kept, Save live frame, the status, and for a reference that fits: Show reference, Mode, the
 * split's side, Opacity (Blend and Split each their own) or the Blink interval, Clear. Taps on it
 * stay on it; a tap on the picture closes it.
 */
export function ReferenceInspector({ placement, controller, shown }: { placement: MonitorSheetPlacement; controller: LiveReferenceController; shown: boolean }) {
  const styles = useThemedStyles(createStyles);
  const open = useReference((s) => s.inspectorOpen);
  const list = useReference((s) => s.list);
  const settings = useReference((s) => s.settings);
  const saving = useReference((s) => s.saving);
  const failed = useReference((s) => s.failed);
  const active = useActiveReference();
  const store = useReference.getState;
  const [confirming, setConfirming] = useState(false);
  const activeUri = useReferencePicture(active?.id ?? null);
  useEffect(() => {
    if (!open) setConfirming(false);
  }, [open]);
  const close = () => {
    store().setInspector(false);
    store().setFailed(null);
  };
  const save = () => {
    setConfirming(false);
    void saveReference('live', controller.capture, false);
  };
  const request = () => (savingDropsOldest(list) ? setConfirming(true) : save());
  const status = failed
    ? `${COPY.unavailableTitle}. ${failed === 'playback' ? COPY.unavailablePlayback : COPY.unavailableLive}`
    : !active
      ? null
      : settings.visible && !controller.canCapture
        ? COPY.waitingForPicture
        : controller.liveAspect > 0 && !controller.compatible
          ? COPY.framingDiffers
          : null;
  const usable = !!active && controller.compatible;
  const aspect = active && active.aspect > 0 ? active.aspect : 16 / 9;
  return (
    <MonitorPanel placement={placement} visible={open && shown} width={320} label={COPY.title} onClose={close} testID="reference-inspector">
      <View style={styles.card}>
        {active && activeUri ? (
          <View style={styles.preview}>
            <Image
              accessibilityLabel={COPY.savedReference}
              source={{ uri: activeUri }}
              resizeMode="cover"
              style={{ height: 100, width: Math.min(288, 100 * aspect), borderRadius: 6 }}
            />
          </View>
        ) : !active ? (
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>{COPY.noReference}</Text>
            <Text style={styles.emptyHint}>{COPY.noReferenceHint}</Text>
          </View>
        ) : null}
        {list.length > 1 ? <ReferenceStrip /> : null}
        <View style={styles.actions}>
          {confirming ? (
            <>
              <Text style={styles.confirm}>{COPY.replaceTitle}</Text>
              <ValueButton label={COPY.replaceConfirm} accessibilityLabel={`${COPY.replaceConfirm}. ${COPY.replaceOldest}`} onPress={save} />
              <ValueButton label={COPY.cancel} accessibilityLabel={COPY.cancel} onPress={() => setConfirming(false)} />
            </>
          ) : (
            <ValueButton
              testID="reference-capture"
              label={saving ? COPY.saving : COPY.saveLiveFrame}
              accessibilityLabel={COPY.saveLiveFrame}
              disabled={!controller.canCapture || saving}
              onPress={request}
            />
          )}
        </View>
        {confirming ? <PanelHint>{COPY.replaceOldest}</PanelHint> : null}
        {status ? <PanelHint tone={failed ? 'warning' : undefined}>{status}</PanelHint> : null}
      </View>
      {usable ? (
        <>
          <PanelRow title={COPY.showReference}>
            <PanelSwitch label={COPY.showReference} value={settings.visible} onChange={(v) => store().update({ visible: v })} />
          </PanelRow>
          <PanelLabel>{COPY.mode}</PanelLabel>
          <View style={styles.pad}>
            <PanelSegments
              accessibilityLabel={COPY.mode}
              options={MODES.map((m) => MODE_TITLES[m])}
              selected={MODES.indexOf(settings.mode)}
              // Choosing a mode also shows the comparison.
              onSelect={(i) => store().update({ mode: MODES[i], visible: true })}
            />
          </View>
          {settings.mode === 'split' ? (
            <>
              <PanelLabel>{COPY.side}</PanelLabel>
              <View style={styles.pad}>
                <PanelSegments
                  accessibilityLabel={COPY.side}
                  options={[COPY.left, COPY.right]}
                  selected={settings.referenceOnRight ? 1 : 0}
                  onSelect={(i) => store().update({ referenceOnRight: i === 1 })}
                />
              </View>
            </>
          ) : null}
          {settings.mode === 'blink' ? (
            <PanelSlider
              label={COPY.blinkInterval}
              value={blinkTenths(settings.blinkInterval)}
              min={1}
              max={100}
              step={1}
              format={(t) => intervalValue(blinkSeconds(t))}
              onChange={(t) => store().update({ blinkInterval: blinkSeconds(t) })}
            />
          ) : (
            <PanelSlider
              testID="reference-opacity"
              label={COPY.opacity}
              value={Math.round((settings.mode === 'split' ? settings.splitOpacity : settings.blend) * 100)}
              min={0}
              max={100}
              step={1}
              format={pct}
              onChange={(v) => store().update(settings.mode === 'split' ? { splitOpacity: v / 100 } : { blend: v / 100 })}
            />
          )}
        </>
      ) : null}
      {active ? (
        <View style={[styles.actions, styles.clear]}>
          <ValueButton label={COPY.clear} accessibilityLabel={`${COPY.clear} ${COPY.savedReference.toLowerCase()}`} onPress={() => void forgetReference(active.id)} />
          {list.length > 1 ? <ValueButton label={COPY.clearAll} accessibilityLabel={COPY.clearAll} onPress={() => void forgetAllReferences()} /> : null}
        </View>
      ) : null}
    </MonitorPanel>
  );
}

/** The kept stills, newest first; tapping one shows it. */
function ReferenceStrip() {
  const styles = useThemedStyles(createStyles);
  const list = useReference((s) => s.list);
  const active = useActiveReference();
  return (
    <View style={styles.strip} accessibilityRole="radiogroup" accessibilityLabel={COPY.savedReference}>
      {list.map((r, i) => (
        <StripThumb key={r.id} id={r.id} aspect={r.aspect} chosen={r.id === active?.id} index={i} />
      ))}
    </View>
  );
}

function StripThumb({ id, aspect, chosen, index }: { id: string; aspect: number; chosen: boolean; index: number }) {
  const styles = useThemedStyles(createStyles);
  const uri = useReferencePicture(id);
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={`${COPY.savedReference} ${index + 1}`}
      accessibilityState={{ checked: chosen }}
      onPress={() => useReference.getState().choose(id)}
      style={({ pressed }) => [styles.thumb, chosen && styles.thumbOn, pressed && styles.pressed]}
    >
      {uri ? <Image source={{ uri }} resizeMode="cover" style={{ height: 36, width: Math.min(64, 36 * (aspect > 0 ? aspect : 16 / 9)), borderRadius: 4 }} /> : null}
    </Pressable>
  );
}

function createStyles() {
  return {
    button: {
      width: 44,
      height: 44,
      borderRadius: 14,
      backgroundColor: 'rgba(255,255,255,0.18)',
      alignItems: 'center' as const,
      justifyContent: 'center' as const,
      gap: 0,
    },
    on: { backgroundColor: '#ffffff' },
    pressed: { opacity: 0.65 },
    caption: { fontFamily: fonts.bold, fontSize: 8, letterSpacing: 0.4, color: '#ffffff', marginTop: -1 },
    captionOn: { color: '#111111' },
    card: { paddingTop: 12, paddingBottom: 4, borderBottomWidth: 1, borderBottomColor: P.hairline },
    preview: { paddingHorizontal: 16, alignItems: 'flex-start' as const },
    empty: { paddingHorizontal: 16, gap: 4 },
    emptyTitle: { fontFamily: fonts.semibold, fontSize: 15, color: P.text },
    emptyHint: { fontFamily: fonts.regular, fontSize: 13, lineHeight: 18, color: P.muted },
    strip: { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: 6, paddingHorizontal: 16, paddingTop: 10 },
    thumb: { minWidth: 44, minHeight: 44, padding: 2, borderRadius: 6, borderWidth: 2, borderColor: 'transparent', alignItems: 'center' as const, justifyContent: 'center' as const },
    thumbOn: { borderColor: '#ffffff' },
    actions: { flexDirection: 'row' as const, alignItems: 'center' as const, flexWrap: 'wrap' as const, gap: 8, paddingHorizontal: 16, paddingVertical: 10 },
    confirm: { fontFamily: fonts.semibold, fontSize: 14, color: P.text, marginRight: 'auto' as const },
    clear: { paddingTop: 14, paddingBottom: 12 },
    pad: { paddingHorizontal: 16, paddingBottom: 4 },
  };
}
