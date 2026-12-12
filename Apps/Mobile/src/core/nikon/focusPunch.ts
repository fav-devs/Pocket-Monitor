/**
 * Focus punch through the camera's live-view magnifier, power zoom drive and Hi-Res Zoom. Pure.
 *
 * Ported from OpenCine `Sources/OpenCineNikon/NikonFocusPunch.swift` and `NikonPowerZoom.swift`
 * (Apache-2.0, 0791da4e, 59ad40d1). LiveViewZoomArea 0xD1BD (UINT16 window width in whole-frame
 * coordinates), PowerZoomByFocalLength drive 0x9464, HiResZoom 0x1D033 and LensTypeML 0xD0E7 bit 8
 * (power zoom) per the Nikon MTP spec (ZR), cited, never copied.
 */
import { NikonProp } from './ptp';

export interface PunchStep {
  zoomArea: number;
  percent: number;
}

export const PUNCH_OFF_LABEL = 'Off';
export const PUNCH_UNKNOWN_LABEL = 'On';
export const PUNCH_OFF: PunchStep = { zoomArea: 0, percent: 0 };
export const PUNCH_RECORDING_REASON = 'PUNCH works in standby: during a take the camera does not magnify the picture it sends.';

/** The window widths each body lists, by the magnification they give (Nikon MTP spec, ZR / Z 9 / Z 8 / Z f). */
const PERCENT_BY_ZOOM_AREA: Record<number, number> = {
  3200: 50, 2560: 50, 2400: 50, 2048: 50, 1440: 50,
  1600: 100, 1280: 100, 1200: 100, 1024: 100, 720: 100,
  800: 200, 640: 200, 600: 200, 512: 200, 360: 200,
  320: 400, 300: 400, 256: 400, 180: 400,
};

export const punchPercent = (zoomArea: number): number | null => (zoomArea === 0 ? 0 : (PERCENT_BY_ZOOM_AREA[zoomArea] ?? null));
export const punchStepLabel = (s: PunchStep) => (s.percent === 0 ? PUNCH_OFF_LABEL : `${s.percent}%`);

/** Off, then one step per magnification the descriptor lists (the first width wins). Empty when none is known. */
export function punchLadder(descriptorValues: readonly number[]): PunchStep[] {
  const byPercent = new Map<number, PunchStep>();
  for (const raw of descriptorValues) {
    if (raw <= 0 || raw > 0xffff) continue;
    const percent = PERCENT_BY_ZOOM_AREA[raw];
    if (percent == null || byPercent.has(percent)) continue;
    byPercent.set(percent, { zoomArea: raw, percent });
  }
  if (!byPercent.size) return [];
  return [PUNCH_OFF, ...[...byPercent.values()].sort((a, b) => a.percent - b.percent)];
}

export function punchLabel(zoomArea: number): string {
  const p = punchPercent(zoomArea);
  return p == null ? PUNCH_UNKNOWN_LABEL : punchStepLabel({ zoomArea, percent: p });
}

export const isPunched = (label: string | null | undefined) => !!label && label !== PUNCH_OFF_LABEL;

export const punchWrite = (s: PunchStep) => ({ property: NikonProp.liveViewZoomArea, data: Uint8Array.of(s.zoomArea & 0xff, (s.zoomArea >> 8) & 0xff) });

/** A magnified picture or a punch label: undo it before a take starts. */
export const needsPunchExitBeforeRecording = (label: string | null | undefined, frameEnlarged: boolean) => frameEnlarged || isPunched(label);

// Power zoom ---------------------------------------------------------------------------------

export const POWER_ZOOM_SPEEDS = [-5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5] as const;
export const isPowerZoomLens = (lensTypeML: bigint | number) => (BigInt(lensTypeML) & (1n << 8n)) !== 0n;
const clampSpeed = (s: number) => Math.min(Math.max(Math.round(s), -5), 5);
export const powerZoomSpeedLabel = (s: number) => (clampSpeed(s) > 0 ? `+${clampSpeed(s)}` : `${clampSpeed(s)}`);

/** PowerZoom drive parameters: [1 start | 0 stop, 1 wide | 2 tele, speed + 5]. */
export function powerZoomParams(direction: 'wide' | 'tele' | null, speed: number): number[] {
  const s = clampSpeed(speed) + 5;
  if (!direction) return [0, 1, s];
  return [1, direction === 'wide' ? 1 : 2, s];
}

// Hi-Res Zoom --------------------------------------------------------------------------------

export const HI_RES_ZOOM_RECORDING_REASON = 'Hi-Res Zoom can only be switched in standby.';
export const HI_RES_ZOOM_REFUSED = 'The camera refused Hi-Res Zoom: the current video format or frame size does not allow it.';
export const hiResZoomLabel = (raw: number) => (raw === 0 ? 'Off' : 'On');
export const hiResZoomWrite = (on: boolean) => ({ property: NikonProp.hiResZoom, data: Uint8Array.of(on ? 1 : 0) });

/** With Hi-Res Zoom on, the body keeps the AF-area mode and electronic VR. */
export function hiResZoomLockedReason(property: number, hiResZoomOn: boolean): string | null {
  if (!hiResZoomOn) return null;
  if (property === NikonProp.movieFocusMeteringMode) return 'Hi-Res Zoom is on: the camera keeps the AF-area mode until it is off.';
  if (property === 0xd314) return 'Hi-Res Zoom is on: the camera keeps electronic VR until it is off.';
  return null;
}
