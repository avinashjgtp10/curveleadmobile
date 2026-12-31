import React from "react";
import { Modal, ModalProps, StyleSheet, View } from "react-native";
import Svg, { Circle, Defs, RadialGradient, Stop } from "react-native-svg";

// Light glassmorphism for the app's screens. Screens keep their own colours; their page and card
// fills are made slightly see-through, and this backdrop puts a few soft glows in the app's own
// sky-blue behind them, so cards read as frosted glass. The base stays white.

export const LIGHT_GLASS = {
  card: "rgba(255,255,255,0.72)",
  page: "rgba(255,255,255,0.7)",
} as const;

const GLOWS = [
  { id: "g1", cx: "92%", cy: "6%", r: "58%", color: "#38bdf8", opacity: 0.32 },
  { id: "g2", cx: "4%", cy: "42%", r: "48%", color: "#67e8f9", opacity: 0.24 },
  { id: "g3", cx: "80%", cy: "86%", r: "55%", color: "#a5b4fc", opacity: 0.22 },
];

export function LightGlassBackdrop() {
  return (
    <View pointerEvents="none" style={styles.backdrop}>
      <Svg width="100%" height="100%">
        <Defs>
          {GLOWS.map((glow) => (
            <RadialGradient key={glow.id} id={glow.id} cx="50%" cy="50%" r="50%">
              <Stop offset="0" stopColor={glow.color} stopOpacity={glow.opacity} />
              <Stop offset="1" stopColor={glow.color} stopOpacity={0} />
            </RadialGradient>
          ))}
        </Defs>
        {GLOWS.map((glow) => (
          <Circle key={glow.id} cx={glow.cx} cy={glow.cy} r={glow.r} fill={`url(#${glow.id})`} />
        ))}
      </Svg>
    </View>
  );
}

/** For a navigator's `screenLayout`: every screen gets its own white base with the soft glows behind it. */
export function lightGlassScreenLayout({ children }: { children: React.ReactNode }) {
  return (
    <View style={styles.screen}>
      <LightGlassBackdrop />
      {children}
    </View>
  );
}

/** A Modal that opens on the glass backdrop (a full-screen modal is its own window, so it needs one too). */
export function LightGlassModal(props: ModalProps) {
  if (props.transparent) return <Modal {...props} />;
  return (
    <Modal {...props}>
      <View style={styles.screen}>
        <LightGlassBackdrop />
        {props.children}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#ffffff" },
  backdrop: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "#ffffff" },
});
