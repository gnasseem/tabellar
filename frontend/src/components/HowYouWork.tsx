import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/outcomes";

// How the user deals with mail (server/persona.ts): for each kind of sender
// and topic, whether Tabellar drafts a reply, only tells them, asks first or
// keeps it out of the way, and how they write. Asked in the first run, from
// the Brief until answered, and changed in Settings, About you.

export type Question = { id: string; text: string; note: string; options: { value: string; label: string }[] };
export type Persona = { answers: Record<string, string>; never_wait?: string; at?: string };
type State = { org: string | null; questions: Question[]; persona: Persona | null };

export function usePersona() {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    (api("/persona") as Promise<State>).then(setState).catch((e) => setError((e as Error).message));
  }, []);
  useEffect(load, [load]);
  const save = useCallback(async (patch: { answers?: Record<string, string>; never_wait?: string }) => {
    setError("");
    try {
      setState((await api("/persona", patch)) as State);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  return { state, error, save };
}

// Every question with its answers side by side; each answer saves at once.
// An unanswered question shows its first answer as the one that holds.
export function PersonaList({ state, save }: { state: State; save: ReturnType<typeof usePersona>["save"] }) {
  const answers = state.persona?.answers ?? {};
  const [never, setNever] = useState(state.persona?.never_wait ?? "");
  return (
    <div className="grid gap-1">
      {state.questions.map((q) => {
        const value = answers[q.id] ?? q.options[0].value;
        return (
          <div key={q.id} className="grid gap-x-6 gap-y-2 border-b border-line-soft py-3.5 last:border-0 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
            <div className="min-w-0">
              <p className="text-[14px] font-medium text-ink">{q.text}</p>
              {q.note && <p className="text-[12.5px] leading-snug text-ink3">{q.note}</p>}
            </div>
            <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={q.text}>
              {q.options.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  role="radio"
                  aria-checked={value === o.value}
                  className={`h-8 rounded-full border px-3 text-[12.5px] transition-colors duration-150 ${value === o.value ? "border-ink bg-ink text-canvas" : "border-line bg-raised text-ink2 hover:bg-hover"}`}
                  onClick={() => void save({ answers: { [q.id]: o.value } })}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
        );
      })}
      <label className="grid gap-1.5 pt-3.5">
        <span className="text-[14px] font-medium text-ink">What should never wait?</span>
        <span className="text-[12.5px] leading-snug text-ink3">In your words. Tabellar puts it first and tells you at once.</span>
        <input
          className="input"
          value={never}
          placeholder="My manager, anything about my visa, offers"
          onChange={(e) => setNever(e.target.value)}
          onBlur={() => never !== (state.persona?.never_wait ?? "") && void save({ never_wait: never })}
        />
      </label>
    </div>
  );
}

// One question at a time, for the Brief: answered in a click each, with a
// way to stop and come back. Done once every question has an answer.
export function PersonaCard({ state, save, onClose }: { state: State; save: ReturnType<typeof usePersona>["save"]; onClose: () => void }) {
  const answers = state.persona?.answers ?? {};
  const left = state.questions.filter((q) => !(q.id in answers));
  const [busy, setBusy] = useState(false);
  const q = left[0];
  const total = state.questions.length;
  if (!q) return null;
  const n = total - left.length + 1;
  const pick = async (value: string) => {
    setBusy(true);
    await save({ answers: { [q.id]: value } });
    setBusy(false);
  };
  return (
    <section className="rounded-[14px] border border-line bg-raised px-5 py-4 shadow-control" aria-label="How you deal with mail">
      <div className="flex items-baseline justify-between gap-4">
        <p className="text-[12px] font-semibold text-ink3">
          Teach Tabellar how you work <span className="font-normal tabular-nums">{n} of {total}</span>
        </p>
        <button className="link text-[12.5px]" onClick={onClose}>
          Later
        </button>
      </div>
      <div className="mt-2.5 h-[3px] overflow-hidden rounded-full bg-sel" aria-hidden>
        <div className="h-full rounded-full bg-wax transition-[width] duration-300" style={{ width: `${((n - 1) / total) * 100}%` }} />
      </div>
      <p className="mt-4 font-brand text-[21px] font-[620] leading-tight text-ink">{q.text}</p>
      {q.note && <p className="mt-1 text-[13px] leading-snug text-ink3">{q.note}</p>}
      <div className="mt-4 flex flex-wrap gap-1.5">
        {q.options.map((o, i) => (
          <button key={o.value} className={`btn ${i === 0 ? "btn-pri" : ""}`} disabled={busy} onClick={() => void pick(o.value)}>
            {o.label}
          </button>
        ))}
      </div>
    </section>
  );
}
