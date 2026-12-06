// Slack: the Brief and what needs the user, answered there, through a Slack
// app the user makes in their own workspace from the manifest below. Like
// Telegram (telegram.ts), with no public address: the app uses socket mode,
// a WebSocket this process opens to Slack (Node's own WebSocket), so Slack
// needs nothing from outside to reach it.
//
// Setup: the app is made from MANIFEST (Settings links to Slack's page with it
// filled in), installed, and its two tokens pasted here: the bot's (xoxb-) and
// an app-level one (xapp-, connections:write) for the socket. Both are one
// Keychain item, `slack:<team id>`. Then the user sends the code shown in
// Settings to the app's Messages tab, and only that person, in that direct
// message, is listened to or written to.
//
// Out: a channel in notify.ts. Each line is a card with its answers as
// buttons (answers.ts, bound to what the card showed by the pick), Undo once
// answered. In: a reply in a card's thread is what to answer it, in the
// user's words, written as a draft for their yes (a question about it is Ask
// with the email); a direct message is Ask.

import { randomInt } from "node:crypto";
import { answer, emailOfKey, forwardInWords, options, replyInWords, undoAnswer } from "./answers.ts";
import { askTabellar } from "./ask.ts";
import { brief } from "./brief.ts";
import { inLine } from "./choices.ts";
import { dismiss } from "./actions.ts";
import { discardDrafts } from "./drafts.ts";
import { secrets } from "./config.ts";
import { db } from "./db.ts";
import { kickEngine } from "./engine.ts";
import { CHANNELS, inQuietHours, type Note } from "./notify.ts";
import { HAND_ON, QUESTION, aboutMail, briefMessage, linesAbout, profileOf, spoken, timeZone, type Line } from "./telegram.ts";

type Row = Record<string, any>;
type Card = { ts: string; thread?: string; title: string; lines: Line[]; tail?: string };
type State = { user_id: string; team: string; team_name: string | null; bot_user: string; token_ref: string; person: string | null; channel: string | null; who: string | null; code: string | null; code_until: string | null; messages: Card[] };

// What the user makes the app from: a bot that writes to them in a direct
// message, reads what they write there, and has buttons, over socket mode.
export const MANIFEST = {
  display_information: { name: "Tabellar", description: "Your mail's Brief, answered from Slack", background_color: "#1f1d1b" },
  features: { app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: false }, bot_user: { display_name: "Tabellar", always_online: true } },
  oauth_config: { scopes: { bot: ["chat:write", "im:history", "im:read", "im:write", "users:read"] } },
  settings: { event_subscriptions: { bot_events: ["message.im"] }, interactivity: { is_enabled: true }, org_deploy_enabled: false, socket_mode_enabled: true, token_rotation_enabled: false },
};
export const MANIFEST_URL = `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(MANIFEST))}`;

const CODE_MS = 10 * 60_000;
const KEPT = 40;
const LINES = 12;
const TEXT_MOST = 2_800;
const HISTORY = 10;
const CONVERSATION_MS = 2 * 3600_000;
const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const makeCode = () => ({ code: Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join(""), code_until: new Date(Date.now() + CODE_MS).toISOString() });

const fail = (message: string, status = 400) => Object.assign(new Error(message), { status });
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const line1 = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim();
// Slack's own markup: what came from mail is shown as it is, never as markup.
const plain = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const quoted = (s: string) => s.split("\n").map((l) => `> ${plain(l)}`).join("\n");

// ── The wire ────────────────────────────────────────────────────────────────

// Swapped by `tabellar check`.
export const slackWire = {
  base: "https://slack.com/api",
  socket: (url: string): WebSocket => new WebSocket(url),
  retryMs: [2_000, 10_000, 60_000, 300_000],
};

async function api(token: string, method: string, body: Row = {}): Promise<any> {
  const r = await fetch(`${slackWire.base}/${method}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  const j = (await r.json().catch(() => ({}))) as Row;
  if (!j.ok) throw Object.assign(new Error(SAID[j.error] ?? `Slack answered ${j.error ?? r.status}`), { code: j.error ?? r.status });
  return j;
}

const SAID: Record<string, string> = {
  invalid_auth: "Slack does not accept that token.",
  not_authed: "Slack does not accept that token.",
  token_revoked: "The app was removed from the workspace. Connect it again.",
  account_inactive: "The app was removed from the workspace. Connect it again.",
  not_allowed_token_type: "That is not the right kind of token.",
  missing_scope: "The app is missing a permission. Make it again from Tabellar's manifest.",
};

type Tokens = { bot: string; app: string };
const tokensOf = (s: State): Tokens => {
  const t = secrets.get(s.token_ref);
  if (!t) throw fail("The app's tokens are not kept here. Connect it again.", 401);
  return JSON.parse(t) as Tokens;
};
const call = (s: State, method: string, body: Row = {}) => api(tokensOf(s).bot, method, body);

async function state(): Promise<State | null> {
  const { data } = await db.from("slack").select("*").limit(1).maybeSingle();
  return data as State | null;
}
const keep = (s: State, patch: Partial<State>) => db.from("slack").update(Object.assign(s, patch) && patch).eq("user_id", s.user_id);

// One change to the stored cards at a time.
let turn: Promise<unknown> = Promise.resolve();
function inTurn<T>(f: () => Promise<T>): Promise<T> {
  const p = turn.then(f, f);
  turn = p.catch(() => {});
  return p;
}
export const idle = () => inTurn(async () => {});

// ── Setup ───────────────────────────────────────────────────────────────────

let problem: string | null = null;

export type Shown = { team: string | null; paired: boolean; who: string | null; code: string | null; manifest: string; error: string | null };
export async function slackState(userId: string): Promise<Shown> {
  const s = await state();
  const mine = s && s.user_id === userId ? s : null;
  const pairing = !!mine?.code && String(mine.code_until) > new Date().toISOString();
  return { team: mine?.team_name ?? null, paired: !!mine?.person, who: mine?.who ?? null, code: pairing ? mine!.code : null, manifest: MANIFEST_URL, error: mine ? problem : null };
}

export async function connect(userId: string, bot: string, app: string): Promise<void> {
  bot = bot.trim();
  app = app.trim();
  if (!/^xoxb-[\w-]{20,}$/.test(bot)) throw fail("The bot token begins with xoxb-. It is on the app's OAuth & Permissions page.");
  if (!/^xapp-[\w-]{20,}$/.test(app)) throw fail("The app-level token begins with xapp-. Make one with connections:write on the app's Basic Information page.");
  const me = await api(bot, "auth.test").catch((e) => {
    throw fail((e as Error).message);
  });
  await api(app, "apps.connections.open").catch((e) => {
    throw fail(`The app-level token: ${(e as Error).message}`);
  });
  const old = await state();
  if (old) await disconnect(old.user_id);
  const token_ref = `slack:${me.team_id}`;
  secrets.set(token_ref, JSON.stringify({ bot, app }));
  await db.from("slack").insert({ user_id: userId, team: String(me.team_id), team_name: String(me.team ?? ""), bot_user: String(me.user_id), token_ref, ...makeCode() });
  listen();
}

export async function newCode(userId: string): Promise<void> {
  const s = await state();
  if (s && s.user_id === userId && !s.person) await keep(s, makeCode());
}

export async function disconnect(userId: string): Promise<void> {
  const s = await state();
  if (!s || s.user_id !== userId) return;
  stopListening();
  secrets.delete(s.token_ref);
  await db.from("slack").delete().eq("user_id", userId);
  problem = null;
}

// ── A card ──────────────────────────────────────────────────────────────────

// A line as blocks: who and what, what the email says, the text an answer
// would send (or no answer that sends it), then its answers, or what was
// answered with Undo.
async function blocksOf(userId: string, card: Omit<Card, "ts">): Promise<{ text: string; blocks: Row[] }> {
  const blocks: Row[] = [];
  if (card.title) blocks.push({ type: "section", text: { type: "mrkdwn", text: `*${plain(clip(card.title, 200))}*` } });
  const many = card.lines.length > 1;
  for (const [i, l] of card.lines.entries()) {
    const o = l.said || l.key.startsWith("news:") ? null : await options(userId, l.key);
    const parts: string[] = [];
    const head = [l.who && `*${plain(clip(l.who, 80))}*`, plain(clip(line1(l.text), 300))].filter(Boolean).join("  ·  ");
    if (head) parts.push(head);
    if (l.about) parts.push(`_${plain(clip(line1(l.about), 300))}_`);
    let shown = true;
    if (o?.shows) {
      const sends = o.options.some((x) => x.sends !== undefined);
      const whole = sends ? `To ${o.to}\n${o.shows}` : o.shows;
      shown = whole.length <= (many ? 600 : TEXT_MOST);
      parts.push(shown ? quoted(whole) : `${quoted(clip(whole, many ? 300 : TEXT_MOST))}\n_The rest is in Tabellar._`);
    }
    if (!o && !l.said && !l.key.startsWith("news:")) parts.push("_No longer waiting_");
    if (l.said) parts.push(`✓ _${plain(l.said)}_`);
    blocks.push({ type: "section", text: { type: "mrkdwn", text: clip(parts.join("\n"), 2_990) || " " } });
    const buttons: Row[] = [];
    if (o && !l.said) {
      // What would be sent is there to read, or it is not offered.
      const may = o.options.filter((x) => shown || x.sends === undefined);
      const choices = may.filter((x) => x.sends !== undefined).length > 1;
      for (const [n, x] of may.entries()) buttons.push({ type: "button", action_id: `${i}|${x.pick}`, text: { type: "plain_text", text: clip(choices && x.sends !== undefined ? `Send: ${x.label}` : spoken(l.key, x.label), 70) }, ...(n === 0 ? { style: "primary" } : {}) });
    }
    if (l.said && l.undo) buttons.push({ type: "button", action_id: `${i}|undo`, text: { type: "plain_text", text: "Undo" } });
    if (buttons.length) blocks.push({ type: "actions", block_id: `line${i}`, elements: buttons.slice(0, 5) });
  }
  if (card.lines.length === 1 && card.lines[0].email && !card.lines[0].said) blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: "Reply in the thread to answer in your own words, or to ask about it." }] });
  if (card.tail) blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: plain(clip(card.tail, 2_000)) }] });
  const text = [card.title, ...card.lines.map((l) => [l.who, line1(l.text)].filter(Boolean).join(": "))].filter(Boolean).join("\n");
  return { text: clip(text || "Tabellar", 3_000), blocks: blocks.slice(0, 50) };
}

async function post(s: State, card: Omit<Card, "ts">): Promise<void> {
  const sent = await call(s, "chat.postMessage", { channel: s.channel, ...(card.thread ? { thread_ts: card.thread } : {}), ...(await blocksOf(s.user_id, card)), unfurl_links: false, unfurl_media: false });
  problem = null;
  if (card.lines.length) await keep(s, { messages: [...s.messages, { ...card, ts: String(sent.ts) }].slice(-KEPT) });
}

const say = (s: State, text: string, thread?: string) =>
  call(s, "chat.postMessage", { channel: s.channel, text: clip(text.replace(/\*\*(.+?)\*\*/g, "*$1*"), 3_900), ...(thread ? { thread_ts: thread } : {}), unfurl_links: false });

async function redraw(s: State, has: (l: Line) => boolean): Promise<void> {
  for (const m of s.messages) {
    if (!m.lines.some(has)) continue;
    await call(s, "chat.update", { channel: s.channel, ts: m.ts, ...(await blocksOf(s.user_id, m)) }).catch((e) => console.error("[slack] changing a message:", (e as Error).message));
  }
}

// ── Out ─────────────────────────────────────────────────────────────────────

async function cardOf(s: State, n: Note): Promise<Omit<Card, "ts"> | null> {
  const me = await profileOf(s.user_id);
  const hide = me?.notification_preview === false;
  if (n.brief && !hide) {
    const m = await briefMessage(s.user_id, n.brief, me);
    return { title: m.title, lines: m.lines.slice(0, LINES).map((l) => ({ ...l, short: false })), tail: [m.head, m.tail].filter(Boolean).join("\n\n") };
  }
  if (hide) return { title: n.brief ? "Your Brief is ready." : n.body, lines: [] };
  if (n.code) return { title: `Code from ${n.who ?? "a sender"}: ${n.code}`, lines: [] };
  if (n.link) return { title: `${n.link.label} link from ${n.who ?? "a sender"}: ${n.link.url}`, lines: [] };
  const lines = n.emails?.length ? await linesAbout(s.user_id, n.emails.slice(0, LINES), timeZone(me)) : [];
  if (!lines.length) return { title: [n.title === "Tabellar" ? "" : n.title, n.subtitle, n.body].filter(Boolean).join(": "), lines: [] };
  return { title: lines.every((l) => /^(sending|back):/.test(l.key)) ? (n.subtitle ?? "") : lines.length > 1 ? `${lines.length} need you` : "", lines: lines.map((l) => ({ ...l, short: false })) };
}

async function deliver(n: Note): Promise<void> {
  const s = await state();
  if (!s?.channel) return;
  const me = await profileOf(s.user_id);
  if (inQuietHours(me) && !n.code && !n.link) return;
  try {
    await inTurn(async () => {
      const now = await state();
      const card = now?.channel ? await cardOf(now, n) : null;
      if (now && card) await post(now, card);
    });
  } catch (e) {
    problem = (e as Error).message;
    console.error("[slack] a message did not go out:", problem);
  }
}

export const channel = (n: Note) => void deliver(n);

// ── In ──────────────────────────────────────────────────────────────────────

async function onAction(s: State, p: Row): Promise<void> {
  if (p.user?.id !== s.person || p.channel?.id !== s.channel) return;
  const a = (p.actions ?? [])[0] as Row | undefined;
  const ts = String(p.message?.ts ?? "");
  const held = s.messages.find((m) => m.ts === ts);
  if (!a || !held) return void (await say(s, "This is too old to answer here.", ts || undefined).catch(() => {}));
  const id = String(a.action_id);
  const [at, what] = [id.slice(0, id.indexOf("|")), id.slice(id.indexOf("|") + 1)];
  const line = held.lines[Number(at)];
  if (!line) return;
  const same = s.messages.flatMap((m) => m.lines).filter((l) => l.key === line.key && l.undo === line.undo);
  const set = (patch: Partial<Line>) => same.forEach((l) => Object.assign(l, patch));
  try {
    if (what === "undo") {
      const words = (await undoAnswer(String(line.undo ?? ""))).said ?? "Undone";
      const back = line.was ?? line.key;
      const waits = await options(s.user_id, back);
      set({ key: back, was: undefined, undo: null, said: waits ? undefined : words });
    } else {
      const done = await answer(s.user_id, line.key, what);
      set({ undo: done.undo, ...(done.next ? { key: done.next, was: line.was ?? line.key } : { said: done.said }) });
      if (done.replan) kickEngine();
    }
  } catch (e) {
    await say(s, (e as Error).message, ts).catch(() => {});
  }
  await redraw(s, (l) => same.includes(l));
  await keep(s, { messages: s.messages });
}

// Words in a card's thread: a question about its email is Ask; "forward to
// Sam ..." hands it on; anything else is the reply, written for a yes. Words
// under a draft write that draft again.
async function inThread(s: State, held: Card, words: string): Promise<void> {
  const line = held.lines.length === 1 ? held.lines[0] : null;
  const email = line ? await emailOfKey(s.user_id, line.was ?? line.key) : null;
  if (!line || !email) return void (await say(s, "Reply in the thread of a card about one email.", held.thread ?? held.ts));
  const thread = held.thread ?? held.ts;
  if (QUESTION.test(words)) return ask(s, words, await aboutMail(s.user_id, email), thread);
  try {
    const handOn = words.match(HAND_ON);
    if (handOn) {
      const key = await forwardInWords(s.user_id, email, words.slice(handOn[0].length));
      return void (await inTurn(async () => post((await state())!, { thread, title: "Your forward", lines: [{ key, who: "", text: "", about: "", email, full: true }] })));
    }
    const old = /^(draft|act):/.test(line.key) ? await options(s.user_id, line.key) : null;
    const was = old?.options.some((x) => x.sends !== undefined) ? old.shows : "";
    const key = await replyInWords(s.user_id, email, was ? `${words}\n(This replaces a draft that said: "${clip(inLine(was), 1_500)}". Keep what still fits.)` : words);
    if (was) {
      const id = line.key.slice(line.key.indexOf(":") + 1);
      await (line.key.startsWith("draft:") ? discardDrafts(s.user_id, [id]) : dismiss(s.user_id, id)).catch((e) => console.error("[slack] the old draft:", (e as Error).message));
    }
    await inTurn(async () => {
      const now = (await state())!;
      if (was) {
        const same = now.messages.flatMap((m) => m.lines).filter((l) => l.key === line.key);
        same.forEach((l) => Object.assign(l, { said: "Rewritten, the new draft is in the thread", undo: null }));
        await redraw(now, (l) => same.includes(l));
        await keep(now, { messages: now.messages });
      }
      await post(now, { thread, title: line.who ? `Your reply to ${line.who.replace(/^Waiting on /, "")}` : "Your reply", lines: [{ key, who: "", text: "", about: "", email, full: true }] });
    });
  } catch (e) {
    await say(s, (e as Error).message, thread);
  }
}

let talk: { id: string; at: number } | null = null;

async function ask(s: State, text: string, about = "", thread?: string): Promise<void> {
  try {
    const { data: had } = talk && Date.now() - talk.at < CONVERSATION_MS ? await db.from("conversations").select("id, messages").eq("id", talk.id).maybeSingle() : { data: null };
    const before = (had?.messages as { role: "user" | "assistant"; content: string }[] | undefined) ?? [];
    const messages = [...before, { role: "user", content: text }];
    const id = had ? String(had.id) : String((await db.from("conversations").insert({ user_id: s.user_id, title: clip(line1(text), 80), messages }).select("id").single()).data!.id);
    if (had) await db.from("conversations").update({ messages, updated_at: new Date().toISOString() }).eq("id", id);
    talk = { id, at: Date.now() };
    const { reply, actions } = await askTabellar(s.user_id, { message: about ? `${about}\n\nThe user's question: ${text}` : text, history: before.slice(-HISTORY), timezone: timeZone(await profileOf(s.user_id)), conversation_id: id, channel: "telegram" });
    await say(s, reply, thread);
    for (const a of actions) {
      const key = !a.data.id ? null : a.type === "save_draft" ? `draft:${a.data.id}` : a.type === "create_meeting" ? `meeting:${a.data.id}` : a.type === "make_automation" ? `automation:${a.data.id}` : null;
      if (key) await inTurn(async () => post((await state())!, { thread, title: "", lines: [{ key, who: "", text: line1(a.data.subject ?? a.data.title ?? a.data.text ?? ""), about: "", full: true }] }));
    }
  } catch (e) {
    await say(s, (e as Error).message, thread);
  }
}

async function onMessage(s: State, e: Row): Promise<void> {
  if (e.bot_id || e.subtype || e.channel_type !== "im" || !e.user || e.user === s.bot_user) return;
  const text = String(e.text ?? "").trim();
  if (!s.person) {
    const said = text.replace(/[\s-]/g, "").toUpperCase();
    if (!s.code || String(s.code_until) < new Date().toISOString() || said !== s.code) return;
    const who = await call(s, "users.info", { user: e.user }).then((r) => String(r.user?.real_name || r.user?.name || ""), () => "");
    await keep(s, { person: String(e.user), channel: String(e.channel), who, code: null, code_until: null });
    return void (await say(s, "This is Tabellar. The Brief comes here at its time, and what needs you when it arrives. Answer with the buttons; reply in a card's thread to answer in your own words; write here to ask about your mail."));
  }
  if (e.user !== s.person || e.channel !== s.channel || !text) return;
  const held = e.thread_ts ? s.messages.find((m) => m.ts === e.thread_ts || m.thread === e.thread_ts) : null;
  if (held) return inThread(s, held, text);
  if (/^brief$/i.test(text)) return inTurn(async () => post((await state())!, (await cardOf(s, { title: "", body: "", brief: await brief(s.user_id) }))!));
  return ask(s, text, "", e.thread_ts ? String(e.thread_ts) : undefined);
}

// One envelope from the socket: acknowledged at once, then acted on. Buttons
// one after another; what is written (which may wait on the model) apart, so
// the buttons still answer meanwhile.
let queue: Promise<unknown> = Promise.resolve();
let asking: Promise<unknown> = Promise.resolve();
function onEnvelope(ws: WebSocket, raw: string): void {
  let m: Row;
  try {
    m = JSON.parse(raw);
  } catch {
    return;
  }
  if (m.envelope_id) ws.send(JSON.stringify({ envelope_id: m.envelope_id }));
  if (m.type === "disconnect") return void ws.close();
  const log = (e: unknown) => console.error("[slack]", (e as Error).message);
  if (m.type === "events_api" && m.payload?.event?.type === "message") asking = asking.then(async () => {
    const s = await state();
    if (s) await onMessage(s, m.payload.event);
  }).catch(log);
  else if (m.type === "interactive" && m.payload?.type === "block_actions") queue = queue.then(() => inTurn(async () => {
    const s = await state();
    if (s) await onAction(s, m.payload);
  })).catch(log);
}
export const settled = () => Promise.all([queue, asking]).then(() => idle());

// ── The socket ──────────────────────────────────────────────────────────────

let socket: WebSocket | null = null;
let running = false;
let timer: ReturnType<typeof setTimeout> | null = null;

function stopListening(): void {
  running = false;
  if (timer) clearTimeout(timer);
  socket?.close();
  socket = null;
}

export function listen(tries = 0): void {
  stopListening();
  running = true;
  const again = () => {
    if (!running) return;
    socket = null;
    timer = setTimeout(() => listen(tries + 1), slackWire.retryMs[Math.min(tries, slackWire.retryMs.length - 1)]);
  };
  void (async () => {
    const s = await state();
    if (!s) return void (running = false);
    try {
      const { url } = await api(tokensOf(s).app, "apps.connections.open");
      const ws = slackWire.socket(String(url));
      socket = ws;
      ws.addEventListener("open", () => ((tries = 0), (problem = null)));
      ws.addEventListener("message", (ev) => onEnvelope(ws, String((ev as MessageEvent).data)));
      ws.addEventListener("close", () => socket === ws && again());
    } catch (e) {
      problem = (e as Error).message;
      console.error("[slack] socket:", problem);
      if (/removed|not accept|not kept/.test(problem)) return void (running = false);
      again();
    }
  })();
}

export function startSlack(): () => void {
  if (!CHANNELS.includes(channel)) CHANNELS.push(channel);
  listen();
  return () => {
    stopListening();
    if (CHANNELS.includes(channel)) CHANNELS.splice(CHANNELS.indexOf(channel), 1);
  };
}
