import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Icon from "@/components/Icon";
import { Mark } from "@/components/Logo";
import { api } from "@/lib/outcomes";
import { isTypingTarget } from "@/lib/shortcuts";
import { blocksOf, choicesOf } from "../../../../server/choices.ts";
import { useApp } from "../AppShell";
import { confirmLevel } from "../Sidebar";
import { ReaderById } from "../EmailDetail";
import { MeetingPrep, useUpNext } from "../Prep";
import { PersonaCard, usePersona } from "../HowYouWork";
import { SkeletonRows, TodoLink, clock, initials, shortWhen } from "../ui";

// The Brief: where the window opens. On the left, the decisions: each says who
// it is from, what their email says, and the one thing to decide, with its
// answers (server/answers.ts) under it, so nothing has to be opened. Then who
// owes the user an answer, and one line for what was sorted. On the right,
// the day: the calendar as a timeline with the meetings still to confirm in
// it, and the todos due, ticked off there. Settings, Brief chooses the parts.

type Answer = { pick: string; label: string; sends?: string };
type Answerable = { key: string; who: string; text: string; email_id: string | null; to: string; shows: string; options: Answer[] };
type Kind = "reply" | "forward" | "approve" | "meeting" | "todo" | "question" | "back" | "read" | "asks" | "proof";
type Need = Answerable & { kind: Kind; about: string; subject: string; id: string; start?: string; due?: string; link?: string; also?: { who: string; email_id: string; subject: string }[] };
type Waiting = Answerable & { kind: "wait"; address: string; subject: string; sent_at: string };
type Line = Need | Waiting;
type Handled = { email_id: string; who: string; subject: string; what: string; kind: string; at: string };
type Digest = { id: string; title: string; at: string; items: { email_id: string; who: string; text: string; at: string }[] };
type Brief = {
  digests: Digest[];
  changes: { id: string; text: string; email_id: string | null; at: string }[];
  settings: { sections: string[] };
  away: string | null;
  needs: Need[];
  more: number;
  todos?: Need[];
  todosMore?: number;
  proof: Need | null;
  waiting: Waiting[];
  waitingMore: number;
  handled: Handled[];
};
type CalEvent = { id: string; title: string; start: string; end: string; allDay: boolean; attendees: string[]; people?: string[]; htmlLink: string | null };

const DAY = 86_400_000;
// Answers that throw something away are never the one primary button.
// The lines an assistant can take (server/delegates.ts).
const HANDABLE = /^(draft|act|meeting|todo|question|back|read|asks|wait):/;
const LETS_GO = /^(discard|dismiss|drop|delete|not now|no\b.*|done|tomorrow|cancel)$/i;
const LAND_MS = 300;
const LATER = "tabellar:persona-later";

// What kind of decision, in a word or two.
const TAG: Record<Kind, string> = {
  reply: "Reply ready",
  forward: "Forward ready",
  approve: "To approve",
  meeting: "Meeting",
  todo: "Todo",
  question: "Question",
  back: "Back from snooze",
  read: "Unread",
  asks: "Asks you",
  proof: "Tabellar",
};

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function ago(iso: string): string {
  const n = Math.floor((Date.now() - new Date(iso).getTime()) / DAY);
  return n <= 0 ? "today" : n === 1 ? "1 day" : `${n} days`;
}

const sameDay = (iso: string) => new Date(iso).toDateString() === new Date().toDateString();

function Monogram({ who, tabellar }: { who: string; tabellar: boolean }) {
  return (
    <span aria-hidden className="grid h-9 w-9 flex-none place-items-center rounded-full bg-sel text-[12.5px] font-semibold text-ink2">
      {tabellar ? <Mark size={18} /> : initials(who)}
    </span>
  );
}

// A draft as it would go out, with the answers it leaves open in their place.
function Draft({ line, open, onAnswer }: { line: Line; open: boolean; onAnswer: (a: Answer) => void }) {
  let first = 0;
  return (
    <div className={`relative rounded-[10px] border border-line-soft bg-canvas px-4 py-3 text-[13px] leading-relaxed text-ink ${open ? "" : "max-h-[92px] overflow-hidden"}`}>
      {line.to && <p className="mb-1.5 truncate text-[12px] text-ink3">To {line.to}</p>}
      <div className="grid gap-2">
        {blocksOf(line.shows).map((b, i) => {
          if ("text" in b || b.choice.length < 2)
            return (
              <p key={i} className="whitespace-pre-line break-words">
                {"text" in b ? b.text : b.choice[0].text}
              </p>
            );
          const answerable = first++ === 0;
          return (
            <div key={i} className="-mx-2 grid gap-0.5">
              {b.choice.map((c) => {
                const a = answerable ? line.options.find((o) => o.label === c.label && o.sends !== undefined) : undefined;
                const grid = "grid grid-cols-[84px_minmax(0,1fr)] items-baseline gap-x-2 rounded-md px-2 py-1 text-left";
                const words = (
                  <>
                    <span className={`break-words font-medium ${a ? "text-wax-ink" : "text-ink3"}`}>{c.label}</span>
                    <span className="break-words text-ink2">{c.text}</span>
                  </>
                );
                return a ? (
                  <button key={c.label} type="button" className={`${grid} transition-colors duration-150 hover:bg-hover`} onClick={(e) => (e.stopPropagation(), onAnswer(a))}>
                    {words}
                  </button>
                ) : (
                  <div key={c.label} className={grid}>
                    {words}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      {!open && <span aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-canvas to-transparent" />}
    </div>
  );
}

export default function BriefingView() {
  const { mail, profile, setView, setSidebarOpen, setViewCache, updateProfile, addToast, notifyDraftChange, liveChanges } = useApp();
  const [brief, setBrief] = useState<Brief | null>(null);
  const [failed, setFailed] = useState(false);
  const [events, setEvents] = useState<CalEvent[] | null>(null);
  const [calError, setCalError] = useState(false);
  const [shownDigest, setShownDigest] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [cursorKey, setCursorKey] = useState<string | null>(null);
  // Lines just answered, until the server's list says the same.
  const [gone, setGone] = useState<Set<string>>(new Set());
  const busy = useRef(new Set<string>());
  // Assistants paired in Telegram, who a line can be handed to.
  const [helpers, setHelpers] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    (api("/delegates") as Promise<{ delegates: { id: string; name: string; paired: boolean }[] }>).then((r) => setHelpers(r.delegates.filter((d) => d.paired))).catch(() => {});
  }, []);
  const listRef = useRef<HTMLDivElement>(null);
  const [reading, setReading] = useState<string | null>(null);
  const upNext = useUpNext(events);
  const persona = usePersona();
  const [later, setLater] = useState(() => {
    try {
      return localStorage.getItem(LATER) === today();
    } catch {
      return false;
    }
  });

  const load = useCallback(async () => {
    try {
      const b = (await api(`/briefing${all ? "?all=1" : ""}`)) as Brief;
      setBrief({ ...b, waiting: b.waiting.map((w) => ({ ...w, kind: "wait" })) });
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [all]);

  useEffect(() => {
    load();
  }, [load, liveChanges.action_log, liveChanges.draft_emails, liveChanges.todos, liveChanges.meetings, liveChanges.questions, liveChanges.email_processed, liveChanges.follow_up_reminders, liveChanges.emails, liveChanges.preferences, liveChanges.automations, liveChanges.scheduled_emails]);

  useEffect(() => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    api(`/calendar/events?date=${today()}&days=1&timezone=${encodeURIComponent(tz)}`)
      .then((r: { events?: CalEvent[]; error?: string }) => {
        setCalError(!!r.error);
        setEvents(r.events || []);
      })
      .catch(() => (setCalError(true), setEvents([])));
  }, [liveChanges.meetings]);

  const show = (section: string) => !!brief?.settings.sections.includes(section);
  const needs = useMemo(() => (brief && show("needs") ? [...brief.needs, ...(brief.proof ? [brief.proof] : [])].filter((n) => !gone.has(n.key)) : []), [brief, gone]);
  // Todos belong to the day; meetings to confirm today sit in its timeline too.
  const decisions = needs.filter((n) => n.kind !== "todo" && !(n.kind === "meeting" && n.start && sameDay(n.start)));
  const todos = useMemo(() => (brief && show("todos") ? (brief.todos ?? []).filter((n) => !gone.has(n.key)) : []), [brief, gone]);
  const toConfirm = needs.filter((n) => n.kind === "meeting" && n.start && sameDay(n.start));
  const waiting = useMemo(() => (brief && show("waiting") ? brief.waiting.filter((w) => !gone.has(w.key)) : []), [brief, gone]);
  const lines: Line[] = [...decisions, ...waiting];
  const cursor = lines.find((l) => l.key === cursorKey) ?? lines[0] ?? null;
  const move = (delta: number) => lines.length && setCursorKey(lines[Math.min(lines.length - 1, Math.max(0, (cursor ? lines.indexOf(cursor) : 0) + delta))].key);

  // The cursor holds to its line when others come in above it. A number pressed
  // as it lands on another one was meant for the one before.
  const landed = useRef(0);
  useEffect(() => {
    landed.current = Date.now();
    if (cursor && cursor.key !== cursorKey) setCursorKey(cursor.key);
  }, [cursor?.key]);
  useEffect(() => {
    if (cursorKey) listRef.current?.querySelector(`[data-line="${CSS.escape(cursorKey)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [cursorKey]);

  const refresh = useCallback(async () => {
    notifyDraftChange();
    mail.reload();
    mail.refreshEngine();
    await load();
  }, [load, notifyDraftChange, mail.reload, mail.refreshEngine]);

  const answer = async (line: Line, a: Answer) => {
    // The one answer that lets Tabellar send mail by itself.
    if (line.kind === "proof" && a === line.options[0] && !confirmLevel("autopilot")) return;
    if (busy.current.has(line.key)) return;
    busy.current.add(line.key);
    // One of two decisions: the line stays, and the next one is asked on it.
    const stays = !!a.sends && choicesOf(a.sends).length > 0;
    const at = lines.indexOf(line);
    let next: string | null = null;
    if (!stays) {
      setGone((g) => new Set(g).add(line.key));
      setCursorKey((lines[at + 1] ?? lines[at - 1])?.key ?? null);
    }
    try {
      const done = (await api("/briefing/answer", { key: line.key, pick: a.pick })) as { said: string; undo: string | null; ms: number | null; link: string | null; next: string | null };
      next = done.next;
      const undo = async () => {
        let back = false;
        try {
          const u = (await api("/briefing/undo", { id: done.undo })) as { said?: string };
          back = true;
          addToast("info", u.said ?? `Undone: ${done.said}`);
        } catch (e) {
          addToast("error", (e as Error).message);
        } finally {
          if (line.kind === "proof") updateProfile({ autonomy_level: profile.autonomy_level, autopilot_known_only: profile.autopilot_known_only });
          await refresh();
          if (back) setCursorKey(line.key);
        }
      };
      if (line.kind === "proof" && a === line.options[0]) updateProfile({ autonomy_level: "autopilot", autopilot_known_only: true });
      addToast(done.ms ? "info" : "success", done.said, { duration: done.ms ?? undefined, action: done.undo ? { label: "Undo", onClick: undo } : done.link ? { label: "Open", onClick: () => window.open(done.link!, "_blank", "noopener") } : undefined });
    } catch (e) {
      addToast("error", (e as Error).message);
    } finally {
      await refresh();
      if (next) setCursorKey(next);
      busy.current.delete(line.key);
      setGone((g) => new Set([...g].filter((k) => k !== line.key)));
    }
  };

  const handTo = async (line: Line, to: { id: string; name: string }) => {
    if (busy.current.has(line.key)) return;
    busy.current.add(line.key);
    setGone((g) => new Set(g).add(line.key));
    try {
      const done = (await api("/briefing/hand", { key: line.key, to: to.id })) as { said: string; undo: string };
      addToast("success", done.said, {
        action: {
          label: "Undo",
          onClick: async () => {
            await api("/briefing/undo", { id: done.undo }).catch((e) => addToast("error", (e as Error).message));
            await refresh();
          },
        },
      });
    } catch (e) {
      addToast("error", (e as Error).message);
    } finally {
      await refresh();
      busy.current.delete(line.key);
      setGone((g) => new Set([...g].filter((k) => k !== line.key)));
    }
  };

  const open = (line: Line) => {
    if (line.kind === "forward") return (setViewCache("replies:focus", line.id), setView("replies"));
    if (line.email_id) setReading(line.email_id);
    else if (line.kind === "todo") setView("todos");
    else if (line.kind === "meeting") setView("meetings");
    else if (line.kind === "reply") setView("replies");
  };

  useEffect(() => {
    if (reading) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey || document.querySelector("[data-compose-modal]")) return;
      const k = e.key.toLowerCase();
      const a = cursor?.options[Number(k) - 1];
      if (k === "j" || e.key === "ArrowDown") move(1);
      else if (k === "k" || e.key === "ArrowUp") move(-1);
      // A key held down answers one line, not the ones after it.
      else if (/^[1-3]$/.test(k) && cursor && a) e.repeat || Date.now() - landed.current < LAND_MS || void answer(cursor, a);
      else if (e.key === "Enter" && cursor && !(e.target as HTMLElement).closest?.("button, a")) open(cursor);
      else return;
      e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  if (reading) return <ReaderById emailId={reading} onClose={() => (setReading(null), load())} />;

  // An answer that picks one of a draft's open choices says which, in its
  // own words: "Send: I can send them tonight", never a bare Yes.
  const wordsOf = (n: Line) => {
    const open = n.shows ? blocksOf(n.shows).find((b) => !("text" in b) && b.choice.length > 1) : undefined;
    return (o: Answer) => {
      const c = open && !("text" in open) ? open.choice.find((x) => x.label === o.label) : undefined;
      if (!c || o.sends === undefined) return o.label;
      return `${choicesOf(o.sends).length ? "" : "Send: "}${c.text}`;
    };
  };
  const answers = (n: Line, on: boolean) => (
    <div className="flex flex-wrap items-center gap-1.5">
      {n.options.map((o, i) => (
        <button
          key={o.pick}
          className={`btn btn-sm max-w-full md:max-w-[320px] ${i === 0 && !LETS_GO.test(o.label) ? (on ? "btn-pri" : "") : "btn-plain"}`}
          title={o.sends ? "Sends the text above" : o.label}
          onClick={(e) => (e.stopPropagation(), void answer(n, o))}
        >
          <span className="truncate">{wordsOf(n)(o)}</span>
          {on && <kbd className="ml-1.5 hidden text-[10.5px] opacity-60 md:inline">{i + 1}</kbd>}
        </button>
      ))}
      {n.email_id && (
        <button className="btn btn-plain btn-sm text-ink3" onClick={(e) => (e.stopPropagation(), open(n))}>
          Open email
        </button>
      )}
      {HANDABLE.test(n.key) &&
        helpers.slice(0, 2).map((h) => (
          <button key={h.id} className="btn btn-plain btn-sm text-ink3" onClick={(e) => (e.stopPropagation(), void handTo(n, h))}>
            Hand to {h.name}
          </button>
        ))}
    </div>
  );

  // Who else wrote about the same matter, folded into this line.
  const alsoFrom = (n: Need) => {
    const who = [...new Set((n.also ?? []).map((a) => a.who).filter((w) => w && w !== n.who))];
    return who.length ? `also from ${who.slice(0, 2).join(" and ")}${who.length > 2 ? ` and ${who.length - 2} more` : ""}` : "";
  };

  // One decision: who, what their email says, what to decide, the answers.
  const card = (n: Need) => {
    const on = cursor === n;
    const draft = n.kind === "reply" || n.kind === "forward" || n.options.some((o) => o.sends !== undefined);
    const main = n.about || n.text;
    const decide = n.about ? n.text : n.subject && n.subject !== n.text ? n.subject : "";
    const detail = n.kind === "question" ? n.shows.split("\n").slice(1).join(" ") : "";
    const when = n.kind === "meeting" && n.start ? `${new Date(n.start).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}, ${clock(n.start)}` : "";
    return (
      <article
        key={n.key}
        data-line={n.key}
        aria-selected={on}
        className={`cursor-default rounded-[14px] border px-4 py-3.5 transition-[background-color,border-color,box-shadow] duration-150 sm:px-5 ${on ? "border-line bg-raised shadow-control" : "border-line-soft bg-canvas hover:border-line"}`}
        onClick={() => setCursorKey(n.key)}
        onDoubleClick={() => open(n)}
      >
        <header className="flex items-center gap-3">
          <Monogram who={n.who} tabellar={n.who === "Tabellar" || n.who === "Todo"} />
          <div className="min-w-0 flex-1">
            <p className="flex min-w-0 items-baseline gap-2">
              <span className="truncate text-[14px] font-[650] text-ink">{n.who}</span>
              {n.about && !/^((re|fwd?):\s*)*(\(no subject\))?$/i.test(n.subject.trim()) && <span className="hidden min-w-0 truncate text-[12.5px] text-ink3 sm:inline">{n.subject}</span>}
            </p>
            <p className="text-[12px] text-ink3">{[TAG[n.kind], when, alsoFrom(n)].filter(Boolean).join(", ")}</p>
          </div>
        </header>
        <p className="mt-2.5 text-[15px] leading-snug text-ink [text-wrap:pretty]">{main}</p>
        {(decide || detail) && (
          <p className="mt-1.5 text-[13px] leading-snug text-ink2">
            {decide && <span className="font-medium text-ink">{decide}</span>}
            {detail && <span>{decide ? " " : ""}{detail}</span>}
          </p>
        )}
        {draft && n.shows && (
          <div className="mt-3">
            <Draft line={n} open={on} onAnswer={(a) => void answer(n, a)} />
          </div>
        )}
        {!draft && n.kind === "meeting" && n.shows && on && <p className="mt-2 whitespace-pre-line text-[12.5px] leading-snug text-ink3">{n.shows}</p>}
        <div className="mt-3">{answers(n, on)}</div>
      </article>
    );
  };

  const now = new Date();
  const date = now.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
  const hour = now.getHours();
  const greeting = hour < 5 ? "Good night" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const first = String(profile.display_name ?? "").trim().split(/\s+/)[0];
  const count = decisions.length + (brief?.more ?? 0);
  const timed = (events ?? []).filter((e) => !e.allDay);
  const nextUp = timed.find((e) => new Date(e.start).getTime() > Date.now());
  // Where things stand, in one line, from what is below.
  const stands = !brief
    ? ""
    : [
        show("needs") && (count ? `${count} ${count === 1 ? "decision" : "decisions"}` : "No decisions"),
        show("calendar") && events && (timed.length ? `${timed.length} ${timed.length === 1 ? "event" : "events"} today` : "a free day"),
        todos.length > 0 && `${todos.length + (brief.todosMore ?? 0)} to do`,
        show("calendar") && nextUp && `next, ${nextUp.title} at ${clock(nextUp.start)}`,
      ]
        .filter(Boolean)
        .join(" · ");

  const handled = show("handled") ? (brief?.handled ?? []) : [];
  const KINDS: [string, string, string][] = [
    ["updates", "update", "updates"],
    ["promotions", "newsletter or offer", "newsletters and offers"],
    ["calendar", "invitation", "invitations"],
  ];
  const sorted = [
    ...KINDS.map(([kind, one, many]) => {
      const n = handled.filter((h) => h.kind === kind).length;
      return n ? `${n} ${n === 1 ? one : many}` : "";
    }),
    (() => {
      const n = handled.filter((h) => !KINDS.some(([kind]) => kind === h.kind)).length;
      return n ? `${n} other` : "";
    })(),
  ].filter(Boolean).join(", ");
  const owed = waiting.length + (brief?.waitingMore ?? 0);
  const askPersona = persona.state && !later && persona.state.questions.some((q) => !(q.id in (persona.state!.persona?.answers ?? {})));
  const putOff = () => {
    setLater(true);
    try {
      localStorage.setItem(LATER, today());
    } catch {
      // Asked again on the next visit.
    }
  };

  const heading = (name: string, count?: number) => (
    <h2 className="flex items-baseline gap-2 px-1 pb-3 font-brand text-[19px] font-[620] leading-none text-ink">
      {name}
      {!!count && <span className="font-sans text-[12.5px] font-medium tabular-nums text-ink3">{count}</span>}
    </h2>
  );

  // The day, as a timeline: what is over, a line for now, what comes, with
  // today's meetings still to confirm in their place.
  const day = () => {
    type Slot = { id: string; start: string; end: string; title: string; who: string; allDay: boolean; link: string | null; confirm?: Need; people?: string[] };
    const slots: Slot[] = [
      ...(events ?? []).map((e) => ({ id: e.id, start: e.start, end: e.end, title: e.title, who: e.attendees.join(", "), allDay: e.allDay, link: e.htmlLink, people: e.people })),
      ...toConfirm.map((m) => ({ id: m.key, start: m.start!, end: m.start!, title: m.text.replace(/^Put "|" on your calendar\?$/g, ""), who: m.who, allDay: false, link: null, confirm: m })),
    ].sort((a, b) => Number(b.allDay) - Number(a.allDay) || new Date(a.start).getTime() - new Date(b.start).getTime());
    // Now sits below what has begun, so an event under way is above the line.
    const nowAt = slots.findIndex((s) => !s.allDay && new Date(s.start).getTime() > Date.now());
    const nowLine = (
      <li key="now" aria-label="Now" className="relative flex h-5 items-center pl-[60px]">
        <span className="absolute left-[54px] h-[9px] w-[9px] rounded-full bg-wax" />
        <span className="h-px flex-1 bg-wax/50" />
        <span className="pl-2 text-[11px] font-semibold tabular-nums text-wax-ink">{clock(new Date().toISOString())}</span>
      </li>
    );
    if (calError) return <p className="px-1 text-[13px] text-ink3">The calendar could not be read.</p>;
    if (!events) return <SkeletonRows count={3} />;
    if (!slots.length) return <p className="px-1 text-[13px] text-ink3">Nothing on your calendar today.</p>;
    return (
      <ol className="relative">
        <span aria-hidden className="absolute bottom-2 left-[58px] top-2 w-px bg-line-soft" />
        {slots.map((s, i) => {
          const over = !s.allDay && new Date(s.end).getTime() < Date.now() && !s.confirm;
          const current = !s.allDay && !s.confirm && new Date(s.start).getTime() <= Date.now() && !over;
          const next = upNext === s.id || current;
          const row = (
            <>
              <span className={`w-[48px] flex-none pt-[1px] text-right text-[12px] tabular-nums ${next ? "font-semibold text-wax-ink" : over ? "text-ink4" : "text-ink3"}`}>{s.allDay ? "All day" : clock(s.start)}</span>
              <span aria-hidden className={`relative z-[1] mt-[5px] h-[7px] w-[7px] flex-none rounded-full ${s.confirm ? "border border-wax bg-canvas" : next ? "bg-wax" : over ? "bg-line" : "bg-ink3"}`} />
              <span className="min-w-0 flex-1">
                <span className={`block truncate text-[13.5px] leading-snug ${over ? "text-ink3" : "font-medium text-ink"}`}>{s.title}</span>
                <span className="block truncate text-[12px] text-ink3">{s.confirm ? `From ${s.who}, not on your calendar yet` : [s.allDay ? "" : `${current ? "Now, until" : "until"} ${clock(s.end)}`, s.who].filter(Boolean).join(", ")}</span>
              </span>
            </>
          );
          return [
            i === nowAt ? nowLine : null,
            <li key={s.id} className="rounded-[10px]">
              {s.link ? (
                <a className="flex items-start gap-2.5 rounded-[10px] px-1 py-2 transition-colors duration-150 hover:bg-hover" href={s.link} target="_blank" rel="noopener noreferrer">
                  {row}
                </a>
              ) : (
                <div className="flex items-start gap-2.5 px-1 py-2">{row}</div>
              )}
              {s.confirm && <div className="pb-2 pl-[72px]">{answers(s.confirm, false)}</div>}
              {next && !!s.people?.length && <MeetingPrep title={s.title} people={s.people} onOpen={setReading} className="pb-2 pl-[72px]" />}
            </li>,
          ];
        })}
        {nowAt === -1 && timed.length > 0 && nowLine}
      </ol>
    );
  };

  return (
    <div className="relative min-h-0 flex-1 overflow-y-auto pb-16">
      <header className="flex items-center gap-3 px-4 pt-4">
        <button className="iconbtn lg:hidden" onClick={() => setSidebarOpen(true)} aria-label="Show sidebar">
          <Icon name="menu" size={16} />
        </button>
        <span className="flex-1" />
        <button className="iconbtn" title="Brief settings" aria-label="Brief settings" onClick={() => (setViewCache("settings:tab", "brief"), setView("settings"))}>
          <Icon name="settings" size={16} />
        </button>
      </header>
      <div ref={listRef} className="mx-auto w-full max-w-[1180px] px-4 md:px-8">
        <div className="px-1 pb-7">
          <p className="text-[13px] font-medium text-ink3">{date}</p>
          <h1 className="mt-1.5 font-brand text-[34px] font-[600] leading-[1.06] tracking-[-0.012em] text-ink md:text-[38px]">
            {greeting}
            {first ? `, ${first}` : ""}
          </h1>
          {brief ? <p className="mt-2 text-[14.5px] text-ink2">{stands}</p> : <span className="skel mt-3 block h-3 w-[40%]" />}
          {brief?.away && <p className="mt-1.5 text-[12.5px] text-ink3">{brief.away}</p>}
        </div>

        {failed && !brief ? (
          <p className="px-1 text-danger" role="alert">
            The Brief could not be loaded.{" "}
            <button className="link !text-danger" onClick={load}>
              Try again
            </button>
          </p>
        ) : !brief ? (
          <SkeletonRows count={6} />
        ) : (
          <div className="grid grid-cols-1 gap-x-10 gap-y-10 lg:grid-cols-[minmax(0,1fr)_340px]">
            <div className="min-w-0">
              {askPersona && (
                <div className="mb-6">
                  <PersonaCard state={persona.state!} save={persona.save} onClose={putOff} />
                </div>
              )}

              {show("needs") && (
                <section aria-label="Decisions">
                  {heading("Decisions", count)}
                  {!decisions.length ? (
                    <div className="flex items-center gap-3.5 rounded-[14px] border border-line-soft px-4 py-4 text-ink2">
                      <span className="grid h-9 w-9 flex-none place-items-center rounded-full bg-ok-soft text-ok">
                        <Icon name="check" size={16} />
                      </span>
                      <span>
                        <span className="block font-medium text-ink">Nothing to decide</span>
                        <span className="block text-[13px] text-ink3">New mail that needs you shows up here, and on your phone if Telegram is connected.</span>
                      </span>
                    </div>
                  ) : (
                    <div className="grid grid-cols-[minmax(0,1fr)] gap-2.5">{decisions.map(card)}</div>
                  )}
                  {brief.more > 0 && (
                    <button className="link mt-3 px-1" onClick={() => setAll(true)}>
                      {brief.more} more
                    </button>
                  )}
                </section>
              )}

              {waiting.length > 0 && (
                <section aria-label="Waiting on others" className="mt-10">
                  {heading("Waiting on others", owed)}
                  <div className="overflow-hidden rounded-[14px] border border-line-soft">
                    {waiting.map((w) => {
                      const on = cursor === w;
                      return (
                        <div
                          key={w.key}
                          data-line={w.key}
                          aria-selected={on}
                          className={`flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line-soft px-4 py-2.5 last:border-0 ${on ? "bg-raised" : "hover:bg-hover"}`}
                          onClick={() => setCursorKey(w.key)}
                          onDoubleClick={() => open(w)}
                        >
                          <span className="min-w-0 flex-1">
                            <span className="flex items-baseline gap-2">
                              <span className="truncate text-[13.5px] font-medium text-ink">{w.who}</span>
                              <span className="flex-none text-[12px] tabular-nums text-ink3">{ago(w.sent_at)}</span>
                            </span>
                            <span className="block truncate text-[12.5px] text-ink2">{w.text}</span>
                          </span>
                          {answers(w, on)}
                        </div>
                      );
                    })}
                  </div>
                  {brief.waitingMore > 0 && (
                    <button className="link mt-3 px-1" onClick={() => setView("followups")}>
                      {brief.waitingMore} more in Follow-ups
                    </button>
                  )}
                </section>
              )}

              {brief.digests.map((d) => (
                <section key={d.id} className="mt-10">
                  <div className="flex items-baseline justify-between">
                    {heading(d.title, d.items.length)}
                    <button className="link" aria-expanded={shownDigest === d.id} onClick={() => setShownDigest(shownDigest === d.id ? null : d.id)}>
                      {shownDigest === d.id ? "Hide" : "Show"}
                    </button>
                  </div>
                  {shownDigest === d.id &&
                    d.items.map((m) => (
                      <button key={m.email_id} className="flex w-full items-baseline gap-3 rounded-[10px] px-3 py-2 text-left hover:bg-hover" onClick={() => setReading(m.email_id)}>
                        <span className="w-[140px] flex-none truncate text-[13px] font-medium text-ink">{m.who}</span>
                        <span className="min-w-0 flex-1 truncate text-[13px] text-ink2">{m.text}</span>
                        <time className="flex-none text-xs text-ink3">{shortWhen(m.at)}</time>
                      </button>
                    ))}
                </section>
              ))}

              {handled.length > 0 && (
                <p className="mt-10 flex flex-wrap items-baseline gap-x-3 px-1 text-[13px] text-ink3">
                  <span>Sorted without you since yesterday: {sorted}.</span>
                  <button className="link" onClick={() => setView("history")}>
                    See them
                  </button>
                </p>
              )}
            </div>

            {(show("calendar") || todos.length > 0) && (
              <aside className="min-w-0 lg:sticky lg:top-4 lg:self-start" aria-label="Today">
                {show("calendar") && (
                  <section>
                    {heading("Today")}
                    {day()}
                    {brief.changes.length > 0 && (
                      <div className="mt-3 grid gap-1">
                        {brief.changes.map((c) => (
                          <div key={c.id} className="flex items-center gap-2 rounded-[10px] px-1 py-1 text-[12.5px] text-ink2">
                            <Icon name="event" size={14} className="flex-none text-ink3" />
                            <button className="min-w-0 flex-1 truncate text-left" title={c.text} onClick={() => (c.email_id ? setReading(c.email_id) : setView("meetings"))}>
                              {c.text}
                            </button>
                            <button className="link flex-none" onClick={() => mail.undo(c.id).then(() => (addToast("info", "Undone"), refresh())).catch((e) => addToast("error", (e as Error).message))}>
                              Undo
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                )}
                {todos.length > 0 && (
                  <section className={show("calendar") ? "mt-8" : ""}>
                    {heading("To do", todos.length + (brief.todosMore ?? 0))}
                    <ul className="grid gap-0.5">
                      {todos.map((t) => {
                        const done = t.options.find((o) => o.label === "Done");
                        const overdue = !!t.due && t.due < today();
                        const due = !t.due ? "" : overdue ? "Overdue" : t.due === today() ? "Due today" : `Due ${new Date(`${t.due}T12:00:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}`;
                        return (
                          <li key={t.key} className="group flex items-start gap-2.5 rounded-[10px] px-1 py-1.5 hover:bg-hover">
                            <button aria-label={`Done: ${t.text}`} className="mt-[2px] grid h-[16px] w-[16px] flex-none place-items-center rounded-[4.5px] border border-ink4 bg-canvas text-transparent transition-colors duration-150 hover:border-ink hover:text-ink3" onClick={() => done && void answer(t, done)}>
                              <Icon name="check" size={11} />
                            </button>
                            <span className="min-w-0 flex-1">
                              <span className="block text-[13.5px] leading-snug text-ink">{t.text}</span>
                              {t.link && <TodoLink href={t.link} />}
                              <span className={`block text-[12px] ${overdue ? "text-wax-ink" : "text-ink3"}`}>{[due, t.who !== "Todo" ? t.who : "", alsoFrom(t)].filter(Boolean).join(", ")}</span>
                            </span>
                            <span className="flex flex-none gap-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100">
                              {t.options
                                .filter((o) => o.label !== "Done")
                                .map((o) => (
                                  <button key={o.pick} className="btn btn-plain btn-sm" onClick={() => void answer(t, o)}>
                                    {o.label}
                                  </button>
                                ))}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                    {(brief.todosMore ?? 0) > 0 && (
                      <button className="link mt-2 px-1 text-[12.5px]" onClick={() => setView("todos")}>
                        {brief.todosMore} more in Todos
                      </button>
                    )}
                  </section>
                )}
              </aside>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
