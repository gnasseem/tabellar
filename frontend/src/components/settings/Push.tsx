// Settings, Notifications: this browser's own notifications (Web Push,
// server/push.ts), for a Tabellar reached over the internet or through a
// tunnel, where the computer's own notifications are not where the user is. On
// an iPhone they need Tabellar on the Home Screen first.
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/outcomes";
import { desktop, host } from "@/lib/host";
import { Group, Row } from "./parts";

type State = { key: string; devices: { endpoint: string; device: string | null }[] };

const supported = () => window.isSecureContext && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const iPhone = () => /iPhone|iPad|iPod/.test(navigator.userAgent) && !(navigator as { standalone?: boolean }).standalone;

// A short name for this device, so the list of them can be told apart.
function deviceName(): string {
  const ua = navigator.userAgent;
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : "Linux";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : "Safari";
  return `${browser} on ${os}`;
}

const keyBytes = (b64: string) => Uint8Array.from(atob(b64.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export function Push() {
  const [state, setState] = useState<State | null>(null);
  const [mine, setMine] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState("");

  const load = useCallback(async () => {
    setState((await api("/push")) as State);
    const reg = await navigator.serviceWorker?.getRegistration();
    setMine((await reg?.pushManager.getSubscription())?.endpoint ?? null);
  }, []);
  // The computer's own notifications already reach the person at it.
  const shown = !(desktop() && !host.hosted && !host.headless);
  useEffect(() => {
    if (shown && supported()) load().catch((e) => setSaid((e as Error).message));
  }, [load, shown]);
  if (!shown) return null;

  const on = !!mine && !!state?.devices.some((d) => d.endpoint === mine);
  const others = (state?.devices ?? []).filter((d) => d.endpoint !== mine);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setSaid("");
    try {
      await work();
      await load();
    } catch (e) {
      setSaid((e as Error).message);
    }
    setBusy(false);
  };

  const turnOn = () =>
    run(async () => {
      if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked for Tabellar in this browser's settings.");
      const reg = await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(state!.key) }));
      await api("/push/subscribe", { subscription: sub.toJSON(), device: deviceName() });
    });
  const turnOff = () =>
    run(async () => {
      const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      if (sub) {
        await api("/push/unsubscribe", { endpoint: sub.endpoint });
        await sub.unsubscribe();
      }
    });
  const test = () =>
    run(async () => {
      const r = (await api("/push/test", {})) as { took: number };
      setSaid(r.took ? "Sent. It arrives in a few seconds." : "No device took it.");
    });

  return (
    <Group title="This device" note={said || (others.length ? `Also on: ${others.map((d) => d.device || "another browser").join(", ")}.` : undefined)}>
      {!supported() ? (
        <Row name="Notifications here" text={iPhone() ? "Add Tabellar to the Home Screen first: Share, then Add to Home Screen. Open it from there and turn this on." : "This browser cannot show Tabellar's notifications."} />
      ) : (
        <Row name="Notifications here" text={on ? "New mail that needs you, the Brief and codes arrive here." : "Get Tabellar's notifications on this device, like an app's."}>
          {on ? (
            <span className="flex gap-2">
              <button className="btn" disabled={busy} onClick={test}>
                Send a test
              </button>
              <button className="btn" disabled={busy} onClick={turnOff}>
                Turn off
              </button>
            </span>
          ) : (
            <button className="btn btn-act" disabled={busy || !state} onClick={turnOn}>
              Turn on
            </button>
          )}
        </Row>
      )}
    </Group>
  );
}
