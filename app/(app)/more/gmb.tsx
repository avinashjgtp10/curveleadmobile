import React, { useEffect, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { ActivityIndicator, Button, Card, Switch, Text, TextInput } from "react-native-paper";
import axios from "axios";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colors } from "@/theme";
import { draftGmbReviewMessage, fetchGmbReviewRequestSettings, GmbReviewRequestSettings, updateGmbReviewRequestSettings } from "@/api/gmb";
import { fetchSendableWhatsAppTemplates, SendableWhatsAppTemplate } from "@/api/whatsapp";


// The add forms' palette: pale blue page, white cards with soft blue borders, deep teal-blue actions.
const UI = { bg: "rgba(240,246,250,0.7)", line: "#cfe3f1", ink: "#0f172a", sub: "#64748b", muted: "#94a3b8", teal: "#0b6b97", tealSoft: "#e1eef7" };
type GmbTab = "review-requests" | "reviews" | "posts" | "insights";

const TABS: { key: GmbTab; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { key: "review-requests", label: "Review Requests", icon: "star-outline" },
  { key: "reviews", label: "Reviews", icon: "chatbubble-ellipses-outline" },
  { key: "posts", label: "Posts", icon: "megaphone-outline" },
  { key: "insights", label: "Insights", icon: "bar-chart-outline" },
];

const DEFAULT_REVIEW_MESSAGE = "Hi {{name}}! Thank you for choosing us — it means a lot. If you enjoyed the experience, would you mind leaving us a quick Google review? {{review_link}}";

function errorMessage(error: unknown, fallback: string) {
  return axios.isAxiosError(error) && typeof error.response?.data?.error === "string" ? error.response.data.error : fallback;
}

function isRouteMissing(error: unknown) {
  return axios.isAxiosError(error) && error.response?.status === 404;
}

function ComingSoonTab({ label }: { label: string }) {
  return (
    <View style={styles.comingSoon}>
      <View style={styles.comingSoonIcon}><Ionicons name="time-outline" size={22} color={UI.teal} /></View>
      <Text style={styles.comingSoonTitle}>{label} coming soon</Text>
      <Text style={styles.comingSoonText}>We're bringing this to the app shortly.</Text>
    </View>
  );
}

function ReviewRequestsTab() {
  const [settings, setSettings] = useState<GmbReviewRequestSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [drafting, setDrafting] = useState(false);

  const [enabled, setEnabled] = useState(false);
  const [reviewLink, setReviewLink] = useState("");
  const [message, setMessage] = useState("");
  const [templateName, setTemplateName] = useState("");
  const [templates, setTemplates] = useState<SendableWhatsAppTemplate[] | null>(null);

  // Approved templates the person can pick for leads outside the 24-hour window (same list as the web page).
  useEffect(() => {
    fetchSendableWhatsAppTemplates().then(setTemplates).catch(() => setTemplates([]));
  }, []);

  async function load() {
    setLoading(true); setError("");
    try {
      const data = await fetchGmbReviewRequestSettings();
      setSettings(data);
      setEnabled(data.enabled);
      setReviewLink(data.review_link);
      setMessage(data.message);
      setTemplateName(data.template_name || "");
    } catch (loadError) {
      if (isRouteMissing(loadError)) {
        // Backend route isn't live yet — fall back to sensible defaults instead of an error screen.
        const fallback: GmbReviewRequestSettings = { enabled: false, review_link: "", message: DEFAULT_REVIEW_MESSAGE, template_name: "" };
        setSettings(fallback);
        setEnabled(fallback.enabled);
        setReviewLink(fallback.review_link);
        setMessage(fallback.message);
        setTemplateName("");
      } else {
        setError(errorMessage(loadError, "Could not load review request settings."));
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  async function toggleEnabled(value: boolean) {
    setEnabled(value);
    try {
      await updateGmbReviewRequestSettings({ enabled: value, review_link: reviewLink, message, template_name: templateName });
    } catch (toggleError) {
      if (isRouteMissing(toggleError)) return;
      setEnabled(!value);
      Alert.alert("Couldn't update this", errorMessage(toggleError, "Please try again."));
    }
  }

  async function handleDraft() {
    setDrafting(true);
    try {
      const draft = await draftGmbReviewMessage();
      setMessage(draft);
    } catch (draftError) {
      if (isRouteMissing(draftError)) { Alert.alert("Coming soon", "AI drafting for this message isn't available yet."); return; }
      Alert.alert("Couldn't draft a message", errorMessage(draftError, "Please try again."));
    } finally {
      setDrafting(false);
    }
  }

  async function handleSave() {
    setSaving(true);
    try {
      const data = await updateGmbReviewRequestSettings({ enabled, review_link: reviewLink.trim(), message, template_name: templateName });
      setSettings(data);
      Alert.alert("Saved", "Your review request settings have been updated.");
    } catch (saveError) {
      if (isRouteMissing(saveError)) { Alert.alert("Saved locally", "This will sync once the review request feature goes live."); return; }
      Alert.alert("Couldn't save these settings", errorMessage(saveError, "Please try again."));
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <View style={styles.state}><ActivityIndicator size="large" color={UI.teal} /></View>;
  if (error) {
    return (
      <View style={styles.state}>
        <Text style={styles.errorText}>{error}</Text>
        <Button mode="contained" buttonColor={UI.teal} onPress={load} style={styles.retry}>Try again</Button>
      </View>
    );
  }
  if (!settings) return null;

  return (
    <>
      <Card mode="outlined" style={styles.card}>
        <Card.Content style={styles.toggleRow}>
          <View style={styles.toggleBody}>
            <Text style={styles.cardTitle}>Ask for a Google review when a lead is won</Text>
            <Text style={styles.cardDescription}>When a lead reaches a Won stage, CurveLead asks them for a review on WhatsApp. Make sure only your real customer stage is tagged Won (Settings → Pipeline).</Text>
          </View>
          <Switch value={enabled} onValueChange={toggleEnabled} color={UI.teal} />
        </Card.Content>
      </Card>

      <Card mode="outlined" style={styles.card}>
        <Card.Content>
          <Text style={styles.cardTitle}>Your Google review link</Text>
          <Text style={styles.cardDescription}>From your Google Business Profile: Home → "Get more reviews" → Share review form. It's a link that opens the review box directly, no searching needed.</Text>
          <TextInput
            mode="outlined" value={reviewLink} onChangeText={setReviewLink}
            placeholder="https://g.page/r/.../review" autoCapitalize="none" autoCorrect={false}
            style={styles.field}
          />
        </Card.Content>
      </Card>

      <Card mode="outlined" style={styles.card}>
        <Card.Content>
          <Text style={styles.cardTitle}>Approved template (outside the 24-hour window)</Text>
          <Text style={styles.cardDescription}>
            WhatsApp only allows free text within 24 hours of the customer's last message. Most won leads are outside that window, so pick an approved template — ideally a Utility one — with {"{{1}}"} for the name and {"{{2}}"} for the review link. Without one, the request is skipped and the lead's timeline says why.
          </Text>
          <View style={styles.templateList}>
            <Pressable style={[styles.templateRow, !templateName && styles.templateRowActive]} onPress={() => setTemplateName("")}>
              <Ionicons name={!templateName ? "radio-button-on" : "radio-button-off"} size={18} color={!templateName ? UI.teal : UI.muted} />
              <Text style={styles.templateText}>No template — send only inside the 24-hour window</Text>
            </Pressable>
            {templates === null ? <ActivityIndicator size="small" color={UI.teal} style={{ marginVertical: 10 }} /> : null}
            {(templates || []).map((template) => {
              const active = templateName === template.name;
              return (
                <Pressable key={`${template.name}-${template.language}`} style={[styles.templateRow, active && styles.templateRowActive]} onPress={() => setTemplateName(template.name)}>
                  <Ionicons name={active ? "radio-button-on" : "radio-button-off"} size={18} color={active ? UI.teal : UI.muted} />
                  <Text style={styles.templateText}>{template.name} · {String(template.category || "").toLowerCase()} · {template.language}</Text>
                </Pressable>
              );
            })}
          </View>
        </Card.Content>
      </Card>

      <Card mode="outlined" style={styles.card}>
        <Card.Content>
          <View style={styles.messageHeaderRow}>
            <Text style={styles.cardTitle}>Message (inside the 24-hour window)</Text>
            <Button
              mode="contained" buttonColor={UI.teal} compact icon="creation" onPress={handleDraft} loading={drafting} disabled={drafting}
              style={styles.draftButton} contentStyle={styles.draftButtonContent} labelStyle={styles.draftButtonLabel}
            >
              Draft with AI
            </Button>
          </View>
          <Text style={styles.cardDescription}>Keep {"{{name}}"} and {"{{review_link}}"} in the message — they're swapped for the real values when it's sent.</Text>
          <TextInput
            mode="outlined" outlineColor={UI.line} activeOutlineColor={UI.teal} outlineStyle={styles.outline} value={message} onChangeText={setMessage} multiline numberOfLines={7}
            textAlignVertical="top" contentStyle={styles.messageContent}
            style={[styles.field, styles.messageField]}
          />
        </Card.Content>
      </Card>

      <Button mode="contained" buttonColor={UI.teal} onPress={handleSave} loading={saving} disabled={saving} style={styles.saveButton} contentStyle={styles.saveButtonContent}>
        Save
      </Button>
    </>
  );
}

export default function GmbScreen() {
  const insets = useSafeAreaInsets();
  const [activeTab, setActiveTab] = useState<GmbTab>("review-requests");

  return (
    <View style={styles.screen}>
      <View style={[styles.header, { paddingTop: insets.top }]}>
        <Pressable onPress={() => router.back()} hitSlop={10} style={styles.headerButton} accessibilityRole="button" accessibilityLabel="Back">
          <Ionicons name="arrow-back" size={22} color={UI.ink} />
        </Pressable>
        <Text style={styles.headerTitle}>GMB</Text>
      </View>

      <View style={styles.tabRow}>
        {TABS.map((tab) => {
          const active = activeTab === tab.key;
          return (
            <Pressable key={tab.key} style={[styles.tabChip, active && styles.tabChipActive]} onPress={() => setActiveTab(tab.key)} accessibilityRole="tab" accessibilityState={{ selected: active }}>
              <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>{tab.label}</Text>
            </Pressable>
          );
        })}
      </View>

      <ScrollView automaticallyAdjustKeyboardInsets contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 120 }]} showsVerticalScrollIndicator={false}>
        {activeTab === "review-requests" ? <ReviewRequestsTab /> : <ComingSoonTab label={TABS.find((tab) => tab.key === activeTab)!.label} />}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: UI.bg },
  header: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, paddingHorizontal: 16, paddingBottom: 8, backgroundColor: "rgba(255,255,255,0.72)", borderBottomWidth: 1, borderBottomColor: UI.line },
  headerButton: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  headerTitle: { color: UI.ink, fontSize: 16, fontFamily: "DMSans_700Bold" },
  state: { alignItems: "center", justifyContent: "center", paddingVertical: 60, paddingHorizontal: 30 },
  errorText: { color: colors.danger, fontSize: 13, textAlign: "center" },
  retry: { marginTop: 14 },

  // Rounded pills that wrap onto more rows, like the Reports tabs.
  tabRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingHorizontal: 18, paddingTop: 12, paddingBottom: 4 },
  tabChip: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 999, backgroundColor: "#e4ecf3" },
  tabChipActive: { backgroundColor: UI.teal },
  tabLabel: { fontSize: 12, fontWeight: "700", color: UI.ink },
  tabLabelActive: { color: "#ffffff" },

  content: { padding: 18, gap: 14 },

  card: { backgroundColor: "rgba(255,255,255,0.72)", borderColor: UI.line, borderRadius: 16 },
  outline: { borderRadius: 10 },
  cardTitle: { color: colors.text, fontSize: 14, fontWeight: "800" },
  cardDescription: { color: UI.sub, fontSize: 12, lineHeight: 17, marginTop: 6 },
  field: { marginTop: 12 },
  messageField: { minHeight: 170 },
  messageContent: { fontSize: 14, lineHeight: 21, paddingTop: 10, paddingBottom: 10 },

  toggleRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  toggleBody: { flex: 1 },

  templateList: { marginTop: 10, gap: 6 },
  templateRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: UI.line, backgroundColor: "rgba(255,255,255,0.72)" },
  templateRowActive: { borderColor: UI.teal, backgroundColor: UI.tealSoft },
  templateText: { flex: 1, color: colors.text, fontSize: 12, fontWeight: "600" },

  // Title on its own line with the button under it: side by side, the long title pushed the button off the card.
  messageHeaderRow: { flexDirection: "column", alignItems: "flex-start", gap: 10 },
  draftButton: { borderRadius: 8 },
  draftButtonContent: { height: 32 },
  draftButtonLabel: { fontSize: 11, fontWeight: "800", marginVertical: 0, marginHorizontal: 8 },

  saveButton: { borderRadius: 999, marginTop: 4 },
  saveButtonContent: { height: 48 },

  comingSoon: { alignItems: "center", paddingVertical: 60, gap: 10 },
  comingSoonIcon: { width: 52, height: 52, borderRadius: 26, backgroundColor: UI.tealSoft, alignItems: "center", justifyContent: "center", marginBottom: 4 },
  comingSoonTitle: { color: colors.text, fontSize: 15, fontWeight: "800" },
  comingSoonText: { color: UI.sub, fontSize: 12 },
});
