// The Brief: what needs the user today, who they are waiting on, and what
// Tabellar handled since yesterday. Built from what the engine already
// decided and stored (drafts, proposals, meetings, todos, questions, the
// action log), so every line is something that is there to act on. Today's
// calendar comes from /calendar/events.
//
// Each line that needs the user, and each person they wait on, carries its
// answers (answers.ts), so nothing has to be opened to deal with it.
//
// Every line that is about an email says what the email says (its summary),
// so a decision can be made without opening it.
//
// profiles.brief holds the settings: the time of day a new Brief starts, how
// long it is, which sections it has, and whether it goes out then (a
// notification, and the whole Brief on Telegram).

import { db } from "./db.ts";
import type { Away } from "./awake.ts";
import { options, type Options } from "./answers.ts";
import { trustable } from "./drafts.ts";
import { normalizeLevel } from "./policy.ts";
import { followupList } from "./followups.ts";
import { inQuietHours, notify, wallClock, minutes, type Hours } from "./notify.ts";
import { allPrefs, displayName, namesOf, pick, stops } from "./profile.ts";
import { statusOnly } from "./persona.ts";
import { mattersOf, membersOfAll } from "./matters.ts";
import { handedKeys } from "./delegates.ts";

const HANDLED_MAX = 200;
const ASKS_DAYS = 3;
const DAY = 86_400_000;

// ── Settings ────────────────────────────────────────────────────────────────

export const SECTIONS = ["needs", "todos", "waiting", "calendar", "handled"] as const;
// Sections added after settings were first kept: on, until turned off.
const LATER: Record<string, number> = { todos: 2 };
const VERSION = 2;
const LENGTHS = { short: { needs: 3, waiting: 3, todos: 5 }, standard: { needs: 6, waiting: 5, todos: 8 }, long: { needs: 12, waiting: 10, todos: 15 } };

export type BriefSettings = { time: string; length: keyof typeof LENGTHS; sections: string[]; notify: boolean; v: number };

export function briefSettings(stored: unknown): BriefSettings {
  const b = (stored ?? {}) as Partial<BriefSettings>;
  const v = Number(b.v) || 1;
  return {
    time: /^([01]\d|2[0-3]):[0-5]\d$/.test(String(b.time)) ? String(b.time) : "08:00",
    length: b.length && b.length in LENGTHS ? b.length : "standard",
    sections: Array.isArray(b.sections) ? SECTIONS.filter((s) => b.sections!.includes(s) || (LATER[s] ?? 0) > v) : [...SECTIONS],
    notify: b.notify !== false,
    v: VERSION,
  };
}

const zoneOf = (profile: Record<string, unknown> | null | undefined) => (profile?.working_hours as Hours | null)?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

// The day today's Brief belongs to, in the user's zone, whether its time
// has come and how many minutes ago. `since` is the same time the day before: what was handled counts
// from there, so a Brief always covers a whole night.
export function briefDay(settings: BriefSettings, tz: string, at = new Date()): { day: string; due: boolean; past: number; since: string } {
  const now = wallClock(tz, at);
  const past = now.minute - minutes(settings.time);
  return { day: now.day, due: past >= 0, past, since: new Date(at.getTime() - past * 60_000 - DAY).toISOString() };
}

// ── The lines ───────────────────────────────────────────────────────────────

export type NeedItem = Options & {
  key: string;
  kind: "reply" | "forward" | "approve" | "meeting" | "todo" | "question" | "back" | "read" | "asks" | "proof";
  who: string; // the person, or "Todo", or "Tabellar"
  text: string; // one line: what it is
  about: string; // what the email says, in a sentence, when it is about one
  subject: string; // the email's subject, when it is about one
  email_id: string | null;
  id: string; // the draft, action, meeting, todo or question
  start?: string; // a meeting's start
  due?: string; // a todo's day, YYYY-MM-DD
  link?: string; // a todo's link, the form or page it is done on
  // Other emails about the same matter (matters.ts), folded into this line.
  also?: { who: string; email_id: string; subject: string }[];
};

export type WaitingItem = Options & { key: string; email_id: string; thread_id: string; who: string; address: string; text: string; subject: string; sent_at: string };

// Mail since the Brief began that is worth knowing about: what the model
// thought important, or something that asks the user, said in one line (its
// summary). `what` is what was done about it, if anything.
export type NewsItem = { key: string; email_id: string; who: string; text: string; subject: string; what: string; asks: boolean; at: string };

// The rest of that mail, sorted without the user: `kind` is "calendar" or the
// category.
export type HandledItem = { email_id: string; who: string; subject: string; what: string; kind: string; at: string };

// The mail an automation gathered at its time.
export type Digest = { id: string; title: string; at: string; items: { email_id: string; who: string; text: string; at: string }[] };

// What was put on the calendar, moved or taken off by mail.
export type Change = { id: string; text: string; email_id: string | null; at: string };
// `news` is for Ask and connected programs; the window and Telegram leave it out.
export type Brief = { settings: BriefSettings; changes: Change[]; away: string | null; digests: Digest[]; needs: NeedItem[]; more: number; todos: NeedItem[]; todosMore: number; proof: NeedItem | null; waiting: WaitingItem[]; waitingMore: number; news: NewsItem[]; newsMore: number; handled: HandledItem[]; day: string; at: string };

type Row = Record<string, unknown>;

const CATEGORY: Record<string, string> = { "action-required": "Action required", important: "Important", updates: "Updates", promotions: "Promotions" };
// What was done about mail worth knowing, as its line says it (not its labels).
const DONE_WORDS = new Set(["Todo added", "Replied", "Meeting proposed", "Unsubscribed", "Snoozed", "On calendar"]);

// What a proposal would do, in a few words: the decision the line asks for.
function proposalText(p: Row): string {
  const d = (p.detail as Row | null) ?? {};
  if (p.kind === "draft" && d.forward) return `Forward ${String(d.subject ?? "")}`;
  if (p.kind === "draft" || p.kind === "send") return "Send the reply Tabellar wrote?";
  if (p.kind === "todo") return `Add the todo "${String(d.text ?? "")}"?`;
  if (p.kind === "meeting") return `Put "${String(d.title ?? "")}" on your calendar?`;
  return `${String(p.summary ?? "")}?`;
}

// The lines past its length are counted; `all` lists them too.
const ALL_MAX = 100;
export async function brief(userId: string, { all: every = false } = {}): Promise<Brief> {
  const { data: profile } = await db.from("profiles").select("working_hours, brief, autonomy_level, proof, away").eq("id", userId).maybeSingle();
  const settings = briefSettings(profile?.brief);
  const { day: today, since } = briefDay(settings, zoneOf(profile));
  const max = LENGTHS[settings.length];

  const [drafts, proposals, meetings, todos, questions, recent, prefs, owed, back, hidden, unread, placed, gathered, events, leaving, askingMail] = await Promise.all([
    db.from("draft_emails").select("id, email_id, subject, to_addresses, forward, created_at").eq("user_id", userId).or("email_id.not.is.null,forward.not.is.null").order("created_at", { ascending: false }).limit(200),
    db.from("action_log").select("id, kind, email_id, summary, detail, hash, created_at").eq("user_id", userId).eq("status", "proposed").or("kind.neq.label,source.eq.automation").order("created_at", { ascending: false }).limit(200),
    db.from("meetings").select("id, email_id, title, start_time, as_written").eq("user_id", userId).eq("status", "proposed").order("start_time", { ascending: true }).limit(100),
    db.from("todos").select("id, email_id, text, due, link, created_at").eq("user_id", userId).eq("is_completed", false).order("created_at", { ascending: false }).limit(200),
    db.from("questions").select("id, text, email_id").eq("user_id", userId).eq("status", "open").order("created_at", { ascending: true }),
    db
      .from("emails")
      .select("id, thread_id, subject, sender, sender_email, received_at, label_ids, is_archived, email_processed(category, calendar, summary)")
      .eq("user_id", userId)
      .gte("received_at", since)
      .order("received_at", { ascending: false })
      .limit(1000),
    allPrefs(userId),
    followupList(userId).catch(() => []),
    db.from("emails").select("id, subject, sender, sender_email, snooze_until").eq("user_id", userId).eq("is_snoozed", false).eq("is_archived", false).not("snooze_until", "is", null).is("resolved_at", null).limit(100),
    db.from("emails").select("id").eq("user_id", userId).eq("is_snoozed", true),
    db.from("emails").select("id, subject, sender, sender_email, received_at, email_processed(summary)").eq("user_id", userId).eq("is_read", false).eq("is_archived", false).eq("is_calendar", false).gte("received_at", new Date(Date.now() - 7 * DAY).toISOString()).not("label_ids", "cs", '{"SENT"}').order("received_at", { ascending: false }).limit(500),
    db.from("email_processed").select("email_id, brief").eq("user_id", userId).not("brief", "is", null).order("processed_at", { ascending: false }).limit(2000),
    db.from("automations").select("id, text, digest").eq("user_id", userId).not("digest", "is", null),
    db.from("action_log").select("id, summary, email_id, created_at").eq("user_id", userId).eq("kind", "event").eq("status", "done").gte("created_at", since).order("created_at", { ascending: false }).limit(20),
    db.from("scheduled_emails").select("thread_id").eq("user_id", userId).eq("status", "pending"),
    // Mail of the last days that asks the user and has nothing made for it yet.
    db
      .from("emails")
      .select("id, thread_id, subject, sender, sender_email, received_at, email_processed!inner(category, calendar, summary)")
      .eq("user_id", userId)
      .eq("is_archived", false)
      .eq("is_snoozed", false)
      .is("resolved_at", null)
      .eq("is_calendar", false)
      .eq("email_processed.category", "action-required")
      .not("label_ids", "cs", '{"SENT"}')
      .gte("received_at", new Date(Date.now() - ASKS_DAYS * DAY).toISOString())
      .order("received_at", { ascending: false })
      .limit(100),
  ]);
  // Where an automation put an email: first, or out of the Brief.
  const place = new Map<string, string>(((placed.data ?? []) as Row[]).map((r) => [String(r.email_id), String(r.brief)]));
  // Nothing about a snoozed email shows until it is back.
  const snoozed = new Set((hidden.data ?? []).map((e) => String(e.id)));
  for (const r of [drafts, proposals, meetings]) r.data = ((r.data ?? []) as Row[]).filter((x) => !snoozed.has(String(x.email_id ?? "")) && place.get(String(x.email_id ?? "")) !== "out");

  // The people the needs are about, and what each email says, by email.
  const ids = new Set<string>();
  for (const r of [...(drafts.data ?? []), ...(proposals.data ?? []), ...(meetings.data ?? []), ...(todos.data ?? []), ...(questions.data ?? [])] as Row[]) if (r.email_id) ids.add(String(r.email_id));
  const senders = new Map<string, { who: string; address: string; subject: string; received: string; own: boolean; thread: string; about: string }>();
  const list = [...ids];
  for (let i = 0; i < list.length; i += 300) {
    const { data } = await db.from("emails").select("id, sender, sender_email, recipients, subject, snippet, received_at, label_ids, thread_id, email_processed(summary)").in("id", list.slice(i, i + 300));
    for (const e of (data ?? []) as Row[]) {
      // On the user's own mail it is about the one it went to.
      const own = ((e.label_ids as string[] | null) ?? []).includes("SENT");
      const to = String(e.recipients ?? "").split(",")[0].trim();
      const p = (Array.isArray(e.email_processed) ? e.email_processed[0] : e.email_processed) as Row | null;
      senders.set(String(e.id), { own, thread: String(e.thread_id ?? ""), who: own ? displayName(to, to) : displayName(e.sender as string, String(e.sender_email ?? "")), address: String(e.sender_email ?? "").toLowerCase(), subject: String(e.subject || "(no subject)"), received: String(e.received_at ?? ""), about: String(p?.summary || e.snippet || "").trim() });
    }
  }
  const whoOf = (emailId: unknown) => senders.get(String(emailId ?? ""))?.who ?? "";
  const matters = (address: unknown) => pick(prefs, String(address ?? "").toLowerCase(), "").some((p) => p.value === "vip");
  // What a line about an email shows beside its decision.
  const of = (emailId: unknown) => {
    const e = senders.get(String(emailId ?? ""));
    return { about: e?.about ?? "", subject: e?.subject ?? "" };
  };
  const vip = (emailId: unknown) => pick(prefs, senders.get(String(emailId ?? ""))?.address ?? "", "").some((p) => p.value === "vip");

  // Ranked: an overdue todo, a meeting in the next day, a reply for someone
  // who matters and mail back from snooze, unread mail from someone who
  // matters, other replies and approvals, other meetings, todos due today,
  // then the questions. Newest first within each.
  type Ranked = Omit<NeedItem, keyof Options> & { rank: number; at: string };
  const all: Ranked[] = [];
  const draftedEmails = new Set<string>();
  for (const d of (drafts.data ?? []) as Row[]) {
    const handsOn = (d.forward as { email_id?: string } | null)?.email_id;
    if (handsOn) {
      all.push({ key: `draft:${d.id}`, kind: "forward", who: String((d.to_addresses as string[] | null)?.[0] ?? ""), text: `Forward ${String(d.subject ?? "")}?`, ...of(handsOn), email_id: handsOn, id: String(d.id), rank: 3, at: String(d.created_at) });
      continue;
    }
    if (!d.email_id) continue;
    draftedEmails.add(String(d.email_id));
    const s = senders.get(String(d.email_id));
    all.push({ key: `draft:${d.id}`, kind: "reply", who: s?.who || String((d.to_addresses as string[] | null)?.[0] ?? ""), text: s?.own ? "Send the follow-up Tabellar wrote?" : "Send the reply Tabellar wrote?", ...of(d.email_id), email_id: String(d.email_id), id: String(d.id), rank: vip(d.email_id) ? 2 : 3, at: String(d.created_at) });
  }
  for (const p of (proposals.data ?? []) as Row[]) {
    if (p.kind === "draft" && draftedEmails.has(String(p.email_id))) continue;
    all.push({ key: `act:${p.id}`, kind: "approve", who: whoOf(p.email_id) || "Tabellar", text: proposalText(p), ...of(p.email_id), email_id: (p.email_id as string) ?? null, id: String(p.id), rank: vip(p.email_id) ? 2 : 3, at: String(p.created_at) });
  }
  const soon = Date.now() + DAY;
  for (const m of (meetings.data ?? []) as Row[]) {
    const start = String(m.start_time);
    if (new Date(start).getTime() < Date.now() - 3_600_000) continue; // already over
    all.push({ key: `meeting:${m.id}`, kind: "meeting", who: whoOf(m.email_id) || "Meeting", text: `Put "${String(m.title ?? "Meeting")}" on your calendar?`, ...of(m.email_id), email_id: (m.email_id as string) ?? null, id: String(m.id), start, rank: new Date(start).getTime() < soon ? 1 : 4, at: start });
  }
  // Todos are a list of their own, not decisions: overdue first, then by day,
  // then the newest without one.
  const toDo: Ranked[] = [];
  for (const t of (todos.data ?? []) as Row[]) {
    if (t.email_id && (snoozed.has(String(t.email_id)) || place.get(String(t.email_id)) === "out")) continue;
    const due = t.due ? String(t.due) : "";
    toDo.push({ key: `todo:${t.id}`, kind: "todo", who: whoOf(t.email_id) || "Todo", text: String(t.text), ...of(t.email_id), email_id: (t.email_id as string) ?? null, id: String(t.id), ...(due ? { due } : {}), ...(t.link ? { link: String(t.link) } : {}), rank: !due ? 2 : due <= today ? 0 : 1, at: due || String(t.created_at) });
  }
  // Each open question on a line of its own, beside the email it came from.
  for (const q of (questions.data ?? []) as Row[]) {
    all.push({ key: `question:${q.id}`, kind: "question", who: whoOf(q.email_id) || "Tabellar", text: String(q.text), ...of(q.email_id), email_id: (q.email_id as string) ?? null, id: String(q.id), rank: q.email_id ? 3.5 : 6, at: "" });
  }
  // One line per thread is enough: mail with a line of its own already is not repeated.
  const listed = new Set(all.map((n) => n.email_id));
  for (const e of (back.data ?? []) as Row[]) {
    if (listed.has(String(e.id))) continue;
    listed.add(String(e.id));
    all.push({ key: `back:${e.id}`, kind: "back", who: displayName(e.sender as string, String(e.sender_email ?? "")), text: "Back from snooze", about: "", subject: String(e.subject || "(no subject)"), email_id: String(e.id), id: String(e.id), rank: 2, at: String(e.snooze_until) });
  }
  for (const e of (unread.data ?? []) as Row[]) {
    const at = place.get(String(e.id));
    if (listed.has(String(e.id)) || at === "out" || (at !== "first" && !matters(e.sender_email))) continue;
    const p = (Array.isArray(e.email_processed) ? e.email_processed[0] : e.email_processed) as Row | null;
    all.push({ key: `read:${e.id}`, kind: "read", who: displayName(e.sender as string, String(e.sender_email ?? "")), text: "Unread, from someone you marked as most important", about: String(p?.summary || ""), subject: String(e.subject || "(no subject)"), email_id: String(e.id), id: String(e.id), rank: 2.5, at: String(e.received_at) });
  }
  // Mail that asks the user, with nothing made for it: no draft (they deal with
  // it themselves, or Tabellar was told to only tell them), not answered in its
  // thread since, nothing done about it. One line a thread.
  const asks = ((askingMail.data ?? []) as Row[]).filter((e) => !listed.has(String(e.id)) && place.get(String(e.id)) !== "out" && !stops(pick(prefs, String(e.sender_email ?? ""), String(e.subject ?? "")), "notify"));
  const askThreads = [...new Set(asks.map((e) => String(e.thread_id ?? "")).filter(Boolean))];
  const lastSent = new Map<string, string>();
  const actedOn = new Set<string>();
  if (asks.length) {
    const [{ data: sent }, { data: log }] = await Promise.all([
      db.from("emails").select("thread_id, received_at").eq("user_id", userId).contains("label_ids", ["SENT"]).in("thread_id", askThreads),
      db.from("action_log").select("email_id").eq("user_id", userId).in("status", ["done", "proposed"]).in("kind", ["draft", "send", "todo", "meeting", "event", "archive", "snooze"]).in("email_id", asks.map((e) => String(e.id))),
    ]);
    for (const r of (sent ?? []) as Row[]) if (String(r.received_at) > (lastSent.get(String(r.thread_id)) ?? "")) lastSent.set(String(r.thread_id), String(r.received_at));
    for (const r of (log ?? []) as Row[]) actedOn.add(String(r.email_id));
  }
  const askedIn = new Set<string>();
  for (const e of asks) {
    const thread = String(e.thread_id || e.id);
    const p = (Array.isArray(e.email_processed) ? e.email_processed[0] : e.email_processed) as Row | null;
    if (p?.calendar || actedOn.has(String(e.id)) || askedIn.has(thread) || (lastSent.get(thread) ?? "") > String(e.received_at) || statusOnly(`${e.subject ?? ""}\n${p?.summary ?? ""}`)) continue;
    askedIn.add(thread);
    listed.add(String(e.id));
    all.push({ key: `asks:${e.id}`, kind: "asks", who: displayName(e.sender as string, String(e.sender_email ?? "")), text: "Waits for your answer; nothing is drafted yet", about: String(p?.summary || ""), subject: String(e.subject || "(no subject)"), email_id: String(e.id), id: String(e.id), rank: matters(e.sender_email) ? 2 : 3.2, at: String(e.received_at) });
  }
  for (const n of all) if (n.email_id && place.get(n.email_id) === "first") n.rank = -1;

  // One line a matter: mail about the same thing from others folds into the
  // first line about it, and mail whose matter has a todo is that todo.
  const matterOf = await mattersOf([...new Set([...all, ...toDo].map((n) => n.email_id).filter(Boolean) as string[])]);
  const root = (id: string | null) => (id ? (matterOf.get(id) ?? id) : "");
  const todoMatters = new Set(toDo.map((t) => root(t.email_id)).filter(Boolean));
  const shown = new Map<string, Ranked>();
  all.sort((a, b) => a.rank - b.rank || b.at.localeCompare(a.at));
  for (const n of [...all]) {
    const m = root(n.email_id);
    if (!m) continue;
    const first = shown.get(m);
    // Decisions stay; mail that only asks to be looked at goes with its matter.
    const folds = (n.kind === "asks" || n.kind === "read" || n.kind === "back") && (first || todoMatters.has(m));
    if (!folds) {
      if (!first) shown.set(m, n);
      continue;
    }
    all.splice(all.indexOf(n), 1);
    const holder = first ?? toDo.find((t) => root(t.email_id) === m);
    if (holder && n.email_id && holder.email_id !== n.email_id) (holder.also ??= []).push({ who: n.who, email_id: n.email_id, subject: n.subject });
  }
  // Two todos of one matter are one: the first made, with the day and link of either.
  const todoOfMatter = new Map<string, Ranked>();
  for (const t of [...toDo].reverse()) {
    const m = t.email_id ? matterOf.get(t.email_id) : undefined;
    if (!m) continue;
    const kept = todoOfMatter.get(m);
    if (!kept) {
      todoOfMatter.set(m, t);
      continue;
    }
    if (!kept.link && t.link) kept.link = t.link;
    if (t.due && (!kept.due || t.due < kept.due)) {
      kept.due = t.due;
      kept.rank = t.rank;
      kept.at = t.at;
    }
    toDo.splice(toDo.indexOf(t), 1);
  }
  // Who else wrote about a todo's matter.
  const members = await membersOfAll(userId, [...new Set(toDo.map((t) => (t.email_id ? matterOf.get(t.email_id) : undefined)).filter((m): m is string => !!m))]);
  for (const t of toDo) {
    for (const e of members.get(root(t.email_id)) ?? []) {
      if (e.id === t.email_id || t.also?.some((a) => a.email_id === e.id)) continue;
      (t.also ??= []).push({ who: displayName(e.sender, e.sender_email), email_id: e.id, subject: e.subject });
    }
  }
  // A bare address is a person's or company's name where one is known.
  const names = await namesOf(userId, [...all.map((n) => n.who), ...owed.map((f) => f.recipient_email), ...((recent.data ?? []) as Row[]).map((e) => String(e.sender_email ?? ""))]);
  const named = (who: string, address = who) => (who.includes("@") ? (names.get(address.toLowerCase()) ?? who) : who);
  for (const n of [...all, ...toDo]) {
    n.who = named(n.who);
    for (const a of n.also ?? []) a.who = named(a.who);
    // A bare no-reply address says less than a person who wrote about it too.
    const person = n.who.includes("@") ? n.also?.find((a) => a.who && !a.who.includes("@")) : undefined;
    if (person) {
      n.also = [{ who: n.who, email_id: String(n.email_id), subject: n.subject }, ...n.also!.filter((a) => a !== person)];
      n.who = person.who;
      n.email_id = person.email_id;
      n.subject = person.subject;
    }
  }

  // Who owes the user an answer: their most important people first, then the longest wait.
  // One with a follow-up drafted or on its way is a line of its own, or none.
  const chased = new Set([...[...draftedEmails].map((id) => senders.get(id)?.thread), ...(leaving.data ?? []).map((r) => r.thread_id)].filter(Boolean).map(String));
  const waiting = owed.filter((f) => !chased.has(f.thread_id));
  waiting.sort((a, b) => Number(matters(b.recipient_email)) - Number(matters(a.recipient_email)));

  // What an assistant holds is theirs until it comes back.
  const handed = await handedKeys(userId);
  for (const list of [all, toDo]) for (let i = list.length - 1; i >= 0; i--) if (handed.has(list[i].key)) list.splice(i, 1);
  all.sort((a, b) => a.rank - b.rank || (a.kind === "meeting" || a.kind === "todo" ? a.at.localeCompare(b.at) : b.at.localeCompare(a.at)));
  const length = every ? ALL_MAX : max.needs;
  const needs: NeedItem[] = [];
  for (const { rank: _rank, at: _at, ...n } of all.slice(0, length)) {
    const o = await options(userId, n.key);
    if (o) needs.push({ ...n, ...o });
  }
  toDo.sort((a, b) => a.rank - b.rank || (a.rank === 2 ? b.at.localeCompare(a.at) : a.at.localeCompare(b.at)));
  const todoLength = every ? ALL_MAX : max.todos;
  const todoLines: NeedItem[] = [];
  for (const { rank: _rank, at: _at, ...n } of toDo.slice(0, todoLength)) {
    const o = await options(userId, n.key);
    if (o) todoLines.push({ ...n, ...o });
  }
  const waits: WaitingItem[] = [];
  for (const f of waiting.slice(0, max.waiting)) {
    const o = await options(userId, `wait:${f.key}`);
    if (o) waits.push({ key: `wait:${f.key}`, email_id: f.email_id, thread_id: f.thread_id, who: named(f.recipient_name, f.recipient_email), address: f.recipient_email, text: f.asked || f.subject, subject: f.subject, sent_at: f.sent_at, ...o });
  }
  const needIds = new Set([...all, ...toDo].flatMap((n) => [n.email_id, ...(n.also ?? []).map((a) => a.email_id)]).filter(Boolean) as string[]);

  // Handled: mail of the last day that needs nothing from the user, with
  // what Tabellar did with it in words.
  const mail = ((recent.data ?? []) as Row[]).filter((e) => {
    const labels = (e.label_ids as string[] | null) ?? [];
    if (labels.includes("SENT") || needIds.has(String(e.id)) || place.get(String(e.id)) === "out") return false;
    const raw = e.email_processed as Row | Row[] | null;
    if (!(Array.isArray(raw) ? raw[0] : raw)) return false; // not read yet
    return !stops(pick(prefs, String(e.sender_email ?? ""), String(e.subject ?? "")), "briefing");
  });
  const done = new Map<string, string[]>();
  const acted = new Set<string>();
  const mailIds = mail.map((e) => String(e.id));
  for (let i = 0; i < mailIds.length; i += 300) {
    const { data } = await db.from("action_log").select("email_id, kind, summary, detail").eq("user_id", userId).eq("status", "done").in("email_id", mailIds.slice(i, i + 300));
    for (const r of (data ?? []) as Row[]) {
      const d = (r.detail as Row | null) ?? {};
      const words =
        r.kind === "label" ? String(d.label ?? "").replace(/^Tabellar\//, "") : r.kind === "todo" ? "Todo added" : r.kind === "archive" ? "Archived" : r.kind === "send" ? "Replied" : r.kind === "meeting" ? "Meeting proposed" : r.kind === "unsubscribe" ? "Unsubscribed" : r.kind === "snooze" ? "Snoozed" : r.kind === "read" ? "Marked read" : r.kind === "event" ? "On calendar" : "";
      if (!words) continue;
      if (r.kind !== "label") acted.add(String(r.email_id));
      const list = done.get(String(r.email_id)) ?? [];
      if (!list.includes(words)) list.push(words);
      done.set(String(r.email_id), list);
    }
  }
  // What the user answered since it came: mail that asked and was answered
  // asks no more.
  const first = (e: Row) => {
    const raw = e.email_processed as Row | Row[] | null;
    return (Array.isArray(raw) ? raw[0] : raw) as Row;
  };
  const threads = [...new Set(mail.filter((e) => first(e).category === "action-required").map((e) => String(e.thread_id ?? "")).filter(Boolean))];
  const answeredAt = new Map<string, string>();
  for (let i = 0; i < threads.length; i += 300) {
    const { data } = await db.from("emails").select("thread_id, received_at").eq("user_id", userId).contains("label_ids", ["SENT"]).in("thread_id", threads.slice(i, i + 300)).gte("received_at", since);
    for (const r of (data ?? []) as Row[]) if (String(r.received_at) > (answeredAt.get(String(r.thread_id)) ?? "")) answeredAt.set(String(r.thread_id), String(r.received_at));
  }
  // Worth knowing: important mail, and mail that asks the user, one line a
  // thread, what still asks first. Archived mail the user has seen to. The
  // rest was sorted.
  const asking: NewsItem[] = [];
  const told: NewsItem[] = [];
  const handled: HandledItem[] = [];
  const inNews = new Set<string>();
  for (const e of mail) {
    const p = first(e);
    const cal = p.calendar as Row | null;
    const id = String(e.id);
    const words = done.get(id) ?? [];
    const who = named(displayName(e.sender as string, String(e.sender_email ?? "")), String(e.sender_email ?? ""));
    const answered = (answeredAt.get(String(e.thread_id ?? "")) ?? "") > String(e.received_at);
    const asks = p.category === "action-required" && !cal && !acted.has(id) && !answered;
    if (!cal && !e.is_archived && (p.category === "important" || p.category === "action-required")) {
      const thread = String(e.thread_id || id);
      if (inNews.has(thread)) continue;
      inNews.add(thread);
      const did = answered ? "You replied" : (words.find((w) => DONE_WORDS.has(w)) ?? "");
      (asks ? asking : told).push({ key: `news:${id}`, email_id: id, who, text: String(p.summary || e.subject || "(no subject)"), subject: String(e.subject || "(no subject)"), what: asks ? "Asks you" : did, asks, at: String(e.received_at) });
      continue;
    }
    if (handled.length >= HANDLED_MAX) continue;
    if (cal) words.unshift(cal.method === "CANCEL" ? "Cancelled event" : cal.on_calendar ? "On calendar" : "Invitation");
    if (!words.length) words.push(CATEGORY[String(p.category)] ?? "Sorted");
    handled.push({ email_id: id, who, subject: String(e.subject || "(no subject)"), what: words.slice(0, 2).join(", "), kind: cal ? "calendar" : String(p.category ?? ""), at: String(e.received_at) });
  }
  const allNews = [...asking, ...told];
  const news = allNews.slice(0, every ? ALL_MAX : max.needs);

  // Digests gathered since this Brief began.
  const digests: Digest[] = [];
  for (const a of (gathered.data ?? []) as Row[]) {
    const d = a.digest as { at: string; emails: string[] };
    if (d.at < since) continue;
    const { data } = await db.from("emails").select("id, sender, sender_email, subject, received_at, email_processed(summary)").in("id", d.emails).order("received_at", { ascending: false });
    const items = ((data ?? []) as Row[]).map((e) => {
      const p = (Array.isArray(e.email_processed) ? e.email_processed[0] : e.email_processed) as Row | null;
      return { email_id: String(e.id), who: displayName(e.sender as string, String(e.sender_email ?? "")), text: String(p?.summary || e.subject || "(no subject)"), at: String(e.received_at) };
    });
    if (items.length) digests.push({ id: String(a.id), title: String(a.text), at: d.at, items });
  }

  return {
    settings,
    changes: ((events.data ?? []) as Row[]).map((r) => ({ id: String(r.id), text: String(r.summary), email_id: (r.email_id as string) ?? null, at: String(r.created_at) })),
    away: await awayLine(userId, profile?.away as Away | null),
    digests,
    needs,
    more: Math.max(0, all.length - length),
    todos: todoLines,
    todosMore: Math.max(0, toDo.length - todoLength),
    proof: await proofLine(userId, profile, today),
    waitingMore: Math.max(0, waiting.length - max.waiting),
    waiting: waits,
    news,
    newsMore: Math.max(0, allNews.length - news.length),
    handled,
    day: today,
    at: new Date().toISOString(),
  };
}

// For some hours after Tabellar was away (awake.ts): how long, and what came
// meanwhile.
const AWAY_SHOWN_MS = 6 * 3600_000;
const plural = (n: number, one: string) => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;
async function awayLine(userId: string, away: Away | null): Promise<string | null> {
  if (!away || Date.now() - Date.parse(away.to) > AWAY_SHOWN_MS) return null;
  const hours = Math.max(1, Math.round((Date.parse(away.to) - Date.parse(away.from)) / 3600_000));
  const came = () => db.from("emails").select("id, email_processed(id)").eq("user_id", userId).eq("is_receipt", false).not("label_ids", "cs", '{"SENT"}').gt("received_at", away.from).lte("received_at", away.to).limit(5000);
  const mail = ((await came()).data ?? []) as Row[];
  const left = mail.filter((e) => !(Array.isArray(e.email_processed) ? e.email_processed.length : e.email_processed)).length;
  const read = !mail.length ? "Nothing came meanwhile." : `${plural(mail.length, "email")} came meanwhile${left ? `, ${left} still to read.` : mail.length === 1 ? ", and it is read." : ", all read."}`;
  return `Tabellar was away for ${hours < 48 ? plural(hours, "hour") : plural(Math.round(hours / 24), "day")}. ${read}`;
}

// ── Proof before trust ──────────────────────────────────────────────────────

// Once, after a week of drafts that mostly went out word for word: how many
// did, and the offer to let the ones to people the user knows go on their own.
const PROOF_DAYS = 7;
const PROOF_FROM = 5;
const PROOF_SHARE = 0.7;
async function proofLine(userId: string, profile: Row | null, day: string): Promise<NeedItem | null> {
  const level = normalizeLevel(profile?.autonomy_level);
  if ((level !== "suggest" && level !== "assist") || (profile?.proof && profile.proof !== day)) return null;
  const { kept: k, people } = await trustable(userId);
  if (!k.first || Date.now() - new Date(k.first).getTime() < PROOF_DAYS * DAY) return null;
  const everyone = k.decided >= PROOF_FROM && k.unchanged >= k.decided * PROOF_SHARE;
  if (!everyone && !people.length) return null;
  const o = await options(userId, "proof:");
  if (!o) return null;
  // The people by name: replies to them alone may go out on their own.
  let text = `${k.unchanged} of ${k.decided} drafts were sent unchanged. Let replies to people you know go out on their own?`;
  if (people.length) {
    const names = await namesOf(userId, people);
    const named = people.map((a) => names.get(a) ?? a);
    const who = named.length <= 3 ? named.join(", ").replace(/, ([^,]*)$/, " and $1") : `${named.slice(0, 2).join(", ")} and ${named.length - 2} others`;
    const theirs = k.people.filter((p) => people.includes(p.address));
    const sum = (f: (p: { decided: number; unchanged: number }) => number) => theirs.reduce((n, p) => n + f(p), 0);
    text = `Your last ${sum((p) => p.decided)} drafts to ${who} went out unchanged ${sum((p) => p.unchanged)} times. Let Tabellar send to them on its own?`;
  }
  return { key: "proof:", kind: "proof", who: "Tabellar", text, about: "", subject: "", email_id: null, id: "", ...o };
}

// It was on screen today: it is not brought up on another day.
export async function proofShown(userId: string, day: string): Promise<void> {
  await db.from("profiles").update({ proof: day }).eq("id", userId).is("proof", null);
}

// What Tabellar asked the user to decide in the last seven days, against the
// mail that came: drafts, proposals, meetings and questions, each once, not
// what a rule or time took back.
export async function decisions(userId: string): Promise<{ asked: number; mail: number; per100: number | null }> {
  const since = new Date(Date.now() - 7 * DAY).toISOString();
  const [{ data: log }, { count: questions }, { count: mail }] = await Promise.all([
    db.from("action_log").select("id, kind, email_id, hash, source, reason, status").eq("user_id", userId).in("source", ["engine", "automation"]).in("status", ["proposed", "done", "dismissed", "undone"]).gte("created_at", since),
    db.from("questions").select("id", { count: "exact", head: true }).eq("user_id", userId).in("status", ["open", "answered", "skipped"]).gte("created_at", since),
    db.from("emails").select("id", { count: "exact", head: true }).eq("user_id", userId).gte("received_at", since).eq("is_receipt", false).not("label_ids", "cs", '{"SENT"}'),
  ]);
  const asked = new Set<string>();
  for (const r of (log ?? []) as Row[]) {
    if (!(r.hash || r.kind === "draft" || r.kind === "meeting") || (r.kind === "label" && r.source === "engine")) continue;
    if (r.reason === "Read again" || r.reason === "Your preference") continue;
    asked.add(`${r.kind}:${r.email_id ?? r.id}`);
  }
  const n = asked.size + (questions ?? 0);
  return { asked: n, mail: mail ?? 0, per100: mail ? Math.round((n / mail) * 100) : null };
}

// How many emails wait on the user: the count on the Inbox and in the menu bar.
export async function needCount(userId: string): Promise<number> {
  const [drafts, proposals, meetings, back, hidden, going] = await Promise.all([
    db.from("draft_emails").select("email_id, forward").eq("user_id", userId).or("email_id.not.is.null,forward.not.is.null"),
    db.from("action_log").select("email_id").eq("user_id", userId).eq("status", "proposed").or("kind.neq.label,source.eq.automation").not("email_id", "is", null),
    db.from("meetings").select("email_id").eq("user_id", userId).eq("status", "proposed").not("email_id", "is", null),
    db.from("emails").select("id").eq("user_id", userId).eq("is_snoozed", false).eq("is_archived", false).not("snooze_until", "is", null).is("resolved_at", null),
    db.from("emails").select("id").eq("user_id", userId).eq("is_snoozed", true),
    db.from("scheduled_emails").select("email_id").eq("user_id", userId).eq("status", "pending").eq("source", "autopilot"),
  ]);
  const need = new Set<string>([...(drafts.data ?? []), ...(proposals.data ?? []), ...(meetings.data ?? [])].map((r) => String(r.email_id ?? (r.forward as { email_id?: string } | null)?.email_id)));
  for (const e of back.data ?? []) need.add(String(e.id));
  for (const e of hidden.data ?? []) need.delete(String(e.id));
  for (const e of going.data ?? []) need.delete(String(e.email_id));
  return need.size;
}

// ── The notification ────────────────────────────────────────────────────────

const LATE_MIN = 6 * 60;
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

// Once a day, when the Brief's time has come (or the quiet hours it fell in
// are over): how many things need the user and the first three, or that
// nothing does. On Telegram it is the whole Brief, with its answers. Nothing
// when the Mac was off until long after. Mail still being read (not `fresh`)
// holds it for at most half an hour, from when its time came or the machine
// woke (`awake` ms ago). Returns whether it went out.
export async function tellBrief(userId: string, { at = new Date(), fresh = true, awake = Infinity } = {}): Promise<boolean> {
  const { data: me } = await db.from("profiles").select("working_hours, brief, brief_told, notification_level, notification_preview, notification_quiet, onboarding").eq("id", userId).maybeSingle();
  if (!me || me.onboarding !== "done" || me.notification_level === "none") return false;
  const settings = briefSettings(me.brief);
  const { day, due, past } = briefDay(settings, zoneOf(me), at);
  if (!settings.notify || !due || me.brief_told === day || inQuietHours(me, at) || (!fresh && Math.min(past, awake / 60_000) < 30)) return false;
  await db.from("profiles").update({ brief_told: day }).eq("id", userId);
  if (past > LATE_MIN) return false;
  const b = await brief(userId);
  const count = b.needs.length + b.more;
  const title = count ? `${count} ${count === 1 ? "decision waits" : "decisions wait"} for you` : "Nothing needs you today";
  const lines = b.needs.slice(0, 3).map((n) => short(n.who === "Todo" || n.who === "Tabellar" ? n.text : `${n.who}: ${n.about || n.subject || n.text}`, 76));
  if (me.notification_preview === false || !lines.length) notify({ title: "Brief", body: title, brief: b });
  else notify({ title: "Brief", subtitle: title, brief: b, body: lines.join("\n") });
  return true;
}
