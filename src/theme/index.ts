import { Platform } from "react-native";

export const colors = {
  primary: "#1d4ed8",
  primaryPressed: "#1e40af",
  primarySoft: "#dfe7fb",
  accent: "#1d4ed8",
  background: "#FFFFFF",
  surface: "#FFFFFF",
  surfaceMuted: "#f1f5f9",
  text: "#1e293b",
  textSecondary: "#64748b",
  textMuted: "#94a3b8",
  border: "#dbe3f1",
  borderSoft: "#e6eaf5",
  danger: "#e11d48",
  dangerSoft: "#fff1f2",
  success: "#059669",
  successSoft: "#d1fae5",
  warning: "#d97706",
  warningSoft: "#fef3c7",
} as const;

export const tabBarBase = {
  position: "absolute" as const,
  height: Platform.OS === "ios" ? 88 : 70,
  paddingTop: 8,
  paddingBottom: Platform.OS === "ios" ? 22 : 8,
  paddingHorizontal: 8,
  backgroundColor: colors.surface,
  borderTopWidth: 1,
  borderTopColor: colors.borderSoft,
  shadowColor: colors.text,
  shadowOffset: { width: 0, height: -6 },
  shadowOpacity: 0.06,
  shadowRadius: 18,
  elevation: 12,
};

export function tabBarStyleFor(insetsBottom: number) {
  return [tabBarBase, { height: 64 + Math.max(insetsBottom, 8), paddingBottom: Math.max(insetsBottom, 8) }];
}

export const radii = { sm: 10, md: 14, lg: 16, xl: 24, round: 999 } as const;
export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 28 } as const;

export const shadows = {
  card: {
    shadowColor: colors.text,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.06,
    shadowRadius: 20,
    elevation: 3,
  },
} as const;
