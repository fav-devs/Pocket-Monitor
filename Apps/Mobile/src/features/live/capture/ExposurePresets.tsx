import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useCamera, useCameraSession } from '@/camera';
import { monitorPanel as P } from '@/constants/monitor';
import { fonts, useThemedStyles } from '@/constants/theme';
import { capturePreset, cleanName, type ExposurePreset, PRESET_NAME_MAX, PresetCopy, presetScope, suggestedName } from '@/core/presets/exposurePreset';
import { useCameraPresets, useModelPresets } from '@/state/cameraPresets';
import { haptics } from '../haptics';
import { PanelHint, PanelLabel, PanelToggleKey } from '../panel/kit';
import { presetSnapshot, recallPreset } from './cameraPresets';

const MESSAGE_MS = 5000;
const newId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A small text key on the dark panel (Save, Update, Delete, Cancel). */
function Key({ label, onPress, tone, disabled }: { label: string; onPress: () => void; tone?: 'primary' | 'destructive'; disabled?: boolean }) {
  const styles = useThemedStyles(createStyles);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={{ top: 6, bottom: 6 }}
      onPress={() => {
        haptics.selection();
        onPress();
      }}
      style={({ pressed }) => [styles.key, tone === 'primary' && styles.keyPrimary, disabled && styles.faint, pressed && styles.pressed]}
    >
      <Text style={[styles.keyText, tone === 'primary' && styles.keyTextPrimary, tone === 'destructive' && styles.keyTextDestructive]}>{label}</Text>
    </Pressable>
  );
}

/**
 * Exposure and white balance presets (OpenCine `473c5c89`): tap to recall, hold to update or
 * delete, Save to keep the camera's current values under a name. One list per camera model.
 */
export function ExposurePresets() {
  const styles = useThemedStyles(createStyles);
  const session = useCameraSession();
  const scope = useCamera((s) => presetScope(s.identity?.model));
  const live = useCamera((s) => s.connection.phase === 'live');
  const presets = useModelPresets(scope);
  const { save, remove } = useCameraPresets();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const clear = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (clear.current) clearTimeout(clear.current);
  }, []);

  if (!scope) return null;

  const say = (text: string) => {
    setMessage(text);
    if (clear.current) clearTimeout(clear.current);
    clear.current = setTimeout(() => setMessage(null), MESSAGE_MS);
  };

  const saveAs = (chosen: string, id = newId()) => {
    const preset = capturePreset(chosen, id, presetSnapshot(session.getState()));
    if (!preset) {
      say('Nothing to save in this mode');
      return;
    }
    save(scope, preset);
    haptics.medium();
    say(`Saved ${preset.name} · ${PresetCopy.summary(preset.values)}`);
  };

  const recall = async (preset: ExposurePreset) => {
    if (busy) return;
    if (!live) {
      say('Connect a camera first');
      return;
    }
    setBusy(true);
    haptics.medium();
    setEditing(null);
    try {
      say(PresetCopy.result(preset.name, await recallPreset(session, preset)));
    } finally {
      setBusy(false);
    }
  };

  const edited = presets.find((p) => p.id === editing) ?? null;

  return (
    <View testID="monitor.panel.exposure.presets" style={styles.wrap}>
      <PanelLabel
        trailing={
          <PanelToggleKey
            label="Save"
            accessibilityLabel="Save current exposure and white balance as a preset"
            on={naming}
            onPress={() => {
              setEditing(null);
              setName('');
              setNaming(!naming);
            }}
          />
        }
      >
        Presets
      </PanelLabel>
      {naming ? (
        <View style={styles.nameRow}>
          <TextInput
            accessibilityLabel="Preset name"
            autoFocus
            value={name}
            onChangeText={setName}
            maxLength={PRESET_NAME_MAX}
            placeholder={suggestedName(presets)}
            placeholderTextColor={P.faint}
            returnKeyType="done"
            onSubmitEditing={() => {
              saveAs(cleanName(name) || suggestedName(presets));
              setNaming(false);
            }}
            style={styles.input}
          />
          <Key
            label="Save"
            tone="primary"
            onPress={() => {
              saveAs(cleanName(name) || suggestedName(presets));
              setNaming(false);
            }}
          />
          <Key label="Cancel" onPress={() => setNaming(false)} />
        </View>
      ) : null}
      {presets.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip} keyboardShouldPersistTaps="handled">
          {presets.map((p) => {
            const on = p.id === editing;
            return (
              <Pressable
                key={p.id}
                testID="monitor.panel.exposure.preset"
                accessibilityRole="button"
                accessibilityLabel={`Recall ${p.name}`}
                accessibilityValue={{ text: PresetCopy.summary(p.values) }}
                accessibilityHint="Hold to update or delete"
                accessibilityActions={[{ name: 'activate' }, { name: 'longpress' }]}
                onAccessibilityAction={(e) => (e.nativeEvent.actionName === 'longpress' ? setEditing(p.id) : void recall(p))}
                disabled={busy}
                onPress={() => void recall(p)}
                onLongPress={() => {
                  haptics.medium();
                  setNaming(false);
                  setEditing(on ? null : p.id);
                }}
                delayLongPress={450}
                style={({ pressed }) => [styles.chip, on && styles.chipOn, busy && styles.faint, pressed && styles.pressed]}
              >
                <Text numberOfLines={1} style={styles.chipName}>
                  {p.name}
                </Text>
                <Text numberOfLines={1} style={styles.chipSummary}>
                  {PresetCopy.summary(p.values)}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}
      {edited ? (
        <View style={styles.editRow}>
          <Text numberOfLines={1} style={styles.editName}>
            {edited.name}
          </Text>
          <Key
            label="Update"
            onPress={() => {
              saveAs(edited.name, edited.id);
              setEditing(null);
            }}
          />
          <Key
            label="Delete"
            tone="destructive"
            onPress={() => {
              remove(scope, edited.id);
              setEditing(null);
              say(`Deleted ${edited.name}`);
            }}
          />
          <Key label="Done" onPress={() => setEditing(null)} />
        </View>
      ) : null}
      {message ? <PanelHint>{message}</PanelHint> : null}
    </View>
  );
}

function createStyles() {
  return {
    wrap: { borderTopWidth: 1, borderTopColor: P.hairline, paddingBottom: 8 },
    strip: { gap: 8, paddingHorizontal: 16, paddingTop: 6 },
    chip: {
      minHeight: 48,
      maxWidth: 200,
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: P.radius,
      backgroundColor: P.well,
      borderWidth: 1,
      borderColor: 'transparent',
      justifyContent: 'center' as const,
    },
    chipOn: { borderColor: P.outline },
    chipName: { fontFamily: fonts.semibold, fontSize: 13, color: P.text },
    chipSummary: { fontFamily: fonts.medium, fontSize: 11, color: P.muted, fontVariant: ['tabular-nums' as const], marginTop: 1 },
    nameRow: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 8, paddingHorizontal: 16, paddingTop: 6 },
    input: {
      flex: 1,
      minWidth: 0,
      height: 40,
      paddingHorizontal: 12,
      borderRadius: 10,
      backgroundColor: P.well,
      color: P.text,
      fontFamily: fonts.medium,
      fontSize: 14,
    },
    editRow: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 8, paddingHorizontal: 16, paddingTop: 8 },
    editName: { flex: 1, minWidth: 0, fontFamily: fonts.semibold, fontSize: 13, color: P.muted },
    key: { minHeight: 36, paddingHorizontal: 12, borderRadius: 10, alignItems: 'center' as const, justifyContent: 'center' as const, backgroundColor: P.well },
    keyPrimary: { backgroundColor: P.text },
    keyText: { fontFamily: fonts.semibold, fontSize: 13, color: P.text },
    keyTextPrimary: { color: P.dark },
    keyTextDestructive: { color: '#ff6b6b' },
    faint: { opacity: 0.4 },
    pressed: { opacity: 0.7 },
  };
}
