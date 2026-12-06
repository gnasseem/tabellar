// Assistants: someone the user hands lines of the Brief to. An assistant has
// their own chat with the user's Telegram bot (paired with a code the user
// gives them) and sees only the lines handed to them, each with its email.
// They answer what is not the user's own (a todo done, a meeting added, mail
// read or snoozed, a reply written in their words); what sends as the user,
// invites or turns something on comes back to the user as one tap
// (`answer(..., { program: true })` refuses it, and telegram.ts hands it back).
// A handed line leaves the user's Brief until it comes back.

import { randomInt } from "node:crypto";
import { db } from "./db.ts";

export type Delegate = { id: string; user_id: string; name: string; chat: number | null; code: string | null; code_until: string | null; messages: any[]; handed: Record<string, string>; created_at: string };

const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_MS = 24 * 3600_000;
// A line handed and not answered is back in the user's Brief after a week.
const HELD_MS = 7 * 86_400_000;
const MOST = 5;

const fail = (message: string, status = 400) => Object.assign(new Error(message), { status });
const makeCode = () => ({ code: Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join(""), code_until: new Date(Date.now() + CODE_MS).toISOString() });

export async function delegatesOf(userId: string): Promise<Delegate[]> {
  const { data } = await db.from("delegates").select("*").eq("user_id", userId).order("created_at", { ascending: true });
  return (data ?? []) as Delegate[];
}

export async function delegateByChat(chat: number): Promise<Delegate | null> {
  const { data } = await db.from("delegates").select("*").eq("chat", chat).maybeSingle();
  return (data as Delegate | null) ?? null;
}

export async function delegateByCode(code: string): Promise<Delegate | null> {
  if (!code) return null;
  const { data } = await db.from("delegates").select("*").eq("code", code).is("chat", null).gt("code_until", new Date().toISOString()).maybeSingle();
  return (data as Delegate | null) ?? null;
}

// What the window shows: no messages, the code only while it pairs.
export async function listDelegates(userId: string) {
  return (await delegatesOf(userId)).map((d) => ({ id: d.id, name: d.name, paired: !!d.chat, code: d.chat ? null : d.code, codeUntil: d.chat ? null : d.code_until, holding: Object.keys(held(d)).length }));
}

export async function addDelegate(userId: string, name: string): Promise<{ id: string }> {
  const clean = name.replace(/\s+/g, " ").trim().slice(0, 60);
  if (!clean) throw fail("Say who the assistant is.");
  if ((await delegatesOf(userId)).length >= MOST) throw fail(`At most ${MOST} assistants.`);
  const { data } = await db.from("delegates").insert({ user_id: userId, name: clean, ...makeCode() }).select("id").single();
  return { id: String(data!.id) };
}

export async function newDelegateCode(userId: string, id: string): Promise<void> {
  await db.from("delegates").update(makeCode()).eq("user_id", userId).eq("id", id).is("chat", null);
}

export async function removeDelegate(userId: string, id: string): Promise<Delegate | null> {
  const { data } = await db.from("delegates").select("*").eq("user_id", userId).eq("id", id).maybeSingle();
  if (data) await db.from("delegates").delete().eq("id", id);
  return (data as Delegate | null) ?? null;
}

export async function pairDelegate(d: Delegate, chat: number): Promise<void> {
  await db.from("delegates").update({ chat, code: null, code_until: null }).eq("id", d.id);
}

// What a delegate holds now, without what has waited too long.
const held = (d: Delegate) => Object.fromEntries(Object.entries(d.handed ?? {}).filter(([, at]) => Date.now() - Date.parse(at) < HELD_MS));

// Every line in an assistant's hands: the Brief leaves them out.
export async function handedKeys(userId: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const d of await delegatesOf(userId)) for (const key of Object.keys(held(d))) out.set(key, d.name);
  return out;
}

export async function markHanded(d: Delegate, key: string, on: boolean): Promise<void> {
  const { data } = await db.from("delegates").select("handed").eq("id", d.id).maybeSingle();
  const now = { ...held({ ...d, handed: (data?.handed ?? {}) as Record<string, string> }) };
  if (on) now[key] = new Date().toISOString();
  else delete now[key];
  await db.from("delegates").update({ handed: now }).eq("id", d.id);
}

// Who a line is with, if anyone.
export async function holderOf(userId: string, key: string): Promise<Delegate | null> {
  return (await delegatesOf(userId)).find((d) => key in held(d)) ?? null;
}

// telegram.ts puts the line in the assistant's chat, and takes it out.
export const handOut: { to: ((d: Delegate, key: string) => Promise<void>) | null; back: ((d: Delegate, key: string) => Promise<void>) | null } = { to: null, back: null };

// The user hands a line to an assistant. Returns the undo.
export async function hand(userId: string, key: string, delegateId: string): Promise<{ said: string; undo: () => Promise<void> }> {
  const d = (await delegatesOf(userId)).find((x) => x.id === delegateId);
  if (!d) throw fail("That assistant is not here any more.", 404);
  if (!d.chat) throw fail(`${d.name} has not opened the bot yet. Give them the code in Settings, Telegram.`);
  if (!handOut.to) throw fail("Telegram is not connected here.");
  const other = await holderOf(userId, key);
  if (other) throw fail(`${other.name} has it already.`, 409);
  await handOut.to(d, key);
  await markHanded(d, key, true);
  return {
    said: `Handed to ${d.name}`,
    undo: async () => {
      await markHanded(d, key, false);
      await handOut.back?.(d, key);
    },
  };
}
