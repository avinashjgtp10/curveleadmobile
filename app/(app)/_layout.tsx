import { IconHome, IconUsers, IconCheck, IconBook, IconGrid } from "@/components/ReferenceIcons";
import React, { useEffect, useRef } from "react";
import { Redirect, router, Tabs, usePathname } from "expo-router";
import AsyncStorage from "@react-native-async-storage/async-storage";
// @ts-ignore - AuthContext is a TSX module and this app-level config does not enable JSX for the import check
import { useAuth } from "@/contexts/AuthContext";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { MOTION, usePulse, useReduceMotion } from "@/components/motion";
import { Ionicons } from "@expo/vector-icons";
import { colors, tabBarStyleFor } from "@/theme";
import { lightGlassScreenLayout } from "@/components/LightGlass";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useT } from "@/i18n/LanguageContext";
import { homeOrigin } from "@/navigation/homeOrigin";

const NAV_ITEMS = {
  index: { label: "Home", icon: "home-outline", activeIcon: "home" },
  leads: { label: "Leads", icon: "people-outline", activeIcon: "people" },
  // Named like the screen it opens (and the Home tile), so the tab and the page title agree.
  followups: { label: "Follow-ups", icon: "checkmark-circle-outline", activeIcon: "checkmark-circle" },
  more: { label: "More", icon: "grid-outline", activeIcon: "grid" },
} as const;

function TabIcon({ icon, activeIcon, focused }: { icon: keyof typeof Ionicons.glyphMap; activeIcon: keyof typeof Ionicons.glyphMap; focused: boolean }) {
  const Icon = icon === "home-outline" ? IconHome : icon === "people-outline" ? IconUsers : icon === "checkmark-circle-outline" ? IconCheck : icon === "albums-outline" ? IconBook : IconGrid;
  return React.createElement(
    View,
    { style: [styles.icon, focused && styles.iconActive] },
    React.createElement(Icon, { active: focused })
  );
}

// Floating center action button, raised above the tab bar (mirrors the AI-agent
// shortcut pattern seen in other business apps' bottom nav).
const AiTabButton = React.forwardRef<View, { onPress?: (...args: any[]) => void }>(({ onPress }, ref) => {
  const reduce = useReduceMotion();
  // Soft breathing glow so the button invites a tap without being distracting. A few pulses, then it rests: an animation
  // that never stops redraws the tab bar on every frame of every screen, which costs smoothness (and battery) on mid-range
  // Android phones. With reduced motion it doesn't pulse at all.
  const pulse = usePulse(true, 4);
  const press = useSharedValue(0);
  const glowStyle = useAnimatedStyle(() => ({
    opacity: 0.9 - 0.75 * pulse.value,
    transform: [{ scale: 1 + 0.35 * pulse.value }],
  }));
  const pressStyle = useAnimatedStyle(() => ({ transform: [{ scale: 1 - 0.12 * press.value }] }));
  const pressTo = (value: number) => {
    press.value = withTiming(value, { duration: reduce ? 0 : value ? MOTION.press : MOTION.release, easing: Easing.out(Easing.cubic) });
  };

  return React.createElement(
    Pressable,
    {
      ref, onPress, style: styles.aiButtonWrap, hitSlop: 12, accessibilityRole: "button", accessibilityLabel: "Add lead",
      onPressIn: () => pressTo(reduce ? 0 : 1), onPressOut: () => pressTo(0),
    },
    React.createElement(Animated.View, { style: [styles.aiButtonGlow, glowStyle] }),
    React.createElement(
      Animated.View,
      { style: pressStyle },
      React.createElement(
        View,
        { style: styles.aiButton },
        React.createElement(Ionicons, { name: "person-add", size: 24, color: "#fff" })
      )
    ),
    React.createElement(Text, { style: styles.aiLabel }, "Add lead")
  );
});

// When Android frees the app's memory while it sits in the background, reopening is a fresh launch. Remember the last
// screen so that launch returns to it instead of Home. Stale (older than the limit) or auth/root paths are ignored.
const LAST_ROUTE_KEY = "curvelead_last_route";
const LAST_ROUTE_MAX_AGE_MS = 30 * 60 * 1000;

export default function AppLayout() {
  const { user, isLoading } = useAuth();
  const insets = useSafeAreaInsets();
  const { t } = useT();
  const pathname = usePathname();
  const restored = useRef(false);
  const ready = !isLoading && !!user;
  // Per account, so signing in as someone else never opens a screen from the previous account.
  const routeKey = `${LAST_ROUTE_KEY}:${user?.id ?? ""}`;

  useEffect(() => {
    if (!ready) return;
    if (!restored.current) {
      restored.current = true;
      AsyncStorage.getItem(routeKey).then((raw) => {
        if (!raw) return;
        const saved = JSON.parse(raw) as { path: string; at: number };
        if (Date.now() - saved.at > LAST_ROUTE_MAX_AGE_MS) return;
        if (!saved.path || saved.path === "/" || saved.path === pathname || saved.path.includes("/new")) return;
        router.push(saved.path as never);
      }).catch(() => {});
      return;
    }
    AsyncStorage.setItem(routeKey, JSON.stringify({ path: pathname, at: Date.now() })).catch(() => {});
  }, [ready, pathname]);

  if (isLoading) return null;
  if (!user) return React.createElement(Redirect, { href: "/(auth)/login" });

  return React.createElement(
    Tabs,
    {
      // Back from a tab's first screen returns to the tab the user came from (e.g. Home), not the first tab by default.
      backBehavior: "history",
      // Light glass: each tab screen sits on a white base with soft sky-blue glows behind its see-through cards.
      // Leads and More are stacks that already give each of their screens the backdrop, so they aren't wrapped twice.
      screenLayout: (props: { route: { name: string }; children: React.ReactElement }) => (props.route.name === "leads" || props.route.name === "more" ? props.children : lightGlassScreenLayout(props)),
      screenOptions: () => ({
        headerShown: false,
        // Tabs you aren't looking at stop redrawing (they catch up when shown), so Home, Leads and Tasks don't slow each other down.
        freezeOnBlur: true,
        tabBarActiveTintColor: "#0e8a9b",
        tabBarInactiveTintColor: colors.textMuted,
        tabBarHideOnKeyboard: true,
        tabBarLabelStyle: styles.label,
        tabBarItemStyle: styles.item,
        tabBarStyle: tabBarStyleFor(insets.bottom),
      }),
    },
    ...(() => {
      const navScreens = Object.entries(NAV_ITEMS).map(([name, item]) =>
        React.createElement(Tabs.Screen, {
          key: name,
          name,
          // The Leads tab has its own nested stack (list -> detail). Left as-is, switching to
          // another tab and back leaves you stranded on whatever lead-detail screen you were on
          // instead of the leads list — so pressing the tab explicitly resets it to the list.
          ...(name === "leads" ? { listeners: { tabPress: () => router.dismissTo("/(app)/leads") } } : null),
          ...(name === "more" ? {
            listeners: {
              tabPress: (event: any) => {
                event.preventDefault();
                // Tapping More is not a Back press: without this the feature screen being replaced would send the user Home.
                homeOrigin.current = false;
                router.replace("/(app)/more");
              },
            },
          } : null),
          options: {
            title: t(item.label),
            // Leaving the More tab resets it to the menu, so tapping More never reopens the last feature.
            ...(name === "more" ? { popToTopOnBlur: true } : null),
            tabBarIcon: ({ focused }: { focused: boolean }) =>
              React.createElement(TabIcon, {
                icon: item.icon,
                activeIcon: item.activeIcon,
                focused,
              }),
            // Default Android ripple isn't clipped to the tab item, so it visibly bleeds
            // outside the bar — suppress it and keep the plain press-in opacity instead.
            // Clipping is scoped to this Pressable only (not tabBarItemStyle globally),
            // so it doesn't cut off the AI button, which pokes above its own item.
            tabBarButton: (props: any) => React.createElement(Pressable, { ...props, style: [props.style, styles.tabItemClip], android_ripple: { color: "transparent" } }),
          },
        })
      );
      // Insert the floating AI button in the center of the bar. It never becomes the active tab — pressing it opens AI
      // Tools directly instead of switching tabs.
      navScreens.splice(
        2,
        0,
        React.createElement(Tabs.Screen, {
          key: "ai",
          name: "ai",
          listeners: {
            tabPress: (event: any) => {
              event.preventDefault();
              router.push("/(app)/leads/new");
            },
          },
          options: {
            title: "Add lead",
            // Explicitly override the shared tabBarItemStyle — its item wrapper otherwise
            // clips anything (like this button) that pokes above the tab bar's own bounds.
            tabBarItemStyle: styles.aiItem,
            tabBarButton: (props: any) =>
              React.createElement(AiTabButton, { onPress: props.onPress }),
          },
        })
      );
      return navScreens;
    })(),
    React.createElement(Tabs.Screen, {
      name: "notifications",
      options: { href: null },
    }),
    React.createElement(Tabs.Screen, {
      name: "content",
      options: { href: null },
    })
  );
}

const styles = StyleSheet.create({
  item: { borderRadius: 16 },
  tabItemClip: { overflow: "hidden", borderRadius: 16 },
  aiItem: { overflow: "visible" },
  label: { fontSize: 10, fontFamily: "Inter_600SemiBold", letterSpacing: 0.5, marginTop: 2 },
  icon: {
    width: 34,
    height: 34,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  iconActive: {},
  aiButtonWrap: { flex: 1, top: -14, alignItems: "center", justifyContent: "center", zIndex: 20, elevation: 20 },
  aiButtonGlow: { position: "absolute", top: -9, width: 74, height: 74, borderRadius: 37, backgroundColor: "rgba(36,87,230,0.14)" },
  aiLabel: { color: "#2457e6", fontSize: 10, fontFamily: "Inter_700Bold", marginTop: 3 },
  aiButton: {
    width: 58,
    height: 58,
    borderRadius: 29,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 3,
    borderColor: "#ffffff",
    backgroundColor: "#2457e6",
    shadowColor: "#2457e6",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.35,
    shadowRadius: 10,
    elevation: 20,
  },
});
