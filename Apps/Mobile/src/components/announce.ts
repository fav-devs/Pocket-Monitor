import { AccessibilityInfo, Platform } from "react-native";

/**
 * Speaks a toast or notice with VoiceOver. iOS has no live regions; Android (TalkBack) and the
 * web read a view marked `accessibilityLiveRegion="polite"` themselves, so this does nothing there.
 */
export function announce(message: string | null | undefined) {
	if (Platform.OS !== "ios" || !message) return;
	AccessibilityInfo.announceForAccessibility(message);
}
