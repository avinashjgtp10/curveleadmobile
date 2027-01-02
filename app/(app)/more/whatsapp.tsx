import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState, BackHandler, Dimensions, Image, Keyboard, LayoutAnimation, Linking, NativeScrollEvent, NativeSyntheticEvent, Platform, Pressable, ScrollView, StyleSheet, TextInput as RNTextInput, useWindowDimensions, View } from "react-native";
import { LightGlassModal as Modal } from "@/components/LightGlass";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withSequence, withTiming } from "react-native-reanimated";
import { ActivityIndicator, Searchbar, Text } from "react-native-paper";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as DocumentPicker from "expo-document-picker";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { router, useIsFocused, useLocalSearchParams, useNavigation } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colors, tabBarStyleFor } from "@/theme";
import { fetchLeadDetails, fetchLeads, LeadListItem } from "@/api/leads";
import { fetchTemplates, MessageTemplate } from "@/api/templates";
import { notifyMessageFailed, notifyMessageSent } from "@/api/notifications";
import { MAX_ATTACHMENT_BYTES, uploadLeadAttachment } from "@/api/attachments";
import { KeyboardSafe } from "@/components/KeyboardSafe";
import { useReduceMotion } from "@/components/motion";
import { onIncomingMessage } from "@/notifications/messageEvents";
import {
  deleteConversation, fetchConversation, fetchInbox, fetchSendableWhatsAppTemplates, InboxConversation, markConversationsRead, replyWindowLeftMs,
  SendableWhatsAppTemplate, sendWhatsAppAttachment, sendWhatsAppMessage, sendWhatsAppTemplate, setConversationAiPaused, WhatsAppMessage,
} from "@/api/whatsapp";

// WhatsApp-style light palette: white lists, beige chat wallpaper, green accents, pale-green outgoing bubbles.
const UI = {
  bg: "rgba(255,255,255,0.7)", line: "#e9edef", ink: "#111b21", sub: "#667781", muted: "#8696a0",
  teal: "#008069", tealSoft: "#d8fdd2", tealInk: "#15603e", green: "#25d366", greenSoft: "#d8fdd2",
  field: "#f0f2f5", chatBg: "#efeae2", bubbleOut: "#d9fdd3", bubbleIn: "#ffffff", tick: "#53bdeb", system: "#ffeecd",
};

// Contact photos stand-in: a steady colour per person, worked out from their id.
const AVATAR_COLORS = ["#25a3e6", "#e6735c", "#8e6be0", "#2fb58f", "#e0a03a", "#d55c9a", "#4f8fe8", "#6f9b3a"];
function avatarColor(id: string) {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

// Chat-list times as WhatsApp shows them: the time today, "Yesterday", the weekday this week, else the date.
function listTime(value?: string | null) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const dayMs = 86400000;
  if (date.getTime() >= startOfToday.getTime()) return clock(value);
  if (date.getTime() >= startOfToday.getTime() - dayMs) return "Yesterday";
  if (date.getTime() >= startOfToday.getTime() - 6 * dayMs) return date.toLocaleDateString("en-IN", { weekday: "long" });
  return date.toLocaleDateString("en-IN", { day: "2-digit", month: "2-digit", year: "2-digit" });
}

type Tab = "chats" | "saved";
type Filter = "all" | "unread" | "starred";

const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "unread", label: "Unread" },
  { key: "starred", label: "Starred" },
];

function initials(name?: string) {
  return (name?.trim()?.charAt(0) || "?").toUpperCase();
}

function relativeTime(value?: string) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const minutes = Math.max(0, Math.floor((Date.now() - date.getTime()) / 60000));
  if (minutes < 60) return `${minutes || 1} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

function formatDate(value?: string) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

const INBOX_CACHE_KEY = "whatsapp_inbox_cache_v1";
const MAX_RENDERED_MESSAGES = 100;
// Last messages seen per chat, so reopening a chat shows them at once while the fresh copy loads.
const conversationCache = new Map<string, WhatsAppMessage[]>();

function indexInbox(conversations: InboxConversation[]) {
  return Object.fromEntries(conversations.map((item) => [item.lead_id, item]));
}

// Cheap fingerprint so a poll that found nothing new doesn't re-render the whole screen.
function sameMessages(a: WhatsAppMessage[], b: WhatsAppMessage[]) {
  if (a.length !== b.length) return false;
  const x = a[a.length - 1];
  const y = b[b.length - 1];
  return !x || (x.id === y.id && x.status === y.status);
}

function previewFor(lead: LeadListItem, conversation?: InboxConversation) {
  if (conversation?.message) return conversation.message;
  return "No messages yet - tap to start chatting";
}

function clock(value?: string) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true }).toLowerCase();
}

function dayLabel(value?: string) {
  const date = new Date(value || "");
  if (Number.isNaN(date.getTime())) return "";
  const key = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (key(date) === key(today)) return "Today";
  if (key(date) === key(yesterday)) return "Yesterday";
  return date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

function windowText(ms: number) {
  const hours = Math.floor(ms / 3600000);
  const minutes = Math.floor((ms % 3600000) / 60000);
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
}

// The ticks WhatsApp shows: a clock while sending, one tick once sent, two once delivered, two blue once read.
function statusIcon(status?: string): { name: React.ComponentProps<typeof Ionicons>["name"]; color: string } {
  const value = (status || "").toLowerCase();
  if (value === "failed" || value === "error") return { name: "alert-circle", color: colors.danger };
  if (value === "sending" || value === "pending" || value === "queued") return { name: "time-outline", color: colors.textMuted };
  if (value === "read") return { name: "checkmark-done", color: "#53bdeb" };
  if (value === "delivered") return { name: "checkmark-done", color: colors.textMuted };
  return { name: "checkmark", color: colors.textMuted };
}

const CHAT_SLIDE_MS = 240;
let pendingSeq = 0;

// Memoized so typing in the composer doesn't redraw every bubble; it redraws only when the messages change.
const MessageList = React.memo(function MessageList({ messages, loaded }: { messages: WhatsAppMessage[]; loaded: boolean }) {
  const shown = messages.slice(-MAX_RENDERED_MESSAGES);
  // Date formatting is slow on Hermes, so each day label is worked out once per message, not twice per render.
  const days = useMemo(() => shown.map((item) => dayLabel(item.sent_at)), [messages]);
  return (
    <>
      {!loaded ? (
        <View style={styles.emptyChat}><ActivityIndicator color={colors.primary} /></View>
      ) : !messages.length ? (
        <View style={styles.emptyChat}>
          <Ionicons name="chatbubbles-outline" size={30} color={colors.textMuted} />
          <Text style={styles.emptyChatText}>No messages yet. Send a template to start the conversation.</Text>
        </View>
      ) : null}
      {shown.map((item, index) => {
        const outbound = item.direction === "outbound";
        const showDay = index === 0 || days[index] !== days[index - 1];
        // Like WhatsApp, a run of messages from the same side sits close together and only its first bubble has a tail.
        const firstOfRun = showDay || shown[index - 1].direction !== item.direction;
        const isMedia = !!item.media_url && !!item.message_type && item.message_type !== "text" && item.message_type !== "template";
        const isImage = isMedia && item.message_type === "image";
        const caption = item.message && !/^\[.*\]$/.test(item.message) ? item.message : "";
        const tick = statusIcon(item.status);
        // A bare photo has its time and ticks printed over the picture, in white.
        const onImage = isImage && !caption;
        const meta = (
          <View style={[styles.sentMeta, onImage && styles.sentMetaOnImage]}>
            <Text style={[styles.messageTime, onImage && styles.messageTimeOnImage]}>{clock(item.sent_at)}</Text>
            {outbound ? <Ionicons name={tick.name} size={15} color={onImage && tick.color !== UI.tick ? "#ffffff" : tick.color} /> : null}
          </View>
        );
        const text = !isMedia ? item.message : isImage ? caption : "";
        return (
          <React.Fragment key={item.id || `${index}-${item.sent_at}`}>
            {showDay ? <View style={styles.dayPill}><Text style={styles.dayPillText}>{days[index]}</Text></View> : null}
            <View
              style={[
                outbound ? styles.messageBubbleOut : styles.messageBubbleIn,
                firstOfRun ? styles.bubbleFirst : styles.bubbleNext,
                firstOfRun && (outbound ? styles.bubbleTailOut : styles.bubbleTailIn),
                isMedia && styles.bubbleMedia,
              ]}
            >
              {firstOfRun ? <View style={outbound ? styles.tailOut : styles.tailIn} /> : null}
              {isImage ? <Image source={{ uri: item.media_url as string }} style={styles.mediaImage} resizeMode="cover" /> : null}
              {isMedia && !isImage ? (
                <Pressable style={styles.docRow} onPress={() => Linking.openURL(item.media_url as string).catch(() => {})}>
                  <View style={styles.docIcon}>
                    <Ionicons name={item.message_type === "audio" ? "musical-notes" : item.message_type === "video" ? "videocam" : "document-text"} size={20} color="#ffffff" />
                  </View>
                  <Text style={styles.docText} numberOfLines={1}>{caption || (item.message_type === "audio" ? "Voice message" : item.message_type === "video" ? "Video" : "Document")}</Text>
                </Pressable>
              ) : null}
              {text ? (
                // The invisible tail keeps room on the last line for the time, which sits in the bubble's corner.
                <Text style={[styles.messageText, isImage && styles.captionText]}>
                  {text}
                  <Text style={styles.metaSpacer}>{outbound ? "\u00A0".repeat(22) : "\u00A0".repeat(15)}</Text>
                </Text>
              ) : null}
              {text || onImage ? <View style={[styles.metaCorner, onImage && styles.metaCornerImage]}>{meta}</View> : meta}
            </View>
          </React.Fragment>
        );
      })}
    </>
  );
});

// Memoized: typing in search or a background inbox refresh redraws only the rows whose own data changed.
const ConversationRow = React.memo(function ConversationRow({ lead, conversation, active, onOpen, onDelete }: {
  lead: LeadListItem; conversation?: InboxConversation; active: boolean; onOpen: (id: string) => void;
  onDelete: React.MutableRefObject<(lead: LeadListItem) => void>;
}) {
  const unread = (conversation?.unread_count || 0) > 0;
  const hasChat = !!conversation?.message;
  return (
    <Pressable
      style={({ pressed }) => [styles.conversationRow, (active || pressed) && styles.conversationRowActive]}
      onPress={() => onOpen(lead.id)}
      // Like WhatsApp, a long press on a chat is how it is deleted.
      onLongPress={hasChat ? () => onDelete.current(lead) : undefined}
      delayLongPress={350}
      accessibilityRole="button"
      accessibilityLabel={`${lead.name}${unread ? `, ${conversation?.unread_count} unread` : ""}`}
      accessibilityActions={hasChat ? [{ name: "delete", label: "Delete chat" }] : undefined}
      onAccessibilityAction={(event) => { if (event.nativeEvent.actionName === "delete") onDelete.current(lead); }}
    >
      <View style={[styles.avatar, { backgroundColor: avatarColor(lead.id) }]}><Text style={styles.avatarText}>{initials(lead.name)}</Text></View>
      <View style={styles.rowBody}>
        <View style={styles.rowTop}>
          <Text style={[styles.leadName, unread && styles.leadNameUnread]} numberOfLines={1}>{lead.name}</Text>
          <Text style={[styles.timeText, unread && styles.timeTextUnread]}>{listTime(conversation?.sent_at)}</Text>
        </View>
        <View style={styles.rowBottom}>
          <Text style={[styles.previewText, !hasChat && styles.previewEmpty]} numberOfLines={1}>{previewFor(lead, conversation)}</Text>
          {unread ? <View style={styles.unreadBadge}><Text style={styles.unreadText}>{conversation?.unread_count}</Text></View> : null}
        </View>
      </View>
    </Pressable>
  );
});

export default function WhatsAppScreen() {
  // Polling pauses while another screen is on top (and resumes when this one is shown again).
  const isFocused = useIsFocused();
  const focusedRef = useRef(isFocused);
  focusedRef.current = isFocused;
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  // Set when opened from a lead's details screen: go straight into that lead's conversation.
  const { leadId: openLeadId, openAt, name: openLeadName, phone: openLeadPhone } = useLocalSearchParams<{ leadId?: string; openAt?: string; name?: string; phone?: string }>();
  const [pinnedLead, setPinnedLead] = useState<LeadListItem | null>(null);
  const [tab, setTab] = useState<Tab>("chats");
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [savedSearch, setSavedSearch] = useState("");
  // "Send to which customer?": the saved reply waiting for someone to send it to.
  const [pickTemplate, setPickTemplate] = useState<MessageTemplate | null>(null);
  const [pickSearch, setPickSearch] = useState("");
  // The green "new chat" button's customer picker (same screen as choosing who gets a saved reply).
  const [newChatOpen, setNewChatOpen] = useState(false);
  // The round "jump to newest" button, shown once the person has scrolled well up a chat.
  const [showJump, setShowJump] = useState(false);
  const showJumpRef = useRef(false);
  const [templateSheetOpen, setTemplateSheetOpen] = useState(false);
  const [templateSheetSearch, setTemplateSheetSearch] = useState("");
  const [savedCategory, setSavedCategory] = useState("all");
  const [leads, setLeads] = useState<LeadListItem[]>([]);
  const [templates, setTemplates] = useState<MessageTemplate[]>([]);
  const [sendableTemplates, setSendableTemplates] = useState<SendableWhatsAppTemplate[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [starredIds, setStarredIds] = useState<Set<string>>(new Set());
  const [inbox, setInbox] = useState<Record<string, InboxConversation>>({});
  const [messages, setMessages] = useState<WhatsAppMessage[]>([]);
  const [messagesLoaded, setMessagesLoaded] = useState(false);
  const [sending, setSending] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [contactInfoOpen, setContactInfoOpen] = useState(false);
  const [templateLeadId, setTemplateLeadId] = useState("");
  const [sendingTemplateId, setSendingTemplateId] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [inboxFailed, setInboxFailed] = useState(false);
  const chatScrollRef = useRef<ScrollView>(null);

  // Android doesn't shrink the in-page chat overlay for the keyboard, so lift the composer by hand. The overlay reaches
  // the bottom of the display, behind the navigation bar, while the keyboard event's height stops above that bar - so
  // measure from the keyboard's top edge to the bottom of the display, or the composer ends up one nav bar too low.
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  useEffect(() => {
    if (Platform.OS !== "android") return undefined;
    const show = Keyboard.addListener("keyboardDidShow", ({ endCoordinates }) => {
      const toDisplayBottom = Dimensions.get("screen").height - endCoordinates.screenY;
      // Never trust a wildly larger number than the keyboard itself (a nav bar is well under 120).
      setKeyboardHeight(toDisplayBottom > endCoordinates.height && toDisplayBottom - endCoordinates.height < 120 ? toDisplayBottom : endCoordinates.height);
    });
    const hide = Keyboard.addListener("keyboardDidHide", () => setKeyboardHeight(0));
    return () => { show.remove(); hide.remove(); };
  }, []);
  useEffect(() => {
    if (keyboardHeight) requestAnimationFrame(() => chatScrollRef.current?.scrollToEnd({ animated: false }));
  }, [keyboardHeight]);

  // iPhone: the chat is an overlay inside a tab screen, so KeyboardAvoidingView misjudged how far to lift it (message box cut off
  // or floating). The lift is measured here instead: how far the overlay's bottom edge reaches below the keyboard's top edge.
  // The list also jumps to the newest message when the keyboard opens, and the composer drops the home-indicator padding while
  // the keyboard covers that area.
  const overlayRef = useRef<View>(null);
  const [iosKeyboardPad, setIosKeyboardPad] = useState(0);
  useEffect(() => {
    if (Platform.OS !== "ios") return undefined;
    const show = Keyboard.addListener("keyboardWillShow", (event) => {
      overlayRef.current?.measureInWindow((_x, y, _w, height) => {
        const pad = Math.max(0, y + height - event.endCoordinates.screenY);
        LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
        setIosKeyboardPad(pad);
      });
    });
    const shown = Keyboard.addListener("keyboardDidShow", () => chatScrollRef.current?.scrollToEnd({ animated: true }));
    const hide = Keyboard.addListener("keyboardWillHide", () => {
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
      setIosKeyboardPad(0);
    });
    return () => { show.remove(); shown.remove(); hide.remove(); };
  }, []);

  async function load() {
    setError("");
    // Paint the last known list straight away, then refresh it from the server.
    AsyncStorage.getItem(INBOX_CACHE_KEY).then((raw) => {
      if (!raw) return;
      try {
        const cached = JSON.parse(raw) as { leads: LeadListItem[]; inbox: Record<string, InboxConversation> };
        setLeads((current) => current.length ? current : cached.leads);
        setInbox((current) => Object.keys(current).length ? current : cached.inbox);
        setLoading(false);
      } catch {
        // Ignore a corrupt cache.
      }
    }).catch(() => {});
    try {
      const [leadPage, conversations] = await Promise.all([
        fetchLeads({ limit: 80 }),
        fetchInbox().catch(() => null),
      ]);
      setLeads(leadPage.leads);
      if (conversations) {
        const indexed = indexInbox(conversations);
        setInbox(indexed);
        setInboxFailed(false);
        AsyncStorage.setItem(INBOX_CACHE_KEY, JSON.stringify({ leads: leadPage.leads, inbox: indexed })).catch(() => {});
      } else {
        // Don't treat a failed fetch as "no chats": keep the last known conversations and say so.
        setInboxFailed(true);
      }
    } catch {
      setLeads((current) => { if (!current.length) setError("Could not load WhatsApp inbox."); return current; });
    } finally {
      setLoading(false);
    }
    // Templates aren't needed to show the list, so they load in the background.
    fetchTemplates().then((saved) => setTemplates(saved.filter((item) => item.channel === "whatsapp"))).catch(() => {});
    fetchSendableWhatsAppTemplates().then(setSendableTemplates).catch(() => {});
  }

  useEffect(() => { load(); }, []);

  // Open the requested lead's chat right away - without waiting for the inbox list - every time Chat is tapped.
  // `openAt` changes on each tap, so opening the same lead again works too.
  useEffect(() => {
    if (!openLeadId) return;
    let cancelled = false;
    setTab("chats");
    setSelectedId(openLeadId);
    // The caller already knows the lead's name and phone, so show the chat at once instead of letting the inbox list
    // flash while the full details load. The fetch below replaces this with the complete lead.
    if (openLeadName && openLeadPhone) {
      setPinnedLead((current) => current?.id === openLeadId ? current : { id: openLeadId, name: openLeadName, phone: openLeadPhone, created_at: new Date().toISOString() });
    }
    fetchLeadDetails(openLeadId)
      .then(({ lead }) => { if (!cancelled) setPinnedLead(lead); })
      .catch(() => {
        if (cancelled) return;
        setSelectedId("");
        Alert.alert("Couldn't open chat", "Could not load this lead's conversation.");
      });
    return () => { cancelled = true; };
  }, [openLeadId, openAt]);
  useEffect(() => { setContactInfoOpen(false); }, [selectedId]);
  // Picking a template targets one lead. Leaving that flow must forget the lead, or a later visit to Saved replies
  // would send a template straight to someone the person is no longer looking at.
  useEffect(() => { if (tab === "chats") setTemplateLeadId(""); }, [tab]);

  // The open chat is an in-page overlay (a Modal stops short of the bottom edge on some phones), so hide the tab bar and own the back button.
  useEffect(() => {
    const tabs = navigation.getParent();
    tabs?.setOptions({ tabBarStyle: selectedId ? { display: "none" } : tabBarStyleFor(insets.bottom) });
    return () => { tabs?.setOptions({ tabBarStyle: tabBarStyleFor(insets.bottom) }); };
  }, [!!selectedId, navigation, insets.bottom]);

  useEffect(() => {
    if (!selectedId) return undefined;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => { closeChat(); return true; });
    return () => sub.remove();
  }, [selectedId, openLeadId]);

  // Opening a chat from the list slides it in from the right and going back slides it out, like WhatsApp. A chat opened
  // from a lead's details doesn't slide: the screen itself is already animating in. Off with "Reduce motion".
  const reduceMotion = useReduceMotion();
  const { width: screenWidth } = useWindowDimensions();
  const slide = useSharedValue(1);
  const closing = useRef(false);
  const slideStyle = useAnimatedStyle(() => ({ transform: [{ translateX: (1 - slide.value) * screenWidth }] }));
  // Back at rest once the chat is hidden (set after that render, so the closed chat never flashes back in).
  useEffect(() => { if (!selectedId) slide.value = 1; }, [selectedId]);

  function openChat(id: string) {
    closing.current = false;
    if (!reduceMotion) {
      slide.value = withSequence(withTiming(0, { duration: 0 }), withTiming(1, { duration: CHAT_SLIDE_MS, easing: Easing.out(Easing.cubic) }));
    }
    setSelectedId(id);
  }
  const openChatRef = useRef(openChat);
  openChatRef.current = openChat;
  // Stable, so the memoized conversation rows don't all redraw on every render.
  const onOpenRow = useCallback((id: string) => openChatRef.current(id), []);

  // A chat opened from a lead's details goes back to that lead; one opened from the inbox goes back to the list.
  function closeChat() {
    if (openLeadId && selectedId === openLeadId && router.canGoBack()) { router.back(); return; }
    if (reduceMotion) { setSelectedId(""); return; }
    if (closing.current) return;
    closing.current = true;
    Keyboard.dismiss();
    slide.value = withTiming(0, { duration: CHAT_SLIDE_MS - 40, easing: Easing.in(Easing.cubic) });
    setTimeout(() => {
      if (!closing.current) return; // another chat was opened meanwhile
      closing.current = false;
      setSelectedId("");
    }, CHAT_SLIDE_MS - 40);
  }

  const inboxBusy = useRef(false);
  const chatBusy = useRef(false);
  // A chat refresh asked for while one was already loading; it runs once that one finishes.
  const chatAgain = useRef("");
  const activeChatId = useRef("");
  const pendingDraft = useRef("");
  // Ids of messages this phone just sent: a poll that started before the send must not make them vanish.
  const localSentIds = useRef(new Set<string>());

  async function refreshInbox() {
    if (inboxBusy.current) return;
    inboxBusy.current = true;
    try {
      setInbox(indexInbox(await fetchInbox()));
      setInboxFailed(false);
    } catch {
      // Keep showing what we have; the next poll will try again.
    } finally {
      inboxBusy.current = false;
    }
  }

  async function loadConversation(leadId: string) {
    if (chatBusy.current) return;
    chatBusy.current = true;
    try {
      const list = await fetchConversation(leadId, MAX_RENDERED_MESSAGES);
      conversationCache.set(leadId, list);
      // The person may have opened another chat while this one was loading - don't paint it over the new one.
      if (activeChatId.current !== leadId) return;
      // Keep messages still being sent so a poll doesn't make them vanish.
      setMessages((current) => {
        // Drop a pending copy once the server's list already contains that message, so it never shows twice.
        // A message sent while this poll was in flight is missing from `list` too, so it is kept until the server returns it.
        const pending = current.filter((item) => {
          if (list.some((saved) => saved.id === item.id)) { localSentIds.current.delete(item.id); return false; }
          if (localSentIds.current.has(item.id)) return true;
          return item.id.startsWith("pending-") && !list.some((saved) => (
            saved.direction === "outbound" && saved.message === item.message && new Date(saved.sent_at).getTime() >= new Date(item.sent_at).getTime() - 10000
          ));
        });
        if (!pending.length && sameMessages(current, list)) return current;
        return [...list, ...pending];
      });
    } catch {
      // Keep the current messages on a failed poll.
    } finally {
      chatBusy.current = false;
      if (activeChatId.current === leadId) setMessagesLoaded(true);
      if (chatAgain.current === leadId) {
        chatAgain.current = "";
        if (activeChatId.current === leadId) loadConversation(leadId);
      }
    }
  }

  // The open chat refreshes every 8s so customer replies show up without a manual refresh.
  // Polling stops while the app is in the background so it doesn't burn battery and data.
  useEffect(() => {
    activeChatId.current = selectedId;
    const cached = selectedId ? conversationCache.get(selectedId) : undefined;
    setMessages(cached ?? []);
    setMessagesLoaded(!!cached);
    // A half-typed message or open attach menu belongs to the previous chat and must not carry over to this one.
    // ...except a saved reply that was just written in for this chat.
    setMessage(pendingDraft.current);
    pendingDraft.current = "";
    setAttachOpen(false);
    setQuickOpen(false);
    chatBusy.current = false;
    chatAgain.current = "";
    if (!selectedId) return undefined;
    loadConversation(selectedId);
    const markRead = () => markConversationsRead([selectedId])
      .then(() => setInbox((current) => current[selectedId] ? { ...current, [selectedId]: { ...current[selectedId], unread_count: 0 } } : current))
      .catch(() => {});
    markRead();
    const timer = setInterval(() => { if (AppState.currentState === "active" && focusedRef.current) loadConversation(selectedId); }, 8000);
    // Customer messages that arrived while the chat was open were read here, so mark them read when leaving too.
    return () => { clearInterval(timer); markRead(); };
  }, [selectedId]);

  // The reply window counts down by the clock; re-render now and then so the composer locks when it closes.
  const [, setClockTick] = useState(0);
  useEffect(() => {
    if (!selectedId) return undefined;
    const timer = setInterval(() => setClockTick((tick) => tick + 1), 30000);
    return () => clearInterval(timer);
  }, [selectedId]);

  useEffect(() => {
    if (selectedId) return undefined;
    const timer = setInterval(() => { if (AppState.currentState === "active" && focusedRef.current) refreshInbox(); }, 20000);
    return () => clearInterval(timer);
  }, [selectedId]);

  // Like WhatsApp: follow new messages only while the person is at the bottom. Someone scrolled up reading older
  // messages stays where they are when a reply comes in. Content size (not the message count) drives it, so a photo
  // that finishes loading still keeps the newest message in view. The first jump of each chat is instant.
  const nearBottom = useRef(true);
  const firstScroll = useRef(true);
  useEffect(() => {
    nearBottom.current = true;
    firstScroll.current = true;
    showJumpRef.current = false;
    setShowJump(false);
  }, [selectedId]);
  function onChatScroll({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) {
    const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
    const fromBottom = contentSize.height - contentOffset.y - layoutMeasurement.height;
    nearBottom.current = fromBottom < 120;
    // Only re-render when the button actually appears or goes away, not on every scroll event.
    const far = fromBottom > 400;
    if (far !== showJumpRef.current) { showJumpRef.current = far; setShowJump(far); }
  }
  function jumpToNewest() {
    nearBottom.current = true;
    chatScrollRef.current?.scrollToEnd({ animated: true });
  }
  function onChatContentSize(_width: number, height: number) {
    if (!nearBottom.current || !height) return;
    chatScrollRef.current?.scrollToEnd({ animated: !firstScroll.current });
    if (messagesLoaded) firstScroll.current = false;
  }

  // A customer's reply that arrives as a push refreshes the open chat (and the list) now, not on the next poll.
  const incomingRef = useRef<(leadId?: string) => void>(() => {});
  incomingRef.current = (leadId) => {
    const open = activeChatId.current;
    if (open && (!leadId || leadId === open)) {
      // A poll already in flight may have started before this message existed: load once more after it.
      if (chatBusy.current) chatAgain.current = open;
      else loadConversation(open);
    }
    refreshInbox();
  };
  useEffect(() => onIncomingMessage((leadId) => incomingRef.current(leadId)), []);

  // The lead list only holds the newest 80 leads; a customer who messaged from an older lead still has a chat and must show up.
  const allLeads = useMemo(() => {
    const known = new Set(leads.map((lead) => lead.id));
    const extra: LeadListItem[] = Object.values(inbox)
      .filter((item) => !known.has(item.lead_id) && item.lead_name)
      .map((item) => ({ id: item.lead_id, name: item.lead_name, phone: item.lead_phone, created_at: item.sent_at || new Date(0).toISOString() }));
    return extra.length ? [...leads, ...extra] : leads;
  }, [leads, inbox]);

  const filteredLeads = useMemo(() => {
    const text = search.trim().toLowerCase();
    return allLeads
      .filter((lead) => {
        if (filter === "unread" && !(inbox[lead.id]?.unread_count > 0)) return false;
        if (filter === "starred" && !starredIds.has(lead.id)) return false;
        if (!text) return true;
        return [lead.name, lead.phone, lead.stage, lead.source].some((value) => String(value || "").toLowerCase().includes(text));
      })
      // Newest conversation first, leads with no chat yet at the bottom.
      .sort((a, b) => new Date(inbox[b.id]?.sent_at || 0).getTime() - new Date(inbox[a.id]?.sent_at || 0).getTime());
  }, [filter, inbox, allLeads, search, starredIds]);

  const selected = selectedId ? (pinnedLead?.id === selectedId ? pinnedLead : undefined) ?? allLeads.find((lead) => lead.id === selectedId) : undefined;
  const selectedConversation = selectedId ? inbox[selectedId] : undefined;
  const templateLead = templateLeadId ? allLeads.find((lead) => lead.id === templateLeadId) : undefined;
  function categoryLabel(value?: string) {
    return (value || "general").replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
  }
  const savedCategories = [{ key: "all", label: "All" }, ...Array.from(new Set(templates.map((item) => (item.category || "general").toLowerCase()))).map((key) => ({ key, label: categoryLabel(key) }))];
  const visibleSaved = templates.filter((item) => {
    if (savedCategory !== "all" && (item.category || "general").toLowerCase() !== savedCategory) return false;
    const text = savedSearch.trim().toLowerCase();
    return !text || item.name.toLowerCase().includes(text) || item.message.toLowerCase().includes(text);
  });
  const totalUnread = Object.values(inbox).filter((item) => item.unread_count > 0).length;
  const windowLeft = replyWindowLeftMs(messages);
  // Until the messages load, fall back to the lead's own flags so the composer doesn't flash locked.
  const canReply = messagesLoaded ? windowLeft > 0
    : selected?.is_24h_window_active !== undefined ? !!selected.is_24h_window_active : !!selected?.last_incoming_message;
  const manualMode = !!selectedConversation?.ai_paused;
  const composerEnabled = !!selected && canReply;
  // Until the messages (or the lead's own window flags) are known, don't claim the chat is locked.
  const windowKnown = messagesLoaded || selected?.is_24h_window_active !== undefined || selected?.last_incoming_message !== undefined;

  function toggleStar(id: string) {
    setStarredIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const deleteChatRef = useRef<(lead: LeadListItem) => void>(() => {});
  deleteChatRef.current = (lead) => confirmDeleteChat(lead);
  function confirmDeleteChat(lead: LeadListItem) {
    Alert.alert("Delete chat?", `Delete the whole conversation with ${lead.name}? This can't be undone.`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          try {
            await deleteConversation(lead.id);
            conversationCache.delete(lead.id);
            setInbox((current) => {
              const { [lead.id]: _removed, ...rest } = current;
              return rest;
            });
            if (selectedId === lead.id) setSelectedId("");
            refreshInbox();
          } catch {
            Alert.alert("Couldn't delete", "Could not delete this chat. Please try again.");
          }
        },
      },
    ]);
  }

  async function toggleTakeOver(id: string) {
    const paused = !inbox[id]?.ai_paused;
    setInbox((current) => ({ ...current, [id]: { ...(current[id] || { lead_id: id, lead_name: "", lead_phone: "", message: null, sent_at: null, unread_count: 0 }), ai_paused: paused } }));
    try {
      await setConversationAiPaused(id, paused);
    } catch {
      setInbox((current) => current[id] ? { ...current, [id]: { ...current[id], ai_paused: !paused } } : current);
      Alert.alert("Couldn't update", "Could not change take-over. Please try again.");
    }
  }

  function templateTextFor(template: MessageTemplate, lead: LeadListItem) {
    // Accept both {{name}} (what the Templates screen documents) and {name}.
    const fill = (text: string, key: string, value?: string) => (
      value ? text.replace(new RegExp(String.raw`\{\{\s*${key}\s*\}\}|\{\s*${key}\s*\}`, "gi"), () => value) : text
    );
    let text = fill(template.message, "name", lead.name);
    text = fill(text, "phone", lead.phone);
    text = fill(text, "email", lead.email);
    return fill(text, "source", lead.source);
  }

  function addSentMessage(leadId: string, sent: WhatsAppMessage) {
    localSentIds.current.add(sent.id);
    if (leadId === selectedId) setMessages((current) => [...current, sent]);
    refreshInbox();
  }

  function openTemplates() {
    if (selected) setTemplateLeadId(selected.id);
    setContactInfoOpen(false);
    setSelectedId("");
    setTab("saved");
  }

  function templateParamsFor(template: SendableWhatsAppTemplate, lead: LeadListItem) {
    return Array.from({ length: template.variable_count }, (_, index) => {
      if (index === 0) return lead.name.trim().split(/\s+/)[0] || lead.name;
      return "";
    });
  }

  function previewSendableTemplate(template: SendableWhatsAppTemplate, lead: LeadListItem) {
    const params = templateParamsFor(template, lead);
    return template.body_text.replace(/\{\{(\d+)\}\}/g, (match, value) => params[Number(value) - 1] || match);
  }

  async function useSendableTemplate(template: SendableWhatsAppTemplate) {
    const templateLead = templateLeadId ? allLeads.find((lead) => lead.id === templateLeadId) : selected;
    if (!templateLead || template.unsupported) return;
    // Only the first variable (the lead's name) can be filled automatically; Meta rejects a blank value.
    if (template.variable_count > 1) {
      Alert.alert("Can't send this template here", `It has ${template.variable_count} variables and only the first can be filled in automatically. Send it from the web app instead.`);
      return;
    }
    setSendingTemplateId(`${template.name}:${template.language}`);
    try {
      const result = await sendWhatsAppTemplate(templateLead.id, {
        template_name: template.name,
        language_code: template.language,
        template_params: templateParamsFor(template, templateLead),
        body_text: template.body_text,
      });
      addSentMessage(templateLead.id, result.message);
      setTemplateLeadId("");
      setTemplateSheetOpen(false);
      setSelectedId(templateLead.id);
      setTab("chats");
      if (result.delivery?.success === false) {
        Alert.alert("Message not delivered", result.delivery.error || "WhatsApp rejected this template.");
        notifyMessageFailed(templateLead, result.delivery.error).catch(() => {});
      } else {
        notifyMessageSent(templateLead).catch(() => {});
      }
    } catch {
      notifyMessageFailed(templateLead, "Could not send this template.").catch(() => {});
      Alert.alert("Template not sent", "Could not send this template. Please check WhatsApp integration and try again.");
    } finally {
      setSendingTemplateId("");
    }
  }

  async function useTemplate(template: MessageTemplate) {
    const templateLead = templateLeadId ? allLeads.find((lead) => lead.id === templateLeadId) : undefined;
    if (templateLead) {
      const body = templateTextFor(template, templateLead);
      setSendingTemplateId(template.id);
      try {
        const result = await sendWhatsAppMessage(templateLead.id, body);
        addSentMessage(templateLead.id, result.message);
        setTemplateLeadId("");
        setSelectedId(templateLead.id);
        setTab("chats");
        if (result.delivery?.success === false) {
          Alert.alert("Message not delivered", result.delivery.error || "WhatsApp rejected this message.");
          notifyMessageFailed(templateLead, result.delivery.error).catch(() => {});
        } else {
          notifyMessageSent(templateLead).catch(() => {});
        }
      } catch {
        notifyMessageFailed(templateLead, "This saved reply could not be sent.").catch(() => {});
        Alert.alert("Template not sent", "This saved reply could not be sent directly. Use an approved WhatsApp template to start a locked conversation.");
      } finally {
        setSendingTemplateId("");
      }
      return;
    }
    setPickSearch("");
    setPickTemplate(template);
  }

  // Customer chosen for a saved reply: open their chat with the reply written in (still to be sent by hand).
  function chooseCustomerForReply(lead: LeadListItem) {
    if (!pickTemplate) return;
    const text = templateTextFor(pickTemplate, lead);
    setPickTemplate(null);
    setTab("chats");
    setSelectedId(lead.id);
    // The chat-changed effect clears the composer, so hand the text over after that reset.
    pendingDraft.current = text;
    setMessage(text);
  }

  // Pick a photo, video or file, upload it to the lead and send it on WhatsApp (same flow as the web inbox).
  async function sendMedia(requested: "image" | "video" | "document" | "media") {
    setAttachOpen(false);
    if (!selected || sending) return;
    if (!canReply) {
      Alert.alert("Send a template first", "The 24-hour reply window is closed. Send an approved template and reply after they respond.");
      return;
    }
    let picked: DocumentPicker.DocumentPickerAsset | undefined;
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: requested === "media" ? ["image/*", "video/*"] : requested === "image" ? "image/*" : requested === "video" ? "video/*" : "*/*",
        copyToCacheDirectory: true, multiple: false,
      });
      if (result.canceled || !result.assets?.length) return;
      picked = result.assets[0];
    } catch {
      Alert.alert("Couldn't open files", "Please try again.");
      return;
    }
    if (picked.size && picked.size > MAX_ATTACHMENT_BYTES) {
      Alert.alert("File too large", "Files can be up to 5 MB.");
      return;
    }
    const kind: "image" | "video" | "document" = requested !== "media" ? requested : picked.mimeType?.startsWith("video") ? "video" : "image";
    const leadId = selected.id;
    const pendingId = `pending-${Date.now()}-${pendingSeq++}`;
    const pending: WhatsAppMessage = {
      id: pendingId, direction: "outbound", message: picked.name, sent_at: new Date().toISOString(), status: "sending",
      message_type: kind, media_url: picked.uri,
    };
    nearBottom.current = true;
    setMessages((current) => [...current, pending]);
    setSending(true);
    try {
      const uploaded = await uploadLeadAttachment(leadId, { uri: picked.uri, name: picked.name, mimeType: picked.mimeType });
      const result = await sendWhatsAppAttachment(leadId, uploaded.id);
      localSentIds.current.add(result.message.id);
      setMessages((current) => current.map((item) => (item.id === pendingId ? result.message : item)));
      refreshInbox();
      loadConversation(leadId);
      if (result.delivery?.success === false) {
        Alert.alert("File not delivered", result.delivery.error || "WhatsApp rejected this file.");
        notifyMessageFailed(selected, result.delivery.error).catch(() => {});
      } else notifyMessageSent(selected).catch(() => {});
    } catch (sendError) {
      setMessages((current) => current.filter((item) => item.id !== pendingId));
      const detail = (sendError as { response?: { data?: { error?: string } } })?.response?.data?.error;
      notifyMessageFailed(selected, detail || "Could not send this file.").catch(() => {});
      Alert.alert("File not sent", detail || "Could not send this file. Please try again.");
    } finally {
      setSending(false);
    }
  }

  // Text sends don't wait for each other (like WhatsApp, several can be on their way at once); only uploads block.
  async function sendMessage() {
    if (!selected) return;
    if (!canReply) {
      Alert.alert("Send a template first", "The 24-hour reply window is closed. Send an approved template and reply after they respond.");
      return;
    }
    const body = message.trim();
    if (!body) {
      Alert.alert("Add message", "Type a message or choose a saved reply.");
      return;
    }
    // Show the message in the chat right away; swap in the saved one once the server confirms.
    const leadId = selected.id;
    const pendingId = `pending-${Date.now()}-${pendingSeq++}`;
    const pending: WhatsAppMessage = { id: pendingId, direction: "outbound", message: body, sent_at: new Date().toISOString(), status: "sending" };
    // Your own message always scrolls into view, even if you had scrolled up.
    nearBottom.current = true;
    setMessages((current) => [...current, pending]);
    setMessage("");
    try {
      const result = await sendWhatsAppMessage(leadId, body);
      localSentIds.current.add(result.message.id);
      setMessages((current) => current.map((item) => (item.id === pendingId ? result.message : item)));
      refreshInbox();
      loadConversation(leadId);
      if (result.delivery?.success === false) {
        Alert.alert("Message not delivered", result.delivery.error || "WhatsApp rejected this message.");
        notifyMessageFailed(selected, result.delivery.error).catch(() => {});
      } else {
        notifyMessageSent(selected).catch(() => {});
      }
    } catch {
      notifyMessageFailed(selected, "Could not send this message.").catch(() => {});
      setMessages((current) => current.filter((item) => item.id !== pendingId));
      // Only give the text back if the same chat is still open, and only into an empty box: it must not land in someone
      // else's composer or wipe out what the person has typed since.
      if (activeChatId.current === leadId) setMessage((current) => current.trim() ? current : body);
      Alert.alert("Message not sent", "Could not send this message. Please try again.");
    }
  }

  // Android's back button closes the customer picker first, like any WhatsApp sub-screen.
  const pickerOpen = !!pickTemplate || newChatOpen;
  useEffect(() => {
    if (!pickerOpen) return undefined;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => { setPickTemplate(null); setNewChatOpen(false); return true; });
    return () => sub.remove();
  }, [pickerOpen]);

  function openNewChat() {
    setPickSearch("");
    setPickTemplate(null);
    setNewChatOpen(true);
  }

  function choosePickedLead(lead: LeadListItem) {
    if (newChatOpen) {
      setNewChatOpen(false);
      setTab("chats");
      openChat(lead.id);
      return;
    }
    chooseCustomerForReply(lead);
  }

  const replyBlocked = !composerEnabled || !message.trim();
  // The app's tab bar floats over the bottom of this screen (see tabBarStyleFor), so the "new chat" button sits above
  // it, and the list leaves room for both under its last chat.
  const tabBarHeight = 64 + Math.max(insets.bottom, 8);
  const fabBottom = tabBarHeight + 16;

  return (
    <View style={styles.screen}>
      <View style={[styles.header, { paddingTop: insets.top + 6 }]}>
        <Pressable onPress={() => router.back()} hitSlop={10} style={styles.headerButton} accessibilityRole="button" accessibilityLabel="Back">
          <Ionicons name="arrow-back" size={24} color={UI.ink} />
        </Pressable>
        <Text style={styles.headerTitle}>WhatsApp</Text>
        <View style={{ flex: 1 }} />
        <Pressable onPress={load} hitSlop={10} style={styles.headerButton} accessibilityRole="button" accessibilityLabel="Refresh">
          <Ionicons name="refresh" size={22} color={UI.ink} />
        </Pressable>
      </View>

      <View style={styles.tabBar}>
        <Pressable style={[styles.tab, tab === "chats" && styles.tabActive]} onPress={() => setTab("chats")} accessibilityRole="tab" accessibilityState={{ selected: tab === "chats" }}>
          <Text style={[styles.tabText, tab === "chats" && styles.tabTextActive]}>Chats</Text>
          {totalUnread ? <View style={styles.tabBadge}><Text style={styles.tabBadgeText}>{totalUnread}</Text></View> : null}
        </Pressable>
        <Pressable style={[styles.tab, tab === "saved" && styles.tabActive]} onPress={() => setTab("saved")} accessibilityRole="tab" accessibilityState={{ selected: tab === "saved" }}>
          <Text style={[styles.tabText, tab === "saved" && styles.tabTextActive]}>Saved replies</Text>
        </Pressable>
      </View>

      {loading ? (
        <View style={styles.state}><ActivityIndicator size="large" color={UI.teal} /></View>
      ) : error ? (
        <View style={styles.state}>
          <Text style={styles.errorText}>{error}</Text>
          <Pressable style={styles.retryButton} onPress={load}><Text style={styles.retryText}>Try again</Text></Pressable>
        </View>
      ) : tab === "saved" ? (
        <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 100 }]} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
          {templateLeadId && sendableTemplates.length ? (
            <Text style={styles.pickingHint}>Choose a template to send to {templateLead?.name || "this lead"}.</Text>
          ) : (
            <>
              <Searchbar value={savedSearch} onChangeText={setSavedSearch} placeholder="Search saved replies" elevation={0} inputStyle={styles.searchInput} style={styles.searchBox} iconColor={UI.sub} placeholderTextColor={UI.muted} />
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.categoryScroll} contentContainerStyle={styles.filterRow}>
                {savedCategories.map((item) => {
                  const active = savedCategory === item.key;
                  return (
                    <Pressable key={item.key} style={[styles.filterChip, active && styles.filterChipActive]} onPress={() => setSavedCategory(item.key)} accessibilityRole="button" accessibilityState={{ selected: active }}>
                      <Text style={[styles.filterText, active && styles.filterTextActive]}>{item.label}</Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </>
          )}
          {templateLeadId && sendableTemplates.length ? sendableTemplates.map((template) => {
            const key = `${template.name}:${template.language}`;
            return (
              <Pressable
                key={key}
                style={[styles.replyCard, (sendingTemplateId === key || template.unsupported) && styles.replyCardDisabled]}
                onPress={() => useSendableTemplate(template)}
                disabled={!!sendingTemplateId || !!template.unsupported}
              >
                <View style={styles.replyTop}>
                  <Text style={styles.replyName} numberOfLines={1}>{template.name}</Text>
                  <View style={styles.replyPill}><Text style={styles.replyPillText}>{template.language}</Text></View>
                </View>
                <View style={styles.replyBubble}><Text style={styles.replyMessage} numberOfLines={3}>{templateLead ? previewSendableTemplate(template, templateLead) : template.body_text}</Text></View>
                {template.unsupported ? <Text style={styles.replyWarning}>{template.unsupported}</Text> : null}
                <Text style={styles.replySend}>{sendingTemplateId === key ? "Sending..." : "Send"}</Text>
              </Pressable>
            );
          }) : visibleSaved.length ? visibleSaved.map((template) => (
            <Pressable key={template.id} style={[styles.replyCard, sendingTemplateId === template.id && styles.replyCardDisabled]} onPress={() => useTemplate(template)} disabled={!!sendingTemplateId}>
              <View style={styles.replyTop}>
                <Text style={styles.replyName} numberOfLines={1}>{template.name}</Text>
                {template.category ? <View style={styles.replyPill}><Text style={styles.replyPillText}>{categoryLabel(template.category)}</Text></View> : null}
              </View>
              <View style={styles.replyBubble}><Text style={styles.replyMessage} numberOfLines={3}>{template.message}</Text></View>
              <Text style={styles.replySend}>{sendingTemplateId === template.id ? "Sending..." : "Send to a customer"}</Text>
            </Pressable>
          )) : (
            <View style={styles.emptyCard}>
              <Ionicons name="chatbubbles-outline" size={30} color={UI.muted} />
              <Text style={styles.emptyTitle}>{templates.length ? "No saved replies match" : "No saved replies yet"}</Text>
              <Text style={styles.emptyText}>{templates.length ? "Try another search or category." : "Create WhatsApp templates from Templates or WhatsApp Templates."}</Text>
            </View>
          )}
        </ScrollView>
      ) : (
        <View style={{ flex: 1 }}>
          <ScrollView contentContainerStyle={{ paddingBottom: fabBottom + 72 }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <View style={styles.listTop}>
              <Searchbar value={search} onChangeText={setSearch} placeholder="Search" elevation={0} inputStyle={styles.searchInput} style={styles.searchBox} iconColor={UI.sub} placeholderTextColor={UI.muted} />
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow} keyboardShouldPersistTaps="handled">
                {FILTERS.map((item) => {
                  const active = filter === item.key;
                  const count = item.key === "unread" ? totalUnread : item.key === "starred" ? starredIds.size : 0;
                  return (
                    <Pressable key={item.key} style={[styles.filterChip, active && styles.filterChipActive]} onPress={() => setFilter(item.key)} accessibilityRole="button" accessibilityState={{ selected: active }}>
                      <Text style={[styles.filterText, active && styles.filterTextActive]}>{item.label}{count ? ` ${count}` : ""}</Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
              {inboxFailed ? (
                <Pressable onPress={load} style={styles.inboxWarning}>
                  <Ionicons name="cloud-offline-outline" size={16} color={colors.danger} />
                  <Text style={styles.inboxWarningText}>Couldn't load your chats. Tap to retry.</Text>
                </Pressable>
              ) : null}
            </View>

            {filteredLeads.length ? filteredLeads.map((lead) => (
              <ConversationRow key={lead.id} lead={lead} conversation={inbox[lead.id]} active={selected?.id === lead.id} onOpen={onOpenRow} onDelete={deleteChatRef} />
            )) : (
              <Text style={[styles.emptyText, { marginTop: 40 }]}>No chats match this filter.</Text>
            )}
            {filteredLeads.length ? (
              <View style={styles.listFooter}>
                <Ionicons name="information-circle-outline" size={13} color={UI.muted} />
                <Text style={styles.listFooterText}>Long-press a chat to delete it</Text>
              </View>
            ) : null}
          </ScrollView>

          <Pressable style={[styles.fab, { bottom: fabBottom }]} onPress={openNewChat} accessibilityRole="button" accessibilityLabel="New chat">
            <Ionicons name="chatbox-ellipses" size={24} color="#ffffff" />
          </Pressable>
        </View>
      )}

      {pickerOpen ? (
        <View style={styles.pickOverlay}>
          <View style={[styles.pickHeader, { paddingTop: insets.top + 6 }]}>
            <Pressable onPress={() => { setPickTemplate(null); setNewChatOpen(false); }} hitSlop={10} style={styles.headerButton} accessibilityRole="button" accessibilityLabel="Back">
              <Ionicons name="arrow-back" size={24} color={UI.ink} />
            </Pressable>
            <View style={{ flex: 1 }}>
              <Text style={styles.pickTitle}>{newChatOpen ? "Select contact" : "Send to which customer?"}</Text>
              <Text style={styles.pickSubtitle}>{allLeads.length} contacts</Text>
            </View>
          </View>
          <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 24 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <View style={{ paddingHorizontal: 16 }}>
              {pickTemplate ? (
                <View style={styles.pickPreview}>
                  <Text style={styles.pickPreviewName}>{pickTemplate.name}</Text>
                  <Text style={styles.pickPreviewText}>{pickTemplate.message}</Text>
                </View>
              ) : null}
              <Searchbar value={pickSearch} onChangeText={setPickSearch} placeholder="Search name or number" elevation={0} inputStyle={styles.searchInput} style={styles.searchBox} iconColor={UI.sub} placeholderTextColor={UI.muted} />
              <Text style={styles.pickLabel}>Contacts on CurveLead</Text>
            </View>
            {allLeads.filter((lead) => {
              const text = pickSearch.trim().toLowerCase();
              return !text || lead.name.toLowerCase().includes(text) || String(lead.phone || "").toLowerCase().includes(text);
            }).slice(0, 60).map((lead) => (
              <Pressable key={lead.id} style={({ pressed }) => [styles.conversationRow, pressed && styles.conversationRowActive]} onPress={() => choosePickedLead(lead)} accessibilityRole="button">
                <View style={[styles.avatar, { backgroundColor: avatarColor(lead.id) }]}><Text style={styles.avatarText}>{initials(lead.name)}</Text></View>
                <View style={styles.rowBody}>
                  <Text style={styles.leadName} numberOfLines={1}>{lead.name}</Text>
                  <Text style={styles.previewText} numberOfLines={1}>{lead.phone}</Text>
                </View>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}

      <Modal visible={templateSheetOpen} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={() => setTemplateSheetOpen(false)}>
        <KeyboardSafe>
        <Pressable style={styles.sheetBackdrop} onPress={() => !sendingTemplateId && setTemplateSheetOpen(false)}>
          <Pressable style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 16) }]} onPress={() => {}}>
            <View style={styles.sheetGrabber} />
            <View style={styles.sheetHeader}>
              <Text style={styles.sheetTitle}>Send a template</Text>
              <Pressable onPress={() => setTemplateSheetOpen(false)} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close">
                <Ionicons name="close" size={24} color={UI.sub} />
              </Pressable>
            </View>
            <Searchbar value={templateSheetSearch} onChangeText={setTemplateSheetSearch} placeholder="Search templates" elevation={0} inputStyle={styles.searchInput} style={styles.searchBox} iconColor={UI.sub} placeholderTextColor={UI.muted} />
            <ScrollView style={styles.sheetList} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              {sendableTemplates.filter((template) => {
                const text = templateSheetSearch.trim().toLowerCase();
                return !text || template.name.toLowerCase().includes(text) || template.body_text.toLowerCase().includes(text);
              }).map((template) => {
                const key = `${template.name}:${template.language}`;
                const sending = sendingTemplateId === key;
                return (
                  <Pressable
                    key={key} disabled={!!sendingTemplateId || !!template.unsupported} onPress={() => useSendableTemplate(template)}
                    style={[styles.sheetCard, sending && { borderColor: UI.teal, borderWidth: 2 }, (!!template.unsupported) && styles.replyCardDisabled]}
                    accessibilityRole="button"
                  >
                    <View style={styles.replyTop}>
                      <Text style={styles.sheetCardName} numberOfLines={1}>{template.name}</Text>
                      {template.category ? <Text style={styles.sheetCardCategory}>{categoryLabel(template.category)}</Text> : null}
                    </View>
                    <View style={styles.replyBubble}><Text style={styles.replyMessage} numberOfLines={3}>{selected ? previewSendableTemplate(template, selected) : template.body_text}</Text></View>
                    {template.unsupported ? <Text style={styles.replyWarning}>{template.unsupported}</Text> : null}
                    {sending ? <Text style={styles.replySend}>Sending...</Text> : null}
                  </Pressable>
                );
              })}
              {!sendableTemplates.length ? <Text style={styles.emptyText}>No approved templates yet. Create them from WhatsApp Templates.</Text> : null}
            </ScrollView>
          </Pressable>
        </Pressable>
      </KeyboardSafe>
      </Modal>

      <View ref={overlayRef} collapsable={false} style={selected ? styles.chatOverlay : styles.chatHidden}>
        {selected ? (
          <Animated.View style={[styles.chatScreen, { paddingBottom: keyboardHeight || iosKeyboardPad }, slideStyle]}>
            <View style={[styles.chatHeader, { paddingTop: insets.top + 6 }]}>
              <Pressable onPress={closeChat} hitSlop={10} style={styles.chatBack} accessibilityRole="button" accessibilityLabel="Back">
                <Ionicons name="arrow-back" size={24} color={UI.ink} />
              </Pressable>
              <Pressable style={styles.chatWho} onPress={() => setContactInfoOpen((open) => !open)} accessibilityRole="button" accessibilityLabel="Contact info">
                <View style={[styles.chatAvatar, { backgroundColor: avatarColor(selected.id) }]}>
                  <Text style={styles.chatAvatarText}>{initials(selected.name)}</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.chatName} numberOfLines={1}>{selected.name}</Text>
                  <Text style={styles.chatMeta} numberOfLines={1}>{selected.phone}</Text>
                </View>
              </Pressable>
              <Pressable hitSlop={8} style={styles.headerIcon} onPress={() => toggleStar(selected.id)} accessibilityLabel={starredIds.has(selected.id) ? "Unstar chat" : "Star chat"}>
                <Ionicons name={starredIds.has(selected.id) ? "star" : "star-outline"} size={22} color={starredIds.has(selected.id) ? "#f5b400" : UI.ink} />
              </Pressable>
              <Pressable hitSlop={8} style={styles.headerIcon} onPress={() => setContactInfoOpen((open) => !open)} accessibilityLabel="Contact info">
                <Ionicons name="ellipsis-vertical" size={20} color={UI.ink} />
              </Pressable>
            </View>

            {contactInfoOpen ? (
              <View style={[styles.headerInfoPopover, { top: insets.top + 58 }]}>
                <View style={styles.infoRow}><Text style={styles.infoLabel}>Name</Text><Text style={styles.infoValue}>{selected.name}</Text></View>
                <View style={styles.infoRow}><Text style={styles.infoLabel}>Phone number</Text><Text style={styles.infoValue}>{selected.phone}</Text></View>
                <View style={styles.infoRow}><Text style={styles.infoLabel}>First message</Text><Text style={styles.infoValue}>{messages.length && messages.length < MAX_RENDERED_MESSAGES ? formatDate(messages[0].sent_at) : "-"}</Text></View>
                <View style={styles.infoRow}><Text style={styles.infoLabel}>Last message</Text><Text style={styles.infoValue}>{selectedConversation?.sent_at ? relativeTime(selectedConversation.sent_at) : "-"}</Text></View>
                <View style={styles.infoRow}><Text style={styles.infoLabel}>Total messages</Text><Text style={styles.infoValue}>{Math.max(messages.length, selected.total_messages || 0)}</Text></View>
                <View style={styles.infoRow}><Text style={styles.infoLabel}>Reply window</Text><Text style={styles.infoValue}>{windowLeft > 0 ? `Open - ${windowText(windowLeft)} left` : "Closed - template only"}</Text></View>
                <View style={styles.infoRow}><Text style={styles.infoLabel}>AI replies</Text><Text style={styles.infoStatus}>{manualMode ? "Paused" : "Active"}</Text></View>
              </View>
            ) : null}

            <View style={styles.chatArea}>
              <View style={styles.modeRow}>
                <Ionicons name={manualMode ? "person" : "sparkles"} size={13} color={UI.sub} />
                <Text style={styles.modePillText}>{manualMode ? "You took over this chat" : "AI is replying to this chat"}</Text>
                <Pressable onPress={() => toggleTakeOver(selected.id)} hitSlop={8} accessibilityRole="button" accessibilityLabel={manualMode ? "Resume AI replies" : "Take over from AI"}>
                  <Text style={styles.modeLink}>{manualMode ? "Resume AI" : "Take over"}</Text>
                </Pressable>
              </View>

              <ScrollView
                ref={chatScrollRef}
                style={styles.chatBody}
                contentContainerStyle={styles.chatContent}
                showsVerticalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag"
                onScroll={onChatScroll}
                scrollEventThrottle={100}
                onContentSizeChange={onChatContentSize}
              >
                <MessageList messages={messages} loaded={messagesLoaded} />
              </ScrollView>

              {showJump ? (
                <Pressable style={styles.jumpButton} onPress={jumpToNewest} accessibilityRole="button" accessibilityLabel="Scroll to newest message">
                  <Ionicons name="chevron-down" size={22} color={UI.sub} />
                </Pressable>
              ) : null}

              <View style={[styles.composer, { paddingBottom: keyboardHeight || iosKeyboardPad ? 8 : Math.max(insets.bottom, 8) }]}>
                {canReply && windowLeft > 0 && windowLeft < 4 * 3600000 ? (
                  <View style={styles.windowPill}><Text style={styles.windowText}>Reply window closes in {windowText(windowLeft)}</Text></View>
                ) : null}
                {!canReply && windowKnown ? (
                  <View style={styles.templatePrompt}>
                    <Ionicons name="lock-closed" size={14} color="#8a6d3b" />
                    <Text style={styles.templatePromptText}>
                      The 24-hour reply window is closed. Send an approved template to start chatting.
                    </Text>
                    <Pressable style={styles.templateButton} onPress={() => { setTemplateSheetSearch(""); setTemplateSheetOpen(true); }} accessibilityRole="button">
                      <Text style={styles.templateButtonText}>Template</Text>
                    </Pressable>
                  </View>
                ) : quickOpen && templates.length ? (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.quickReplies}>
                    {templates.map((template) => (
                      <Pressable key={template.id} style={styles.quickChip} onPress={() => { setMessage(templateTextFor(template, selected)); setQuickOpen(false); }}>
                        <Ionicons name="flash" size={13} color={UI.teal} />
                        <Text style={styles.quickChipText} numberOfLines={1}>{template.name}</Text>
                      </Pressable>
                    ))}
                  </ScrollView>
                ) : null}

                {attachOpen && composerEnabled ? (
                  <View style={styles.attachPopup}>
                    {([
                      { kind: "document", label: "Document", icon: "document-text", color: "#7f66ff" },
                      { kind: "media", label: "Gallery", icon: "images", color: "#007bfc" },
                      { kind: "image", label: "Photo", icon: "image", color: "#d3396d" },
                      { kind: "video", label: "Video", icon: "videocam", color: "#fa6533" },
                    ] as const).map((option) => (
                      <Pressable key={option.kind} style={styles.attachOption} onPress={() => sendMedia(option.kind)} accessibilityRole="button" accessibilityLabel={option.label}>
                        <View style={[styles.attachIcon, { backgroundColor: option.color }]}>
                          <Ionicons name={option.icon} size={24} color="#ffffff" />
                        </View>
                        <Text style={styles.attachLabel}>{option.label}</Text>
                      </Pressable>
                    ))}
                  </View>
                ) : null}

                <View style={styles.composerRow}>
                  <View style={[styles.inputPill, !composerEnabled && styles.inputPillDisabled]}>
                    <Pressable onPress={() => setQuickOpen((open) => !open)} disabled={!composerEnabled || !templates.length} hitSlop={8} style={[styles.pillIcon, (!composerEnabled || !templates.length) && { opacity: 0.4 }]} accessibilityRole="button" accessibilityLabel="Saved replies">
                      <Ionicons name={quickOpen ? "flash" : "flash-outline"} size={22} color={quickOpen ? UI.teal : UI.sub} />
                    </Pressable>
                    <RNTextInput
                      value={message}
                      onChangeText={setMessage}
                      placeholder={canReply || !windowKnown ? "Message" : "Waiting for customer message"}
                      placeholderTextColor={UI.muted}
                      style={styles.composerInput}
                      editable={composerEnabled}
                      multiline
                    />
                    <Pressable onPress={() => setAttachOpen((open) => !open)} disabled={!composerEnabled || sending} hitSlop={8} style={[styles.pillIcon, (!composerEnabled || sending) && { opacity: 0.4 }]} accessibilityRole="button" accessibilityLabel="Attach a file">
                      {sending ? <ActivityIndicator size="small" color={UI.sub} /> : <Ionicons name="attach" size={24} color={attachOpen ? UI.teal : UI.sub} style={{ transform: [{ rotate: "-45deg" }] }} />}
                    </Pressable>
                    {!message.trim() ? (
                      <Pressable onPress={() => { setTemplateSheetSearch(""); setTemplateSheetOpen(true); }} hitSlop={8} style={styles.pillIcon} accessibilityRole="button" accessibilityLabel="Send a template">
                        <Ionicons name="layers-outline" size={22} color={UI.sub} />
                      </Pressable>
                    ) : null}
                  </View>
                  <Pressable onPress={sendMessage} disabled={replyBlocked} style={[styles.sendButton, replyBlocked && styles.sendButtonOff]} accessibilityRole="button" accessibilityLabel="Send">
                    <Ionicons name="send" size={20} color="#ffffff" style={{ marginLeft: 3 }} />
                  </Pressable>
                </View>
              </View>
            </View>
          </Animated.View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: UI.bg },
  header: { flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 14, paddingBottom: 6, backgroundColor: UI.bg },
  headerButton: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  headerTitle: { color: UI.teal, fontSize: 22, fontFamily: "DMSans_700Bold" },
  state: { flex: 1, alignItems: "center", justifyContent: "center", padding: 30 },
  errorText: { color: colors.danger, textAlign: "center", fontFamily: "Inter_600SemiBold" },
  retryButton: { marginTop: 14, backgroundColor: UI.teal, borderRadius: 999, paddingHorizontal: 20, paddingVertical: 10 },
  retryText: { color: "#fff", fontFamily: "Inter_700Bold" },

  tabBar: { flexDirection: "row", borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: UI.line },
  tab: { flex: 1, height: 44, flexDirection: "row", gap: 6, alignItems: "center", justifyContent: "center", borderBottomWidth: 3, borderBottomColor: "transparent" },
  tabActive: { borderBottomColor: UI.teal },
  tabText: { color: UI.sub, fontSize: 14, fontFamily: "Inter_600SemiBold" },
  tabTextActive: { color: UI.teal, fontFamily: "Inter_700Bold" },
  tabBadge: { minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 5, backgroundColor: UI.green, alignItems: "center", justifyContent: "center" },
  tabBadgeText: { color: "#fff", fontSize: 10, fontFamily: "Inter_700Bold" },

  content: { paddingHorizontal: 16, paddingTop: 12 },
  listTop: { paddingHorizontal: 16, paddingTop: 10 },
  searchBox: { backgroundColor: UI.field, borderRadius: 999, height: 44 },
  searchInput: { fontSize: 15, minHeight: 42, color: UI.ink },
  inboxWarning: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: colors.dangerSoft, borderRadius: 10, padding: 10, marginBottom: 6 },
  inboxWarningText: { color: colors.danger, fontSize: 12, fontFamily: "Inter_600SemiBold" },
  filterRow: { flexDirection: "row", gap: 8, paddingTop: 12, paddingBottom: 10, alignItems: "center" },
  categoryScroll: { flexGrow: 0 },
  filterChip: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 999, backgroundColor: UI.field },
  filterChipActive: { backgroundColor: UI.tealSoft },
  filterText: { color: UI.sub, fontSize: 13, fontFamily: "Inter_600SemiBold" },
  filterTextActive: { color: UI.tealInk },

  conversationRow: { flexDirection: "row", alignItems: "center", gap: 14, paddingLeft: 16, paddingRight: 16, minHeight: 72 },
  conversationRowActive: { backgroundColor: "rgba(245,246,246,0.62)" },
  avatar: { width: 50, height: 50, borderRadius: 25, alignItems: "center", justifyContent: "center" },
  avatarText: { color: "#ffffff", fontSize: 19, fontFamily: "Inter_600SemiBold" },
  rowBody: { flex: 1, minHeight: 72, justifyContent: "center", borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: UI.line },
  rowTop: { flexDirection: "row", alignItems: "center", gap: 8 },
  rowBottom: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 3 },
  leadName: { flex: 1, color: UI.ink, fontSize: 16, fontFamily: "Inter_600SemiBold" },
  leadNameUnread: { fontFamily: "Inter_700Bold" },
  timeText: { color: UI.sub, fontSize: 12 },
  timeTextUnread: { color: UI.green, fontFamily: "Inter_600SemiBold" },
  previewText: { flex: 1, color: UI.sub, fontSize: 14 },
  previewEmpty: { fontStyle: "italic", color: UI.muted },
  unreadBadge: { minWidth: 21, height: 21, paddingHorizontal: 6, borderRadius: 11, backgroundColor: UI.green, alignItems: "center", justifyContent: "center" },
  unreadText: { color: "#fff", fontSize: 11, fontFamily: "Inter_700Bold" },
  listFooter: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 18 },
  listFooterText: { color: UI.muted, fontSize: 12 },
  fab: { position: "absolute", right: 18, width: 56, height: 56, borderRadius: 16, backgroundColor: UI.green, alignItems: "center", justifyContent: "center", shadowColor: "#000", shadowOpacity: 0.2, shadowRadius: 6, shadowOffset: { width: 0, height: 3 }, elevation: 6 },

  // Chat
  chatOverlay: { ...StyleSheet.absoluteFill, zIndex: 50, elevation: 50, backgroundColor: "transparent" },
  chatHidden: { display: "none" },
  chatScreen: { flex: 1, backgroundColor: UI.bg },
  chatHeader: { flexDirection: "row", alignItems: "center", gap: 4, paddingLeft: 6, paddingRight: 8, paddingBottom: 8, backgroundColor: UI.bg, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: UI.line },
  chatBack: { width: 38, height: 40, alignItems: "center", justifyContent: "center" },
  chatWho: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10 },
  chatAvatar: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  chatAvatarText: { color: "#ffffff", fontSize: 16, fontFamily: "Inter_600SemiBold" },
  chatName: { color: UI.ink, fontSize: 17, fontFamily: "Inter_600SemiBold" },
  chatMeta: { color: UI.sub, fontSize: 12.5, marginTop: 1 },
  headerIcon: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  chatArea: { flex: 1, backgroundColor: UI.chatBg },
  modeRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingHorizontal: 16, paddingVertical: 6, backgroundColor: "rgba(255,255,255,0.75)" },
  modePillText: { color: UI.sub, fontSize: 12 },
  modeLink: { color: UI.teal, fontSize: 12, fontFamily: "Inter_700Bold", marginLeft: 4 },
  chatBody: { flex: 1 },
  chatContent: { paddingHorizontal: 14, paddingTop: 8, paddingBottom: 12 },
  emptyChat: { alignSelf: "center", alignItems: "center", marginTop: 30, gap: 8, backgroundColor: UI.system, borderRadius: 8, paddingHorizontal: 16, paddingVertical: 12, maxWidth: "85%" },
  emptyChatText: { color: "#54656f", fontSize: 12.5, textAlign: "center", lineHeight: 18 },
  dayPill: { alignSelf: "center", backgroundColor: "rgba(255,255,255,0.72)", borderRadius: 8, paddingHorizontal: 12, paddingVertical: 5, marginTop: 10, marginBottom: 8, shadowColor: "#0b141a", shadowOpacity: 0.08, shadowRadius: 1, shadowOffset: { width: 0, height: 1 }, elevation: 1 },
  dayPillText: { color: "#54656f", fontSize: 12.5, fontFamily: "Inter_600SemiBold" },

  messageBubbleIn: { alignSelf: "flex-start", maxWidth: "80%", backgroundColor: UI.bubbleIn, borderRadius: 8, paddingHorizontal: 9, paddingTop: 6, paddingBottom: 7, shadowColor: "#0b141a", shadowOpacity: 0.1, shadowRadius: 0.5, shadowOffset: { width: 0, height: 1 } },
  messageBubbleOut: { alignSelf: "flex-end", maxWidth: "80%", backgroundColor: UI.bubbleOut, borderRadius: 8, paddingHorizontal: 9, paddingTop: 6, paddingBottom: 7, shadowColor: "#0b141a", shadowOpacity: 0.1, shadowRadius: 0.5, shadowOffset: { width: 0, height: 1 } },
  bubbleFirst: { marginTop: 8 },
  bubbleNext: { marginTop: 2 },
  bubbleTailOut: { borderTopRightRadius: 0 },
  bubbleTailIn: { borderTopLeftRadius: 0 },
  bubbleMedia: { padding: 3 },
  // The little triangle on the first bubble of a run, in the bubble's own colour.
  tailOut: { position: "absolute", top: 0, right: -8, width: 0, height: 0, borderTopWidth: 12, borderTopColor: UI.bubbleOut, borderRightWidth: 8, borderRightColor: "transparent" },
  tailIn: { position: "absolute", top: 0, left: -8, width: 0, height: 0, borderTopWidth: 12, borderTopColor: UI.bubbleIn, borderLeftWidth: 8, borderLeftColor: "transparent" },
  messageText: { color: UI.ink, fontSize: 15, lineHeight: 20 },
  captionText: { paddingHorizontal: 5, paddingTop: 4, paddingBottom: 2 },
  metaSpacer: { fontSize: 11, color: "transparent" },
  metaCorner: { position: "absolute", right: 7, bottom: 4 },
  metaCornerImage: { right: 8, bottom: 7 },
  sentMeta: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 3 },
  sentMetaOnImage: { backgroundColor: "rgba(0,0,0,0.25)", borderRadius: 8, paddingHorizontal: 5, paddingVertical: 1 },
  messageTime: { color: UI.sub, fontSize: 11 },
  messageTimeOnImage: { color: "#ffffff" },
  mediaImage: { width: 240, height: 180, borderRadius: 6 },
  docRow: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: "rgba(0,0,0,0.05)", borderRadius: 6, padding: 10, minWidth: 200, marginBottom: 4 },
  docIcon: { width: 34, height: 34, borderRadius: 6, backgroundColor: "#7f66ff", alignItems: "center", justifyContent: "center" },
  docText: { flex: 1, color: UI.ink, fontSize: 14, fontFamily: "Inter_600SemiBold" },
  jumpButton: { position: "absolute", right: 14, bottom: 84, width: 40, height: 40, borderRadius: 20, backgroundColor: "rgba(255,255,255,0.72)", alignItems: "center", justifyContent: "center", shadowColor: "#000", shadowOpacity: 0.15, shadowRadius: 4, shadowOffset: { width: 0, height: 2 }, elevation: 4, zIndex: 5 },

  // Composer
  composer: { gap: 6, paddingHorizontal: 6, paddingTop: 4 },
  composerRow: { flexDirection: "row", alignItems: "flex-end", gap: 6 },
  inputPill: { flex: 1, minHeight: 48, flexDirection: "row", alignItems: "flex-end", backgroundColor: "rgba(255,255,255,0.72)", borderRadius: 24, paddingHorizontal: 6, shadowColor: "#0b141a", shadowOpacity: 0.08, shadowRadius: 1, shadowOffset: { width: 0, height: 1 }, elevation: 1 },
  inputPillDisabled: { backgroundColor: "rgba(247,248,250,0.62)" },
  pillIcon: { width: 38, height: 48, alignItems: "center", justifyContent: "center" },
  composerInput: { flex: 1, color: UI.ink, fontSize: 16, lineHeight: 21, minHeight: 48, maxHeight: 130, paddingTop: Platform.OS === "ios" ? 14 : 12, paddingBottom: 12, paddingHorizontal: 4, textAlignVertical: "center" },
  sendButton: { width: 48, height: 48, borderRadius: 24, backgroundColor: UI.teal, alignItems: "center", justifyContent: "center", elevation: 2 },
  sendButtonOff: { backgroundColor: "#9fb8ae", elevation: 0 },
  windowPill: { alignSelf: "center", backgroundColor: "rgba(255,255,255,0.9)", borderRadius: 8, paddingHorizontal: 10, paddingVertical: 3 },
  windowText: { color: UI.sub, fontSize: 11.5, textAlign: "center" },
  quickReplies: { gap: 8, paddingHorizontal: 4 },
  quickChip: { flexDirection: "row", alignItems: "center", gap: 5, maxWidth: 190, backgroundColor: "rgba(255,255,255,0.72)", borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8, elevation: 1 },
  quickChipText: { color: UI.ink, fontSize: 13, fontFamily: "Inter_600SemiBold" },
  attachPopup: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-around", marginHorizontal: 4, marginBottom: 4, paddingVertical: 18, paddingHorizontal: 8, borderRadius: 18, backgroundColor: "#ffffff", shadowColor: "#0b141a", shadowOpacity: 0.16, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 8 },
  attachOption: { alignItems: "center", gap: 6, width: 72 },
  attachIcon: { width: 54, height: 54, borderRadius: 27, alignItems: "center", justifyContent: "center" },
  attachLabel: { color: UI.sub, fontSize: 12.5 },
  templatePrompt: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: UI.system, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, marginHorizontal: 4 },
  templatePromptText: { flex: 1, color: "#54656f", fontSize: 12.5, lineHeight: 17 },
  templateButton: { backgroundColor: UI.teal, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8 },
  templateButtonText: { color: "#fff", fontSize: 12.5, fontFamily: "Inter_700Bold" },

  headerInfoPopover: { position: "absolute", right: 10, zIndex: 10, width: 260, backgroundColor: "#fff", borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10, shadowColor: "#0b141a", shadowOpacity: 0.18, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 8 },
  infoRow: { flexDirection: "row", justifyContent: "space-between", gap: 12, paddingVertical: 6 },
  infoLabel: { flex: 0.42, color: UI.sub, fontSize: 12.5 },
  infoValue: { flex: 0.58, color: UI.ink, fontSize: 12.5, fontFamily: "Inter_600SemiBold", textAlign: "right" },
  infoStatus: { color: UI.tealInk, fontSize: 12, fontFamily: "Inter_700Bold", backgroundColor: UI.tealSoft, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 3, overflow: "hidden" },

  // Customer picker
  pickOverlay: { ...StyleSheet.absoluteFill, zIndex: 60, elevation: 60, backgroundColor: UI.bg },
  pickHeader: { flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 14, paddingBottom: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: UI.line },
  pickTitle: { color: UI.ink, fontSize: 18, fontFamily: "Inter_600SemiBold" },
  pickSubtitle: { color: UI.sub, fontSize: 12.5, marginTop: 1 },
  pickPreview: { backgroundColor: UI.bubbleOut, borderRadius: 8, borderTopRightRadius: 0, alignSelf: "flex-end", maxWidth: "90%", padding: 10, marginTop: 14, marginBottom: 6 },
  pickPreviewName: { color: UI.tealInk, fontSize: 11, fontFamily: "Inter_700Bold", marginBottom: 3 },
  pickPreviewText: { color: UI.ink, fontSize: 14, lineHeight: 19 },
  pickLabel: { color: UI.sub, fontSize: 13, fontFamily: "Inter_600SemiBold", marginTop: 16, marginBottom: 4 },

  // Template sheet
  sheetBackdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(11,20,26,0.45)" },
  sheet: { backgroundColor: "#ffffff", borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingHorizontal: 16, paddingTop: 8, maxHeight: "86%" },
  sheetGrabber: { alignSelf: "center", width: 36, height: 4, borderRadius: 2, backgroundColor: "#d1d7db", marginBottom: 12 },
  sheetHeader: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 12 },
  sheetTitle: { flex: 1, color: UI.ink, fontSize: 18, fontFamily: "Inter_600SemiBold" },
  sheetList: { marginTop: 12, flexGrow: 0 },
  sheetCard: { backgroundColor: "#ffffff", borderWidth: 1, borderColor: UI.line, borderRadius: 12, padding: 12, marginBottom: 10 },
  sheetCardName: { flex: 1, color: UI.ink, fontSize: 14, fontFamily: "Inter_700Bold" },
  sheetCardCategory: { color: UI.sub, fontSize: 12 },

  // Saved replies
  replyCard: { backgroundColor: "rgba(255,255,255,0.72)", borderWidth: StyleSheet.hairlineWidth, borderColor: "#d1d7db", borderRadius: 12, padding: 14, marginBottom: 10 },
  pickingHint: { color: UI.sub, fontSize: 13, marginBottom: 12 },
  replyPill: { backgroundColor: UI.tealSoft, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 },
  replyPillText: { color: UI.tealInk, fontSize: 11, fontFamily: "Inter_700Bold" },
  replyBubble: { alignSelf: "flex-start", backgroundColor: UI.bubbleOut, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, marginTop: 10, maxWidth: "100%" },
  replySend: { color: UI.teal, fontSize: 13, fontFamily: "Inter_700Bold", marginTop: 10 },
  replyCardDisabled: { opacity: 0.6 },
  replyTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  replyName: { flex: 1, color: UI.ink, fontSize: 15, fontFamily: "Inter_700Bold" },
  replyMessage: { color: UI.ink, fontSize: 13.5, lineHeight: 19 },
  replyWarning: { color: colors.warning, fontSize: 12, marginTop: 6, fontFamily: "Inter_600SemiBold" },
  emptyCard: { alignItems: "center", padding: 30, marginTop: 20 },
  emptyTitle: { color: UI.ink, fontSize: 16, fontFamily: "Inter_700Bold", marginTop: 12 },
  emptyText: { color: UI.sub, fontSize: 13, textAlign: "center", marginTop: 6, lineHeight: 19 },
});
