/**
 * Reference pictures in the browser and the desktop app: JPEG data URLs in this origin's
 * IndexedDB (`pm-references`), on this computer only, never uploaded. Phones: `files.ts`.
 */
import type { CapturedStill } from './capture.types';

const DB = 'pm-references';
const STORE = 'pictures';
const cache = new Map<string, string>();

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('No IndexedDB'));
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
}

async function run<T>(mode: IDBTransactionMode, body: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = body(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB aborted'));
    });
  } finally {
    db.close();
  }
}

function bytesToDataUrl(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/jpeg;base64,${btoa(bin)}`;
}

/** Writes the still under `id`. Throws when it cannot. */
export async function writeReferencePicture(id: string, still: CapturedStill): Promise<void> {
  const url = still.kind === 'dataUrl' ? still.url : still.kind === 'jpeg' ? bytesToDataUrl(still.bytes) : null;
  if (!url) throw new Error('No picture');
  await run('readwrite', (s) => s.put(url, id));
  cache.set(id, url);
}

export async function referencePictureUri(id: string): Promise<string | null> {
  const held = cache.get(id);
  if (held) return held;
  try {
    const url = await run<unknown>('readonly', (s) => s.get(id));
    if (typeof url !== 'string') return null;
    cache.set(id, url);
    return url;
  } catch {
    return null;
  }
}

/** Only what this page has already read; `useReferencePicture` reads the rest. */
export function referencePictureUriNow(id: string): string | null {
  return cache.get(id) ?? null;
}

export async function deleteReferencePicture(id: string): Promise<void> {
  cache.delete(id);
  try {
    await run('readwrite', (s) => s.delete(id));
  } catch {
    // Already gone.
  }
}
