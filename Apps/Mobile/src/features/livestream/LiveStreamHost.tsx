/**
 * The live stream's app-wide pieces, mounted once at the root (`<LiveStreamHost />`):
 * - the start and stop confirmations (`readiness.ts` opens them from anywhere);
 * - the Live pill at the top centre while a stream runs and no monitor control is on screen
 *   (Settings, Media), with Stop (OpenCine `LiveStreamPill`, ui-contract.md);
 * - ending a phone stream when the app leaves the screen (iOS stops the camera picture and the
 *   encoder in the background), and noticing a camera that drops while it publishes its own stream;
 * - loading whether a key is saved for the chosen service.
 */
import { LiveStreaming01Icon, StopIcon } from '@hugeicons/core-free-icons';
import { useEffect, useRef } from 'react';
import { AppState, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCamera, useCameraSession } from '@/camera';
import { Button } from '@/components/button';
import { Icon } from '@/components/icon';
import { Sheet } from '@/components/sheet';
import { recordRed } from '@/constants/monitor';
import { fonts, radius, spacing, type ThemeColors, useThemedStyles } from '@/constants/theme';
import { formatElapsed, PLAIN_RTMP_WARNING, spokenElapsed } from '@/core/streaming/copy';
import { streamService } from '@/core/streaming/presets';
import { loadStreamKeyState, useStreamKeys } from './keyStore';
import { isStreaming, plannedQuality, startLiveStream, stopLiveStream, useLiveStream } from './liveStream';
import { closeLiveStreamConfirm, askEndStream, plainServerChosen, useElapsedSeconds, useLiveStreamConfirm } from './readiness';
import { useLiveStreamSettings } from './settings';

export function LiveStreamHost() {
  return (
    <>
      <Lifecycle />
      <LivePill />
      <StartSheet />
      <StopSheet />
    </>
  );
}

function Lifecycle() {
  const serviceId = useLiveStreamSettings((s) => s.serviceId);
  const phase = useCamera((s) => s.connection.phase);
  const source = useLiveStream((s) => s.source);
  const streaming = useLiveStream((s) => isStreaming(s.phase));

  useEffect(() => {
    void loadStreamKeyState(serviceId);
  }, [serviceId]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'background') return;
      const { phase: p, source: s } = useLiveStream.getState();
      if (isStreaming(p) && s === 'phone') void stopLiveStream('background');
    });
    return () => sub.remove();
  }, []);

  // The camera publishes its own stream: losing it leaves the stream unknown, so it is ended here
  // with a notice saying it may still run (the camera can only be told to stop once it is back).
  useEffect(() => {
    if (!streaming || source !== 'camera') return;
    if (phase === 'disconnected' || phase === 'failed' || phase === 'idle') void stopLiveStream('cameraLost');
  }, [streaming, source, phase]);
  return null;
}

function LivePill() {
  const styles = useThemedStyles(createStyles);
  const insets = useSafeAreaInsets();
  const phase = useLiveStream((s) => s.phase);
  const monitorViews = useLiveStream((s) => s.monitorViews);
  const since = useLiveStream((s) => s.liveSince);
  const elapsed = useElapsedSeconds(phase === 'live' ? since : null);
  if (!isStreaming(phase) || monitorViews > 0) return null;
  const live = phase === 'live';
  const label = live ? `LIVE ${formatElapsed(elapsed)}` : phase === 'reconnecting' ? 'Reconnecting' : phase === 'stopping' ? 'Ending' : 'Connecting';
  return (
    <View pointerEvents="box-none" style={[styles.pillHost, { top: insets.top + 6 }]}>
      <View
        style={[styles.pill, live && styles.pillLive]}
        accessible
        accessibilityLabel={live ? `Live, ${spokenElapsed(elapsed)}` : label}
      >
        <Icon icon={LiveStreaming01Icon} size={16} color="#ffffff" strokeWidth={2} />
        <Text style={styles.pillText}>{label}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Stop stream"
          hitSlop={10}
          disabled={phase === 'stopping'}
          onPress={askEndStream}
          style={({ pressed }) => [styles.pillStop, pressed && { opacity: 0.7 }]}
        >
          <Icon icon={StopIcon} size={14} color="#ffffff" strokeWidth={2} />
          <Text style={styles.pillText}>Stop</Text>
        </Pressable>
      </View>
    </View>
  );
}

function StartSheet() {
  const styles = useThemedStyles(createStyles);
  const session = useCameraSession();
  const open = useLiveStreamConfirm((s) => s.open === 'start');
  const serviceId = useLiveStreamSettings((s) => s.serviceId);
  // Re-read on open: the quality line follows the camera's current picture.
  useLiveStreamSettings((s) => s.quality + s.source + s.cameraFrameRate + s.cameraBitrateKbps);
  useStreamKeys((s) => s.servers);
  const quality = useCamera((s) => (open ? plannedQuality(s) : ''));
  const last = useRef({ quality, service: '', plain: false });
  if (open) last.current = { quality, service: streamService(serviceId).name, plain: plainServerChosen() };
  const shown = last.current;
  return (
    <Sheet
      visible={open}
      title={`Go live on ${shown.service}?`}
      onClose={closeLiveStreamConfirm}
      expandable={false}
      footer={
        <View style={styles.actions}>
          <Button
            size="lg"
            title="Go live"
            icon={LiveStreaming01Icon}
            onPress={() => {
              closeLiveStreamConfirm();
              void startLiveStream(session);
            }}
          />
          <Button size="lg" variant="ghost" title="Cancel" onPress={closeLiveStreamConfirm} />
        </View>
      }
    >
      <Text style={styles.message}>{shown.quality}</Text>
      {shown.plain ? <Text style={[styles.message, styles.warning]}>{PLAIN_RTMP_WARNING}</Text> : null}
    </Sheet>
  );
}

function StopSheet() {
  const styles = useThemedStyles(createStyles);
  const open = useLiveStreamConfirm((s) => s.open === 'stop');
  const phase = useLiveStream((s) => s.phase);
  const service = useLiveStream((s) => s.serviceName);
  const since = useLiveStream((s) => s.liveSince);
  const elapsed = useElapsedSeconds(open && phase === 'live' ? since : null);
  const visible = open && isStreaming(phase) && phase !== 'stopping';
  return (
    <Sheet visible={visible} title="End the stream?" onClose={closeLiveStreamConfirm} expandable={false}>
      <Text style={styles.detail}>{phase === 'live' ? `Live on ${service} · ${formatElapsed(elapsed)}` : `Not live yet on ${service}`}</Text>
      <View style={styles.row}>
        <Button title="Keep streaming" variant="secondary" size="lg" onPress={closeLiveStreamConfirm} style={styles.flex} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="End stream"
          onPress={() => {
            closeLiveStreamConfirm();
            void stopLiveStream('stopped');
          }}
          style={({ pressed }) => [styles.end, pressed && { opacity: 0.75 }]}
        >
          <Icon icon={StopIcon} size={18} color="#ffffff" strokeWidth={2} />
          <Text style={styles.endLabel}>End stream</Text>
        </Pressable>
      </View>
    </Sheet>
  );
}

function createStyles(colors: ThemeColors) {
  return {
    pillHost: { position: 'absolute' as const, left: 0, right: 0, alignItems: 'center' as const, zIndex: 50 },
    pill: {
      flexDirection: 'row' as const,
      alignItems: 'center' as const,
      gap: 6,
      paddingLeft: 12,
      paddingRight: 4,
      minHeight: 36,
      borderRadius: radius.pill,
      backgroundColor: 'rgba(0,0,0,0.72)',
    },
    pillLive: { backgroundColor: recordRed },
    pillText: { fontFamily: fonts.semibold, fontSize: 13, color: '#ffffff', fontVariant: ['tabular-nums' as const] },
    pillStop: {
      flexDirection: 'row' as const,
      alignItems: 'center' as const,
      gap: 4,
      marginLeft: 4,
      paddingHorizontal: 10,
      minHeight: 28,
      borderRadius: radius.pill,
      backgroundColor: 'rgba(0,0,0,0.28)',
    },
    message: { fontFamily: fonts.regular, fontSize: 15, lineHeight: 21, color: colors.mutedForeground, paddingBottom: spacing.sm },
    warning: { color: colors.warning },
    actions: { gap: spacing.xs, paddingHorizontal: spacing.md, paddingTop: spacing.sm, paddingBottom: spacing.md },
    detail: { fontFamily: fonts.regular, fontSize: 14, color: colors.mutedForeground, fontVariant: ['tabular-nums' as const] },
    row: { flexDirection: 'row' as const, gap: spacing.sm, marginTop: spacing.sm, marginBottom: spacing.xs },
    flex: { flex: 1 },
    end: {
      flex: 1,
      minHeight: 50,
      borderRadius: radius.md,
      flexDirection: 'row' as const,
      gap: spacing.sm,
      alignItems: 'center' as const,
      justifyContent: 'center' as const,
      backgroundColor: recordRed,
    },
    endLabel: { fontFamily: fonts.semibold, fontSize: 15, color: '#ffffff' },
  };
}
