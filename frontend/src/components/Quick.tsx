// What an email is for when it needs no reading (server/codes.ts): a one-time
// code to copy, or the one link to press. Small chips on an inbox row, in the
// details panel and above a message.
import Icon from "@/components/Icon";
import { useApp } from "./AppShell";
import { desktop, host } from "@/lib/host";
import { api } from "@/lib/outcomes";

export type Quick = { code?: string; link?: { url: string; label: string } } | null | undefined;

// On a row, a code only while it may still work.
const FRESH_MS = 60 * 60_000;

// A Tabellar on this Mac copies it itself, which no browser setting can stop.
// Elsewhere the clipboard API, else the older way through a selected field.
export async function toClipboard(text: string): Promise<void> {
  if (desktop() && !host.headless && !host.hosted && (await api("/clipboard", { text }).catch(() => ({}))).copied) return;
  try {
    return await navigator.clipboard.writeText(text);
  } catch {
    const field = document.createElement("textarea");
    field.value = text;
    field.setAttribute("readonly", "");
    field.style.cssText = "position:fixed;opacity:0;pointer-events:none";
    document.body.appendChild(field);
    field.select();
    const done = document.execCommand("copy");
    field.remove();
    if (!done) throw new Error("The clipboard could not be reached");
  }
}

export function useCopyCode() {
  const { addToast } = useApp();
  return (code: string) =>
    toClipboard(code).then(
      () => addToast("copied", "copied to your clipboard", { code }),
      (e: Error) => addToast("error", e.message),
    );
}

export function QuickChips({ quick, at, row = false, noLink = false, emailId }: { quick: Quick; at?: string; row?: boolean; noLink?: boolean; emailId?: string }) {
  const copyCode = useCopyCode();
  const { addToast } = useApp();
  if (!quick) return null;
  const code = quick.code && (!row || !at || Date.now() - new Date(at).getTime() < FRESH_MS) ? quick.code : null;
  const link = noLink ? null : quick.link;
  if (!code && !link) return null;
  const host = link ? new URL(link.url).hostname.replace(/^www\./, "") : "";
  return (
    <span className="flex flex-none items-center gap-1.5">
      {code && (
        <button
          className="quick-chip"
          title="Copy code"
          aria-label={`Copy code ${code}`}
          onClick={(ev) => {
            ev.stopPropagation();
            void copyCode(code);
          }}
        >
          <Icon name="copy" size={12} />
          <span className="font-mono tracking-[0.06em] text-ink">{code}</span>
        </button>
      )}
      {link && link.label === "Accept invitation" && emailId && (
        <button
          className="quick-chip"
          title={`Accept the invitation on ${host}`}
          onClick={(ev) => {
            ev.stopPropagation();
            api("/invitation/accept", { email_id: emailId }).then(
              (r: { done?: boolean; said?: string }) => (r.done ? addToast("success", r.said ?? "Accepted") : (window.open(link.url, "_blank", "noopener"), addToast("info", r.said ?? "Opened it to accept"))),
              (e: Error) => addToast("error", e.message),
            );
          }}
        >
          Accept invitation
          <Icon name="check" size={12} />
        </button>
      )}
      {link && !(link.label === "Accept invitation" && emailId) && (
        <a className="quick-chip" href={link.url} target="_blank" rel="noopener noreferrer" title={`${link.label} on ${host}`} onClick={(ev) => ev.stopPropagation()}>
          {link.label}
          <Icon name="open" size={12} />
        </a>
      )}
    </span>
  );
}
