/**
 * `MediaFileStore` on expo-file-system: camera media under `<cache>/media/…` (thumbnails,
 * playback proxies) and `<documents>/media/…` (downloaded originals, which the Phone tab lists).
 *
 * Networking: the GET goes through the platform HTTP stack (URLSession / OkHttp). On Android the
 * Wi-Fi module binds the whole process to the camera network once it joins (`PocketWifiJoiner`
 * → `bindProcessToNetwork`), so `http://192.168.2.1` is reached over the camera Wi-Fi even with
 * mobile data on. Cleartext HTTP needs `usesCleartextTraffic` (Android) and
 * `NSAllowsLocalNetworking` (iOS), both set in app.json.
 */
import { Directory, File, Paths } from 'expo-file-system';
import { type MediaCacheEntry, mediaCacheVictims } from '@/core/media/cacheLimit';
import type { MediaFileArea, MediaFileStore } from './deps';

function root(area: MediaFileArea): Directory {
  return new Directory(area === 'cache' ? Paths.cache : Paths.document, 'media');
}

function fileAt(area: MediaFileArea, path: string): File {
  return new File(root(area), ...path.split('/').filter(Boolean));
}

function ensureParent(file: File): void {
  const parent = file.parentDirectory;
  if (!parent.exists) parent.create({ intermediates: true, idempotent: true });
}

/** Every file under `dir`, with its size and age. */
function cacheEntries(dir: Directory, out: MediaCacheEntry<File>[], keep: ReadonlySet<string>): void {
  for (const entry of dir.list()) {
    if (entry instanceof Directory) {
      cacheEntries(entry, out, keep);
      continue;
    }
    const info = entry.info();
    // A `.part` file is a download in flight; `keep` is what was just written or is in use.
    const isProtected = entry.name.endsWith('.part') || keep.has(entry.uri);
    out.push({ key: entry, bytes: info.size ?? entry.size ?? 0, lastUsedMs: info.modificationTime ?? 0, isProtected });
  }
}

/**
 * Keeps `<cache>/media` (thumbnails, playback proxies) under `limitBytes`, oldest first
 * (OpenCine `737342c5`). Downloaded originals in documents are the operator's and never trimmed.
 * Returns the bytes freed.
 */
export function trimMediaCache(limitBytes: number, keep: readonly string[] = []): number {
  try {
    const dir = root('cache');
    if (!dir.exists) return 0;
    const entries: MediaCacheEntry<File>[] = [];
    cacheEntries(dir, entries, new Set(keep));
    let freed = 0;
    for (const file of mediaCacheVictims(entries, limitBytes)) {
      try {
        const size = file.size ?? 0;
        file.delete();
        freed += size;
      } catch {
        // In use or already gone: it counts again next time.
      }
    }
    return freed;
  } catch {
    return 0;
  }
}

/** The store with the operator's cache limit: each finished cache download trims the oldest files. */
export function limitedMediaFileStore(limitBytes: () => number): MediaFileStore {
  return {
    ...expoMediaFileStore,
    async download(url, area, path, options) {
      const done = await expoMediaFileStore.download(url, area, path, options);
      if (area === 'cache') trimMediaCache(limitBytes(), [done.uri]);
      return done;
    },
  };
}

export const expoMediaFileStore: MediaFileStore = {
  existing(area, path) {
    try {
      const f = fileAt(area, path);
      if (!f.exists) return null;
      const size = f.size ?? 0;
      return size > 0 ? { uri: f.uri, size } : null;
    } catch {
      return null;
    }
  },

  async download(url, area, path, options) {
    const dest = fileAt(area, path);
    ensureParent(dest);
    const part = new File(dest.parentDirectory, `${dest.name}.part`);
    try {
      if (part.exists) part.delete();
    } catch {
      // A stale part file that cannot be removed is overwritten below.
    }
    const written = await File.downloadFileAsync(url, part, {
      idempotent: true,
      signal: options?.signal,
      onProgress: options?.onProgress ? ({ bytesWritten, totalBytes }) => options.onProgress?.(bytesWritten, totalBytes > 0 ? totalBytes : 0) : undefined,
    });
    if (dest.exists) dest.delete();
    written.move(dest);
    return { uri: dest.uri, size: dest.size ?? written.size ?? 0 };
  },

  remove(area, path) {
    try {
      const f = fileAt(area, path);
      if (f.exists) f.delete();
    } catch {
      // Already gone.
    }
  },
};
