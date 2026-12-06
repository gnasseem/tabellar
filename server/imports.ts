// Gmail filters and Outlook rules as automations, so what people built in
// their mail keeps working when they move to Tabellar. Each is written as the
// sentence a person would say ("When mail from ... arrives, label it ... and
// archive it"), then read like any other sentence (`compile` in
// automations.ts): it lands off, with what it will do in words, and is tried
// before it is turned on. What an automation cannot do (delete, star, keep
// out of spam) is said, never dropped in silence.
//
// Gmail: the file Gmail exports (Settings, Filters and Blocked Addresses,
// Export), so no further permission is asked of Google. Outlook: the Inbox
// rules, read through Graph with MailboxSettings.Read.

import { compile } from "./automations.ts";
import { db } from "./db.ts";
import { inboxRules } from "./microsoft.ts";

export type Filter = {
  from: string[]; to: string[]; subject: string[]; words: string[]; attachment: boolean;
  labels: string[]; archive: boolean; read: boolean; first: boolean; forward: string | null;
  // What it does that no automation does, said to the user.
  left: string[];
};
export type Imported = { sentence: string | null; id?: string; rule?: string; error?: string; left: string[] };

const blank = (): Filter => ({ from: [], to: [], subject: [], words: [], attachment: false, labels: [], archive: false, read: false, first: false, forward: null, left: [] });

const unxml = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
// "a@x.com OR b@y.com", "{a@x.com b@y.com}", "a@x.com | b@y.com" as a list.
const alternatives = (s: string) => s.replace(/[{}()]/g, " ").split(/\s+OR\s+|\s*\|\s*|\s+(?=\S+@)/).map((x) => x.trim().replace(/^"|"$/g, "")).filter(Boolean);

// ── Gmail ───────────────────────────────────────────────────────────────────

const GMAIL_SMART: Record<string, string> = { "^smartlabel_social": "Social", "^smartlabel_promo": "Promotions", "^smartlabel_notification": "Updates", "^smartlabel_group": "Forums", "^smartlabel_personal": "Primary" };

export function gmailFilters(xml: string): Filter[] {
  const out: Filter[] = [];
  for (const [, entry] of xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/g)) {
    const f = blank();
    const props = new Map<string, string>();
    for (const [, name, value] of entry.matchAll(/<apps:property\s+name=['"]([^'"]+)['"]\s+value=['"]([^'"]*)['"]\s*\/>/g)) props.set(name, unxml(value));
    const p = (k: string) => props.get(k) ?? "";
    if (p("from")) f.from = alternatives(p("from"));
    if (p("to")) f.to = alternatives(p("to"));
    if (p("subject")) f.subject = [p("subject").replace(/^"|"$/g, "")];
    if (p("hasTheWord")) f.words = [p("hasTheWord")];
    if (p("doesNotHaveTheWord")) f.left.push(`only when it does not mention ${p("doesNotHaveTheWord")}`);
    if (p("size")) f.left.push("its size limit");
    f.attachment = p("hasAttachment") === "true";
    if (p("label")) f.labels.push(p("label"));
    if (p("smartLabelToApply")) f.left.push(`the ${GMAIL_SMART[p("smartLabelToApply")] ?? "Gmail"} category`);
    f.archive = p("shouldArchive") === "true";
    f.read = p("shouldMarkAsRead") === "true";
    f.first = p("shouldAlwaysMarkAsImportant") === "true";
    if (p("shouldStar") === "true") f.left.push("starring");
    if (p("shouldTrash") === "true") f.left.push("deleting");
    if (p("shouldNeverSpam") === "true") f.left.push("keeping it out of spam");
    if (p("shouldNeverMarkAsImportant") === "true") f.left.push("never marking it important");
    if (p("forwardTo")) f.forward = p("forwardTo");
    out.push(f);
  }
  return out;
}

// ── Outlook ─────────────────────────────────────────────────────────────────

const addressesOf = (list: unknown) => ((list ?? []) as { emailAddress?: { address?: string } }[]).map((r) => String(r.emailAddress?.address ?? "")).filter(Boolean);

export function outlookRules(rules: any[]): Filter[] {
  return rules
    .filter((r) => r.isEnabled !== false)
    .map((r) => {
      const f = blank();
      const c = r.conditions ?? {};
      const a = r.actions ?? {};
      f.from = [...addressesOf(c.fromAddresses), ...((c.senderContains ?? []) as string[])];
      f.to = addressesOf(c.sentToAddresses);
      f.subject = (c.subjectContains ?? []) as string[];
      f.words = [...((c.bodyContains ?? []) as string[]), ...((c.bodyOrSubjectContains ?? []) as string[])];
      f.attachment = c.hasAttachments === true;
      if (c.importance === "high") f.left.push("only when it is marked important");
      if (r.exceptions && Object.keys(r.exceptions).length) f.left.push("its exceptions");
      f.labels = [...((a.assignCategories ?? []) as string[])];
      const move = r.folders?.move as string | null;
      if (a.moveToFolder) {
        if (/^archive$/i.test(move ?? "")) f.archive = true;
        else if (/^deleted items$/i.test(move ?? "")) f.left.push("deleting");
        else if (move) {
          f.labels.push(move);
          f.archive = true;
        } else f.left.push("moving it to a folder");
      }
      if (a.copyToFolder) f.labels.push(...(r.folders?.copy ? [r.folders.copy] : []));
      f.read = a.markAsRead === true;
      f.first = a.markImportance === "high";
      if (a.delete || a.permanentDelete) f.left.push("deleting");
      if (a.markImportance === "low") f.left.push("marking it unimportant");
      const forward = [...addressesOf(a.forwardTo), ...addressesOf(a.redirectTo), ...addressesOf(a.forwardAsAttachmentTo)];
      if (forward.length) f.forward = forward[0];
      if (forward.length > 1) f.left.push(`forwarding to ${forward.slice(1).join(", ")}`);
      return f;
    });
}

// ── As a sentence ───────────────────────────────────────────────────────────

const quoted = (s: string) => `"${s.replace(/"/g, "")}"`;
const either = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} or ${xs[xs.length - 1]}`);
const both = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

// The sentence for a filter, or null when it does nothing an automation does
// or applies to no mail in particular.
export function sentenceOf(f: Filter): string | null {
  const when: string[] = [];
  if (f.from.length) when.push(`from ${either(f.from)}`);
  if (f.to.length) when.push(`sent to ${either(f.to)}`);
  if (f.subject.length) when.push(`with ${either(f.subject.map(quoted))} in the subject`);
  if (f.words.length) when.push(`that mentions ${either(f.words.map(quoted))}`);
  if (f.attachment) when.push("with an attachment");
  const then: string[] = [];
  for (const l of f.labels) then.push(`label it ${quoted(l)}`);
  if (f.archive) then.push("archive it");
  if (f.read) then.push("mark it read");
  if (f.first) then.push("put it first in the Brief");
  if (f.forward) then.push(`forward it to ${f.forward}`);
  if (!when.length || !then.length) return null;
  return `When mail ${when.join(" ")} arrives, ${both(then)}.`;
}

// Every filter read into an automation, each on its own: one the model cannot
// read is reported and the rest go on. `progress` is told after each.
export async function importFilters(userId: string, filters: Filter[], progress: (done: Imported[]) => void = () => {}): Promise<Imported[]> {
  const out: Imported[] = [];
  for (const f of filters.slice(0, MOST)) {
    progress(out);
    const sentence = sentenceOf(f);
    if (!sentence) {
      out.push({ sentence: null, left: f.left.length ? f.left : ["nothing Tabellar does"] });
      continue;
    }
    try {
      const r = await compile(userId, sentence, { source: "import" });
      out.push({ sentence, left: f.left, ...("id" in r ? { id: r.id } : { rule: r.rule }) });
    } catch (e) {
      out.push({ sentence, left: f.left, error: (e as Error).message });
    }
  }
  return out;
}

const MOST = 100;

// One import at a time, in the background, since each sentence is a model
// call: the window starts it and asks how far it is.
export type Job = { from: "gmail" | "outlook"; total: number; done: Imported[]; over: boolean; error: string | null };
let job: Job | null = null;
export const importState = (): Job | null => job;

export function startImport(userId: string, from: "gmail" | "outlook", input: string): Job {
  if (job && !job.over) throw Object.assign(new Error("An import is already going on."), { status: 409 });
  const current: Job = { from, total: 0, done: [], over: false, error: null };
  job = current;
  void (async () => {
    try {
      const filters = from === "gmail" ? gmailFilters(input) : outlookRules(await rulesOf(userId, input));
      if (!filters.length) throw new Error(from === "gmail" ? "That file holds no Gmail filters. In Gmail: Settings, Filters and Blocked Addresses, select all, Export." : "This Outlook mailbox has no Inbox rules.");
      current.total = Math.min(filters.length, MOST);
      current.done = await importFilters(userId, filters, (done) => (current.done = [...done]));
    } catch (e) {
      current.error = (e as Error).message;
    }
    current.over = true;
  })();
  return current;
}

async function rulesOf(userId: string, accountId: string): Promise<any[]> {
  const { data: a } = await db.from("accounts").select("*").eq("user_id", userId).eq("id", accountId).eq("provider", "microsoft").maybeSingle();
  if (!a) throw Object.assign(new Error("That is not an Outlook mailbox of yours."), { status: 404 });
  let rules: any[];
  try {
    rules = await inboxRules(a as never);
  } catch (e) {
    if ((e as { status?: number }).status === 403) throw Object.assign(new Error("Outlook did not let Tabellar read the rules. Connect the mailbox again in Settings, Accounts, then import."), { status: 403 });
    throw e;
  }
  return rules;
}
