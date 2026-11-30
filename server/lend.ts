// A Mac's local model, used by a Tabellar++ server while the Mac is on.
//
// On Tabellar++ (`borrow`): with it turned on, a model call goes to the Mac
// when the Mac has asked for work in the last 40 seconds, and to the plan's
// cloud model otherwise, or when the Mac is busy, gone or slow. The Mac is
// reached by its own asking: it holds a request open at /lend/next (no
// address of the Mac is needed), runs what it is given on Ollama and posts
// the answer to /lend/done. The link that pairs them holds the token both keep.
//
// On the Mac (`startLending`): the loop that asks, from the link pasted in
// Settings, Plan, at most two calls at a time.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { loadConfig, saveConfig, secrets, slotModel } from "./config.ts";
import type { ChatRequest } from "./llm.ts";

const FRESH_MS = 40_000;
const HOLD_MS = 25_000;
const sha = (s: string) => createHash("sha256").update(s).digest();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── On Tabellar++ ───────────────────────────────────────────────────────────

type Job = { id: string; req: ChatRequest; taken: boolean; done: (r: Response | null) => void };
const jobs: Job[] = [];
const waiting: (() => boolean)[] = [];
let seen = 0;

export const borrowing = () => !!loadConfig().borrow && Date.now() - seen < FRESH_MS;

function wake(): void {
  for (const w of [...waiting]) {
    if (w()) return void waiting.splice(waiting.indexOf(w), 1);
  }
}

function nextJob(ms: number): Promise<Job | null> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const take = () => {
      const job = jobs.find((j) => !j.taken);
      if (!job) return false;
      job.taken = true;
      clearTimeout(timer);
      resolve(job);
      return true;
    };
    if (take()) return;
    waiting.push(take);
    timer = setTimeout(() => {
      if (waiting.includes(take)) waiting.splice(waiting.indexOf(take), 1);
      resolve(null);
    }, ms);
  });
}

// The Mac's answer, or null for the cloud model: not on, the Mac not there or
// two calls already waiting for it, or no answer in time.
export function borrow(req: ChatRequest, signal?: AbortSignal): Promise<Response | null> {
  if (!borrowing() || req.prefill || jobs.filter((j) => !j.taken).length >= 2) return Promise.resolve(null);
  return new Promise((resolve) => {
    const started = Date.now();
    const finish = (r: Response | null) => {
      if (!jobs.includes(job)) return;
      jobs.splice(jobs.indexOf(job), 1);
      clearInterval(timer);
      resolve(r);
    };
    const job: Job = { id: randomBytes(8).toString("hex"), req, taken: false, done: finish };
    const timer = setInterval(() => {
      const late = Date.now() - started;
      if (signal?.aborted || Date.now() - seen > FRESH_MS || (!job.taken && late > 60_000) || late > 280_000) finish(null);
    }, 2000);
    jobs.push(job);
    wake();
  });
}

const tokenOk = (got: string) => {
  const want = secrets.get("lender");
  return !!want && !!got && timingSafeEqual(sha(got), sha(want));
};

// /lend/next and /lend/done, over the public name, with the pairing token.
export async function lendRoute(path: string, bearer: string, body: { take?: boolean; id?: string; status?: number; text?: string }): Promise<{ status: number; data?: unknown }> {
  if (!tokenOk(bearer)) return { status: 401, data: { error: "Not paired" } };
  if (!loadConfig().borrow) return { status: 403, data: { error: "Off" } };
  seen = Date.now();
  if (path === "/lend/next") {
    const job = body.take ? await nextJob(HOLD_MS) : await sleep(HOLD_MS).then(() => null);
    seen = Date.now();
    return job ? { status: 200, data: { id: job.id, req: job.req } } : { status: 204 };
  }
  if (path === "/lend/done") {
    const job = jobs.find((j) => j.id === body.id && j.taken);
    const ok = typeof body.status === "number" && body.status >= 200 && body.status < 300 && typeof body.text === "string";
    job?.done(ok ? new Response(body.text, { status: body.status, headers: { "Content-Type": "application/json" } }) : null);
    return { status: 200, data: { ok: true } };
  }
  return { status: 404, data: { error: "Not found" } };
}

// Settings, Plan on Tabellar++: turned on, it has a link to paste on the Mac.
export function borrowState(origin: string) {
  const token = secrets.get("lender");
  return { on: !!loadConfig().borrow, link: token ? `${origin}/lend/${token}` : null, seenAgo: seen ? Date.now() - seen : null };
}

export function setBorrow(on: boolean, fresh = false): void {
  if (on && (fresh || !secrets.get("lender"))) secrets.set("lender", randomBytes(24).toString("base64url"));
  saveConfig({ ...loadConfig(), borrow: on });
}

// ── On the Mac ──────────────────────────────────────────────────────────────

const lending = { running: false, active: 0, okAt: 0, error: "" };

export function lendState() {
  const to = loadConfig().lendTo;
  return to ? { to: new URL(to).host, okAt: lending.okAt || null, active: lending.active, error: lending.error || null } : null;
}

export function lendTo(link: string | null): void {
  const config = loadConfig();
  if (!link) {
    delete config.lendTo;
    saveConfig(config);
    secrets.delete("lend-to");
    return;
  }
  const m = /^(https:\/\/[^/\s]+)\/lend\/([\w-]{20,})\/?$/.exec(link.trim());
  if (!m) throw new Error("That is not the link from your Tabellar++. It looks like https://.../lend/...");
  secrets.set("lend-to", m[2]);
  saveConfig({ ...config, lendTo: m[1] });
  lending.error = "";
  startLending();
}

// The local model for a call: the slot's own when it is local, else one of
// those Ollama has here.
async function localModel(slot: "careful" | "fast"): Promise<{ baseUrl: string; model: string } | null> {
  const m = slotModel(slot);
  if (m?.format === "ollama") return { baseUrl: m.baseUrl, model: m.model };
  const { ollamaModels, startOllama, recommendedLocalModel, OLLAMA_URL } = await import("./setup.ts");
  let have = await ollamaModels();
  if (!have && (await startOllama())) have = await ollamaModels();
  if (!have?.length) return null;
  const want = recommendedLocalModel(slot);
  return { baseUrl: OLLAMA_URL, model: have.some((x) => x.name === want) ? want : have[0].name };
}

async function run(to: string, token: string, job: { id: string; req: ChatRequest }): Promise<void> {
  let status = 503;
  let text = "";
  try {
    const local = await localModel(job.req.slot ?? "careful");
    if (local) {
      const { chatLocal } = await import("./llm.ts");
      const r = await chatLocal(local.baseUrl, local.model, job.req, AbortSignal.timeout(270_000));
      status = r.status;
      text = await r.text();
    } else lending.error = "No local model on this Mac. Download one under Models.";
  } catch (e) {
    console.error("[lend]", (e as Error).message);
  }
  await fetch(`${to}/lend/done`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ id: job.id, status, text }), signal: AbortSignal.timeout(30_000) }).catch(() => {});
}

export function startLending(): void {
  if (lending.running) return;
  lending.running = true;
  void (async () => {
    for (;;) {
      const to = loadConfig().lendTo;
      const token = secrets.get("lend-to");
      if (!to || !token) break;
      try {
        const r = await fetch(`${to}/lend/next`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ take: lending.active < 2 }),
          signal: AbortSignal.timeout(HOLD_MS + 20_000),
        });
        if (r.status === 401 || r.status === 403) {
          lending.error = r.status === 401 ? "Your Tabellar++ no longer knows this Mac. Paste a new link." : "Turned off on your Tabellar++.";
          await sleep(60_000);
          continue;
        }
        if (!r.ok) throw new Error(`Your Tabellar++ answered ${r.status}.`);
        lending.okAt = Date.now();
        if (lending.error.startsWith("Your Tabellar++") || lending.error.startsWith("Turned off")) lending.error = "";
        if (r.status === 200) {
          const job = (await r.json()) as { id: string; req: ChatRequest };
          lending.active++;
          void run(to, token, job).finally(() => lending.active--);
        }
      } catch (e) {
        lending.error = (e as Error).name === "TimeoutError" ? "" : "Your Tabellar++ could not be reached.";
        await sleep(15_000);
      }
    }
    lending.running = false;
  })();
}
