import React from "react";
import { Image, Modal, ModalProps, StyleSheet, View } from "react-native";

// Light glassmorphism for the app's screens. Screens keep their own colours; their page and card
// fills are made slightly see-through, and this backdrop puts a few soft glows in the app's own
// sky-blue behind them, so cards read as frosted glass. The base stays white.

export const LIGHT_GLASS = {
  card: "rgba(255,255,255,0.72)",
  page: "rgba(255,255,255,0.7)",
} as const;

// The glows are a tiny pre-made image (6 KB) stretched to the screen. They are soft enough that the stretch
// can't be seen, and showing an image is far cheaper than drawing SVG gradients every time a screen opens.
const GLOW = require("../../assets/light-glass-glow.png");

export const LightGlassBackdrop = React.memo(function LightGlassBackdrop() {
  return <Image source={GLOW} style={styles.backdrop} resizeMode="stretch" fadeDuration={0} />;
});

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
