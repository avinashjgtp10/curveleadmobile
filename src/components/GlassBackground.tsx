import React from "react";
import { StyleSheet, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";

/**
 * The dark "glass" backdrop: deep navy fading to near-black, with a soft blue glow at the top.
 * Put it first inside a screen (it fills the screen behind everything) and lay glass panels on top (see `glass` below).
 */
export const GLASS = {
  text: "#ffffff",
  sub: "#a3adc2",
  muted: "#6b7690",
  // Translucent panel fills and their thin light edges: what makes a panel read as glass on the dark backdrop.
  fill: "rgba(255,255,255,0.07)",
  fillStrong: "rgba(255,255,255,0.12)",
  edge: "rgba(255,255,255,0.12)",
  edgeStrong: "rgba(255,255,255,0.22)",
  // The bright accent: blue to cyan (buttons, active states).
  accentFrom: "#3b6dff",
  accentTo: "#5fe3f7",
  accent: "#6ea8ff",
  accentInk: "#06122e",
  danger: "#ff7a8a",
  dangerFill: "rgba(255,90,110,0.14)",
  success: "#5be3b0",
  successFill: "rgba(60,220,160,0.14)",
  // Cards, sheets and menus: translucent navy, opaque enough to stay readable over anything (also in pop-ups).
  surface: "rgba(26,38,72,0.8)",
  // The colour under everything, behind the gradient.
  base: "#02040a",
} as const;

export const glass = StyleSheet.create({
  panel: { backgroundColor: GLASS.fill, borderWidth: StyleSheet.hairlineWidth * 2, borderColor: GLASS.edge },
});

export function GlassBackground() {
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <LinearGradient
        colors={["#16378a", "#0b1a40", "#050b1c", "#02040a"]}
        locations={[0, 0.3, 0.62, 1]}
        style={StyleSheet.absoluteFill}
      />
      {/* A soft glow: rings of fading blue stacked on each other, brightest in the middle. */}
      <View style={styles.glowWrap}>
        <View style={[styles.glow, { width: 520, height: 520, opacity: 0.1 }]} />
        <View style={[styles.glow, { width: 380, height: 380, opacity: 0.12 }]} />
        <View style={[styles.glow, { width: 250, height: 250, opacity: 0.14 }]} />
      </View>
      <View style={[styles.glow, styles.cornerGlow]} />
    </View>
  );
}

const styles = StyleSheet.create({
  glowWrap: { position: "absolute", top: -260, left: 0, right: 0, alignItems: "center", justifyContent: "center", height: 520 },
  glow: { position: "absolute", borderRadius: 999, backgroundColor: "#3d7bff" },
  cornerGlow: { width: 260, height: 260, bottom: -120, right: -110, opacity: 0.07, backgroundColor: "#5fe3f7" },
});

/**
 * Passed to a navigator as `screenLayout`: every screen gets its own copy of the glass backdrop, so screens stay opaque
 * (no screen shows through another during a transition) and each one sits on the same navy glow.
 */
export function glassScreenLayout({ children }: { children: React.ReactNode }) {
  return (
    <View style={layoutStyles.screen}>
      <GlassBackground />
      {children}
    </View>
  );
}

const layoutStyles = StyleSheet.create({ screen: { flex: 1, backgroundColor: GLASS.base } });
