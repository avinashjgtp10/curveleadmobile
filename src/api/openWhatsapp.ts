import { Alert, Linking, Platform, Share } from "react-native";
import { router } from "expo-router";
import { fetchIntegrationSettings } from "./integrations";

interface WhatsappLead {
  id: string;
  name: string;
  phone: string;
}

let configuredCache: boolean | null = null;

async function isInAppWhatsappConfigured() {
  if (configuredCache !== null) return configuredCache;
  try {
    const settings = await fetchIntegrationSettings();
    // Only remember "configured": if it isn't yet, the person may connect it later and the next tap should notice.
    if (settings.whatsapp_configured) configuredCache = true;
    return !!settings.whatsapp_configured;
  } catch {
    // Unknown (offline / rate limited): fall back to the phone's WhatsApp, and ask again next time.
    return false;
  }
}

/**
 * WhatsApp links need the country code. Phones are normally stored as "+<code><digits>", but a number saved as a bare
 * 10-digit Indian mobile (or with a leading 0) would open "this number isn't on WhatsApp", so it gets India's 91.
 */
function whatsappDigits(phone: string) {
  const digits = (phone || "").replace(/\D/g, "");
  if (digits.length === 10 && !phone.trim().startsWith("+")) return `91${digits}`;
  if (digits.length === 11 && digits.startsWith("0")) return `91${digits.slice(1)}`;
  return digits;
}

/** Always opens the phone's own WhatsApp app on this lead's chat (never the in-app inbox). */
export async function openPhoneWhatsapp(lead: Pick<WhatsappLead, "phone">) {
  const digits = whatsappDigits(lead.phone);
  if (!digits) {
    Alert.alert("No phone number", "This lead doesn't have a phone number to message.");
    return;
  }
  try {
    // The app's own link goes straight into the chat; it fails when WhatsApp isn't installed.
    await Linking.openURL(`whatsapp://send?phone=${digits}`);
  } catch {
    try {
      await Linking.openURL(`https://wa.me/${digits}`);
    } catch {
      Alert.alert("Couldn't open WhatsApp", "Make sure WhatsApp is installed on this phone.");
    }
  }
}

// Loaded only when sharing, and only on Android. An app build made before expo-intent-launcher was added doesn't have
// its native part; requiring it there throws, so that case falls back to the Share sheet instead of crashing.
function intentLauncher(): typeof import("expo-intent-launcher") | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require("expo-intent-launcher");
  } catch {
    return null;
  }
}

/**
 * Opens the phone's WhatsApp straight at its "Send to…" list with `text` typed in, the same on Android as on iPhone;
 * the person picks who gets it (a colleague, a group) and taps Send.
 *
 * Android: a share intent aimed at the WhatsApp app itself (then WhatsApp Business). The text travels as the shared
 * message, so it always arrives; the `whatsapp://send?text=` link opened the list but some phones dropped the text.
 * iOS: the WhatsApp link, which carries the text reliably.
 * Either way, the system Share sheet is the fallback (WhatsApp not installed, or an older app build).
 */
export async function shareOnPhoneWhatsapp(text: string) {
  const shareSheet = async () => {
    try {
      await Share.share({ message: text }, { dialogTitle: "Share lead on WhatsApp" });
    } catch {
      Alert.alert("Couldn't share", "Please try again.");
    }
  };

  if (Platform.OS === "android") {
    const launcher = intentLauncher();
    if (launcher) {
      for (const packageName of ["com.whatsapp", "com.whatsapp.w4b"]) {
        try {
          await launcher.startActivityAsync("android.intent.action.SEND", {
            packageName,
            type: "text/plain",
            extra: { "android.intent.extra.TEXT": text },
          });
          return;
        } catch { /* this WhatsApp isn't installed: try the next one */ }
      }
    }
    return shareSheet();
  }

  try {
    await Linking.openURL(`whatsapp://send?text=${encodeURIComponent(text)}`);
  } catch {
    await shareSheet();
  }
}

/** Opens the in-app WhatsApp chat when the Business API is connected, otherwise the phone's own WhatsApp. */
export async function openLeadWhatsapp(lead: WhatsappLead) {
  if (await isInAppWhatsappConfigured()) {
    router.push({ pathname: "/(app)/more/whatsapp", params: { leadId: lead.id, name: lead.name, phone: lead.phone, openAt: String(Date.now()) } });
    return "app" as const;
  }
  const digits = (lead.phone || "").replace(/\D/g, "");
  if (!digits) {
    Alert.alert("No phone number", "This lead doesn't have a phone number to message.");
    return "phone" as const;
  }
  try {
    await Linking.openURL(`https://wa.me/${digits}`);
  } catch {
    Alert.alert("Couldn't open WhatsApp", "Make sure WhatsApp is installed on this phone.");
  }
  return "phone" as const;
}
