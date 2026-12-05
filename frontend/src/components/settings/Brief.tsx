// Settings, Brief: when a new one starts, how long it is, what is in it and
// whether it goes out then. profiles.brief, read by server/brief.ts.
import { useApp } from "../AppShell";
import { Seg, Tick } from "../ui";
import { Group, Row, Switch, useProfile } from "./parts";

type Length = "short" | "standard" | "long";
type Settings = { time: string; length: Length; sections: string[]; notify?: boolean; v?: number };
const SECTIONS = [
  { id: "needs", label: "Decisions" },
  { id: "todos", label: "To do" },
  { id: "waiting", label: "Waiting on others" },
  { id: "calendar", label: "Today's calendar" },
  { id: "handled", label: "What was sorted" },
];

export default function Brief() {
  const { setView } = useApp();
  const { profile, save } = useProfile();
  const stored = (profile.brief as Partial<Settings> | null) ?? {};
  // Sections added since the settings were kept are on until turned off (server/brief.ts).
  const sections = stored.sections ? [...stored.sections, ...((stored.v ?? 1) < 2 && !stored.sections.includes("todos") ? ["todos"] : [])] : SECTIONS.map((s) => s.id);
  const b: Settings = { time: "08:00", length: "standard", ...stored, sections };
  const set = (patch: Partial<Settings>) => save({ brief: { ...b, ...patch, v: 2 } });
  return (
    <>
      <Group
        title="Time and length"
        right={
          <button className="btn btn-plain btn-sm -mr-2" onClick={() => setView("briefing")}>
            Open the Brief
          </button>
        }
      >
        <Row name="New Brief at">
          <input type="time" className="input w-[120px]" value={b.time} onChange={(e) => e.target.value && set({ time: e.target.value })} aria-label="Time" />
        </Row>
        <Row name="Decisions at a time">
          <Seg<Length> value={b.length} onChange={(length) => set({ length })} options={[{ id: "short", label: "3" }, { id: "standard", label: "6" }, { id: "long", label: "12" }]} />
        </Row>
      </Group>

      <Group title="Sections">
        <div className="grid grid-cols-1 gap-x-6 py-1.5 sm:grid-cols-2">
          {SECTIONS.map((s) => {
            const on = b.sections.includes(s.id);
            // The last one stays: an empty Brief is not a Brief.
            const toggle = () => (!on || b.sections.length > 1) && set({ sections: on ? b.sections.filter((x) => x !== s.id) : SECTIONS.map((x) => x.id).filter((x) => x === s.id || b.sections.includes(x)) });
            return (
              <div key={s.id} className="flex h-row cursor-default items-center gap-2.5 text-[14px] text-ink" onClick={toggle}>
                <Tick checked={on} onChange={toggle} label={s.label} />
                {s.label}
              </div>
            );
          })}
        </div>
      </Group>

      <Group title="Sent to you">
        <Row name="Send it at its time">
          <Switch label="Send the Brief at its time" on={b.notify !== false} onChange={(notify) => set({ notify })} />
        </Row>
      </Group>
    </>
  );
}
