import AsyncStorage from "@react-native-async-storage/async-storage";
import axios from "axios";
import { Platform } from "react-native";
import Constants from "expo-constants";
import { registerPushToken } from "@/api/pushTokens";
import { registerForPushNotificationsAsync } from "./push";
import { withRetry } from "./retry";

export const LAST_REGISTERED_TOKEN_KEY = "curvelead_push_token";
const STATUS_KEY = "curvelead_push_status";
const LAST_SENT_AT_KEY = "curvelead_push_token_sent_at";
// The server deletes a token when Expo reports the device unregistered, but this phone kept saying "Registered" from its own
// cache and never sent it again - so every push (all notification types) silently stopped. Re-sending is an upsert.
const RESEND_AFTER_MS = 12 * 60 * 60 * 1000;
const PLATFORM = Platform.OS === "ios" ? "ios" : "android";
const tokenHint = (token: string) => `...${token.slice(-6)}`;

export type PushState = "registered" | "failed" | "denied" | "unsupported";
export interface PushStatus {
  state: PushState;
  detail?: string;
  at: string;
}

async function remember(state: PushState, detail?: string): Promise<PushStatus> {
  const status: PushStatus = { state, detail, at: new Date().toISOString() };
  await AsyncStorage.setItem(STATUS_KEY, JSON.stringify(status)).catch(() => {});
  return status;
}

export async function getPushStatus(): Promise<PushStatus | null> {
  try {
    const raw = await AsyncStorage.getItem(STATUS_KEY);
    return raw ? (JSON.parse(raw) as PushStatus) : null;
  } catch {
    return null;
  }
}

function describeError(error: unknown) {
  if (axios.isAxiosError(error)) {
    const code = error.response?.status;
    if (code === 404) return "The server answered 404 for POST /notifications/push-tokens. Check the app's API URL, the route configuration, or whether the backend deployment is outdated.";
    if (code) return `The server rejected the push token (HTTP ${code}).`;
    return "Couldn't reach the server. Check your connection.";
  }
  return error instanceof Error ? error.message : "Unknown error.";
}

/**
 * Asks for permission, gets this phone's push token and registers it with the backend, then records
 * the outcome so the Notification Settings screen can show why pushes aren't arriving.
 * `force` re-sends the token even if the same one was already registered.
 */
export async function registerDevice(force = false): Promise<PushStatus> {
  let token: string;
  try {
    const result = await registerForPushNotificationsAsync();
    if (result.status === "denied") {
      console.warn("[push] token registration stopped: notification permission denied", { platform: PLATFORM });
      return remember("denied", "Notification permission is turned off for CurveLead.");
    }
    if (result.status === "unsupported") {
      console.info("[push] token registration unsupported on this runtime", { platform: PLATFORM });
      return remember("unsupported", "Push needs the installed app on a real phone, not Expo Go or an emulator.");
    }
    token = result.token;
  } catch (error) {
    console.warn("[push] could not get a push token", { error: error instanceof Error ? error.message : "Unknown error." });
    return remember("failed", error instanceof Error ? error.message : "Could not get a push token from Expo/Firebase.");
  }

  const tokenLabel = tokenHint(token);
  const easProjectId = Constants.expoConfig?.extra?.eas?.projectId;
  console.info("[push] Expo token acquired", { platform: PLATFORM, token: tokenLabel, easProjectId });

  const lastToken = await AsyncStorage.getItem(LAST_REGISTERED_TOKEN_KEY);
  const sentAt = Number(await AsyncStorage.getItem(LAST_SENT_AT_KEY)) || 0;
  if (!force && lastToken === token && Date.now() - sentAt < RESEND_AFTER_MS) {
    const existing = await getPushStatus();
    if (existing?.state === "registered") {
      console.info("[push] backend token registration skipped: same token was recently registered", { platform: PLATFORM, token: tokenLabel });
      return existing;
    }
    return remember("registered");
  }

  let lastError: unknown;
  const ok = await withRetry(async () => {
    try {
      await registerPushToken(token, PLATFORM);
    } catch (error) {
      lastError = error;
      throw error;
    }
  });
  if (!ok) {
    // Not persisted, so the next app start or login tries again instead of giving up for good.
    console.warn("[push] backend rejected the push token", { platform: PLATFORM, token: tokenLabel, error: describeError(lastError) });
    return remember("failed", describeError(lastError));
  }
  await AsyncStorage.setItem(LAST_REGISTERED_TOKEN_KEY, token);
  await AsyncStorage.setItem(LAST_SENT_AT_KEY, String(Date.now())).catch(() => {});
  console.info("[push] backend token registration succeeded", { platform: PLATFORM, token: tokenLabel });
  return remember("registered");
}
