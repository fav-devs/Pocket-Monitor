/**
 * Quiet sightings and Reconnect last cameras.
 *
 * - A camera the scan has not reported within its sighting lifetime leaves the Add list, so the
 *   operator never taps a camera that went quiet and waits for "not found". Saved setups stay
 *   listed (they are offered from this phone's memory, not from the scan).
 * - The cameras of the last stage that had any are remembered. When those bodies are seen nearby
 *   again, Reconnect last cameras opens each one through the normal add, in its old slot when
 *   that is free, else the first free slot in the operator's order. A camera another device holds
 *   is never offered by discovery, so it is never reconnected. The stage still opens empty.
 *
 * Source of truth (Apache-2.0): OpenCine `OpenCineAppKit/MultiviewCoordinator.swift`
 * (`ageSightings`, `reconnectable`, `lastCamerasFound`, `reconnectLastCameras`) and
 * `MultiviewStageJournal.remembered`, commit `3c0c1c2a`. Upstream's Nikon scanner names 20 s (it
 * repeats every 3 s); DJI Bluetooth adverts repeat faster, so the same 20 s holds here.
 */
import { positions } from './stageLayout';
import type { JournalCamera } from './stageJournal';

/** How long a camera stays listed without being reported again. */
export const SIGHTING_LIFETIME_MS = 20_000;

/**
 * When each found camera was last heard, on the reader's clock. A scanner's list is cumulative and
 * its `lastSeen` may run on another clock, so a camera counts as heard again when its `lastSeen`
 * changes. A camera without `lastSeen` never ages (its scanner names no lifetime).
 */
export class SightingBook<T extends { id: string; lastSeen?: number }> {
  private heard = new Map<string, { lastSeen: number | undefined; at: number }>();
  private list: T[] = [];

  /** The scanner's latest list at `now`. */
  update(found: readonly T[], now: number): void {
    this.list = [...found];
    for (const c of found) {
      const prev = this.heard.get(c.id);
      if (!prev || prev.lastSeen !== c.lastSeen) this.heard.set(c.id, { lastSeen: c.lastSeen, at: now });
    }
  }

  /** The cameras heard within `lifetimeMs` of `now`; quiet ones are dropped until heard again. */
  fresh(now: number, lifetimeMs = SIGHTING_LIFETIME_MS): T[] {
    return this.list.filter((c) => c.lastSeen == null || now - (this.heard.get(c.id)?.at ?? now) <= lifetimeMs);
  }

  clear(): void {
    this.heard.clear();
    this.list = [];
  }
}

/** The remembered stage: this stage's cameras, else the last stage's that had any. */
export function rememberedCameras(current: JournalCamera[], remembered: JournalCamera[] | undefined): JournalCamera[] {
  return [...(current.length ? current : (remembered ?? []))].sort((a, b) => a.slot - b.slot);
}

export interface ReconnectPlanEntry {
  slot: number;
  record: JournalCamera;
}

/**
 * Which remembered cameras Reconnect last cameras opens now, and where: those `seen` nearby (and
 * admitted), not on the stage, each in its remembered slot when free, else the first free slot in
 * `order`. Empty hides the action.
 */
export function planReconnectLast(input: {
  remembered: JournalCamera[];
  seen: (record: JournalCamera) => boolean;
  onStage: (id: string) => boolean;
  freeSlot: (slot: number) => boolean;
  order: readonly number[];
  slots: number;
}): ReconnectPlanEntry[] {
  const candidates = input.remembered.filter((r) => !input.onStage(r.id) && input.seen(r));
  let free = positions(input.order, input.slots).filter(input.freeSlot);
  const plan: ReconnectPlanEntry[] = [];
  for (const record of candidates) {
    if (!free.includes(record.slot)) continue;
    plan.push({ slot: record.slot, record });
    free = free.filter((s) => s !== record.slot);
  }
  for (const record of candidates) {
    if (plan.some((p) => p.record.id === record.id)) continue;
    const slot = free.shift();
    if (slot == null) break;
    plan.push({ slot, record });
  }
  return plan;
}
