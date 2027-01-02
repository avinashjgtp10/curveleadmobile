import React from "react";
import { StyleSheet, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";

/**
 * The login screen's soft-blue glass look: a sky-blue to mist-grey gradient with soft white light,
 * and white translucent panels with thin white edges on top.
 * Palette: Primary Blue #5F83B6, Deep Navy #1F3765, Soft Sky Blue #BADEF9, Pure White #FFFFFF,
 * Cloud Grey #F2F4F8, Mist Blue Grey #DDE4EE, Secondary Text #8B97B0.
 */
export const GLASS = {
  text: "#1F3765", // headings and main text: deep navy
  sub: "#5F83B6", // labels and icons: primary blue
  muted: "#8B97B0", // placeholders, helper text
  // White translucent fills and thin edges: what makes a panel read as glass on the soft gradient.
  fill: "rgba(255,255,255,0.6)",
  fillStrong: "rgba(255,255,255,0.85)",
  edge: "#DDE4EE",
  edgeStrong: "rgba(255,255,255,0.9)",
  // Buttons and active states: primary blue to deep navy, with white text.
  accentFrom: "#5F83B6",
  accentTo: "#1F3765",
  accent: "#5F83B6",
  accentInk: "#FFFFFF",
  danger: "#D9485F",
  dangerFill: "rgba(217,72,95,0.1)",
  success: "#2E9D78",
  successFill: "rgba(46,157,120,0.12)",
  surface: "rgba(255,255,255,0.72)",
  // The colour under everything, behind the gradient.
  base: "#DDE4EE",
} as const;

export const glass = StyleSheet.create({
  panel: { backgroundColor: GLASS.fill, borderWidth: 1, borderColor: GLASS.edgeStrong },
});

// linear-gradient(145deg, #BADEF9 0%, #DDE4EE 50%, #8EB4D9 100%): 145° runs from the top-left towards the bottom-right.
export function GlassBackground() {
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <LinearGradient
        colors={["#BADEF9", "#DDE4EE", "#8EB4D9"]}
        locations={[0, 0.5, 1]}
        start={{ x: 0.21, y: 0 }}
        end={{ x: 0.79, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
      {/* Soft white light from the top, and a faint sky glow at the bottom, stacked rings so the edges fade. */}
      <View style={styles.glowWrap}>
        <View style={[styles.glow, { width: 520, height: 520, opacity: 0.18 }]} />
        <View style={[styles.glow, { width: 360, height: 360, opacity: 0.2 }]} />
        <View style={[styles.glow, { width: 220, height: 220, opacity: 0.22 }]} />
      </View>
      <View style={[styles.glow, styles.cornerGlow]} />
    </View>
  );
}

const styles = StyleSheet.create({
  glowWrap: { position: "absolute", top: -240, left: 0, right: 0, alignItems: "center", justifyContent: "center", height: 520 },
  glow: { position: "absolute", borderRadius: 999, backgroundColor: "#FFFFFF" },
  cornerGlow: { width: 300, height: 300, bottom: -130, left: -120, opacity: 0.14, backgroundColor: "#BADEF9" },
});

/** For a navigator's `screenLayout`: the same backdrop behind a screen. */
export function glassScreenLayout({ children }: { children: React.ReactNode }) {
  return (
    <View style={layoutStyles.screen}>
      <GlassBackground />
      {children}
    </View>
  );
}

const layoutStyles = StyleSheet.create({ screen: { flex: 1, backgroundColor: GLASS.base } });
