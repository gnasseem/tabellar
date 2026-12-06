// Settings, General: the level and pause, Autopilot's limits while it is on,
// starting at login, staying awake, the version and its update, and the
// first-run steps.
import { useEffect, useState } from "react";
import { api } from "@/lib/outcomes";
import { here, host, machine } from "@/lib/host";
import { useApp } from "../AppShell";
import { LevelControl } from "../Sidebar";
import { Group, Row, Switch, useProfile } from "./parts";

async function signOut(all: boolean) {
  await fetch("/auth/sign-out", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${window.__TABELLAR_TOKEN__ ?? ""}` }, body: JSON.stringify({ all }) });
  window.location.replace("/");
}

type Version = { version: string; latest: string | null; cannot: string | null; removable: boolean };

const newer = (a: string, b: string) => {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
};

// The version here and, when a newer one is out, its Update. Updating restarts
// Tabellar; the window reloads once the new version answers. Below it, for
// an install from the installer, Remove Tabellar.
function VersionRow() {
  const { addToast } = useApp();
  const [v, setV] = useState<Version | null>(null);
  const [updating, setUpdating] = useState(false);
  const [removed, setRemoved] = useState(false);
  useEffect(() => {
    api("/update").then(setV).catch(() => setV(null));
  }, []);
  if (!v) return null;
  const out = v.latest && newer(v.latest, v.version) ? v.latest : null;
  const update = async () => {
    setUpdating(true);
    try {
      const r = await api("/update", {});
      if (!r.restarting) return setV({ ...v, latest: r.version });
      for (let i = 0; i < 150; i++) {
        await new Promise((done) => setTimeout(done, 1000));
        const now = await api("/update").catch(() => null);
        if (now?.version === r.version) return window.location.reload();
      }
      throw new Error("Tabellar did not come back after the update. Start it again.");
    } catch (e) {
      addToast("error", (e as Error).message);
      setUpdating(false);
    }
  };
  const remove = async () => {
    if (!window.confirm(`Remove Tabellar from ${here()}?\n\nIt stops, and the app, its login item and the tabellar command are removed. Your mailboxes are not changed.`)) return;
    const data = window.confirm("Also delete your copy of your mail, Tabellar's settings and every sign-in?\n\nOK deletes them for good. Cancel keeps them in ~/.tabellar, for installing again later.");
    try {
      await api("/uninstall", { data });
      setRemoved(true);
    } catch (e) {
      addToast("error", (e as Error).message);
    }
  };
  return (
    <>
      <Row name={`Version ${v.version}`} text={out ? (v.cannot ? `${out} is out. ${v.cannot}` : `${out} is out.`) : undefined}>
        {out && !v.cannot && (
          <button className="btn" disabled={updating} onClick={update}>
            {updating ? "Updating" : "Update"}
          </button>
        )}
      </Row>
      {v.removable && (
        <Row name="Remove Tabellar" text={removed ? "Removed. This window can be closed." : undefined}>
          {!removed && (
            <button className="btn" onClick={remove}>
              Remove
            </button>
          )}
        </Row>
      )}
    </>
  );
}

export default function General() {
  const { addToast, mail } = useApp();
  const { profile, save: keep } = useProfile();
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const level = profile.autonomy_level ?? "suggest";

  useEffect(() => {
    api("/engine/status")
      .then((s) => setAutostart(!!s.autostart))
      .catch(() => setAutostart(false));
  }, []);

  const save = async (patch: Record<string, unknown>) => {
    await keep(patch);
    mail.refreshEngine();
  };
  const toggleAutostart = async (on: boolean) => {
    try {
      const r = await api("/engine/autostart", { on });
      setAutostart(!!r.autostart);
    } catch (e) {
      addToast("error", (e as Error).message);
    }
  };
  const pick = (name: string, key: string, value: number, options: [number, string][]) => (
    <Row name={name}>
      <select className="input w-auto" aria-label={name} value={value} onChange={(e) => save({ [key]: Number(e.target.value) })}>
        {options.map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
      </select>
    </Row>
  );

  return (
    <>
      <Group title="Level">
        <div className="-mx-2 py-1">
          <LevelControl value={level} onChange={(l) => save({ autonomy_level: l })} />
        </div>
        <Row name="Pause">
          <Switch label="Pause" on={!!profile.engine_paused} onChange={(v) => save({ engine_paused: v })} />
        </Row>
        <Row name="Mark mail that needs nothing as read">
          <Switch label="Mark updates and offers that need nothing from you as read" on={profile.read_handled !== false} onChange={(v) => save({ read_handled: v })} />
        </Row>
      </Group>

      {level === "autopilot" && (
        <Group title="Autopilot">
          {pick("Wait before sending", "autopilot_delay_min", profile.autopilot_delay_min ?? 5, [2, 5, 10, 30, 60].map((m) => [m, `${m} minutes`]))}
          {pick("Replies per day", "autopilot_daily_cap", profile.autopilot_daily_cap ?? 5, [1, 3, 5, 10, 20].map((n) => [n, String(n)]))}
          <Row name="Only to people you have written to">
            <Switch label="Only people you have written to" on={profile.autopilot_known_only !== false} onChange={(v) => save({ autopilot_known_only: v })} />
          </Row>
        </Group>
      )}

      <Group title={host.headless ? "Setup" : `This ${machine()}`}>
        {!host.headless && (
          <>
            <Row name="Start at login">
              {autostart === null ? <span className="skel block h-[18px] w-8" aria-label="Loading" /> : <Switch label="Start at login" on={autostart} onChange={toggleAutostart} />}
            </Row>
            <Row name="Stay awake when plugged in">
              <Switch label="Stay awake on power" on={!!profile.keep_awake} onChange={(v) => save({ keep_awake: v })} />
            </Row>
            <Row name={host.windows ? "Show in the taskbar's tray" : "Show in the menu bar"}>
              <Switch label={host.windows ? "Tray icon" : "Menu bar"} on={profile.menu_bar !== false} onChange={(v) => save({ menu_bar: v })} />
            </Row>
          </>
        )}
        {host.hosted && (
          <Row name="Sign out">
            <span className="flex gap-2">
              <button className="btn" onClick={() => signOut(false)}>
                Here
              </button>
              <button className="btn" onClick={() => signOut(true)}>
                Everywhere
              </button>
            </span>
          </Row>
        )}
        <VersionRow />
        <Row name="First-run steps">
          <button
            className="btn"
            onClick={() => {
              window.location.hash = "setup";
              window.location.reload();
            }}
          >
            Go through them again
          </button>
        </Row>
      </Group>
    </>
  );
}
