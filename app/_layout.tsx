import React, { useCallback, useState } from "react";
import { useFonts } from "expo-font";
import { Inter_400Regular } from "@expo-google-fonts/inter/400Regular";
import { Inter_500Medium } from "@expo-google-fonts/inter/500Medium";
import { Inter_600SemiBold } from "@expo-google-fonts/inter/600SemiBold";
import { Inter_700Bold } from "@expo-google-fonts/inter/700Bold";
import { Inter_800ExtraBold } from "@expo-google-fonts/inter/800ExtraBold";
import { DMSans_700Bold } from "@expo-google-fonts/dm-sans/700Bold";
import { Platform, StatusBar as NativeStatusBar, View } from "react-native";
import { DefaultTheme, ThemeProvider, usePathname } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { PaperProvider } from "react-native-paper";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { LanguageProvider } from "@/i18n/LanguageContext";
import * as NativeSplashScreen from "expo-splash-screen";
import { CurveLeadSplash } from "@/components/CurveLeadSplash";
import "@/notifications/backgroundCheck"; // defines the background task at app load
import { usePushNotifications } from "@/notifications/usePushNotifications";
import { colors } from "@/theme";
import { isExpoGo } from "@/notifications/environment";
import { paperTheme } from "@/theme/paperTheme";
import { lightGlassScreenLayout } from "@/components/LightGlass";

const navigationTheme = { ...DefaultTheme, colors: { ...DefaultTheme.colors, background: colors.background, card: colors.background, text: colors.text, primary: colors.primary, border: colors.borderSoft } };
void NativeSplashScreen.preventAutoHideAsync().catch(() => {});
// Expo Go ignores custom splash options and warns about it; only a real build supports them.
if (!isExpoGo) NativeSplashScreen.setOptions({ fade: false });

function StatusBarBackground({ backgroundColor }: { backgroundColor: string }) {
  const insets = useSafeAreaInsets();
  // The login screen's green band runs up behind the status bar (with white icons), so no strip is drawn over it there.
  const pathname = usePathname();
  if (pathname === "/login") return null;
  return <View pointerEvents="none" style={{ position: "absolute", top: 0, left: 0, right: 0, height: insets.top, backgroundColor }} />;
}

function StartupSplash({ onComplete }: { onComplete: () => void }) {
  const { isLoading } = useAuth();
  return <CurveLeadSplash ready={!isLoading} onComplete={onComplete} />;
}

/** Navigation is only safe to use once the Stack (below) is actually mounted, i.e. after splash. */
function PushNotificationsManager({ navigationReady }: { navigationReady: boolean }) {
  usePushNotifications(navigationReady);
  return null;
}

export default function RootLayout() {
  const [splashComplete, setSplashComplete] = useState(false);
  const finishSplash = useCallback(() => setSplashComplete(true), []);
  const [fontsLoaded, fontError] = useFonts({ Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold, Inter_800ExtraBold, DMSans_700Bold });
  const backgroundColor = splashComplete ? colors.background : "#ffffff";
  if (!fontsLoaded && !fontError) return <View style={{ flex: 1, backgroundColor }} />;
  return (
    <ThemeProvider value={navigationTheme}><View style={{ flex: 1, backgroundColor }}><PaperProvider theme={paperTheme} settings={{ icon: (props) => <MaterialCommunityIcons name={props.name as never} color={props.color} size={props.size} /> }}>
      <AuthProvider><LanguageProvider>
        <PushNotificationsManager navigationReady={splashComplete} />
        <StatusBar style="dark" hidden={false} />
        {Platform.OS === "android" && Number(Platform.Version) < 35 && <NativeStatusBar barStyle="dark-content" backgroundColor={backgroundColor} translucent hidden={false} />}
        {/* The status bar is set once, by <StatusBar> above. Setting it on the Stack as well (statusBarStyle) needs the opposite
            Info.plist value to expo-status-bar, so iOS dev builds showed a red "UIViewControllerBasedStatusBarAppearance" error. */}
        {splashComplete ? <Stack
          screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background } }}
          // Sign-up / forgot / reset password get the light glass backdrop. Login has its own dark one, the app's navigators add
          // theirs, and the invite pop-up stays see-through over the screen below.
          screenLayout={(props) => (["(app)", "invite-team", "(auth)/login"].includes(props.route.name) ? props.children : lightGlassScreenLayout(props))}
        >
          <Stack.Screen name="(app)" />
          <Stack.Screen name="invite-team" options={{ animation: "slide_from_bottom", presentation: "transparentModal", contentStyle: { backgroundColor: "transparent" } }} />
        </Stack> : <StartupSplash onComplete={finishSplash} />}
      </LanguageProvider></AuthProvider>
    </PaperProvider><StatusBarBackground backgroundColor={backgroundColor} /></View></ThemeProvider>
  );
}
