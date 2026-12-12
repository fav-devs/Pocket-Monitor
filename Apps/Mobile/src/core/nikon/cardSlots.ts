/**
 * The Nikon card slot readout: which slot the body records video to, each card's free space, and
 * when a tap may switch slots. Pure.
 *
 * Ported from OpenCine `Sources/OpenCineNikon/NikonCardSlots.swift` (Apache-2.0, 5d24b2a8),
 * checked against `fixtures/nikon-card-slots.tsv`. MovieRecordDestination (0xD0A3, UINT8) is 1 for
 * slot 1 and 2 for slot 2 (Nikon MTP spec (ZR)). No property says CFexpress or SD, so the readout
 * names slots, never card types.
 */

export interface NikonCard {
  slot: number;
  freeBytes: number | null;
}

export interface NikonCardEntry {
  slot: number;
  free: string;
  active: boolean;
}

/** Free space in the shared storage form: 1000-based, integer half-up ("905GB", "0B"). */
export function freeSpaceLabel(bytes: number | null | undefined): string {
  if (bytes == null) return '—';
  if (bytes <= 0) return '0B';
  if (bytes < 1000) return `${bytes}B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let unit = 0;
  let divisor = 1000;
  for (;;) {
    const rounded = Math.floor(bytes / divisor) + ((bytes % divisor) * 2 >= divisor ? 1 : 0);
    if (rounded >= 1000 && unit < units.length - 1) {
      unit++;
      divisor *= 1000;
      continue;
    }
    return `${rounded}${units[unit]}`;
  }
}

export function cardEntries(cards: readonly NikonCard[], activeSlot: number | null): NikonCardEntry[] {
  return [...cards].sort((a, b) => a.slot - b.slot).map((c) => ({ slot: c.slot, free: freeSpaceLabel(c.freeBytes), active: c.slot === activeSlot }));
}

/** Only with cards in both slots, a known slot, the body in standby and a settable property. */
export function cardSwitchTarget(cards: readonly NikonCard[], activeSlot: number | null, recording: boolean, settable: boolean): number | null {
  if (recording || !settable || (activeSlot !== 1 && activeSlot !== 2)) return null;
  const slots = new Set(cards.map((c) => c.slot));
  return slots.has(1) && slots.has(2) ? 3 - activeSlot : null;
}

export const movieRecordSlot = (raw: number): number | null => (raw === 1 || raw === 2 ? raw : null);
export const cardSlotLabel = (slot: number) => `Slot ${slot}`;

export function movieRecordSlotFromLabel(label: string): number | null {
  const words = label.trim().toLowerCase().split(/\s+/);
  if (words.length !== 2 || words[0] !== 'slot' || !/^[0-9]+$/.test(words[1])) return null;
  const slot = Number(words[1]);
  return slot === 1 || slot === 2 ? slot : null;
}

/** StorageID's high word is the physical slot (Nikon MTP spec: 0x0001xxxx slot 1, 0x0002xxxx slot 2). */
export const physicalSlot = (storageId: number) => (storageId >>> 16) & 0xffff;
