import { useEffect, useState } from "react";
import Icon from "@/components/Icon";
import { useApp } from "./AppShell";

export type ToastItem = {
  id: string;
  type: "success" | "error" | "info" | "copied";
  message: string;
  code?: string; // for "copied": the code, set before the message
  action?: { label: string; onClick: () => unknown };
  duration?: number;
};

// The toast sits on an ink ground, which is dark in the light theme and light
// in the dark one. Mixing danger with the canvas gives a red that reads on both.
const DANGER_ON_INK = "color-mix(in oklch, var(--danger) 45%, var(--bg))";

function SingleToast({ toast, onRemove }: { toast: ToastItem; onRemove: () => void }) {
  const duration = toast.duration ?? 3500;
  const [timeLeft, setTimeLeft] = useState(duration);

  useEffect(() => {
    const t = setTimeout(onRemove, duration);
    return () => clearTimeout(t);
  }, [onRemove, duration]);

  useEffect(() => {
    const interval = setInterval(() => {
      setTimeLeft((prev) => Math.max(0, prev - 50));
    }, 50);
    return () => clearInterval(interval);
  }, []);

  const failed = toast.type === "error";
  const copied = toast.type === "copied" && !!toast.code;

  return (
    <div
      role={failed ? "alert" : "status"}
      className="toast-in pointer-events-auto relative flex min-h-9 max-w-full items-center gap-2.5 overflow-hidden rounded-[9px] bg-ink pl-3 pr-1 text-[13px] text-canvas shadow-pop"
    >
      {failed && <Icon name="error" size={15} style={{ color: DANGER_ON_INK }} />}
      {copied && (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden className="flex-none">
          <circle cx="8" cy="8" r="7.25" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1.5" />
          <path className="tick-draw" pathLength={1} d="M4.75 8.25l2.25 2.25 4.25-4.75" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
      <span className="min-w-0 py-2 leading-snug">
        {copied && <b className="code-set mr-1.5 inline-block font-mono font-semibold">{toast.code}</b>}
        {toast.message}
      </span>
      {toast.action && (
        <>
          <span className="flex-none text-xs text-canvas/60">{Math.ceil(timeLeft / 1000)}s</span>
          <button
            className="flex-none font-medium underline decoration-canvas/50 underline-offset-[2.5px] hover:decoration-canvas"
            onClick={() => {
              toast.action!.onClick();
              onRemove();
            }}
          >
            {toast.action.label}
          </button>
        </>
      )}
      <button className="iconbtn !text-canvas/70 hover:!bg-canvas/15 hover:!text-canvas" onClick={onRemove} aria-label="Dismiss">
        <Icon name="close" size={14} />
      </button>
      {/* Time left to use the action, drawn as a thin bar that runs out. */}
      {toast.action && (
        <span
          className="absolute bottom-0 left-0 h-0.5 w-full origin-left bg-canvas/45"
          style={{ transform: `scaleX(${timeLeft / duration})`, transition: "transform 50ms linear" }}
        />
      )}
    </div>
  );
}

// An open compose window has its Send row along the bottom: stay above it.
export function ToastContainer({ toasts, removeToast, overCompose }: { toasts: ToastItem[]; removeToast: (id: string) => void; overCompose: boolean }) {
  if (!toasts.length) return null;
  return (
    <div
      className="pointer-events-none fixed left-0 z-[200] flex flex-col items-center gap-2 px-4 lg:left-56"
      style={{ right: 0, bottom: overCompose ? "4.75rem" : "1rem" }}
    >
      {toasts.map((t) => (
        <SingleToast key={t.id} toast={t} onRemove={() => removeToast(t.id)} />
      ))}
    </div>
  );
}
