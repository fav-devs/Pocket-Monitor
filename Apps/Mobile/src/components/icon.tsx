import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react-native";
import { Platform } from "react-native";
import { useTheme } from "@/constants/theme";

/** Native: out of the VoiceOver / TalkBack tree. Web: `aria-hidden` (the DOM rejects the native props). */
const HIDDEN =
	Platform.OS === "web"
		? ({ "aria-hidden": true } as const)
		: ({ accessible: false, accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" } as const);

// Same icon set as the web app (@hugeicons/core-free-icons).
export function Icon({
	icon,
	size = 20,
	color,
	strokeWidth = 1.5,
}: {
	icon: IconSvgElement;
	size?: number;
	color?: string;
	strokeWidth?: number;
}) {
	const { colors } = useTheme();
	// Decorative: the control around an icon carries the label, so screen readers skip the glyph.
	return (
		<HugeiconsIcon
			icon={icon}
			size={size}
			color={color ?? colors.foreground}
			strokeWidth={strokeWidth}
			{...HIDDEN}
		/>
	);
}
