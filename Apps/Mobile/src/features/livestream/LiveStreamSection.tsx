/**
 * Settings → Sharing → Live stream (OpenCine `LiveStreamSettingsCard`, docs/streaming/ui-contract.md).
 *
 * Source: This phone (the monitor picture and this phone's microphone, encoded here) or Camera (the
 * camera's own 1080p stream). Then the service, its server when it asks for one, the stream key
 * (secure storage; only "Saved" is ever shown back), quality, and Go live. Every row is locked
 * while a stream runs. In the desktop app neither source exists yet: one row says so.
 */
import {
  Camera01Icon,
  DashboardSpeed01Icon,
  Globe02Icon,
  Key01Icon,
  LiveStreaming01Icon,
  Mic01Icon,
  ServerStack01Icon,
  SmartPhone01Icon,
  StopIcon,
  Video01Icon,
  ViewIcon,
} from '@hugeicons/core-free-icons';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useCamera, useCameraSession } from '@/camera';
import { Chip } from '@/components/chip';
import { ChipRow } from '@/components/field-section';
import { SettingsRow } from '@/components/settings-ui';
import { TextField } from '@/components/text-field';
import { fonts, type ThemeColors, useTheme, useThemedStyles } from '@/constants/theme';
import { CAMERA_STREAM_BITRATES_KBPS } from '@/core/streaming/cameraPublish';
import { ELIGIBILITY_COPY, PLAIN_RTMP_WARNING, destinationProblem, formatBitrate, verticalNote } from '@/core/streaming/copy';
import { parseDestination, serverProblem } from '@/core/streaming/destination';
import { offeredQualities, effectiveQuality } from '@/core/streaming/output';
import { STREAM_SERVICES, streamService } from '@/core/streaming/presets';
import { settingsFeedback } from '@/features/settings/components/feedback';
import { ActionRow, FieldRow, Group, Segments, SwitchRow, ValueRow, ValueText } from '@/features/settings/components/ui';
import { removeStreamKey, saveStreamKey, saveStreamServer, useStreamKeys } from './keyStore';
import { dismissLiveStreamNotice, eligibilityOf, isStreaming, plannedQuality, sourceFormatOf, sourceUnavailable, useLiveStream } from './liveStream';
import { askEndStream, askGoLive, goLiveBlocker, plainServerChosen } from './readiness';
import { useLiveStreamSettings, type LiveStreamSource } from './settings';

const SOURCES: { value: LiveStreamSource; label: string }[] = [
  { value: 'phone', label: 'This phone' },
  { value: 'camera', label: 'Camera' },
];

/** The desktop app: no source can publish yet. */
export function LiveStreamUnavailable() {
  return (
    <Group label="Live stream">
      <ValueRow icon={LiveStreaming01Icon} title="Go live" value="Needs the phone app" last />
    </Group>
  );
}

export function LiveStreamSection() {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const session = useCameraSession();
  const settings = useLiveStreamSettings();
  const keys = useStreamKeys();
  const phase = useLiveStream((s) => s.phase);
  const notice = useLiveStream((s) => s.notice);
  const streaming = isStreaming(phase);
  const preset = streamService(settings.serviceId);
  const keyState = keys.keys[preset.id];
  const savedServer = keys.servers[preset.id] ?? '';
  const [keyDraft, setKeyDraft] = useState('');
  const [serverDraft, setServerDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    setKeyDraft('');
    setServerDraft(null);
    setProblem(null);
  }, [preset.id]);

  const eligibility = useCamera((s) => eligibilityOf(s));
  const unavailable = useCamera((s) => sourceUnavailable(settings.source, session, s));
  const blocker = useCamera((s) => goLiveBlocker(session, s));
  const quality = useCamera((s) => plannedQuality(s));
  // Primitives out of the camera store (a fresh object per read would never settle).
  const sourceKey = useCamera((s) => (s.connection.phase === 'live' ? `${s.connection.streamWidth ?? 0}x${s.connection.streamHeight ?? 0}` : null));
  const modelKey = useCamera((s) => (s.connection.phase === 'live' ? (s.identity?.model ?? '') : null));
  const source = useMemo(() => (sourceKey === null ? null : sourceFormatOf(session.getState())), [sourceKey, session]);
  const capability = useMemo(() => (modelKey === null ? null : (session.livestream?.capability() ?? null)), [modelKey, session]);
  const camera = settings.source === 'camera';
  const phoneQualities = offeredQualities(source);
  const chosenQuality = effectiveQuality(settings.quality, source);

  const server = serverDraft ?? savedServer;
  const plain = plainServerChosen();

  const commitServer = () => {
    if (serverDraft === null) return;
    const entered = serverDraft;
    setServerDraft(null);
    const issue = entered.trim() ? serverProblem(preset, entered) : null;
    if (issue) {
      setProblem(destinationProblem(issue, preset));
      return;
    }
    setProblem(null);
    void saveStreamServer(preset.id, entered);
  };

  const saveKey = () => {
    const key = keyDraft.trim();
    const check = parseDestination(preset.serverURL ?? (server.trim() || 'rtmps://placeholder.invalid/app'), key, preset.allowsPlainRTMP);
    if (!check.ok && (check.error === 'emptyKey' || check.error === 'keyLooksLikeURL')) {
      setProblem(destinationProblem(check.error, preset));
      return;
    }
    setProblem(null);
    settingsFeedback();
    saveStreamKey(preset.id, key, preset.requiresServerEntry && server.trim() ? server : null)
      .then(() => setKeyDraft(''))
      .catch(() => setProblem('Could not save the key. Unlock this phone and try again.'));
  };

  const note = (() => {
    if (problem) return problem;
    if (notice && !streaming) return notice;
    if (streaming) return 'Locked while live.';
    if (eligibility !== 'allowed') return ELIGIBILITY_COPY[eligibility].long;
    if (unavailable) return unavailable;
    if (plain) return PLAIN_RTMP_WARNING;
    if (!camera && preset.aspect === 'portrait9x16' && source) return verticalNote(source.height);
    if (camera && capability?.experimental) return 'Experimental on this camera.';
    return undefined;
  })();

  const locked = streaming;

  return (
    <Group label="Live stream" note={note}>
      <FieldRow icon={camera ? Camera01Icon : SmartPhone01Icon} title="Source" disabled={locked}>
        <Segments label="Source" options={SOURCES} value={settings.source} onChange={(v) => settings.set('source', v)} />
      </FieldRow>
      <FieldRow icon={Globe02Icon} title="Service" disabled={locked}>
        <ChipRow>
          {STREAM_SERVICES.map((p) => (
            <Chip
              key={p.id}
              label={p.name}
              selected={p.id === preset.id}
              onPress={() => {
                if (p.id === preset.id) return;
                settingsFeedback();
                settings.set('serviceId', p.id);
              }}
            />
          ))}
        </ChipRow>
      </FieldRow>
      {preset.requiresServerEntry ? (
        <SettingsRow
          icon={ServerStack01Icon}
          title="Server"
          disabled={locked}
          accessory={
            <TextField
              value={server}
              onChangeText={setServerDraft}
              onBlur={commitServer}
              onSubmitEditing={commitServer}
              placeholder="rtmps://…"
              editable={!locked}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              accessibilityLabel="Server"
              style={styles.field}
            />
          }
        />
      ) : null}
      {keyState === 'saved' ? (
        <SettingsRow
          icon={Key01Icon}
          title="Stream key"
          disabled={locked}
          accessory={
            <View style={styles.inline}>
              <ValueText value="Saved" />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Remove stream key"
                disabled={locked}
                hitSlop={12}
                onPress={() => {
                  settingsFeedback();
                  void removeStreamKey(preset.id);
                }}
              >
                <Text style={[styles.action, { color: colors.destructive }]}>Remove</Text>
              </Pressable>
            </View>
          }
        />
      ) : keyState === 'unavailable' ? (
        <ValueRow icon={Key01Icon} title="Stream key" value="Locked until unlock" />
      ) : (
        <SettingsRow
          icon={Key01Icon}
          title="Stream key"
          subtitle={preset.keyHint}
          disabled={locked}
          accessory={
            <View style={styles.inline}>
              <TextField
                value={keyDraft}
                onChangeText={setKeyDraft}
                onSubmitEditing={saveKey}
                placeholder="Paste key"
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                textContentType="none"
                autoComplete="off"
                importantForAutofill="no"
                editable={!locked}
                accessibilityLabel="Stream key"
                style={[styles.field, styles.keyField]}
              />
              <Pressable accessibilityRole="button" accessibilityLabel="Save stream key" disabled={!keyDraft.trim()} hitSlop={12} onPress={saveKey}>
                <Text style={[styles.action, !keyDraft.trim() && styles.off]}>Save</Text>
              </Pressable>
            </View>
          }
        />
      )}
      {camera ? (
        <>
          <FieldRow icon={Video01Icon} title="Frame rate" disabled={locked}>
            <ChipRow>
              {(capability?.frameRates ?? [25, 30]).map((fps) => (
                <Chip
                  key={fps}
                  label={`${fps} fps`}
                  selected={fps === settings.cameraFrameRate}
                  onPress={() => {
                    if (fps === settings.cameraFrameRate) return;
                    settingsFeedback();
                    settings.set('cameraFrameRate', fps);
                  }}
                />
              ))}
            </ChipRow>
          </FieldRow>
          <FieldRow icon={DashboardSpeed01Icon} title="Bitrate" disabled={locked}>
            <ChipRow>
              {CAMERA_STREAM_BITRATES_KBPS.map((kbps) => (
                <Chip
                  key={kbps}
                  label={formatBitrate(kbps * 1000)}
                  selected={kbps === settings.cameraBitrateKbps}
                  onPress={() => {
                    if (kbps === settings.cameraBitrateKbps) return;
                    settingsFeedback();
                    settings.set('cameraBitrateKbps', kbps);
                  }}
                />
              ))}
            </ChipRow>
          </FieldRow>
          {capability && capability.codecs.length > 1 ? (
            <FieldRow icon={Video01Icon} title="Codec" disabled={locked}>
              <Segments
                label="Codec"
                options={capability.codecs.map((c) => ({ value: c, label: c === 'hevc' ? 'HEVC' : 'H.264' }))}
                value={settings.cameraCodec}
                onChange={(v) => settings.set('cameraCodec', v)}
              />
            </FieldRow>
          ) : null}
        </>
      ) : (
        <>
          <FieldRow icon={Video01Icon} title="Quality" value={quality} disabled={locked}>
            <ChipRow>
              {phoneQualities.map((q) => (
                <Chip
                  key={q}
                  label={q === 'cameraFeed' ? 'Camera feed' : '1080p'}
                  selected={q === chosenQuality}
                  onPress={() => {
                    if (q === chosenQuality) return;
                    settingsFeedback();
                    settings.set('quality', q);
                  }}
                />
              ))}
            </ChipRow>
          </FieldRow>
          <SwitchRow icon={Mic01Icon} title="Microphone" value={settings.microphone} onChange={(v) => settings.set('microphone', v)} disabled={locked} />
        </>
      )}
      <SwitchRow icon={ViewIcon} title="Show on monitor" value={settings.showOnMonitor} onChange={(v) => settings.set('showOnMonitor', v)} />
      {streaming ? (
        <ActionRow icon={StopIcon} title="Live" action="End stream" destructive onPress={askEndStream} last />
      ) : (
        <ActionRow
          icon={LiveStreaming01Icon}
          title="Go live"
          subtitle={blocker ?? undefined}
          action="Go live"
          disabled={!!blocker}
          onPress={() => {
            if (blocker) return;
            dismissLiveStreamNotice();
            askGoLive();
          }}
          last
        />
      )}
    </Group>
  );
}

function createStyles(colors: ThemeColors) {
  return {
    field: {
      width: 176,
      minHeight: 40,
      borderRadius: 12,
      paddingHorizontal: 12,
      fontFamily: fonts.medium,
      fontSize: 14,
    },
    keyField: { width: 132 },
    inline: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 12 },
    action: { fontFamily: fonts.semibold, fontSize: 14, color: colors.primary },
    off: { opacity: 0.4 },
  };
}
