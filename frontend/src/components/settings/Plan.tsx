// Settings, Plan: the plan and its allowance, a code to change it, the Mac's
// model for Tabellar++ (lend.ts), and, on the Mac that holds the Tabellar+
// dashboard's secret, links to give friends.
import { useCallback, useEffect, useState } from "react";
import { setupGet, setupPost } from "@/lib/setup";
import { useApp } from "../AppShell";
import { ErrorLine } from "../ModelSetup";
import { Seg } from "../ui";
import { Group, Row, Switch } from "./parts";

type PlanId = "free" | "plus" | "plusplus";
type PlanState = {
  plan: PlanId;
  offered: boolean;
  url: string;
  status: { active: boolean; limit: number | null; left: number | null; until: string | null } | null;
  admin: boolean;
  borrow: { on: boolean; link: string | null; seenAgo: number | null } | null;
  lend: { to: string; okAt: number | null; active: number; error: string | null } | null;
};

const NAME = { free: "Free", plus: "Tabellar+", plusplus: "Tabellar++" } as const;

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
const dollars = (n: number) => `$${n.toFixed(2).replace(/\.00$/, "")}`;
const limitOf = (n: number | null) => (n === null ? "No limit" : `Up to ${dollars(n)} a month`);

export default function Plan() {
  const { addToast } = useApp();
  const [state, setState] = useState<PlanState | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => setupGet<PlanState>("/plan").then(setState, (e) => setError((e as Error).message)), []);
  useEffect(() => {
    load();
  }, [load]);
  const post = async (path: string, body: unknown) => {
    try {
      setState(await setupPost<PlanState>(path, body));
    } catch (e) {
      addToast("error", (e as Error).message);
    }
  };
  if (!state) return error ? <ErrorLine text={error} /> : <p className="text-ink3">Loading</p>;

  const s = state.status;
  const allowance = !s ? null : !s.active ? "Ended" : s.limit === null ? "No limit" : s.left !== null ? `${dollars(Math.max(0, s.left))} of ${dollars(s.limit)} left this month` : limitOf(s.limit);
  return (
    <>
      <Group title="Your plan">
        <Row name={NAME[state.plan]} text={[allowance, s?.active && s.until ? `until ${day(s.until)}` : ""].filter(Boolean).join(", ") || undefined} />
        {state.offered && state.plan !== "plusplus" && <CodeRow current={state.plan === "plus"} onSaved={load} />}
      </Group>

      {state.borrow && <Borrow state={state.borrow} post={post} />}
      {state.offered && !state.borrow && <Lend state={state.lend} post={post} />}
      {state.admin && <Give />}
    </>
  );
}

function CodeRow({ current, onSaved }: { current: boolean; onSaved: () => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const use = async () => {
    setBusy(true);
    setError("");
    try {
      await setupPost("/plus", { code });
      setCode("");
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <form
      className="py-3"
      onSubmit={(e) => {
        e.preventDefault();
        use();
      }}
    >
      <div className="flex gap-2">
        <input className="input font-mono" value={code} onChange={(e) => setCode(e.target.value)} placeholder={current ? "A new code" : "Tabellar+ code"} aria-label="Tabellar+ code" spellCheck={false} autoComplete="off" />
        <button className="btn flex-none" disabled={busy || !code.trim()}>
          {busy ? "Checking" : "Use"}
        </button>
      </div>
      <ErrorLine text={error} />
    </form>
  );
}

// On Tabellar++: the owner's Mac's model while it is on, the cloud's otherwise.
function Borrow({ state, post }: { state: NonNullable<PlanState["borrow"]>; post: (path: string, body: unknown) => Promise<void> }) {
  const { addToast } = useApp();
  const here = state.seenAgo !== null && state.seenAgo < 40_000;
  return (
    <Group title="Your Mac's model">
      <Row name="Use it while my Mac is on" text={state.on ? (here ? "Your Mac is on" : "Your Mac is off, so the cloud model is used") : undefined}>
        <Switch label="Use my Mac's model while it is on" on={state.on} onChange={(on) => post("/plan/borrow", { on })} />
      </Row>
      {state.on && state.link && (
        <Row name="Link for your Mac" text="Paste it in Tabellar on your Mac, in Settings, Plan">
          <button className="btn" onClick={() => navigator.clipboard.writeText(state.link!).then(() => addToast("success", "Link copied"))}>
            Copy link
          </button>
          <button className="btn btn-plain" onClick={() => post("/plan/borrow", { on: true, fresh: true })}>
            New link
          </button>
        </Row>
      )}
    </Group>
  );
}

// On a Mac: its model, lent to a Tabellar++ server.
function Lend({ state, post }: { state: PlanState["lend"]; post: (path: string, body: unknown) => Promise<void> }) {
  const [link, setLink] = useState("");
  if (state) {
    const working = state.okAt !== null && Date.now() - state.okAt < 60_000;
    return (
      <Group title="Tabellar++">
        <Row name="This Mac's model goes to" text={state.error ?? (state.active ? "Working on a call" : working ? "Connected" : "Connecting")}>
          <span className="text-ink2">{state.to}</span>
          <button className="btn" onClick={() => post("/plan/lend", { link: null })}>
            Stop
          </button>
        </Row>
      </Group>
    );
  }
  return (
    <Group title="Tabellar++">
      <form
        className="flex gap-2 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          post("/plan/lend", { link }).then(() => setLink(""));
        }}
      >
        <input className="input" value={link} onChange={(e) => setLink(e.target.value)} placeholder="Link from your Tabellar++, to lend it this Mac's model" aria-label="Link from your Tabellar++" spellCheck={false} />
        <button className="btn flex-none" disabled={!link.trim()}>
          Connect
        </button>
      </form>
    </Group>
  );
}

type Given = { id: string; name: string | null; plan: "plus" | "plusplus"; status?: string; limit: number | null; using?: boolean; link: string | null };
type Overview = { keys: string | null; servers: { used: number; max: number }; people: Given[]; codes: Given[] };

const message = (plan: "plus" | "plusplus", link: string) =>
  plan === "plus" ? `Here is Tabellar+ for you, with the AI included: ${link}` : `Here is your own Tabellar++, always on, from any browser: ${link}`;

// Links for friends: one each, with who it is for.
function Give() {
  const { addToast } = useApp();
  const [data, setData] = useState<Overview | null>(null);
  const [form, setForm] = useState({ name: "", plan: "plus" as "plus" | "plusplus", dollars: "1" });
  const [made, setMade] = useState<{ plan: "plus" | "plusplus"; link: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(() => setupPost<Overview>("/plan/admin/overview").then(setData, (e) => setError((e as Error).message)), []);
  useEffect(() => {
    load();
  }, [load]);

  const make = async () => {
    setBusy(true);
    setError("");
    try {
      const r = await setupPost<{ link: string }>("/plan/admin/make", form);
      setMade({ plan: form.plan, link: r.link, name: form.name });
      setForm((f) => ({ ...f, name: "" }));
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  const end = async (g: Given) => {
    if (!confirm(`End ${NAME[g.plan]}${g.name ? ` for ${g.name}` : ""}? It stops working at once.`)) return;
    try {
      await setupPost("/plan/admin/end", { id: g.id });
      await load();
    } catch (e) {
      addToast("error", (e as Error).message);
    }
  };
  const copy = (text: string, what: string) => navigator.clipboard.writeText(text).then(() => addToast("success", `${what} copied`));
  const share = (plan: "plus" | "plusplus", link: string) => navigator.share({ text: message(plan, link) }).catch(() => {});
  const full = form.plan === "plusplus" && !!data && data.servers.used >= data.servers.max;
  const given = data ? [...data.codes.map((g) => ({ ...g, status: "waiting" })), ...data.people] : [];

  return (
    <>
      <Group title="Give Tabellar+">
        <form
          className="flex flex-wrap items-center gap-2 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            make();
          }}
        >
          <input className="input min-w-[160px] flex-1" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Who it is for" aria-label="Who it is for" />
          <Seg<"plus" | "plusplus"> value={form.plan} onChange={(plan) => setForm({ ...form, plan })} options={[{ id: "plus", label: "Tabellar+" }, { id: "plusplus", label: "Tabellar++" }]} />
          <select className="input !w-auto" aria-label="AI a month" value={form.dollars} onChange={(e) => setForm({ ...form, dollars: e.target.value })}>
            <option value="1">Up to $1 a month</option>
            <option value="2">Up to $2 a month</option>
            <option value="5">Up to $5 a month</option>
            <option value="none">No limit</option>
          </select>
          <button className="btn btn-act" disabled={busy || full}>
            {busy ? "Making" : full ? "No server free" : "Make link"}
          </button>
        </form>
        {made && (
          <div className="inset my-3">
            <p className="text-ink">{made.name ? `For ${made.name}` : "Ready to send"}</p>
            <p className="mt-1 select-all break-all font-mono text-ink2">{made.link}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button className="btn btn-act" onClick={() => copy(message(made.plan, made.link), "Message")}>
                Copy message
              </button>
              <button className="btn" onClick={() => copy(made.link, "Link")}>
                Copy link
              </button>
              {"share" in navigator && (
                <button className="btn" onClick={() => share(made.plan, made.link)}>
                  Share
                </button>
              )}
            </div>
          </div>
        )}
        <ErrorLine text={error} />
      </Group>

      {given.length > 0 && (
        <Group title="Given">
          {given.map((g) => (
            <Row
              key={g.id}
              name={g.name || "Someone"}
              text={[NAME[g.plan], limitOf(g.limit), g.status === "waiting" ? "not used yet" : g.status !== "active" ? "ended" : g.using ? "using it" : "not opened yet"].join(" · ")}
            >
              {g.link && (
                <button className="btn" onClick={() => copy(message(g.plan, g.link!), "Message")}>
                  Copy message
                </button>
              )}
              {(g.status === "waiting" || g.status === "active") && (
                <button className="btn btn-plain" onClick={() => end(g)}>
                  End
                </button>
              )}
            </Row>
          ))}
        </Group>
      )}
    </>
  );
}
