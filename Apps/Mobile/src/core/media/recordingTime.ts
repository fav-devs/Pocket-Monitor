/**
 * The card's remaining record time as the storage chip reads it.
 *
 * From an hour up it reads like the camera body's own display, hours then two-digit minutes
 * (`1h25m`), as OpenCine `ce74f569` (`RecordingTimeLabel`, Apache-2.0, `Fixtures/recording-time.tsv`).
 * Under an hour Pocket Monitor keeps its compact whole minutes (`47m`) where upstream writes `47 Min`.
 * An estimate keeps upstream's `~` mark; a negative or absent value has no label.
 */
export function recordingTimeLabel(minutes: number | null | undefined, estimated = false): string | null {
  if (minutes == null || !Number.isFinite(minutes) || minutes < 0) return null;
  const m = Math.floor(minutes);
  const mark = estimated ? '~' : '';
  if (m < 60) return `${mark}${m}m`;
  return `${mark}${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`;
}

/** The same label from the status's remaining seconds (`-1` unknown). */
export const remainingRecordLabel = (sec: number): string | null => (Number.isFinite(sec) && sec >= 0 ? recordingTimeLabel(Math.floor(sec / 60)) : null);
