// Contact photo stand-in: a steady colour per person, worked out from their id, so the same lead always looks the same
// in the WhatsApp inbox, the chat and the lead's own page.
const AVATAR_COLORS = ["#25a3e6", "#e6735c", "#8e6be0", "#2fb58f", "#e0a03a", "#d55c9a", "#4f8fe8", "#6f9b3a"];

export function avatarColor(id: string) {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}
