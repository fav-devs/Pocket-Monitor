/**
 * Settings → Media → "Send to AI Cut": Off / Ask / Automatic, and what each means on each route.
 *
 * - Off: nothing happens after downloads; Library and playback can still send by hand.
 * - Ask: after a run of downloads, a toast offers "Send N to AI Cut".
 * - Automatic: each run of downloads (and each editor export) goes into AI Cut's inbox as it lands.
 *   On iOS that only writes the App Group inbox (AI Cut is not opened); the desktop writes
 *   `Videos/Sondr/Inbox`. Android cannot send without the user (an intent needs them), so it asks,
 *   and so does an iOS build without the App Group (share sheet only).
 *
 * Pure.
 */

export type HandoffMode = 'off' | 'ask' | 'automatic';
export const HANDOFF_MODES: readonly HandoffMode[] = ['off', 'ask', 'automatic'];
export const DEFAULT_HANDOFF_MODE: HandoffMode = 'off';

export function isHandoffMode(v: unknown): v is HandoffMode {
  return v === 'off' || v === 'ask' || v === 'automatic';
}

/**
 * How a batch reaches AI Cut on this device:
 * - `inbox`: iOS App Group container `Inbox/<id>/`;
 * - `intent`: Android `ACTION_SEND_MULTIPLE` to AI Cut (a chooser when it is not installed);
 * - `folder`: desktop `Videos/Sondr/Inbox/<id>/`;
 * - `share`: the system share sheet (iOS without the App Group);
 * - `demo`: the browser preview; nothing is written.
 */
export type HandoffRoute = 'inbox' | 'intent' | 'folder' | 'share' | 'demo';

/** Routes that can write a batch without the user (an inbox or a folder). */
export function writesUnattended(route: HandoffRoute): boolean {
  return route === 'inbox' || route === 'folder' || route === 'demo';
}

/** After a run of downloads (or an export): nothing, offer a send, or write it now. */
export function afterDownloads(mode: HandoffMode, route: HandoffRoute): 'none' | 'ask' | 'write' {
  if (mode === 'off') return 'none';
  if (mode === 'ask') return 'ask';
  return writesUnattended(route) ? 'write' : 'ask';
}

/** iOS opens AI Cut after a send the user asked for; an automatic write never does. */
export function opensAiCut(origin: HandoffOrigin, route: HandoffRoute): boolean {
  return route === 'inbox' && origin === 'manual';
}

/** Why a batch exists. */
export type HandoffOrigin = 'download' | 'manual' | 'export';

export function clipCount(n: number): string {
  return n === 1 ? '1 clip' : `${n} clips`;
}

/** "Send 3 to AI Cut". */
export function sendLabel(n: number): string {
  return `Send ${n} to AI Cut`;
}

/** "3 waiting for AI Cut". */
export function waitingLabel(n: number): string {
  return `${n} waiting for AI Cut`;
}

export const modeTitles: Record<HandoffMode, string> = { off: 'Off', ask: 'Ask', automatic: 'Automatic' };
