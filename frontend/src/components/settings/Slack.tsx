// Settings, Notifications: Slack. The user's own Slack app (server/slack.ts),
// made from Tabellar's manifest in their workspace, its two tokens pasted
// here, then paired with the person who sends the code to it.
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/outcomes";
import { ErrorLine } from "../ModelSetup";
import { Group, loadingLines, Row } from "./parts";

type State = { team: string | null; paired: boolean; who: string | null; code: string | null; manifest: string; error: string | null };

const POLL_MS = 2000;

export function Slack() {
  const [state, setState] = useState<State | null>(null);
  const [open, setOpen] = useState(false);
  const [bot, setBot] = useState("");
  const [app, setApp] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    (api("/slack") as Promise<State>).then(setState).catch((e) => setError((e as Error).message));
  }, []);
  useEffect(load, [load]);
  // Until the code is sent from Slack.
  useEffect(() => {
    if (!state?.code) return;
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [state?.code, load]);

  const run = async (path: string, body: unknown = {}) => {
    setBusy(true);
    setError("");
    try {
      setState((await api(`/slack/${path}`, body)) as State);
      setOpen(false);
      setBot("");
      setApp("");
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  const disconnect = () => {
    if (state?.paired && !window.confirm(`Disconnect Slack?\n\nNothing more goes to ${state.team || "the workspace"}. The app itself stays there until you delete it.`)) return;
    void run("disconnect");
  };
  const failed = (text: string | null) => (text ? <span className="text-danger">{text}</span> : undefined);

  return (
    <Group title="Slack">
      {!state ? (
        error ? <ErrorLine text={error} /> : loadingLines
      ) : state.paired ? (
        <Row name={state.team || "Slack"} text={failed(state.error || error) ?? (state.who ? `Writes to ${state.who}` : undefined)}>
          <button className="btn btn-sm" disabled={busy} onClick={disconnect}>
            Disconnect
          </button>
        </Row>
      ) : state.code ? (
        <Row
          name={
            <>
              Send <span className="select-all font-mono font-medium">{state.code}</span> to Tabellar in Slack
            </>
          }
          text={failed(state.error) ?? "In Slack, open Tabellar under Apps, then its Messages tab"}
        >
          <button className="btn btn-plain btn-sm" disabled={busy} onClick={() => run("disconnect")}>
            Cancel
          </button>
        </Row>
      ) : state.team ? (
        <Row name={state.team} text={failed(error) ?? "The code ran out"}>
          <button className="btn btn-sm" disabled={busy} onClick={() => run("code")}>
            New code
          </button>
          <button className="btn btn-plain btn-sm" disabled={busy} onClick={() => run("disconnect")}>
            Cancel
          </button>
        </Row>
      ) : (
        <>
          <Row name="In your workspace" text="The Brief and its answers in Slack, through an app of your own">
            <button className="btn btn-sm" aria-expanded={open} onClick={() => (setOpen(!open), setError(""))}>
              {open ? "Cancel" : "Set up"}
            </button>
          </Row>
          {open && (
            <form
              className="space-y-3 py-3"
              onSubmit={(e) => {
                e.preventDefault();
                void run("connect", { bot, app });
              }}
            >
              <ol className="list-decimal space-y-1 pl-[18px] leading-snug text-ink2 marker:text-ink3">
                <li>
                  <a className="link" href={state.manifest} target="_blank" rel="noreferrer">
                    Make the app from Tabellar's manifest
                  </a>
                  : pick the workspace, Next, Create
                </li>
                <li>Install to Workspace, Allow. Then OAuth & Permissions: copy the Bot User OAuth Token</li>
                <li>Basic Information, App-Level Tokens: Generate one with connections:write, and copy it</li>
                <li>Paste both here, then send Tabellar the code it shows</li>
              </ol>
              <div className="flex flex-wrap gap-2">
                <input className="input min-w-[200px] flex-1 font-mono" type="password" autoFocus value={bot} onChange={(e) => setBot(e.target.value)} placeholder="xoxb-..." aria-label="Bot User OAuth Token" spellCheck={false} autoComplete="off" disabled={busy} />
                <input className="input min-w-[200px] flex-1 font-mono" type="password" value={app} onChange={(e) => setApp(e.target.value)} placeholder="xapp-..." aria-label="App-Level Token" spellCheck={false} autoComplete="off" disabled={busy} />
                <button className="btn flex-none" type="submit" disabled={busy || !bot.trim() || !app.trim()}>
                  {busy ? "Connecting" : "Connect"}
                </button>
              </div>
              <ErrorLine text={error} />
            </form>
          )}
        </>
      )}
    </Group>
  );
}
