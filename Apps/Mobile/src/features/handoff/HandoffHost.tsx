/**
 * The hand-off to AI Cut, mounted once in the root layout:
 * - collects downloads from the camera into a session (`DownloadSession`: they end once nothing is
 *   downloading and a moment passed) and hands each session to Settings → Media → "Send to AI
 *   Cut" (nothing, the Ask toast, or a write);
 * - in Automatic, re-sends batches a restart interrupted;
 * - draws the toast: "Send N to AI Cut" with Send, or a short result line. Over the picture
 *   (playback, live view) it sits under the top bar, clear of the transport and tools; on pages,
 *   near the bottom edge.
 */
import { AiVideoIcon, Cancel01Icon } from '@hugeicons/core-free-icons';
import { usePathname } from 'expo-router';
import { useEffect } from 'react';
import { Pressable, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { announce } from '@/components/announce';
import { Icon } from '@/components/icon';
import { fonts, useThemedStyles } from '@/constants/theme';
import { DownloadSession, sendLabel, waitingClipCount } from '@/core/handoff';
import { onDownloadLanded, useMediaLibrary } from '@/features/media/libraryStore';
import { isFullBleed } from '@/features/shell/destinations';
import { useHandoff } from '@/state/handoff';
import { afterDownloadSession, handoffAvailability, manualDownloads, resumePending, sendWaiting, useHandoffToast } from './handoff';

const OFFER_MS = 10_000;
const NOTICE_MS = 3_200;

export function HandoffHost() {
  useEffect(() => {
    void handoffAvailability().then(() => resumePending());
    const session = new DownloadSession();
    const off = onDownloadLanded((id) => {
      if (!manualDownloads.has(id)) session.add(id, Date.now());
    });
    const timer = setInterval(() => {
      if (!session.size) return;
      const downloading = Object.keys(useMediaLibrary.getState().transfers).length;
      if (session.due(Date.now(), downloading)) void afterDownloadSession(session.take());
    }, 500);
    return () => {
      off();
      clearInterval(timer);
    };
  }, []);

  return <HandoffToastView />;
}

function HandoffToastView() {
  const styles = useThemedStyles(createStyles);
  const insets = useSafeAreaInsets();
  const toast = useHandoffToast((s) => s.toast);
  const show = useHandoffToast((s) => s.show);
  const waiting = useHandoff((s) => waitingClipCount(s.outbox));
  const overPicture = isFullBleed(usePathname() ?? '');
  const narrow = useWindowDimensions().width < 600;

  const spoken = !toast ? null : toast.kind === 'notice' ? toast.text : waiting > 0 ? sendLabel(waiting) : null;
  useEffect(() => announce(spoken), [spoken]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => show(null), toast.kind === 'offer' ? OFFER_MS : NOTICE_MS);
    return () => clearTimeout(t);
  }, [toast, show]);

  if (!toast || (toast.kind === 'offer' && waiting === 0)) return null;
  // Over the picture: under the top bar; on a phone also under the audio meters (top right).
  const place = overPicture ? { top: insets.top + (narrow ? 120 : 72) } : { bottom: Math.max(insets.bottom, 12) + 92 };

  if (toast.kind === 'notice') {
    return (
      <View pointerEvents="none" style={[styles.wrap, place]}>
        <View style={styles.toast} accessibilityLiveRegion="polite">
          <Text style={styles.text}>{toast.text}</Text>
        </View>
      </View>
    );
  }
  return (
    <View pointerEvents="box-none" style={[styles.wrap, place]}>
      <View style={[styles.toast, styles.offer, styles.offerPlate]} accessibilityLiveRegion="polite">
        <Icon icon={AiVideoIcon} size={18} color="#ffffff" strokeWidth={1.8} />
        <Text style={[styles.text, styles.offerText]} numberOfLines={1}>
          {sendLabel(waiting)}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={sendLabel(waiting)}
          onPress={() => void sendWaiting()}
          hitSlop={8}
          style={({ pressed }) => [styles.send, pressed && { opacity: 0.75 }]}
        >
          <Text style={styles.sendText}>Send</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Not now" onPress={() => show(null)} hitSlop={10} style={({ pressed }) => [styles.close, pressed && { opacity: 0.6 }]}>
          <Icon icon={Cancel01Icon} size={16} color="rgba(255,255,255,0.75)" strokeWidth={2} />
        </Pressable>
      </View>
    </View>
  );
}

function createStyles() {
  return {
    wrap: { position: 'absolute' as const, left: 16, right: 16, alignItems: 'center' as const, zIndex: 80 },
    toast: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 12, backgroundColor: 'rgba(0,0,0,0.65)', maxWidth: 420 },
    // The offer stays a while and has buttons: a solid plate, so nothing under it reads through.
    offerPlate: { backgroundColor: 'rgba(18,18,18,0.94)' },
    offer: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 10, paddingLeft: 14, paddingRight: 8, paddingVertical: 6 },
    text: { fontFamily: fonts.medium, fontSize: 14, color: '#ffffff', textAlign: 'center' as const },
    offerText: { flexShrink: 1, textAlign: 'left' as const },
    send: { height: 32, minWidth: 64, paddingHorizontal: 14, borderRadius: 999, backgroundColor: '#ffffff', alignItems: 'center' as const, justifyContent: 'center' as const },
    sendText: { fontFamily: fonts.semibold, fontSize: 14, color: '#111111' },
    close: { width: 28, height: 32, alignItems: 'center' as const, justifyContent: 'center' as const },
  };
}
