// How the user deals with mail, asked once in a few questions and kept in
// profiles.persona: for each kind of sender (people at their organisation,
// people they write to, people new to them, recruiters and hiring platforms,
// companies and automated mail) and each topic (jobs, classes, meetings,
// money, paperwork), whether Tabellar drafts a reply, only tells them, asks
// first or keeps it out of the way; and how they write.
//
// The engine reads it for every email (`handling`), after anything the user
// said about that sender (preferences win); drafts, Ask and the analysis read
// it as part of the profile (`personaLines`), so they think the way the user
// does about who and what matters.

import { db } from "./db.ts";
import { domainOf } from "./profile.ts";
import { ownAddresses } from "./senders.ts";
import { recipients } from "./writing.ts";

export type Way = "draft" | "tell" | "ask" | "quiet";
export type Group = "org" | "known" | "new" | "hiring" | "services";
export type Topic = "jobs" | "school" | "meetings" | "money" | "admin";
export type Persona = { answers: Record<string, string>; never_wait?: string; at?: string };

// One question, with its answers in the order shown; the first is the default.
export type Question = { id: string; text: string; note: string; options: { value: string; label: string }[] };

const WAYS: Record<Way, string> = {
  draft: "Draft a reply for me",
  tell: "Tell me, no draft",
  ask: "Ask me first",
  quiet: "Keep it out of my way",
};
const way = (...ws: Way[]) => ws.map((value) => ({ value, label: WAYS[value] }));

export const VOICES: Record<string, string> = {
  direct: "Short and direct: a few sentences, no small talk.",
  warm: "Warm and friendly, but still to the point.",
  formal: "Formal and polite, full sentences.",
};

const FREE_MAIL = /^(gmail|googlemail|outlook|hotmail|live|msn|icloud|me|mac|yahoo|ymail|aol|proton|protonmail|fastmail|gmx|zoho|mail)\./;

// The user's organisation, as their own address's domain: "nyu.edu".
export async function orgOf(userId: string): Promise<string | null> {
  const domains = [...new Set([...(await ownAddresses(userId))].map(domainOf))].filter((d) => d && !FREE_MAIL.test(d));
  return domains[0] ?? null;
}

export function questions(org: string | null): Question[] {
  const school = !!org && /\.(edu|ac\.[a-z]{2})$|^ac\.[a-z]{2}$/.test(org);
  return [
    ...(org ? [{ id: "group:org", text: `Someone at ${org} asks you something`, note: school ? "Professors, staff, classmates." : "Colleagues and people in your organisation.", options: way("draft", "tell", "ask") }] : []),
    { id: "group:known", text: "Someone you have written to before asks you something", note: "Friends, people you work with, anyone you have answered.", options: way("draft", "tell", "ask") },
    { id: "group:new", text: "A person you have never written to asks you something", note: "Tabellar can check with you before it treats them as someone you deal with.", options: way("ask", "draft", "tell", "quiet") },
    { id: "group:hiring", text: "Recruiters and job platforms write", note: "Greenhouse, Workable, Handshake, LinkedIn, a recruiter's own address.", options: way("tell", "draft", "quiet") },
    { id: "group:services", text: "A company or an automated address wants something", note: "Banks, shops, apps, notifications. Nobody reads a reply to them.", options: way("tell", "quiet") },
    ...(school ? [{ id: "topic:school", text: "Classes, assignments and grades", note: "Whoever it is from.", options: way("tell", "draft", "quiet") }] : []),
    { id: "topic:jobs", text: "Interviews, assessments and offers", note: "Whoever it is from.", options: way("tell", "draft", "quiet") },
    { id: "topic:meetings", text: "Someone asks to meet", note: "Tabellar can offer two free times from your calendar in the draft.", options: [{ value: "draft", label: "Draft a reply with times" }, ...way("tell")] },
    { id: "topic:money", text: "Bills, payments and receipts", note: "", options: way("tell", "quiet") },
    { id: "topic:admin", text: "Forms, deadlines and paperwork", note: "Registration, visas, housing, contracts.", options: way("tell", "draft", "quiet") },
    { id: "voice", text: "How do you write?", note: "Every draft starts from this; your sent mail fills in the rest.", options: Object.entries(VOICES).map(([value, said]) => ({ value, label: said.split(":")[0].split(",")[0] })) },
  ];
}

export async function personaOf(userId: string): Promise<Persona | null> {
  const { data } = await db.from("profiles").select("persona").eq("id", userId).maybeSingle();
  const p = data?.persona as Persona | null;
  return p && typeof p === "object" && p.answers ? p : null;
}

// Keeps only answers to questions that exist, with values they offer.
export async function savePersona(userId: string, input: { answers?: Record<string, unknown>; never_wait?: unknown }): Promise<Persona> {
  const qs = questions(await orgOf(userId));
  const had = (await personaOf(userId)) ?? { answers: {} };
  const answers = { ...had.answers };
  for (const [id, v] of Object.entries(input.answers ?? {})) {
    const q = qs.find((x) => x.id === id);
    if (q && q.options.some((o) => o.value === v)) answers[id] = String(v);
  }
  const never_wait = input.never_wait === undefined ? had.never_wait : String(input.never_wait ?? "").trim().slice(0, 300);
  const persona: Persona = { answers, ...(never_wait ? { never_wait } : {}), at: new Date().toISOString() };
  await db.from("profiles").update({ persona }).eq("id", userId);
  return persona;
}

// ── Which kind of sender, which topic ───────────────────────────────────────

// Applicant tracking systems and job boards: mail from them is about a job.
const HIRING = /(^|\.)(greenhouse(-mail)?\.io|lever\.co|hire\.lever\.co|ashbyhq\.com|workablemail\.com|workable\.com|teamtailor(-mail)?\.com|breezy(-mail)?\.com|breezy\.hr|smartrecruiters\.com|icims\.com|myworkday(jobs)?\.com|workday\.com|jobvite\.com|recruitee(-email)?\.com|wellfound\.com|angel\.co|joinhandshake\.com|hirevue\.com|hackerrank\.com|codesignal\.com|linkedin\.com|indeed\.com|glassdoor\.com|bamboohr\.com|personio\.(de|com)|pinpointhq\.com|jazzhr\.com|rippling\.com|successfactors\.com|taleo\.net|oraclecloud\.com|gem\.com|otta\.com|welcometothejungle\.com)$/i;
const AUTOMATED = /no.?reply|noreply|donotreply|do-not-reply|notifications?@|notify@|alerts?@|mailer-daemon|bounce|automated|updates?@|news(letter)?@|info@|hello@|team@|support@|billing@|receipts?@/i;

const TOPICS: Record<Topic, RegExp> = {
  jobs: /\b(interview|assessment|hackerrank|codesignal|offer letter|job offer|recruit(er|ing)|candidate|internship|intern\b|position|role at|your application|applied|hiring|onsite|phone screen)\b/i,
  school: /\b(assignment|homework|problem set|pset|lecture|syllabus|midterm|final exam|exam|quiz|grade[sd]?|gradescope|brightspace|canvas|course|class|seminar|office hours|professor|prof\.|thesis|capstone|lab report|submission)\b/i,
  meetings: /\b(meet(ing)?|call|chat|catch up|available|availability|schedule|reschedule|calendar|zoom|teams link|google meet|coffee)\b/i,
  money: /\b(invoice|payment|paid|pay|bill(ing)?|receipt|refund|charge[ds]?|subscription|tuition|fee[s]?|bank|transfer|reimburse(ment)?)\b/i,
  admin: /\b(form|deadline|registration|register|enrol(l)?ment|visa|housing|lease|contract|sign(ature)?|document[s]?|paperwork|application form|due by|submit by)\b/i,
};

// A status note about an application or a request: received, under review,
// will be in touch. Nothing in it waits on the user unless it also asks.
const STATUS = /\b(thank you for (applying|your application|your interest)|we (have )?received your (application|request|submission)|(is|are) (currently )?reviewing your (application|profile)|will (be in touch|contact you|get back to you|reach out)|your application (has been|was) (received|submitted)|application (received|confirmation))\b/i;
const ASKS = /\b(please (complete|schedule|book|confirm|reply|respond|submit|sign|select|choose)|complete (the|your|this) (assessment|form|test|questionnaire)|schedule (an|your|a time)|book a (time|slot)|let us know|can you|could you|would you|are you available)\b/i;
export const statusOnly = (text: string) => STATUS.test(text) && !ASKS.test(text);

export type Kinds = { group: Group; topics: Topic[] };

// What kind of sender this is and what it is about, in code.
export async function kindsOf(userId: string, email: { sender_email?: string | null; reply_to_email?: string | null; subject?: string | null }, summary: string | null, bulk = false, recipientOf?: (a: string) => string): Promise<Kinds> {
  const address = String(email.reply_to_email || email.sender_email || "").toLowerCase();
  const sender = String(email.sender_email ?? "").toLowerCase();
  const domain = domainOf(sender);
  const text = `${email.subject ?? ""} ${summary ?? ""}`;
  const topics = (Object.keys(TOPICS) as Topic[]).filter((t) => TOPICS[t].test(text));
  if (HIRING.test(domain) || HIRING.test(domainOf(address))) return { group: "hiring", topics: topics.includes("jobs") ? topics : ["jobs", ...topics] };
  if (bulk || AUTOMATED.test(sender)) return { group: "services", topics };
  const kind = (recipientOf ?? (await recipients(userId)))(address);
  return { group: kind === "org" ? "org" : kind === "known" ? "known" : "new", topics };
}

// What the user said to do with mail of these kinds. Of two answers, the one
// that does more for the user. A topic is more particular than a platform or
// a company, so for those it decides alone; a person the user deals with is
// never left without a draft because a word in the subject matched a topic.
// Unanswered, mail is handled as before.
const ORDER: Way[] = ["draft", "ask", "tell", "quiet"];
const most = (ws: Way[]) => ws.sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b))[0] ?? null;
export function handling(p: Persona | null, k: Kinds): Way | null {
  if (!p) return null;
  const valid = (w: string | undefined): w is Way => !!w && ORDER.includes(w as Way);
  const byTopic = k.topics.map((t) => p.answers[`topic:${t}`]).filter(valid);
  const byGroup = [p.answers[`group:${k.group}`]].filter(valid);
  if (byTopic.length && (k.group === "hiring" || k.group === "services" || k.group === "new")) return most(byTopic);
  return most([...byTopic, ...byGroup]);
}

// ── In prompts ──────────────────────────────────────────────────────────────

const GROUP_NAMES: Record<Group, string> = { org: "people at the user's organisation", known: "people the user has written to", new: "people new to the user", hiring: "recruiters and job platforms", services: "companies and automated addresses" };
const TOPIC_NAMES: Record<Topic, string> = { jobs: "interviews, assessments and offers", school: "classes, assignments and grades", meetings: "requests to meet", money: "bills, payments and receipts", admin: "forms, deadlines and paperwork" };
const WAY_WORDS: Record<Way, string> = { draft: "drafts a reply for the user to check", tell: "tells the user but drafts nothing", ask: "asks the user first", quiet: "keeps it out of the user's way" };

// The lines a prompt gets: how the user handles mail, and their voice; with
// an email, what kind it is and what they want done with it.
export function personaLines(p: Persona | null, k?: Kinds): string[] {
  if (!p) return [];
  const out: string[] = [];
  const said = Object.entries(p.answers)
    .filter(([id]) => id.startsWith("group:") || id.startsWith("topic:"))
    .map(([id, w]) => {
      const [kind, name] = id.split(":");
      return `${kind === "group" ? GROUP_NAMES[name as Group] : TOPIC_NAMES[name as Topic]}: Tabellar ${WAY_WORDS[w as Way] ?? w}`;
    });
  if (said.length) out.push(`How the user deals with mail: ${said.join("; ")}.`);
  if (p.answers.voice && VOICES[p.answers.voice]) out.push(`The user writes: ${VOICES[p.answers.voice]}`);
  if (p.never_wait) out.push(`What must never wait, in the user's words: ${p.never_wait}`);
  if (k) {
    const w = handling(p, k);
    out.push(`This email is from ${GROUP_NAMES[k.group]}${k.topics.length ? `, about ${k.topics.map((t) => TOPIC_NAMES[t]).join(" and ")}` : ""}${w ? `; the user wants Tabellar to: ${WAY_WORDS[w]}` : ""}.`);
  }
  return out;
}
