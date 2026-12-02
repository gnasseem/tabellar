
import { useEffect, useRef, useCallback, useState } from "react";
import { createClient } from "@/lib/db";

// Live updates: one channel on /events for the tables the views show (the
// server fetches and reads new mail itself).
//
// Every changed row arrives as its own event, and while the model reads a
// batch of mail that is dozens a second. Each counter bump makes the views
// that watch it load again, so bumps are gathered and handed out at most once
// a second: the first change at once, the rest together a second later.
const THROTTLE_MS = 1000;

type TableName =
  | "emails"
  | "email_processed"
  | "todos"
  | "meetings"
  | "draft_emails"
  | "scheduled_emails"
  | "action_log"
  | "questions"
  | "follow_up_reminders"
  | "preferences"
  | "automations"
  | "conversations";


export type LiveChangeCounters = Record<TableName, number>;

// A one-time code that just arrived (server/codes.ts), within this long.
const CODE_FRESH_MS = 15 * 60_000;

export function useLiveUpdates(userId: string, onCode?: (code: string) => void) {
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;
  const supabase = createClient();
  const channelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);

  // Per-table change counters; views useEffect on these to re-fetch
  const [changeCounters, setChangeCounters] = useState<LiveChangeCounters>({
    emails: 0,
    email_processed: 0,
    todos: 0,
    meetings: 0,
    draft_emails: 0,
    scheduled_emails: 0,
    action_log: 0,
    questions: 0,
    follow_up_reminders: 0,
    preferences: 0,
    automations: 0,
    conversations: 0,
  });

  const pending = useRef(new Set<TableName>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(() => {
    if (!pending.current.size) {
      timer.current = null;
      return;
    }
    const tables = [...pending.current];
    pending.current.clear();
    setChangeCounters((prev) => {
      const next = { ...prev };
      for (const t of tables) next[t] += 1;
      return next;
    });
    timer.current = setTimeout(flush, THROTTLE_MS);
  }, []);

  const bumpTable = useCallback(
    (table: TableName) => {
      pending.current.add(table);
      if (!timer.current) flush();
    },
    [flush],
  );

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  // ── Live-update subscriptions ──
  useEffect(() => {
    const subscribe = () => {
      const channel = supabase.channel(`live-updates-${userId}`);

      channel.on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "emails", filter: `user_id=eq.${userId}` },
        (payload: { new?: { quick?: { code?: string } | null; is_read?: boolean; received_at?: string } }) => {
          bumpTable("emails");
          const e = payload?.new;
          if (e?.quick?.code && !e.is_read && Date.now() - new Date(e.received_at ?? 0).getTime() < CODE_FRESH_MS) onCodeRef.current?.(e.quick.code);
        },
      );
      channel.on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "emails",
          filter: `user_id=eq.${userId}`,
        },
        () => bumpTable("emails"),
      );
      channel.on(
        "postgres_changes",
        {
          event: "DELETE",
          schema: "public",
          table: "emails",
          filter: `user_id=eq.${userId}`,
        },
        () => bumpTable("emails"),
      );

      channel.on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "email_processed", filter: `user_id=eq.${userId}` },
        () => bumpTable("email_processed"),
      );
      channel.on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "email_processed",
          filter: `user_id=eq.${userId}`,
        },
        () => bumpTable("email_processed"),
      );
      // Rows the background engine writes while the window is open (an Ask
      // answer is written by the server too, even when no window waits on it).
      for (const table of ["action_log", "draft_emails", "todos", "meetings", "questions", "follow_up_reminders", "preferences", "automations", "conversations"] as const) {
        channel.on(
          "postgres_changes",
          { event: "*", schema: "public", table, filter: `user_id=eq.${userId}` },
          () => bumpTable(table),
        );
      }
      channel.subscribe((status) => {
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          setTimeout(() => {
            if (channelRef.current) {
              supabase.removeChannel(channelRef.current);
            }
            channelRef.current = null;
            subscribe();
          }, 3000);
        }
      });

      channelRef.current = channel;
    };

    subscribe();

    return () => {
      if (channelRef.current) {
        supabase.removeChannel(channelRef.current);
        channelRef.current = null;
      }
    };
  }, [userId, supabase, bumpTable]);

  return { changeCounters };
}
