/**
 * WhatsApp contacts as trainers save them: a bare international number, or a
 * wa.me / api.whatsapp.com link (validation accepts all three). Same rules as
 * the app's getWhatsAppContactUrls in frontend/src/lib/contactLinks.ts, so the
 * web page and the app open the same chat.
 */

const phoneDigits = (value: string): string | null => {
  const trimmed = value.trim();
  const withPlus = trimmed.startsWith("00") ? `+${trimmed.slice(2)}` : trimmed;
  const digits = withPlus.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15 || !/^[1-9]/.test(digits)) return null;
  return digits;
};

const phoneFromLink = (value: string): string | null => {
  const withProtocol = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(withProtocol);
    const host = url.hostname.toLowerCase();
    if (host === "wa.me" || host.endsWith(".wa.me")) {
      return phoneDigits(url.pathname.split("/").filter(Boolean)[0] ?? "");
    }
    if (host === "api.whatsapp.com" || host === "whatsapp.com" || host === "www.whatsapp.com") {
      return phoneDigits(url.searchParams.get("phone") ?? "");
    }
    return null;
  } catch {
    return null;
  }
};

/**
 * https://wa.me link for a trainer's saved WhatsApp contact, with `message`
 * typed into the chat. Null when no number can be read from it.
 *
 * A value with letters in it is a link and is read only from its host's own
 * phone slot: stripping every non-digit would turn a Facebook profile id into a
 * plausible but wrong number.
 */
export const whatsAppChatUrl = (value?: string | null, message?: string): string | null => {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return null;
  const digits = /[a-z]/i.test(trimmed) ? phoneFromLink(trimmed) : phoneDigits(trimmed);
  if (!digits) return null;
  const text = message?.trim();
  return `https://wa.me/${digits}${text ? `?text=${encodeURIComponent(text)}` : ""}`;
};
