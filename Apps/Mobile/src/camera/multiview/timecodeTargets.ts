/**
 * The Multiview timecode jam's targets: one per camera tile, over that tile's own session. A tile
 * is ready when it is live, not recording, and its session can write timecode
 * (`CameraController.setTimecode`, optional). DJI sessions have no timecode write (their
 * `timecode_info` is read-only upstream too), so a DJI tile reads `unsupported` and the panel says
 * so; the demo session simulates the write (a demo model without timecode, Nano, reads
 * `unsupported` too). Shared feeds are watched, never commanded: they are
 * not jam targets. Read-back is the camera's own running timecode (`recording.timecode`).
 */
import { TimecodeJamRefusal, parseTimecode, timecodeRate, type TimecodeJamCamera, type TimecodeJamTarget } from '@/core/multicam';
import type { TileSnapshot } from './types';

/** The tiles a jam lists, in slot order: every camera on the stage but shared feeds. */
export const jamTiles = (tiles: TileSnapshot[]) => tiles.filter((t) => t.camera && t.session && !t.feed);

/** A tile's target: its readiness is read synchronously from the session's state. */
export type TileJamTarget = Omit<TimecodeJamTarget, 'prepare'> & { prepare(): TimecodeJamCamera };

export function tileJamTarget(tile: TileSnapshot): TileJamTarget {
  const session = tile.session;
  const name = tile.camera?.name ?? `Camera ${tile.slot + 1}`;
  return {
    prepare(): TimecodeJamCamera {
      const state = session?.getState();
      const base = { slot: tile.slot, name, framesPerSecond: timecodeRate(state?.format.fps) };
      if (!session || !state || state.connection.phase !== 'live') return { ...base, readiness: 'unavailable' };
      if (!session.control.setTimecode || !state.capabilities.timecode) return { ...base, readiness: 'unsupported' };
      if (state.recording.recording) return { ...base, readiness: 'recording' };
      return { ...base, readiness: 'ready' };
    },
    async write(mode, origin) {
      if (!session?.control.setTimecode) throw new TimecodeJamRefusal("This camera can't set timecode.");
      try {
        await session.control.setTimecode({ mode, origin });
      } catch (e) {
        throw new TimecodeJamRefusal(e instanceof Error && e.message ? e.message : TimecodeJamRefusal.generic);
      }
    },
    readBack() {
      const label = session?.getState().recording.timecode;
      return { running: label ? parseTimecode(label) : null, stored: null };
    },
  };
}
