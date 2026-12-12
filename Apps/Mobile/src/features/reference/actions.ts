/**
 * What the Reference controls do: save (live or a paused clip), show or hide, forget. The store is
 * `src/state/reference.ts`; pictures go through `files` (app storage only).
 */
import { newReferenceId, referenceTapAction, type SavedReference } from '@/core/reference';
import { useReference } from '@/state/reference';
import type { CapturedStill } from './capture.types';
import { deleteReferencePicture, writeReferencePicture } from './files';

/**
 * Captures once and keeps it as the shown reference. Failures keep what was there and raise
 * `failed`. `show` also turns the comparison on (a first REF tap, a frame chosen in Playback).
 */
export async function saveReference(source: 'live' | 'playback', capture: () => Promise<CapturedStill | null>, show: boolean): Promise<boolean> {
  const store = useReference.getState();
  if (store.saving) return false;
  store.setSaving(true);
  store.setFailed(null);
  try {
    const still = await capture();
    if (!still || !(still.aspect > 0)) throw new Error('No picture');
    const id = newReferenceId(Date.now(), Math.random());
    await writeReferencePicture(id, still);
    const ref: SavedReference = { id, aspect: still.aspect, width: still.width, height: still.height, createdAt: Date.now(), source };
    const dropped = useReference.getState().keep(ref, show);
    await Promise.all(dropped.map((r) => deleteReferencePicture(r.id)));
    return true;
  } catch {
    useReference.getState().setFailed(source);
    return false;
  } finally {
    useReference.getState().setSaving(false);
  }
}

export async function forgetReference(id: string): Promise<void> {
  const gone = useReference.getState().forget(id);
  if (gone) await deleteReferencePicture(gone.id);
}

export async function forgetAllReferences(): Promise<void> {
  const gone = useReference.getState().forgetAll();
  await Promise.all(gone.map((r) => deleteReferencePicture(r.id)));
}

/**
 * A tap on REF (or the desktop's D): with nothing saved it captures and shows; a ready reference
 * shows or hides; one that does not fit, or no picture to take, opens the inspector. A failed
 * capture opens it too, where it says the reference is unavailable.
 */
export function tapReference(state: { compatible: boolean; canCapture: boolean; capture: () => Promise<CapturedStill | null> }): void {
  const s = useReference.getState();
  const hasReference = s.list.length > 0;
  const action = referenceTapAction({ hasReference, compatible: state.compatible, canCapture: state.canCapture, saving: s.saving });
  if (action === 'toggle') s.update({ visible: !s.settings.visible });
  else if (action === 'options') s.setInspector(true);
  else
    void saveReference('live', state.capture, true).then((ok) => {
      if (!ok) useReference.getState().setInspector(true);
    });
}
