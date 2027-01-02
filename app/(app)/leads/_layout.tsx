import { Stack } from "expo-router";
import { lightGlassScreenLayout } from "@/components/LightGlass";

export default function LeadsLayout() {
  return <Stack screenOptions={{ headerShown: false }} screenLayout={lightGlassScreenLayout} />;
}
