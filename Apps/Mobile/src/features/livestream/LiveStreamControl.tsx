/**
 * The live stream on the monitor: one compact single-line pill, a movable layout item ("Live
 * stream", top centre by default).
 * - Idle (with Settings → Sharing → Show on monitor on, and only where a source can publish: a
 *   phone build, or a camera with its own livestream): "Live". When it cannot start yet it is
 *   dimmed and opens Settings → Sharing, where the reason is shown.
 * - Connecting / LIVE m:ss / Reconnecting; tapping a running stream asks "End the stream?".
 * - Under it, the notice after an unplanned end (Restart after the app left the screen).
 * While mounted, the app-wide Live pill steps aside (`noteMonitorView`).
 */
import { Cancel01Icon, LiveStreaming01Icon } from '@hugeicons/core-free-icons';
import { useRouter } from 'expo-router';
import { useEffect, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useCamera, useCameraSession } from '@/camera';
import { Icon } from '@/components/icon';
import { recordRed } from '@/constants/monitor';
import { fonts, radius } from '@/constants/theme';
import { formatElapsed, HEALTH_WORDS, spokenElapsed } from '@/core/streaming/copy';
import { onVideo, textShadow } from '@/features/live/chrome/primitives';
import { useStreamKeys } from './keyStore';
import { dismissLiveStreamNotice, isStreaming, noteMonitorView, phoneStreamingAvailable, startLiveStream, useLiveStream } from './liveStream';
import { askEndStream, askGoLive, goLiveBlocker, useElapsedSeconds } from './readiness';
import { useLiveStreamSettings } from './settings';

export function LiveStreamControl() {
  const router = useRouter();
  const session = useCameraSession();
  const phase = useLiveStream((s) => s.phase);
  const since = useLiveStream((s) => s.liveSince);
  const health = useLiveStream((s) => s.health);
  const attempt = useLiveStream((s) => s.attempt);
  const notice = useLiveStream((s) => s.notice);
  const canRestart = useLiveStream((s) => s.canRestart);
  const showOnMonitor = useLiveStreamSettings((s) => s.showOnMonitor);
  useLiveStreamSettings((s) => s.source + s.serviceId);
  useStreamKeys((s) => s.keys);
  const blocker = useCamera((s) => goLiveBlocker(session, s));
  // Web and the desktop app have no phone publisher: offer the pill only for a camera that streams itself.
  const possible = useCamera((s) => phoneStreamingAvailable || (s.connection.phase === 'live' && !!session.livestream?.capability()));
  const elapsed = useElapsedSeconds(phase === 'live' ? since : null);

  useEffect(() => {
    noteMonitorView(1);
    return () => noteMonitorView(-1);
  }, []);

  const streaming = isStreaming(phase);
  const offered = showOnMonitor && possible;
  if (!streaming && !notice && !offered) return null;

  let pill: ReactNode = null;
  if (streaming) {
    const live = phase === 'live';
    const label = live
      ? `LIVE ${formatElapsed(elapsed)}`
      : phase === 'reconnecting'
        ? attempt > 1
          ? `Reconnecting · ${attempt}`
          : 'Reconnecting'
        : phase === 'stopping'
          ? 'Ending'
          : 'Connecting';
    const detail = live && health === 'congested' ? HEALTH_WORDS.congested : null;
    pill = (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={live ? `Live, ${spokenElapsed(elapsed)}` : label}
        accessibilityHint="Ends the stream"
        accessibilityState={{ disabled: phase === 'stopping' }}
        disabled={phase === 'stopping'}
        onPress={askEndStream}
        hitSlop={8}
        style={({ pressed }) => [styles.pill, live && styles.live, pressed && styles.pressed]}
      >
        {live ? <View style={styles.dot} /> : <Icon icon={LiveStreaming01Icon} size={15} color={onVideo.ink} strokeWidth={2} />}
        <Text numberOfLines={1} style={styles.label}>
          {label}
        </Text>
        {detail ? (
          <Text numberOfLines={1} style={[styles.detail, styles.warn]}>
            {detail}
          </Text>
        ) : null}
      </Pressable>
    );
  } else if (offered) {
    pill = (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Go live"
        accessibilityHint={blocker ? `${blocker}. Opens Settings` : undefined}
        onPress={() => (blocker ? router.push('/settings/sharing') : askGoLive())}
        hitSlop={8}
        style={({ pressed }) => [styles.pill, pressed && styles.pressed]}
      >
        <Icon icon={LiveStreaming01Icon} size={15} color={blocker ? onVideo.inkMuted : onVideo.ink} strokeWidth={2} />
        <Text numberOfLines={1} style={[styles.label, blocker && styles.muted]}>
          Live
        </Text>
      </Pressable>
    );
  }

  return (
    <View pointerEvents="box-none" style={styles.column}>
      {pill}
      {notice && !streaming ? (
        <View style={styles.notice} accessibilityLiveRegion="polite">
          <Text style={styles.noticeText}>{notice}</Text>
          {canRestart ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Restart stream" hitSlop={10} onPress={() => void startLiveStream(session)}>
              <Text style={styles.noticeAction}>Restart</Text>
            </Pressable>
          ) : null}
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" hitSlop={12} onPress={dismissLiveStreamNotice}>
            <Icon icon={Cancel01Icon} size={14} color={onVideo.inkMuted} strokeWidth={2} />
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

// On-video chrome is the same in both themes.
const styles = {
  column: { alignItems: 'center' as const, gap: 6, maxWidth: 300 },
  pill: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 6,
    paddingHorizontal: 12,
    minHeight: 32,
    borderRadius: radius.pill,
    backgroundColor: onVideo.pill,
    borderCurve: 'continuous' as const,
  },
  live: { backgroundColor: recordRed },
  pressed: { opacity: 0.75 },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#ffffff' },
  label: { fontFamily: fonts.semibold, fontSize: 13, color: onVideo.ink, fontVariant: ['tabular-nums' as const], flexShrink: 0, ...textShadow },
  muted: { color: onVideo.inkMuted },
  detail: { fontFamily: fonts.medium, fontSize: 11, color: onVideo.inkMuted, flexShrink: 0 },
  warn: { color: '#ffd166' },
  notice: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    backgroundColor: onVideo.notice,
    borderCurve: 'continuous' as const,
  },
  noticeText: { flexShrink: 1, fontFamily: fonts.medium, fontSize: 13, lineHeight: 18, color: onVideo.ink },
  noticeAction: { fontFamily: fonts.semibold, fontSize: 13, color: onVideo.ink, textDecorationLine: 'underline' as const },
};
