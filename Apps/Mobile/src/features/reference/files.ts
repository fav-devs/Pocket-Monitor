/**
 * Reference pictures on phones: JPEG files in the app's own cache folder (`References/<id>.jpg`).
 * The cache is never backed up (iCloud, Android Auto Backup) and nothing here uploads them; the
 * system may clear it when the phone runs short of space, and a missing file just drops its entry.
 * The browser and the desktop app keep them in IndexedDB instead (`files.web.ts`).
 */
import { Directory, File, Paths } from 'expo-file-system';
import type { CapturedStill } from './capture.types';

function folder(): Directory {
  const dir = new Directory(Paths.cache, 'References');
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return dir;
}

const fileFor = (id: string) => new File(folder(), `${id}.jpg`);

function base64Bytes(b64: string): Uint8Array {
  const bin = globalThis.atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Writes the still under `id`. Throws when it cannot. */
export async function writeReferencePicture(id: string, still: CapturedStill): Promise<void> {
  const dest = fileFor(id);
  if (dest.exists) dest.delete();
  if (still.kind === 'file') {
    const source = new File(still.uri);
    await source.copy(dest);
    // The snapshot's own copy was only ever a hand-over in the cache.
    if (still.temporary) {
      try {
        source.delete();
      } catch {
        // The system clears the cache in time.
      }
    }
    return;
  }
  if (still.kind === 'jpeg') {
    dest.create({ overwrite: true });
    await dest.write(still.bytes);
    return;
  }
  const comma = still.url.indexOf(',');
  if (!/^data:image\/jpe?g;base64,/i.test(still.url) || comma < 0) throw new Error('Not a JPEG');
  dest.create({ overwrite: true });
  await dest.write(base64Bytes(still.url.slice(comma + 1)));
}

/** The picture's URI, or null when it is gone. */
export async function referencePictureUri(id: string): Promise<string | null> {
  try {
    const file = fileFor(id);
    return file.exists ? file.uri : null;
  } catch {
    return null;
  }
}

/** Synchronous on phones (a path), so the overlay draws without a frame of delay. */
export function referencePictureUriNow(id: string): string | null {
  try {
    const file = fileFor(id);
    return file.exists ? file.uri : null;
  } catch {
    return null;
  }
}

export async function deleteReferencePicture(id: string): Promise<void> {
  try {
    const file = fileFor(id);
    if (file.exists) file.delete();
  } catch {
    // Already gone.
  }
}
