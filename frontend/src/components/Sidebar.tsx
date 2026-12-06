import { useEffect, useRef, useState } from "react";
import Icon from "@/components/Icon";
import Logo from "@/components/Logo";
import { Countdown } from "@/components/ui";
import { createClient } from "@/lib/db";
import { appearanceOf } from "@/lib/appearance";
import { api } from "@/lib/outcomes";
import { useApp } from "./AppShell";

// Levels, in the order of how much Tabellar does on its own.
export type Level = "observe" | "suggest" | "assist" | "autopilot";
export const LEVELS: { id: Level; label: string; text: string }[] = [
  { id: "observe", label: "Observe", text: "Sorts only" },
  { id: "suggest", label: "Suggest", text: "Asks first" },
  { id: "assist", label: "Assist", text: "Drafts, todos, meetings on its own" },
  { id: "autopilot", label: "Autopilot", text: "Also sends replies" },
];

// Turning Autopilot on is the one change that lets Tabellar send mail, so it
// is confirmed first.
export function confirmLevel(level: string): boolean {
  if (level !== "autopilot") return true;
  return window.confirm(
    "Turn on Autopilot?\n\nReplies go only to the person who wrote, inside the thread. " +
      "Each one waits first so you can cancel it, and there is a daily limit. Pause stops everything.",
  );
}

// The four levels as one compact control: a line each, the current one ticked.
// Used in the sidebar's menu and in Settings.
export function LevelControl({ value, onChange }: { value: string; onChange: (level: Level) => void }) {
  return (
    <div role="radiogroup" aria-label="Level">
      {LEVELS.map((l) => (
        <button
          key={l.id}
          type="button"
          role="radio"
          aria-checked={l.id === value}
          className="grid h-item w-full grid-cols-[13px_68px_minmax(0,1fr)] items-center gap-x-2 rounded-md px-2 text-left hover:bg-sel"
          onClick={() => l.id !== value && confirmLevel(l.id) && onChange(l.id)}
        >
          <Icon name="check" size={13} className={l.id === value ? "text-ink" : "invisible"} />
          <b className={l.id === value ? "font-medium text-ink" : "font-normal text-ink"}>{l.label}</b>
          <span className="truncate text-ink3">{l.text}</span>
        </button>
      ))}
    </div>
  );
}

// Whether version a is newer than b, by its numbers.
export const newer = (a: string, b: string) => {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
};

// A newer release this copy can update to, asked of the server now and every
// six hours; the server asks GitHub at most once an hour.
function useNewRelease(): string | null {
  const [out, setOut] = useState<string | null>(null);
  useEffect(() => {
    const ask = () =>
      api("/update")
        .then((v: { version: string; latest: string | null; cannot: string | null }) => setOut(!v.cannot && v.latest && newer(v.latest, v.version) ? v.latest : null))
        .catch(() => {});
    ask();
    const timer = setInterval(ask, 6 * 3600_000);
    return () => clearInterval(timer);
  }, []);
  return out;
}

function NavItem({ id, icon, label, count, need, on: forced }: { id: string; icon: string; label: string; count?: number; need?: boolean; on?: boolean }) {
  const { view, setView, setSidebarOpen } = useApp();
  const on = forced ?? view === id;
  return (
    <button
      aria-current={on ? "page" : undefined}
      onClick={() => {
        setView(id);
        setSidebarOpen(false);
      }}
      className={`flex h-item w-full items-center gap-2.5 rounded-[8px] px-2.5 text-left transition-colors duration-150 ${on ? "bg-tray-sel font-medium text-ink shadow-control" : "text-ink2 hover:bg-ink/5"}`}
    >
      <Icon name={icon} size={16} className={on ? "text-wax-ink" : "text-ink3"} />
      <span className="flex-1 truncate">{label}</span>
      {count ? <span className={`text-xs ${need ? "count-need" : "text-ink3"}`}>{count.toLocaleString()}</span> : null}
    </button>
  );
}

// The level, with pause and Settings beside it, on one line. A line under it only when something is
// wrong: a mailbox or the model does not answer, or a sign-in is over.
function Engine() {
  const { user, profile, updateProfile, mail, addToast, view, setView, setViewCache, setSidebarOpen } = useApp();
  const onSettings = view === "settings" || view === "history" || view === "relationships";
  const supabase = createClient();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const level = mail.engine?.level ?? (profile.autonomy_level as string) ?? "observe";
  const paused = mail.engine?.paused ?? !!profile.engine_paused;
  const e = mail.engine;
  const release = useNewRelease();
  const settings = (tab: string) => () => {
    setViewCache("settings:tab", tab);
    setView("settings");
  };
  const problem: { text: string; why?: string | null; go?: () => void } | null = e?.down
    ? { text: "Tabellar is not running" }
    : e?.signIn
      ? { text: "Sign in again", why: e.signIn, go: settings("accounts") }
      : e?.mailError
        ? { text: "Can't reach your mail", why: e.mailError }
        : e?.lastError
          ? { text: "Last check failed", why: e.lastError }
          : e?.modelError
            ? { text: "The model is not answering", why: e.modelError, go: settings("models") }
            : null;

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const save = async (patch: { autonomy_level?: string; engine_paused?: boolean }) => {
    const { error } = await supabase.from("profiles").update(patch).eq("id", user.id);
    if (error) return addToast("error", "Could not save that. Try again.");
    updateProfile(patch);
    mail.refreshEngine();
  };

  return (
    <div ref={ref} className="relative grid grid-cols-[1fr_auto_auto] items-center gap-x-0.5 pl-2 pr-1">
      <button className="flex h-item items-center gap-2 justify-self-start rounded-md pr-1 font-medium" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="grid w-4 place-items-center">
          <i className="h-[7px] w-[7px] rounded-full" style={{ background: paused && !e?.down ? "var(--warn)" : problem ? "var(--danger)" : "var(--run)" }} />
        </span>
        {paused ? "Paused" : LEVELS.find((l) => l.id === level)?.label}
        <Icon name="expand_more" size={12} className="text-ink3" />
      </button>
      <button className="iconbtn" title={paused ? "Resume" : "Pause"} aria-label={paused ? "Resume" : "Pause"} onClick={() => save({ engine_paused: !paused })}>
        <Icon name={paused ? "play_arrow" : "pause"} size={16} />
      </button>
      <button
        className={`iconbtn ${onSettings ? "bg-tray-sel text-wax-ink shadow-control" : ""}`}
        title="Settings (,)"
        aria-label="Settings"
        aria-current={onSettings ? "page" : undefined}
        onClick={() => {
          setView("settings");
          setSidebarOpen(false);
        }}
      >
        <Icon name="settings" size={16} />
      </button>
      {problem &&
        (problem.go ? (
          <button className="col-span-3 truncate pb-1 pl-6 text-left text-xs text-danger underline decoration-danger/40 underline-offset-2 hover:decoration-danger" title={problem.why ?? undefined} onClick={problem.go}>
            {problem.text}
          </button>
        ) : (
          <small className="col-span-3 truncate pb-1 pl-6 text-xs text-danger" title={problem.why ?? undefined}>
            {problem.text}
          </small>
        ))}
      {!problem && release && (
        <button className="col-span-3 truncate pb-1 pl-6 text-left text-xs text-ink2 underline decoration-ink3/40 underline-offset-2 hover:decoration-ink2" onClick={settings("general")}>
          Tabellar {release} is out
        </button>
      )}
      {open && (
        <div className="pop absolute bottom-full left-0 mb-1 w-[336px]" role="menu">
          <LevelControl
            value={level}
            onChange={(l) => {
              setOpen(false);
              save({ autonomy_level: l });
            }}
          />
        </div>
      )}
    </div>
  );
}

// With several accounts: which one the mail lists show, or all of them merged.
function AccountSwitch() {
  const { accounts } = useApp();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  if (accounts.list.length < 2) return null;
  const current = accounts.byId.get(accounts.only);
  const choose = (id: string) => {
    accounts.setOnly(id);
    setOpen(false);
  };
  return (
    <div ref={ref} className="relative mx-2 mb-3 mt-0.5">
      <button
        className="flex h-item w-full items-center gap-2 rounded-[8px] px-2 text-left text-ink2 transition-colors duration-150 hover:bg-ink/5"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Account"
        onClick={() => setOpen(!open)}
      >
        <span className="grid w-4 flex-none place-items-center">{current ? <span className="mark">{accounts.mark(current.id)}</span> : <Icon name="email" size={16} className="text-ink3" />}</span>
        <span className="flex-1 truncate">{current ? current.address : "All accounts"}</span>
        <Icon name="expand_more" size={12} className="text-ink3" />
      </button>
      {open && (
        <div className="pop absolute left-0 top-full z-50 mt-1 w-max min-w-full max-w-[320px]" role="menu">
          <button role="menuitemradio" aria-checked={!current} className="pop-item" onClick={() => choose("")}>
            <Icon name="check" size={13} className={!current ? "text-ink" : "invisible"} />
            All accounts
          </button>
          {accounts.list.map((a) => (
            <button key={a.id} role="menuitemradio" aria-checked={current?.id === a.id} className="pop-item" onClick={() => choose(a.id)}>
              <Icon name="check" size={13} className={current?.id === a.id ? "text-ink" : "invisible"} />
              <span className="mark">{accounts.mark(a.id)}</span>
              <span className="min-w-0 flex-1 truncate">{a.address}</span>
              {a.paused && <span className="text-xs text-ink3">Paused</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// Replies Autopilot is about to send, each with its countdown and a way to stop it.
function GoingOut() {
  const { mail, setView } = useApp();
  if (!mail.outgoing.length) return null;
  return (
    <div className="mx-2 border-t border-line px-2 pb-1.5 pt-2.5">
      <button className="label mb-1 block hover:text-ink" onClick={() => setView("replies")}>
        Going out
      </button>
      {mail.outgoing.slice(0, 3).map((o) => (
        <div key={o.id} className="grid grid-cols-[1fr_auto] gap-x-2 gap-y-px py-1">
          <b className="truncate font-medium">{o.to}</b>
          <Countdown until={o.sendAt} className="font-semibold text-wax-ink" />
          <small className="truncate text-xs text-ink3">{o.subject}</small>
          {o.actionId && (
            <button className="link" onClick={() => mail.undo(o.actionId!).catch(() => {})}>
              Cancel
            </button>
          )}
        </div>
      ))}
      {mail.outgoing.length > 3 && (
        <button className="link mt-0.5" onClick={() => setView("replies")}>
          {mail.outgoing.length - 3} more
        </button>
      )}
    </div>
  );
}

// The views in the sidebar, in their three groups. Settings, Appearance can
// hide any but the Inbox; a hidden view still shows while it is open. A new
// user starts without the last group (HIDDEN in server/accounts.ts).
type Item = { id: string; icon: string; label: string; count?: "need" | "replies" | "todos" | "meetings" | "followups" };
export const NAV: Item[][] = [
  [
    { id: "briefing", icon: "description", label: "Brief" },
    { id: "inbox", icon: "inbox", label: "Inbox", count: "need" },
    { id: "ask", icon: "chat_bubble", label: "Ask" },
    { id: "automations", icon: "bolt", label: "Automations" },
  ],
  [
    { id: "replies", icon: "reply", label: "Replies", count: "replies" },
    { id: "todos", icon: "checklist", label: "Todos", count: "todos" },
    { id: "meetings", icon: "event", label: "Meetings", count: "meetings" },
    { id: "followups", icon: "schedule_send", label: "Follow-ups", count: "followups" },
  ],
  [
    { id: "sent", icon: "send", label: "Sent" },
    { id: "scheduled", icon: "schedule", label: "Scheduled" },
    { id: "files", icon: "attach_file", label: "Files" },
    { id: "labels", icon: "label", label: "Labels" },
    { id: "newsletters", icon: "newspaper", label: "Newsletters" },
  ],
];

export default function Sidebar() {
  const { view, profile, sidebarOpen, setSidebarOpen, openCompose, mail } = useApp();
  const { hidden } = appearanceOf(profile);
  const groups = NAV.map((g) => g.filter((i) => i.id === "inbox" || i.id === view || !hidden.includes(i.id))).filter((g) => g.length);

  return (
    <>
      {sidebarOpen && <div className="fixed inset-0 z-40 bg-scrim lg:hidden" onClick={() => setSidebarOpen(false)} />}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-[232px] flex-none flex-col bg-tray transition-transform duration-200 ease-out lg:static lg:translate-x-0 ${sidebarOpen ? "translate-x-0" : "-translate-x-full"}`}
      >
        <div className="flex h-[68px] flex-none items-center pl-5 pr-3">
          <Logo size={25} className="flex-1" />
          <button className="grid h-8 w-8 flex-none place-items-center rounded-lg bg-tray-sel text-ink shadow-control transition-colors duration-150 hover:bg-hover" title="New message (C)" aria-label="New message" onClick={() => openCompose()}>
            <Icon name="compose" size={16} />
          </button>
        </div>
        {/* Above the scrolling part, which would clip its menu. */}
        <AccountSwitch />
        <nav className="flex flex-1 flex-col gap-4 overflow-y-auto px-2.5 pb-2 pt-1">
          {groups.map((g) => (
            <div key={g[0].id}>
              {g.map((i) => (
                <NavItem key={i.id} id={i.id} icon={i.icon} label={i.label} count={i.count && mail.counts[i.count]} need={i.id === "inbox"} />
              ))}
            </div>
          ))}
        </nav>
        <GoingOut />
        <div className="mx-2.5 border-t border-line py-2">
          <Engine />
        </div>
      </aside>
    </>
  );
}
