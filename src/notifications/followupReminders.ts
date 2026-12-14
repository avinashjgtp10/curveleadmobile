import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import { isExpoGo } from "./environment";
import { ALERT_CHANNEL_ID, ensureAndroidChannel, getNotificationPermission, isAlertEnabled } from "./push";

/**
 * A reminder the phone itself rings at the follow-up's time, so it shows even when the app is closed and the server sends no
 * push. The notification id is remembered per follow-up so completing, cancelling or rescheduling it can take the reminder away.
 */
const KEY = "curvelead_followup_reminders";
const TIMES_KEY = "curvelead_followup_reminder_times"; // followup id -> the time its reminder was set for

/* eslint-disable @typescript-eslint/no-require-imports */
function notifications(): typeof import("expo-notifications") {
  return require("expo-notifications");
}

async function readMap(): Promise<Record<string, string>> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function readTimes(): Promise<Record<string, string>> {
  try {
    const raw = await AsyncStorage.getItem(TIMES_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

// Reads and writes of the map run one after another, so two follow-ups saved together can't overwrite each other.
let queue: Promise<unknown> = Promise.resolve();
function serialized<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

export interface FollowupReminder {
  followupId: string;
  leadId: string;
  leadName: string;
  leadPhone?: string;
  leadStage?: string;
  at: Date;
  type?: string;
}

export async function cancelFollowupReminder(followupId: string) {
  if (isExpoGo || Platform.OS === "web" || !followupId) return;
  await serialized(async () => {
    const map = await readMap();
    const notificationId = map[followupId];
    if (!notificationId) return;
    try { await notifications().cancelScheduledNotificationAsync(notificationId); } catch { /* already gone */ }
    delete map[followupId];
    await AsyncStorage.setItem(KEY, JSON.stringify(map)).catch(() => {});
    const times = await readTimes();
    delete times[followupId];
    await AsyncStorage.setItem(TIMES_KEY, JSON.stringify(times)).catch(() => {});
  }).catch(() => {});
}

/**
 * Follow-ups booked somewhere else (the web app, another phone, a teammate) or changed there never got a reminder on this
 * phone. Given the upcoming follow-ups from the server, this schedules the missing ones and re-times the ones that moved,
 * so they ring at the exact time even with the app closed. Reminders whose follow-up is no longer in the list (done, deleted)
 * are removed. Safe to call often: unchanged follow-ups are left alone.
 */
export async function syncFollowupReminders(upcoming: { id: string; lead_id: string; lead_name: string; lead_phone?: string; lead_stage?: string; followup_type?: string; next_followup_at: string }[], windowEnd: Date) {
  if (isExpoGo || Platform.OS === "web") return;
  const times = await readTimes();
  // The phone can lose its scheduled alarms (reboot, a battery manager clearing the app, swiping it away on some makers),
  // so "already scheduled for this time" is only trusted if the alarm is really still queued on the phone.
  const map = await readMap();
  let queued: Set<string> | null = null;
  try {
    queued = new Set((await notifications().getAllScheduledNotificationsAsync()).map((item) => item.identifier));
  } catch { /* can't tell: fall back to trusting the record */ }
  const listed = new Set<string>();
  for (const item of upcoming) {
    const at = new Date(item.next_followup_at);
    if (Number.isNaN(at.getTime())) continue;
    listed.add(item.id);
    const stillQueued = !queued || (!!map[item.id] && queued.has(map[item.id]));
    if (times[item.id] === at.toISOString() && stillQueued) continue;
    await scheduleFollowupReminder({
      followupId: item.id, leadId: item.lead_id, leadName: item.lead_name, leadPhone: item.lead_phone, leadStage: item.lead_stage, at, type: item.followup_type,
    });
  }
  // A reminder inside the synced window whose follow-up wasn't returned was completed or deleted elsewhere.
  for (const [followupId, iso] of Object.entries(times)) {
    const at = new Date(iso).getTime();
    if (!listed.has(followupId) && at > Date.now() && at <= windowEnd.getTime()) await cancelFollowupReminder(followupId);
  }
}

export async function scheduleFollowupReminder(input: FollowupReminder) {
  if (isExpoGo || Platform.OS === "web" || !input.followupId || input.followupId.startsWith("temp-")) return;
  if (input.at.getTime() <= Date.now() + 5_000) return; // already due: nothing to wait for
  try {
    if (!(await isAlertEnabled("followup_due"))) return;
    if ((await getNotificationPermission()) !== "granted") return;
    await ensureAndroidChannel();
    await cancelFollowupReminder(input.followupId); // rescheduling replaces the old reminder
    const Notifications = notifications();
    const kind = input.type ? `${input.type.charAt(0).toUpperCase()}${input.type.slice(1)} ` : "";
    const notificationId = await Notifications.scheduleNotificationAsync({
      content: {
        title: `Follow-up due - ${input.leadName}`,
        body: `${kind}follow-up is due now.`,
        sound: "default",
        data: {
          type: "followup_due", lead_id: input.leadId, lead_name: input.leadName,
          ...(input.leadPhone ? { lead_phone: input.leadPhone } : {}), ...(input.leadStage ? { lead_stage: input.leadStage } : {}),
        },
      },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: input.at, ...(Platform.OS === "android" ? { channelId: ALERT_CHANNEL_ID } : {}) },
    });
    await serialized(async () => {
      const map = await readMap();
      map[input.followupId] = notificationId;
      await AsyncStorage.setItem(KEY, JSON.stringify(map)).catch(() => {});
      const times = await readTimes();
      times[input.followupId] = input.at.toISOString();
      await AsyncStorage.setItem(TIMES_KEY, JSON.stringify(times)).catch(() => {});
    });
  } catch (error) {
    console.warn("[push] could not schedule the follow-up reminder", error);
  }
}

/** Signing out: the next person on this phone must not get reminders for the previous person's follow-ups. */
export async function clearFollowupReminders() {
  if (isExpoGo || Platform.OS === "web") return;
  await serialized(async () => {
    const map = await readMap();
    for (const notificationId of Object.values(map)) {
      try { await notifications().cancelScheduledNotificationAsync(notificationId); } catch { /* already gone */ }
    }
    await AsyncStorage.removeItem(KEY).catch(() => {});
    await AsyncStorage.removeItem(TIMES_KEY).catch(() => {});
  }).catch(() => {});
}
