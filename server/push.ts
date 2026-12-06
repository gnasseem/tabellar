// Web Push: notifications in a browser that opened the window and said yes,
// a phone with Tabellar on its Home Screen above all, through that browser's
// own push service (Apple, Google, Mozilla, Microsoft). No dependency: each
// message is encrypted for the one browser (RFC 8291, aes128gcm) and the
// request signed with this server's VAPID key (RFC 8292), with node:crypto.
// The push service sees neither the text nor who it is about.
//
// A channel in notify.ts beside Telegram. A subscription the push service
// says is gone (404, 410) is dropped.

import { createECDH, createHmac, createCipheriv, createPrivateKey, generateKeyPairSync, randomBytes, sign, type ECDH, type KeyObject } from "node:crypto";
import { db } from "./db.ts";
import { secrets } from "./config.ts";
import { CHANNELS, type Note } from "./notify.ts";

const TTL_S = 12 * 3600;
const SUBJECT = "https://gnasseem.github.io/tabellar/";
// Only the browsers' push services: a subscription names where its messages
// go, and nothing else is to be posted to.
const PUSH_HOST = /(^|\.)(fcm\.googleapis\.com|android\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/;

const b64u = (b: Buffer) => b.toString("base64url");

// ── The server's key ────────────────────────────────────────────────────────

let vapid: { key: KeyObject; publicKey: string } | null = null;

// Made once and kept with the secrets; its public half goes to each browser.
function vapidKey(): { key: KeyObject; publicKey: string } {
  if (vapid) return vapid;
  let jwk = secrets.get("vapid");
  if (!jwk) {
    jwk = JSON.stringify(generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" }));
    secrets.set("vapid", jwk);
  }
  const parsed = JSON.parse(jwk) as { x: string; y: string };
  const raw = Buffer.concat([Buffer.from([4]), Buffer.from(parsed.x, "base64url"), Buffer.from(parsed.y, "base64url")]);
  vapid = { key: createPrivateKey({ key: JSON.parse(jwk), format: "jwk" }), publicKey: b64u(raw) };
  return vapid;
}

export const pushKey = (): string => vapidKey().publicKey;

function authorization(endpoint: string): string {
  const { key, publicKey } = vapidKey();
  const part = (o: unknown) => b64u(Buffer.from(JSON.stringify(o)));
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + TTL_S, sub: SUBJECT })}`;
  const signature = sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${unsigned}.${b64u(signature)}, k=${publicKey}`;
}

// ── Encryption ──────────────────────────────────────────────────────────────

const hmac = (key: Buffer, data: Buffer) => createHmac("sha256", key).update(data).digest();

// The body of one message for one browser: its public key (p256dh) and auth
// secret, a key pair made for this message alone, one record.
export function encrypt(payload: Buffer, p256dh: string, auth: string, salt = randomBytes(16), mine?: ECDH): Buffer {
  const theirs = Buffer.from(p256dh, "base64url");
  const ecdh = mine ?? createECDH("prime256v1");
  if (!mine) ecdh.generateKeys();
  const ours = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(theirs);
  const ikm = hmac(hmac(Buffer.from(auth, "base64url"), shared), Buffer.concat([Buffer.from("WebPush: info\0"), theirs, ours, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01")).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01")).subarray(0, 12);
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const text = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header[20] = ours.length;
  return Buffer.concat([header, ours, text]);
}

// ── Subscriptions ───────────────────────────────────────────────────────────

type Subscription = { endpoint: string; keys: { p256dh: string; auth: string } };

export function goodSubscription(s: unknown): s is Subscription {
  const sub = s as Subscription;
  try {
    const url = new URL(sub.endpoint);
    return url.protocol === "https:" && PUSH_HOST.test(url.hostname) && Buffer.from(sub.keys.p256dh, "base64url").length === 65 && Buffer.from(sub.keys.auth, "base64url").length === 16;
  } catch {
    return false;
  }
}

export async function subscribe(userId: string, sub: unknown, device: string): Promise<void> {
  if (!goodSubscription(sub)) throw Object.assign(new Error("That is not a browser's push subscription."), { status: 400 });
  await db.from("push_subscriptions").delete().eq("endpoint", sub.endpoint);
  await db.from("push_subscriptions").insert({ user_id: userId, endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, device: device.slice(0, 120) });
}

export async function unsubscribe(endpoint: string): Promise<void> {
  await db.from("push_subscriptions").delete().eq("endpoint", endpoint);
}

// Swapped by `tabellar check`.
export const pushWire = { fetch: (url: string, init: RequestInit) => fetch(url, { ...init, signal: AbortSignal.timeout(30_000), redirect: "error" }) };

// One message to every browser of the user's. Returns how many took it.
export async function push(message: { title: string; body: string; tag?: string; url?: string; urgent?: boolean }): Promise<number> {
  const { data: subs } = await db.from("push_subscriptions").select("*");
  const payload = Buffer.from(JSON.stringify(message));
  let took = 0;
  for (const s of (subs ?? []) as { endpoint: string; p256dh: string; auth: string }[]) {
    try {
      const r = await pushWire.fetch(s.endpoint, {
        method: "POST",
        headers: { Authorization: authorization(s.endpoint), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: String(TTL_S), Urgency: message.urgent ? "high" : "normal" },
        body: new Uint8Array(encrypt(payload, s.p256dh, s.auth)),
      });
      if (r.status === 404 || r.status === 410) await unsubscribe(s.endpoint);
      else if (r.ok) took++;
      else console.error("[push]", r.status, (await r.text().catch(() => "")).slice(0, 200));
    } catch (e) {
      console.error("[push]", (e as Error).message);
    }
  }
  return took;
}

// ── The channel ─────────────────────────────────────────────────────────────

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

const channel = (n: Note) => {
  const body = [n.subtitle, n.code ? `Code ${n.code}` : n.body].filter(Boolean).join(": ");
  void push({ title: clip(n.title, 80), body: clip(body, 240), tag: n.emails?.length === 1 ? n.emails[0] : n.brief ? "brief" : undefined, url: "/", urgent: !!n.code || !!n.sent });
};

export function startPush(): () => void {
  if (!CHANNELS.includes(channel)) CHANNELS.push(channel);
  return () => {
    if (CHANNELS.includes(channel)) CHANNELS.splice(CHANNELS.indexOf(channel), 1);
  };
}
