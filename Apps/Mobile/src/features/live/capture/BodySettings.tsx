import { Text, View } from 'react-native';
import { useCamera, useCameraSession, type BodySetting, type BodySettingsState } from '@/camera';
import { monitorPanel as P } from '@/constants/monitor';
import { fonts, useThemedStyles } from '@/constants/theme';
import { PanelGrid, PanelHeading, PanelHint, PanelRow, PanelSegments, RowValue, ValueButton } from '../panel/kit';

/**
 * The body's own settings (`CameraState.body`, Nikon today and the demo ZR): rows in the Camera
 * tab, and the Focus, Timecode and Sequences detail pages. Rules and refusals come from the
 * session; these only pick labels.
 */
export type BodyDetail = 'focus' | 'timecode' | 'sequences';

/** Run a body write; a refusal arrives as a notice, never an unhandled rejection. */
const useWrite = () => (p: Promise<unknown>) => {
  p.catch(() => {});
};

function nextOption(row: BodySetting): string | null {
  if (!row.options.length) return null;
  const i = row.value == null ? -1 : row.options.indexOf(row.value);
  return row.options[(i + 1) % row.options.length];
}

/** One setting: a value button that cycles its labels, or a plain readout. */
function SettingRow({ row, last }: { row: BodySetting; last?: boolean }) {
  const session = useCameraSession();
  const write = useWrite();
  const styles = useThemedStyles(createStyles);
  const next = nextOption(row);
  return (
    <PanelRow title={row.label} last={last} testID={`monitor.body.${row.id}`}>
      {next != null ? (
        <ValueButton
          label={row.value ?? '--'}
          accessibilityLabel={row.label}
          disabled={!!row.unavailable || row.options.length < 2}
          onPress={() => session.body && write(session.body.set(row.id, next))}
        />
      ) : (
        <Text numberOfLines={1} style={styles.readout}>
          {row.value ?? '--'}
        </Text>
      )}
    </PanelRow>
  );
}

function hints(rows: BodySetting[]) {
  return [...new Set(rows.map((r) => r.unavailable).filter((u): u is string => !!u))];
}

const group = (b: BodySettingsState, g: BodySetting['group']) => b.settings.filter((r) => r.group === g);
const find = (b: BodySettingsState, id: string) => b.settings.find((r) => r.id === id) ?? null;

/** Camera tab rows: lens, the detail pages, Picture Control, card, Hi-Res Zoom. */
export function BodyRows({ onDetail }: { onDetail: (d: BodyDetail) => void }) {
  const styles = useThemedStyles(createStyles);
  const body = useCamera((s) => s.body);
  const photo = useCamera((s) => s.format.shootingMode === 'photo');
  if (!body) return null;
  const run = find(body, 'tc.countUp');
  const pull = body.focusPull;
  const inline = [find(body, photo ? 'pc.photo' : 'pc.video'), find(body, 'card.slot'), find(body, 'card.free'), find(body, 'zoom.hiRes')].filter(
    (r): r is BodySetting => !!r,
  );
  return (
    <>
      {body.recordBlock ? <PanelHint tone="warning">{body.recordBlock}</PanelHint> : null}
      {body.lens ? (
        <PanelRow title="Lens" testID="monitor.body.lens">
          <Text numberOfLines={1} style={styles.readout}>
            {body.lens}
          </Text>
        </PanelRow>
      ) : null}
      <PanelRow testID="monitor.body.focus" title="Focus tools" onPress={() => onDetail('focus')}>
        <RowValue value={pull?.running ? 'Running' : pull?.marks.length ? `${pull.mode === 'pull' ? 'PULL' : 'SEQ'} ${pull.marks.length}` : ''} />
      </PanelRow>
      {run ? (
        <PanelRow testID="monitor.body.timecode" title="Timecode" onPress={() => onDetail('timecode')}>
          <RowValue value={run.value ?? ''} />
        </PanelRow>
      ) : null}
      {inline.map((r) => (
        <SettingRow key={r.id} row={r} />
      ))}
      {hints(inline).map((h) => (
        <PanelHint key={h}>{h}</PanelHint>
      ))}
      {body.focusStack || body.interval ? (
        <PanelRow testID="monitor.body.sequences" title="Stack & interval" onPress={() => onDetail('sequences')}>
          <RowValue value={body.focusStack?.running ? (body.focusStack.progress ?? 'Running') : body.interval?.running ? 'Running' : ''} />
        </PanelRow>
      ) : null}
    </>
  );
}

/** Movie AF, touch style, punch; then focus pull between marked AF points. */
export function BodyFocusDetail() {
  const body = useCamera((s) => s.body);
  const hasPoint = useCamera((s) => s.focus.hasPoint);
  const fx = useCamera((s) => s.focus.x);
  const fy = useCamera((s) => s.focus.y);
  const point = hasPoint ? { x: fx, y: fy } : null;
  const session = useCameraSession();
  const write = useWrite();
  if (!body) return null;
  const rows = group(body, 'focus');
  const pull = body.focusPull;
  const ctl = session.body?.focusPull;
  return (
    <View testID="monitor.body.focusDetail">
      {rows.map((r) => (
        <SettingRow key={r.id} row={r} />
      ))}
      {hints(rows).map((h) => (
        <PanelHint key={h}>{h}</PanelHint>
      ))}
      {pull && ctl ? (
        <>
          <PanelHeading>Focus pull</PanelHeading>
          <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
            <PanelSegments
              accessibilityLabel="Focus pull mode"
              options={['PULL', 'SEQ']}
              details={['On tap', 'Holds']}
              selected={pull.mode === 'pull' ? 0 : 1}
              disabled={pull.running}
              onSelect={(i) => ctl.setMode(i === 0 ? 'pull' : 'sequence')}
            />
          </View>
          {pull.marks.length ? (
            <PanelGrid
              accessibilityLabel="Focus marks"
              columns={3}
              disabled={pull.running}
              cells={pull.marks.map((m, i) => ({
                key: String(m.id),
                label: `${i + 1}`,
                detail: pull.mode === 'sequence' ? `${m.hold}s` : undefined,
                chosen: pull.activeIndex === i,
                onPress: () => ctl.removeMark(m.id),
              }))}
            />
          ) : null}
          <PanelRow title="Mark">
            <ValueButton
              label="Add point"
              accessibilityLabel="Add the focus point as a mark"
              disabled={!point || pull.running || pull.marks.length >= 6}
              onPress={() => point && ctl.addMark(point)}
            />
          </PanelRow>
          {pull.mode === 'sequence' ? (
            <PanelRow title="Hold">
              <ValueButton
                label={`${pull.newHold}s`}
                accessibilityLabel="Hold for new marks"
                disabled={pull.running}
                onPress={() => ctl.setHold(null, pull.holds[(pull.holds.indexOf(pull.newHold) + 1) % pull.holds.length])}
              />
            </PanelRow>
          ) : null}
          <PanelRow title={pull.running ? 'Pulling' : 'Run'} last={!pull.running && !pull.marks.length}>
            {pull.running && pull.mode === 'pull' ? <ValueButton label="Next" accessibilityLabel="Next mark" onPress={() => ctl.next()} /> : null}
            <ValueButton
              testID="monitor.body.pull.run"
              label={pull.running ? 'Stop' : 'Start'}
              accessibilityLabel={pull.running ? 'Stop focus pull' : 'Start focus pull'}
              disabled={!pull.running && (!!pull.unavailable || !pull.marks.length)}
              onPress={() => (pull.running ? ctl.stop() : write(ctl.start()))}
            />
          </PanelRow>
          {!pull.running && pull.marks.length ? (
            <PanelRow title="Marks" last>
              <ValueButton label="Clear" accessibilityLabel="Clear focus marks" onPress={() => ctl.clear()} />
            </PanelRow>
          ) : null}
          {pull.unavailable ? <PanelHint>{pull.unavailable}</PanelHint> : null}
        </>
      ) : null}
    </View>
  );
}

/** Rec TC, run mode, drop frame, origin. */
export function BodyTimecodeDetail() {
  const body = useCamera((s) => s.body);
  if (!body) return null;
  const rows = group(body, 'timecode');
  return (
    <View testID="monitor.body.timecodeDetail">
      {rows.map((r, i) => (
        <SettingRow key={r.id} row={r} last={i === rows.length - 1} />
      ))}
      {hints(rows).map((h) => (
        <PanelHint key={h}>{h}</PanelHint>
      ))}
    </View>
  );
}

const STACK_FRAMES = [3, 5, 10, 20, 50, 100];
const SHOTS = [10, 20, 50, 100, 300, 999];
const GAPS = [1, 2, 5, 10, 30, 60];
const OPENS = [1, 2, 4, 8, 15, 30, 60];
const cycle = (list: number[], v: number) => list[(list.indexOf(v) + 1) % list.length] ?? list[0];

/** Focus stacking (frames, step, direction) and the app-timed interval sequence (incl. Bulb / Time). */
export function BodySequencesDetail() {
  const body = useCamera((s) => s.body);
  const session = useCameraSession();
  const write = useWrite();
  if (!body) return null;
  const st = body.focusStack;
  const iv = body.interval;
  const stack = session.body?.focusStack;
  const interval = session.body?.interval;
  return (
    <View testID="monitor.body.sequencesDetail">
      {st && stack ? (
        <>
          <PanelHeading>Focus stack</PanelHeading>
          <PanelRow title="Frames">
            <ValueButton label={String(st.frames)} accessibilityLabel="Stack frames" disabled={st.running} onPress={() => stack.configure({ frames: cycle(STACK_FRAMES, st.frames) })} />
          </PanelRow>
          <PanelRow title="Step">
            <ValueButton label={String(st.step)} accessibilityLabel="Focus step" disabled={st.running} onPress={() => stack.configure({ step: cycle(st.steps, st.step) })} />
          </PanelRow>
          <PanelRow title="Toward">
            <ValueButton
              label={st.direction === 'near' ? 'Near' : 'Infinity'}
              accessibilityLabel="Stack direction"
              disabled={st.running}
              onPress={() => stack.configure({ direction: st.direction === 'near' ? 'infinity' : 'near' })}
            />
          </PanelRow>
          <PanelRow title={st.progress ?? 'Run'}>
            <ValueButton
              testID="monitor.body.stack.run"
              label={st.running ? 'Stop' : 'Start'}
              accessibilityLabel={st.running ? 'Stop focus stack' : 'Start focus stack'}
              disabled={!st.running && !!st.blocked}
              onPress={() => (st.running ? stack.stop() : write(stack.start()))}
            />
          </PanelRow>
          {st.blocked ? <PanelHint>{st.blocked}</PanelHint> : null}
        </>
      ) : null}
      {iv && interval ? (
        <>
          <PanelHeading>Interval</PanelHeading>
          <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
            <PanelSegments
              accessibilityLabel="Interval shutter"
              options={['Camera', 'Bulb', 'Time']}
              selected={iv.shutter === 'camera' ? 0 : iv.shutter === 'bulb' ? 1 : 2}
              disabled={iv.running}
              onSelect={(i) => interval.configure({ shutter: i === 0 ? 'camera' : i === 1 ? 'bulb' : 'time' })}
            />
          </View>
          <PanelRow title="Shots">
            <ValueButton label={String(iv.shots)} accessibilityLabel="Interval shots" disabled={iv.running} onPress={() => interval.configure({ shots: cycle(SHOTS, iv.shots) })} />
          </PanelRow>
          <PanelRow title="Gap">
            <ValueButton label={`${iv.gap}s`} accessibilityLabel="Interval gap" disabled={iv.running} onPress={() => interval.configure({ gap: cycle(GAPS, iv.gap) })} />
          </PanelRow>
          {iv.shutter !== 'camera' ? (
            <PanelRow title="Open">
              <ValueButton label={`${iv.open}s`} accessibilityLabel="Shutter open time" disabled={iv.running} onPress={() => interval.configure({ open: cycle(OPENS, iv.open) })} />
            </PanelRow>
          ) : null}
          <PanelRow title={iv.status ?? 'Run'} last>
            <ValueButton
              testID="monitor.body.interval.run"
              label={iv.running ? 'Stop' : 'Start'}
              accessibilityLabel={iv.running ? 'Stop interval' : 'Start interval'}
              disabled={!iv.running && !!iv.blocked}
              onPress={() => (iv.running ? interval.stop() : write(interval.start()))}
            />
          </PanelRow>
          {iv.blocked ? <PanelHint>{iv.blocked}</PanelHint> : null}
        </>
      ) : null}
    </View>
  );
}

/** The format sheet for a body that lists its own frame sizes and codecs (Nikon). */
export function BodyFormatSheet({ body, locked }: { body: BodySettingsState; locked: boolean }) {
  const session = useCameraSession();
  const write = useWrite();
  const size = find(body, 'format.size');
  const codec = find(body, 'format.codec');
  // "4K 30p · 3840×2160" and "H.265 10-bit MOV": the name large, the detail small under it.
  const split = (o: string): [string, string | undefined] => {
    if (o.includes(' · ')) return o.split(' · ') as [string, string];
    const words = o.split(' ');
    return words.length > 2 ? [words.slice(0, -2).join(' '), words.slice(-2).join(' ')] : [o, undefined];
  };
  const pick = (row: BodySetting, columns: number, label: string) => (
    <PanelGrid
      accessibilityLabel={label}
      disabled={locked || !!row.unavailable}
      columns={columns}
      cells={(row.options.length ? row.options : [row.value ?? '--']).map((o) => {
        const [main, detail] = split(o);
        return { key: o, label: main, detail, chosen: o === row.value, onPress: () => session.body && write(session.body.set(row.id, o)) };
      })}
    />
  );
  return (
    <View testID="monitor.panel.format">
      {locked ? <PanelHint tone="warning">Stop recording to change this.</PanelHint> : null}
      {size ? (
        <>
          <PanelHeading>Frame size</PanelHeading>
          {pick(size, 2, 'Frame size')}
        </>
      ) : null}
      {codec ? (
        <>
          <View style={{ height: 6 }} />
          <PanelHeading>Codec</PanelHeading>
          {pick(codec, 2, 'Codec')}
        </>
      ) : null}
    </View>
  );
}

function createStyles() {
  return {
    readout: { maxWidth: 220, fontFamily: fonts.medium, fontSize: 15, color: P.text, fontVariant: ['tabular-nums' as const] },
  };
}
