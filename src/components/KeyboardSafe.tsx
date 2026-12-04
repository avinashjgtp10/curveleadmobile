import React from "react";
import { KeyboardAvoidingView, Platform, StyleProp, View, ViewStyle } from "react-native";

/**
 * Keeps what is inside it above the on-screen keyboard on iPhone. Use it as the first child of a <Modal> (pop-ups don't resize
 * for the keyboard on iOS, so fields near the bottom end up hidden behind it). A Modal fills the whole screen, so no offset is
 * needed. On Android the window already resizes, so it is a plain view there.
 */
export function KeyboardSafe({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  if (Platform.OS !== "ios") return <View style={[{ flex: 1 }, style]}>{children}</View>;
  return <KeyboardAvoidingView behavior="padding" style={[{ flex: 1 }, style]}>{children}</KeyboardAvoidingView>;
}
