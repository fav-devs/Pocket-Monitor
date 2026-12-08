import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

let known = false;
let reduced = false;

/**
 * True while the system's Reduce Motion (iOS) / Remove animations (Android) / prefers-reduced-motion
 * (web) is on. Starts from the last answer (false on first launch) and follows changes. Reanimated's
 * `withTiming` / `withSpring` already respect it; this is for React Native's own `Animated`.
 */
export function useReduceMotion(): boolean {
	const [on, setOn] = useState(reduced);
	useEffect(() => {
		let alive = true;
		const apply = (value: boolean) => {
			known = true;
			reduced = value;
			if (alive) setOn(value);
		};
		if (!known) AccessibilityInfo.isReduceMotionEnabled().then(apply, () => {});
		else setOn(reduced);
		const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", apply);
		return () => {
			alive = false;
			sub?.remove?.();
		};
	}, []);
	return on;
}
