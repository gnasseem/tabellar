// Settings, Plan: which plan this Tabellar is on, a code to change it, and,
// on the Mac that holds the Tabellar+ dashboard's secret, the codes given out.
import { useCallback, useEffect, useState } from "react";
import { setupGet, setupPost } from "@/lib/setup";
import { useApp } from "../AppShell";
import { ErrorLine, PlusForm } from "../ModelSetup";
import { Group, Row } from "./parts";

type PlanState = {
  plan: "free" | "plus" | "plusplus";
  offered: boolean;
  url: string;
  status: { active: boolean; limit: number | null; left: number | null; until: string | null } | null;
  admin: boolean;
};

const NAME = { free: "Free", plus: "Tabellar+", plusplus: "Tabellar++" } as const;
const ABOUT = {
  free: "Tabellar on this computer, with a local model or your own API key.",
  plus: "The AI is included: no key, no account elsewhere. Your mail goes from this computer straight to the model.",
  plusplus: "Tabellar on a server of your own, working while your computer is off, with the AI included.",
} as const;

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
const dollars = (n: number) => `$${n.toFixed(2).replace(/\.00$/, "")}`;

export default function Plan() {
  const [state, setState] = useState<PlanState | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => setupGet<PlanState>("/plan").then(setState, (e) => setError((e as Error).message)), []);
  useEffect(() => {
    load();
  }, [load]);
  if (!state) return error ? <ErrorLine text={error} /> : <p className="text-[13px] text-ink3">Loading</p>;

  const s = state.status;
  const allowance = s && s.limit !== null ? (s.left !== null ? `${dollars(Math.max(0, s.left))} of ${dollars(s.limit)} left this month` : `Up to ${dollars(s.limit)} a month`) : null;
  return (
    <>
      <Group title="Your plan">
        <Row name={NAME[state.plan]} text={ABOUT[state.plan]} />
        {s && !s.active && <Row name="Ended" text="This code no longer works. Enter a new one below, or choose another model under Models." />}
        {s?.active && allowance && <Row name="Allowance" text={`${allowance}. It comes back on the 1st.`} />}
        {s?.active && s.until && <Row name="Until" text={`${day(s.until)}, then Tabellar goes back to Free.`} />}
      </Group>

      {state.offered && state.plan !== "plusplus" && (
        <Group title={state.plan === "plus" ? "Another code" : "Have a code?"} note="A Tabellar++ code opens a server of its own; enter it on the Tabellar+ page instead.">
          <div className="py-3">
            <PlusForm current={state.plan === "plus"} url={state.url} onSaved={load} />
          </div>
        </Group>
      )}

      {state.admin && <Codes />}
    </>
  );
}

type Person = { id: string; plan: "plus" | "plusplus"; status: string; limit: number; until: string | null; ends_at: string | null; using: boolean; server: string | null; error: string | null; created_at: string };
type Unused = { id: string; plan: "plus" | "plusplus"; limit: number; months: number | null; created_at: string };
type Overview = { keys: string | null; servers: { used: number; max: number }; people: Person[]; codes: Unused[] };

// The codes given out: make them, see who has one, end either.
function Codes() {
  const { addToast } = useApp();
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [form, setForm] = useState({ plan: "plus", dollars: "1", months: "", count: "1" });
  const [made, setMade] = useState<{ code: string; link: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => setupPost<Overview>("/plan/admin/overview").then(setData, (e) => setError((e as Error).message)), []);
  useEffect(() => {
    load();
  }, [load]);

  const make = async () => {
    setBusy(true);
    setError("");
    try {
      setMade(await setupPost<{ code: string; link: string }[]>("/plan/admin/codes", form));
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  const end = async (id: string, what: string) => {
    if (!confirm(`End ${what}? It stops working at once.`)) return;
    try {
      await setupPost("/plan/admin/end", { id });
      await load();
    } catch (e) {
      addToast("error", (e as Error).message);
    }
  };
  const copy = (link: string) => navigator.clipboard.writeText(link).then(() => addToast("success", "Link copied"));
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const field = "input h-8 !w-full";
  const active = data?.people.filter((p) => p.status === "active") ?? [];
  const ended = data?.people.filter((p) => p.status !== "active") ?? [];

  return (
    <>
      <Group
        title="Make codes"
        note={data && `${data.keys ? `Each code's AI is paid from your ${data.keys} credit, up to its monthly most.` : "No model keys are set up on the Tabellar+ server, so codes cannot get one yet."} Tabellar++ servers: ${data.servers.used} of ${data.servers.max}.`}
      >
        <form
          className="grid grid-cols-2 items-end gap-2 py-3 sm:grid-cols-[1.3fr_1fr_1fr_0.8fr_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            make();
          }}
        >
          <label className="text-xs text-ink2">
            Plan
            <select className={`${field} mt-1`} value={form.plan} onChange={set("plan")}>
              <option value="plus">Tabellar+</option>
              <option value="plusplus">Tabellar++</option>
            </select>
          </label>
          <label className="text-xs text-ink2">
            $ a month, at most
            <input className={`${field} mt-1`} type="number" min="1" max="50" step="0.5" value={form.dollars} onChange={set("dollars")} />
          </label>
          <label className="text-xs text-ink2">
            Months
            <input className={`${field} mt-1`} type="number" min="1" step="1" placeholder="No end" value={form.months} onChange={set("months")} />
          </label>
          <label className="text-xs text-ink2">
            How many
            <input className={`${field} mt-1`} type="number" min="1" max="100" value={form.count} onChange={set("count")} />
          </label>
          <button className="btn btn-act h-8 px-4" disabled={busy}>
            {busy ? "Making" : "Make"}
          </button>
        </form>
        {made.length > 0 && (
          <div className="py-3">
            <p className="mb-2 text-xs text-ink2">Shown only now. Send each friend their link; it fills in the code on the Tabellar+ page, and a Tabellar+ code also works in Tabellar's own code field.</p>
            {made.map((c) => (
              <div key={c.code} className="flex min-h-row items-center gap-2">
                <span className="min-w-0 flex-1 select-all truncate font-mono text-[13px] text-ink">{c.link}</span>
                <button className="btn btn-sm" onClick={() => copy(c.link)}>
                  Copy
                </button>
              </div>
            ))}
          </div>
        )}
      </Group>
      <ErrorLine text={error} />

      {data && (
        <>
          <Group title="People">
            {active.length === 0 && <Row name="Nobody yet" />}
            {active.map((p) => (
              <Row key={p.id} name={NAME[p.plan]} text={[`Up to ${dollars(p.limit)} a month`, p.until ? `until ${day(p.until)}` : "no end", p.using ? "in use" : "not used yet", p.error].filter(Boolean).join(" · ")}>
                {p.server && (
                  <a className="btn btn-plain btn-sm" href={p.server} target="_blank" rel="noreferrer">
                    Server
                  </a>
                )}
                <button className="btn btn-sm" onClick={() => end(p.id, `this person's ${NAME[p.plan]}`)}>
                  End
                </button>
              </Row>
            ))}
          </Group>
          <Group title="Codes not used yet">
            {data.codes.length === 0 && <Row name="None" />}
            {data.codes.map((g) => (
              <Row key={g.id} name={NAME[g.plan]} text={[`Up to ${dollars(g.limit)} a month`, g.months ? `${g.months} months` : "no end", `made ${day(g.created_at)}`].join(" · ")}>
                <button className="btn btn-sm" onClick={() => end(g.id, "this unused code")}>
                  End
                </button>
              </Row>
            ))}
          </Group>
          {ended.length > 0 && (
            <Group title="Ended">
              {ended.map((p) => (
                <Row key={p.id} name={NAME[p.plan]} text={p.ends_at && p.plan === "plusplus" ? `Server deleted after ${day(p.ends_at)}` : `Made ${day(p.created_at)}`} />
              ))}
            </Group>
          )}
        </>
      )}
    </>
  );
}
