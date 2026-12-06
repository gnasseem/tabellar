
import {
  useState,
  createContext,
  useContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";
import Icon from "@/components/Icon";
import Sidebar from "./Sidebar";
import ComposeModal, { type ComposeHandle } from "./ComposeModal";
import { ToastContainer, type ToastItem } from "./Toast";
import ShortcutsHelp from "./ShortcutsHelp";
import { GO_TO_VIEWS, isTypingTarget } from "@/lib/shortcuts";
import type { User } from "@/lib/db";
import { createClient } from "@/lib/db";
import { desktop, host } from "@/lib/host";
import { toClipboard } from "./Quick";
import { useLiveUpdates, type LiveChangeCounters } from "@/lib/useLiveUpdates";
import { useOverview, type Overview } from "@/lib/outcomes";
import { useAccounts, type Accounts } from "@/lib/accounts";
import { appearanceOf, applyAppearance, useTheme, type ThemeChoice } from "@/lib/appearance";
import {
  stepAgent as apiStepAgent,
  answerAgent as apiAnswerAgent,
  answerAgentBatch as apiAnswerAgentBatch,
  executeAgent as apiExecuteAgent,
  cancelAgent as apiCancelAgent,
  fetchSession as apiFetchSession,
  fetchTurns as apiFetchTurns,
  subscribeAgent,
  normalizeAgentSessionError,
} from "@/lib/agentClient";
import type {
  AgentSessionState,
  AgentAnswer,
  AgentBatchAnswer,
  AgentAction,
  AgentTurnRow,
} from "@/lib/agentTypes";

type Profile = {
  id: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
  theme: ThemeChoice;
  appearance?: unknown;
  brief?: unknown;
  working_hours?: Record<string, unknown> | null;
  calendar_send_invites?: boolean | null;
  autonomy_level?: string | null;
  engine_paused?: boolean | null;
  autopilot_delay_min?: number | null;
  autopilot_daily_cap?: number | null;
  autopilot_known_only?: boolean | null;
  notification_level?: string | null;
  notification_preview?: boolean | null;
  copy_codes?: boolean | null;
  notification_quiet?: boolean | null;
  notify_meetings?: boolean | null;
  mailbox_drafts?: boolean | null;
  read_handled?: boolean | null;
  menu_bar?: boolean | null;
  keep_awake?: boolean | null;
};

const UNDO_MS = 10 * 60_000;

// In-memory view data cache for instant view switching
type ViewCacheEntry = { data: any; timestamp: number };

export type AppContextType = {
  user: User;
  profile: Profile;
  updateProfile: (patch: Partial<Profile>) => void;
  view: string;
  setView: (v: string) => void;
  sidebarOpen: boolean;
  setSidebarOpen: (v: boolean) => void;
  theme: "light" | "dark";
  openCompose: (replyTo?: any, draft?: any) => void;
  addToast: (
    type: ToastItem["type"],
    message: string,
    options?: { action?: ToastItem["action"]; duration?: number; code?: string },
  ) => void;
  // Keep a change Z can take back, for ten minutes. A toast with Undo does it itself.
  pushUndo: (label: string, undo: () => unknown) => void;
  // Global search
  search: string;
  setSearch: (v: string) => void;
  // Global sync (used by InboxView for initial fetch overlay)
  // Inbox filter/sort (shared between TopBar and InboxView)
  inboxFilters: Set<string>;
  setInboxFilters: (v: Set<string>) => void;
  inboxSort: "newest" | "smart";
  setInboxSort: (v: "newest" | "smart") => void;
  inboxCustomCategories: string[];
  setInboxCustomCategories: (v: string[]) => void;
  inboxCustomTags: { slug: string; displayName: string; color: string }[];
  setInboxCustomTags: (
    v: { slug: string; displayName: string; color: string }[],
  ) => void;
  // Draft change notifications
  draftVersion: number;
  notifyDraftChange: () => void;
  // Sent email notifications
  pendingSentEmail: {
    id: string;
    to: string;
    subject: string;
    body_html: string;
    date: string;
  } | null;
  notifySent: (email: {
    to: string;
    subject: string;
    body_html: string;
  }) => void;
  // View data cache
  getViewCache: (key: string) => any | null;
  setViewCache: (key: string, data: any) => void;
  invalidateViewCache: (...keys: string[]) => void;
  // Live update change counters (per-table)
  liveChanges: LiveChangeCounters;
  // What Tabellar made of the mail: outcomes per email, counts, outgoing replies, engine state
  mail: Overview;
  // The connected accounts, their From addresses, and the sidebar's account switch
  accounts: Accounts;
  // Solve-Everything agent session (survives navigation)
  agentSession: AgentSessionState | null;
  agentTurns: AgentTurnRow[];
  /** Follows the cleanup plan Ask started: its state, turns and updates. */
  adoptSolveAgent: (sessionId: string) => Promise<void>;
  answerSolveAgent: (answer: AgentAnswer) => Promise<void>;
  answerSolveAgentBatch: (batch: AgentBatchAnswer) => Promise<void>;
  executeSolveAgent: (
    approved: AgentAction[],
  ) => Promise<
    Record<
      string,
      { status: "success" | "error"; info?: string; error?: string }
    >
  >;
  cancelSolveAgent: () => Promise<void>;
  /** True while a cancel request is in flight (direct DB update or API fallback). */
  solveAgentCancelInFlight: boolean;
  resetSolveAgent: () => void;
};

export const AppContext = createContext<AppContextType | null>(null);
export const useApp = () => useContext(AppContext)!;

export default function AppShell({
  user,
  profile,
  children,
}: {
  user: User;
  profile: Profile;
  children: React.ReactNode;
}) {
  const [profileState, setProfileState] = useState<Profile>(profile);
  const updateProfile = useCallback((patch: Partial<Profile>) => {
    setProfileState((prev) => ({ ...prev, ...patch }));
  }, []);
  // The window opens on the Brief, or on the Inbox for someone who hid it. Any
  // other view is kept in the address (#todos), so a reload stays where it was.
  const home = appearanceOf(profileState).hidden.includes("briefing") ? "inbox" : "briefing";
  const homeRef = useRef(home);
  homeRef.current = home;
  const [viewRaw, setViewRaw] = useState(() => window.location.hash.slice(1) || home);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const theme = useTheme(profileState.theme);
  const appearance = JSON.stringify(profileState.appearance ?? null);
  useLayoutEffect(() => applyAppearance(appearanceOf(profileState)), [appearance]);
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeReplyTo, setComposeReplyTo] = useState<any>(null);
  const [composeDraft, setComposeDraft] = useState<any>(null);
  const [composeMinimized, setComposeMinimized] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [search, setSearch] = useState("");
  const setView = useCallback((v: string) => {
    setViewRaw(v);
    setSearch("");
    window.history.pushState(null, "", v === homeRef.current ? window.location.pathname : `#${v}`);
  }, []);
  const view = viewRaw;
  useEffect(() => {
    const follow = () => setViewRaw(window.location.hash.slice(1) || homeRef.current);
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);
  const [inboxFilters, setInboxFilters] = useState<Set<string>>(new Set());
  const [inboxSort, setInboxSort] = useState<"newest" | "smart">(() => {
    if (typeof window === "undefined") return "newest";
    const saved = localStorage.getItem("tabellar_inbox_sort");
    return saved === "smart" ? "smart" : "newest";
  });
  const [inboxCustomCategories, setInboxCustomCategories] = useState<string[]>(
    [],
  );
  const [inboxCustomTags, setInboxCustomTags] = useState<
    { slug: string; displayName: string; color: string }[]
  >([]);
  const [draftVersion, setDraftVersion] = useState(0);
  const notifyDraftChange = useCallback(
    () => setDraftVersion((v) => v + 1),
    [],
  );
  const viewRef = useRef(viewRaw);
  useEffect(() => {
    viewRef.current = viewRaw;
  }, [viewRaw]);
  useEffect(() => {
    localStorage.setItem("tabellar_inbox_sort", inboxSort);
  }, [inboxSort]);

  const [pendingSentEmail, setPendingSentEmail] = useState<{
    id: string;
    to: string;
    subject: string;
    body_html: string;
    date: string;
  } | null>(null);
  const notifySent = useCallback(
    (email: { to: string; subject: string; body_html: string }) => {
      setPendingSentEmail({
        id: `pending-${Date.now()}`,
        date: new Date().toISOString(),
        ...email,
      });
    },
    [],
  );
  // Stable ref so useLiveUpdates can call addToast without a stale closure
  const addToastRef = useRef<
    | ((
        type: ToastItem["type"],
        msg: string,
        options?: { action?: ToastItem["action"]; duration?: number; code?: string },
      ) => void)
    | null
  >(null);
  const profileRef = useRef(profileState);
  profileRef.current = profileState;

  // A one-time code came in. A Tabellar on this Mac has put it on the
  // clipboard already (server/codes.ts); one elsewhere leaves it to the window.
  const onCode = useCallback((code: string) => {
    const toast = addToastRef.current;
    if (!toast) return;
    const copied = () => toast("copied", "copied to your clipboard", { code });
    const offer = () => toast("info", `Code ${code}`, { duration: 15_000, action: { label: "Copy", onClick: () => toClipboard(code).then(copied, () => {}) } });
    if (profileRef.current?.copy_codes === false) return offer();
    if (desktop() && !host.headless && !host.hosted) return copied();
    toClipboard(code).then(copied, offer);
  }, []);

  // View data cache (in-memory, survives view switches but not page reloads)
  const viewCacheRef = useRef<Record<string, ViewCacheEntry>>({});
  const getViewCache = useCallback((key: string) => {
    const entry = viewCacheRef.current[key];
    if (!entry) return null;
    // Cache valid for 5 minutes
    if (Date.now() - entry.timestamp > 5 * 60 * 1000) {
      delete viewCacheRef.current[key];
      return null;
    }
    return entry.data;
  }, []);
  const setViewCache = useCallback((key: string, data: any) => {
    viewCacheRef.current[key] = { data, timestamp: Date.now() };
  }, []);
  const invalidateViewCache = useCallback((...keys: string[]) => {
    for (const key of keys) delete viewCacheRef.current[key];
  }, []);

  // Centralized live updates (realtime + background sync + visibility refresh)
  const { changeCounters: liveChanges } = useLiveUpdates(user.id, onCode);

  // Background prefetch of common view data after initial load
  const prefetchDone = useRef(false);
  useEffect(() => {
    if (prefetchDone.current) return;
    prefetchDone.current = true;
    const supabase = createClient();
    const timer = setTimeout(async () => {
      try {
        const [todosRes, meetingsRes] = await Promise.all([
          supabase
            .from("todos")
            .select("*")
            .eq("user_id", user.id)
            .order("created_at", { ascending: false })
            .limit(50),
          supabase
            .from("meetings")
            .select("*")
            .eq("user_id", user.id)
            .gte("start_time", new Date().toISOString())
            .order("start_time", { ascending: true })
            .limit(50),
        ]);
        if (todosRes.data)
          viewCacheRef.current["todos"] = {
            data: todosRes.data,
            timestamp: Date.now(),
          };
        if (meetingsRes.data)
          viewCacheRef.current["meetings_upcoming"] = {
            data: meetingsRes.data,
            timestamp: Date.now(),
          };
      } catch {
        // Non-blocking prefetch
      }
    }, 2000);
    return () => clearTimeout(timer);
  }, [user.id]);

  // Memoised: it goes into the context value and into the global shortcut
  // effect's dependencies, both of which would otherwise churn every render.
  const composeRef = useRef<ComposeHandle>(null);
  const [composeKey, setComposeKey] = useState(0);
  const composeKeyRef = useRef(0);
  composeKeyRef.current = composeKey;
  const openCompose = useCallback((replyTo?: any, draft?: any) => {
    // A message being written is kept as a draft before another takes its place.
    composeRef.current?.keep();
    setComposeKey((k) => k + 1);
    setComposeReplyTo(replyTo || null);
    setComposeDraft(draft || null);
    setComposeOpen(true);
    setComposeMinimized(false);
  }, []);

  // What Z takes back: every change of the last ten minutes, newest last. A
  // toast that offers Undo (or Cancel, while it lasts) is one of them.
  const undos = useRef<{ id: string; label: string; run: () => unknown; until: number }[]>([]);
  const toastCount = useRef(0);
  const keepUndo = useCallback((id: string, label: string, run: () => unknown, ms: number) => {
    undos.current = [...undos.current.filter((u) => u.until > Date.now()), { id, label, run, until: Date.now() + ms }].slice(-50);
  }, []);
  const pushUndo = useCallback((label: string, run: () => unknown) => keepUndo(Math.random().toString(36).slice(2), label, run, UNDO_MS), [keepUndo]);

  const addToast = useCallback(
    (
      type: ToastItem["type"],
      message: string,
      options?: { action?: ToastItem["action"]; duration?: number; code?: string },
    ) => {
      const id = Math.random().toString(36).slice(2);
      toastCount.current++;
      let action = options?.action;
      if (action && (action.label === "Undo" || action.label === "Cancel")) {
        const run = action.onClick;
        // With a duration of its own the offer ends with the toast (a send's 15 seconds).
        keepUndo(id, message, run, options?.duration ?? UNDO_MS);
        action = { label: action.label, onClick: () => ((undos.current = undos.current.filter((u) => u.id !== id)), run()) };
      }
      setToasts((prev) => [...prev, { id, type, message, action, duration: options?.duration, code: options?.code }]);
    },
    [keepUndo],
  );
  const reportError = useCallback((m: string) => addToast("error", m), [addToast]);
  const mail = useOverview(user.id, liveChanges, reportError, pushUndo);
  const mailRef = useRef(mail);
  mailRef.current = mail;

  // Z: the user's own last change; with none left, the last thing Tabellar did
  // on its own is offered, and Z again takes that back.
  const offered = useRef(new Set<string>());
  const undoLast = useCallback(async () => {
    undos.current = undos.current.filter((u) => u.until > Date.now());
    const u = undos.current.pop();
    if (u) {
      // Its own toast goes, and the ones that only said something.
      setToasts((prev) => prev.filter((t) => t.id !== u.id && (t.action || t.type === "error")));
      const before = toastCount.current;
      try {
        await u.run();
        if (toastCount.current === before) addToast("info", `Undone: ${u.label.replace(/^By Tabellar, [^:]+: /, "")}`);
      } catch (e) {
        addToast("error", `Could not undo that: ${(e as Error).message}`);
      }
      return;
    }
    const { data } = await createClient()
      .from("action_log")
      .select("id, kind, summary, detail, created_at")
      .eq("user_id", user.id)
      .eq("source", "engine")
      .eq("status", "done")
      .in("kind", ["draft", "todo", "meeting", "send"])
      .gte("created_at", new Date(Date.now() - UNDO_MS).toISOString())
      .order("created_at", { ascending: false })
      .limit(20);
    const row = ((data || []) as any[]).find((r) => !offered.current.has(r.id) && !r.detail?.sentAt);
    if (!row) return addToast("info", "Nothing to undo in the last ten minutes");
    offered.current.add(row.id);
    const ago = Math.round((Date.now() - new Date(row.created_at).getTime()) / 60_000);
    addToast("info", `By Tabellar, ${ago < 1 ? "just now" : `${ago} min ago`}: ${row.summary}`, { duration: 8000, action: { label: "Undo", onClick: () => mailRef.current.undo(row.id) } });
  }, [addToast, user.id]);
  const accounts = useAccounts();
  addToastRef.current = addToast;

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // ── Solve-Everything agent state ───────────────────────────────────────
  const AGENT_SESSION_KEY = `tabellar_agent_session_${user.id}`;
  const [agentSession, setAgentSession] = useState<AgentSessionState | null>(
    null,
  );
  const [agentTurns, setAgentTurns] = useState<AgentTurnRow[]>([]);
  const agentRef = useRef(agentSession);
  agentRef.current = agentSession;
  const [solveAgentCancelInFlight, setSolveAgentCancelInFlight] =
    useState(false);
  const agentUnsubRef = useRef<(() => void) | null>(null);
  const lastStatusRef = useRef<string | null>(null);

  const loadAgentTurns = useCallback(async (sessionId: string) => {
    const supabase = createClient();
    const rows = await apiFetchTurns(supabase, sessionId);
    setAgentTurns(rows);
  }, []);

  const attachAgentRealtime = useCallback(
    (sessionId: string) => {
      agentUnsubRef.current?.();
      const supabase = createClient();
      agentUnsubRef.current = subscribeAgent(supabase, sessionId, {
        onSession: (s) => {
          setAgentSession((prev) => (prev ? { ...prev, ...s } : s));
          // Away from Ask, say when the plan needs the user.
          const prev = lastStatusRef.current;
          if (s.status !== prev) {
            lastStatusRef.current = s.status;
            if (viewRef.current !== "ask" && (s.status === "asking" || s.status === "ready")) {
              addToast("info", s.status === "asking" ? "The plan has a question" : "The plan is ready", { action: { label: "Open Ask", onClick: () => setView("ask") } });
            }
          }
        },
        onTurn: (t) =>
          setAgentTurns((prev) => {
            if (prev.find((p) => p.id === t.id)) return prev;
            return [...prev, t].sort((a, b) => a.idx - b.idx);
          }),
      });
    },
    [addToast, setView],
  );

  // Restore session from sessionStorage on mount.
  useEffect(() => {
    const stored = (() => {
      try {
        const raw = sessionStorage.getItem(AGENT_SESSION_KEY);
        return raw ? (JSON.parse(raw) as { id: string }) : null;
      } catch {
        return null;
      }
    })();
    if (!stored?.id) return;
    const sid = stored.id;
    const looksLikeUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sid);
    if (!looksLikeUuid || sid === "__starting__") {
      try {
        sessionStorage.removeItem(AGENT_SESSION_KEY);
      } catch {}
      return;
    }
    const supabase = createClient();
    (async () => {
      const session = await apiFetchSession(supabase, stored.id);
      if (!session) {
        sessionStorage.removeItem(AGENT_SESSION_KEY);
        return;
      }
      setAgentSession(session);
      await loadAgentTurns(stored.id);
      if (
        ["planning", "asking", "executing", "ready"].includes(session.status)
      ) {
        attachAgentRealtime(stored.id);
      }
      // If the session was left in "planning" (e.g. the server stopped before
      // completing), kick the orchestrator so it resumes instead of staying stuck.
      if (session.status === "planning") {
        apiStepAgent(supabase, stored.id).catch(() => {});
      }
    })();
    return () => {
      agentUnsubRef.current?.();
      agentUnsubRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [AGENT_SESSION_KEY]);

  // Persist session id whenever it changes.
  useEffect(() => {
    if (!agentSession) {
      try {
        sessionStorage.removeItem(AGENT_SESSION_KEY);
      } catch {}
      return;
    }
    if (agentSession.id === "__starting__") {
      return;
    }
    try {
      sessionStorage.setItem(
        AGENT_SESSION_KEY,
        JSON.stringify({ id: agentSession.id }),
      );
    } catch {}
  }, [agentSession?.id, agentSession, AGENT_SESSION_KEY]);

  const adoptSolveAgent = useCallback(
    async (sessionId: string) => {
      if (agentRef.current?.id === sessionId) return;
      const supabase = createClient();
      const session = await apiFetchSession(supabase, sessionId);
      if (!session) return;
      lastStatusRef.current = session.status;
      setAgentSession(session);
      await loadAgentTurns(sessionId);
      if (["planning", "asking", "executing", "ready"].includes(session.status)) attachAgentRealtime(sessionId);
    },
    [attachAgentRealtime, loadAgentTurns],
  );

  const answerSolveAgent = useCallback(
    async (answer: AgentAnswer) => {
      if (!agentSession) return;
      const supabase = createClient();
      try {
        setAgentSession((s) =>
          s
            ? {
                ...s,
                pending_question: null,
                pending_questions: [],
                status: "planning",
              }
            : s,
        );
        const result = await apiAnswerAgent(supabase, agentSession.id, answer);
        const full = await apiFetchSession(supabase, agentSession.id);
        if (full) setAgentSession(full);
        await loadAgentTurns(agentSession.id);
        void result;
      } catch (err) {
        addToast("error", `The answer was not sent: ${(err as Error).message}`);
      }
    },
    [agentSession, addToast, loadAgentTurns],
  );

  const answerSolveAgentBatch = useCallback(
    async (batch: AgentBatchAnswer) => {
      if (!agentSession) return;
      const supabase = createClient();
      try {
        setAgentSession((s) =>
          s
            ? {
                ...s,
                pending_question: null,
                pending_questions: [],
                status: "planning",
              }
            : s,
        );
        const result = await apiAnswerAgentBatch(
          supabase,
          agentSession.id,
          batch,
        );
        const full = await apiFetchSession(supabase, agentSession.id);
        if (full) setAgentSession(full);
        await loadAgentTurns(agentSession.id);
        void result;
      } catch (err) {
        addToast("error", `The answers were not sent: ${(err as Error).message}`);
      }
    },
    [agentSession, addToast, loadAgentTurns],
  );

  const executeSolveAgent = useCallback(
    async (approved: AgentAction[]) => {
      if (!agentSession) return {};
      const supabase = createClient();
      setAgentSession((s) => (s ? { ...s, status: "executing" } : s));
      try {
        const { results } = await apiExecuteAgent(
          supabase,
          agentSession.id,
          approved,
        );
        const full = await apiFetchSession(supabase, agentSession.id);
        if (full) setAgentSession(full);
        const ok = Object.values(results).filter(
          (r) => r.status === "success",
        ).length;
        const bad = Object.values(results).filter(
          (r) => r.status === "error",
        ).length;
        addToast(bad ? "error" : "success", bad ? `${ok} done, ${bad} failed` : `${ok} done`);
        return results;
      } catch (err) {
        addToast("error", `The plan did not run: ${(err as Error).message}`);
        return {} as Record<
          string,
          { status: "success" | "error"; info?: string; error?: string }
        >;
      }
    },
    [agentSession, addToast],
  );

  const cancelSolveAgent = useCallback(async () => {
    if (!agentSession) return;
    // Placeholder session (optimistic open before the backend has created the
    // real session). Just nuke local state.
    if (agentSession.id === "__starting__") {
      agentUnsubRef.current?.();
      agentUnsubRef.current = null;
      setAgentSession(null);
      setAgentTurns([]);
      addToast("info", "Cancelled");
      return;
    }
    setSolveAgentCancelInFlight(true);
    agentUnsubRef.current?.();
    agentUnsubRef.current = null;
    const supabase = createClient();
    const sid = agentSession.id;
    try {
      const { data: updated, error } = await supabase
        .from("agent_sessions")
        .update({
          status: "cancelled",
          pending_question: null,
          pending_questions: [],
        })
        .eq("id", sid)
        .eq("user_id", user.id)
        .select(
          "id, status, draft_actions, pending_question, pending_questions, plan, results, summary, error, updated_at, briefing_at, parent_id, bucket",
        )
        .maybeSingle();

      if (error) throw error;

      if (updated) {
        setAgentSession({
          ...(updated as unknown as AgentSessionState),
          error: normalizeAgentSessionError(
            (updated as { error?: unknown }).error,
          ) as string | null | undefined,
        });
      } else {
        await apiCancelAgent(supabase, sid);
        const full = await apiFetchSession(supabase, sid);
        if (full) setAgentSession(full);
        else
          setAgentSession((prev) =>
            prev ? { ...prev, status: "cancelled" } : prev,
          );
      }

      addToast("info", "Plan cancelled");
    } catch {
      try {
        await apiCancelAgent(supabase, sid);
        const full = await apiFetchSession(supabase, sid);
        if (full) setAgentSession(full);
        else
          setAgentSession((prev) =>
            prev ? { ...prev, status: "cancelled" } : prev,
          );
        addToast("info", "Plan cancelled");
      } catch {
        addToast("error", "Could not cancel plan");
      }
    } finally {
      setSolveAgentCancelInFlight(false);
    }
  }, [agentSession, addToast, user.id]);

  const resetSolveAgent = useCallback(() => {
    agentUnsubRef.current?.();
    agentUnsubRef.current = null;
    setAgentSession(null);
    setAgentTurns([]);
    try {
      sessionStorage.removeItem(AGENT_SESSION_KEY);
    } catch {}
  }, [AGENT_SESSION_KEY]);


  // ── Global keyboard shortcuts ────────────────────────────────────────────
  // View-scoped shortcuts (j/k and the like) stay in their own views; this
  // layer owns navigation and the actions that make sense from anywhere.
  const [showShortcutsHelp, setShowShortcutsHelp] = useState(false);
  const goToPending = useRef(false);
  const goToTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // Never steal a key from a text field, and never from a modifier combo,
      // which belongs to the browser or the OS.
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target)) {
        // Escape should still get you out of the search box.
        if (e.key === "Escape" && !document.querySelector("[data-key-menu]")) (e.target as HTMLElement).blur();
        return;
      }
      if (document.querySelector("[data-compose-modal]")) return;

      if (e.key === "Escape") {
        setShowShortcutsHelp(false);
        goToPending.current = false;
        return;
      }

      // Second key of a "g" sequence
      if (goToPending.current) {
        goToPending.current = false;
        if (goToTimer.current) clearTimeout(goToTimer.current);
        // The letter is not also an action of the view it leaves.
        e.preventDefault();
        e.stopImmediatePropagation();
        const target = GO_TO_VIEWS[e.key.toLowerCase()];
        if (target) setView(target);
        return;
      }

      if (e.key === "g" || e.key === "G") {
        e.preventDefault();
        goToPending.current = true;
        // Abandon the sequence if the second key never comes, so a stray g
        // does not swallow the next real shortcut.
        if (goToTimer.current) clearTimeout(goToTimer.current);
        goToTimer.current = setTimeout(() => {
          goToPending.current = false;
        }, 1500);
        return;
      }

      if (e.key === "?") {
        e.preventDefault();
        setShowShortcutsHelp((v) => !v);
        return;
      }

      if (e.key === "/") {
        e.preventDefault();
        const input = document.querySelector<HTMLInputElement>(
          "[data-search-input]",
        );
        input?.focus();
        input?.select();
        return;
      }

      if (e.key === "z" || e.key === "Z") {
        e.preventDefault();
        void undoLast();
        return;
      }

      if (e.key === "c" || e.key === "C") {
        e.preventDefault();
        openCompose();
      }
    };
    // Caught on the way down, before the views' own handlers.
    window.addEventListener("keydown", handler, true);
    return () => {
      window.removeEventListener("keydown", handler, true);
      if (goToTimer.current) clearTimeout(goToTimer.current);
    };
  }, [setView, openCompose, undoLast]);

  // Polling fallback: re-sync session every 5s while active, in case a
  // Realtime UPDATE event was missed (requires REPLICA IDENTITY FULL which is
  // now set, but belt-and-suspenders keeps the UI from getting stuck).
  useEffect(() => {
    const sid = agentSession?.id;
    if (!sid || sid === "__starting__") return;
    if (!["planning", "asking", "executing"].includes(agentSession?.status ?? ""))
      return;
    const interval = setInterval(async () => {
      const supabase = createClient();
      const session = await apiFetchSession(supabase, sid);
      if (!session) return;
      setAgentSession((prev) => (prev ? { ...prev, ...session } : session));
      await loadAgentTurns(sid);
    }, 5000);
    return () => clearInterval(interval);
  }, [agentSession?.id, agentSession?.status, loadAgentTurns]);

  return (
    <AppContext.Provider
      value={{
        user,
        profile: profileState,
        updateProfile,
        view,
        setView,
        sidebarOpen,
        setSidebarOpen,
        theme,
        openCompose,
        addToast,
        pushUndo,
        search,
        setSearch,
        inboxFilters,
        setInboxFilters,
        inboxSort,
        setInboxSort,
        inboxCustomCategories,
        setInboxCustomCategories,
        inboxCustomTags,
        setInboxCustomTags,
        draftVersion,
        notifyDraftChange,
        pendingSentEmail,
        notifySent,
        getViewCache,
        setViewCache,
        invalidateViewCache,
        liveChanges,
        mail,
        accounts,
        agentSession,
        agentTurns,
        adoptSolveAgent,
        answerSolveAgent,
        answerSolveAgentBatch,
        executeSolveAgent,
        cancelSolveAgent,
        solveAgentCancelInFlight,
        resetSolveAgent,
      }}
    >
      <div className="flex h-screen h-dvh overflow-hidden bg-tray text-ink">
        <Sidebar />
        <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-canvas lg:my-2 lg:mr-2 lg:rounded-[14px] lg:shadow-sheet">{children}</main>
      </div>
      <div>
        {composeOpen && (
          <ComposeModal
            key={composeKey}
            ref={composeRef}
            minimized={composeMinimized}
            replyTo={composeReplyTo}
            draft={composeDraft}
            onClose={() => {
              // A message kept while another took its place closes nothing.
              if (composeKeyRef.current !== composeKey) return;
              setComposeOpen(false);
              setComposeDraft(null);
            }}
            onMinimize={() => setComposeMinimized(true)}
          />
        )}

        {composeOpen && composeMinimized && (
          <button
            onClick={() => setComposeMinimized(false)}
            className="fixed bottom-0 z-50 flex h-9 items-center gap-2 rounded-t-[10px] bg-raised px-3.5 text-[13px] font-medium text-ink shadow-pop"
            style={{ right: "1rem" }}
          >
            <Icon name="edit" size={18} />
            {composeReplyTo ? "Reply" : "New message"}
            <Icon name="close" size={16} className="ml-2 cursor-pointer text-ink3 hover:text-ink" onClick={(e) => {
                e.stopPropagation();
                composeRef.current?.close();
              }} />
          </button>
        )}

        <ToastContainer toasts={toasts} removeToast={removeToast} overCompose={composeOpen && !composeMinimized} />
        <ShortcutsHelp
          open={showShortcutsHelp}
          onClose={() => setShowShortcutsHelp(false)}
        />
      </div>
    </AppContext.Provider>
  );
}
