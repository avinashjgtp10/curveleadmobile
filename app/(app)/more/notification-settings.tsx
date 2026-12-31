import React, { useCallback, useEffect, useState } from "react";
import { Alert, AppState, Linking, Platform, Pressable, ScrollView, StyleSheet, Switch, View } from "react-native";
import { ActivityIndicator, Text } from "react-native-paper";
import { router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colors } from "@/theme";
import { FALLBACK_NOTIFICATION_GROUPS, NotificationGroup, fetchNotificationGroups } from "@/api/notifications";
import { fetchPreferences, updatePreferences } from "@/api/preferences";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { ALERT_CHANNEL_ID, NOTIFICATION_PREFS_CACHE_KEY, NotificationPermission, ensureAndroidChannel, getAlertAbilities, getNotificationPermission, presentLocalNotification, requestNotificationPermission } from "@/notifications/push";
import { isExpoGo } from "@/notifications/environment";
import { PushStatus, getPushStatus, registerDevice } from "@/notifications/pushStatus";
import { ServerPushTest, getServerPushTest, startServerPushTest } from "@/api/pushTokens";
import Constants from "expo-constants";

const LAST_SERVER_TEST_KEY = "curvelead_last_server_push_test";
const SERVER_TEST_DELAY_SECONDS = 25;

const PUSH_STATE_LABEL: Record<PushStatus["state"], string> = {
  registered: "This phone is registered for push alerts.",
  failed: "Registration failed - push alerts can't reach this phone.",
  denied: "Permission is off - push alerts can't reach this phone.",
  unsupported: "Not supported here (needs the installed app on a real phone).",
};

// Same palette as Reports: pale blue page, white cards with soft blue borders, deep teal-blue actions.
const UI = { bg: "rgba(240,246,250,0.7)", line: "#cfe3f1", ink: "#0f172a", sub: "#64748b", muted: "#94a3b8", teal: "#0b6b97", tealSoft: "#e1eef7" };

const PHONE_STATUS: Record<NotificationPermission, { icon: keyof typeof Ionicons.glyphMap; title: string; hint: string; tone: string; bg: string }> = {
  granted: { icon: "notifications", title: "Phone notifications are on", hint: "Alerts will pop up on this phone.", tone: colors.success, bg: colors.successSoft },
  denied: { icon: "notifications-off", title: "Phone notifications are off", hint: "Turn them on in your phone settings to get alerts here.", tone: colors.danger, bg: colors.dangerSoft },
  undetermined: { icon: "notifications-outline", title: "Phone notifications not set up", hint: "Allow notifications to get alerts on this phone.", tone: UI.teal, bg: UI.tealSoft },
  unsupported: { icon: "phone-portrait-outline", title: "Phone alerts unavailable here", hint: "They need the installed CurveLead app on a real phone, not Expo Go or the web.", tone: colors.textMuted, bg: "rgba(241,245,249,0.7)" },
};

// push.ts reads this copy to decide whether to show on-device alerts, so the switches must be mirrored here.
function cachePrefs(prefs: Record<string, boolean>) {
  AsyncStorage.setItem(NOTIFICATION_PREFS_CACHE_KEY, JSON.stringify(prefs)).catch(() => {});
}

export default function NotificationSettingsScreen() {
  const insets = useSafeAreaInsets();
  const [permission, setPermission] = useState<NotificationPermission | null>(null);
  const [groups, setGroups] = useState<NotificationGroup[]>(FALLBACK_NOTIFICATION_GROUPS);
  const [prefs, setPrefs] = useState<Record<string, boolean>>({});
  const [saved, setSaved] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  // When the saved settings couldn't be loaded, saving would overwrite them with only what was toggled here.
  const [loadFailed, setLoadFailed] = useState(false);

  const [pushStatus, setPushStatus] = useState<PushStatus | null>(null);
  const [registering, setRegistering] = useState(false);

  useEffect(() => { getPushStatus().then(setPushStatus); }, []);

  async function reRegister() {
    setRegistering(true);
    try {
      setPushStatus(await registerDevice(true));
      setPermission(await getNotificationPermission());
    } finally {
      setRegistering(false);
    }
  }

  // The test above never touches the server, so it can't show why a closed app gets no alerts. This one asks the server to send a
  // REAL push (server -> Expo -> Google -> phone) after a short delay, so the app can be swiped away first. The result is read
  // afterwards with "Show result of last server test".
  async function startServerTest() {
    if (isExpoGo) {
      Alert.alert("Not available in Expo Go", "Install the CurveLead development or release build to test real push.");
      return;
    }
    try {
      const started = await startServerPushTest(SERVER_TEST_DELAY_SECONDS);
      await AsyncStorage.setItem(LAST_SERVER_TEST_KEY, started.id);
      if (started.state === "no_token") {
        Alert.alert("No push token on the server", started.summary);
        return;
      }
      Alert.alert(
        "Server test started",
        `A real push will be sent in about ${SERVER_TEST_DELAY_SECONDS} seconds.\n\n1. Swipe CurveLead away from recent apps now.\n2. Wait about 1 minute.\n3. Open the app and tap "Show result of last server test".`,
      );
    } catch (error) {
      const status = (error as { response?: { status?: number } })?.response?.status;
      Alert.alert(
        "Couldn't start the test",
        status === 404 ? "The server has no push test yet (404). The backend needs to be updated." : status === 429 ? "Please wait a few seconds and try again." : "Check your connection and try again.",
      );
    }
  }

  async function showServerTestResult() {
    const id = await AsyncStorage.getItem(LAST_SERVER_TEST_KEY);
    if (!id) {
      Alert.alert("No test yet", 'Tap "Send a real push test from the server" first.');
      return;
    }
    try {
      const result: ServerPushTest = await getServerPushTest(id);
      const lines = result.devices.map((device) => {
        const provider = device.platform?.toLowerCase() === "ios" ? "Apple" : "Google";
        const ticket = device.ticket ? (device.ticket === "ok" ? "Expo accepted" : `Expo rejected (${device.ticket_error})`) : "not sent yet";
        const receipt = device.receipt === "ok" ? `${provider} accepted` : device.receipt === "error" ? `${provider} refused (${device.receipt_error})` : device.receipt === "pending" ? `${provider} answer pending` : "";
        return `${device.platform ?? "phone"} ${device.token_hint}: ${[ticket, receipt].filter(Boolean).join(", ")}`;
      });
      Alert.alert("Server test result", [result.summary, ...lines].join("\n\n"));
    } catch (error) {
      const status = (error as { response?: { status?: number } })?.response?.status;
      Alert.alert("Couldn't read the result", status === 404 ? "That test has expired (they are kept for an hour). Start a new one." : "Check your connection and try again.");
    }
  }

  // Shows a real notification made on this phone, with no server involved. If it appears, the phone is fine and only server pushes
  // are missing; if it doesn't, the phone is blocking this app (notification permission, "Lead alerts" channel, or battery limits).
  async function sendTest() {
    if (isExpoGo) {
      Alert.alert("Not available in Expo Go", "Notifications don't work in Expo Go. Install the CurveLead development or release build.");
      return;
    }
    const status = await getNotificationPermission();
    if (status !== "granted") {
      Alert.alert("Notifications are off", "Allow notifications for CurveLead in your phone settings, then try again.", [
        { text: "Open settings", onPress: () => Linking.openSettings() }, { text: "OK" },
      ]);
      return;
    }
    await presentLocalNotification("CurveLead test", "If you can see this, notifications work on this phone.", { type: "test" });
    Alert.alert("Test sent", "Pull down your notification bar. If nothing appears there, your phone is blocking CurveLead: check Settings > Apps > CurveLead > Notifications (turn on 'Lead alerts') and battery settings.");
  }

  const [abilities, setAbilities] = useState<{ popup: boolean; sound: boolean } | null>(null);
  const refreshPermission = useCallback(async () => {
    setPermission(await getNotificationPermission());
    setAbilities(await getAlertAbilities());
  }, []);

  useEffect(() => {
    refreshPermission();
    // Coming back from the phone's settings app: pick up whatever the person changed there.
    const sub = AppState.addEventListener("change", (state) => { if (state === "active") refreshPermission(); });
    return () => sub.remove();
  }, [refreshPermission]);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    try {
      const [loadedGroups, preferences] = await Promise.all([
        fetchNotificationGroups().catch(() => FALLBACK_NOTIFICATION_GROUPS),
        fetchPreferences(),
      ]);
      setGroups(loadedGroups);
      const stored = preferences?.notification_prefs || {};
      setPrefs(stored);
      setSaved(stored);
      cachePrefs(stored);
      setLoadFailed(false);
    } catch {
      // The switches still show (everything on) but saving is blocked until the real settings load.
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadSettings(); }, [loadSettings]);

  const isOn = (key: string) => prefs[key] !== false;
  const toggle = (key: string) => setPrefs((current) => ({ ...current, [key]: current[key] === false }));
  const dirty = JSON.stringify(prefs) !== JSON.stringify(saved);

  async function save() {
    setSaving(true);
    try {
      await updatePreferences({ notification_prefs: prefs });
      setSaved(prefs);
      cachePrefs(prefs);
      Alert.alert("Saved", "Your notification settings were updated.");
    } catch {
      Alert.alert("Couldn't save", "Please check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  async function turnOnPhone() {
    setBusy(true);
    try {
      const result = await requestNotificationPermission();
      setPermission(result);
      // The OS won't show its prompt again once declined, so send them to the settings app instead.
      if (result === "denied") await Linking.openSettings();
    } finally {
      setBusy(false);
    }
  }

  // Android stops apps it thinks are idle, which silences the app-closed check. This opens the battery-optimisation list
  // (no extra permission needed); if the phone has no such screen, fall back to the app's own settings page.
  async function openBatterySettings() {
    try { await Linking.sendIntent("android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS"); }
    catch { await Linking.openSettings().catch(() => {}); }
  }

  async function openLeadAlertChannelSettings() {
    try {
      await ensureAndroidChannel();
      await Linking.sendIntent("android.settings.CHANNEL_NOTIFICATION_SETTINGS", [
        { key: "android.provider.extra.APP_PACKAGE", value: Constants.expoConfig?.android?.package || "com.curvelead.app" },
        { key: "android.provider.extra.CHANNEL_ID", value: ALERT_CHANNEL_ID },
      ]);
    } catch {
      try { await Linking.openSettings(); }
      catch { Alert.alert("Couldn't open settings", "Open Android Settings > Apps > CurveLead > Notifications and enable Lead alerts."); }
    }
  }

  const phone = PHONE_STATUS[permission || "unsupported"];

  return (
    <View style={styles.screen}>
      <View style={[styles.header, { paddingTop: insets.top }]}>
        <Pressable onPress={() => router.back()} hitSlop={10} style={styles.headerButton} accessibilityRole="button" accessibilityLabel="Back">
          <Ionicons name="arrow-back" size={22} color={UI.ink} />
        </Pressable>
        <Text style={styles.headerTitle}>Notification Settings</Text>
      </View>

      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: 24 }]} showsVerticalScrollIndicator={false}>
        {permission !== null ? (
          <View style={[styles.phoneCard, { backgroundColor: phone.bg }]}>
            <View style={styles.phoneIcon}><Ionicons name={phone.icon} size={20} color={phone.tone} /></View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.phoneTitle, { color: phone.tone }]}>{phone.title}</Text>
              <Text style={styles.phoneHint}>{phone.hint}</Text>
              {abilities ? (
                <Text style={styles.phoneHint}>Pop-up: {abilities.popup ? "Yes" : "No"}   Sound: {abilities.sound ? "Yes" : "No"}</Text>
              ) : null}
              {permission === "undetermined" ? (
                <Pressable onPress={turnOnPhone} disabled={busy} hitSlop={6}>
                  <Text style={styles.phoneAction}>{busy ? "Please wait..." : "Allow notifications"}</Text>
                </Pressable>
              ) : null}
              {permission === "denied" || permission === "granted" ? (
                <Pressable onPress={() => Linking.openSettings()} hitSlop={6}>
                  <Text style={styles.phoneAction}>{permission === "denied" ? "Open phone settings" : "Sound & vibration in phone settings"}</Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        ) : null}

        <View style={styles.pushCard}>
          <Text style={styles.phoneTitle}>{pushStatus ? PUSH_STATE_LABEL[pushStatus.state] : "Push registration hasn't run yet on this phone."}</Text>
          {pushStatus?.detail && pushStatus.state !== "registered" ? <Text style={styles.phoneHint}>{pushStatus.detail}</Text> : null}
          <Pressable onPress={reRegister} disabled={registering} hitSlop={6}>
            <Text style={styles.phoneAction}>{registering ? "Registering..." : "Re-register this phone"}</Text>
          </Pressable>
          <Pressable onPress={sendTest} hitSlop={6}>
            <Text style={styles.phoneAction}>Send a test notification to this phone</Text>
          </Pressable>
          <Pressable onPress={startServerTest} hitSlop={6}>
            <Text style={styles.phoneAction}>Send a real push test from the server (app closed)</Text>
          </Pressable>
          <Pressable onPress={showServerTestResult} hitSlop={6}>
            <Text style={styles.phoneAction}>Show result of last server test</Text>
          </Pressable>
          {Platform.OS === "android" ? (
            <>
              <Text style={[styles.phoneHint, { marginTop: 10 }]}>To get alerts while the app is closed, set CurveLead to "Unrestricted" (or "Not optimised") in battery settings. Some phones also need auto-start turned on.</Text>
              <Pressable onPress={openLeadAlertChannelSettings} hitSlop={6}>
                <Text style={styles.phoneAction}>Open Lead alerts channel settings</Text>
              </Pressable>
              <Pressable onPress={openBatterySettings} hitSlop={6}>
                <Text style={styles.phoneAction}>Allow background alerts (battery settings)</Text>
              </Pressable>
            </>
          ) : null}
        </View>

        <Text style={styles.sectionTitle}>NOTIFY ME ABOUT</Text>

        {loadFailed && !loading ? (
          <Pressable onPress={loadSettings} style={styles.loadError}>
            <Text style={styles.loadErrorText}>Couldn't load your saved settings. Tap to retry. You can't save until they load.</Text>
          </Pressable>
        ) : null}

        {loading ? (
          <View style={styles.loading}><ActivityIndicator color={UI.teal} /></View>
        ) : (
          <View style={styles.list}>
            {groups.map((group) => (
              <View key={group.key} style={styles.item}>
                <View style={styles.row}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.rowTitle}>{group.label}</Text>
                    <Text style={styles.rowDesc}>{group.description}</Text>
                  </View>
                  <Switch value={isOn(group.key)} onValueChange={() => toggle(group.key)} trackColor={{ true: UI.teal, false: "#cbd5e1" }} thumbColor="#ffffff" />
                </View>
                {group.key === "followups" && isOn("followups") ? (
                  <View style={[styles.row, styles.subRow]}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.subTitle}>Skip lost leads</Text>
                      <Text style={styles.subDesc}>Don't remind me about follow-ups for leads already marked Lost.</Text>
                    </View>
                    <Switch value={isOn("skip_lost_lead_followups")} onValueChange={() => toggle("skip_lost_lead_followups")} trackColor={{ true: UI.teal, false: "#cbd5e1" }} thumbColor="#ffffff" />
                  </View>
                ) : null}
              </View>
            ))}
          </View>
        )}

        <View style={styles.note}>
          <Ionicons name="notifications-off-outline" size={13} color={colors.textMuted} />
          <Text style={styles.noteText}>Turning something off only affects your own account. It won't stop your teammates' notifications.</Text>
        </View>
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 12) }]}>
        <Pressable style={styles.cancelButton} onPress={() => (dirty ? setPrefs(saved) : router.back())}>
          <Text style={styles.cancelText}>{dirty ? "Reset" : "Cancel"}</Text>
        </Pressable>
        <Pressable style={[styles.saveButton, (!dirty || saving || loading || loadFailed) && styles.saveDisabled]} onPress={save} disabled={!dirty || saving || loading || loadFailed}>
          <Text style={styles.saveText}>{saving ? "Saving..." : "Save"}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  loadError: { backgroundColor: colors.dangerSoft, borderRadius: 12, padding: 12, marginBottom: 10 },
  loadErrorText: { color: colors.danger, fontSize: 12, fontWeight: "600", lineHeight: 17 },
  screen: { flex: 1, backgroundColor: UI.bg },
  header: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, paddingHorizontal: 16, paddingBottom: 8, backgroundColor: UI.bg },
  headerButton: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  headerTitle: { flex: 1, color: UI.ink, fontSize: 18, fontFamily: "DMSans_700Bold" },
  content: { padding: 16, gap: 12 },
  loading: { paddingVertical: 40, alignItems: "center" },
  phoneCard: { flexDirection: "row", alignItems: "center", gap: 12, borderRadius: 16, borderWidth: 1, borderColor: UI.line, padding: 14 },
  pushCard: { backgroundColor: "rgba(255,255,255,0.72)", borderRadius: 16, borderWidth: 1, borderColor: UI.line, padding: 12 },
  phoneIcon: { width: 38, height: 38, borderRadius: 12, backgroundColor: "rgba(255,255,255,0.72)", alignItems: "center", justifyContent: "center" },
  phoneTitle: { fontSize: 14, fontWeight: "800" },
  phoneHint: { color: UI.sub, fontSize: 12, lineHeight: 17, marginTop: 2 },
  phoneAction: { color: UI.teal, fontSize: 12, fontWeight: "800", marginTop: 6 },
  sectionTitle: { color: UI.muted, fontSize: 11, fontWeight: "800", letterSpacing: 0.6, marginTop: 4 },
  list: { gap: 10 },
  item: { backgroundColor: "rgba(255,255,255,0.72)", borderRadius: 16, borderWidth: 1, borderColor: UI.line, paddingHorizontal: 14, paddingVertical: 4 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10 },
  rowTitle: { color: UI.ink, fontSize: 14, fontWeight: "700" },
  rowDesc: { color: UI.sub, fontSize: 12, lineHeight: 16, marginTop: 2 },
  subRow: { paddingLeft: 14, paddingTop: 8, borderTopWidth: 1, borderTopColor: UI.tealSoft },
  subTitle: { color: UI.ink, fontSize: 12, fontWeight: "700" },
  subDesc: { color: UI.muted, fontSize: 11, lineHeight: 15, marginTop: 2 },
  note: { flexDirection: "row", alignItems: "flex-start", gap: 6, paddingHorizontal: 2, marginTop: 4 },
  noteText: { flex: 1, color: UI.muted, fontSize: 11, lineHeight: 15 },
  footer: { flexDirection: "row", gap: 10, paddingHorizontal: 16, paddingTop: 12, backgroundColor: UI.bg, borderTopWidth: 1, borderTopColor: UI.line },
  cancelButton: { flex: 1, borderRadius: 14, borderWidth: 1, borderColor: UI.line, paddingVertical: 13, alignItems: "center", backgroundColor: "rgba(255,255,255,0.72)" },
  cancelText: { color: UI.ink, fontSize: 14, fontWeight: "700" },
  saveButton: { flex: 1, backgroundColor: UI.teal, borderRadius: 14, paddingVertical: 13, alignItems: "center" },
  saveDisabled: { opacity: 0.45 },
  saveText: { color: "#fff", fontSize: 14, fontWeight: "800" },
});
