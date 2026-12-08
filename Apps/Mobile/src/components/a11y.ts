/**
 * Screen-reader helpers shared by every screen. Pure (no React Native imports) so they are
 * tested with vitest; `announce.ts` holds the part that talks to the platform.
 */

/** The smallest touch target the app allows, in points. */
export const MIN_TARGET = 44;

type Part = string | number | null | undefined | false;

/**
 * One spoken label from parts: blanks dropped, the rest joined with ", " so VoiceOver and
 * TalkBack pause between them ("Resolution, 4K · 30").
 */
export function joinLabel(...parts: Part[]): string {
	return parts
		.filter((p): p is string | number => p !== null && p !== undefined && p !== false)
		.map((p) => String(p).trim())
		.filter((p) => p.length > 0)
		.join(", ");
}

/**
 * A control's label with its keyboard key ("Hand view (Y)"), but only where a hardware keyboard
 * drives the app (the desktop app). Phones show the plain label.
 */
export function withKeyHint(label: string, key: string | null | undefined, keyboard: boolean): string {
	const k = key?.trim();
	return keyboard && k ? `${label} (${k.toUpperCase()})` : label;
}

export interface HitInsets {
	top: number;
	bottom: number;
	left: number;
	right: number;
}

/**
 * `hitSlop` that grows a `width` × `height` visual to at least `min` points on each axis, split
 * evenly. Undefined when the visual is already big enough.
 */
export function hitSlopFor(width: number, height: number = width, min: number = MIN_TARGET): HitInsets | undefined {
	const x = Math.max(0, Math.ceil((min - width) / 2));
	const y = Math.max(0, Math.ceil((min - height) / 2));
	if (x === 0 && y === 0) return undefined;
	return { top: y, bottom: y, left: x, right: x };
}

/**
 * The value one screen-reader swipe (increment / decrement) away on a slider. Fine sliders move
 * a twentieth of their range per swipe, a whole number of steps, so reaching either end never
 * takes more than 20 swipes.
 */
export function accessibleStep(value: number, direction: 1 | -1, min: number, max: number, step: number): number {
	const range = max - min;
	if (!(range > 0)) return min;
	const unit = step > 0 ? step : range / 20;
	const steps = Math.max(1, Math.round(range / 20 / unit));
	const next = value + direction * steps * unit;
	const snapped = min + Math.round((next - min) / unit) * unit;
	// Trim float noise (0.30000000000000004) to the step's precision.
	const clean = Math.round(snapped * 1e6) / 1e6;
	return Math.min(max, Math.max(min, clean));
}
