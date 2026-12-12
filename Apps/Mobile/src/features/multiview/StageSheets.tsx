import { ArrowRight01Icon, Camera01Icon } from '@hugeicons/core-free-icons';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { jamTiles, tileJamTarget } from '@/camera/multiview/timecodeTargets';
import type { TileSnapshot } from '@/camera/multiview/types';
import { Button } from '@/components/button';
import { Chip } from '@/components/chip';
import { ChipRow, FieldSection } from '@/components/field-section';
import { Icon } from '@/components/icon';
import { SegmentedControl } from '@/components/segmented-control';
import { SettingsGroup, SettingsRow } from '@/components/settings-ui';
import { Sheet } from '@/components/sheet';
import { TextField } from '@/components/text-field';
import { fonts, spacing, type ThemeColors, useTheme, useThemedStyles } from '@/constants/theme';
import { guideChipLabel, primaryGuide } from '@/core/media';
import {
  STAGE_LAYOUT_TITLE,
  TIMECODE_JAM_MODES,
  TIMECODE_JAM_MODE_LABEL,
  TIMECODE_JAM_PRESETS,
  DEFAULT_JAM_REQUEST,
  isJammed,
  jamRowStatus,
  jamSummary,
  jamTitle,
  layoutFits,
  offeredLayouts,
  orderedOutcomes,
  parseStart,
  runTimecodeJam,
  sameStart,
  secondsOfDay,
  startLabel,
  type StageLayout,
  type TimecodeJamMode,
  type TimecodeJamReport,
  type TimecodeJamStart,
} from '@/core/multicam';
import { AssistOptionsSheet } from '@/features/assists/AssistInspector';
import { useAssists } from '@/state/assists';
import { ToggleLine } from './MultiviewSheets';

// ───────────────────────────── layout ─────────────────────────────

export type AllTilesKey = 'lut' | 'guides' | 'falseColor' | 'meters';
export type AllTilesState = Record<AllTilesKey, 'on' | 'off' | 'mixed'>;

const ALL_TILES: { key: AllTilesKey; title: string }[] = [
  { key: 'lut', title: 'LUT' },
  { key: 'guides', title: 'Guides' },
  { key: 'falseColor', title: 'False Color' },
  { key: 'meters', title: 'Audio meters' },
];

/**
 * The layout picker (OpenCine `de3c4ba3`): the layouts this stage offers, a layout too small for
 * the cameras on stage disabled; then the switches that set one tool on every tile (each tile
 * keeps its own look; a mixed stage reads "Some").
 */
export function LayoutSheet({
  visible,
  onClose,
  layout,
  slots,
  members,
  onLayout,
  allTiles,
  onAllTiles,
}: {
  visible: boolean;
  onClose: () => void;
  layout: StageLayout;
  slots: number;
  members: number;
  onLayout: (layout: StageLayout) => void;
  allTiles: AllTilesState;
  onAllTiles: (key: AllTilesKey, on: boolean) => void;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const guides = useAssists((s) => s.options.guides);
  const [guidesOpen, setGuidesOpen] = useState(false);
  const custom = guides.style?.customRatio;
  const ratio = guideChipLabel(primaryGuide(guides.last, guides.selected, custom), guides.selected, custom);
  return (
    <>
      <Sheet visible={visible && !guidesOpen} title="Layout" onClose={onClose}>
        <View style={styles.stack}>
          <ChipRow>
            {offeredLayouts(slots).map((l) => (
              <Chip key={l} label={STAGE_LAYOUT_TITLE[l]} selected={l === layout} disabled={!layoutFits(l, slots, members)} onPress={() => onLayout(l)} />
            ))}
          </ChipRow>
          <FieldSection title="Every tile">
            {ALL_TILES.map(({ key, title }) => (
              <ToggleLine
                key={key}
                testID={`multiview.all.${key}`}
                title={title}
                value={allTiles[key] === 'on'}
                detail={allTiles[key] === 'mixed' ? 'Some' : null}
                onChange={() => onAllTiles(key, allTiles[key] !== 'on')}
              />
            ))}
            <Pressable
              testID="multiview.guideOptions"
              accessibilityRole="button"
              accessibilityLabel="Frame lines"
              accessibilityValue={{ text: ratio }}
              onPress={() => setGuidesOpen(true)}
              style={({ pressed }) => [styles.valueLine, pressed && { opacity: 0.6 }]}
            >
              <Text style={styles.valueTitle}>Frame lines</Text>
              <View style={styles.valueEnd}>
                <Text style={styles.value}>{ratio}</Text>
                <Icon icon={ArrowRight01Icon} size={16} color={colors.mutedForeground} />
              </View>
            </Pressable>
          </FieldSection>
        </View>
      </Sheet>
      {/* The app's own guide options (shared with Live View), opened from here. */}
      <AssistOptionsSheet tool="GUIDES" visible={visible && guidesOpen} onClose={() => setGuidesOpen(false)} lead={null} />
    </>
  );
}

// ───────────────────────────── timecode jam ─────────────────────────────

const JAM_CLOCK = { now: () => Date.now(), sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) };

/**
 * Timecode jam (OpenCine `6b04e344`, `cd1749f7`, `e5623d16`, `fede2839`): the mode, the start,
 * every camera with its readiness or last outcome, and one jam that writes them together and reads
 * them back. A camera this app cannot set timecode on says so on its row.
 */
export function TimecodeJamSheet({ visible, onClose, tiles }: { visible: boolean; onClose: () => void; tiles: TileSnapshot[] }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [mode, setMode] = useState<TimecodeJamMode>(DEFAULT_JAM_REQUEST.mode);
  const [start, setStart] = useState<TimecodeJamStart>(DEFAULT_JAM_REQUEST.start);
  const [typed, setTyped] = useState('');
  const [report, setReport] = useState<TimecodeJamReport | null>(null);
  const [jamming, setJamming] = useState(false);
  const [, tick] = useState(0);

  // Running timecodes on the rows; a fresh report each time the sheet opens.
  useEffect(() => {
    if (!visible) return;
    setReport(null);
    const t = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(t);
  }, [visible]);

  const listed = jamTiles(tiles);
  const targets = useMemo(() => listed.map(tileJamTarget), [listed.map((t) => `${t.slot}:${t.camera?.id}`).join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const cameras = targets.map((t) => t.prepare());
  const ready = cameras.filter((c) => c.readiness === 'ready').length;
  const unsupported = cameras.length > 0 && cameras.every((c) => c.readiness === 'unsupported');
  const typedStart = typed ? parseStart(typed) : null;
  const badTyped = !!typed && typed.length >= 11 && typedStart?.kind !== 'manual';

  const choose = (s: TimecodeJamStart) => {
    setStart(s);
    setTyped('');
    setReport(null);
  };
  const jam = async () => {
    setJamming(true);
    setReport(null);
    try {
      setReport(await runTimecodeJam({ mode, start }, targets, JAM_CLOCK, () => secondsOfDay(new Date())));
    } finally {
      setJamming(false);
    }
  };
  const outcomes = report ? orderedOutcomes(report) : [];

  return (
    <Sheet
      visible={visible}
      title="Timecode"
      onClose={onClose}
      footer={
        <View style={styles.footer}>
          {report ? (
            <Text testID="multiview.tc.summary" style={styles.summary}>
              {jamSummary(outcomes)}
            </Text>
          ) : null}
          <Button testID="multiview.tc.jam" title={jamTitle(ready, jamming)} size="lg" loading={jamming} disabled={!ready || jamming} onPress={jam} />
        </View>
      }
    >
      <View style={styles.stack}>
        <SegmentedControl
          accessibilityLabel="Timecode mode"
          options={TIMECODE_JAM_MODES.map((m) => ({ value: m, label: TIMECODE_JAM_MODE_LABEL[m] }))}
          value={mode}
          onChange={(m) => {
            setMode(m);
            setReport(null);
          }}
        />
        <FieldSection title="Start">
          <ChipRow>
            {TIMECODE_JAM_PRESETS.map((p) => (
              <Chip key={startLabel(p)} label={startLabel(p)} selected={!typed && sameStart(p, start)} onPress={() => choose(p)} />
            ))}
          </ChipRow>
          <TextField
            testID="multiview.tc.start"
            value={typed}
            onChangeText={(v) => {
              setTyped(v);
              const s = parseStart(v);
              if (s?.kind === 'manual') {
                setStart(s);
                setReport(null);
              }
            }}
            placeholder="HH:MM:SS:FF"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="numbers-and-punctuation"
            maxLength={11}
          />
          {badTyped ? <Text style={[styles.line, styles.error]}>Use HH:MM:SS:FF, before 24:00:00:00.</Text> : null}
        </FieldSection>
        {cameras.length ? (
          <SettingsGroup label="Cameras">
            {cameras.map((c, i) => {
              const o = report?.outcomes[c.slot];
              const tone = o ? (isJammed(o) ? colors.success : o.kind === 'skipped' ? undefined : colors.warning) : undefined;
              const running = listed[i]?.session?.getState().recording.timecode;
              return (
                <SettingsRow
                  key={c.slot}
                  icon={Camera01Icon}
                  title={c.name}
                  subtitle={jamRowStatus(c, report)}
                  subtitleColor={tone}
                  accessory={running && c.readiness !== 'unsupported' ? <Text style={styles.timecode}>{running}</Text> : undefined}
                  last={i === cameras.length - 1}
                />
              );
            })}
          </SettingsGroup>
        ) : (
          <Text style={styles.line}>No cameras</Text>
        )}
        {unsupported ? <Text style={styles.line}>{cameras.length === 1 ? "This camera can't" : "These cameras can't"} set timecode from the app.</Text> : null}
      </View>
    </Sheet>
  );
}

function createStyles(colors: ThemeColors) {
  return {
    stack: { gap: spacing.md, paddingBottom: spacing.sm },
    line: { fontFamily: fonts.regular, fontSize: 14, lineHeight: 19, color: colors.mutedForeground },
    error: { color: colors.destructive },
    footer: { gap: spacing.sm, paddingHorizontal: spacing.md, paddingTop: spacing.sm, paddingBottom: spacing.md },
    summary: { fontFamily: fonts.semibold, fontSize: 14, color: colors.foreground },
    timecode: { fontFamily: fonts.semibold, fontSize: 13, color: colors.foreground, fontVariant: ['tabular-nums' as const] },
    valueLine: { flexDirection: 'row' as const, alignItems: 'center' as const, justifyContent: 'space-between' as const, minHeight: 44 },
    valueTitle: { fontFamily: fonts.medium, fontSize: 15, color: colors.foreground },
    valueEnd: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 6 },
    value: { fontFamily: fonts.medium, fontSize: 13, color: colors.mutedForeground },
  };
}
