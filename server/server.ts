// The Tabellar server: serves the interface, the local API, the database
// bridge and the live event stream, on 127.0.0.1 only, and runs the
// background engine (engine.ts), the timer for scheduled sends and snoozed
// mail, the menu bar item (menubar.ts) and Telegram (telegram.ts). Headless
// (`tabellar serve`) has no menu bar item and no macOS notifications.
//
// Access: every request must name this machine as its Host (which defeats DNS
// rebinding) and, when a browser sends an Origin, come from Tabellar's own
// page. API calls carry the access token in an Authorization header, which a
// cross-site page cannot set. The browser gets the token inside index.html,
// which is only served with a session cookie, and the cookie is only handed out
// in exchange for a one-time code minted by `tabellar open`. A Tabellar with a
// public name (access.ts) answers on it too, to passkey sessions only; the
// access token and the codes' own sign-in stay on this machine.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { CONFIG_PATH, KEYCHAIN, MAC, WIN, loadConfig, accessToken, googleClient, openInBrowser } from "./config.ts";
import { db, execute, callRpc, changes, type Change } from "./db.ts";
import type { QuerySpec } from "./query.ts";
import { handleApi } from "./api.ts";
import { handleSetup, refreshPlus, startOllama } from "./setup.ts";
import { signInUrl, finishSignIn } from "./google.ts";
import { finishMicrosoftSignIn, isMicrosoftState, microsoftClientId, microsoftSignInUrl } from "./microsoft.ts";
import { closeInterrupted, sendDueEmails } from "./outbox.ts";
import { modelConfigured, whileUserWaits } from "./llm.ts";

// Routes whose answer the user sits and waits for while a model writes it:
// their requests go before the engine's on a local model (llm.ts).
const USER_WAITS = new Set(["/chat", "/chat/warm", "/draft-email", "/refine-draft", "/briefing/summary", "/briefing/answer", "/automations", "/writing/sample", "/calendar/prep"]);
import { startEngine, windowClosed, windowOpened } from "./engine.ts";
import { connectAccount } from "./accounts.ts";
import { wakeDue } from "./snooze.ts";
import { beat, startKeepAwake } from "./awake.ts";
import { startMenuBar } from "./menubar.ts";
import { CHANNELS, desktop } from "./notify.ts";
import { startTelegram } from "./telegram.ts";
import { startPush } from "./push.ts";
import { startSlack } from "./slack.ts";
import { addPasskey, challenge, checkPasskey, cookieFor, endSession, isFirstCode, isSession, PUBLIC_HEADERS, publicUrl, SESSION_COOKIE, signInPage, startSession } from "./access.ts";
import { spawn } from "node:child_process";

const DIST = fileURLToPath(new URL("../frontend/dist/", import.meta.url));
const MAX_BODY = 50 * 1024 * 1024; // attachments arrive base64-encoded in JSON
const COOKIE = "tabellar_session";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
};

function sameSecret(a: string | undefined, b: string): boolean {
  if (!a || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function cookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

function send(res: ServerResponse, status: number, body: string | Buffer, type = "text/plain; charset=utf-8", extra: Record<string, string> = {}) {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", ...extra });
  res.end(body);
}

function sendJson(res: ServerResponse, status: number, data: unknown) {
  send(res, status, JSON.stringify(data), "application/json");
}

function page(title: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font:16px/1.5 system-ui,-apple-system,sans-serif;max-width:34rem;margin:15vh auto;padding:0 1rem;color:#202124;background:#fff}
code{background:#f1f3f4;padding:.15em .4em;border-radius:4px}@media (prefers-color-scheme:dark){body{color:#e8eaed;background:#202124}code{background:#35363a}}</style>
</head><body><h1>${title}</h1>${body}</body></html>`;
}

async function readBody(req: IncomingMessage, max = MAX_BODY): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw Object.assign(new Error("Request body too large"), { status: 413 });
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

// ── One-time login codes for `tabellar open` ────────────────────────────────

const loginCodes = new Map<string, number>();

function mintLoginCode(): string {
  const code = randomBytes(24).toString("base64url");
  loginCodes.set(code, Date.now() + 5 * 60_000);
  return code;
}

const goodLoginCode = (code: string) => (loginCodes.get(code) ?? 0) > Date.now();

function useLoginCode(code: string): boolean {
  const good = goodLoginCode(code);
  loginCodes.delete(code);
  return good;
}

// ── Sign-in ─────────────────────────────────────────────────────────────────

// Google and Microsoft send the browser back to /oauth/callback; the state
// says which one started it.
// Microsoft sent the browser back without a sign-in. A work or school
// mailbox usually needs its IT to approve Tabellar first (AADSTS65001,
// 90094), which the page on the website is written for; read only is
// approved more readily.
const IT_PAGE = "https://gnasseem.github.io/tabellar/it.html";
function microsoftRefused(said: string, home: string): string {
  const code = said.match(/AADSTS\d+/)?.[0];
  const line = said.split(/\r?\n/)[0].replace(/[<>&"]/g, "").slice(0, 300);
  return `<p>Microsoft said: ${line}</p>
<p>A work or school mailbox often needs its IT to approve an app before anyone can connect it. <a href="${IT_PAGE}">This page</a> is written for them: send them its link${code ? `, and the code ${code}` : ""}.</p>
<p>Read only is approved more readily. Tabellar then sorts your mail and makes your Brief and todos, but cannot send, save drafts in Outlook, archive there or change your calendar. <a href="/oauth/start?provider=microsoft&amp;read=1">Connect read only</a></p>
<p><a href="${home}">Back to Tabellar</a></p>`;
}

async function completeSignIn(code: string, state: string): Promise<boolean> {
  if (isMicrosoftState(state)) {
    const m = await finishMicrosoftSignIn(code, state);
    return connectAccount({ provider: "microsoft", address: m.email, name: m.name, tokenRef: m.tokenRef, readOnly: m.readOnly });
  }
  const g = await finishSignIn(code, state);
  return connectAccount({ provider: "gmail", address: g.email, name: g.name, picture: g.picture, tokenRef: g.tokenRef });
}

// ── Server ──────────────────────────────────────────────────────────────────

export function startServer({ headless = false, stop = () => {} } = {}): Promise<{ port: number; close: () => Promise<void> }> {
  const { port } = loadConfig();
  const token = accessToken();
  const origins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const redirectUri = `http://127.0.0.1:${port}/oauth/callback`;
  const sessionCookie = `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000`;
  const pub = publicUrl();

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    const path = url.pathname;
    try {
      // What is asked for by the public name, or comes from anywhere but this
      // machine, is the internet's.
      const outside = !!pub && (req.headers.host === pub.host || !/^(::ffff:)?127\.|^::1$/.test(req.socket.remoteAddress ?? ""));
      if (outside) for (const [k, v] of Object.entries(PUBLIC_HEADERS)) res.setHeader(k, v);
      if (outside ? req.headers.host !== pub.host : !hosts.has(req.headers.host ?? "")) return send(res, 421, "Wrong host");
      const origin = req.headers.origin;
      if (origin && (outside ? origin !== pub.origin : !origins.has(origin))) return send(res, 403, "Cross-origin requests are not allowed");

      const bearer = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
      const session = outside ? cookie(req, SESSION_COOKIE) : undefined;
      const hasToken = outside ? isSession(bearer) : sameSecret(bearer, token);
      const hasCookie = outside ? isSession(session) : sameSecret(cookie(req, COOKIE), token);

      // The owner's Mac lending its model (lend.ts), with the pairing token.
      if (outside && path.startsWith("/lend/")) {
        if (req.method === "GET") return send(res, 200, "Paste this link in Tabellar on your Mac: Settings, Plan, Your Mac's model.");
        const { lendRoute } = await import("./lend.ts");
        const r = await lendRoute(path, bearer, JSON.parse((await readBody(req)).toString("utf8") || "{}"));
        return r.data === undefined ? send(res, r.status, "") : sendJson(res, r.status, r.data);
      }

      if (outside && path.startsWith("/auth/")) {
        if (req.method !== "POST") return send(res, 405, "POST only");
        const body = JSON.parse((await readBody(req, 16_384)).toString("utf8") || "{}");
        if (path === "/auth/challenge") return sendJson(res, 200, { challenge: challenge() });
        if (path === "/auth/passkey") {
          const code = String(body.code ?? "");
          if (!goodLoginCode(code) && !isFirstCode(code)) return sendJson(res, 401, { error: "This link has been used or has expired." });
          addPasskey(body);
          loginCodes.delete(code);
          res.setHeader("Set-Cookie", cookieFor(startSession()));
          return sendJson(res, 200, { ok: true });
        }
        if (path === "/auth/sign-in") {
          checkPasskey(body);
          res.setHeader("Set-Cookie", cookieFor(startSession()));
          return sendJson(res, 200, { ok: true });
        }
        if (path === "/auth/sign-out" && hasToken) {
          endSession(bearer, !!body.all);
          res.setHeader("Set-Cookie", cookieFor(""));
          return sendJson(res, 200, { ok: true });
        }
        return sendJson(res, 404, { error: "Not found" });
      }

      // Token-only endpoints: the API, the database bridge, the CLI.
      if (path.startsWith("/api/") || path === "/db" || path === "/db/rpc" || path === "/session" || path === "/auth/login-code" || path === "/stop") {
        if (!hasToken) return sendJson(res, 401, { error: "Missing or wrong access token" });
        if (outside && path === "/stop") return sendJson(res, 404, { error: "Not found" });
        if (path === "/auth/login-code" && req.method === "POST") return sendJson(res, 200, { code: mintLoginCode() });
        if (path === "/session" && req.method === "GET") return sendJson(res, 200, { ...(await sessionInfo()), host: { mac: MAC, windows: WIN, headless, keychain: KEYCHAIN, hosted: !!pub } });
        // Ends this process, for `tabellar move`.
        if (path === "/stop" && req.method === "POST") {
          res.once("close", stop);
          return sendJson(res, 200, { ok: true });
        }
        if (path === "/db" && req.method === "POST") {
          const spec = JSON.parse((await readBody(req)).toString("utf8")) as QuerySpec;
          return sendJson(res, 200, execute(spec));
        }
        if (path === "/db/rpc" && req.method === "POST") {
          const { fn, args } = JSON.parse((await readBody(req)).toString("utf8"));
          return sendJson(res, 200, callRpc(fn, args));
        }
        if (path.startsWith("/api/")) {
          const method = req.method ?? "GET";
          const body = method === "GET" || method === "HEAD" ? undefined : await readBody(req);
          const headers = new Headers();
          for (const [k, v] of Object.entries(req.headers)) {
            if (typeof v === "string" && !["host", "connection", "content-length", "transfer-encoding", "keep-alive"].includes(k)) headers.set(k, v);
          }
          const request = new Request(url, { method, headers, body: body ? new Uint8Array(body) : undefined });
          const response = path.startsWith("/api/setup/") ? await handleSetup(request, path.slice(10)) : USER_WAITS.has(path.slice(4)) ? await whileUserWaits(() => handleApi(request, path.slice(4))) : await handleApi(request, path.slice(4));
          const out: Record<string, string> = {};
          response.headers.forEach((v, k) => (out[k] = v));
          res.writeHead(response.status, out);
          // Streamed, so progress (model downloads) reaches the window as it happens.
          if (response.body) for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) res.write(chunk);
          return res.end();
        }
        return sendJson(res, 404, { error: "Not found" });
      }

      if (path === "/events") {
        if (!hasCookie && (outside || !sameSecret(url.searchParams.get("token") ?? undefined, token))) return send(res, 401, "Not signed in");
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
        res.write(": connected\n\n");
        const onChange = (c: Change) => res.write(`data: ${JSON.stringify(c)}\n\n`);
        const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
        changes.on("change", onChange);
        windowOpened();
        req.on("close", () => {
          clearInterval(ping);
          changes.off("change", onChange);
          windowClosed();
        });
        return;
      }

      if (path === "/oauth/start") {
        if (!hasCookie) return send(res, 401, page("Not signed in", "<p>Open Tabellar from the terminal with <code>tabellar open</code>.</p>"), "text/html; charset=utf-8");
        if (url.searchParams.get("provider") === "microsoft") {
          if (!microsoftClientId()) return send(res, 400, page("Outlook sign-in is not set up", "<p>Add the Microsoft app's client ID first. <a href=\"/\">Back to Tabellar</a></p>"), "text/html; charset=utf-8");
          // Microsoft only lets a desktop app come back to localhost. A public
          // name is not registered with Microsoft; the one address that is
          // sends the browser on to the name in the state.
          const back = outside ? process.env.TABELLAR_MICROSOFT_RETURN : `http://localhost:${port}/oauth/callback`;
          if (!back) return send(res, 400, page("Outlook sign-in is not set up", "<p><a href=\"/\">Back to Tabellar</a></p>"), "text/html; charset=utf-8");
          res.writeHead(302, { Location: microsoftSignInUrl(back, outside ? pub.hostname : "", url.searchParams.get("read") === "1") });
          return res.end();
        }
        if (!googleClient() || outside) {
          return send(res, 400, page("Google sign-in is not set up", "<p>Add your Google client first. <a href=\"/\">Back to Tabellar</a></p>"), "text/html; charset=utf-8");
        }
        res.writeHead(302, { Location: signInUrl(redirectUri) });
        return res.end();
      }

      if (path === "/oauth/callback") {
        // Reached from Google, so it is authenticated by the one-time state
        // that only this server knows, not by the cookie.
        const err = url.searchParams.get("error");
        if (outside && !hasCookie) return send(res, 401, "Not signed in");
        const home = outside ? `${pub.origin}/` : `http://127.0.0.1:${port}/`;
        if (err && url.searchParams.get("state")?.startsWith("ms.")) return send(res, 400, page("Not connected", microsoftRefused(url.searchParams.get("error_description") || err, home)), "text/html; charset=utf-8");
        if (err) return send(res, 400, page("Sign-in cancelled", `<p>The sign-in said: ${err.replace(/[<>&]/g, "")}. <a href="${home}">Back to Tabellar</a></p>`), "text/html; charset=utf-8");
        try {
          await completeSignIn(url.searchParams.get("code") ?? "", url.searchParams.get("state") ?? "");
        } catch (e) {
          const msg = (e as Error).message.replace(/[<>&]/g, "");
          return send(res, 400, page("Sign-in failed", `<p>${msg}</p><p><a href="${home}">Back to Tabellar</a></p>`), "text/html; charset=utf-8");
        }
        // During the first run the window goes back to its mailbox step;
        // after it, an account is added from Settings, so it goes back
        // there. Either way on 127.0.0.1, where its session cookie is.
        const { data: me } = await db.from("profiles").select("onboarding").limit(1).maybeSingle();
        res.writeHead(302, { Location: me?.onboarding === "done" ? `${home}#settings` : home });
        return res.end();
      }

      // Static files of the built interface.
      const file = normalize(join(DIST, decodeURIComponent(path)));
      if (file.startsWith(DIST) && extname(file) && existsSync(file)) {
        const immutable = path.startsWith("/assets/");
        return send(res, 200, await readFile(file), MIME[extname(file)] ?? "application/octet-stream", {
          "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
        });
      }

      // A file of an older build (the interface was rebuilt while the window
      // was open) is gone. Answering with index.html would hand the window
      // HTML where it expects a script.
      if (path.startsWith("/assets/")) return send(res, 404, "Not found", "text/plain; charset=utf-8");

      // Everything else is the app itself.
      const code = url.searchParams.get("code");
      if (outside && (code || !hasCookie)) {
        const nonce = randomBytes(16).toString("base64");
        const good = !!code && (goodLoginCode(code) || isFirstCode(code));
        return send(res, 200, signInPage(good ? code : null, nonce), "text/html; charset=utf-8", {
          "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; manifest-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
        });
      }
      if (code && path === "/") {
        if (!useLoginCode(code)) return send(res, 401, page("Link expired", "<p>Run <code>tabellar open</code> again.</p>"), "text/html; charset=utf-8");
        res.writeHead(302, { Location: "/", "Set-Cookie": sessionCookie });
        return res.end();
      }
      if (!hasCookie) {
        return send(res, 401, page("Tabellar", "<p>To open Tabellar, run <code>tabellar open</code> in the terminal.</p>"), "text/html; charset=utf-8");
      }
      const index = join(DIST, "index.html");
      if (!existsSync(index)) return send(res, 503, page("Interface not built", "<p>Run <code>npm run build</code> in the Tabellar folder.</p>"), "text/html; charset=utf-8");
      const html = (await readFile(index, "utf8")).replace("<head>", `<head><script>window.__TABELLAR_TOKEN__=${JSON.stringify(outside ? session : token)}</script>`);
      return send(res, 200, html, "text/html; charset=utf-8");
    } catch (e) {
      const status = (e as { status?: number }).status ?? 500;
      if (status !== 401) console.error(`[server] ${req.method} ${path}:`, e);
      if (!res.headersSent) sendJson(res, status, { error: (e as Error).message });
      else res.end();
    }
  });

  // Every 10 seconds: mail due to go out, and snoozed mail due back.
  let sending: Promise<unknown> = Promise.resolve();
  const timer = setInterval(() => {
    beat();
    sending = Promise.all([sending, sendDueEmails().catch((e) => console.error("[scheduled]", e))]);
    wakeDue().catch((e) => console.error("[snooze]", e));
  }, 10_000);

  return new Promise((resolve, reject) => {
    server.once("error", (e) => {
      clearInterval(timer);
      reject((e as NodeJS.ErrnoException).code === "EADDRINUSE" ? new Error(`Port ${port} is in use by another program. Change "port" in ${CONFIG_PATH}, or stop that program.`) : e);
    });
    server.listen(port, pub ? "0.0.0.0" : "127.0.0.1", () => {
      closeInterrupted().catch((e) => console.error("[scheduled] interrupted sends:", e));
      // A local model needs Ollama running; start it if it is not.
      if ([loadConfig().model, loadConfig().fastModel].some((m) => m?.format === "ollama")) startOllama().catch(() => {});
      refreshPlus().catch((e) => console.error("[plus]", (e as Error).message));
      if (loadConfig().lendTo) import("./lend.ts").then((m) => m.startLending());
      const stopEngine = startEngine();
      if (headless) CHANNELS.splice(CHANNELS.indexOf(desktop), 1);
      const stopKeepAwake = headless ? () => {} : startKeepAwake();
      const stopMenuBar = headless ? () => {} : startMenuBar(() => openInBrowser(`http://127.0.0.1:${port}/?code=${mintLoginCode()}`));
      const stopTelegram = startTelegram();
      const stopPush = startPush();
      const stopSlack = startSlack();
      resolve({
        port,
        // What is being sent is let finish, for a few seconds.
        close: async () => {
          stopEngine();
          stopMenuBar();
          stopKeepAwake();
          stopTelegram();
          stopPush();
          stopSlack();
          clearInterval(timer);
          server.close();
          await Promise.race([sending, new Promise((r) => setTimeout(r, 8_000))]);
        },
      });
    });
  });
}

// What the interface needs to know before it can show the inbox.
async function sessionInfo() {
  const { data: profile } = await db.from("profiles").select("*").limit(1).maybeSingle();
  const { count } = profile
    ? await db.from("accounts").select("id", { count: "exact", head: true }).eq("user_id", profile.id)
    : { count: 0 };
  return {
    user: profile ? { id: profile.id, email: profile.email } : null,
    profile,
    accounts: count ?? 0,
    googleConfigured: !!googleClient(),
    modelConfigured: modelConfigured(),
  };
}
