import React, { useCallback, useMemo, useState } from "react";
import { Alert, Pressable, RefreshControl, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { ActivityIndicator, Text } from "react-native-paper";
import { router, useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import axios from "axios";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "@/contexts/AuthContext";
import { fetchStaff } from "@/api/staff";
import { FilterDateField } from "@/components/FilterDateField";
import {
  AgentReportRow, createTopup, fetchAgentReport, fetchVoiceCalls, fetchVoiceNumbers, fetchVoiceRates, fetchVoiceStatus, fetchVoiceWallet,
  fetchWalletTransactions, TopupPayment, verifyTopup, VoiceCall, VoiceNumber, VoiceRate, VoiceStatus, VoiceWallet, WalletTransaction,
} from "@/api/voice";
import {
  callResult, CallTone, chargeText, durationText, EMPTY_FILTERS, filterCalls, formatDuration, formatMinor, latestCallByLead,
  OUTCOME_OPTIONS, outcomeLabel, retryableLeadIds, STATUS_FILTERS, toMinor,
} from "@/utils/voiceCall";

// Same light look as the WhatsApp, Leads and lead pages: white cards on light grey, deep green accent.
const UI = { bg: "rgba(240,242,245,0.7)", line: "#e9edef", ink: "#111b21", sub: "#667781", muted: "#8696a0", accent: "#008069", accentSoft: "#d8fdd2", accentInk: "#15603e", track: "#e9edef", field: "#f0f2f5" };
const PILL: Record<CallTone, { bg: string; fg: string }> = {
  ok: { bg: "#dcfce7", fg: "#15803d" }, bad: { bg: "#fde2e2", fg: "#b91c1c" }, warn: { bg: "#fef3c7", fg: "#92400e" },
  live: { bg: "#dbeafe", fg: "#1d4ed8" }, muted: { bg: "rgba(236,238,243,0.7)", fg: "#5b6275" },
};
const PRESETS = ["500", "1000", "2500", "5000"];

type TabKey = "history" | "agents" | "wallet" | "rates";

function errorText(error: unknown, fallback: string) {
  if (axios.isAxiosError(error)) {
    if (typeof error.response?.data?.error === "string") return error.response.data.error;
    if (error.response?.status === 403) return "You don't have permission to view this.";
  }
  return fallback;
}

// Razorpay's checkout is a native add-on: it exists in the development / release build, not in Expo Go.
interface RazorpayModule { open: (options: Record<string, unknown>) => Promise<TopupPayment> }
function loadRazorpay(): RazorpayModule | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const module = require("react-native-razorpay");
    return (module.default || module) as RazorpayModule;
  } catch { return null; }
}

function Pill({ tone, label }: { tone: CallTone; label: string }) {
  return <View style={[styles.pill, { backgroundColor: PILL[tone].bg }]}><Text style={[styles.pillText, { color: PILL[tone].fg }]}>{label}</Text></View>;
}

function Message({ text, onRetry, icon = "information-circle-outline" }: { text: string; onRetry?: () => void; icon?: React.ComponentProps<typeof Ionicons>["name"] }) {
  return (
    <View style={styles.messageBox}>
      <View style={styles.messageIcon}><Ionicons name={icon} size={26} color={UI.accent} /></View>
      <Text style={styles.messageText}>{text}</Text>
      {onRetry ? <Pressable onPress={onRetry} hitSlop={8} style={styles.messageRetry}><Text style={styles.messageRetryText}>Try again</Text></Pressable> : null}
    </View>
  );
}

// ---- History ------------------------------------------------------------------------------------------------------

type FilterKey = "agent" | "status" | "outcome" | "date";

// Steady avatar colour per number, so the same customer looks the same every time.
const AVATAR_COLORS = ["#25a3e6", "#e6735c", "#8e6be0", "#2fb58f", "#e0a03a", "#d55c9a", "#4f8fe8", "#6f9b3a"];
function avatarFor(key: string) {
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) | 0;
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

// Call-log time like a phone's: the time today, "Yesterday", otherwise the date.
function callWhen(value?: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const time = date.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true }).toLowerCase();
  if (date >= today) return time;
  if (date.getTime() >= today.getTime() - 86400000) return `Yesterday, ${time}`;
  return `${date.toLocaleDateString("en-IN", { day: "numeric", month: "short" })}, ${time}`;
}

// The small arrow under the number: green out-arrow when connected, red when it failed, grey otherwise.
function callArrow(tone: CallTone): { icon: React.ComponentProps<typeof Ionicons>["name"]; color: string } {
  if (tone === "ok") return { icon: "arrow-up-outline", color: "#1daa61" };
  if (tone === "bad" || tone === "warn") return { icon: "arrow-up-outline", color: "#e5484d" };
  if (tone === "live") return { icon: "radio-button-on", color: "#1d4ed8" };
  return { icon: "arrow-up-outline", color: UI.muted };
}

function HistoryTab({ isAdmin, calls, names }: { isAdmin: boolean; calls: VoiceCall[]; names: Record<string, string> }) {
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [open, setOpen] = useState<FilterKey | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const all = useMemo(() => calls.filter((c) => c.status !== "authorized"), [calls]); // an unused authorization is not a call
  const rows = useMemo(() => filterCalls(all, filters), [all, filters]);
  const latest = useMemo(() => latestCallByLead(all), [all]);
  const retryIds = useMemo(() => new Set(retryableLeadIds(all)), [all]);
  const canRetry = (c: VoiceCall) => !!c.lead_id && latest.get(c.lead_id) === c && retryIds.has(c.lead_id);
  const retryable = rows.filter(canRetry);
  const agentIds = useMemo(() => [...new Set(all.map((c) => c.agent_id).filter(Boolean) as string[])], [all]);
  const chosen = retryable.filter((c) => selected.has(c.id));
  const connectedCount = useMemo(() => all.filter((c) => callResult(c).connected).length, [all]);

  const selects: { key: Exclude<FilterKey, "date">; label: string; value: string; set: (v: string) => void; options: { value: string; label: string }[] }[] = [
    ...(isAdmin && agentIds.length ? [{
      key: "agent" as const, label: "Agent", value: filters.agent, set: (v: string) => setFilters((f) => ({ ...f, agent: v })),
      options: [{ value: "", label: "All agents" }, ...agentIds.map((id) => ({ value: id, label: names[id] || "Agent" }))],
    }] : []),
    { key: "status", label: "Status", value: filters.status, set: (v) => setFilters((f) => ({ ...f, status: v })), options: [{ value: "", label: "Any status" }, ...STATUS_FILTERS] },
    { key: "outcome", label: "Outcome", value: filters.outcome, set: (v) => setFilters((f) => ({ ...f, outcome: v })), options: [{ value: "", label: "Any outcome" }, ...OUTCOME_OPTIONS] },
  ];
  const active = selects.find((item) => item.key === open);
  const filtered = !!(filters.agent || filters.status || filters.outcome || filters.from || filters.to);
  const dateSet = !!(filters.from || filters.to);

  function toggle(id: string) {
    setSelected((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }

  // Calls go out from the lead's own page; the first lead that needs a retry (the ticked ones, if any) opens there.
  function retryFailed() {
    const first = (chosen.length ? chosen : retryable)[0]?.lead_id;
    if (first) router.push(`/(app)/leads/${first}` as never);
  }

  if (!all.length) return <Message icon="call-outline" text="No calls yet. Open a lead and tap Call." />;

  return (
    <View style={styles.stack}>
      {/* At a glance: how many calls, how many got through, how many still need a retry. */}
      <View style={styles.summaryRow}>
        <View style={styles.summaryTile}><Text style={styles.summaryValue}>{all.length}</Text><Text style={styles.summaryLabel}>Calls</Text></View>
        <View style={styles.summaryTile}><Text style={[styles.summaryValue, { color: "#1daa61" }]}>{connectedCount}</Text><Text style={styles.summaryLabel}>Connected</Text></View>
        <View style={styles.summaryTile}><Text style={[styles.summaryValue, { color: retryable.length ? "#e5484d" : UI.ink }]}>{retryable.length}</Text><Text style={styles.summaryLabel}>To retry</Text></View>
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow} keyboardShouldPersistTaps="handled">
        {selects.map((item) => {
          const on = !!item.value;
          return (
            <Pressable key={item.key} onPress={() => setOpen(open === item.key ? null : item.key)} style={[styles.chip, (on || open === item.key) && styles.chipActive]} accessibilityRole="button" accessibilityState={{ expanded: open === item.key }}>
              <Text style={[styles.chipText, on && styles.chipTextActive]} numberOfLines={1}>{on ? item.options.find((o) => o.value === item.value)?.label : item.label}</Text>
              <Ionicons name={open === item.key ? "chevron-up" : "chevron-down"} size={13} color={on ? UI.accentInk : UI.sub} />
            </Pressable>
          );
        })}
        <Pressable onPress={() => setOpen(open === "date" ? null : "date")} style={[styles.chip, (dateSet || open === "date") && styles.chipActive]} accessibilityRole="button" accessibilityState={{ expanded: open === "date" }}>
          <Ionicons name="calendar-outline" size={13} color={dateSet ? UI.accentInk : UI.sub} />
          <Text style={[styles.chipText, dateSet && styles.chipTextActive]}>{dateSet ? "Dates set" : "Date"}</Text>
        </Pressable>
        {filtered ? (
          <Pressable onPress={() => { setFilters(EMPTY_FILTERS); setSelected(new Set()); setOpen(null); }} style={styles.chipClear} accessibilityRole="button">
            <Ionicons name="close" size={13} color={UI.sub} />
            <Text style={styles.chipText}>Clear</Text>
          </Pressable>
        ) : null}
      </ScrollView>

      {active ? (
        <View style={styles.optionsPanel}>
          {active.options.map((option, index) => (
            <Pressable key={option.value || "any"} onPress={() => { active.set(option.value); setOpen(null); }} style={[styles.optionRow, index > 0 && styles.optionDivider]}>
              <Text style={[styles.optionText, option.value === active.value && styles.optionTextActive]}>{option.label}</Text>
              {option.value === active.value ? <Ionicons name="checkmark" size={18} color={UI.accent} /> : null}
            </Pressable>
          ))}
        </View>
      ) : null}
      {open === "date" ? (
        <View style={[styles.optionsPanel, styles.datePanel]}>
          <View style={styles.dateCell}>
            <Text style={styles.filterLabel}>From</Text>
            <FilterDateField value={filters.from} onChange={(v) => setFilters((f) => ({ ...f, from: v }))} placeholder="dd-mm-yyyy" maximumDate={filters.to ? new Date(`${filters.to}T00:00:00`) : undefined} />
          </View>
          <View style={styles.dateCell}>
            <Text style={styles.filterLabel}>To</Text>
            <FilterDateField value={filters.to} onChange={(v) => setFilters((f) => ({ ...f, to: v }))} placeholder="dd-mm-yyyy" minimumDate={filters.from ? new Date(`${filters.from}T00:00:00`) : undefined} />
          </View>
        </View>
      ) : null}

      {retryable.length ? (
        <View style={styles.retryBanner}>
          <Ionicons name="alert-circle" size={20} color="#e5484d" />
          <Text style={styles.retryBannerText}>
            {chosen.length ? `${chosen.length} selected to retry` : `${retryable.length} call${retryable.length === 1 ? "" : "s"} didn't get through`}
          </Text>
          <Pressable onPress={retryFailed} style={styles.retryAll} accessibilityRole="button">
            <Ionicons name="refresh" size={14} color="#fff" />
            <Text style={styles.retryAllText}>Retry</Text>
          </Pressable>
        </View>
      ) : null}

      {rows.length === 0 ? (
        <Message icon="filter-outline" text="No calls match these filters." />
      ) : (
        <View style={styles.listCard}>
          {rows.map((call, index) => {
            const r = callResult(call);
            const retry = canRetry(call);
            const picked = selected.has(call.id);
            const arrow = callArrow(r.tone);
            const duration = durationText(call);
            const charge = chargeText(call);
            const openLead = () => { if (call.lead_id) router.push(`/(app)/leads/${call.lead_id}` as never); };
            return (
              <Pressable
                key={call.id} onPress={openLead} disabled={!call.lead_id}
                // Like picking chats in WhatsApp: long-press (or tap the avatar of) a failed call to tick it for "Retry".
                onLongPress={retry ? () => toggle(call.id) : undefined}
                style={({ pressed }) => [styles.callRow, picked && styles.callRowPicked, pressed && !picked && styles.callRowPressed]}
                accessibilityRole="button" accessibilityLabel={`${call.to_number}, ${r.label}, ${callWhen(call.started_at || call.created_at)}`}
              >
                <Pressable onPress={retry ? () => toggle(call.id) : openLead} hitSlop={4} accessibilityRole={retry ? "checkbox" : undefined} accessibilityState={retry ? { checked: picked } : undefined} accessibilityLabel={retry ? "Select for retry" : undefined}>
                  <View style={[styles.avatar, { backgroundColor: picked ? UI.accent : avatarFor(call.lead_id || call.to_number) }]}>
                    {picked ? <Ionicons name="checkmark" size={24} color="#fff" /> : <Ionicons name="person" size={22} color="#fff" />}
                  </View>
                </Pressable>
                <View style={[styles.callBody, index < rows.length - 1 && styles.callBodyDivider]}>
                  <View style={styles.callTop}>
                    <Text style={[styles.callNumber, (r.tone === "bad" || r.tone === "warn") && { color: "#e5484d" }]} numberOfLines={1}>{call.to_number}</Text>
                    <Pill tone={r.tone} label={r.label} />
                  </View>
                  <View style={styles.callMeta}>
                    <Ionicons name={arrow.icon} size={14} color={arrow.color} style={r.tone === "live" ? undefined : { transform: [{ rotate: "45deg" }] }} />
                    <Text style={styles.callMetaText} numberOfLines={1}>
                      {callWhen(call.started_at || call.created_at)}{duration && duration !== "—" ? ` · ${duration}` : ""}{charge && charge !== "—" ? ` · ${charge}` : ""}
                    </Text>
                  </View>
                  {(isAdmin && call.agent_id) || r.reason || r.outcome ? (
                    <Text style={styles.callSub} numberOfLines={1}>
                      {[isAdmin && call.agent_id ? names[call.agent_id] || "Agent" : "", r.reason, r.outcome ? outcomeLabel(r.outcome) : ""].filter(Boolean).join(" · ")}
                    </Text>
                  ) : null}
                </View>
                {call.lead_id ? (
                  <Pressable onPress={openLead} hitSlop={8} style={[styles.callAction, retry && styles.callActionRetry]} accessibilityRole="button" accessibilityLabel={retry ? "Retry from the lead's page" : "Open lead"}>
                    <Ionicons name={retry ? "refresh" : "call"} size={18} color={retry ? "#e5484d" : UI.accent} />
                  </Pressable>
                ) : null}
              </Pressable>
            );
          })}
        </View>
      )}
      <Text style={styles.footnote}>Showing {rows.length} of the latest {all.length} call{all.length === 1 ? "" : "s"}.</Text>
    </View>
  );
}

// ---- Agents -------------------------------------------------------------------------------------------------------

function AgentsTab({ rows }: { rows: AgentReportRow[] }) {
  if (!rows.length) return <Message icon="people-outline" text="No calls in the last 30 days." />;
  return (
    <View style={styles.stack}>
      <Text style={styles.sectionLabel}>Last 30 days</Text>
      {rows.map((r) => {
        const rate = Number(r.calls) ? Math.round((Number(r.connected) / Number(r.calls)) * 100) : 0;
        return (
          <View key={r.agent_id} style={styles.card}>
            <View style={styles.agentTop}>
              <View style={[styles.avatar, styles.avatarSmall, { backgroundColor: avatarFor(r.agent_id) }]}><Text style={styles.avatarLetter}>{(r.name || "?").charAt(0).toUpperCase()}</Text></View>
              <View style={{ flex: 1 }}>
                <Text style={styles.agentName} numberOfLines={1}>{r.name}</Text>
                <Text style={styles.detail}>{rate}% connected</Text>
              </View>
            </View>
            {/* Connection rate bar */}
            <View style={styles.rateTrack}><View style={[styles.rateFill, { width: `${Math.min(100, rate)}%` }]} /></View>
            <View style={styles.statRow}>
              <View style={styles.stat}><Text style={styles.statValue}>{r.calls}</Text><Text style={styles.statLabel}>Calls</Text></View>
              <View style={styles.stat}><Text style={styles.statValue}>{r.connected}</Text><Text style={styles.statLabel}>Connected</Text></View>
              <View style={styles.stat}><Text style={styles.statValue}>{formatDuration(Number(r.billable_seconds))}</Text><Text style={styles.statLabel}>Talk time</Text></View>
              <View style={styles.stat}><Text style={styles.statValue}>{formatMinor(r.spend_minor, r.currency)}</Text><Text style={styles.statLabel}>Spend</Text></View>
            </View>
          </View>
        );
      })}
    </View>
  );
}

// ---- Wallet -------------------------------------------------------------------------------------------------------

// Money coming into the wallet (top-ups, refunds, released holds) versus money going out to calls.
const isCredit = (type: string) => /top.?up|recharge|credit|refund|release|bonus/i.test(type);

function WalletTab({ wallet, transactions, transactionsError, isAdmin, onChanged }: { wallet: VoiceWallet | null; transactions: WalletTransaction[]; transactionsError?: string; isAdmin: boolean; onChanged: () => void }) {
  const { user } = useAuth();
  const [amount, setAmount] = useState("1000");
  const [busy, setBusy] = useState(false);
  const minor = toMinor(amount);

  async function pay() {
    if (!wallet || !minor || minor === "0") { Alert.alert("Enter an amount", "Enter a valid amount to add."); return; }
    const Razorpay = loadRazorpay();
    if (!Razorpay) { Alert.alert("Payments aren't available here", "Recharging needs the installed CurveLead app. It doesn't work in Expo Go."); return; }
    setBusy(true);
    try {
      const order = await createTopup(minor);
      let payment: TopupPayment;
      try {
        payment = await Razorpay.open({
          key: order.keyId, order_id: order.orderId, amount: order.amount, currency: order.currency,
          name: "CurveLead", description: "Calling wallet recharge",
          prefill: { name: user?.name || "", email: user?.email || "" }, theme: { color: UI.accent },
        });
      } catch (checkoutError) {
        const reason = checkoutError as { code?: number; description?: string };
        if (reason?.code === 0 || /cancel/i.test(reason?.description || "")) return; // closing the sheet isn't an error
        Alert.alert("Payment failed", reason?.description || "The payment could not be completed. Please try again.");
        return;
      }
      try {
        // The balance changes only once the server has confirmed the payment with Razorpay.
        const result = await verifyTopup(payment);
        Alert.alert(result.result === "pending" ? "Payment received" : "Wallet recharged", result.result === "pending" ? "Your balance will update as soon as it is confirmed." : "Your calling wallet has been topped up.");
        onChanged();
      } catch (verifyError) {
        Alert.alert("Payment received, not confirmed", `${errorText(verifyError, "We couldn't confirm it yet.")}\n\nIf money was taken, contact support with payment ID ${payment.razorpay_payment_id}.`);
      }
    } catch (startError) {
      Alert.alert("Couldn't start the payment", errorText(startError, "Please try again."));
    } finally { setBusy(false); }
  }

  if (!wallet) return <Message icon="wallet-outline" text="No calling wallet yet. Contact support to enable calling." />;
  return (
    <View style={styles.stack}>
      <View style={styles.balanceHero}>
        <View style={styles.balanceHeroTop}>
          <Ionicons name="wallet" size={18} color="rgba(255,255,255,0.85)" />
          <Text style={styles.balanceHeroLabel}>Available balance</Text>
        </View>
        <Text style={styles.balanceHeroValue}>{formatMinor(wallet.available_balance, wallet.currency)}</Text>
        <View style={styles.balanceHeroFoot}>
          <Ionicons name="lock-closed-outline" size={13} color="rgba(255,255,255,0.8)" />
          <Text style={styles.balanceHeroSub}>{formatMinor(wallet.reserved_balance, wallet.currency)} reserved for calls in progress</Text>
        </View>
      </View>

      {isAdmin ? (
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Add money</Text>
          <Text style={styles.detail}>Amount in {wallet.currency}</Text>
          <View style={styles.amountBox}>
            <Text style={styles.amountPrefix}>{wallet.currency === "INR" ? "₹" : wallet.currency}</Text>
            <TextInput value={amount} onChangeText={setAmount} keyboardType="decimal-pad" style={styles.amountInput} accessibilityLabel="Amount" placeholder="0" placeholderTextColor={UI.muted} />
          </View>
          <View style={styles.presetRow}>
            {PRESETS.map((preset) => (
              <Pressable key={preset} onPress={() => setAmount(preset)} style={[styles.preset, amount === preset && styles.presetActive]} accessibilityRole="button" accessibilityState={{ selected: amount === preset }}>
                <Text style={[styles.presetText, amount === preset && styles.presetTextActive]}>+{Number(preset).toLocaleString("en-IN")}</Text>
              </Pressable>
            ))}
          </View>
          <Pressable onPress={pay} disabled={busy || !minor} style={[styles.payBtn, (busy || !minor) && { opacity: 0.6 }]} accessibilityRole="button">
            {busy ? <ActivityIndicator color="#fff" size="small" /> : <Text style={styles.payText}>Pay {minor ? formatMinor(minor, wallet.currency) : ""}</Text>}
          </Pressable>
        </View>
      ) : null}

      <Text style={styles.sectionLabel}>Wallet activity</Text>
      {transactions.length ? (
        <View style={styles.listCard}>
          {transactions.map((tx, index) => {
            const credit = isCredit(tx.transaction_type);
            return (
              <View key={tx.id} style={styles.txRow}>
                <View style={[styles.txIcon, { backgroundColor: credit ? "rgba(231,246,241,0.62)" : "rgba(253,238,238,0.62)" }]}>
                  <Ionicons name={credit ? "arrow-down" : "call-outline"} size={17} color={credit ? "#1daa61" : "#e5484d"} />
                </View>
                <View style={[styles.txBody, index < transactions.length - 1 && styles.callBodyDivider]}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.txType} numberOfLines={1}>{tx.transaction_type.replace(/_/g, " ")}</Text>
                    <Text style={styles.detail}>{new Date(tx.created_at).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true })}</Text>
                  </View>
                  <Text style={[styles.txAmount, credit && { color: "#1daa61" }]}>{formatMinor(tx.amount, tx.currency)}</Text>
                </View>
              </View>
            );
          })}
        </View>
      ) : <Text style={styles.footnote}>{transactionsError || "No wallet activity yet."}</Text>}
    </View>
  );
}

// ---- Rates --------------------------------------------------------------------------------------------------------

function RatesTab({ numbers, rates, numbersError, ratesError }: { numbers: VoiceNumber[]; rates: VoiceRate[]; numbersError?: string; ratesError?: string }) {
  return (
    <View style={styles.stack}>
      <Text style={styles.sectionLabel}>Your caller IDs</Text>
      {numbers.length ? (
        <View style={styles.listCard}>
          {numbers.map((n, index) => (
            <View key={n.id} style={styles.txRow}>
              <View style={[styles.txIcon, { backgroundColor: "rgba(231,246,241,0.62)" }]}><Ionicons name="call" size={16} color={UI.accent} /></View>
              <View style={[styles.txBody, index < numbers.length - 1 && styles.callBodyDivider]}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.number}>{n.phone_number_e164}</Text>
                  <Text style={styles.detail}>{n.country_code}</Text>
                </View>
                <Pill tone={n.verification_status === "verified" ? "ok" : "warn"} label={n.verification_status === "verified" ? "Verified" : n.verification_status.replace(/_/g, " ")} />
              </View>
            </View>
          ))}
        </View>
      ) : <Message icon="call-outline" text={numbersError || "No caller IDs yet. Caller IDs are added and verified by CurveLead support."} />}

      <Text style={[styles.sectionLabel, { marginTop: 6 }]}>Countries &amp; rates</Text>
      {rates.length ? (
        <View style={styles.listCard}>
          {rates.map((rate, index) => (
            <View key={`${rate.destination_country}-${rate.call_type}-${index}`} style={styles.txRow}>
              <View style={[styles.txIcon, { backgroundColor: UI.field }]}><Ionicons name="globe-outline" size={17} color={UI.sub} /></View>
              <View style={[styles.txBody, index < rates.length - 1 && styles.callBodyDivider]}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.number}>{rate.destination_country} · +{rate.destination_prefix}</Text>
                  <Text style={styles.detail}>{rate.call_type === "any" ? "Any type" : rate.call_type.replace(/_/g, " ")} · billed every {rate.billing_increment_seconds}s</Text>
                </View>
                <Text style={styles.rateValue}>{rate.display}</Text>
              </View>
            </View>
          ))}
        </View>
      ) : <Message icon="globe-outline" text={ratesError || "No routes are enabled for your workspace yet. Countries are enabled after provider and compliance review."} />}
    </View>
  );
}

// ---- Screen -------------------------------------------------------------------------------------------------------

export default function CallingScreen() {
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const isAdmin = user?.role === "admin" || user?.role === "super_admin";
  const [tab, setTab] = useState<TabKey>("history");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState<Record<string, string>>({});
  const [calls, setCalls] = useState<VoiceCall[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [wallet, setWallet] = useState<VoiceWallet | null>(null);
  const [transactions, setTransactions] = useState<WalletTransaction[]>([]);
  const [numbers, setNumbers] = useState<VoiceNumber[]>([]);
  const [rates, setRates] = useState<VoiceRate[]>([]);
  const [report, setReport] = useState<AgentReportRow[]>([]);
  const [status, setStatus] = useState<VoiceStatus | null>(null);

  // Each request is independent: one failing (or the workspace not having calling set up) never blanks the others.
  // They run in two small waves (not eight one-by-one calls, and not all at once, so the server's rate limit isn't burst):
  // the first wave is what the History tab shows, so the screen appears after it while the rest fills in.
  const load = useCallback(async () => {
    const problems: Record<string, string> = {};
    // A failed request is recorded under its own name, so a tab can say "couldn't load" instead of looking empty.
    const run = async <T,>(key: string, fn: () => Promise<T>, apply: (value: T) => void) => {
      try { apply(await fn()); } catch (e) { problems[key] = errorText(e, "Couldn't load this. Please try again."); }
    };
    await Promise.all([
      run("status", fetchVoiceStatus, setStatus),
      run("wallet", fetchVoiceWallet, setWallet),
      run("calls", () => fetchVoiceCalls(200), setCalls),
    ]);
    setFailed({ ...problems });
    setLoading(false); setRefreshing(false);
    await Promise.all([
      run("transactions", fetchWalletTransactions, setTransactions),
      run("numbers", fetchVoiceNumbers, setNumbers),
      run("rates", fetchVoiceRates, setRates),
      ...(isAdmin ? [
        run("report", fetchAgentReport, setReport),
        run("names", fetchStaff, (staff) => setNames(Object.fromEntries(staff.map((member) => [member.id, member.name])))),
      ] : []),
    ]);
    setFailed({ ...problems });
  }, [isAdmin]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const retry = () => { setLoading(true); load(); };

  const tabs: { key: TabKey; label: string }[] = [
    { key: "history", label: "Calls" }, ...(isAdmin ? [{ key: "agents" as const, label: "Agents" }] : []),
    { key: "wallet", label: "Wallet" }, { key: "rates", label: "Numbers & rates" },
  ];

  return (
    <View style={styles.screen}>
      <View style={[styles.header, { paddingTop: insets.top + 6 }]}>
        <Pressable onPress={() => router.back()} style={styles.backBtn} hitSlop={10} accessibilityRole="button" accessibilityLabel="Back"><Ionicons name="arrow-back" size={24} color={UI.ink} /></Pressable>
        <Text style={styles.title}>Calling</Text>
        {wallet ? (
          <Pressable onPress={() => setTab("wallet")} style={styles.walletPill} accessibilityRole="button" accessibilityLabel={`Wallet balance ${formatMinor(wallet.available_balance, wallet.currency)}. Open wallet`}>
            <Ionicons name="wallet-outline" size={15} color={UI.accentInk} />
            <Text style={styles.walletValue}>{formatMinor(wallet.available_balance, wallet.currency)}</Text>
          </Pressable>
        ) : null}
      </View>

      {/* Underline tabs, as in WhatsApp. They scroll sideways when they don't fit. */}
      <View style={styles.tabBar}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabRow}>
          {tabs.map((item) => {
            const on = tab === item.key;
            return (
              <Pressable key={item.key} onPress={() => setTab(item.key)} style={[styles.tab, on && styles.tabActive]} accessibilityRole="tab" accessibilityState={{ selected: on }}>
                <Text style={[styles.tabText, on && styles.tabTextActive]}>{item.label}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      <ScrollView automaticallyAdjustKeyboardInsets
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 120 }]} showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} tintColor={UI.accent} colors={[UI.accent]} />}
        keyboardShouldPersistTaps="handled"
      >
        {loading ? <ActivityIndicator color={UI.accent} style={{ marginTop: 40 }} /> : (
          <>
            {status && !status.enabled ? <View style={styles.notice}><Ionicons name="information-circle" size={18} color="#8a6d3b" /><Text style={styles.noticeText}>Calling isn&apos;t switched on for your workspace yet. Contact CurveLead support to enable it.</Text></View> : null}
            {status?.enabled && !status.canCall ? <View style={styles.notice}><Ionicons name="information-circle" size={18} color="#8a6d3b" /><Text style={styles.noticeText}>Your account can view calling, but isn&apos;t allowed to place calls. Ask an admin for access.</Text></View> : null}
            {tab === "history" ? (failed.calls && !calls.length ? <Message icon="cloud-offline-outline" text={failed.calls} onRetry={retry} /> : <HistoryTab isAdmin={isAdmin} calls={calls} names={names} />) : null}
            {tab === "agents" ? (failed.report && !report.length ? <Message icon="cloud-offline-outline" text={failed.report} onRetry={retry} /> : <AgentsTab rows={report} />) : null}
            {tab === "wallet" ? (failed.wallet && !wallet ? <Message icon="cloud-offline-outline" text={failed.wallet} onRetry={retry} /> : <WalletTab wallet={wallet} transactions={transactions} transactionsError={transactions.length ? undefined : failed.transactions} isAdmin={isAdmin} onChanged={load} />) : null}
            {tab === "rates" ? <RatesTab numbers={numbers} rates={rates} numbersError={numbers.length ? undefined : failed.numbers} ratesError={rates.length ? undefined : failed.rates} /> : null}
          </>
        )}
      </ScrollView>
    </View>
  );
}

const shadow = { shadowColor: "#0b141a", shadowOpacity: 0.05, shadowRadius: 3, shadowOffset: { width: 0, height: 1 }, elevation: 1 } as const;

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: UI.bg },
  header: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, paddingBottom: 6, backgroundColor: "rgba(255,255,255,0.72)" },
  backBtn: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  title: { flex: 1, color: UI.ink, fontSize: 21, fontFamily: "Inter_700Bold" },
  walletPill: { flexDirection: "row", alignItems: "center", gap: 6, borderRadius: 999, backgroundColor: UI.accentSoft, paddingHorizontal: 12, height: 34 },
  walletValue: { color: UI.accentInk, fontSize: 14, fontFamily: "Inter_700Bold" },

  tabBar: { backgroundColor: "rgba(255,255,255,0.72)", borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: UI.line, ...shadow },
  tabRow: { paddingHorizontal: 8 },
  tab: { height: 46, paddingHorizontal: 16, alignItems: "center", justifyContent: "center", borderBottomWidth: 3, borderBottomColor: "transparent" },
  tabActive: { borderBottomColor: UI.accent },
  tabText: { color: UI.sub, fontSize: 14, fontFamily: "Inter_600SemiBold" },
  tabTextActive: { color: UI.accent, fontFamily: "Inter_700Bold" },

  content: { padding: 12, gap: 10 },
  stack: { gap: 10 },
  card: { backgroundColor: "rgba(255,255,255,0.72)", borderRadius: 14, padding: 16, ...shadow },
  listCard: { backgroundColor: "rgba(255,255,255,0.72)", borderRadius: 14, overflow: "hidden", ...shadow },
  sectionLabel: { color: UI.accent, fontSize: 12, fontFamily: "Inter_700Bold", textTransform: "uppercase", letterSpacing: 0.8, marginTop: 4, marginLeft: 4 },
  number: { color: UI.ink, fontSize: 15, fontFamily: "Inter_600SemiBold" },
  detail: { color: UI.sub, fontSize: 12.5, marginTop: 3 },
  pill: { borderRadius: 999, paddingHorizontal: 9, paddingVertical: 3 },
  pillText: { fontSize: 10.5, fontFamily: "Inter_700Bold" },

  // History
  summaryRow: { flexDirection: "row", gap: 10 },
  summaryTile: { flex: 1, backgroundColor: "rgba(255,255,255,0.72)", borderRadius: 14, paddingVertical: 12, alignItems: "center", ...shadow },
  summaryValue: { color: UI.ink, fontSize: 22, fontFamily: "Inter_700Bold" },
  summaryLabel: { color: UI.sub, fontSize: 12, marginTop: 2 },
  chipRow: { gap: 8, paddingVertical: 2, alignItems: "center" },
  chip: { flexDirection: "row", alignItems: "center", gap: 5, height: 34, paddingHorizontal: 13, borderRadius: 999, backgroundColor: "rgba(255,255,255,0.72)", borderWidth: 1, borderColor: UI.line },
  chipActive: { backgroundColor: UI.accentSoft, borderColor: UI.accentSoft },
  chipText: { color: UI.sub, fontSize: 13, fontFamily: "Inter_600SemiBold", maxWidth: 140 },
  chipTextActive: { color: UI.accentInk },
  chipClear: { flexDirection: "row", alignItems: "center", gap: 4, height: 34, paddingHorizontal: 10 },
  filterLabel: { color: UI.sub, fontSize: 12, marginBottom: 5 },
  optionsPanel: { backgroundColor: "rgba(255,255,255,0.72)", borderRadius: 14, overflow: "hidden", ...shadow },
  optionRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, height: 46 },
  optionDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: UI.line },
  optionText: { color: UI.ink, fontSize: 14.5 },
  optionTextActive: { color: UI.accent, fontFamily: "Inter_700Bold" },
  datePanel: { flexDirection: "row", gap: 10, padding: 12 },
  dateCell: { flex: 1 },
  retryBanner: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: "rgba(255,245,245,0.62)", borderRadius: 14, borderWidth: 1, borderColor: "#f6c4c4", paddingLeft: 12, paddingRight: 8, paddingVertical: 8 },
  retryBannerText: { flex: 1, color: "#9f1c1c", fontSize: 13, fontFamily: "Inter_600SemiBold" },
  retryAll: { flexDirection: "row", alignItems: "center", gap: 6, height: 34, paddingHorizontal: 14, borderRadius: 999, backgroundColor: "#e5484d" },
  retryAllText: { color: "#fff", fontSize: 13, fontFamily: "Inter_700Bold" },
  callRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 14, paddingRight: 10, backgroundColor: "rgba(255,255,255,0.72)" },
  callRowPicked: { backgroundColor: "rgba(231,246,241,0.62)" },
  callRowPressed: { backgroundColor: "rgba(245,246,246,0.62)" },
  avatar: { width: 46, height: 46, borderRadius: 23, alignItems: "center", justifyContent: "center" },
  avatarSmall: { width: 42, height: 42, borderRadius: 21 },
  avatarLetter: { color: "#fff", fontSize: 17, fontFamily: "Inter_600SemiBold" },
  callBody: { flex: 1, minWidth: 0, paddingVertical: 12 },
  callBodyDivider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: UI.line },
  callTop: { flexDirection: "row", alignItems: "center", gap: 8 },
  callNumber: { flexShrink: 1, color: UI.ink, fontSize: 15.5, fontFamily: "Inter_600SemiBold" },
  callMeta: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 3 },
  callMetaText: { flexShrink: 1, color: UI.sub, fontSize: 13 },
  callSub: { color: UI.muted, fontSize: 12, marginTop: 2 },
  callAction: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(231,246,241,0.62)" },
  callActionRetry: { backgroundColor: "rgba(253,238,238,0.62)" },

  // Agents
  agentTop: { flexDirection: "row", alignItems: "center", gap: 12 },
  agentName: { color: UI.ink, fontSize: 16, fontFamily: "Inter_600SemiBold" },
  rateTrack: { height: 6, borderRadius: 3, backgroundColor: UI.track, marginTop: 12, overflow: "hidden" },
  rateFill: { height: 6, borderRadius: 3, backgroundColor: "#25d366" },
  statRow: { flexDirection: "row", marginTop: 12, gap: 6 },
  stat: { flex: 1, backgroundColor: UI.field, borderRadius: 10, paddingVertical: 8, alignItems: "center" },
  statValue: { color: UI.ink, fontSize: 14, fontFamily: "Inter_700Bold" },
  statLabel: { color: UI.sub, fontSize: 11, marginTop: 2 },

  // Wallet
  balanceHero: { backgroundColor: UI.accent, borderRadius: 18, padding: 18 },
  balanceHeroTop: { flexDirection: "row", alignItems: "center", gap: 8 },
  balanceHeroLabel: { color: "rgba(255,255,255,0.85)", fontSize: 13, fontFamily: "Inter_600SemiBold" },
  balanceHeroValue: { color: "#fff", fontSize: 34, fontFamily: "Inter_700Bold", marginTop: 6 },
  balanceHeroFoot: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 10, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: "rgba(255,255,255,0.3)" },
  balanceHeroSub: { color: "rgba(255,255,255,0.85)", fontSize: 12.5 },
  sectionTitle: { color: UI.ink, fontSize: 16, fontFamily: "Inter_700Bold" },
  amountBox: { flexDirection: "row", alignItems: "center", gap: 6, height: 54, borderRadius: 12, backgroundColor: UI.field, paddingHorizontal: 14, marginTop: 10 },
  amountPrefix: { color: UI.sub, fontSize: 20, fontFamily: "Inter_600SemiBold" },
  amountInput: { flex: 1, color: UI.ink, fontSize: 22, fontFamily: "Inter_700Bold", paddingVertical: 0 },
  presetRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 },
  preset: { height: 36, paddingHorizontal: 16, borderRadius: 18, borderWidth: 1, borderColor: UI.line, backgroundColor: "rgba(255,255,255,0.72)", alignItems: "center", justifyContent: "center" },
  presetActive: { backgroundColor: UI.accentSoft, borderColor: UI.accentSoft },
  presetText: { color: UI.sub, fontSize: 13, fontFamily: "Inter_600SemiBold" },
  presetTextActive: { color: UI.accentInk },
  payBtn: { height: 50, borderRadius: 999, backgroundColor: UI.accent, alignItems: "center", justifyContent: "center", marginTop: 14 },
  payText: { color: "#fff", fontSize: 15, fontFamily: "Inter_700Bold" },
  txRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 14 },
  txIcon: { width: 38, height: 38, borderRadius: 19, alignItems: "center", justifyContent: "center" },
  txBody: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 12, paddingRight: 14 },
  txType: { color: UI.ink, fontSize: 15, fontFamily: "Inter_600SemiBold", textTransform: "capitalize" },
  txAmount: { color: UI.ink, fontSize: 15, fontFamily: "Inter_700Bold" },
  rateValue: { color: UI.accentInk, fontSize: 14, fontFamily: "Inter_700Bold" },

  notice: { flexDirection: "row", alignItems: "flex-start", gap: 8, backgroundColor: "#ffeecd", borderRadius: 12, padding: 12 },
  noticeText: { flex: 1, color: "#6b5428", fontSize: 13, lineHeight: 18 },
  messageBox: { alignItems: "center", gap: 10, paddingVertical: 32, paddingHorizontal: 20 },
  messageIcon: { width: 56, height: 56, borderRadius: 28, backgroundColor: "rgba(231,246,241,0.62)", alignItems: "center", justifyContent: "center" },
  messageText: { color: UI.sub, fontSize: 14, textAlign: "center", lineHeight: 20 },
  messageRetry: { marginTop: 4, backgroundColor: UI.accent, borderRadius: 999, paddingHorizontal: 18, paddingVertical: 9 },
  messageRetryText: { color: "#fff", fontSize: 13, fontFamily: "Inter_700Bold" },
  footnote: { color: UI.muted, fontSize: 12, textAlign: "center", marginTop: 4 },
});
