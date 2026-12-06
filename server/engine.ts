// The background engine: works while the window is closed.
//
// A watcher asks each mailbox every few seconds whether it changed (IMAP
// mailboxes also say so at once through IDLE), and
// when it did, brings the change in at once: new mail is stored (the window
// shows it straight away), then the model sorts and summarises it, and the
// engine plans what to do with each new email: a Tabellar label, a reply draft, a todo, a meeting
// proposal. Every two minutes a full cycle runs as well, as a safety net and
// for the slower work (sent mail for Follow-ups, the first read). Each
// planned action goes through actions.act(), which asks the
// policy whether to do it, propose it, or refuse it. What the user told
// Tabellar to do from now on (automations.ts) runs on each new email first.
//
// The model that reads the email has no tools: it returns a category, a
// summary and suggested actions as JSON. What those suggestions can turn into
// is fixed here in code: a draft always goes back to the sender of the email,
// nothing is made that the user's preferences rule out (profile.ts), a todo
// needs the sentence that asks for it (rules.ts), a meeting's time is worked
// out from what the email says and is not proposed when it is already on the
// calendar, and a todo or draft from a sender the user does not know becomes
// a question. A todo is only text, a meeting is only a proposal. Only at
// Autopilot is a reply sent, and then only to the person who wrote, inside the
// thread, after a cancel window (policy.checkAutoSend, outbox.ts).

import { DEFAULT_HOME, HOME } from "./config.ts";
import { db } from "./db.ts";
import { isLocalModel, modelConfigured, notWaiting } from "./llm.ts";
import { draftReply, HOLD, type EmailRow } from "./replies.ts";
import { calendarAccount, mail, type LinkedEvent } from "./providers.ts";
import { syncMail, syncErrors, readBacklog, serial, fillMissingBodies, refreshStored } from "./sync.ts";
import { act, applyWaitingLabels, engineSettings, type Planned } from "./actions.ts";
import { CAP_PER_CYCLE, decide, GAP, looksLikeInstructions, type AutoSend } from "./policy.ts";
import { parseWallClock, wallClockToUtc } from "./agentExecute.ts";
import { ACT_WITHIN_MS, dueOf, meetingOf, RULES_VERSION, todoOf } from "./rules.ts";
import { judgeSent } from "./followups.ts";
import { inQuietHours, notify, worthNotifying } from "./notify.ts";
import { tellBrief } from "./brief.ts";
import { endPass, runOnMail, runTimed, startPass } from "./automations.ts";
import { tellMeetings } from "./prep.ts";
import { VERSION, cannotUpdate, latest, newer } from "./update.ts";
import { answered, anyCaughtUp, beat, onWake, sinceWoke, woke } from "./awake.ts";
import { place } from "./place.ts";
import { firstReadState, refreshWork, relearnStyle, startFirstRead } from "./firstRead.ts";
import { listAccounts, refreshStaleSendAs, replyFrom, type Account } from "./accounts.ts";
import { discardDrafts, mayTouch, syncDrafts, threadDrafts, withdrawAnswered } from "./drafts.ts";
import { ownWords, recipients } from "./writing.ts";
import { handling, kindsOf, personaOf } from "./persona.ts";
import { choicesOf, type Choice } from "./choices.ts";
import { afterSent, put, settledBefore, settles, slotsFor, withAnswers } from "./scheduling.ts";
import { gmailLabelOf, userLabels } from "./labels.ts";
import { linkEarlier, linkMatter, openTodoOf } from "./matters.ts";
import { ownAddresses } from "./senders.ts";
import { ask, covers, MOVED_ON, PASSED, displayName, type Thing, knowsSender, prefsFor, profileContext, retireTrivia, senderQuestion, stops, wroteTo } from "./profile.ts";

const INTERVAL_MS = 2 * 60_000;
const TICK_MS = 20_000;

const LABELS: Record<string, string> = {
  "action-required": "Tabellar/Action required",
  important: "Tabellar/Important",
  updates: "Tabellar/Updates",
  promotions: "Tabellar/Promotions",
};
const SUSPICIOUS_LABEL = "Tabellar/Suspicious";
const NO_REPLY = /no.?reply|noreply|donotreply|do-not-reply|notifications?@|mailer-daemon|bounce/i;

export const engineStatus = {
  lastCycleAt: null as string | null,
  lastError: null as string | null,
  mailError: null as string | null, // set after a few failed checks of a mailbox in a row
  signIn: null as string | null, // the address whose sign-in is no longer accepted
  running: false,
};

async function localUser(): Promise<string | null> {
  const { data } = await db.from("profiles").select("id").limit(1).maybeSingle();
  return (data?.id as string) ?? null;
}

// ── Drafting ────────────────────────────────────────────────────────────────

// A draft the model failed to write is tried again, this often in all.
const DRAFT_TRIES = 3;
const draftTries = new Map<string, number>();

const NEWS_MS = 24 * 3600_000;

// `tabellar check` swaps this for canned text so Autopilot can be run without a model.
export const drafter = { draft: (userId: string, e: EmailRow, auto: boolean, answers?: Choice[]) => draftReply(userId, e, "", { auto, answers }) };

// ── Planning ────────────────────────────────────────────────────────────────

// Whether the thread went on after this email: the user answered it, or a
// newer message came in, which is the one a reply would answer. Either way a
// draft for this one would be stale (and, on a local model, half a minute of
// work for nothing).
async function laterInThread(e: EmailRow): Promise<boolean> {
  if (!e.thread_id || !e.received_at) return false;
  const { count } = await db.from("emails").select("id", { count: "exact", head: true }).eq("thread_id", e.thread_id).eq("is_receipt", false).gt("received_at", e.received_at);
  return !!count;
}

// The same thing asked again (a reminder, a resent form) is the todo already
// there: an open one, or one waiting for approval, in the same words from the
// same sender.
async function sameTodo(userId: string, label: string, sender: string): Promise<boolean> {
  const same = (t: unknown) => String(t ?? "").trim().toLowerCase() === label.trim().toLowerCase();
  const [{ data: open }, { data: waiting }] = await Promise.all([
    db.from("todos").select("text, emails(sender_email)").eq("user_id", userId).eq("is_completed", false).not("email_id", "is", null),
    db.from("action_log").select("detail, emails(sender_email)").eq("user_id", userId).eq("kind", "todo").eq("status", "proposed"),
  ]);
  const from = (r: Record<string, unknown>) => String((r.emails as { sender_email?: string } | null)?.sender_email ?? "").toLowerCase() === sender;
  return (open ?? []).some((r) => same(r.text) && from(r)) || (waiting ?? []).some((r) => same((r.detail as { text?: string } | null)?.text) && from(r));
}

type QuickAction = Record<string, unknown> & { action?: string; label?: string; text?: string };

// A second email about a matter whose todo is there: its link and its day go
// on that todo, the earlier day when both have one.
async function addTo(t: Record<string, unknown>, todo: QuickAction, timezone: string, sent: Date): Promise<void> {
  const due = dueOf(todo.quote as string | undefined, timezone, sent);
  const patch: Record<string, unknown> = {};
  if (todo.link && !t.link) patch.link = String(todo.link);
  if (due && (!t.due || due < String(t.due))) patch.due = due;
  if (Object.keys(patch).length) await db.from("todos").update(patch).eq("id", t.id);
}

function startOfToday(): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

async function countsToday(userId: string): Promise<Record<string, number>> {
  const { data } = await db
    .from("action_log")
    .select("kind")
    .eq("user_id", userId)
    .eq("source", "engine")
    .in("status", ["done", "proposed", "running"])
    .gte("created_at", startOfToday());
  const counts: Record<string, number> = {};
  for (const r of data ?? []) counts[r.kind as string] = (counts[r.kind as string] ?? 0) + 1;
  return counts;
}

// Plan and carry out actions for every analysed email the engine has not
// looked at yet. Runs one at a time.
export const planNew = serial(async (userId: string): Promise<void> => {
  const settings = await engineSettings(userId);
  // Paused: leave new mail unplanned (and unannounced) until resumed. During
  // the first run nothing is planned either: the user is still saying what
  // they want, and the level is not chosen yet. Mail is read meanwhile.
  if (settings.paused) return;
  const { data: me } = await db.from("profiles").select("onboarding").eq("id", userId).maybeSingle();
  if (me && me.onboarding !== "done") return;

  const { data: rows } = await db
    .from("email_processed")
    .select("id, category, urgency, summary, quick_actions, calendar, extra_labels, emails!inner(id, subject, sender, sender_email, reply_to_email, recipients, cc_recipients, body_text, body_html, snippet, received_at, thread_id, gmail_id, account_id, is_calendar, attachments, label_ids, has_list_unsubscribe, list_id, precedence_header, quick)")
    .eq("user_id", userId)
    .is("engine_at", null)
    .limit(100);
  if (!rows?.length) return;

  const { data: profile } = await db
    .from("profiles")
    .select("working_hours, notification_level, notification_preview, notification_quiet, autopilot_delay_min, autopilot_daily_cap, autopilot_known_only, read_handled")
    .eq("id", userId)
    .maybeSingle();
  const delayMinutes = Math.min(Math.max(Number(profile?.autopilot_delay_min) || 5, 1), 120);
  const sendCap = Math.max(0, Number(profile?.autopilot_daily_cap ?? 5));
  const timezone = (profile?.working_hours as { timezone?: string } | null)?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const today = await countsToday(userId);
  const userLabelList = await userLabels(userId);
  let cycleCount = 0;
  const notes: { email: string; sender: string; summary: string; drafted: boolean; replying?: boolean }[] = [];

  const accounts = new Map((await listAccounts(userId)).map((a) => [a.id, a]));
  const accountOf = (accountId: string | null | undefined) => accounts.get(accountId ?? "") ?? null;
  const calendar = calendarAccount([...accounts.values()]);
  const pass = await startPass(userId, ["mail"]);
  // How the user said to handle each kind of sender and topic.
  const persona = await personaOf(userId);
  const recipientOf = await recipients(userId);

  const sorted = [...rows].sort((a, b) =>
    String((a.emails as EmailRow).received_at).localeCompare(String((b.emails as EmailRow).received_at)),
  );

  for (const row of sorted) {
    // The limit for one pass is reached: the rest is planned in the next.
    if (cycleCount >= CAP_PER_CYCLE) break;
    const email = row.emails as EmailRow;
    const planned = (at: string | null) => db.from("email_processed").update({ engine_at: at }).eq("id", row.id);
    await planned(new Date().toISOString());
    if (!email.received_at || Date.now() - new Date(email.received_at).getTime() > ACT_WITHIN_MS) continue;

    const category = String(row.category);
    const suspicious = looksLikeInstructions(email.subject, email.body_text, email.body_html);
    const actions = (Array.isArray(row.quick_actions) ? row.quick_actions : []) as QuickAction[];
    const from = email.sender?.split("<")[0]?.trim() || email.sender_email || "someone";
    // The user's automations first: what they made is not made again below,
    // and of mail they archived or snoozed nothing else is.
    let told = { notify: false, quiet: false, gone: false };
    try {
      if (pass) told = await runOnMail(pass, { ...email, category, summary: row.summary as string | null, extra: (row.extra_labels as string[] | null) ?? [] }, suspicious);
    } catch (e) {
      // The model did not answer: this email is planned again in the next pass.
      console.error("[engine] automation:", (e as Error).message);
      const tries = (draftTries.get(email.id) ?? 0) + 1;
      draftTries.set(email.id, tries);
      if (tries < DRAFT_TRIES) {
        await planned(null);
        continue;
      }
    }
    // An email read again (its text was filled in later) keeps what was
    // already done or proposed for it; nothing is done twice.
    const { data: before } = await db.from("action_log").select("kind, detail").eq("email_id", email.id).in("status", ["done", "running", "proposed"]);
    const already = new Set((before ?? []).filter((r) => !(r.detail as { forward?: unknown } | null)?.forward).map((r) => r.kind as string));
    // Labels count one by one: an email carries its sort and the user's own.
    const labelled = new Set((before ?? []).filter((r) => r.kind === "label").map((r) => String((r.detail as { label?: string } | null)?.label ?? "")));
    let waiting = false;
    const run = async (p: Planned, send?: AutoSend, level?: string) => {
      if (p.kind === "label" ? labelled.has(String(p.detail?.label ?? "")) : already.has(p.kind)) return "refused";
      const r = await act(userId, p, { ...settings, ...(level ? { level } : {}), source: "engine", suspicious, todayCount: today[p.kind] ?? 0, cycleCount, send, sendCap });
      // A proposal, a drafted reply or a meeting to confirm waits on the user.
      if (r === "proposed" || (r === "done" && (p.kind === "draft" || p.kind === "meeting"))) waiting = true;
      if (r === "done" || r === "proposed") {
        today[p.kind] = (today[p.kind] ?? 0) + 1;
        cycleCount++;
      }
      return r;
    };

    // What the user said about this sender and these topics.
    const sender = (email.sender_email ?? "").trim().toLowerCase();
    const prefs = await prefsFor(userId, sender, `${email.subject ?? ""} ${row.summary ?? ""}`);
    // What the user said about this kind of sender and topic, unless they
    // said something about this sender itself.
    const way = covers(prefs) ? null : handling(persona, await kindsOf(userId, email, row.summary as string | null, category === "promotions", recipientOf));
    const byWay: Partial<Record<string, Thing[]>> = { quiet: ["todo", "meeting", "draft", "followup", "notify"], tell: ["draft"] };
    const stopped = (t: Thing) => told.gone || !!stops(prefs, t) || !!(way && byWay[way]?.includes(t));

    // Label. A planted-instruction email gets the Suspicious label and nothing else.
    const label = suspicious ? SUSPICIOUS_LABEL : LABELS[category];
    if (label) await run({ kind: "label", emailId: email.id, summary: `Label "${label.replace("Tabellar/", "")}"`, detail: { label } });
    if (!suspicious) {
      const own = new Set((row.extra_labels as string[] | null) ?? []);
      for (const l of userLabelList.filter((x) => own.has(x.slug))) {
        const name = gmailLabelOf(l);
        await run({ kind: "label", emailId: email.id, summary: `Label "${l.display_name}"`, detail: { label: name } });
      }
    }

    // The thread settles a meeting: the time they took, or that it is moved or
    // off. What is left to answer is what else it asks.
    const plan = suspicious || email.is_calendar || stopped("meeting") || (await settledBefore(userId, email.id)) ? null : await settles(userId, email, timezone).catch((e) => (console.error("[engine] scheduling:", (e as Error).message), null));
    const became = plan ? await put(userId, email.id, plan) : "refused";
    const settled = became === "done" || became === "proposed";
    if (became === "proposed") waiting = true;
    if (became === "done" && plan!.detail.op !== "add") notes.push({ email: email.id, sender: "Your calendar", summary: plan!.summary, drafted: false });

    const replyTo = (email.reply_to_email || email.sender_email || "").trim();
    const reply = actions.find((a) => a.action === "reply");
    const todo = todoOf(actions, email, category);
    // The matter it is about, with whoever else wrote about it: what was made
    // for the matter already is not made again.
    let matter: string | null = null;
    if (!suspicious && !email.is_calendar && (category === "action-required" || category === "important")) {
      try {
        matter = await linkMatter(userId, email, String(row.summary ?? ""), String(todo?.label ?? ""));
      } catch (e) {
        console.error("[engine] matter:", (e as Error).message);
      }
    }
    const matterTodo = matter ? await openTodoOf(userId, matter) : null;
    // Someone waits on the user: a reply the model thought of, or a question
    // put to them. Mail that asks them to do something (a todo), or that went
    // to a list they are on, waits for that, not for an answer.
    const mine = await ownAddresses(userId);
    const toMe = !mine.size || [...mine].some((a) => `${email.recipients ?? ""},${email.cc_recipients ?? ""}`.toLowerCase().includes(a));
    const asked = !todo && !matterTodo && toMe && ownWords(String(email.body_text ?? "")).includes("?");
    const waits = settled ? plan!.also : !!reply || asked;
    const wantsDraft =
      category === "action-required" && waits && !!replyTo && !NO_REPLY.test(replyTo) && !already.has("draft") && !already.has("send") && !stopped("draft") && !(await laterInThread(email));
    // The matter's todo is there: what this email adds to it (the link, the
    // day) goes on it instead of a second todo.
    if (todo && matterTodo && !already.has("todo")) await addTo(matterTodo, todo, timezone, new Date(email.received_at));
    const wantsTodo = !!todo && !matterTodo && !already.has("todo") && !stopped("todo") && !(await sameTodo(userId, String(todo.label), sender));

    // From someone the user does not know and has said nothing about: ask
    // instead of guessing, when the draft or todo would otherwise happen. A
    // no-reply address is never known from opened mail alone: a platform
    // writing for someone is not that someone.
    let askedUser = false;
    if ((wantsDraft || wantsTodo) && sender && !covers(prefs) && way !== "draft" && !(way === "tell" && !wantsDraft)) {
      const kind = wantsDraft ? "draft" : "todo";
      const would = decide({ kind, ...settings, source: "engine", suspicious, todayCount: today[kind] ?? 0, cycleCount }).verdict !== "refuse";
      if (would && (way === "ask" || NO_REPLY.test(sender) || !(await knowsSender(userId, sender, { exceptEmailId: email.id, account: accountOf(email.account_id) })))) {
        const plan = [wantsDraft && "draft a reply", wantsTodo && `add the todo "${todo!.label}"`].filter(Boolean).join(" and ");
        await ask(userId, senderQuestion(email.sender, sender, `If yes, Tabellar will ${plan} now, and treat their mail like that of anyone you deal with.`, email.id, { reply: wantsDraft }));
        askedUser = true;
      }
    }

    // Reply, only to a real person who is waiting on the user: sent by
    // Autopilot when everything allows it, otherwise saved as a draft.
    let drafted = false;
    let replying = false;
    let open = false; // a decision left to the user in the draft
    if (wantsDraft && !askedUser) {
      const subject = /^re:/i.test(email.subject ?? "") ? email.subject! : `Re: ${email.subject ?? ""}`;
      // From the address the email was sent to (an alias, another account).
      const account = accounts.get(email.account_id ?? "");
      const fromAddress = account ? replyFrom(account, email) : null;
      const base: Planned = { kind: "draft", emailId: email.id, summary: `Draft a reply to ${from}`, detail: { to: [replyTo], subject, accountId: email.account_id, from: fromAddress } };
      const autoSend: AutoSend = { to: [replyTo], threadId: email.thread_id, writer: replyTo };
      // Someone whose drafts the user sent as written, and said Tabellar may
      // answer on its own: Autopilot's send for them alone, at Suggest or Assist.
      const trusted = (settings.level === "suggest" || settings.level === "assist") && prefs.some((p) => p.kind === "sender" && p.value === "autosend");
      const sendLevel = trusted ? "autopilot" : settings.level;
      const sendCtx = { ...settings, level: sendLevel, source: "engine" as const, suspicious, todayCount: today.send ?? 0, cycleCount, send: autoSend, sendCap };
      const asker = sendLevel === "autopilot" ? accountOf(email.account_id) : null;
      const trySend =
        sendLevel === "autopilot" &&
        decide({ kind: "send", ...sendCtx }).verdict === "do" &&
        (trusted || !profile?.autopilot_known_only || (await wroteTo(userId, replyTo, asker)));
      // Ask before paying for the model call; a refusal is logged by act().
      const pre = decide({ kind: "draft", ...settings, source: "engine", suspicious, todayCount: today.draft ?? 0, cycleCount });
      // A draft for this email is there, or the user is at one in the thread.
      const existing = (await threadDrafts(userId, email.id)).some((x) => x.email_id === email.id || x.source !== "tabellar" || x.edited_at);
      if (pre.verdict === "refuse" && !trySend) await run(base);
      else if (!existing) {
        try {
          // Asked for a time: the answers are the user's free times.
          const free = settled ? null : await slotsFor(userId, email, (await recipients(userId))(replyTo) === "org");
          let written = await drafter.draft(userId, email, trySend && !free, free?.answers);
          let body = written.text.trim();
          if (free && body && !HOLD.test(body)) body = withAnswers(body, free.answers);
          if (free) base.detail.offers = free.slots.map((d) => d.toISOString());
          if (trySend && GAP.test(body)) {
            // Kept as a draft, for the user to fill in.
            if (pre.verdict === "refuse") body = "";
          } else if (trySend && HOLD.test(body)) {
            if (pre.verdict !== "refuse") written = await drafter.draft(userId, email, false);
            body = pre.verdict === "refuse" ? "" : written.text.trim();
          } else if (trySend && body) {
            let inReplyTo: string | null = null;
            try {
              if (asker && email.gmail_id) inReplyTo = (await mail(asker).headers(asker, email.gmail_id, ["Message-ID"]))["message-id"] ?? null;
            } catch {
              // Without the Message-ID the reply still lands in the thread by its thread id.
            }
            const r = await run(
              {
                kind: "send",
                emailId: email.id,
                summary: `Reply to ${from}`,
                detail: { to: [replyTo], subject, body, threadId: email.thread_id, accountId: email.account_id, from: fromAddress, inReplyTo, delayMinutes },
              },
              autoSend,
              sendLevel,
            );
            replying = r === "done";
          }
          if (replying) {
            // Sent (after the cancel window); no draft as well.
          } else if (pre.verdict === "refuse") await run(base);
          else if (body) {
            const r = await run({ ...base, detail: { ...base.detail, body, writtenFrom: written.from } });
            drafted = r === "done";
            open = choicesOf(body).length > 0 && (r === "done" || r === "proposed");
          }
        } catch (e) {
          // Planned again in the next pass; what is already done is not repeated.
          console.error("[engine] reply failed:", (e as Error).message);
          const tries = (draftTries.get(email.id) ?? 0) + 1;
          draftTries.set(email.id, tries);
          if (tries < DRAFT_TRIES) await planned(null);
        }
      }
    }

    // Todo.
    if (wantsTodo && !askedUser) {
      const due = dueOf(todo.quote, timezone, new Date(email.received_at));
      await run({ kind: "todo", emailId: email.id, summary: `Todo: ${todo.label}`, detail: { text: String(todo.label).trim(), ...(due ? { due } : {}), ...(todo.link ? { link: String(todo.link) } : {}) } });
    }

    // Not when the reply asks the user about it: saying yes there puts it on the
    // calendar (afterSent). Meeting proposal, only when the email states a time that has not
    // passed and the calendar has nothing then or with this sender a day
    // either side; if it has, the email is linked to that event instead.
    // Calendar mail never becomes a proposal (the analysis linked it).
    const suggested = email.is_calendar || stopped("meeting") ? undefined : actions.find((a) => a.action === "schedule_meeting");
    const meeting = suggested ? meetingOf(suggested, email, timezone, new Date(email.received_at)) : null;
    const wall = meeting?.dateTime ? parseWallClock(meeting.dateTime) : null;
    if (meeting && wall !== null && !row.calendar && !settled && !open) {
      const start = wallClockToUtc(wall, timezone);
      const minutes = Math.min(Math.max(meeting.duration || 60, 5), 24 * 60);
      const cal = start.getTime() > Date.now() ? calendar : null;
      // Ask the calendar only when a proposal could follow; a refusal is logged by act().
      const allowed = decide({ kind: "meeting", ...settings, source: "engine", suspicious, todayCount: today.meeting ?? 0, cycleCount }).verdict !== "refuse";
      let onCalendar: LinkedEvent | null = null;
      try {
        if (cal && allowed) onCalendar = await cal.calendar.find(cal.account, { start: start.toISOString(), people: [sender, replyTo.toLowerCase()].filter(Boolean) });
      } catch (e) {
        console.error("[engine] calendar lookup:", (e as Error).message);
      }
      if (onCalendar) await db.from("email_processed").update({ calendar: onCalendar }).eq("id", row.id);
      else if (cal) {
        const said = meeting.asWritten ? ` (${meeting.asWritten} in the email)` : "";
        await run({
          kind: "meeting",
          emailId: email.id,
          summary: `Propose "${meeting.title}" on ${start.toLocaleString("en-US", { timeZone: timezone, dateStyle: "medium", timeStyle: "short" })}${said}`,
          detail: {
            title: meeting.title,
            start_time: start.toISOString(),
            end_time: new Date(start.getTime() + minutes * 60_000).toISOString(),
            location: meeting.location,
            description: suggested!.text ?? null,
            as_written: meeting.asWritten,
            quote: meeting.quote,
          },
        });
      }
    }

    // Mail that needs nothing is read: an update or an offer, sorted, with
    // nothing made of it and nobody the user marked as most important. A code
    // or link stays for the user to see.
    const labels = ((email as { label_ids?: string[] | null }).label_ids ?? []) as string[];
    if (profile?.read_handled !== false && !suspicious && (category === "updates" || category === "promotions") && labels.includes("UNREAD") && !waiting && !askedUser && !told.notify && !(email as { quick?: unknown }).quick && !prefs.some((r) => r.value === "vip")) {
      await run({ kind: "read", emailId: email.id, summary: "Mark read: needs nothing from you", detail: {} });
    }

    // Mail that has been there a while (the first read, mail read again) is not news.
    const news = Date.now() - new Date(email.received_at).getTime() < NEWS_MS;
    const worthIt = news && !stopped("notify") && worthNotifying(profile?.notification_level, { vip: prefs.some((r) => r.value === "vip"), needsUser: category === "action-required" || waiting || askedUser });
    if (replying) notes.push({ email: email.id, sender: from, summary: String(row.summary || email.subject || ""), drafted: false, replying: true });
    // A code was told about as it arrived (codes.ts).
    else if (!suspicious && !(email as { quick?: { code?: string } | null }).quick?.code && ((news && told.notify) || (worthIt && !told.quiet))) notes.push({ email: email.id, sender: from, summary: String(row.summary || email.subject || ""), drafted });
  }

  if (pass) await endPass(pass);

  // One notification per email, or one summary when several arrive together.
  const preview = profile?.notification_preview !== false;
  // Autopilot replies are always announced, with the window to cancel them.
  for (const n of notes.filter((n) => n.replying)) {
    notify({
      title: preview ? n.sender : "Tabellar",
      subtitle: `Autopilot replies in ${delayMinutes} min`,
      body: preview ? `${n.summary} Cancel it in Replies.` : "Autopilot will send a reply. Cancel it in Replies.",
      emails: [n.email],
    });
  }
  // Nothing else outside the working hours, when the user asked for that.
  const rest = inQuietHours(profile) ? [] : notes.filter((n) => !n.replying);
  notes.length = 0;
  notes.push(...rest);
  if (notes.length > 3) {
    notify({ title: "Tabellar", body: `${notes.length} new emails need your attention${notes.some((n) => n.drafted) ? ", with reply drafts ready" : ""}.`, emails: notes.map((n) => n.email) });
  } else {
    for (const n of notes) {
      notify({
        title: preview ? n.sender : "Tabellar",
        subtitle: n.drafted ? "Reply draft ready" : undefined,
        body: preview ? n.summary : "A new email needs your attention.",
        emails: [n.email],
      });
    }
  }
});

// Start or carry on the first read now (a mailbox was just connected, a
// model was just chosen) instead of at the next cycle.
export function readNow(userId: string): void {
  void startFirstRead(userId, () => planNew(userId), true);
  if (modelConfigured()) void readAll(userId).catch((e) => console.error("[engine] reading:", e));
}

// Ask the mailboxes now, not at the watcher's next turn (an account was signed
// in to again).
export function checkMail(): void {
  wakeWatcher();
}

// Plan right away after the window triggered an analysis.
export function kickEngine(): void {
  notWaiting(() =>
    localUser()
      .then((id) => (id ? planNew(id) : undefined))
      .catch((e) => console.error("[engine] plan:", e)),
  );
}

// ── The loop ────────────────────────────────────────────────────────────────

// Once per start: fill in text for HTML-only mail stored earlier.
let startedUp = false;

// Mail stored under older rules (rules.ts RULES_VERSION) is read again once,
// and what those rules made from it is taken back. Completed todos and
// confirmed meetings stay.
export async function rereadUnderNewRules(userId: string): Promise<void> {
  const { data: p } = await db.from("profiles").select("rules_version").eq("id", userId).maybeSingle();
  if (Number(p?.rules_version ?? 0) >= RULES_VERSION) return;
  await refreshStored(userId, 30);
  // Every email something was made or proposed from, or that suggests a
  // todo or meeting, and all calendar mail.
  const [{ data: rows }, { data: todos }, { data: meetings }, { data: logged }] = await Promise.all([
    db.from("email_processed").select("email_id, quick_actions, emails!inner(is_calendar)").eq("user_id", userId).limit(20_000),
    db.from("todos").select("email_id").eq("user_id", userId).neq("source", "manual").eq("is_completed", false).not("email_id", "is", null),
    db.from("meetings").select("email_id").eq("user_id", userId).eq("status", "proposed").not("email_id", "is", null),
    db.from("action_log").select("email_id").eq("user_id", userId).in("kind", ["todo", "meeting"]).in("status", ["done", "proposed"]).not("email_id", "is", null),
  ]);
  const ids = [
    ...new Set([
      ...(rows ?? [])
        .filter((r) => (r.emails as { is_calendar?: boolean }).is_calendar || ((r.quick_actions as QuickAction[] | null) ?? []).some((a) => a.action === "add_todo" || a.action === "schedule_meeting"))
        .map((r) => String(r.email_id)),
      ...[...(todos ?? []), ...(meetings ?? []), ...(logged ?? [])].map((r) => String(r.email_id)),
    ]),
  ];
  const now = new Date().toISOString();
  for (let i = 0; i < ids.length; i += 200) {
    const batch = ids.slice(i, i + 200);
    await db.from("todos").delete().eq("user_id", userId).neq("source", "manual").eq("is_completed", false).in("email_id", batch);
    await db.from("meetings").delete().eq("user_id", userId).eq("status", "proposed").in("email_id", batch);
    await db.from("action_log").update({ status: "dismissed", decided_at: now, reason: "Read again" }).eq("user_id", userId).eq("status", "proposed").in("kind", ["todo", "meeting"]).in("email_id", batch);
    // A done todo or meeting whose item is gone is no longer done.
    const [{ data: made }, { data: left }, { data: kept }] = await Promise.all([
      db.from("action_log").select("id, detail").eq("user_id", userId).eq("status", "done").in("kind", ["todo", "meeting"]).in("email_id", batch),
      db.from("todos").select("id").eq("user_id", userId).in("email_id", batch),
      db.from("meetings").select("id").eq("user_id", userId).in("email_id", batch),
    ]);
    const exists = new Set([...(left ?? []), ...(kept ?? [])].map((r) => String(r.id)));
    for (const r of made ?? []) {
      const d = r.detail as { todoId?: string; meetingId?: string };
      if (!exists.has(String(d.todoId ?? d.meetingId))) await db.from("action_log").update({ status: "undone", undone_at: now, reason: "Read again" }).eq("id", r.id);
    }
    await db.from("email_processed").delete().in("email_id", batch);
  }
  await db.from("profiles").update({ rules_version: RULES_VERSION }).eq("id", userId);
  console.log(`[engine] read ${ids.length} emails again under the current rules`);
}

// A meeting nobody confirmed in time no longer waits on the user.
export async function closePastMeetings(userId: string): Promise<void> {
  const now = new Date().toISOString();
  const { data: proposals } = await db.from("action_log").select("id, detail").eq("user_id", userId).eq("kind", "meeting").eq("status", "proposed");
  const past = (proposals ?? []).filter((r) => String((r.detail as { end_time?: string } | null)?.end_time ?? "9") < now).map((r) => String(r.id));
  if (past.length) await db.from("action_log").update({ status: "dismissed", decided_at: now, reason: PASSED }).in("id", past);
  const { data: gone } = await db.from("meetings").delete().eq("user_id", userId).eq("status", "proposed").lt("end_time", now).select("id");
  if (!gone?.length) return;
  const ids = new Set(gone.map((m) => String(m.id)));
  const { data: made } = await db.from("action_log").select("id, detail").eq("user_id", userId).eq("kind", "meeting").eq("status", "done");
  for (const r of made ?? []) if (ids.has(String((r.detail as { meetingId?: string }).meetingId))) await db.from("action_log").update({ status: "undone", undone_at: now, reason: PASSED }).eq("id", r.id);
}

// A reply that waits on an email the conversation has moved past is no longer
// the reply to send: a proposal goes once anyone has written since, a draft
// Tabellar wrote (and the user has not changed) once the user has answered.
export async function withdrawStale(userId: string): Promise<void> {
  const now = new Date().toISOString();
  const { data: proposals } = await db.from("action_log").select("id, detail, emails!inner(id, thread_id, received_at)").eq("user_id", userId).eq("kind", "draft").eq("status", "proposed");
  for (const r of proposals ?? []) {
    // An email handed on is not an answer.
    if ((r.detail as { forward?: unknown } | null)?.forward) continue;
    if (await laterInThread(r.emails as EmailRow)) await db.from("action_log").update({ status: "dismissed", decided_at: now, reason: MOVED_ON }).eq("id", r.id).eq("status", "proposed");
  }
  const { data: drafts } = await db.from("draft_emails").select("*, emails!inner(gmail_id, thread_id, account_id, label_ids)").eq("user_id", userId).eq("source", "tabellar").is("edited_at", null);
  const answered: Parameters<typeof withdrawAnswered>[1] = [];
  for (const d of (drafts ?? []) as unknown as Parameters<typeof withdrawAnswered>[1]) {
    if (!d.emails?.thread_id) continue;
    // A follow-up on the user's own mail goes as soon as anyone writes.
    const followUp = ((d.emails as { label_ids?: string[] | null }).label_ids ?? []).includes("SENT");
    let q = db.from("emails").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("thread_id", d.emails.thread_id).gt("received_at", d.created_at);
    if (!followUp) q = q.contains("label_ids", ["SENT"]);
    if ((await q).count) answered.push(d);
  }
  if (answered.length) await withdrawAnswered(userId, answered);
  // A reply drafted for mail that asks the user to do something, not to
  // answer: the model saw no question for them, and the task is a todo.
  const tasks: string[] = [];
  for (const d of (drafts ?? []) as { id: string; email_id: string | null }[]) {
    if (!d.email_id || answered.some((a) => a.id === d.id)) continue;
    const { data: p } = await db.from("email_processed").select("quick_actions, matter").eq("email_id", d.email_id).maybeSingle();
    if (!p || ((p.quick_actions as QuickAction[] | null) ?? []).some((a) => a.action === "reply")) continue;
    if (await openTodoOf(userId, String(p.matter ?? d.email_id))) tasks.push(d.id);
  }
  if (tasks.length && (await mayTouch(userId)).touch) await discardDrafts(userId, tasks);
}

// What the user said yes to in mail they sent goes on the calendar.
async function agreeSent(userId: string): Promise<void> {
  const { data: me } = await db.from("profiles").select("working_hours, onboarding, engine_paused").eq("id", userId).maybeSingle();
  if (!me || me.engine_paused || me.onboarding !== "done") return;
  await afterSent(userId, (me.working_hours as { timezone?: string } | null)?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
}

// Sort and plan everything not read yet, a batch at a time.
const readAll = (userId: string) => readBacklog(userId, () => planNew(userId));

export async function runCycle(): Promise<void> {
  if (engineStatus.running) return;
  const userId = await localUser();
  if (!userId) return;
  const { count } = await db.from("accounts").select("id", { count: "exact", head: true }).eq("user_id", userId);
  if (!count) return;
  engineStatus.running = true;
  try {
    if (!startedUp) {
      await fillMissingBodies(userId);
      await retireTrivia(userId);
      await rereadUnderNewRules(userId);
      await linkEarlier(userId).catch((e) => console.error("[engine] matters:", (e as Error).message));
      void relearnStyle(userId).catch((e) => console.error("[engine] style:", (e as Error).message));
      startedUp = true;
    }
    void refreshWork(userId).catch((e) => console.error("[engine] what you work on:", (e as Error).message));
    // Until the first read of every mailbox is done, carry it on in the background.
    const unread = await db.from("accounts").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("paused", false).is("read_at", null);
    if ((await firstReadState(userId)).step !== "done" || unread.count) void startFirstRead(userId, () => planNew(userId));
    await closePastMeetings(userId);
    await refreshStaleSendAs(userId);
    await applyWaitingLabels(userId);
    await syncMail(userId);
    await syncDrafts(userId);
    await withdrawStale(userId);
    await agreeSent(userId);
    if (modelConfigured()) {
      await readAll(userId);
      await judgeSent(userId);
    }
    engineStatus.lastError = [...syncErrors.values()][0] ?? null;
  } catch (e) {
    engineStatus.lastError = (e as Error).message;
    console.error("[engine]", e);
  } finally {
    engineStatus.running = false;
    engineStatus.lastCycleAt = new Date().toISOString();
  }
}

// ── The watcher ─────────────────────────────────────────────────────────────

// Asks each mailbox whether anything changed: every 5 seconds while a window is
// connected to /events, every 20 seconds otherwise. One small request per
// account (where the mailbox's change history stands); when it moved, the
// change is synced at once and new mail is read and planned. Failures (no
// network, a Mac just awake) back off up to 5 minutes, 30 seconds with a window open.
const WATCH_OPEN_MS = 5_000;
const WATCH_CLOSED_MS = 20_000;
const WATCH_MAX_MS = 5 * 60_000;
const WATCH_MAX_OPEN_MS = 30_000; // with someone looking at it

let windowsOpen = 0;
let wakeWatcher = () => {};
export function windowOpened(): void {
  windowsOpen++;
  wakeWatcher();
}
export function windowClosed(): void {
  windowsOpen = Math.max(0, windowsOpen - 1);
}

// One mailbox that cannot be reached does not keep the others from being
// watched. `failures` counts each one's checks that failed in a row.
async function mailboxChanged(userId: string, failures: Map<string, number>): Promise<boolean> {
  const { data } = await db.from("accounts").select("*").eq("user_id", userId).eq("paused", false);
  const accounts = (data ?? []) as unknown as Account[];
  let changed = false;
  let error: string | null = null;
  let signIn: string | null = null;
  for (const id of failures.keys()) if (!accounts.some((a) => a.id === id)) failures.delete(id);
  for (const a of accounts) {
    const box = mail(a);
    try {
      box.watch?.(a, () => wakeWatcher());
      const moved = !!a.history_id && (await box.moved(a));
      if (moved) changed = true;
      failures.delete(a.id);
      if (a.history_id) await answered(a, !moved);
    } catch (e) {
      const n = (failures.get(a.id) ?? 0) + 1;
      failures.set(a.id, n);
      if (n >= 3) error = accounts.length > 1 ? `${a.address}: ${(e as Error).message}` : (e as Error).message;
      if ((e as { status?: number }).status === 401) signIn = a.address;
    }
  }
  engineStatus.mailError = error;
  engineStatus.signIn = signIn;
  return changed;
}

// Read and plan new mail, one run at a time; mail arriving meanwhile is
// picked up by one more run.
let reading = false;
let readAgain = false;
async function readNew(userId: string): Promise<void> {
  if (reading) {
    readAgain = true;
    return;
  }
  reading = true;
  try {
    do {
      readAgain = false;
      await readAll(userId);
    } while (readAgain);
  } catch (e) {
    console.error("[engine] reading new mail:", e);
  } finally {
    reading = false;
  }
}

function startWatcher(): () => void {
  let stopped = false;
  let busy = false;
  let soon = false;
  const failures = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = (ms: number) => {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(check, ms);
  };
  const check = async () => {
    if (busy) {
      soon = true;
      return;
    }
    busy = true;
    let delay = windowsOpen ? WATCH_OPEN_MS : WATCH_CLOSED_MS;
    try {
      const userId = await localUser();
      const changed = !!userId && (await mailboxChanged(userId, failures));
      if (userId && changed) {
        const fresh = await syncMail(userId);
        await syncDrafts(userId);
        await withdrawStale(userId);
        await agreeSent(userId);
        if (fresh.length && modelConfigured()) void readNew(userId);
      }
      // While none can be reached, ask less and less often.
      const { count } = await db.from("accounts").select("id", { count: "exact", head: true }).eq("paused", false);
      if (failures.size && failures.size === count) delay = Math.min(windowsOpen ? WATCH_MAX_OPEN_MS : WATCH_MAX_MS, delay * 2 ** Math.min(...failures.values()));
    } catch (e) {
      console.error("[engine] watching:", (e as Error).message);
    } finally {
      busy = false;
    }
    if (soon) {
      soon = false;
      delay = 0;
    }
    schedule(delay);
  };
  wakeWatcher = () => schedule(0);
  schedule(3_000);
  return () => {
    stopped = true;
    clearTimeout(timer);
    wakeWatcher = () => {};
  };
}

// The Brief's notification, the ones before a meeting and the automations that
// run at a time, after silence or before a meeting, once a minute and
// apart from the cycle, which a long backlog can hold up. The Brief waits for
// a cycle that has just finished, so it is about this morning's mail.
let telling = false;
async function tellUser(): Promise<void> {
  beat();
  if (telling) return;
  telling = true;
  try {
    const userId = await localUser();
    if (!userId || (await engineSettings(userId)).paused) return;
    const cycle = engineStatus.lastCycleAt ? Date.now() - new Date(engineStatus.lastCycleAt).getTime() : Infinity;
    const fresh = cycle < Math.min(5 * 60_000, sinceWoke()) && anyCaughtUp();
    await runTimed(userId, { fresh });
    await tellBrief(userId, { fresh, awake: sinceWoke() });
    await tellMeetings(userId);
    await tellUpdate(userId);
    await warmForAsk(userId);
  } catch (e) {
    console.error("[engine] notifications:", (e as Error).message);
  } finally {
    telling = false;
  }
}

// A newer release is told once, through every channel, outside the quiet
// hours, and only to a copy that can update itself (not a checkout or a
// container). GitHub is asked every six hours at most.
const ASK_MS = 6 * 3600_000;
let asked = 0;
async function tellUpdate(userId: string): Promise<void> {
  if (Date.now() - asked < ASK_MS || cannotUpdate()) return;
  const { data: me } = await db.from("profiles").select("*").eq("id", userId).maybeSingle();
  if (inQuietHours(me)) return;
  asked = Date.now();
  const release = await latest(true).catch(() => null);
  if (!release || !newer(release.version, VERSION) || me?.update_told === release.version) return;
  await db.from("profiles").update({ update_told: release.version }).eq("id", userId);
  notify({ title: "Tabellar", subtitle: `Tabellar ${release.version} is out`, body: "Update it in Settings, General. It takes a minute and restarts Tabellar." });
}

// Someone who can Ask (a window open, Telegram paired) gets its prompt read
// into a local model again once the engine's own work has pushed it out.
async function warmForAsk(userId: string): Promise<void> {
  if (!isLocalModel("careful")) return;
  const { data: bot } = await db.from("telegram").select("chat").eq("user_id", userId).maybeSingle();
  if (!windowsOpen && !bot?.chat) return;
  const { data: me } = await db.from("profiles").select("working_hours").eq("id", userId).maybeSingle();
  const tz = (me?.working_hours as { timezone?: string } | null)?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const { warmAsk } = await import("./ask.ts");
  await warmAsk(userId, tz).catch((e) => console.error("[engine] warming Ask:", (e as Error).message));
}

// A copied data folder still reaches the real mailboxes, because the sign-ins
// are in the Keychain. The copy starts paused, and sends nothing the original
// is going to send.
export async function pauseIfCopied(): Promise<void> {
  const { data: me } = await db.from("profiles").select("id, home").limit(1).maybeSingle();
  const here = place();
  // Home was once the folder alone, and before that nothing: such a database
  // is at home in the default folder.
  const copied = me?.home ? me.home !== here && me.home !== HOME : HOME !== DEFAULT_HOME;
  if (!me || me.home === here) return;
  if (copied) {
    await db.from("scheduled_emails").update({ status: "failed", error_message: "Not sent: this is a copy of another Tabellar folder." }).eq("status", "pending");
    // The bot answers to the original alone.
    await db.from("telegram").delete().eq("user_id", me.id);
    console.log(`This data folder was copied from ${me.home ?? "another place"}, so Tabellar is paused.`);
  }
  await db.from("profiles").update(copied ? { home: here, engine_paused: true } : { home: here }).eq("id", me.id);
}

export function startEngine(): () => void {
  let last = 0;
  woke();
  const tell = setInterval(() => void tellUser(), 60_000);
  const tick = () => {
    beat();
    if (Date.now() - last < INTERVAL_MS) return;
    last = Date.now();
    void runCycle();
  };
  const first = setTimeout(tick, 5_000);
  const timer = setInterval(tick, TICK_MS);
  const stopWatcher = startWatcher();
  // The Mac was asleep: look at once.
  const stopWake = onWake(() => wakeWatcher());
  return () => {
    stopWake();
    clearTimeout(first);
    clearInterval(timer);
    clearInterval(tell);
    stopWatcher();
  };
}
