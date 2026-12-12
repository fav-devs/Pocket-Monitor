import { Layers01Icon } from '@hugeicons/core-free-icons';
import { useState } from 'react';
import { ActionSheet } from '@/components/action-sheet';
import { REFERENCE_COPY as COPY, savingDropsOldest } from '@/core/reference';
import { ToolWell } from '@/features/media/PlaybackParts';
import { useReference } from '@/state/reference';
import { saveReference } from './actions';
import { canCapturePlayback, capturePlayback, type PlaybackCaptureInput } from './capture';

/**
 * Playback's "Use as reference": the paused frame becomes the shown reference for the next visit
 * to the live view. One confirmation when saving would drop the oldest kept reference. Only on a
 * paused clip (a frame that is still moving is not the one the operator chose).
 */
export function PlaybackReferenceWell({
  input,
  playing,
  notice,
}: {
  input: PlaybackCaptureInput;
  playing: boolean;
  notice: (message: string) => void;
}) {
  const saving = useReference((s) => s.saving);
  const full = useReference((s) => savingDropsOldest(s.list));
  const [confirming, setConfirming] = useState(false);
  const can = canCapturePlayback(input) && !playing && !saving;
  const save = () => {
    void saveReference('playback', () => capturePlayback(input), true).then((ok) =>
      notice(ok ? COPY.saved : `${COPY.unavailableTitle}. ${COPY.unavailablePlayback}`),
    );
  };
  return (
    <>
      <ToolWell
        icon={Layers01Icon}
        label={COPY.useAsReference}
        caption={saving ? COPY.saving : COPY.title}
        active={saving}
        disabled={!can}
        onPress={() => (full ? setConfirming(true) : save())}
      />
      <ActionSheet
        visible={confirming}
        title={COPY.replaceTitle}
        actions={[{ label: COPY.replaceConfirm, icon: Layers01Icon, onPress: save }]}
        onClose={() => setConfirming(false)}
      />
    </>
  );
}
