// The Tabellar+ service. It keeps a list of codes and does two things for each:
// makes a model key with a monthly limit (Tabellar+), and, for Tabellar++, a
// server of the person's own that runs Tabellar, as a container on this
// machine. Mail never comes here. Everything it needs is in the environment
// (plus/README.md).
//
//   node plus/server.ts                    the service
//   node plus/server.ts invite <plan> [dollars|none] [months]
//                                          a code without paying (plus, plusplus), with its
//                                          own monthly limit (none: no limit) and, if given, an end
//   node plus/server.ts gift <plan> <how many> [dollars|none] [months]
//                                          short codes for friends, each good once
//   node plus/server.ts end <id or gift>   end a subscription, or a gift not yet used
//   node plus/server.ts list
//   node plus/server.ts update <image>     every server to a new image
//   node plus/server.ts check              asserts, against fakes

import { createServer, request, type IncomingMessage } from "node:http";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { adminPage, checkoutPage, giftPage, page, startPage, waitPage } from "./pages.ts";

const env = (k: string, fallback = "") => process.env[k] || fallback;
const DAY = 86_400_000;
const LIMIT_USD = 2; // of model use a month, each paying person
const KEEP_DAYS = 30; // after a subscription ends, until its server is deleted
// Each server takes up to 512 MB: about six fit a machine with 4 GB.
const MAX_SERVERS = Number(env("MAX_SERVERS", "6"));
const MODELS = { careful: env("MODEL_CAREFUL", "google/gemma-4-31b-it"), fast: env("MODEL_FAST", "google/gemma-4-26b-a4b-it") };

type Plan = "plus" | "plusplus";
type Where = "vercel" | "openrouter";
type Person = {
  id: string; plan: Plan; code_hash: string; status: "active" | "ended"; key_hash: string | null; key_where: Where | null; app: string | null; machine: string | null;
  subscription: string | null; seen_at: string | null; ends_at: string | null; error: string | null; created_at: string;
  // null: no monthly limit.
  limit_usd: number | null; free_until: string | null; name: string | null;
};

const db = new DatabaseSync(env("PLUS_DB", "/data/plus.db"));
db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS people (
  id TEXT PRIMARY KEY, plan TEXT NOT NULL, code_hash TEXT NOT NULL UNIQUE, status TEXT NOT NULL, key_hash TEXT, key_where TEXT, app TEXT, machine TEXT,
  subscription TEXT UNIQUE, seen_at TEXT, ends_at TEXT, error TEXT, created_at TEXT NOT NULL,
  limit_usd REAL DEFAULT ${LIMIT_USD}, free_until TEXT, name TEXT
);
CREATE TABLE IF NOT EXISTS gifts (
  code_hash TEXT PRIMARY KEY, plan TEXT NOT NULL, uses_left INTEGER NOT NULL, limit_usd REAL, months INTEGER, created_at TEXT NOT NULL, name TEXT, code TEXT
);
CREATE TABLE IF NOT EXISTS waiting (
  id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, plan TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, admitted_at TEXT, person_id TEXT, code TEXT
)`);
// Who a code was made for, and a gift's code itself, so its link can be copied again.
for (const column of ["people ADD COLUMN name TEXT", "gifts ADD COLUMN name TEXT", "gifts ADD COLUMN code TEXT"]) {
  try {
    db.exec(`ALTER TABLE ${column}`);
  } catch {
    // already there
  }
}
type Gift = { code_hash: string; plan: Plan; uses_left: number; limit_usd: number | null; months: number | null; created_at: string; name: string | null; code: string | null };
const one = (where: string, ...v: string[]) => db.prepare(`SELECT * FROM people WHERE ${where}`).get(...v) as Person | undefined;
const many = (where: string, ...v: string[]) => db.prepare(`SELECT * FROM people WHERE ${where}`).all(...v) as Person[];
function set(id: string, fields: Partial<Person>): void {
  const names = Object.keys(fields);
  db.prepare(`UPDATE people SET ${names.map((n) => `${n} = ?`).join(", ")} WHERE id = ?`).run(...Object.values(fields).map((v) => v ?? null), id);
}
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

// What a server's own secrets are made from, so none of them is kept.
const derive = (what: string, id: string) => createHmac("sha256", env("MASTER")).update(`${what}:${id}`).digest("base64url");

function add(plan: Plan, codeHash: string, subscription: string | null = null, limit: number | null = LIMIT_USD, freeUntil: string | null = null, name: string | null = null): Person {
  const id = randomBytes(5).toString("hex");
  db.prepare("INSERT INTO people (id, plan, code_hash, status, subscription, created_at, limit_usd, free_until, name) VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?)")
    .run(id, plan, codeHash, subscription, new Date().toISOString(), limit, freeUntil, name);
  return one("id = ?", id)!;
}

// An error whose message is for the person who sent the request.
const refused = (status: number, message: string) => Object.assign(new Error(message), { status, shown: true });

// What a code given away allows: its own monthly limit, so it costs at most
// that ("none": no limit), and, with months, an end, after which it stops like
// a cancelled subscription.
function terms(plan: string, dollars?: string, months?: string): { plan: Plan; limit: number | null; months: number | null } {
  if (plan !== "plus" && plan !== "plusplus") throw refused(400, "The plan is plus or plusplus.");
  const limit = dollars === undefined ? LIMIT_USD : dollars === "none" ? null : Number(dollars);
  if (limit !== null && !(limit >= (keysAt() === "vercel" ? 1 : 0) && limit <= 50)) throw refused(400, `The monthly limit is in dollars, ${keysAt() === "vercel" ? 1 : 0} to 50.`);
  const count = months === undefined ? null : Number(months);
  if (count !== null && !(Number.isInteger(count) && count > 0)) throw refused(400, "Months is a whole number above 0.");
  return { plan, limit, months: count };
}

// A code of one person's own, given away.
async function invite(plan: string, dollars?: string, months?: string, name: string | null = null): Promise<{ person: Person; code: string }> {
  const t = terms(plan, dollars, months);
  if (t.plan === "plusplus" && full()) throw refused(402, "All Tabellar++ servers are taken for now. Try again later.");
  const until = t.months === null ? null : new Date(Date.now() + t.months * 30 * DAY).toISOString();
  const code = randomBytes(32).toString("base64url");
  const person = add(t.plan, hash(code), null, t.limit, until, name);
  if (t.plan === "plusplus") await makeServer(person.id);
  return { person, code };
}

// A gift: a short code to hand to a friend, good once. Whoever enters it gets
// a code of their own, as if invited, and the gift is gone.
const GIFT_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const giftForm = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");
function gift(plan: string, howMany: string, dollars?: string, months?: string, name: string | null = null): string[] {
  const t = terms(plan, dollars, months);
  const count = Number(howMany || "1");
  if (!(Number.isInteger(count) && count > 0 && count <= 100)) throw refused(400, "How many is a whole number, 1 to 100.");
  return Array.from({ length: count }, () => {
    const code = [...randomBytes(12)].map((b) => GIFT_LETTERS[b & 31]).join("").match(/.{4}/g)!.join("-");
    db.prepare("INSERT INTO gifts (code_hash, plan, uses_left, limit_usd, months, created_at, name, code) VALUES (?, ?, 1, ?, ?, ?, ?, ?)")
      .run(hash(giftForm(code)), t.plan, t.limit, t.months, new Date().toISOString(), name, code);
    return code;
  });
}
const giftLink = (code: string) => `${env("PUBLIC_URL")}/g/${code}`;
const giftOf = (code: string) => db.prepare("SELECT * FROM gifts WHERE code_hash = ?").get(hash(giftForm(code))) as Gift | undefined;
async function redeem(code: string, only?: Plan): Promise<{ person: Person; code: string } | undefined> {
  if (giftForm(code).length !== 12) return undefined;
  const g = giftOf(code);
  if (!g) return undefined;
  if (only && g.plan !== only) throw refused(400, `This code is for Tabellar++, which runs in a browser. Open ${giftLink(code)} instead.`);
  if (db.prepare("UPDATE gifts SET uses_left = uses_left - 1 WHERE code_hash = ? AND uses_left > 0").run(g.code_hash).changes !== 1) {
    throw refused(404, "This code has already been used.");
  }
  try {
    return await invite(g.plan, g.limit_usd === null ? "none" : String(g.limit_usd), g.months === null ? undefined : String(g.months), g.name);
  } catch (e) {
    db.prepare("UPDATE gifts SET uses_left = uses_left + 1 WHERE code_hash = ?").run(g.code_hash);
    throw e;
  }
}

// ── The waiting list ────────────────────────────────────────────────────────

// While payments are off, anyone can ask to join with an email address; the
// dashboard lets them in with one tap. Their browser keeps a token that opens
// the page saying where they stand, and, once they are in, their Tabellar++
// server (where they make a passkey) or Tabellar+'s install line. Nothing is
// sent to the address: it is how the dashboard tells who asked.
type Waiting = { id: string; email: string; plan: Plan; token_hash: string; created_at: string; admitted_at: string | null; person_id: string | null; code: string | null };
const MOST_WAITING = 500;
const EMAIL = /^[^\s@<>()",;]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,24}$/i;
const joins = new Map<string, number[]>();

function join(email: string, plan: string, from: string, now = Date.now()): string {
  if (env("PADDLE_CLIENT_TOKEN")) throw refused(400, "Choose a plan above instead.");
  const address = email.trim().toLowerCase();
  if (!EMAIL.test(address)) throw refused(400, "That does not look like an email address.");
  if (plan !== "plus" && plan !== "plusplus") throw refused(400, "The plan is plus or plusplus.");
  // Five a day from one address, so the list is not filled by one script.
  const recent = (joins.get(from) ?? []).filter((t) => t > now - DAY);
  if (recent.length >= 5) throw refused(429, "Too many from here today. Try again tomorrow.");
  if ((db.prepare("SELECT count(*) AS n FROM waiting WHERE admitted_at IS NULL").get() as { n: number }).n >= MOST_WAITING) throw refused(429, "The list is full for now. Try again in a few weeks.");
  if (db.prepare("SELECT 1 FROM waiting WHERE email = ?").get(address)) throw refused(409, "This address is on the list already. The page you were shown then says where it stands.");
  joins.set(from, [...recent, now]);
  const token = randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO waiting (id, email, plan, token_hash, created_at) VALUES (?, ?, ?, ?, ?)").run(randomBytes(5).toString("hex"), address, plan, hash(token), new Date(now).toISOString());
  return token;
}

// Lets one person in, on the plan they asked for and the usual limit.
async function admit(id: string, dollars?: string): Promise<void> {
  const w = db.prepare("SELECT * FROM waiting WHERE id = ?").get(id) as Waiting | undefined;
  if (!w) throw refused(404, "No such person on the list.");
  if (w.admitted_at) return;
  if (w.plan === "plusplus") {
    const { person } = await invite("plusplus", dollars, undefined, w.email);
    db.prepare("UPDATE waiting SET admitted_at = ?, person_id = ? WHERE id = ?").run(new Date().toISOString(), person.id, id);
  } else {
    const [code] = gift("plus", "1", dollars, undefined, w.email);
    db.prepare("UPDATE waiting SET admitted_at = ?, code = ? WHERE id = ?").run(new Date().toISOString(), code, id);
  }
}

// Where one person on the list stands, for the page their token opens.
function standing(token: string): { state: "waiting"; ahead: number } | { state: "making" } | { state: "in"; plan: Plan; link: string } | { state: "gone" } {
  const w = token.length >= 32 ? (db.prepare("SELECT * FROM waiting WHERE token_hash = ?").get(hash(token)) as Waiting | undefined) : undefined;
  if (!w) return { state: "gone" };
  if (!w.admitted_at) return { state: "waiting", ahead: (db.prepare("SELECT count(*) AS n FROM waiting WHERE admitted_at IS NULL AND created_at < ?").get(w.created_at) as { n: number }).n };
  if (w.code) return { state: "in", plan: "plus", link: giftLink(w.code) };
  const p = w.person_id ? one("id = ?", w.person_id) : undefined;
  if (!p || p.status !== "active") return { state: "gone" };
  return p.machine ? { state: "in", plan: "plusplus", link: serverLink(p) } : { state: "making" };
}

// Swapped by `check`.
const wire = { fetch: (url: string, init: RequestInit) => fetch(url, { ...init, signal: AbortSignal.timeout(60_000) }), docker: dockerApi };

async function call(base: string, token: string, method: string, path: string, body?: unknown, fine: number[] = []): Promise<any> {
  const r = await wire.fetch(`${base}${path}`, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  if (!r.ok && !fine.includes(r.status)) throw Object.assign(new Error(`${method} ${path}: ${r.status} ${text.slice(0, 200)}`), { status: r.status });
  return r.ok && text ? JSON.parse(text) : null;
}

// ── Model keys ──────────────────────────────────────────────────────────────

// New keys are made at Vercel's AI Gateway when VERCEL_TOKEN is set, else at
// OpenRouter. A key is changed and deleted where it was made.
const keysAt = (): Where => (env("VERCEL_TOKEN") ? "vercel" : "openrouter");
const BASE_URL: Record<Where, string> = { vercel: "https://ai-gateway.vercel.sh/v1", openrouter: "https://openrouter.ai/api/v1" };
const openRouter = (method: string, path: string, body?: unknown, fine?: number[]) => call("https://openrouter.ai/api/v1", env("OPENROUTER_MANAGEMENT_KEY"), method, path, body, fine);
const vercel = (method: string, path: string, body?: unknown, fine?: number[]) => {
  const team = env("VERCEL_TEAM") ? `${path.includes("?") ? "&" : "?"}teamId=${encodeURIComponent(env("VERCEL_TEAM"))}` : "";
  return call("https://api.vercel.com", env("VERCEL_TOKEN"), method, `${path}${team}`, body, fine);
};

const keys = {
  // A null limit: none.
  async make(where: Where, name: string, limit: number | null): Promise<{ key: string; id: string }> {
    if (where === "openrouter") {
      const r = await openRouter("POST", "/keys", limit === null ? { name } : { name, limit, limit_reset: "monthly", include_byok_in_limit: true });
      return { key: r.key, id: r.data.hash };
    }
    const r = await vercel("POST", "/v1/api-keys", { purpose: "ai-gateway", name, ...(limit === null ? {} : { aiGatewayQuota: { limitAmount: limit, refreshPeriod: "monthly" } }) });
    return { key: r.apiKeyString, id: r.apiKey.id };
  },
  // What is left of this month's limit, or null when the key is gone.
  async left(where: Where, id: string): Promise<number | null> {
    if (where === "openrouter") {
      const r = await openRouter("GET", `/keys/${id}`, undefined, [404]);
      return r ? Number(r.data.limit ?? 0) - Number(r.data.usage_monthly ?? 0) : null;
    }
    const r = await vercel("GET", `/ai-gateway/budgets/list?scopeType=api-key&scopeId=${encodeURIComponent(id)}`, undefined, [404]);
    const b = (r?.budgets as { scopeId: string; limitAmount: number; currentSpend: number }[] | undefined)?.find((x) => x.scopeId === id);
    return b ? Number(b.limitAmount) - Number(b.currentSpend) : null;
  },
  limit: (where: Where, id: string, limit: number) =>
    where === "openrouter" ? openRouter("PATCH", `/keys/${id}`, { limit }, [404]) : vercel("PATCH", `/api-keys/${id}/quota`, { limitAmount: limit, refreshPeriod: "monthly" }, [404]),
  remove: (where: Where, id: string) => (where === "openrouter" ? openRouter("DELETE", `/keys/${id}`, undefined, [404]) : vercel("DELETE", `/v1/api-keys/${id}`, undefined, [404])),
};

// The key is shown once and kept only by its id, so asking again makes a new
// one and deletes the last. What was spent this month goes with the old key,
// so the new one gets what is left of the limit.
// One at a time for each person, or two askings at once would leave two keys.
const asking = new Map<string, Promise<unknown>>();
function modelKey(id: string): Promise<{ key: string; baseUrl: string }> {
  const run = (asking.get(id) ?? Promise.resolve()).catch(() => {}).then(() => newKey(one("id = ?", id)!));
  asking.set(id, run);
  return run;
}

async function newKey(p: Person): Promise<{ key: string; baseUrl: string }> {
  if (p.status !== "active") throw Object.assign(new Error("This subscription has ended."), { status: 402 });
  const where = keysAt();
  let left = p.limit_usd;
  if (left !== null && p.key_hash && p.key_where) {
    const was = await keys.left(p.key_where, p.key_hash);
    if (was !== null) left = Math.max(0, Math.min(left, was));
  }
  // Vercel's smallest budget is a dollar.
  if (where === "vercel" && left !== null && left < 1) throw Object.assign(new Error("This month's Tabellar+ allowance is used up. It comes back on the 1st."), { status: 402 });
  if (p.key_hash && p.key_where) await keys.remove(p.key_where, p.key_hash);
  set(p.id, { key_hash: null, key_where: null });
  const made = await keys.make(where, `tabellar ${p.id}`, left === null ? null : Math.floor(left * 100) / 100);
  set(p.id, { key_hash: made.id, key_where: where });
  return { key: made.key, baseUrl: BASE_URL[where] };
}

// A key made in the middle of a month has the rest of that month's limit; from
// the first of the next it has the whole.
async function renewLimits(): Promise<void> {
  for (const p of many("status = 'active' AND key_hash IS NOT NULL AND limit_usd IS NOT NULL")) await keys.limit(p.key_where!, p.key_hash!, p.limit_usd!);
}

// ── Servers ─────────────────────────────────────────────────────────────────

// Every Tabellar++ server is a container on this machine, beside this service
// and Caddy, which gives each its name and certificate (plus/Caddyfile). Each
// has a network of its own that only Caddy joins: none can reach another.
function dockerApi(method: string, path: string, body?: unknown): Promise<{ status: number; data: any }> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: env("DOCKER_SOCKET", "/var/run/docker.sock"), path, method, headers: { "Content-Type": "application/json" } }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => {
        let data: unknown = text;
        try {
          data = text ? JSON.parse(text) : null;
        } catch {}
        resolve({ status: res.statusCode ?? 0, data });
      });
    });
    req.on("error", reject);
    req.setTimeout(120_000, () => req.destroy(new Error("Docker did not answer")));
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function docker(method: string, path: string, body?: unknown, fine: number[] = []): Promise<any> {
  const r = await wire.docker(method, path, body);
  if (r.status >= 300 && !fine.includes(r.status)) throw Object.assign(new Error(`docker ${method} ${path}: ${r.status} ${JSON.stringify(r.data).slice(0, 200)}`), { status: r.status });
  return r.status < 300 ? r.data : null;
}

const CADDY = () => env("CADDY", "caddy");
// Servers are named under the service's own name: tabellar-<id>.plus.example.com.
const domain = () => env("DOMAIN") || new URL(env("PUBLIC_URL", "https://plus.invalid")).host;
const hostOf = (p: Person) => `${p.app}.${domain()}`;

function containerConfig(p: Person, image: string) {
  return {
    Image: image,
    Env: Object.entries({
      TABELLAR_HOME: "/data", HOME: "/home/node", TABELLAR_PUBLIC_URL: `https://${hostOf(p)}`, TABELLAR_PLUS_URL: env("PUBLIC_URL"),
      TABELLAR_MICROSOFT_RETURN: `${env("PUBLIC_URL")}/oauth/microsoft`,
      TABELLAR_PASSPHRASE: derive("passphrase", p.id), TABELLAR_FIRST_CODE: derive("first", p.id), TABELLAR_PLUS_CODE: derive("code", p.id),
    }).map(([k, v]) => `${k}=${v}`),
    HostConfig: {
      Binds: [`${p.app}:/data`], NetworkMode: p.app, RestartPolicy: { Name: "unless-stopped" },
      Memory: 512 * 1024 * 1024, NanoCpus: 1_000_000_000, LogConfig: { Type: "local", Config: { "max-size": "10m" } },
    },
    NetworkingConfig: { EndpointsConfig: { [p.app!]: { Aliases: [hostOf(p)] } } },
  };
}

async function startContainer(p: Person, image: string): Promise<string> {
  const there = await docker("GET", `/containers/${p.app}/json`, undefined, [404]);
  const id = there?.Id ?? (await docker("POST", `/containers/create?name=${p.app}`, containerConfig(p, image))).Id;
  await docker("POST", `/containers/${p.app}/start`, undefined, [304]);
  return id;
}

// Make what is missing, so a step that failed is taken up again.
const making = new Set<string>();
async function makeServer(id: string): Promise<void> {
  if (making.has(id)) return;
  making.add(id);
  try {
    let p = one("id = ?", id)!;
    if (p.machine || p.status !== "active" || p.plan !== "plusplus") return;
    if (!p.app) {
      set(id, { app: `tabellar-${id}` });
      p = one("id = ?", id)!;
    }
    if (!(await docker("GET", `/networks/${p.app}`, undefined, [404]))) await docker("POST", "/networks/create", { Name: p.app, Driver: "bridge" });
    await docker("POST", `/networks/${p.app}/connect`, { Container: CADDY() }, [403, 409]);
    await docker("POST", "/volumes/create", { Name: p.app });
    set(id, { machine: await startContainer(p, env("IMAGE", "tabellar-hosted")), error: null });
  } catch (e) {
    console.error(`[server ${id}]`, (e as Error).message);
    set(id, { error: (e as Error).message.slice(0, 300) });
  } finally {
    making.delete(id);
  }
}

// A new container on the same volume, one server after another.
async function updateServers(image: string): Promise<void> {
  for (const p of many("machine IS NOT NULL")) {
    await docker("DELETE", `/containers/${p.app}?force=true`, undefined, [404]);
    set(p.id, { machine: await startContainer(p, image) });
    console.log(`${p.app}: updated`);
  }
}

async function removeServer(p: Person): Promise<void> {
  await docker("DELETE", `/containers/${p.app}?force=true`, undefined, [404]);
  await docker("DELETE", `/volumes/${p.app}`, undefined, [404]);
  await docker("POST", `/networks/${p.app}/disconnect`, { Container: CADDY(), Force: true }, [403, 404]);
  await docker("DELETE", `/networks/${p.app}`, undefined, [404]);
}

// ── Beginning and ending ────────────────────────────────────────────────────

// The model stops at once: an OpenRouter key is turned off, a Vercel key
// deleted (a new one is made when the code is pasted again). The server stays,
// to move out of, until ends_at.
async function end(p: Person): Promise<void> {
  if (p.status === "ended") return;
  set(p.id, { status: "ended", ends_at: new Date(Date.now() + KEEP_DAYS * DAY).toISOString() });
  if (p.key_hash && p.key_where === "openrouter") await openRouter("PATCH", `/keys/${p.key_hash}`, { disabled: true }, [404]);
  if (p.key_hash && p.key_where === "vercel") {
    await keys.remove("vercel", p.key_hash);
    set(p.id, { key_hash: null, key_where: null });
  }
}

async function resume(p: Person): Promise<void> {
  if (p.status === "active") return;
  set(p.id, { status: "active", ends_at: null });
  if (p.key_hash && p.key_where === "openrouter") await openRouter("PATCH", `/keys/${p.key_hash}`, { disabled: false }, [404]);
}

async function sweep(now = Date.now()): Promise<void> {
  for (const p of many("status = 'active' AND free_until < ?", new Date(now).toISOString())) await end(p);
  for (const p of many("status = 'active' AND plan = 'plusplus' AND machine IS NULL")) await makeServer(p.id);
  for (const p of many("status = 'ended' AND ends_at < ?", new Date(now).toISOString())) {
    if (p.app) await removeServer(p);
    if (p.key_hash && p.key_where) await keys.remove(p.key_where, p.key_hash);
    db.prepare("DELETE FROM people WHERE id = ?").run(p.id);
  }
}

// The code a server was made with is its own, beside the one its owner holds.
function byCode(code: string): Person | undefined {
  if (code.length < 32) return undefined;
  const p = one("code_hash = ?", hash(code));
  if (p) return p;
  return many("plan = 'plusplus'").find((x) => timingSafeEqual(createHash("sha256").update(derive("code", x.id)).digest(), createHash("sha256").update(code).digest()));
}

// ── Payments (Paddle) ───────────────────────────────────────────────────────

function signed(header: string, raw: Buffer, now = Date.now()): boolean {
  const parts = header.split(";").map((x) => x.split("="));
  const ts = parts.find(([k]) => k === "ts")?.[1] ?? "";
  if (!env("PADDLE_WEBHOOK_SECRET") || !/^\d+$/.test(ts) || Math.abs(now / 1000 - Number(ts)) > 300) return false;
  const want = createHmac("sha256", env("PADDLE_WEBHOOK_SECRET")).update(`${ts}:`).update(raw).digest();
  return parts.some(([k, v]) => k === "h1" && v?.length === 64 && timingSafeEqual(Buffer.from(v, "hex"), want));
}

type Event = { event_type?: string; occurred_at?: string; data?: { id?: string; status?: string; items?: { price?: { id?: string } }[]; custom_data?: { code_hash?: string } | null } };

// Events can come twice and out of order: one older than what was seen is dropped.
async function paid(e: Event): Promise<void> {
  if (!e.event_type?.startsWith("subscription.") || !e.data?.id || !e.occurred_at) return;
  const price = e.data.items?.[0]?.price?.id;
  const plan: Plan | null = price && price === env("PADDLE_PRICE_PLUSPLUS") ? "plusplus" : price && price === env("PADDLE_PRICE_PLUS") ? "plus" : null;
  const on = ["active", "trialing", "past_due"].includes(e.data.status ?? "");
  let p = one("subscription = ?", e.data.id);
  if (!p) {
    const codeHash = e.data.custom_data?.code_hash ?? "";
    if (!on || !plan || !/^[0-9a-f]{64}$/.test(codeHash)) return;
    if (one("code_hash = ?", codeHash)) throw new Error(`A second subscription for one code: ${e.data.id}`);
    p = add(plan, codeHash, e.data.id);
  }
  if (p.seen_at && p.seen_at > e.occurred_at) return;
  set(p.id, { seen_at: e.occurred_at, ...(plan && plan === "plusplus" ? { plan } : {}) });
  if (on) await resume(one("id = ?", p.id)!);
  else await end(p);
  if (on) void makeServer(p.id);
}

// ── Telegram bots in one tap ────────────────────────────────────────────────

// Our bot manages the bots people make with one tap (Telegram's managed bots).
// A Tabellar says which username it will offer and the hash of a secret; once
// Telegram says that bot exists, the Tabellar with the secret gets its token,
// once. Nothing of it is written down, and what is not claimed in 15 minutes
// is forgotten.
const telegram = (method: string, body: unknown) => call(`https://api.telegram.org/bot${env("TELEGRAM_MANAGER_TOKEN")}`, "", "POST", `/${method}`, body).then((r) => r?.result);
const expected = new Map<string, { claim: string; until: number; bot?: number }>();
const BOT_NAME = /^tabellar_[0-9a-f]{10}_bot$/;

function forgetOld(): void {
  for (const [k, v] of expected) if (v.until < Date.now()) expected.delete(k);
}

function expect(username: string, claim: string): string {
  forgetOld();
  if (!env("TELEGRAM_MANAGER") || !BOT_NAME.test(username) || claim.length < 40 || expected.has(username) || expected.size > 2000) throw Object.assign(new Error("Not now"), { status: 400 });
  expected.set(username, { claim: hash(claim), until: Date.now() + 15 * 60_000 });
  return `https://t.me/newbot/${env("TELEGRAM_MANAGER")}/${username}?name=Tabellar`;
}

function made(update: { managed_bot?: { bot?: { id?: number; username?: string } } }): void {
  const bot = update.managed_bot?.bot;
  const e = expected.get(String(bot?.username ?? ""));
  if (e && bot?.id) e.bot = bot.id;
}

async function claimed(username: string, claim: string): Promise<string | null> {
  const e = expected.get(username);
  if (!e || e.until < Date.now() || !timingSafeEqual(Buffer.from(e.claim), Buffer.from(hash(claim)))) throw Object.assign(new Error("Unknown"), { status: 404 });
  if (!e.bot) return null;
  expected.delete(username);
  return telegram("getManagedBotToken", { user_id: e.bot });
}

// ── Telegram where it is blocked ────────────────────────────────────────────

// Some networks (in the UAE, at some universities) cut off Telegram's bot
// service while the rest of the internet works. A Tabellar there that asked
// for it reaches its own bot through here: the request is passed on as it is,
// only to api.telegram.org, only the methods Tabellar uses, and nothing of it
// is written down.
const RELAYED = new Set(["getMe", "deleteWebhook", "setMyCommands", "getUpdates", "sendMessage", "editMessageText", "editMessageReplyMarkup", "answerCallbackQuery", "sendChatAction", "deleteMessage", "sendDocument", "getFile"]);
// An attachment the user pressed for goes as a form, up to 20 MB.
const FILE_MOST = 20 * 1_048_576;
const RELAY_PATH = /^\/tg\/bot(\d{5,20}:[\w-]{30,60})\/(\w+)$/;
// A voice note the user sent, fetched to be turned into text: Telegram's file
// address, read only, the size Telegram lets a bot fetch.
const RELAY_FILE = /^\/tg\/file\/bot(\d{5,20}:[\w-]{30,60})\/([\w-]{1,40}\/[\w.-]{1,80})$/;
const relayWire = { fetch: (url: string, init: RequestInit) => fetch(url, { ...init, signal: AbortSignal.timeout(75_000) }) };

async function relay(req: IncomingMessage, token: string, method: string): Promise<{ status: number; body: string }> {
  if (!RELAYED.has(method)) return { status: 404, body: JSON.stringify({ ok: false, error_code: 404, description: "Not relayed" }) };
  const file = method === "sendDocument";
  const type = String(req.headers["content-type"] ?? "");
  if (file && !/^multipart\/form-data;\s*boundary=/i.test(type)) return { status: 400, body: JSON.stringify({ ok: false, error_code: 400, description: "A file goes as a form" }) };
  const body = await bodyOf(req, file ? FILE_MOST : 64_000);
  const r = await relayWire.fetch(`https://api.telegram.org/bot${token}/${method}`, { method: "POST", headers: { "Content-Type": file ? type : "application/json" }, body: file ? new Uint8Array(body) : body.length ? body.toString("utf8") : "{}", redirect: "error" });
  return { status: r.status, body: await r.text() };
}

async function relayFile(token: string, path: string): Promise<{ status: number; body: Buffer }> {
  const r = await relayWire.fetch(`https://api.telegram.org/file/bot${token}/${path}`, { method: "GET", redirect: "error" });
  const body = Buffer.from(await r.arrayBuffer());
  return body.length > FILE_MOST ? { status: 413, body: Buffer.from("Too large") } : { status: r.status, body };
}

// ── The dashboard ───────────────────────────────────────────────────────────

// One secret opens it, made from MASTER; `admin` prints the link that holds it.
const adminSecret = () => derive("admin", "dashboard");
function isAdmin(req: IncomingMessage): boolean {
  const got = String(req.headers.authorization ?? "").replace(/^Bearer /, "");
  const want = adminSecret();
  return got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

// A Tabellar++ server's link: its sign-in page, where the first passkey is
// made with the code in it, and later the address it is opened at.
const serverLink = (p: Person) => `https://${hostOf(p)}/?code=${derive("first", p.id)}`;

// Everyone given a plan, and the codes not used yet, newest first.
function overview() {
  const unused = db.prepare("SELECT * FROM gifts WHERE uses_left > 0 ORDER BY created_at DESC").all() as Gift[];
  return {
    keys: env("VERCEL_TOKEN") ? "Vercel" : env("OPENROUTER_MANAGEMENT_KEY") ? "OpenRouter" : null,
    servers: { used: many("plan = 'plusplus'").length, max: MAX_SERVERS },
    people: many("1 = 1 ORDER BY created_at DESC").map((p) => ({
      id: p.id, name: p.name, plan: p.plan, status: p.status, limit: p.limit_usd, until: p.free_until, ends_at: p.ends_at, paid: !!p.subscription,
      link: p.app && p.status === "active" ? serverLink(p) : null, using: !!p.key_hash || !!p.machine, error: p.error, created_at: p.created_at,
    })),
    codes: unused.map((g) => ({ id: g.code_hash.slice(0, 10), name: g.name, plan: g.plan, limit: g.limit_usd, months: g.months, created_at: g.created_at, link: g.code ? giftLink(g.code) : null })),
    waiting: (db.prepare("SELECT * FROM waiting WHERE admitted_at IS NULL ORDER BY created_at").all() as Waiting[]).map((w) => ({ id: w.id, email: w.email, plan: w.plan, created_at: w.created_at })),
  };
}

async function adminCall(what: string, b: Record<string, unknown>): Promise<unknown> {
  const text = (v: unknown) => (v === undefined || v === null || v === "" ? undefined : String(v));
  if (what === "overview") return overview();
  // One link for one person. Tabellar+ is a code that works once, entered when
  // Tabellar is installed; Tabellar++ is a server made now, opened from its link.
  if (what === "make") {
    const name = text(b.name)?.slice(0, 60) ?? null;
    if (b.plan === "plusplus") {
      const { person } = await invite("plusplus", text(b.dollars), text(b.months), name);
      return { link: serverLink(one("id = ?", person.id)!) };
    }
    return { link: giftLink(gift(String(b.plan ?? ""), "1", text(b.dollars), text(b.months), name)[0]) };
  }
  if (what === "admit") return void (await admit(String(b.id ?? ""), text(b.dollars)));
  if (what === "drop") return void db.prepare("DELETE FROM waiting WHERE id = ? AND admitted_at IS NULL").run(String(b.id ?? ""));
  if (what === "end") {
    const id = String(b.id ?? "");
    const p = one("id = ?", id);
    if (p) return void (await end(p));
    if (/^[0-9a-f]{10}$/.test(id) && db.prepare("UPDATE gifts SET uses_left = 0 WHERE substr(code_hash, 1, 10) = ?").run(id).changes) return;
    throw refused(404, "No such person or code.");
  }
  throw refused(404, "Not found");
}

// ── The service ─────────────────────────────────────────────────────────────

const full = () => many("plan = 'plusplus'").length >= MAX_SERVERS;

async function bodyOf(req: IncomingMessage, max: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) throw Object.assign(new Error("Too large"), { status: 413 });
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

const HEADERS = { "Strict-Transport-Security": "max-age=31536000", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" };

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://plus");
  const send = (status: number, body: string, type = "text/html; charset=utf-8", extra: Record<string, string> = {}) => {
    res.writeHead(status, { ...HEADERS, "Content-Type": type, ...extra });
    res.end(body);
  };
  const json = (status: number, body: unknown) => send(status, JSON.stringify(body), "application/json");
  try {
    if (req.method === "POST" && url.pathname === "/paddle") {
      const raw = await bodyOf(req, 1_000_000);
      if (!signed(String(req.headers["paddle-signature"] ?? ""), raw)) return json(401, { error: "Wrong signature" });
      await paid(JSON.parse(raw.toString("utf8")) as Event);
      return json(200, { ok: true });
    }
    if (req.method === "POST" && url.pathname === "/telegram") {
      const secret = String(req.headers["x-telegram-bot-api-secret-token"] ?? "");
      const want = derive("telegram", "webhook");
      if (secret.length !== want.length || !timingSafeEqual(Buffer.from(secret), Buffer.from(want))) return json(401, { error: "No" });
      made(JSON.parse((await bodyOf(req, 100_000)).toString("utf8")));
      return json(200, { ok: true });
    }
    const relayed = req.method === "POST" ? RELAY_PATH.exec(url.pathname) : null;
    if (relayed) {
      const r = await relay(req, relayed[1], relayed[2]);
      return send(r.status, r.body, "application/json");
    }
    const file = req.method === "GET" ? RELAY_FILE.exec(url.pathname) : null;
    if (file) {
      const r = await relayFile(file[1], file[2]);
      res.writeHead(r.status, { ...HEADERS, "Content-Type": "application/octet-stream" });
      return void res.end(r.body);
    }
    if (req.method === "POST" && url.pathname.startsWith("/api/telegram/")) {
      const b = JSON.parse((await bodyOf(req, 4096)).toString("utf8") || "{}");
      if (url.pathname === "/api/telegram/expect") return json(200, { link: expect(String(b.username ?? ""), String(b.claim ?? "")) });
      if (url.pathname === "/api/telegram/claim") {
        const token = await claimed(String(b.username ?? ""), String(b.claim ?? ""));
        return json(token ? 200 : 202, token ? { token } : { waiting: true });
      }
    }
    if (req.method === "POST" && url.pathname === "/api/join") {
      const b = JSON.parse((await bodyOf(req, 4096)).toString("utf8") || "{}");
      const from = String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() || req.socket.remoteAddress || "";
      return json(200, { token: join(String(b.email ?? ""), String(b.plan ?? ""), from) });
    }
    if (req.method === "POST" && url.pathname === "/api/waiting") {
      return json(200, standing(String(JSON.parse((await bodyOf(req, 4096)).toString("utf8") || "{}").token ?? "")));
    }
    if (url.pathname === "/wait") {
      const nonce = randomBytes(16).toString("base64");
      return send(200, waitPage(nonce), undefined, { "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'` });
    }
    if (req.method === "POST" && url.pathname === "/api/redeem") {
      const r = await redeem(String(JSON.parse((await bodyOf(req, 4096)).toString("utf8") || "{}").code ?? ""));
      if (!r) return json(404, { error: "That code is not right. Check it and try again." });
      const p = one("id = ?", r.person.id)!;
      return json(200, { plan: p.plan, code: r.code, link: p.app ? serverLink(p) : null });
    }
    if (req.method === "POST" && (url.pathname === "/api/key" || url.pathname === "/api/status")) {
      const code = String(JSON.parse((await bodyOf(req, 4096)).toString("utf8") || "{}").code ?? "");
      // In Tabellar, a gift's code works where a person's own does.
      const given = !byCode(code) && url.pathname === "/api/key" ? await redeem(code, "plus") : undefined;
      const p = given?.person ?? byCode(code);
      if (!p) return json(404, { error: "That is not a Tabellar+ code, or the payment has not arrived yet." });
      if (url.pathname === "/api/status") {
        const left = p.status === "active" && p.key_hash && p.key_where ? await keys.left(p.key_where, p.key_hash).catch(() => null) : null;
        return json(200, { plan: p.plan, status: p.status, ends_at: p.ends_at, limit: p.limit_usd, until: p.free_until, left, link: p.status === "active" && p.machine ? serverLink(p) : null });
      }
      if (p.status !== "active") return json(402, { error: "This subscription has ended." });
      return json(200, { ...(await modelKey(p.id)), ...MODELS, ...(given ? { code: given.code } : {}) });
    }
    if (url.pathname === "/api/models") return json(200, { ...MODELS, telegram: !!env("TELEGRAM_MANAGER") });
    if (url.pathname.startsWith("/g/")) {
      const code = decodeURIComponent(url.pathname.slice(3));
      const g = giftForm(code).length === 12 ? giftOf(code) : undefined;
      const nonce = randomBytes(16).toString("base64");
      return send(g ? 200 : 404, giftPage(nonce, g && { plan: g.plan, code: giftForm(code).match(/.{4}/g)!.join("-"), used: g.uses_left < 1 }), undefined, {
        "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'`,
      });
    }
    // Caddy asks before it gets a certificate for a name.
    if (url.pathname === "/caddy") {
      const name = url.searchParams.get("domain") ?? "";
      return json(name === domain() || many("app IS NOT NULL").some((p) => hostOf(p) === name) ? 200 : 404, {});
    }
    if (url.pathname === "/oauth/microsoft") {
      // Back to the server that began the sign-in. It alone knows the rest of
      // what makes the code worth anything (PKCE).
      const host = (url.searchParams.get("state") ?? "").split(".").slice(2).join(".");
      if (!many("app IS NOT NULL").some((p) => hostOf(p) === host)) return send(400, page("Sign-in", "<h1>That sign-in did not begin here</h1>"));
      return send(302, "", "text/plain", { Location: `https://${host}/oauth/callback?${url.searchParams}` });
    }
    if (url.pathname === "/" || url.pathname === "/plus" || url.pathname === "/plusplus") {
      const pick = url.pathname === "/" ? undefined : (url.pathname.slice(1) as Plan);
      return send(200, checkoutPage({ pick, full: full(), token: env("PADDLE_CLIENT_TOKEN"), sandbox: env("PADDLE_SANDBOX") === "1", plus: env("PADDLE_PRICE_PLUS"), plusplus: env("PADDLE_PRICE_PLUSPLUS") }));
    }
    if (req.method === "POST" && url.pathname.startsWith("/api/admin/")) {
      if (!isAdmin(req)) return json(401, { error: "Open the dashboard from its link." });
      const b = JSON.parse((await bodyOf(req, 4096)).toString("utf8") || "{}");
      return json(200, (await adminCall(url.pathname.slice("/api/admin/".length), b)) ?? { ok: true });
    }
    if (url.pathname === "/admin") {
      const nonce = randomBytes(16).toString("base64");
      return send(200, adminPage(nonce), undefined, { "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'` });
    }
    if (url.pathname === "/start") {
      const nonce = randomBytes(16).toString("base64");
      return send(200, startPage(nonce), undefined, { "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'` });
    }
    return send(404, page("Not found", "<h1>Not found</h1>"));
  } catch (e) {
    const status = [400, 401, 402, 404, 409, 413, 429].includes((e as { status?: number }).status ?? 0) ? (e as { status: number }).status : 500;
    const shown = (e as { shown?: boolean }).shown || status === 402;
    // A relayed path holds a bot's token: never written down.
    console.error(`[plus] ${req.method} ${url.pathname.replace(/^\/tg\/.*/, "/tg/...")}:`, (e as Error).message);
    if (!res.headersSent) json(status, { error: shown ? (e as Error).message : "Something went wrong. Try again in a minute." });
  }
});

// ── Commands ────────────────────────────────────────────────────────────────

const [command, argument] = process.argv.slice(2);
if (command === "invite") {
  const { person, code } = await invite(argument ?? "", process.argv[4], process.argv[5]);
  console.log(`${person.id}, ${person.limit_usd === null ? "no limit" : `up to $${person.limit_usd} a month`}${person.free_until ? `, until ${person.free_until.slice(0, 10)}` : ""}\n${code}`);
} else if (command === "gift") {
  for (const code of gift(argument ?? "", process.argv[4] ?? "", process.argv[5], process.argv[6])) console.log(`${code}  ${giftLink(code)}`);
} else if (command === "list") {
  for (const g of db.prepare("SELECT * FROM gifts WHERE uses_left > 0").all() as Gift[]) {
    console.log(["gift", g.plan, g.name ?? "", "not used yet", g.limit_usd === null ? "no limit" : `$${g.limit_usd}`, g.months ? `${g.months} months` : "", g.created_at.slice(0, 10)].join("\t"));
  }
  for (const p of many("1 = 1")) {
    const paid = p.subscription ? "paid" : `free${p.free_until ? ` until ${p.free_until.slice(0, 10)}` : ""}`;
    console.log([p.id, p.plan, p.name ?? "", p.status, p.limit_usd === null ? "no limit" : `$${p.limit_usd}`, paid, p.app ?? "", p.ends_at ?? "", p.error ?? ""].join("\t"));
  }
} else if (command === "end") {
  const p = one("id = ?", argument ?? "");
  const g = p ? undefined : giftOf(argument ?? "");
  if (g) db.prepare("UPDATE gifts SET uses_left = 0 WHERE code_hash = ?").run(g.code_hash);
  else if (p) await end(p);
  else throw new Error("No such id or gift.");
} else if (command === "admin") {
  console.log(`${env("PUBLIC_URL")}/admin#${adminSecret()}`);
} else if (command === "update") {
  await updateServers(argument ?? env("IMAGE"));
} else if (command === "check") {
  await (await import("./check.ts")).check({ relayWire, adminSecret, add, byCode, gift, invite, join, derive, end, expected, hash, hostOf, makeServer, modelKey, one, paid, resume, server, signed, sweep, updateServers, wire });
} else {
  if (env("MASTER").length < 32) throw new Error("MASTER has to be set, at least 32 characters.");
  server.listen(Number(env("PORT", "8080")), () => console.log("Tabellar+ is running."));
  if (env("TELEGRAM_MANAGER_TOKEN")) {
    telegram("setWebhook", { url: `${env("PUBLIC_URL")}/telegram`, secret_token: derive("telegram", "webhook"), allowed_updates: ["managed_bot"] }).catch((e) => console.error("[telegram]", (e as Error).message));
  }
  let month = new Date().getUTCMonth();
  setInterval(() => {
    const now = new Date().getUTCMonth();
    const renewed = now === month ? Promise.resolve() : renewLimits().then(() => void (month = now));
    renewed.then(() => sweep()).catch((e) => console.error("[sweep]", (e as Error).message));
  }, 60_000);
}
