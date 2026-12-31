import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert, KeyboardAvoidingView, Platform, Pressable,
  ScrollView, StyleSheet, TextInput as RNTextInput, View,
} from "react-native";
import { LightGlassModal as Modal } from "@/components/LightGlass";
import { Button, HelperText, IconButton, List, Text } from "react-native-paper";
import { Ionicons } from "@expo/vector-icons";
import axios from "axios";
import { router, useFocusEffect, useLocalSearchParams, useNavigation } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colors, tabBarStyleFor } from "@/theme";
import { usePermission } from "@/hooks/usePermission";
import { DateTimeField, defaultFollowupDate } from "@/components/DateTimeField";
import { createLead, createLeadFollowup } from "@/api/leads";
import { fetchStaff, StaffMember } from "@/api/staff";
import { notifyLeadCreated } from "@/api/notifications";
import { emitLeadCreated, showToast } from "@/lib/leadCreation";

// Same palette as the Team and follow-up forms: pale blue page, white fields, deep teal-blue actions.
const UI = { bg: "rgba(240,246,250,0.7)", line: "#cfe3f1", ink: "#0f172a", sub: "#64748b", muted: "#94a3b8", teal: "#0b6b97", tealSoft: "#e1eef7", red: "#d6334f" };

const SOURCES = [
  { value: "manual", label: "Manual" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "referral", label: "Referral" },
  { value: "website", label: "Website" },
  { value: "meta_ads", label: "Meta Ads" },
  { value: "google_ads", label: "Google Ads" },
  { value: "walkin", label: "Walk-in" },
];

const COUNTRIES = [
  { code: "IN", name: "India", flag: "🇮🇳", dial: "+91", local: 10 },
  { code: "US", name: "United States", flag: "🇺🇸", dial: "+1", local: 10 },
  { code: "GB", name: "United Kingdom", flag: "🇬🇧", dial: "+44", local: 10 },
  { code: "AE", name: "United Arab Emirates", flag: "🇦🇪", dial: "+971", local: 9 },
  { code: "SA", name: "Saudi Arabia", flag: "🇸🇦", dial: "+966", local: 9 },
  { code: "SG", name: "Singapore", flag: "🇸🇬", dial: "+65", local: 8 },
  { code: "AU", name: "Australia", flag: "🇦🇺", dial: "+61", local: 9 },
  { code: "CA", name: "Canada", flag: "🇨🇦", dial: "+1", local: 10 },
  { code: "MY", name: "Malaysia", flag: "🇲🇾", dial: "+60", local: 9 },
  { code: "QA", name: "Qatar", flag: "🇶🇦", dial: "+974", local: 8 },
  { code: "KW", name: "Kuwait", flag: "🇰🇼", dial: "+965", local: 8 },
  { code: "NZ", name: "New Zealand", flag: "🇳🇿", dial: "+64", local: 8 },
] as const;

interface FormState {
  name: string;
  phone: string;
  email: string;
  location: string;
  business_name: string;
  address: string;
  source: string;
  notes: string;
}

const INITIAL_FORM: FormState = {
  name: "", phone: "", email: "", location: "", business_name: "",
  address: "", source: "manual", notes: "",
};

// Memoized with stable handlers (field name + shared callbacks), so typing in one box redraws only that box, not the whole form.
const LabeledInput = React.memo(function LabeledInput({ label, required, field, value, onValue, onBlurField, placeholder, error, helperText, multiline, numberOfLines, ...inputProps }: {
  label: string; required?: boolean; field: keyof FormState; value: string; onValue: (field: keyof FormState, value: string) => void;
  onBlurField?: (field: "name" | "phone" | "email") => void; placeholder?: string;
  error?: boolean; helperText?: string; multiline?: boolean; numberOfLines?: number;
} & Omit<React.ComponentProps<typeof RNTextInput>, "value" | "onChangeText" | "onBlur" | "placeholder" | "multiline" | "numberOfLines" | "style">) {
  return (
    <>
      <Text style={styles.label}>{label}{required ? <Text style={styles.required}> *</Text> : null}</Text>
      <View style={[styles.inputBox, multiline && styles.inputBoxMultiline, error && styles.inputError]}>
        <RNTextInput
          style={[styles.inputBoxText, multiline && styles.inputBoxTextMultiline]}
          value={value} onChangeText={(text) => onValue(field, text)} onBlur={onBlurField ? () => onBlurField(field as "name" | "phone" | "email") : undefined}
          placeholder={placeholder} placeholderTextColor={UI.muted}
          multiline={multiline} numberOfLines={numberOfLines} textAlignVertical={multiline ? "top" : "center"}
          {...inputProps}
        />
      </View>
      {helperText ? <HelperText type="error" visible={!!error}>{helperText}</HelperText> : null}
    </>
  );
});

type Draft = { form: FormState; countryCode: string; scheduleFollowup: boolean; followupAt: string; assignedTo: StaffMember | null };

function parseDraft(value?: string): Draft | null {
  if (!value) return null;
  try { return JSON.parse(value) as Draft; } catch { return null; }
}

// Runs after the form has closed. On failure the form is opened again, filled in with what was typed.
async function saveInBackground(payload: Parameters<typeof createLead>[0], followupAt: Date | null, draft: Draft, returnTo?: string) {
  const reopen = (message?: string) => router.push({ pathname: "/(app)/leads/new", params: { draft: JSON.stringify(draft), draftError: message ?? "", ...(returnTo && { returnTo }) } });
  try {
    const lead = await createLead(payload);
    if (followupAt) {
      createLeadFollowup(lead.id, { followup_type: "call", next_followup_at: followupAt.toISOString() }).catch(() => {
        // Say so instead of letting the person believe the follow-up exists; they can add it from the lead's page.
        Alert.alert("Lead created, follow-up not saved", "The lead was added, but the follow-up couldn't be scheduled. Open the lead and add it again.");
      });
    }
    notifyLeadCreated({ id: lead.id, name: payload.name, phone: payload.phone, source: payload.source }).catch(() => {});
    showToast(`${payload.name} added`);
    emitLeadCreated();
  } catch (saveError) {
    if (axios.isAxiosError(saveError)) {
      const message = typeof saveError.response?.data?.error === "string" ? saveError.response.data.error : "Could not create this lead.";
      const existingId = saveError.response?.data?.existing_id;
      if (saveError.response?.status === 409 && typeof existingId === "string") {
        Alert.alert("Lead already exists", message, [
          { text: "Keep editing", style: "cancel", onPress: () => reopen() },
          { text: "Open lead", onPress: () => router.push(`/(app)/leads/${existingId}`) },
        ]);
      } else if (saveError.response?.status === 403) {
        Alert.alert("Lead limit reached", message, [
          { text: "Not now", style: "cancel" },
          { text: "View billing", onPress: () => router.push("/(app)/more/billing") },
        ]);
      } else Alert.alert("Couldn't create lead", message, [{ text: "Not now", style: "cancel" }, { text: "Edit and retry", onPress: () => reopen(message) }]);
    } else {
      Alert.alert("Couldn't create lead", "Check your connection and try again.", [{ text: "Not now", style: "cancel" }, { text: "Edit and retry", onPress: () => reopen("Could not create this lead. Check your connection and try again.") }]);
    }
  }
}

export default function NewLeadScreen() {
  const { returnTo, draft: draftParam, draftError } = useLocalSearchParams<{ returnTo?: "dashboard" | "leads"; draft?: string; draftError?: string }>();
  const restored = useRef(parseDraft(draftParam)).current;
  const { isAdmin } = usePermission();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const phoneRef = useRef<RNTextInput>(null);

  useFocusEffect(
    React.useCallback(() => {
      const parent = navigation.getParent();
      parent?.setOptions({ tabBarStyle: { display: "none" } });
      return () => parent?.setOptions({ tabBarStyle: tabBarStyleFor(insets.bottom) });
    }, [navigation, insets.bottom])
  );
  const [form, setForm] = useState<FormState>(restored?.form ?? INITIAL_FORM);
  const [saving, setSaving] = useState(false);
  const [country, setCountry] = useState<(typeof COUNTRIES)[number]>(COUNTRIES.find((item) => item.code === restored?.countryCode) ?? COUNTRIES[0]);
  const [countryPickerOpen, setCountryPickerOpen] = useState(false);
  const [scheduleFollowup, setScheduleFollowup] = useState(restored?.scheduleFollowup ?? false);
  const [followupAt, setFollowupAt] = useState(() => restored?.followupAt ? new Date(restored.followupAt) : defaultFollowupDate());
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [assignedTo, setAssignedTo] = useState<StaffMember | null>(restored?.assignedTo ?? null);
  const [assignPickerOpen, setAssignPickerOpen] = useState(false);
  const [sourcePickerOpen, setSourcePickerOpen] = useState(false);
  const [error, setError] = useState(restored ? draftError ?? "" : "");
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; phone?: string; email?: string }>({});
  const selectedSource = SOURCES.find((item) => item.value === form.source);

  useEffect(() => {
    if (!isAdmin) return;
    fetchStaff().then(setStaff).catch(() => {});
  }, [isAdmin]);

  // Close the page and land back where the person came from, with the list exactly as they left it.
  function closeForm() {
    if (router.canGoBack()) router.back();
    else router.replace(returnTo === "dashboard" ? "/(app)" : "/(app)/leads");
  }

  // Stable (no dependencies), and it only touches the error state when there is an error to clear.
  const update = useCallback((field: keyof FormState, value: string) => {
    setForm((current) => ({ ...current, [field]: value }));
    setFieldErrors((current) => (current[field as "name" | "phone" | "email"] ? { ...current, [field]: undefined } : current));
    setError((current) => (current ? "" : current));
  }, []);
  // The handlers below read the latest form through a ref, so they can stay the same function between renders.
  const latest = useRef({ form, country });
  latest.current = { form, country };

  // The number typed, without a leading 0 and without the country code if it was pasted along with it
  // (e.g. 919876543210 for India), so the code isn't added twice. A real national number that merely
  // starts with the same digits (e.g. 9123456789) is kept: the code is only dropped when a whole national number
  // (10 digits in India, 9 in the UAE, 8 in Singapore...) remains after it.
  function localNumber() {
    const { form, country } = latest.current;
    const digits = form.phone.replace(/\D/g, "").replace(/^0+/, "");
    const dial = country.dial.replace(/\D/g, "");
    return digits.startsWith(dial) && digits.length - dial.length >= country.local ? digits.slice(dial.length) : digits;
  }

  function errorFor(field: "name" | "phone" | "email"): string | undefined {
    const { form, country } = latest.current;
    if (field === "name") return !form.name.trim() ? "Enter the lead's name" : undefined;
    if (field === "phone") {
      const localDigits = localNumber();
      const internationalDigits = `${country.dial}${localDigits}`.replace(/\D/g, "");
      if (!localDigits) return "Enter a phone number";
      if (internationalDigits.length < 7) return "Enter a valid phone number";
      return undefined;
    }
    if (field === "email") {
      return form.email.trim() && !/^\S+@\S+\.\S+$/.test(form.email.trim()) ? "Enter a valid email address" : undefined;
    }
    return undefined;
  }

  const validateField = useCallback((field: "name" | "phone" | "email") => {
    setFieldErrors((current) => ({ ...current, [field]: errorFor(field) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const focusPhone = useCallback(() => phoneRef.current?.focus(), []);

  function validate() {
    const next: typeof fieldErrors = { name: errorFor("name"), phone: errorFor("phone"), email: errorFor("email") };
    setFieldErrors(next);
    return !next.name && !next.phone && !next.email;
  }

  function handleSave() {
    if (saving || !validate()) return;
    const phone = `${country.dial}${localNumber()}`;
    const payload = {
      name: form.name.trim(),
      phone,
      source: form.source,
      ...(form.email.trim() && { email: form.email.trim() }),
      ...(form.location.trim() && { location: form.location.trim() }),
      ...(form.business_name.trim() && { business_name: form.business_name.trim() }),
      ...(form.address.trim() && { address: form.address.trim() }),
      ...(form.notes.trim() && { notes: form.notes.trim() }),
      ...(assignedTo && { assigned_to: assignedTo.id }),
    };
    const draft: Draft = { form, countryCode: country.code, scheduleFollowup, followupAt: followupAt.toISOString(), assignedTo };
    // Close the form at once; the server saves in the background and the form comes back with what was typed if it refuses.
    setSaving(true);
    showToast("Saving lead…");
    closeForm();
    saveInBackground(payload, scheduleFollowup ? followupAt : null, draft, returnTo);
  }

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <View style={[styles.header, { paddingTop: insets.top }]}>
        <Pressable onPress={closeForm} hitSlop={10} style={styles.headerButton} accessibilityRole="button" accessibilityLabel="Back">
          <Ionicons name="arrow-back" size={22} color={UI.ink} />
        </Pressable>
        <Text style={styles.headerTitle}>Add lead</Text>
      </View>

      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 120 }]}
        keyboardShouldPersistTaps="handled" keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
        automaticallyAdjustKeyboardInsets={Platform.OS === "ios"} showsVerticalScrollIndicator={false}
      >
        {error ? <View style={styles.errorBanner}><Text style={styles.errorBannerText}>{error}</Text></View> : null}

        <LabeledInput
          label="Name" required field="name" value={form.name} onValue={update}
          placeholder="John Doe" autoCapitalize="words" autoComplete="name" returnKeyType="next"
          onSubmitEditing={focusPhone} onBlurField={validateField} editable={!saving}
          error={!!fieldErrors.name} helperText={fieldErrors.name}
        />

        <Text style={styles.label}>Mobile Number <Text style={styles.required}>*</Text></Text>
        <View style={[styles.phoneField, fieldErrors.phone && styles.inputError]}>
          <Pressable style={styles.countryButton} onPress={() => setCountryPickerOpen(true)} disabled={saving}>
            <Text style={styles.countryFlag}>{country.flag}</Text>
            <Text style={styles.countryDial}>{country.dial}</Text>
            <IconButton icon="chevron-down" size={13} style={styles.countryChevron} />
          </Pressable>
          <View style={styles.phoneDivider} />
          <RNTextInput
            ref={phoneRef} style={styles.phoneInput} value={form.phone}
            onChangeText={(value) => update("phone", value.replace(/[^\d\s()-]/g, ""))} placeholder="88888 88888"
            placeholderTextColor={UI.muted} keyboardType="phone-pad" autoComplete="tel"
            returnKeyType="done" onBlur={() => validateField("phone")} editable={!saving}
          />
        </View>
        <HelperText type="error" visible={!!fieldErrors.phone}>{fieldErrors.phone}</HelperText>

        <LabeledInput
          label="Email Address" field="email" value={form.email} onValue={update}
          placeholder="email@gmail.com" keyboardType="email-address" autoCapitalize="none" autoCorrect={false}
          autoComplete="email" onBlurField={validateField} editable={!saving} error={!!fieldErrors.email} helperText={fieldErrors.email}
        />

        <Text style={styles.label}>Lead Source <Text style={styles.required}>*</Text></Text>
        <Pressable
          style={[styles.assignField, sourcePickerOpen && styles.dropdownFieldActive]}
          onPress={() => setSourcePickerOpen((value) => !value)} disabled={saving}
        >
          <Text style={styles.assignFieldText}>{selectedSource?.label || "Select a source"}</Text>
          <IconButton icon={sourcePickerOpen ? "chevron-up" : "chevron-down"} size={16} style={styles.countryChevron} />
        </Pressable>
        {sourcePickerOpen ? (
          <View style={styles.dropdownPanel}>
            {SOURCES.map((item) => {
              const selected = form.source === item.value;
              return (
                <Pressable
                  key={item.value}
                  style={[styles.dropdownItem, selected && styles.dropdownItemSelected]}
                  onPress={() => { update("source", item.value); setSourcePickerOpen(false); }}
                >
                  <Text style={[styles.dropdownItemText, selected && styles.dropdownItemTextSelected]}>{item.label}</Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        <LabeledInput
          label="Business Name" field="business_name" value={form.business_name} onValue={update}
          placeholder="Company or organisation" autoCapitalize="words" editable={!saving}
        />

        <LabeledInput
          label="City" field="location" value={form.location} onValue={update}
          placeholder="Lead location" autoCapitalize="words" editable={!saving}
        />

        <LabeledInput
          label="Address" field="address" value={form.address} onValue={update}
          placeholder="Street address (optional)" multiline numberOfLines={3} editable={!saving}
        />

        {isAdmin ? (
          <>
            <Text style={styles.label}>Assign To</Text>
            <Pressable
              style={[styles.assignField, assignPickerOpen && styles.dropdownFieldActive]}
              onPress={() => setAssignPickerOpen((value) => !value)} disabled={saving}
            >
              <Text style={assignedTo ? styles.assignFieldText : styles.assignFieldPlaceholder}>{assignedTo ? assignedTo.name : "Assign to yourself (default)"}</Text>
              <IconButton icon={assignPickerOpen ? "chevron-up" : "chevron-down"} size={16} style={styles.countryChevron} />
            </Pressable>
            {assignPickerOpen ? (
              <View style={styles.dropdownPanel}>
                <Pressable
                  style={[styles.dropdownItem, !assignedTo && styles.dropdownItemSelected]}
                  onPress={() => { setAssignedTo(null); setAssignPickerOpen(false); }}
                >
                  <Text style={[styles.dropdownItemText, !assignedTo && styles.dropdownItemTextSelected]}>Yourself (default)</Text>
                </Pressable>
                {staff.map((member) => {
                  const selected = assignedTo?.id === member.id;
                  return (
                    <Pressable
                      key={member.id}
                      style={[styles.dropdownItem, selected && styles.dropdownItemSelected]}
                      onPress={() => { setAssignedTo(member); setAssignPickerOpen(false); }}
                    >
                      <Text style={[styles.dropdownItemText, selected && styles.dropdownItemTextSelected]}>{member.name}</Text>
                      <Text style={styles.dropdownItemSubtext}>{member.role}</Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}
          </>
        ) : null}

        <List.Item
          title="Schedule a follow-up date & time"
          titleStyle={styles.followupToggleText}
          onPress={() => setScheduleFollowup((value) => !value)}
          style={styles.followupToggle}
          left={() => <List.Icon icon={scheduleFollowup ? "checkbox-marked" : "checkbox-blank-outline"} color={UI.teal} />}
        />

        {scheduleFollowup ? (
          <View style={styles.followupPicker}>
            <DateTimeField value={followupAt} onChange={setFollowupAt} minimumDate={new Date()} quickPicks />
          </View>
        ) : null}

        <LabeledInput
          label="Notes" field="notes" value={form.notes} onValue={update}
          placeholder="Add context for your team…" multiline numberOfLines={4} editable={!saving}
        />
      </ScrollView>

      <View style={[styles.bottomBar, { paddingBottom: Math.max(insets.bottom, 12) }]}>
        <Button mode="outlined" onPress={closeForm} disabled={saving} textColor={UI.teal} style={styles.cancelButton} contentStyle={styles.bottomButtonContent} labelStyle={styles.bottomButtonLabel}>Cancel</Button>
        <Button mode="contained" onPress={handleSave} loading={saving} disabled={saving} buttonColor={UI.teal} textColor="#ffffff" style={styles.saveButton} contentStyle={styles.bottomButtonContent} labelStyle={styles.bottomButtonLabel}>Create lead</Button>
      </View>

      <Modal visible={countryPickerOpen} transparent animationType="slide" statusBarTranslucent navigationBarTranslucent onRequestClose={() => setCountryPickerOpen(false)}>
        <Pressable style={styles.modalBackdrop} onPress={() => setCountryPickerOpen(false)}>
          <Pressable style={[styles.countrySheet, { paddingBottom: Math.max(insets.bottom, 18) }]} onPress={() => {}}>
            <View style={styles.sheetHandle} />
            <View style={styles.sheetHeader}>
              <Text style={styles.sheetTitle}>Country code</Text>
              <IconButton icon="close" size={18} onPress={() => setCountryPickerOpen(false)} />
            </View>
            <ScrollView style={styles.countryList} showsVerticalScrollIndicator={false}>
              {COUNTRIES.map((item) => (
                <List.Item
                  key={item.code}
                  title={`${item.flag}  ${item.name}`}
                  description={item.dial}
                  onPress={() => { setCountry(item); setCountryPickerOpen(false); setFieldErrors((current) => ({ ...current, phone: undefined })); }}
                  right={country.code === item.code ? (props) => <List.Icon {...props} icon="check" color={UI.teal} /> : undefined}
                />
              ))}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: UI.bg },
  header: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, paddingHorizontal: 16, paddingBottom: 8, backgroundColor: "rgba(255,255,255,0.72)", borderBottomWidth: 1, borderBottomColor: UI.line },
  headerButton: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  headerTitle: { color: UI.ink, fontSize: 16, fontFamily: "DMSans_700Bold" },
  content: { paddingHorizontal: 16, paddingTop: 10 },
  errorBanner: { backgroundColor: colors.dangerSoft, borderRadius: 10, padding: 12, marginBottom: 12 }, errorBannerText: { color: colors.danger, fontSize: 12, fontWeight: "600", lineHeight: 18 },
  label: { color: UI.ink, fontSize: 12, fontFamily: "Inter_700Bold", marginBottom: 6, marginTop: 14 },
  required: { color: UI.red },
  inputError: { borderColor: UI.red },
  inputBox: { minHeight: 46, borderRadius: 10, borderWidth: 1, borderColor: UI.line, backgroundColor: "rgba(255,255,255,0.72)", paddingHorizontal: 14, justifyContent: "center" },
  inputBoxMultiline: { paddingVertical: 12, minHeight: 84 },
  inputBoxText: { color: UI.ink, fontSize: 13 },
  inputBoxTextMultiline: { minHeight: 60 },
  phoneField: { height: 46, borderRadius: 10, borderWidth: 1, borderColor: UI.line, backgroundColor: "rgba(255,255,255,0.72)", flexDirection: "row", alignItems: "center" }, countryButton: { height: "100%", flexDirection: "row", alignItems: "center", gap: 0, paddingLeft: 12, paddingRight: 2 }, countryFlag: { fontSize: 17 }, countryDial: { color: UI.ink, fontSize: 13, fontWeight: "700", marginLeft: 5 }, countryChevron: { margin: 0 }, phoneDivider: { width: 1, height: 24, backgroundColor: UI.line }, phoneInput: { flex: 1, height: "100%", paddingHorizontal: 12, color: UI.ink, fontSize: 13 },
  assignField: { height: 46, borderRadius: 10, borderWidth: 1, borderColor: UI.line, backgroundColor: "rgba(255,255,255,0.72)", paddingHorizontal: 14, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  assignFieldText: { color: UI.ink, fontSize: 13, fontWeight: "600" },
  assignFieldPlaceholder: { color: UI.muted, fontSize: 13 },
  dropdownFieldActive: { borderColor: UI.teal, borderWidth: 2 },
  dropdownPanel: {
    marginTop: 6, backgroundColor: "rgba(255,255,255,0.72)", borderRadius: 10, borderWidth: 1, borderColor: UI.line,
    paddingVertical: 4, elevation: 4, shadowColor: "#0F172A", shadowOpacity: 0.12, shadowRadius: 12, shadowOffset: { width: 0, height: 6 },
  },
  dropdownItem: { paddingHorizontal: 16, paddingVertical: 12 },
  dropdownItemSelected: { backgroundColor: UI.tealSoft },
  dropdownItemText: { color: UI.ink, fontSize: 13, fontWeight: "500" },
  dropdownItemTextSelected: { color: UI.teal, fontWeight: "700" },
  dropdownItemSubtext: { color: colors.textMuted, fontSize: 11, marginTop: 2 },
  followupToggle: { marginTop: 8, paddingHorizontal: 0 }, followupToggleText: { color: UI.ink, fontSize: 13, fontWeight: "700" },
  followupPicker: { marginTop: 4, marginBottom: 8 },
  bottomBar: { position: "absolute", left: 0, right: 0, bottom: 0, flexDirection: "row", gap: 10, paddingHorizontal: 16, paddingTop: 10, backgroundColor: UI.bg, borderTopWidth: 1, borderTopColor: UI.line }, cancelButton: { width: 110, borderColor: UI.line, borderRadius: 999, backgroundColor: "rgba(255,255,255,0.72)" }, saveButton: { flex: 1, borderRadius: 999 }, bottomButtonContent: { height: 44 }, bottomButtonLabel: { fontWeight: "800" },
  modalBackdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(22,22,22,0.45)" }, countrySheet: { maxHeight: "74%", backgroundColor: "rgba(255,255,255,0.72)", borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingTop: 9 }, sheetHandle: { width: 38, height: 4, borderRadius: 2, backgroundColor: colors.border, alignSelf: "center", marginBottom: 13 }, sheetHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20, paddingBottom: 13, borderBottomWidth: 1, borderBottomColor: UI.line }, sheetTitle: { color: UI.ink, fontSize: 16, fontFamily: "DMSans_700Bold" }, countryList: { paddingHorizontal: 8 },
});
