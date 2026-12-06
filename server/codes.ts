// What an email is for, when it is one thing that needs no reading: a one-time
// code to type somewhere, or the one link to press (sign in, verify, reset a
// password, track a package). Found in code, never by the model, at the
// moment the email is stored, so a sign-in code is on the clipboard before
// the user would have opened the email.

import { spawn } from "node:child_process";
import { db } from "./db.ts";
import { htmlToText } from "./mime.ts";
import { CHANNELS, desktop, notify } from "./notify.ts";

export type Quick = { code?: string; link?: { url: string; label: string } };

// Mail older than this is not told about; the code has likely run out.
export const FRESH_MS = 15 * 60_000;

// ── Codes ───────────────────────────────────────────────────────────────────

// A word that says there is a code in the email to type somewhere.
const CODE_WORD = /\b(?:codes?|otp|passcodes?|pin|one[- ]time password|2fa|two[- ]factor)\b|c[oó]digo|codice|bestätigungscode|verifizierungscode|验证码|認証コード|код/i;
// Before a number, these make it something else: an order, an amount, a phone.
const NOT_A_CODE = /\b(?:order|invoice|reference|ref|tracking|booking|case|ticket|phone|call|tel|fax|zip|postal|account|member(?:ship)?|customer|flight|room|seat|off|discount|promo|coupon|voucher|sale|referral|gift|total|amount|price|copyright)\b|[#$€£¥©]/i;
// Digits (123456, 123 456, 123-456), or letters and digits mixed (X7K2P9, ABC-123).
const CANDIDATE = /(?<![\w#$€£¥+/.:=?&@-])(?<![\d][ -])(\d{3}[ -]\d{3}|\d{4,8}|(?=[A-Z0-9-]*\d)(?=[A-Z0-9-]*[A-Z])(?:[A-Z0-9]{5,8}|[A-Z0-9]{3,4}-[A-Z0-9]{3,4}))(?![\w/@%]|[.:,]\d|[ -]\d|\s?(?:usd|eur|gbp|kr|am|pm)\b)/g;
// Around it, these make it a promotion.
const PROMO = /\b(?:off|discount|promo|coupon|voucher|sale|savings|shop now)\b|%/i;
const YEAR = /^(?:19|20)\d\d$/;

// The text before and after a candidate, as far as the line and a little more.
const near = (text: string, at: number, len: number) => ({ before: text.slice(Math.max(0, at - 48), at), after: text.slice(at + len, at + len + 48) });

function codeIn(text: string, anywhere: boolean): string | null {
  // "G-123456" is Google's: the field takes the digits.
  text = text.replace(/\b[A-Z]-(\d{4,8})\b/g, " $1");
  for (const m of text.matchAll(CANDIDATE)) {
    const raw = m[1];
    const at = m.index!;
    const { before, after } = near(text, at, raw.length);
    if (NOT_A_CODE.test(before.split(/[.!\n]/).pop() ?? "") || PROMO.test(`${before} ${after}`)) continue;
    const lineStart = text.lastIndexOf("\n", at) + 1;
    const lineEnd = text.indexOf("\n", at) === -1 ? text.length : text.indexOf("\n", at);
    const alone = text.slice(lineStart, lineEnd).trim() === raw;
    // "Your code is 123456", "Code: 123456", "123456 is your code".
    const said = CODE_WORD.test(before.split(/[.!?]\s/).pop() ?? "") || CODE_WORD.test(after.split(/[.!?]\s/)[0] ?? "");
    if (YEAR.test(raw) && !/code\W{0,6}(?:is\W{0,3})?$/i.test(before)) continue;
    if (said || (alone && anywhere)) return /^[\d -]+$/.test(raw) ? raw.replace(/[ -]/g, "") : raw;
  }
  return null;
}

// The code a one-time-code email carries, or null. The email has to speak of
// a code at all, and the number has to stand by that word or on a line alone.
export function codeOf(subject: string, text: string): string | null {
  const body = text.slice(0, 4_000);
  if (!CODE_WORD.test(subject) && !CODE_WORD.test(body.slice(0, 1_500))) return null;
  // A promotion's code is for a shop's checkout, not a sign-in.
  if (/%\s*off|\bpromo(?:tion(?:al)?)?\b|coupon|discount|voucher/i.test(`${subject}\n${body}`)) return null;
  return codeIn(subject, false) ?? codeIn(body, true);
}

// ── Links ───────────────────────────────────────────────────────────────────

// What a button says, what the subject has to be about for it to count, and
// the name the window gives it. A "Log in" in a newsletter's header is not
// what the newsletter is for, so the subject must agree.
const LINKS: { button: RegExp; subject: RegExp; label: string }[] = [
  { button: /\b(?:sign|log)[ -]?in\b|magic link/i, subject: /\b(?:sign|log)[ -]?in\b|magic link|login link/i, label: "Sign in" },
  { button: /\bverify\b|\bconfirm\b|\bactivate\b/i, subject: /verif|confirm|activate/i, label: "Verify" },
  { button: /(?:reset|change|set|choose|create)\b.{0,12}\bpassword/i, subject: /password/i, label: "Reset password" },
  { button: /\b(?:accept|join|view)\b.{0,20}\binvit|^join\b|^accept\b/i, subject: /\binvit/i, label: "Accept invitation" },
  { button: /\btrack\b/i, subject: /shipped|on (?:its|the) way|out for delivery|delivered|delivery|dispatched|tracking|package|parcel|shipment/i, label: "Track package" },
];

// "mail.example.co.uk" → "example.co.uk".
function siteOf(host: string): string {
  const parts = host.toLowerCase().split(".").filter(Boolean);
  const take = parts.length > 2 && parts.at(-1)!.length === 2 && /^(?:co|com|ac|gov|org|net|edu|ne|or)$/.test(parts.at(-2)!) ? 3 : 2;
  return parts.slice(-take).join(".");
}

const unescape = (s: string) => s.replace(/&amp;/g, "&").replace(/&#0?38;/g, "&").replace(/&quot;/g, '"').trim();

// The link a mail filter wrapped, as it was written: Proofpoint's URL Defense
// (v2 and v3, which universities use) and Outlook's Safe Links.
export function unwrap(href: string): string {
  try {
    const u = new URL(href);
    const host = u.hostname.toLowerCase();
    if (host === "urldefense.proofpoint.com" && u.pathname.startsWith("/v2/")) {
      const raw = u.searchParams.get("u");
      if (raw) return decodeURIComponent(raw.replace(/_/g, "/").replace(/-([0-9A-F]{2})/gi, "%$1"));
    }
    if (host === "urldefense.com" && u.pathname.startsWith("/v3/__")) {
      const inner = href.slice(href.indexOf("/v3/__") + 6);
      const end = inner.indexOf("__;");
      if (end > 0) return inner.slice(0, end);
    }
    if (host.endsWith(".safelinks.protection.outlook.com")) {
      const raw = u.searchParams.get("url");
      if (raw) return raw;
    }
  } catch {
    // Not a link: left as it is.
  }
  return href;
}

// The link the email is for, only when it goes to the sender's own site, so a
// look-alike email cannot put a button on someone else's sign-in page.
export function linkOf(subject: string, html: string | null, senderEmail: string): Quick["link"] | null {
  if (!html) return null;
  const site = siteOf(senderEmail.split("@")[1] ?? "");
  if (!site.includes(".")) return null;
  const kinds = LINKS.filter((k) => k.subject.test(subject));
  if (!kinds.length) return null;
  for (const m of html.matchAll(/<a\b[^>]*?\bhref\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi)) {
    const words = htmlToText(m[3]).replace(/\s+/g, " ").trim();
    if (!words || words.length > 40) continue;
    const kind = kinds.find((k) => k.button.test(words));
    if (!kind) continue;
    let url: URL;
    try {
      url = new URL(unwrap(unescape(m[2])));
    } catch {
      continue;
    }
    if (url.protocol !== "https:" || url.username || url.password) continue;
    const host = url.hostname.toLowerCase();
    if (host !== site && !host.endsWith(`.${site}`)) continue;
    return { url: url.toString(), label: kind.label };
  }
  return null;
}

export function quickOf(e: { subject?: string | null; body_text?: string | null; body_html?: string | null; sender_email?: string | null }): Quick | null {
  const subject = e.subject ?? "";
  const text = e.body_text || (e.body_html ? htmlToText(e.body_html) : "");
  const code = codeOf(subject, text);
  const link = linkOf(subject, e.body_html ?? null, e.sender_email ?? "");
  if (!code && !link) return null;
  return { ...(code ? { code } : {}), ...(link ? { link } : {}) };
}

// ── Telling ─────────────────────────────────────────────────────────────────

// On this computer's clipboard. Only where its notifications go, which is a
// Mac or PC with someone at it (not `serve`, not `tabellar check`).
export function canCopy(): boolean {
  return (process.platform === "darwin" || process.platform === "win32") && CHANNELS.includes(desktop);
}

export function copy(text: string): void {
  if (!canCopy()) return;
  const child = spawn(process.platform === "win32" ? "clip.exe" : "pbcopy", [], { stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
  child.on("error", () => {});
  child.stdin.on("error", () => {});
  child.stdin.end(text);
}

const nameOf = (sender: string | null | undefined, address: string | null | undefined) => (sender ?? "").replace(/<[^>]*>/g, "").replace(/"/g, "").trim() || address || "Someone";

// A code just arrived: it goes on the clipboard (profiles.copy_codes) and the
// user is told, at any hour, since they asked for it a moment ago. A sign-in,
// verify or reset link is told about too; a package is not urgent.
export async function tellQuick(userId: string, emails: { id?: string; subject?: string | null; sender?: string | null; sender_email?: string | null; received_at?: string | null; is_read?: boolean; quick?: Quick | null }[]): Promise<void> {
  const fresh = emails.filter((e) => e.quick && !e.is_read && Date.now() - new Date(e.received_at ?? 0).getTime() < FRESH_MS);
  if (!fresh.length) return;
  const { data: me } = await db.from("profiles").select("copy_codes, notification_level, notification_preview").eq("id", userId).maybeSingle();
  const preview = me?.notification_preview !== false;
  const told = me?.notification_level !== "none";
  for (const e of fresh) {
    const q = e.quick!;
    const who = nameOf(e.sender, e.sender_email);
    if (q.code) {
      const copied = me?.copy_codes !== false && canCopy();
      if (copied) copy(q.code);
      if (told) {
        notify({
          title: copied ? "Code copied" : `Code from ${preview ? who : "a sender"}`,
          subtitle: copied && preview ? who : "",
          body: copied ? (preview ? `${q.code} is on your clipboard.` : "A sign-in code is on your clipboard.") : preview ? q.code : "A sign-in code arrived.",
          code: q.code,
          who,
        });
      }
    } else if (q.link && q.link.label !== "Track package" && told) {
      notify({ title: `${q.link.label} link from ${preview ? who : "a sender"}`, body: preview ? (e.subject ?? "") : "", link: q.link, who, ...(e.id ? { emails: [e.id] } : {}) });
    }
  }
}

// The newest code still fresh, for the menu bar.
export async function lastCode(userId: string): Promise<{ code: string; who: string } | null> {
  const since = new Date(Date.now() - FRESH_MS).toISOString();
  const { data } = await db.from("emails").select("sender, sender_email, quick").eq("user_id", userId).gte("received_at", since).not("quick", "is", null).order("received_at", { ascending: false }).limit(10);
  const hit = (data ?? []).find((e) => (e.quick as Quick | null)?.code);
  return hit ? { code: (hit.quick as Quick).code!, who: nameOf(hit.sender as string, hit.sender_email as string) } : null;
}
