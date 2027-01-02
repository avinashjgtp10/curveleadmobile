import { Ionicons } from "@expo/vector-icons";
import React, { useEffect, useRef, useState } from "react";
import {
  Image, Keyboard, KeyboardAvoidingView, Linking, Platform, Pressable,
  ScrollView, StatusBar as NativeStatusBar, StyleSheet, Text, TextInput as RNTextInput, View,
} from "react-native";
import { ActivityIndicator, TextInput } from "react-native-paper";
import axios from "axios";
import Svg, { Path } from "react-native-svg";
import { router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { LinearGradient } from "expo-linear-gradient";
import { GLASS, GlassBackground } from "@/components/GlassBackground";
import { LoginGlobe } from "@/components/LoginGlobe";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "@/contexts/AuthContext";
import { colors } from "@/theme";

type LoginMode = "password" | "otp";

// The server answers "Route not found" (404) when it doesn't have the email-OTP routes, which isn't something the person did wrong.
const OTP_UNAVAILABLE = "Email OTP isn't available right now. Please log in with your password instead.";
function otpUnavailable(error: unknown) {
  return axios.isAxiosError(error) && error.response?.status === 404;
}

/** Milliseconds the server wants us to wait after a 429 (0 when the error isn't a rate limit). */
function lockoutMs(error: unknown) {
  if (!axios.isAxiosError(error) || error.response?.status !== 429) return 0;
  const retryAfter = Number(error.response.headers?.["retry-after"]);
  if (Number.isFinite(retryAfter) && retryAfter > 0) return retryAfter * 1000;
  const text = String(error.response.data?.error ?? "");
  const minutes = text.match(/(\d+)\s*minute/i);
  const seconds = text.match(/(\d+)\s*second/i);
  if (minutes) return Number(minutes[1]) * 60_000;
  if (seconds) return Number(seconds[1]) * 1000;
  return 60_000;
}

// Remembered outside the screen: when the screen is closed and opened again (e.g. after being signed out) the wait is still on,
// so a fresh screen can't invite attempts that the server would only answer with a longer lockout.
let savedLockedUntil = 0;

function formatWait(ms: number) {
  const total = Math.ceil(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function getErrorMessage(error: unknown, fallback: string) {
  if (axios.isAxiosError(error) && typeof error.response?.data?.error === "string") {
    return error.response.data.error;
  }
  return fallback;
}

// The official four-colour Google "G".
function GoogleLogo({ size }: { size: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 48 48" accessibilityElementsHidden importantForAccessibility="no">
      <Path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <Path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <Path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <Path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </Svg>
  );
}

function FieldError({ message }: { message: string }) {
  return (
    <View style={styles.fieldError} accessibilityLiveRegion="polite">
      <Ionicons name="alert-circle" size={14} color={GLASS.danger} />
      <Text style={styles.fieldErrorText}>{message}</Text>
    </View>
  );
}

export default function LoginScreen() {
  const scrollRef = useRef<ScrollView>(null);
  // On Android the keyboard covers the bottom of the screen; extra scroll room lets the button be scrolled above it.
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow", (e) => {
      setKeyboardHeight(e.endCoordinates.height);
      // The keyboard opens after the field is focused, and the extra scroll room only exists once it is open, so the
      // focused field is scrolled into view again here; otherwise it can stay hidden behind the keyboard while typing.
      const field = focusedField.current;
      if (field) setTimeout(() => scrollFieldIntoView(field), 80);
    });
    const hide = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide", () => setKeyboardHeight(0));
    return () => { show.remove(); hide.remove(); };
  }, []);
  const otpInputRef = useRef<RNTextInput>(null);
  const insets = useSafeAreaInsets();
  const { login, requestOtp, verifyOtp } = useAuth();
  const [mode, setMode] = useState<LoginMode>("password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [otpSent, setOtpSent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // Inline messages are set only when the button is pressed, and a field's message clears as soon as
  // that field is edited. Nothing is checked while typing.
  const [fieldErrors, setFieldErrors] = useState({ email: "", password: "", otp: "" });

  // After the server refuses with 429, the button counts down instead of inviting more attempts that would only extend the wait.
  const [lockedUntil, setLockedUntil] = useState(() => (savedLockedUntil > Date.now() ? savedLockedUntil : 0));
  // Set the moment a sign-in starts. `loading` only changes after the next render, so a double tap (or Go on the keyboard plus the
  // button) could send two requests, and each counts against the server's limit.
  const submitting = useRef(false);
  const [now, setNow] = useState(Date.now());
  const lockRemaining = Math.max(0, lockedUntil - now);
  useEffect(() => {
    if (!lockedUntil) return undefined;
    const timer = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= lockedUntil) {
        setLockedUntil(0);
        setError("");
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [lockedUntil]);

  function applyLockout(error: unknown) {
    const wait = lockoutMs(error);
    if (wait > 0) {
      setNow(Date.now());
      savedLockedUntil = Date.now() + wait;
      setLockedUntil(savedLockedUntil);
    }
  }

  function clearFieldError(field: "email" | "password" | "otp") {
    setFieldErrors((current) => (current[field] ? { ...current, [field]: "" } : current));
  }

  function problemWith(field: "email" | "password" | "otp") {
    if (field === "email") {
      if (!email.trim()) return "Enter your email address.";
      if (!/^\S+@\S+\.\S+$/.test(email.trim())) return "That doesn't look like an email address.";
      return "";
    }
    if (field === "password") return password ? "" : "Enter your password.";
    return otp.length === 6 ? "" : "Enter the 6-digit code from your email.";
  }

  const emailProblem = fieldErrors.email;
  const passwordProblem = mode === "password" ? fieldErrors.password : "";
  const otpProblem = mode === "otp" ? fieldErrors.otp : "";

  // Where the card and each field sit, so a focused field is scrolled to its real position instead of a guessed offset.
  const layoutY = useRef({ card: 0, email: 0, secret: 0 });
  const focusedField = useRef<"email" | "secret" | null>(null);
  function scrollFieldIntoView(field: "email" | "secret") {
    const { card, email, secret } = layoutY.current;
    scrollRef.current?.scrollTo({ y: Math.max(0, card + (field === "email" ? email : secret) - 90), animated: true });
  }
  function scrollToField(field: "email" | "secret") {
    focusedField.current = field;
    // Wait for the keyboard resize animation before moving the field into view.
    setTimeout(() => scrollFieldIntoView(field), 250);
  }

  function updateMode(nextMode: LoginMode) {
    setMode(nextMode);
    setFieldErrors({ email: "", password: "", otp: "" });
    setError("");
    setNotice("");
  }

  function updateEmail(value: string) {
    setEmail(value);
    clearFieldError("email");
    setOtpSent(false);
    setOtp("");
    setError("");
    setNotice("");
  }

  async function handleRequestOtp() {
    if (submitting.current || lockRemaining > 0) return;
    const emailMessage = problemWith("email");
    setFieldErrors((current) => ({ ...current, email: emailMessage }));
    if (emailMessage) {
      setError(emailMessage);
      return;
    }
    submitting.current = true;
    setLoading(true);
    setError("");
    setNotice("");
    try {
      await requestOtp(email.trim());
      setOtpSent(true);
      setNotice("OTP sent to your email.");
      setTimeout(() => otpInputRef.current?.focus(), 100);
    } catch (requestError) {
      applyLockout(requestError);
      setError(otpUnavailable(requestError) ? OTP_UNAVAILABLE : getErrorMessage(requestError, "Could not send OTP."));
    } finally {
      submitting.current = false;
      setLoading(false);
    }
  }

  async function handleSubmit() {
    if (lockRemaining > 0 || submitting.current) return;
    if (mode === "otp" && !otpSent) {
      await handleRequestOtp();
      return;
    }
    const found = {
      email: problemWith("email"),
      password: mode === "password" ? problemWith("password") : "",
      otp: mode === "otp" ? problemWith("otp") : "",
    };
    setFieldErrors(found);
    const problems = [found.email, found.password, found.otp].filter(Boolean);
    if (problems.length) {
      // One direct message at the top of the card: the first thing to fix.
      setError(problems[0]);
      return;
    }

    submitting.current = true;
    setLoading(true);
    setError("");
    try {
      if (mode === "password") await login(email.trim(), password);
      else await verifyOtp(email.trim(), otp);
      router.replace("/(app)");
    } catch (loginError) {
      applyLockout(loginError);
      setError(mode === "otp" && otpUnavailable(loginError) ? OTP_UNAVAILABLE : getErrorMessage(loginError, mode === "password" ? "Login failed." : "Invalid or expired OTP."));
    } finally {
      submitting.current = false;
      setLoading(false);
    }
  }

  function comingSoon(provider: string) {
    setError("");
    setNotice(`${provider} sign-in is coming soon. Please use your email for now.`);
  }

  const buttonText = mode === "password" ? "Log in" : otpSent ? "Verify & Log in" : "Send Email OTP";

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      keyboardVerticalOffset={Platform.OS === "ios" ? 8 : 0}
    >
      {/* Dark status-bar icons on the soft blue backdrop. */}
      <StatusBar style="dark" />
      {/* Older Android versions paint the status bar white (set for the rest of the app); here it is see-through over the soft blue backdrop. */}
      {Platform.OS === "android" ? <NativeStatusBar translucent backgroundColor="transparent" barStyle="dark-content" /> : null}
      {/* Soft sky-blue gradient with white light; the form sits on it in white translucent glass panels. */}
      <GlassBackground />
      {/* Glowing earth with a network of people behind the brand. */}
      <LoginGlobe />
      <ScrollView
        ref={scrollRef}
        contentContainerStyle={[styles.content, { paddingTop: insets.top + 36, paddingBottom: insets.bottom + 32 + (Platform.OS === "android" ? keyboardHeight : 0) }]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "none"}
        automaticallyAdjustKeyboardInsets={Platform.OS === "ios"}
        showsVerticalScrollIndicator
        persistentScrollbar
      >
        <View style={styles.brand}>
          <View style={styles.logoTile}>
            <Image source={require("../../assets/curvelead-logo-mark.png")} style={styles.logoMark} />
          </View>
          <Text style={styles.logoText}>CurveLead</Text>
          <Text style={styles.tagline}>Automatic Lead Management</Text>
        </View>

        <View style={styles.card} onLayout={(event) => { layoutY.current.card = event.nativeEvent.layout.y; }}>
          <Text style={styles.title}>Welcome back</Text>
          <Text style={styles.subtitle}>{mode === "password" ? "Sign in to your Curvelead account" : "Sign in with a one-time code sent to your email."}</Text>

          <View style={styles.segmented}>
            {(["password", "otp"] as const).map((value) => {
              const active = mode === value;
              return (
                <Pressable
                  key={value} accessibilityRole="tab" accessibilityState={{ selected: active }}
                  onPress={() => updateMode(value)} style={[styles.segmentButton, active && styles.segmentActive]}
                >
                  <Ionicons name={value === "password" ? "lock-closed-outline" : "mail-outline"} size={16} color={active ? GLASS.text : GLASS.muted} />
                  <Text style={[styles.segmentText, active && styles.segmentTextActive]}>{value === "password" ? "Password" : "Email OTP"}</Text>
                </Pressable>
              );
            })}
          </View>

          {error || lockRemaining > 0 ? <View style={[styles.message, styles.errorBox]}><Ionicons name="alert-circle" size={18} color={GLASS.danger} /><Text style={styles.errorText}>{lockRemaining > 0 ? `Too many attempts. Please try again in ${formatWait(lockRemaining)}.` : error}</Text></View> : null}
          {notice ? <View style={[styles.message, styles.noticeBox]}><Ionicons name="checkmark-circle" size={18} color={GLASS.success} /><Text style={styles.noticeText}>{notice}</Text></View> : null}

          <View onLayout={(event) => { layoutY.current.email = event.nativeEvent.layout.y; }} />
          <Text style={styles.label}>Email address <Text style={styles.required}>*</Text></Text>
          <TextInput
            style={styles.field} dense mode="outlined" outlineStyle={styles.fieldOutline} activeOutlineColor={GLASS.accent} outlineColor={GLASS.edge} textColor={GLASS.text} placeholderTextColor={GLASS.muted} theme={FIELD_THEME}
            placeholder="you@company.com" accessibilityLabel="Email address" error={!!emailProblem}
            value={email} onChangeText={updateEmail} keyboardType="email-address"
            autoCapitalize="none" autoCorrect={false} autoComplete="email" disabled={loading}
            left={<TextInput.Icon color={GLASS.sub} icon="email-outline" />}
            onFocus={() => scrollToField("email")}
          />
          {emailProblem ? <FieldError message={emailProblem} /> : null}

          {mode === "password" ? (
            <View onLayout={(event) => { layoutY.current.secret = event.nativeEvent.layout.y; }}>
              <Text style={styles.label}>Password <Text style={styles.required}>*</Text></Text>
              <TextInput
                style={styles.field} dense mode="outlined" outlineStyle={styles.fieldOutline} activeOutlineColor={GLASS.accent} outlineColor={GLASS.edge} textColor={GLASS.text} placeholderTextColor={GLASS.muted} theme={FIELD_THEME}
                placeholder="Enter your password" accessibilityLabel="Password" error={!!passwordProblem}
                value={password} onChangeText={(value) => { setPassword(value); clearFieldError("password"); setError(""); }}
                secureTextEntry={!showPassword} autoCapitalize="none" autoComplete="current-password"
                returnKeyType="go" onSubmitEditing={handleSubmit} disabled={loading}
                left={<TextInput.Icon color={GLASS.sub} icon="lock-outline" />}
                right={<TextInput.Icon color={GLASS.sub} icon={showPassword ? "eye-off-outline" : "eye-outline"} onPress={() => setShowPassword((value) => !value)} forceTextInputFocus={false} />}
                onFocus={() => scrollToField("secret")}
              />
              {passwordProblem ? <FieldError message={passwordProblem} /> : null}
              <Pressable onPress={() => router.push("/(auth)/forgot-password")} hitSlop={10} style={styles.forgotLinkWrap}>
                <Text style={styles.forgotLink}>Forgot password?</Text>
              </Pressable>
            </View>
          ) : (
            <View onLayout={(event) => { layoutY.current.secret = event.nativeEvent.layout.y; }}>
              <View style={styles.otpLabelRow}>
                <Text style={styles.label}>One-time code <Text style={styles.required}>*</Text></Text>
                <Pressable onPress={handleRequestOtp} disabled={loading || !email.trim() || lockRemaining > 0} hitSlop={10}>
                  <Text style={[styles.forgotLink, (loading || !email.trim()) && styles.mutedLink]}>{otpSent ? "Resend OTP" : "Send OTP"}</Text>
                </Pressable>
              </View>
              <Pressable onPress={() => otpInputRef.current?.focus()} style={styles.otpRow} accessibilityLabel="One-time code">
                {Array.from({ length: 6 }).map((_, i) => (
                  <View key={i} style={[styles.otpBox, otp.length === i && otpSent && styles.otpBoxActive, !!otpProblem && styles.otpBoxError]}>
                    <Text style={styles.otpDigit}>{otp[i] ?? ""}</Text>
                  </View>
                ))}
                <RNTextInput
                  ref={otpInputRef} value={otp} editable={otpSent && !loading}
                  onChangeText={(value) => { setOtp(value.replace(/\D/g, "").slice(0, 6)); clearFieldError("otp"); setError(""); }}
                  keyboardType="number-pad" maxLength={6} textContentType="oneTimeCode" autoComplete="sms-otp"
                  returnKeyType="go" onSubmitEditing={handleSubmit} onFocus={() => scrollToField("secret")}
                  style={styles.otpHidden}
                />
              </Pressable>
              {otpProblem ? <FieldError message={otpProblem} /> : <Text style={styles.helper}>Tap "Send OTP" and we'll email you a 6-digit code.</Text>}
            </View>
          )}

          <Pressable onPress={handleSubmit} disabled={loading || lockRemaining > 0} style={[styles.button, (loading || lockRemaining > 0) && { opacity: 0.6 }]}>
            {/* Primary blue to deep navy fill. */}
            <LinearGradient colors={[GLASS.accentFrom, GLASS.accentTo]} start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={StyleSheet.absoluteFill} />
            {loading ? <ActivityIndicator color={GLASS.accentInk} size="small" /> : null}
            <Text style={styles.buttonLabel}>{lockRemaining > 0 ? `Try again in ${formatWait(lockRemaining)}` : buttonText}</Text>
            {!loading && lockRemaining === 0 ? <Ionicons name="arrow-forward" size={18} color={GLASS.accentInk} /> : null}
          </Pressable>

          <View style={styles.dividerRow}>
            <View style={styles.dividerLine} />
            <Text style={styles.dividerText}>or</Text>
            <View style={styles.dividerLine} />
          </View>

          <View style={styles.socialRow}>
            <Pressable style={styles.socialButton} onPress={() => comingSoon("Google")} accessibilityRole="button" accessibilityLabel="Continue with Google">
              <GoogleLogo size={20} />
              <Text style={styles.socialText}>Continue with Google</Text>
            </Pressable>
          </View>

          <View style={styles.signupRow}>
            <Text style={styles.signupPrompt}>New to Curvelead? </Text>
            <Pressable onPress={() => Linking.openURL("https://curvelead.com/signup").catch(() => setError("Couldn't open the sign-up page. Please try again."))} accessibilityRole="link"><Text style={styles.signupLink}>Sign up free</Text></Pressable>
          </View>
        </View>

        <Text style={styles.terms}>
          <Ionicons name="lock-closed" size={11} color={MUTED} />{"  "}By continuing you agree to our{" "}
          <Text style={styles.termsLink} onPress={() => Linking.openURL("https://curvelead.com/terms-of-service").catch(() => {})} accessibilityRole="link">Terms &amp; Conditions</Text>
        </Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

// Soft blue glass look: sky-blue gradient (GlassBackground), white translucent panels with thin white edges, blue-to-navy accent.
const GREEN = GLASS.accent; // links, focus and active colour (name kept from the earlier palette)
const INK = GLASS.text;
const SUB = GLASS.sub;
const MUTED = GLASS.muted;
const FIELD = GLASS.edge;
const NAVY = GLASS.accent;
// Paper reads the floating label / outline colours from its theme; these match the soft blue fields.
const FIELD_THEME = { colors: { onSurfaceVariant: GLASS.sub, primary: GLASS.accent, error: GLASS.danger, background: "transparent" } };
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: GLASS.base },
  content: { flexGrow: 1, paddingHorizontal: 22 },
  brand: { alignItems: "center", marginBottom: 26 },
  logoTile: { width: 66, height: 66, borderRadius: 33, backgroundColor: GLASS.fill, borderWidth: 1, borderColor: GLASS.edgeStrong, shadowColor: "#1F3765", shadowOpacity: 0.12, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, alignItems: "center", justifyContent: "center" },
  logoMark: { width: 38, height: 38, borderRadius: 10 },
  logoText: { color: INK, fontSize: 26, fontFamily: "Inter_700Bold", letterSpacing: 0.3, marginTop: 12 },
  tagline: { color: SUB, fontSize: 13, fontFamily: "Inter_500Medium", marginTop: 2 },
  // A glass sheet: white translucent fill, thin white edge and a soft navy shadow (iOS; Android shadows show through glass).
  card: { backgroundColor: "rgba(255,255,255,0.5)", borderRadius: 24, borderWidth: 1, borderColor: "rgba(255,255,255,0.85)", shadowColor: "#1F3765", shadowOpacity: 0.1, shadowRadius: 24, shadowOffset: { width: 0, height: 10 }, paddingHorizontal: 18, paddingTop: 24, paddingBottom: 22 },
  title: { color: INK, fontSize: 28, fontFamily: "Inter_700Bold", textAlign: "center" },
  subtitle: { color: SUB, fontSize: 13.5, fontFamily: "Inter_400Regular", marginTop: 6, marginBottom: 20, textAlign: "center" },
  segmented: { flexDirection: "row", gap: 6, padding: 4, marginBottom: 18, borderRadius: 999, backgroundColor: "rgba(255,255,255,0.45)", borderWidth: 1, borderColor: GLASS.edgeStrong },
  segmentButton: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, height: 40, borderRadius: 999 },
  segmentActive: { backgroundColor: "#FFFFFF", shadowColor: "#1F3765", shadowOpacity: 0.12, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 2 },
  segmentText: { color: GLASS.muted, fontSize: 14, fontFamily: "Inter_600SemiBold" },
  segmentTextActive: { color: GLASS.text, fontFamily: "Inter_700Bold" },
  message: { flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 12, borderWidth: 1 },
  errorBox: { backgroundColor: GLASS.dangerFill, borderColor: "rgba(217,72,95,0.25)" },
  noticeBox: { backgroundColor: GLASS.successFill, borderColor: "rgba(46,157,120,0.25)" },
  errorText: { flex: 1, color: GLASS.danger, fontSize: 12.5, fontWeight: "600" },
  noticeText: { flex: 1, color: GLASS.success, fontSize: 12.5, fontWeight: "600" },
  label: { color: SUB, fontSize: 12.5, fontFamily: "Inter_600SemiBold", marginBottom: 6, marginLeft: 4 },
  required: { color: GLASS.danger, fontFamily: "Inter_700Bold" },
  field: { backgroundColor: GLASS.fill, marginBottom: 12, fontSize: 15 },
  fieldError: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: -6, marginBottom: 8, marginLeft: 4 },
  fieldErrorText: { flex: 1, color: GLASS.danger, fontSize: 12, fontFamily: "Inter_500Medium" },
  helper: { color: MUTED, fontSize: 12, marginTop: -4, marginBottom: 6, marginLeft: 4 },
  fieldOutline: { borderRadius: 999 },
  forgotLinkWrap: { alignSelf: "flex-end", marginBottom: 16 },
  forgotLink: { color: GLASS.accent, fontSize: 13, fontFamily: "Inter_700Bold" },
  mutedLink: { color: MUTED },
  otpLabelRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 6 },
  otpRow: { flexDirection: "row", justifyContent: "space-between", marginBottom: 10 },
  otpBox: { width: 44, height: 54, borderRadius: 14, backgroundColor: GLASS.fill, borderWidth: 1, borderColor: GLASS.edge, alignItems: "center", justifyContent: "center" },
  otpBoxActive: { borderColor: GLASS.accent, backgroundColor: GLASS.fillStrong },
  otpBoxError: { borderColor: GLASS.danger },
  otpDigit: { color: INK, fontSize: 20, fontFamily: "Inter_700Bold" },
  otpHidden: { position: "absolute", width: "100%", height: "100%", opacity: 0 },
  otpInputContent: { textAlign: "center", fontSize: 18, fontWeight: "800", letterSpacing: 8 },
  button: { height: 54, borderRadius: 999, overflow: "hidden", flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, marginTop: 4, shadowColor: "#1F3765", shadowOpacity: 0.28, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 6 },
  buttonLabel: { color: GLASS.accentInk, fontSize: 16, fontFamily: "Inter_700Bold" },
  dividerRow: { flexDirection: "row", alignItems: "center", gap: 12, marginVertical: 18 },
  dividerLine: { flex: 1, height: 1, backgroundColor: GLASS.edge },
  dividerText: { color: SUB, fontSize: 12, fontFamily: "Inter_600SemiBold" },
  socialRow: { flexDirection: "row", gap: 10 },
  socialButton: { flex: 1, height: 52, borderRadius: 999, backgroundColor: GLASS.fill, borderWidth: 1, borderColor: GLASS.edgeStrong, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10 },
  socialText: { color: INK, fontSize: 14.5, fontFamily: "Inter_600SemiBold" },
  signupRow: { flexDirection: "row", justifyContent: "center", marginTop: 22 },
  signupPrompt: { color: SUB, fontSize: 13.5 },
  signupLink: { color: GLASS.accent, fontSize: 13.5, fontFamily: "Inter_700Bold" },
  terms: { color: MUTED, fontSize: 12, lineHeight: 18, textAlign: "center", marginTop: 26, paddingHorizontal: 20 },
  termsLink: { color: SUB, fontFamily: "Inter_700Bold", textDecorationLine: "underline" },
});
