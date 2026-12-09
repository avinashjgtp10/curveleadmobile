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

// Lavender page, white cards, indigo actions (same look as the website's Calling page on a phone).
const UI = { bg: "#f6f5fb", line: "#e7e5f1", ink: "#12142b", sub: "#5f6480", muted: "#8b8fa8", accent: "#4f46e5", accentSoft: "#eceafc", track: "#e6e7ec" };
const PILL: Record<CallTone, { bg: string; fg: string }> = {
  ok: { bg: "#dcfce7", fg: "#15803d" }, bad: { bg: "#fde2e2", fg: "#b91c1c" }, warn: { bg: "#fef3c7", fg: "#92400e" },
  live: { bg: "#dbeafe", fg: "#1d4ed8" }, muted: { bg: "#eceef3", fg: "#5b6275" },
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

function Message({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return (
    <View style={styles.messageBox}>
      <Text style={styles.messageText}>{text}</Text>
      {onRetry ? <Pressable onPress={onRetry} hitSlop={8}><Text style={styles.link}>Try again</Text></Pressable> : null}
    </View>
  );
}

// ---- History ------------------------------------------------------------------------------------------------------

type FilterKey = "agent" | "status" | "outcome";

// Table column widths, in the website's order: When, Lead, Agent, Number, Status, Duration, Charge, Outcome.
const COL = { check: 34, when: 150, lead: 84, agent: 110, number: 130, status: 136, duration: 76, charge: 84, outcome: 116, action: 64 };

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

  const selects: { key: FilterKey; label: string; value: string; set: (v: string) => void; options: { value: string; label: string }[] }[] = [
    ...(isAdmin && agentIds.length ? [{
      key: "agent" as const, label: "Agent", value: filters.agent, set: (v: string) => setFilters((f) => ({ ...f, agent: v })),
      options: [{ value: "", label: "All agents" }, ...agentIds.map((id) => ({ value: id, label: names[id] || "Agent" }))],
    }] : []),
    { key: "status", label: "Status", value: filters.status, set: (v) => setFilters((f) => ({ ...f, status: v })), options: [{ value: "", label: "Any status" }, ...STATUS_FILTERS] },
    { key: "outcome", label: "Outcome", value: filters.outcome, set: (v) => setFilters((f) => ({ ...f, outcome: v })), options: [{ value: "", label: "Any outcome" }, ...OUTCOME_OPTIONS] },
  ];
  const active = selects.find((item) => item.key === open);
  const filtered = !!(filters.agent || filters.status || filters.outcome || filters.from || filters.to);

  function toggle(id: string) {
    setSelected((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }

  // Calls go out from the lead's own page; the first lead that needs a retry (the ticked ones, if any) opens there.
  function retryFailed() {
    const first = (chosen.length ? chosen : retryable)[0]?.lead_id;
    if (first) router.push(`/(app)/leads/${first}` as never);
  }

  if (!all.length) return <Message text="No calls yet. Open a lead and tap Call." />;

  return (
    <View style={styles.stack}>
      <View style={styles.filterGrid}>
        {selects.map((item) => (
          <View key={item.key} style={styles.filterCell}>
            <Text style={styles.filterLabel}>{item.label}</Text>
            <Pressable onPress={() => setOpen(open === item.key ? null : item.key)} style={[styles.select, (item.value || open === item.key) && styles.selectActive]} accessibilityRole="button">
              <Text style={styles.selectText} numberOfLines={1}>{item.options.find((o) => o.value === item.value)?.label || item.options[0].label}</Text>
              <Ionicons name={open === item.key ? "chevron-up" : "chevron-down"} size={14} color={UI.muted} />
            </Pressable>
          </View>
        ))}
        <View style={styles.filterCell}>
          <Text style={styles.filterLabel}>From</Text>
          <FilterDateField value={filters.from} onChange={(v) => setFilters((f) => ({ ...f, from: v }))} placeholder="dd-mm-yyyy" maximumDate={filters.to ? new Date(`${filters.to}T00:00:00`) : undefined} />
        </View>
        <View style={styles.filterCell}>
          <Text style={styles.filterLabel}>To</Text>
          <FilterDateField value={filters.to} onChange={(v) => setFilters((f) => ({ ...f, to: v }))} placeholder="dd-mm-yyyy" minimumDate={filters.from ? new Date(`${filters.from}T00:00:00`) : undefined} />
        </View>
      </View>
      {active ? (
        <View style={styles.optionsPanel}>
          {active.options.map((option) => (
            <Pressable key={option.value || "any"} onPress={() => { active.set(option.value); setOpen(null); }} style={styles.optionRow}>
              <Text style={[styles.optionText, option.value === active.value && styles.optionTextActive]}>{option.label}</Text>
              {option.value === active.value ? <Ionicons name="checkmark" size={16} color={UI.accent} /> : null}
            </Pressable>
          ))}
        </View>
      ) : null}

      <View style={styles.retryRow}>
        {filtered ? <Pressable onPress={() => { setFilters(EMPTY_FILTERS); setSelected(new Set()); }} hitSlop={8}><Text style={styles.link}>Clear filters</Text></Pressable> : <View />}
        <Pressable onPress={retryFailed} disabled={!retryable.length} style={[styles.retryAll, !retryable.length && { opacity: 0.4 }]} accessibilityRole="button">
          <Ionicons name="refresh" size={15} color="#fff" />
          <Text style={styles.retryAllText}>Retry failed ({chosen.length || retryable.length})</Text>
        </Pressable>
      </View>

      {rows.length === 0 ? (
        <View style={styles.messageBox}><Text style={styles.messageText}>No calls match these filters.</Text></View>
      ) : (
        <View style={styles.tableCard}>
          <ScrollView horizontal showsHorizontalScrollIndicator>
            <View>
              <View style={[styles.tr, styles.thRow]}>
                <View style={{ width: COL.check }} />
                <Text style={[styles.th, { width: COL.when }]}>When</Text>
                <Text style={[styles.th, { width: COL.lead }]}>Lead</Text>
                <Text style={[styles.th, { width: COL.agent }]}>Agent</Text>
                <Text style={[styles.th, { width: COL.number }]}>Number</Text>
                <Text style={[styles.th, { width: COL.status }]}>Status</Text>
                <Text style={[styles.th, { width: COL.duration }]}>Duration</Text>
                <Text style={[styles.th, { width: COL.charge }]}>Charge</Text>
                <Text style={[styles.th, { width: COL.outcome }]}>Outcome</Text>
                <View style={{ width: COL.action }} />
              </View>
              {rows.map((call) => {
                const r = callResult(call);
                const when = call.started_at ? new Date(call.started_at).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true }) : "—";
                const retry = canRetry(call);
                return (
                  <View key={call.id} style={[styles.tr, styles.tdRow]}>
                    <View style={{ width: COL.check, alignItems: "center" }}>
                      {retry ? (
                        <Pressable onPress={() => toggle(call.id)} hitSlop={8} accessibilityRole="checkbox" accessibilityState={{ checked: selected.has(call.id) }} accessibilityLabel="Select for retry">
                          <Ionicons name={selected.has(call.id) ? "checkbox" : "square-outline"} size={18} color={selected.has(call.id) ? UI.accent : UI.muted} />
                        </Pressable>
                      ) : null}
                    </View>
                    <Text style={[styles.td, { width: COL.when }]}>{when}</Text>
                    <View style={{ width: COL.lead }}>
                      {call.lead_id ? <Pressable onPress={() => router.push(`/(app)/leads/${call.lead_id}` as never)} hitSlop={6}><Text style={styles.tdLink}>Open lead</Text></Pressable> : <Text style={styles.td}>—</Text>}
                    </View>
                    <Text style={[styles.td, { width: COL.agent }]} numberOfLines={1}>{call.agent_id ? names[call.agent_id] || "Agent" : "—"}</Text>
                    <Text style={[styles.td, { width: COL.number }]}>{call.to_number}</Text>
                    <View style={{ width: COL.status, alignItems: "flex-start" }}>
                      <Pill tone={r.tone} label={r.label} />
                      {r.reason ? <Text style={styles.tdSub}>{r.reason}</Text> : null}
                    </View>
                    <Text style={[styles.td, { width: COL.duration }]}>{durationText(call)}</Text>
                    <Text style={[styles.td, { width: COL.charge }]}>{chargeText(call)}</Text>
                    <Text style={[styles.td, { width: COL.outcome }]} numberOfLines={1}>{r.outcome ? outcomeLabel(r.outcome) : ""}</Text>
                    <View style={{ width: COL.action, alignItems: "flex-end" }}>
                      {retry ? <Pressable onPress={() => router.push(`/(app)/leads/${call.lead_id}` as never)} hitSlop={6} accessibilityRole="button"><Text style={styles.tdLink}>Retry</Text></Pressable> : null}
                    </View>
                  </View>
                );
              })}
            </View>
          </ScrollView>
        </View>
      )}
      <Text style={styles.footnote}>Showing {rows.length} of the latest {all.length} call{all.length === 1 ? "" : "s"}.</Text>
    </View>
  );
}

// ---- Agents -------------------------------------------------------------------------------------------------------

function AgentsTab({ rows }: { rows: AgentReportRow[] }) {
  if (!rows.length) return <Message text="No calls in the last 30 days." />;
  return (
    <View style={styles.stack}>
      {rows.map((r) => (
        <View key={r.agent_id} style={styles.card}>
          <Text style={styles.number}>{r.name}</Text>
          <View style={styles.statRow}>
            <View style={styles.stat}><Text style={styles.statValue}>{r.calls}</Text><Text style={styles.statLabel}>Calls</Text></View>
            <View style={styles.stat}><Text style={styles.statValue}>{r.connected}</Text><Text style={styles.statLabel}>Connected</Text></View>
            <View style={styles.stat}><Text style={styles.statValue}>{formatDuration(Number(r.billable_seconds))}</Text><Text style={styles.statLabel}>Talk time</Text></View>
            <View style={styles.stat}><Text style={styles.statValue}>{formatMinor(r.spend_minor, r.currency)}</Text><Text style={styles.statLabel}>Spend</Text></View>
          </View>
        </View>
      ))}
    </View>
  );
}

// ---- Wallet -------------------------------------------------------------------------------------------------------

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

  if (!wallet) return <Message text="No calling wallet yet. Contact support to enable calling." />;
  return (
    <View style={styles.stack}>
      <View style={styles.balanceRow}>
        <View style={[styles.card, styles.balanceCard]}><Text style={styles.statLabel}>Available</Text><Text style={styles.balance}>{formatMinor(wallet.available_balance, wallet.currency)}</Text></View>
        <View style={[styles.card, styles.balanceCard]}><Text style={styles.statLabel}>Reserved for calls</Text><Text style={styles.balance}>{formatMinor(wallet.reserved_balance, wallet.currency)}</Text></View>
      </View>

      {isAdmin ? (
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Recharge wallet ({wallet.currency})</Text>
          <View style={styles.presetRow}>
            {PRESETS.map((preset) => (
              <Pressable key={preset} onPress={() => setAmount(preset)} style={[styles.preset, amount === preset && styles.presetActive]}>
                <Text style={[styles.presetText, amount === preset && { color: "#fff" }]}>{preset}</Text>
              </Pressable>
            ))}
          </View>
          <TextInput value={amount} onChangeText={setAmount} keyboardType="decimal-pad" style={styles.amountInput} accessibilityLabel="Amount" placeholderTextColor={UI.muted} />
          <Pressable onPress={pay} disabled={busy || !minor} style={[styles.payBtn, (busy || !minor) && { opacity: 0.6 }]} accessibilityRole="button">
            {busy ? <ActivityIndicator color="#fff" size="small" /> : <Text style={styles.payText}>Pay {minor ? formatMinor(minor, wallet.currency) : ""}</Text>}
          </Pressable>
        </View>
      ) : null}

      {transactions.length ? transactions.map((tx) => (
        <View key={tx.id} style={[styles.card, styles.txRow]}>
          <View style={{ flex: 1 }}>
            <Text style={styles.txType}>{tx.transaction_type.replace(/_/g, " ")}</Text>
            <Text style={styles.detail}>{new Date(tx.created_at).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true })}</Text>
          </View>
          <Text style={styles.txAmount}>{formatMinor(tx.amount, tx.currency)}</Text>
        </View>
      )) : <Text style={styles.footnote}>{transactionsError || "No wallet activity yet."}</Text>}
    </View>
  );
}

// ---- Rates --------------------------------------------------------------------------------------------------------

function RatesTab({ numbers, rates, numbersError, ratesError }: { numbers: VoiceNumber[]; rates: VoiceRate[]; numbersError?: string; ratesError?: string }) {
  return (
    <View style={styles.stack}>
      <Text style={styles.sectionTitle}>Authorized caller IDs</Text>
      {numbers.length ? numbers.map((n) => (
        <View key={n.id} style={[styles.card, styles.txRow]}>
          <View style={{ flex: 1 }}>
            <Text style={styles.number}>{n.phone_number_e164}</Text>
            <Text style={styles.detail}>{n.country_code}</Text>
          </View>
          <Pill tone={n.verification_status === "verified" ? "ok" : "warn"} label={n.verification_status === "verified" ? "Verified" : n.verification_status.replace(/_/g, " ")} />
        </View>
      )) : <Message text={numbersError || "No caller IDs yet. Caller IDs are added and verified by CurveLead support."} />}

      <Text style={[styles.sectionTitle, { marginTop: 6 }]}>Countries &amp; rates</Text>
      {rates.length ? rates.map((rate, index) => (
        <View key={`${rate.destination_country}-${rate.call_type}-${index}`} style={[styles.card, styles.txRow]}>
          <View style={{ flex: 1 }}>
            <Text style={styles.number}>{rate.destination_country} · +{rate.destination_prefix}</Text>
            <Text style={styles.detail}>{rate.call_type === "any" ? "Any type" : rate.call_type.replace(/_/g, " ")} · billed in {rate.billing_increment_seconds}s</Text>
          </View>
          <Text style={styles.txAmount}>{rate.display}</Text>
        </View>
      )) : <Message text={ratesError || "No routes are enabled for your workspace yet. Countries are enabled after provider and compliance review."} />}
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
    { key: "history", label: "Call history" }, ...(isAdmin ? [{ key: "agents" as const, label: "Agent report" }] : []),
    { key: "wallet", label: "Wallet" }, { key: "rates", label: "Numbers & rates" },
  ];

  return (
    <View style={styles.screen}>
      <View style={[styles.header, { paddingTop: insets.top + 10 }]}>
        <Pressable onPress={() => router.back()} style={styles.backBtn} accessibilityRole="button" accessibilityLabel="Back"><Ionicons name="chevron-back" size={20} color={UI.ink} /></Pressable>
        <View style={{ flex: 1 }}>
          <Text style={styles.brand}>CURVELEAD</Text>
          <Text style={styles.title}>Calling</Text>
        </View>
        {wallet ? (
          <Pressable onPress={() => setTab("wallet")} style={styles.walletPill} accessibilityRole="button" accessibilityLabel="Open wallet">
            <Text style={styles.walletLabel}>Wallet </Text>
            <Text style={styles.walletValue}>{formatMinor(wallet.available_balance, wallet.currency)}</Text>
          </Pressable>
        ) : null}
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabScroll} contentContainerStyle={styles.tabRow}>
        {tabs.map((item) => (
          <Pressable key={item.key} onPress={() => setTab(item.key)} style={[styles.tabPill, tab === item.key && styles.tabPillActive]} accessibilityRole="tab" accessibilityState={{ selected: tab === item.key }}>
            <Text style={[styles.tabPillText, tab === item.key && styles.tabPillTextActive]}>{item.label}</Text>
          </Pressable>
        ))}
      </ScrollView>

      <ScrollView automaticallyAdjustKeyboardInsets
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 120 }]} showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} tintColor={UI.accent} colors={[UI.accent]} />}
        keyboardShouldPersistTaps="handled"
      >
        {loading ? <ActivityIndicator color={UI.accent} style={{ marginTop: 40 }} /> : (
          <>
            {status && !status.enabled ? <View style={styles.notice}><Text style={styles.noticeText}>Calling isn't switched on for your workspace yet. Contact CurveLead support to enable it.</Text></View> : null}
            {status?.enabled && !status.canCall ? <View style={styles.notice}><Text style={styles.noticeText}>Your account can view calling, but isn't allowed to place calls. Ask an admin for access.</Text></View> : null}
            {tab === "history" ? (failed.calls && !calls.length ? <Message text={failed.calls} onRetry={retry} /> : <HistoryTab isAdmin={isAdmin} calls={calls} names={names} />) : null}
            {tab === "agents" ? (failed.report && !report.length ? <Message text={failed.report} onRetry={retry} /> : <AgentsTab rows={report} />) : null}
            {tab === "wallet" ? (failed.wallet && !wallet ? <Message text={failed.wallet} onRetry={retry} /> : <WalletTab wallet={wallet} transactions={transactions} transactionsError={transactions.length ? undefined : failed.transactions} isAdmin={isAdmin} onChanged={load} />) : null}
            {tab === "rates" ? <RatesTab numbers={numbers} rates={rates} numbersError={numbers.length ? undefined : failed.numbers} ratesError={rates.length ? undefined : failed.rates} /> : null}
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: UI.bg },
  header: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingBottom: 10, backgroundColor: "#ffffff" },
  backBtn: { width: 32, height: 32, alignItems: "center", justifyContent: "center", marginLeft: -6 },
  brand: { color: UI.accent, fontSize: 11, fontWeight: "800", letterSpacing: 2 },
  title: { color: UI.ink, fontSize: 24, fontWeight: "800" },
  walletPill: { flexDirection: "row", alignItems: "center", borderRadius: 12, borderWidth: 1, borderColor: UI.line, backgroundColor: "#fff", paddingHorizontal: 12, height: 38 },
  walletLabel: { color: UI.sub, fontSize: 13 },
  walletValue: { color: UI.ink, fontSize: 14, fontWeight: "800" },

  tabScroll: { flexGrow: 0, marginTop: 12 },
  tabRow: { gap: 8, paddingHorizontal: 16 },
  tabPill: { height: 38, paddingHorizontal: 16, borderRadius: 10, borderWidth: 1, borderColor: UI.line, backgroundColor: "#fff", alignItems: "center", justifyContent: "center" },
  tabPillActive: { backgroundColor: UI.accent, borderColor: UI.accent },
  tabPillText: { color: UI.ink, fontSize: 13, fontWeight: "700" },
  tabPillTextActive: { color: "#fff" },

  content: { padding: 16, gap: 12 },
  stack: { gap: 10 },
  card: { backgroundColor: "#fff", borderRadius: 16, borderWidth: 1, borderColor: UI.line, padding: 14 },
  cardTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  number: { color: UI.ink, fontSize: 16, fontWeight: "800" },
  detail: { color: UI.sub, fontSize: 12, marginTop: 4 },
  cardActions: { flexDirection: "row", gap: 8, marginTop: 10 },
  outlineBtn: { height: 42, borderRadius: 10, borderWidth: 1, borderColor: UI.line, backgroundColor: "#fff", alignItems: "center", justifyContent: "center" },
  outlineBtnText: { color: UI.accent, fontSize: 14, fontWeight: "800" },
  softBtn: { height: 42, borderRadius: 10, backgroundColor: UI.accentSoft, alignItems: "center", justifyContent: "center" },
  softBtnText: { color: UI.accent, fontSize: 14, fontWeight: "800" },
  pill: { borderRadius: 999, paddingHorizontal: 12, paddingVertical: 4 },
  pillText: { fontSize: 11, fontWeight: "800" },

  filterGrid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  filterCell: { width: "48%", flexGrow: 1 },
  filterLabel: { color: UI.sub, fontSize: 11, marginBottom: 4 },
  select: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6, height: 40, paddingHorizontal: 11, borderRadius: 10, borderWidth: 1, borderColor: "#dbe3f1", backgroundColor: "#fff" },
  selectActive: { borderColor: UI.accent },
  selectText: { flex: 1, color: UI.ink, fontSize: 13 },
  retryRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  tableCard: { backgroundColor: "#fff", borderRadius: 14, borderWidth: 1, borderColor: UI.line, overflow: "hidden" },
  tr: { flexDirection: "row", alignItems: "center", paddingHorizontal: 6 },
  thRow: { height: 38, backgroundColor: "#f8f8fc" },
  tdRow: { minHeight: 54, paddingVertical: 8, borderTopWidth: 1, borderTopColor: UI.line },
  th: { color: UI.sub, fontSize: 11, fontWeight: "700" },
  td: { color: UI.ink, fontSize: 12, paddingRight: 8 },
  tdLink: { color: UI.accent, fontSize: 12, fontWeight: "700" },
  tdSub: { color: UI.muted, fontSize: 10, marginTop: 3 },
  optionsPanel: { backgroundColor: "#fff", borderRadius: 12, borderWidth: 1, borderColor: UI.line, overflow: "hidden" },
  optionRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 14, height: 42 },
  optionText: { color: UI.ink, fontSize: 14 },
  optionTextActive: { color: UI.accent, fontWeight: "800" },
  retryAll: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, height: 40, paddingHorizontal: 16, borderRadius: 10, backgroundColor: UI.accent },
  retryAllText: { color: "#fff", fontSize: 13, fontWeight: "800" },

  statRow: { flexDirection: "row", marginTop: 10, gap: 6 },
  stat: { flex: 1 },
  statValue: { color: UI.ink, fontSize: 14, fontWeight: "800" },
  statLabel: { color: UI.sub, fontSize: 12, marginTop: 2 },

  balanceRow: { flexDirection: "row", gap: 10 },
  balanceCard: { flex: 1 },
  balance: { color: UI.ink, fontSize: 24, fontWeight: "800", marginTop: 6 },
  sectionTitle: { color: UI.ink, fontSize: 16, fontWeight: "800" },
  presetRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 },
  preset: { height: 38, paddingHorizontal: 18, borderRadius: 19, borderWidth: 1, borderColor: UI.line, backgroundColor: "#fff", alignItems: "center", justifyContent: "center" },
  presetActive: { backgroundColor: UI.accent, borderColor: UI.accent },
  presetText: { color: "#3b3f55", fontSize: 13, fontWeight: "700" },
  amountInput: { height: 48, borderRadius: 12, borderWidth: 1, borderColor: UI.line, paddingHorizontal: 14, marginTop: 10, color: UI.ink, fontSize: 16, backgroundColor: "#fff" },
  payBtn: { height: 48, borderRadius: 12, backgroundColor: UI.accent, alignItems: "center", justifyContent: "center", marginTop: 10 },
  payText: { color: "#fff", fontSize: 15, fontWeight: "800" },
  txRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  txType: { color: UI.ink, fontSize: 15, fontWeight: "800", textTransform: "capitalize" },
  txAmount: { color: UI.ink, fontSize: 15, fontWeight: "800" },

  notice: { backgroundColor: "#fef3c7", borderRadius: 12, padding: 12 },
  noticeText: { color: "#92400e", fontSize: 13, lineHeight: 18 },
  messageBox: { alignItems: "center", gap: 8, paddingVertical: 28, paddingHorizontal: 12 },
  messageText: { color: UI.sub, fontSize: 14, textAlign: "center", lineHeight: 20 },
  link: { color: UI.accent, fontSize: 13, fontWeight: "800" },
  footnote: { color: UI.muted, fontSize: 12, textAlign: "center", marginTop: 4 },
});
