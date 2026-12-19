import { apiClient } from "./client";
import { fetchLeads, fetchTodayFollowups, TodayFollowup } from "./leads";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { isAlertEnabled, presentLocalNotification } from "@/notifications/push";
import { clearFollowupReminders, syncFollowupReminders } from "@/notifications/followupReminders";

const LOCAL_NOTIFICATIONS_KEY = "curvelead_local_notifications";
const BULK_ADDED_AT_KEY = "curvelead_bulk_leads_added_at";

export interface NotificationGroup {
  key: string;
  label: string;
  description: string;
}

// Used if /notifications/groups can't be reached. Keys must match the backend's notificationTypes.
export const FALLBACK_NOTIFICATION_GROUPS: NotificationGroup[] = [
  { key: "new_leads", label: "New leads", description: "A new lead came in from any source." },
  { key: "new_messages", label: "New WhatsApp messages", description: "A lead sends you a new WhatsApp message." },
  { key: "assigned_to_me", label: "Leads assigned to me", description: "A lead is assigned or reassigned to you." },
  { key: "sla_alerts", label: "Uncontacted lead alerts", description: "A lead has gone too long without a first response." },
  { key: "followups", label: "Follow-up & demo reminders", description: "A follow-up or demo is due soon, overdue, or was never scheduled." },
  { key: "ai_handoff", label: "AI handoff needed", description: "The AI auto-reply needs a human to take over a conversation." },
  { key: "hot_leads", label: "Hot lead escalation", description: "A hot lead or priority-campaign lead needs personal attention." },
];

export async function fetchNotificationGroups() {
  const { data } = await apiClient.get<{ groups?: NotificationGroup[] }>("/notifications/groups");
  return data.groups?.length ? data.groups : FALLBACK_NOTIFICATION_GROUPS;
}

export interface AppNotification {
  id: string;
  title: string;
  message?: string;
  created_at?: string;
  read_at?: string | null;
  type?: string;
  lead_id?: string;
  lead_name?: string;
  lead_phone?: string;
  lead_stage?: string;
}

type LocalNotificationInput = Pick<AppNotification, "title" | "message" | "type" | "lead_id" | "lead_name" | "lead_phone" | "lead_stage">;

function normalizeNotification(raw: Partial<AppNotification> & Record<string, unknown>): AppNotification {
  // Servers vary: fields may sit at the top level or inside a `data`/`meta` object, and ids may be numbers.
  const nested = [raw.data, raw.meta, raw.payload].find((value) => value && typeof value === "object") as Record<string, unknown> | undefined;
  const item: Record<string, unknown> = { ...nested, ...raw };
  const asText = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : undefined);
  const leadId = asText(item.lead_id ?? item.leadId);
  return {
    // The fallback must be stable between fetches, otherwise an item without an id loses its read state every time.
    id: String(item.id || item.notification_id || `${item.type || "notification"}-${item.created_at || ""}-${item.title || item.message || ""}`),
    title: String(item.title || item.message || "Notification"),
    message: typeof item.message === "string" ? item.message : undefined,
    created_at: typeof item.created_at === "string" ? item.created_at : undefined,
    read_at: typeof item.read_at === "string" || item.read_at === null ? item.read_at : undefined,
    type: typeof item.type === "string" ? item.type : undefined,
    lead_id: leadId,
    lead_name: asText(item.lead_name),
    lead_phone: asText(item.lead_phone),
    lead_stage: asText(item.lead_stage),
  };
}

function followupToNotification(item: TodayFollowup): AppNotification {
  return {
    id: `followup-${item.id}`,
    title: `Follow-up overdue - ${item.lead_name}`,
    message: item.next_followup_at,
    created_at: item.next_followup_at,
    type: "followup",
    lead_id: item.lead_id,
    lead_name: item.lead_name,
    lead_phone: item.lead_phone,
    lead_stage: item.lead_stage,
    read_at: null,
  };
}

async function getLocalNotifications() {
  const raw = await AsyncStorage.getItem(LOCAL_NOTIFICATIONS_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((item) => normalizeNotification(item as Partial<AppNotification> & Record<string, unknown>)) : [];
  } catch {
    return [];
  }
}

// Every read-modify-write of the local list runs one at a time, so two saves close together can't overwrite each other.
let storageQueue: Promise<unknown> = Promise.resolve();
function serialized<T>(task: () => Promise<T>): Promise<T> {
  const run = storageQueue.then(task, task);
  storageQueue = run.catch(() => {});
  return run;
}

let localIdCounter = 0;

function saveLocalNotifications(inputs: LocalNotificationInput[]) {
  return serialized(async () => {
    const current = await getLocalNotifications();
    const now = new Date().toISOString();
    const created: AppNotification[] = inputs.map((input) => ({
      // The counter keeps ids unique even when several are created in the same millisecond.
      id: `local-${input.type || "notification"}-${Date.now()}-${localIdCounter++}`,
      title: input.title,
      message: input.message,
      created_at: now,
      read_at: null,
      type: input.type,
      lead_id: input.lead_id,
      lead_name: input.lead_name,
      lead_phone: input.lead_phone,
      lead_stage: input.lead_stage,
    }));
    await AsyncStorage.setItem(LOCAL_NOTIFICATIONS_KEY, JSON.stringify([...created, ...current].slice(0, 100)));
  });
}

function saveLocalNotification(input: LocalNotificationInput) {
  return saveLocalNotifications([input]);
}

function newestFirst(list: AppNotification[]) {
  const time = (item: AppNotification) => {
    const value = new Date(item.created_at || "").getTime();
    return Number.isNaN(value) ? 0 : value;
  };
  return [...list].sort((a, b) => time(b) - time(a));
}

/**
 * Ids the user has already read on this phone. The server doesn't always remember a read
 * (the request can fail, or it doesn't cover items like overdue follow-ups), so the list and the
 * home bell badge both apply this — otherwise the two screens show different unread counts.
 */
const READ_IDS_KEY = "curvelead_read_notification_ids";
const MAX_READ_IDS = 500;

async function getReadIds() {
  try {
    const raw = await AsyncStorage.getItem(READ_IDS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set<string>(Array.isArray(parsed) ? parsed.map(String) : []);
  } catch {
    return new Set<string>();
  }
}

async function rememberRead(ids: string[]) {
  const current = await getReadIds();
  ids.forEach((id) => current.add(id));
  await AsyncStorage.setItem(READ_IDS_KEY, JSON.stringify(Array.from(current).slice(-MAX_READ_IDS)));
}

/** The notifications saved on this phone (own alerts + mirrored pushes), instantly - no server call. */
export async function fetchSavedNotifications() {
  const [localNotifications, readIds] = await Promise.all([getLocalNotifications(), getReadIds()]);
  return newestFirst(localNotifications.map((item) => item.read_at || !readIds.has(item.id) ? item : { ...item, read_at: new Date().toISOString() }));
}

const NOTIFICATIONS_PAGE_SIZE = 100;
const NOTIFICATIONS_MAX_PAGES = 50;

/**
 * The server returns notifications a page at a time. Reading only the first page meant that after days away everything
 * older than the newest page vanished from the list. This reads every page (read and unread), stopping when the server
 * says there are no more (pages/total), or a page comes back empty or adds nothing new (a server that ignores `page`).
 */
async function fetchAllServerNotifications(): Promise<unknown[]> {
  type Page = { notifications?: unknown[]; data?: unknown[]; pagination?: { pages?: number; page?: number; total?: number } };
  const all: unknown[] = [];
  const seen = new Set<string>();
  for (let page = 1; page <= NOTIFICATIONS_MAX_PAGES; page++) {
    let body: Page | unknown[];
    try {
      body = (await apiClient.get<Page | unknown[]>("/notifications", { params: { page, limit: NOTIFICATIONS_PAGE_SIZE } })).data;
    } catch (error) {
      if (page === 1) throw error; // nothing loaded yet: let the caller fall back
      break; // keep what was already loaded rather than losing it
    }
    const items = Array.isArray(body) ? body : body.notifications || body.data || [];
    // Same id the list uses, so items without a top-level id (fields inside `data`) aren't mistaken for one another.
    const keyOf = (item: unknown) => normalizeNotification(item as Partial<AppNotification> & Record<string, unknown>).id;
    const added = items.filter((item) => !seen.has(keyOf(item)));
    added.forEach((item) => seen.add(keyOf(item)));
    all.push(...added);
    const pagination = Array.isArray(body) ? undefined : body.pagination;
    if (!added.length) break; // empty page, or a server that ignores `page` sent the same page again
    if (pagination?.pages && page >= pagination.pages) break;
    if (pagination?.total && all.length >= pagination.total) break;
    // A short page is not proof of the end: the server may cap `limit` below what was asked. Without paging info, keep
    // going; the next page comes back empty (or repeated) and stops the loop.
  }
  return all;
}

export async function fetchNotifications() {
  const [localNotifications, readIds] = await Promise.all([getLocalNotifications(), getReadIds()]);
  const withReadState = (list: AppNotification[]) => list.map((item) => (
    item.read_at || !readIds.has(item.id) ? item : { ...item, read_at: new Date().toISOString() }
  ));
  try {
    const items = await fetchAllServerNotifications();
    const serverItems = items.map((item) => normalizeNotification(item as Partial<AppNotification> & Record<string, unknown>));
    // A push received in the foreground is mirrored locally and also returned by the server — keep one copy.
    // Same text alone isn't enough: a repeated alert ("Source: Facebook" twice) is two notifications. A mirrored push and
    // its server copy arrive within moments of each other, so they must also be close in time.
    const SAME_EVENT_MS = 2 * 60_000;
    const sameText = (a: AppNotification, b: AppNotification) => a.title === b.title && (a.message ?? "") === (b.message ?? "");
    const closeInTime = (a: AppNotification, b: AppNotification) => {
      const x = new Date(a.created_at || "").getTime();
      const y = new Date(b.created_at || "").getTime();
      return Number.isNaN(x) || Number.isNaN(y) || Math.abs(x - y) <= SAME_EVENT_MS;
    };
    const twinOf = (item: AppNotification, others: AppNotification[]) => others.find((other) => sameText(item, other) && closeInTime(item, other));
    // For a duplicate keep the server copy (it owns read state) but borrow the lead details
    // from the local one, so tapping it can still open the lead.
    const merged = serverItems.map((item) => {
      const local = twinOf(item, localNotifications);
      return local ? { ...item, lead_id: item.lead_id || local.lead_id, lead_name: item.lead_name || local.lead_name, lead_phone: item.lead_phone || local.lead_phone, lead_stage: item.lead_stage || local.lead_stage } : item;
    });
    return withReadState(newestFirst([...localNotifications.filter((item) => !twinOf(item, serverItems)), ...merged]));
  } catch {
    // Never let a failing follow-ups call hide the locally saved notifications (e.g. "New lead created").
    const followups = await fetchTodayFollowups().catch(() => []);
    return withReadState(newestFirst([...localNotifications, ...followups.map(followupToNotification)]));
  }
}

/** Pass the ids currently on screen so they stay read here even if the server ignores the request. */
export async function markAllNotificationsRead(ids: string[] = []) {
  const readAt = new Date().toISOString();
  await serialized(async () => {
    const localNotifications = await getLocalNotifications();
    await rememberRead([...ids, ...localNotifications.map((item) => item.id)]);
    await AsyncStorage.setItem(LOCAL_NOTIFICATIONS_KEY, JSON.stringify(localNotifications.map((item) => ({ ...item, read_at: item.read_at || readAt }))));
  });
  await apiClient.put("/notifications/read-all").catch(() => {});
}

export async function markNotificationRead(id: string) {
  await serialized(async () => {
    await rememberRead([id]);
    const localNotifications = await getLocalNotifications();
    if (localNotifications.some((item) => item.id === id)) {
      const readAt = new Date().toISOString();
      await AsyncStorage.setItem(LOCAL_NOTIFICATIONS_KEY, JSON.stringify(localNotifications.map((item) => item.id === id ? { ...item, read_at: item.read_at || readAt } : item)));
    }
  });
  // Notifications made on this phone (and follow-up reminders) don't exist on the server; asking would only fail.
  if (/^(local|followup)-/.test(id)) return;
  await apiClient.put(`/notifications/${encodeURIComponent(id)}/read`).catch(() => {});
}

/** Mirrors an incoming push notification into the same local store the in-app list reads from. */
export async function saveIncomingPushNotification(input: LocalNotificationInput) {
  await saveLocalNotification(input);
}

export async function notifyLeadCreated(lead: { id: string; name: string; phone?: string; stage?: string; source?: string }) {
  const input: LocalNotificationInput = {
    title: `New lead created - ${lead.name}`,
    message: lead.source ? `Source: ${lead.source}` : "Lead added successfully.",
    type: "lead_created",
    lead_id: lead.id,
    lead_name: lead.name,
    lead_phone: lead.phone,
    lead_stage: lead.stage || "new",
  };
  await saveLocalNotification(input);
  await presentLocalNotification(input.title, input.message, {
    type: input.type, lead_id: input.lead_id, lead_name: input.lead_name, lead_phone: input.lead_phone, lead_stage: input.lead_stage,
  });
}

/** For leads that arrive in bulk (spreadsheet import, Facebook sync) rather than one at a time. */
export async function notifyLeadsAdded(count: number, source: string) {
  if (count <= 0) return;
  // Remember when, so the new-lead check doesn't announce these same leads a second time.
  await AsyncStorage.setItem(BULK_ADDED_AT_KEY, String(Date.now())).catch(() => {});
  const input: LocalNotificationInput = {
    title: `${count} new ${count === 1 ? "lead" : "leads"} added`,
    message: `Source: ${source}`,
    type: "lead_created",
  };
  await saveLocalNotification(input);
  await presentLocalNotification(input.title, input.message, { type: input.type });
}

/** A WhatsApp message was sent from this app. Replies and automation messages come from the server, not here. */
export async function notifyMessageSent(lead: { id: string; name: string; phone?: string; stage?: string }) {
  const input: LocalNotificationInput = {
    title: `WhatsApp message sent - ${lead.name}`,
    message: "Your message was sent.",
    type: "message_sent",
    lead_id: lead.id,
    lead_name: lead.name,
    lead_phone: lead.phone,
    lead_stage: lead.stage,
  };
  await saveLocalNotification(input);
  // Same pop-up + sound as every other notification.
  await presentLocalNotification(input.title, input.message, {
    type: input.type, lead_id: input.lead_id, lead_name: input.lead_name, lead_phone: input.lead_phone, lead_stage: input.lead_stage,
  });
}

/** A WhatsApp message could not be sent or was rejected: saved in the list and shown as a pop-up with sound. */
export async function notifyMessageFailed(lead: { id: string; name: string; phone?: string; stage?: string }, reason?: string) {
  const input: LocalNotificationInput = {
    title: `Failed to send - ${lead.name}`,
    message: reason || "Your message could not be sent.",
    type: "message_failed",
    lead_id: lead.id,
    lead_name: lead.name,
    lead_phone: lead.phone,
    lead_stage: lead.stage,
  };
  await saveLocalNotification(input);
  await presentLocalNotification(input.title, input.message, {
    type: input.type, lead_id: input.lead_id, lead_name: input.lead_name, lead_phone: input.lead_phone, lead_stage: input.lead_stage,
  });
}

/** A follow-up was scheduled or rescheduled from this phone: saved in the list and shown as a pop-up with sound. */
export async function notifyFollowupScheduled(lead: { id: string; name: string; phone?: string; stage?: string }, when: string, rescheduled = false) {
  const input: LocalNotificationInput = {
    title: `${rescheduled ? "Follow-up rescheduled" : "Follow-up scheduled"} - ${lead.name}`,
    message: when,
    type: "followup_scheduled",
    lead_id: lead.id,
    lead_name: lead.name,
    lead_phone: lead.phone,
    lead_stage: lead.stage,
  };
  await saveLocalNotification(input);
  await presentLocalNotification(input.title, input.message, {
    type: input.type, lead_id: input.lead_id, lead_name: input.lead_name, lead_phone: input.lead_phone, lead_stage: input.lead_stage,
  });
}

export async function notifyLeadsDeleted(leads: { id: string; name: string }[]) {
  if (!leads.length) return;
  // One entry and one alert for the whole batch: separate entries would flood the 100-item list and push out older ones.
  await saveLocalNotification(leads.length === 1
    ? { title: `Lead deleted - ${leads[0].name}`, message: "This lead was deleted.", type: "lead_deleted", lead_name: leads[0].name }
    : { title: `${leads.length} leads deleted`, message: "The selected leads were deleted.", type: "lead_deleted" });
  await presentLocalNotification(
    leads.length === 1 ? `Lead deleted - ${leads[0].name}` : `${leads.length} leads deleted`,
    leads.length === 1 ? "This lead was deleted." : "The selected leads were deleted.",
    { type: "lead_deleted" },
  );
}

const ALERTED_IDS_KEY = "curvelead_alerted_notification_ids";
const MAX_ALERTED_IDS = 300;
const MAX_INDIVIDUAL_ALERTS = 3;

/**
 * Notifications created by the server (leads from WhatsApp/Google/Facebook, follow-up and SLA reminders...) only ring if the
 * backend also sends a push. While the app is open this checks the list and shows the pop-up + sound for each new unread
 * one. The first check only remembers what is already there, so an existing backlog doesn't all ring at once.
 */
export async function alertNewServerNotifications() {
  const { data } = await apiClient.get<{ notifications?: AppNotification[] } | AppNotification[]>("/notifications");
  const items = (Array.isArray(data) ? data : data.notifications || [])
    .map((item) => normalizeNotification(item as Partial<AppNotification> & Record<string, unknown>))
    .filter((item) => !item.read_at);

  const raw = await AsyncStorage.getItem(ALERTED_IDS_KEY);
  const firstRun = raw === null;
  let seen: string[] = [];
  try { seen = raw ? (JSON.parse(raw) as string[]) : []; } catch { seen = []; }
  const seenSet = new Set(seen);
  const leadsSeen = await getSeenLeadIds();
  // A "new lead" notification for a lead the lead check below already announced would ring a second time.
  const coveredByLeadAlert = (item: AppNotification) => !!item.lead_id && NEW_LEAD_TYPE.test(item.type || "") && leadsSeen.has(item.lead_id);
  const fresh = items.filter((item) => !seenSet.has(item.id));
  if (!fresh.length) {
    if (firstRun) await AsyncStorage.setItem(ALERTED_IDS_KEY, "[]");
    return;
  }
  // Remembered only after the alerts were shown, so if the phone stops the app part-way they are shown at the next check, not lost.
  const remember = () => AsyncStorage.setItem(ALERTED_IDS_KEY, JSON.stringify([...seen, ...fresh.map((item) => item.id)].slice(-MAX_ALERTED_IDS)));
  if (firstRun) { await remember(); return; }

  // A push that arrived while the app was open was already shown (and mirrored locally) - don't ring for it twice.
  const local = await getLocalNotifications();
  const SAME_EVENT_MS = 2 * 60_000;
  const alreadyShown = (item: AppNotification) => local.some((other) => {
    if (other.title !== item.title || (other.message ?? "") !== (item.message ?? "")) return false;
    const x = new Date(item.created_at || "").getTime();
    const y = new Date(other.created_at || "").getTime();
    return Number.isNaN(x) || Number.isNaN(y) || Math.abs(x - y) <= SAME_EVENT_MS;
  });
  const candidates = fresh.filter((item) => !alreadyShown(item) && !coveredByLeadAlert(item));
  // Types the person switched off in Notification Settings must not be counted: they would otherwise tip a quiet batch into
  // the "N new notifications" summary, which has its own type and so rings no matter what was switched off.
  const enabled = await Promise.all(candidates.map((item) => isAlertEnabled(item.type)));
  const toShow = newestFirst(candidates.filter((_, index) => enabled[index]));
  if (!toShow.length) { await remember(); return; }
  if (toShow.length > MAX_INDIVIDUAL_ALERTS) {
    await presentLocalNotification(`${toShow.length} new notifications`, toShow[0].title, { type: "summary" }, { skipIfShown: true });
    await remember();
    return;
  }
  for (const item of toShow) {
    await presentLocalNotification(item.title, item.message, {
      type: item.type, lead_id: item.lead_id, lead_name: item.lead_name, lead_phone: item.lead_phone, lead_stage: item.lead_stage,
    }, { skipIfShown: true });
  }
  await remember();
}

const SEEN_LEADS_KEY = "curvelead_alerted_lead_ids";
const MAX_SEEN_LEADS = 300;
const NEW_LEAD_TYPE = /new.?lead|lead.?(created|added)/i;
// Android runs the app-closed check only every 15+ minutes, and often much later (battery saver, Doze). A shorter limit made
// that check drop every lead that arrived more than 15 minutes before it ran: it marked them as seen and never rang.
const NEW_LEAD_MAX_AGE_MS = 6 * 60 * 60_000;

async function getSeenLeadIds() {
  try {
    const raw = await AsyncStorage.getItem(SEEN_LEADS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set<string>(Array.isArray(parsed) ? parsed.map(String) : []);
  } catch {
    return new Set<string>();
  }
}

/**
 * Leads that arrive from WhatsApp, Google, Facebook, forms and the like are created by the server, so nothing on the phone
 * rings for them unless the backend pushes. While the app is open this looks at the newest leads and shows the pop-up + sound
 * for each one it hasn't announced yet. The first check only remembers the current leads.
 */
export async function alertNewLeads() {
  // 20, not 10: with the app closed for a while, more than 10 leads can arrive between two checks.
  const page = await fetchLeads({ page: 1, limit: 20 });
  const newest = [...page.leads].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  const raw = await AsyncStorage.getItem(SEEN_LEADS_KEY);
  const firstRun = raw === null;
  const seen = await getSeenLeadIds();
  const fresh = newest.filter((lead) => !seen.has(lead.id));
  if (!fresh.length) {
    if (firstRun) await AsyncStorage.setItem(SEEN_LEADS_KEY, "[]");
    return;
  }
  // Remembered only after the alerts were shown, so if the phone stops the app part-way they are shown at the next check, not lost.
  const remember = () => AsyncStorage.setItem(SEEN_LEADS_KEY, JSON.stringify([...seen, ...fresh.map((lead) => lead.id)].slice(-MAX_SEEN_LEADS)));
  if (firstRun) { await remember(); return; }

  // Leads added from this phone already rang through notifyLeadCreated / notifyLeadsAdded.
  const local = await getLocalNotifications();
  const madeHere = new Set(local.map((item) => item.lead_id).filter(Boolean));
  const bulkAt = Number(await AsyncStorage.getItem(BULK_ADDED_AT_KEY).catch(() => null)) || 0;
  const recent = fresh.filter((lead) => {
    const createdAt = new Date(lead.created_at).getTime();
    const age = Date.now() - createdAt;
    // Imported / synced here: created before notifyLeadsAdded ran (small margin for clock differences).
    if (createdAt <= bulkAt + 5000) return false;
    return !madeHere.has(lead.id) && (Number.isNaN(age) || age <= NEW_LEAD_MAX_AGE_MS);
  });
  if (!recent.length) { await remember(); return; }
  if (recent.length > MAX_INDIVIDUAL_ALERTS) {
    await presentLocalNotification(`${recent.length} new leads`, "Open Leads to see them.", { type: "lead_created" }, { skipIfShown: true });
    await remember();
    return;
  }
  for (const lead of recent) {
    await presentLocalNotification(`New lead - ${lead.name}`, lead.source ? `Source: ${lead.source}` : "A new lead was added.", {
      type: "lead_created", lead_id: lead.id, lead_name: lead.name, lead_phone: lead.phone, lead_stage: lead.stage,
    }, { skipIfShown: true });
  }
  await remember();
}

const OVERDUE_ALERTED_KEY = "curvelead_alerted_overdue_ids";
const MAX_OVERDUE_ALERTED = 300;
const OVERDUE_MAX_AGE_MS = 24 * 60 * 60_000;
// The reminder set for the follow-up's time already rang at that moment; "overdue" is announced only once it is clearly late.
const OVERDUE_MIN_AGE_MS = 10 * 60_000;

/**
 * Follow-ups that have just gone overdue ring once, even if the server sent no push and the reminder set for their time was
 * missed (e.g. the follow-up was made on the web). The first check only remembers what is already overdue.
 */
/** Puts a phone-side reminder on every follow-up due in the next week, however it was booked, so it rings with the app closed. */
export async function syncUpcomingFollowupReminders() {
  const day = (offset: number) => { const d = new Date(); d.setDate(d.getDate() + offset); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
  const list = await fetchTodayFollowups({ date_from: day(0), date_to: day(7) });
  const end = new Date(); end.setDate(end.getDate() + 7); end.setHours(23, 59, 59, 999);
  await syncFollowupReminders(list, end);
}

export async function alertOverdueFollowups() {
  const day = (offset: number) => { const d = new Date(); d.setDate(d.getDate() + offset); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
  const list = await fetchTodayFollowups({ date_from: day(-1), date_to: day(0) });
  const now = Date.now();
  const overdue = list.filter((item) => {
    const at = new Date(item.next_followup_at).getTime();
    return !Number.isNaN(at) && now - at >= OVERDUE_MIN_AGE_MS && now - at <= OVERDUE_MAX_AGE_MS;
  });
  const raw = await AsyncStorage.getItem(OVERDUE_ALERTED_KEY);
  const firstRun = raw === null;
  let seen: string[] = [];
  try { seen = raw ? (JSON.parse(raw) as string[]) : []; } catch { seen = []; }
  const seenSet = new Set(seen);
  const fresh = overdue.filter((item) => !seenSet.has(item.id));
  if (!fresh.length) {
    if (firstRun) await AsyncStorage.setItem(OVERDUE_ALERTED_KEY, "[]");
    return;
  }
  // Remembered only after the alerts were shown, so if the phone stops the app part-way they are shown at the next check, not lost.
  const remember = () => AsyncStorage.setItem(OVERDUE_ALERTED_KEY, JSON.stringify([...seen, ...fresh.map((item) => item.id)].slice(-MAX_OVERDUE_ALERTED)));
  if (firstRun) { await remember(); return; }
  if (fresh.length > MAX_INDIVIDUAL_ALERTS) {
    await presentLocalNotification(`${fresh.length} follow-ups overdue`, "Open Tasks to see them.", { type: "followup" }, { skipIfShown: true });
    await remember();
    return;
  }
  for (const item of fresh) {
    await presentLocalNotification(`Follow-up overdue - ${item.lead_name}`, item.followup_type ? `${item.followup_type} follow-up` : undefined, {
      type: "followup", lead_id: item.lead_id, lead_name: item.lead_name, lead_phone: item.lead_phone, lead_stage: item.lead_stage,
    }, { skipIfShown: true });
  }
  await remember();
}

/** Signing out: the next person to sign in on this phone starts with a fresh "already announced" baseline. */
export async function resetAlertBaseline() {
  await Promise.all([ALERTED_IDS_KEY, SEEN_LEADS_KEY, BULK_ADDED_AT_KEY, OVERDUE_ALERTED_KEY].map((key) => AsyncStorage.removeItem(key).catch(() => {})));
  await clearUserCaches();
  await clearFollowupReminders();
}

// The list the Notifications screen showed last, kept so reopening it paints at once.
let shownList: AppNotification[] | null = null;
export const getShownNotifications = () => shownList;
export const setShownNotifications = (list: AppNotification[]) => { shownList = list; };

/**
 * Signing out: everything saved on this phone for the previous person goes, so the next one to sign in never sees
 * their notifications or WhatsApp chats - not even for a moment while the server answers.
 */
export async function clearUserCaches() {
  shownList = null;
  await Promise.all([LOCAL_NOTIFICATIONS_KEY, READ_IDS_KEY, "whatsapp_inbox_cache_v1", "curvelead_stages_cache"].map((key) => AsyncStorage.removeItem(key).catch(() => {})));
}
