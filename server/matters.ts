// Matters: emails about the same thing, whoever sent them. A university and a
// program office both asking for one enrolment are one matter: one todo, one
// line in the Brief, no reply drafted for the second. email_processed.matter
// is the first email of the matter; an email on its own has none.
//
// An email is put with an earlier one when they share a thread, or when they
// share words and the fast model, shown the few that do, says they are about
// the same task, form, booking, event or deadline. Only mail that asks the
// user or matters to them is linked: action-required and important.

import { db } from "./db.ts";
import { sameMatter } from "./ai.ts";
import { modelConfigured } from "./llm.ts";
import { displayName } from "./profile.ts";

// `tabellar check` puts its own here.
export const models = { same: sameMatter };

const DAYS = 30;
const MOST = 8; // earlier emails shown to the model
const SHARED = 2; // words two emails must share before the model is asked
const KINDS = ["action-required", "important"];

// Words that say nothing about which matter an email is about.
const STOP = new Set(
  "about above action after again also because been before being below best between both cannot click could dear does doing done down each email emails even every from further have having hello here hers information just letter mail make more most much must need needs once only other please required reminder same should some such than thank thanks that their them then there these they this those through today tomorrow under until update very want week were what when where which while will with within would your yours you'll you're asap note notice important urgent message team regards best dear kind sent send sending received receive"
    .split(" "),
);

// The words an email is about: four letters or more, accents dropped, a plural's s too.
export function wordsOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").split(/[^a-z0-9]+/)) {
    if (raw.length < 4 || /^\d+$/.test(raw) || STOP.has(raw)) continue;
    out.add(raw.length > 4 && raw.endsWith("s") && !raw.endsWith("ss") ? raw.slice(0, -1) : raw);
  }
  return out;
}

type Row = Record<string, unknown>;
type Mail = { id: string; thread_id?: string | null; subject?: string | null; sender?: string | null; sender_email?: string | null; received_at?: string | null };

const one = (r: unknown) => (Array.isArray(r) ? r[0] : r) as Row | null;

// Finds the matter this email is about and keeps it. Returns the matter (the
// first email of it), or null when the email is about something of its own.
export async function linkMatter(userId: string, email: Mail, summary: string, todo = ""): Promise<string | null> {
  const since = new Date(Date.parse(String(email.received_at ?? new Date().toISOString())) - DAYS * 86_400_000).toISOString();
  const { data } = await db
    .from("email_processed")
    .select("email_id, summary, matter, emails!inner(id, thread_id, subject, sender, sender_email, received_at, label_ids)")
    .eq("user_id", userId)
    .in("category", KINDS)
    .neq("email_id", email.id)
    .gte("emails.received_at", since)
    .lte("emails.received_at", String(email.received_at ?? new Date().toISOString()))
    .not("emails.label_ids", "cs", '{"SENT"}')
    .limit(400);
  type Earlier = Row & { summary: string; matter: string | null; email_id: string };
  const rows: Earlier[] = ((data ?? []) as Row[]).map((r) => ({ ...(one(r.emails) as Row), summary: String(r.summary ?? ""), matter: (r.matter as string | null) ?? null, email_id: String(r.email_id) }));
  if (!rows.length) return null;

  // The same thread is the same matter.
  const inThread = email.thread_id ? rows.find((r) => r.thread_id === email.thread_id) : null;
  let found = inThread ?? null;

  if (!found) {
    // What each one asks of the user, where a todo was made of it.
    const { data: todos } = await db.from("todos").select("email_id, text, link").eq("user_id", userId).in("email_id", rows.map((r) => r.email_id));
    const todoOf = new Map(((todos ?? []) as Row[]).map((t) => [String(t.email_id), `${t.text ?? ""} ${t.link ?? ""}`]));
    const mine = wordsOf(`${email.subject ?? ""} ${summary} ${todo}`);
    const ranked = rows
      .map((r) => {
        const theirs = wordsOf(`${r.subject ?? ""} ${r.summary} ${todoOf.get(r.email_id) ?? ""}`);
        return { r, shared: [...mine].filter((w) => theirs.has(w)).length };
      })
      .filter((x) => x.shared >= SHARED)
      .sort((a, b) => b.shared - a.shared || String(b.r.received_at).localeCompare(String(a.r.received_at)))
      .slice(0, MOST);
    if (!ranked.length || (models.same === sameMatter && !modelConfigured("fast"))) return null;
    const who = (m: Row | Mail) => displayName(String(m.sender ?? ""), String(m.sender_email ?? ""));
    const n = await models.same(
      { from: who(email), subject: String(email.subject ?? ""), summary },
      ranked.map(({ r }) => ({ from: who(r), subject: String(r.subject ?? ""), summary: [r.summary, todoOf.get(r.email_id) ? `Todo: ${todoOf.get(r.email_id)}` : ""].filter(Boolean).join(" ") })),
    );
    found = n ? ranked[n - 1].r : null;
  }
  if (!found) return null;
  const root = found.matter ?? found.email_id;
  if (!found.matter) await db.from("email_processed").update({ matter: root }).eq("email_id", found.email_id);
  await db.from("email_processed").update({ matter: root }).eq("email_id", email.id);
  return root;
}

// Every email of a matter.
export async function membersOf(userId: string, matter: string): Promise<string[]> {
  const { data } = await db.from("email_processed").select("email_id").eq("user_id", userId).eq("matter", matter);
  return [...new Set([matter, ...((data ?? []) as Row[]).map((r) => String(r.email_id))])];
}

// The emails of each of these matters, with who wrote them, oldest first.
export async function membersOfAll(userId: string, matters: string[]): Promise<Map<string, { id: string; sender: string; sender_email: string; subject: string }[]>> {
  const out = new Map<string, { id: string; sender: string; sender_email: string; subject: string }[]>();
  if (!matters.length) return out;
  const { data } = await db.from("email_processed").select("matter, emails!inner(id, sender, sender_email, subject, received_at)").eq("user_id", userId).in("matter", matters).limit(500);
  for (const r of (data ?? []) as Row[]) {
    const e = one(r.emails) as Row;
    const list = out.get(String(r.matter)) ?? [];
    list.push({ id: String(e.id), sender: String(e.sender ?? ""), sender_email: String(e.sender_email ?? ""), subject: String(e.subject || "(no subject)") });
    out.set(String(r.matter), list);
  }
  return out;
}

// The open todo made for any email of the matter, if there is one.
export async function openTodoOf(userId: string, matter: string): Promise<Row | null> {
  const { data } = await db.from("todos").select("*").eq("user_id", userId).eq("is_completed", false).in("email_id", await membersOf(userId, matter)).order("created_at", { ascending: true }).limit(1);
  return ((data ?? []) as Row[])[0] ?? null;
}

// The matter of each of these emails, for those that have one.
export async function mattersOf(ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 300) {
    const { data } = await db.from("email_processed").select("email_id, matter").in("email_id", ids.slice(i, i + 300)).not("matter", "is", null);
    for (const r of (data ?? []) as Row[]) out.set(String(r.email_id), String(r.matter));
  }
  return out;
}

// Once: mail of the last two weeks that came before matters were kept is put
// with its matters, oldest first, as the engine would have.
export async function linkEarlier(userId: string): Promise<void> {
  const { data: me } = await db.from("profiles").select("matters_linked").eq("id", userId).maybeSingle();
  if (!me || me.matters_linked) return;
  const since = new Date(Date.now() - 14 * 86_400_000).toISOString();
  const { data } = await db
    .from("email_processed")
    .select("summary, quick_actions, emails!inner(id, thread_id, subject, sender, sender_email, received_at, label_ids, is_calendar)")
    .eq("user_id", userId)
    .in("category", KINDS)
    .is("matter", null)
    .not("engine_at", "is", null)
    .gte("emails.received_at", since)
    .not("emails.label_ids", "cs", '{"SENT"}')
    .limit(300);
  const rows = ((data ?? []) as Row[]).map((r) => ({ r, e: one(r.emails) as Row })).filter(({ e }) => !e.is_calendar).sort((a, b) => String(a.e.received_at).localeCompare(String(b.e.received_at)));
  for (const { r, e } of rows) {
    const todo = ((r.quick_actions as Row[] | null) ?? []).find((a) => a.action === "add_todo");
    await linkMatter(userId, e as Mail & { id: string }, String(r.summary ?? ""), String(todo?.label ?? ""));
  }
  await db.from("profiles").update({ matters_linked: true }).eq("id", userId);
  if (rows.length) console.log(`[matters] looked at ${rows.length} earlier emails`);
}
