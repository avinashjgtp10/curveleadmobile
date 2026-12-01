// Display labels for values the server stores in machine form ("whatsapp", "meta_ads", "new", "1440 minutes").
// One place, so the Leads list, a lead's page and Reports spell them the same way.

const SOURCE_LABELS: Record<string, string> = {
  meta_ads: "Meta Ads",
  google_ads: "Google Ads",
  whatsapp: "WhatsApp",
  referral: "Referral",
  manual: "Manual",
  website: "Website",
  walkin: "Walk-in",
  instagram: "Instagram",
  organic: "Organic",
  import: "Imported",
  api: "API",
};

function titleCase(value: string) {
  return value.replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

/** "whatsapp" / "Whatsapp" → "WhatsApp", "meta_ads" → "Meta Ads"; anything unknown is title-cased. */
export function sourceLabel(source?: string | null) {
  if (!source) return "";
  const key = source.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return SOURCE_LABELS[key] || titleCase(source.trim());
}

/** "new" → "New", "follow_up_later" → "Follow Up Later". */
export function stageLabel(stage?: string | null) {
  return stage ? titleCase(stage.trim()) : "";
}

/** 1440 → "1 day", 90 → "1 hour 30 minutes", 1 → "1 minute". */
export function durationLabel(totalMinutes: number) {
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  if (totalMinutes >= 1440 && totalMinutes % 1440 === 0) return plural(totalMinutes / 1440, "day");
  if (totalMinutes >= 60) {
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return minutes ? `${plural(hours, "hour")} ${plural(minutes, "minute")}` : plural(hours, "hour");
  }
  return plural(totalMinutes, "minute");
}

/**
 * Activity timeline wording. The server writes some entries in raw form; this tidies them for people:
 * - "Stage changed: new → contacted" → "Stage changed: New → Contacted"
 * - The automation sequence's "Follow-up scheduled" / "Next step in 1440 minutes." is about the next automated
 *   WhatsApp message, not a follow-up task, so it no longer reads like one (that contradicted "No follow-up planned yet").
 */
export function activityText(title: string, description?: string | null) {
  let nextTitle = title;
  let nextDescription = description || "";

  const stageChange = /^(Stage changed:\s*)(.+?)\s*(→|->)\s*(.+)$/.exec(title);
  if (stageChange) nextTitle = `${stageChange[1]}${stageLabel(stageChange[2])} → ${stageLabel(stageChange[4])}`;

  const nextStep = /^Next step in (\d+) minutes?\.?$/.exec(nextDescription.trim());
  if (title === "Follow-up scheduled" && nextStep) {
    nextTitle = "Automated message scheduled";
    nextDescription = `Next automated message in ${durationLabel(Number(nextStep[1]))}.`;
  } else if (nextStep) {
    nextDescription = `Next step in ${durationLabel(Number(nextStep[1]))}.`;
  }

  return { title: nextTitle, description: nextDescription };
}
