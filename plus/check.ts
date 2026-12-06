// `node plus/server.ts check`: codes, keys, servers and payments against a fake
// OpenRouter, Vercel and Docker, in memory (PLUS_DB=:memory:).

import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";

type Parts = Record<string, any>;
type Call = { method: string; path: string; body: any };
type Container = { id: string; config: any; running: boolean };

export async function check(t: Parts): Promise<void> {
  assert.equal(process.env.PLUS_DB, ":memory:", "Run this with PLUS_DB=:memory:");
  Object.assign(process.env, { MASTER: "m".repeat(40), PADDLE_WEBHOOK_SECRET: "whsec", PADDLE_PRICE_PLUS: "pri_plus", PADDLE_PRICE_PLUSPLUS: "pri_plusplus", PUBLIC_URL: "https://plus.example", IMAGE: "image:1" });
  delete process.env.VERCEL_TOKEN;
  const calls: Call[] = [];
  const keys = new Map<string, { limit: number | null; usage_monthly: number; disabled: boolean; at: string }>();
  let refuse = "";
  let n = 0;
  t.wire.fetch = async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const path = u.pathname.replace(/^\/(api\/)?v1/, "");
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    const method = init.method!;
    calls.push({ method, path, body });
    await new Promise((r) => setTimeout(r, 1));
    const say = (status: number, data?: unknown) => new Response(data === undefined ? null : JSON.stringify(data), { status });
    if (u.host === "api.telegram.org") {
      calls.push({ method, path: u.pathname.replace(/^\/bot[^/]+/, ""), body });
      return say(200, { ok: true, result: `${body.user_id}:token` });
    }
    if (u.host === "openrouter.ai") {
      const id = path.split("/")[2];
      if (method === "POST") {
        const hash = `h${++n}`;
        keys.set(hash, { limit: body.limit ?? null, usage_monthly: 0, disabled: false, at: "openrouter" });
        return say(201, { key: `sk-${hash}`, data: { hash } });
      }
      const k = keys.get(id);
      if (!k) return say(404, {});
      if (method === "DELETE") keys.delete(id);
      if (method === "PATCH") Object.assign(k, body);
      return say(200, { data: k });
    }
    if (u.host === "api.vercel.com") {
      if (method === "POST" && u.pathname === "/v1/api-keys") {
        assert.equal(body.purpose, "ai-gateway");
        if (body.aiGatewayQuota && body.aiGatewayQuota.limitAmount < 1) return say(400, { error: "too small" });
        const id = `k${++n}`;
        keys.set(id, { limit: body.aiGatewayQuota?.limitAmount ?? null, usage_monthly: 0, disabled: false, at: "vercel" });
        return say(200, { apiKeyString: `vck_${id}`, apiKey: { id } });
      }
      if (u.pathname === "/ai-gateway/budgets/list") {
        const id = u.searchParams.get("scopeId")!;
        const k = keys.get(id);
        return say(200, { budgets: k ? [{ scopeId: id, scopeType: "api-key", limitAmount: k.limit, currentSpend: k.usage_monthly }] : [] });
      }
      const id = u.pathname.split("/")[u.pathname.startsWith("/v1/") ? 3 : 2];
      const k = keys.get(id);
      if (!k) return say(404, {});
      if (method === "DELETE") keys.delete(id);
      if (method === "PATCH") k.limit = body.limitAmount;
      return say(200, {});
    }
    return say(404, {});
  };

  // Docker on this machine, with Caddy already running.
  const networks = new Map<string, Set<string>>([["front", new Set(["caddy"])]]);
  const volumes = new Set<string>();
  const containers = new Map<string, Container>();
  t.wire.docker = async (method: string, path: string, body?: any) => {
    calls.push({ method, path, body });
    const u = new URL(path, "http://docker");
    const [, kind, name, what] = u.pathname.split("/");
    if (refuse && u.pathname.endsWith(refuse)) return { status: 500, data: { message: "down" } };
    if (kind === "networks") {
      if (name === "create") return networks.set(body.Name, new Set()) && { status: 201, data: { Id: body.Name } };
      const net = networks.get(name);
      if (!net) return { status: 404, data: { message: "no such network" } };
      if (what === "connect") return net.has(body.Container) ? { status: 403, data: { message: "already" } } : (net.add(body.Container), { status: 200, data: null });
      if (what === "disconnect") return net.delete(body.Container), { status: 200, data: null };
      if (method === "DELETE") return net.size ? { status: 403, data: { message: "in use" } } : (networks.delete(name), { status: 204, data: null });
      return { status: 200, data: { Name: name } };
    }
    if (kind === "volumes") {
      if (name === "create") return volumes.add(body.Name), { status: 201, data: { Name: body.Name } };
      return volumes.delete(name) ? { status: 204, data: null } : { status: 404, data: null };
    }
    if (kind === "containers") {
      if (name === "create") {
        const id = `c${++n}`;
        const cname = u.searchParams.get("name")!;
        assert.ok(volumes.has(body.HostConfig.Binds[0].split(":")[0]) && networks.has(body.HostConfig.NetworkMode), "volume and network first");
        containers.set(cname, { id, config: body, running: false });
        networks.get(body.HostConfig.NetworkMode)!.add(cname);
        return { status: 201, data: { Id: id } };
      }
      const c = containers.get(name);
      if (!c) return { status: 404, data: null };
      if (method === "DELETE") {
        containers.delete(name);
        for (const net of networks.values()) net.delete(name);
        return { status: 204, data: null };
      }
      if (what === "start") return c.running ? { status: 304, data: null } : ((c.running = true), { status: 204, data: null });
      return { status: 200, data: { Id: c.id } };
    }
    return { status: 404, data: null };
  };

  let passed = 0;
  const ok = (name: string, fn: () => void) => (fn(), passed++, console.log(`  ok  ${name}`));
  await new Promise<void>((r) => t.server.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${t.server.address().port}`;
  const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const newCode = () => randomBytes(32).toString("base64url");

  const code = newCode();
  const plus = t.add("plus", t.hash(code));
  const none = [await post("/api/key", { code: newCode() }), await post("/api/key", { code: "" }), await post("/api/key", { code: t.hash(code) }), await post("/api/key", {})];
  const got = await post("/api/key", { code });
  ok("a code gets a capped key, where to use it and the models; anything else gets nothing", () => {
    assert.deepEqual(none.map((r) => r.status), [404, 404, 404, 404]);
    assert.equal(got.status, 200);
    assert.deepEqual(Object.keys(got.body).sort(), ["baseUrl", "careful", "fast", "key"]);
    assert.equal(got.body.baseUrl, "https://openrouter.ai/api/v1");
    assert.deepEqual([...keys.values()], [{ limit: 2, usage_monthly: 0, disabled: false, at: "openrouter" }]);
  });
  [...keys.values()][0].usage_monthly = 1.5;
  const many = await Promise.all([1, 2, 3, 4].map(() => post("/api/key", { code })));
  ok("asking again, even four times at once, leaves one key with what was left", () => {
    assert.deepEqual(many.map((r) => r.status), [200, 200, 200, 200]);
    assert.deepEqual([...keys.values()].map((k) => k.limit), [0.5]);
  });

  const relayed: string[] = [];
  t.relayWire.fetch = async (url: string, init: RequestInit) => (relayed.push(`${url} ${init.body}`), new Response(JSON.stringify({ ok: true, result: { username: "tabellar_x_bot" } }), { status: 200 }));
  const tok = "123456789:" + "a".repeat(35);
  const passed1 = await post(`/tg/bot${tok}/getMe`, {});
  const refusedM = await post(`/tg/bot${tok}/setWebhook`, { url: "https://evil.example" });
  const badPath = await fetch(`${base}/tg/bot${tok}/getMe/x`, { method: "POST" });
  const form = new FormData();
  form.set("chat_id", "1");
  form.set("document", new Blob(["%PDF"], { type: "application/pdf" }), "a.pdf");
  let fileType = "";
  t.relayWire.fetch = async (url: string, init: RequestInit) => ((fileType = String((init.headers as Record<string, string>)["Content-Type"])), relayed.push(`${url} ${Buffer.from(init.body as Uint8Array).includes("%PDF")}`), new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 }));
  const fileSent = await fetch(`${base}/tg/bot${tok}/sendDocument`, { method: "POST", body: form });
  const fileAsJson = await post(`/tg/bot${tok}/sendDocument`, { chat_id: 1, document: "https://evil.example/x" });
  let fetchedFile = "";
  t.relayWire.fetch = async (url: string) => ((fetchedFile = url), new Response(new Uint8Array([79, 103, 103, 83]), { status: 200 }));
  const voice = await fetch(`${base}/tg/file/bot${tok}/voice/file_3.oga`);
  const voiceBytes = Buffer.from(await voice.arrayBuffer()).toString("latin1");
  const escape = await fetch(`${base}/tg/file/bot${tok}/../../etc/passwd`);
  ok("the Telegram relay passes on the methods Tabellar uses, to api.telegram.org only, and nothing else", () => {
    assert.equal(fileSent.status, 200);
    assert.match(fileType, /^multipart\/form-data; boundary=/);
    assert.equal(fileAsJson.status, 400);
    assert.equal(voice.status, 200);
    assert.equal(voiceBytes, "OggS");
    assert.equal(fetchedFile, `https://api.telegram.org/file/bot${tok}/voice/file_3.oga`);
    assert.equal(escape.status, 404);
    assert.equal(relayed.pop(), `https://api.telegram.org/bot${tok}/sendDocument true`);
    assert.equal(passed1.status, 200);
    assert.equal(passed1.body.result.username, "tabellar_x_bot");
    assert.deepEqual(relayed, [`https://api.telegram.org/bot${tok}/getMe {}`]);
    assert.equal(refusedM.status, 404);
    assert.equal(badPath.status, 404);
  });

  process.env.VERCEL_TOKEN = "vercel-token";
  const vCode = newCode();
  t.add("plus", t.hash(vCode), null, 3);
  const vGot = await post("/api/key", { code: vCode });
  const vKey = [...keys.entries()].find(([, k]) => k.at === "vercel")!;
  vKey[1].usage_monthly = 1.25;
  const vAgain = await post("/api/key", { code: vCode });
  const vLimits = [...keys.values()].filter((k) => k.at === "vercel").map((k) => k.limit);
  [...keys.values()].filter((k) => k.at === "vercel")[0].usage_monthly = 1;
  const vSpent = await post("/api/key", { code: vCode });
  [...keys.values()].find((k) => k.at === "openrouter")!.limit = 2; // the 1st of the month
  const switched = await post("/api/key", { code });
  ok("with VERCEL_TOKEN, keys come from Vercel's gateway, carry what is left, and stop under a dollar", () => {
    assert.equal(vGot.status, 200);
    assert.equal(vGot.body.baseUrl, "https://ai-gateway.vercel.sh/v1");
    assert.ok(vGot.body.key.startsWith("vck_"));
    assert.equal(vAgain.status, 200);
    assert.deepEqual(vLimits, [1.75]);
    assert.equal(vSpent.status, 402);
    assert.match(vSpent.body.error, /used up/);
    assert.equal(switched.status, 200);
    assert.equal([...keys.values()].filter((k) => k.at === "openrouter").length, 0, "a key made at OpenRouter is deleted there");
  });
  const endless = await t.invite("plus", "none");
  const endlessKey = await post("/api/key", { code: endless.code });
  [...keys.values()].at(-1)!.usage_monthly = 500;
  const endlessAgain = await post("/api/key", { code: endless.code });
  ok("a code with no limit gets a key with no quota, again and again", () => {
    assert.deepEqual([endlessKey.status, endlessAgain.status], [200, 200]);
    assert.equal(endless.person.limit_usd, null);
    assert.equal([...keys.values()].at(-1)!.limit, null);
  });
  delete process.env.VERCEL_TOKEN;

  const price = { plus: "pri_plus", plusplus: "pri_plusplus" } as Record<string, string>;
  const event = (sub: string, status: string, at: number, plan = "plusplus", codeHash?: string) =>
    JSON.stringify({ event_type: "subscription.updated", occurred_at: new Date(at).toISOString(), data: { id: sub, status, items: [{ price: { id: price[plan] ?? plan } }], custom_data: codeHash ? { code_hash: codeHash } : null } });
  const sign = (raw: string, secret = "whsec", ts = Math.floor(Date.now() / 1000)) => ({ "paddle-signature": `ts=${ts};h1=${createHmac("sha256", secret).update(`${ts}:${raw}`).digest("hex")}` });
  const now = Date.now();
  const paidCode = newCode();
  const raw = event("sub_1", "active", now, "plusplus", t.hash(paidCode));
  const bad = [await post("/paddle", raw), await post("/paddle", raw, sign(raw, "other")), await post("/paddle", raw, sign(raw, "whsec", Math.floor(now / 1000) - 3600)), await post("/paddle", raw.replace("sub_1", "sub_2"), sign(raw))];
  const unknown = event("sub_9", "active", now, "pri_else", t.hash(newCode()));
  await post("/paddle", unknown, sign(unknown));
  ok("a payment counts only with Paddle's signature, made now, over these bytes, for a price of ours", () => {
    assert.deepEqual(bad.map((r) => r.status), [401, 401, 401, 401]);
    assert.equal(t.one("subscription = ?", "sub_2"), undefined);
    assert.equal(t.one("subscription = ?", "sub_9"), undefined);
  });
  refuse = "/volumes/create";
  await post("/paddle", raw, sign(raw));
  await new Promise((r) => setTimeout(r, 100));
  const p1 = t.one("subscription = ?", "sub_1");
  const waiting = await post("/api/status", { code: paidCode });
  refuse = "";
  await post("/paddle", raw, sign(raw));
  await new Promise((r) => setTimeout(r, 100));
  await t.sweep();
  const p2 = t.one("subscription = ?", "sub_1");
  const host = t.hostOf(p2);
  const box = containers.get(p2.app)!;
  const envOf = (c: Container) => Object.fromEntries(c.config.Env.map((x: string) => [x.slice(0, x.indexOf("=")), x.slice(x.indexOf("=") + 1)]));
  const boxEnv = envOf(box);
  const ready = await post("/api/status", { code: paidCode });
  const ask = async (name: string) => (await fetch(`${base}/caddy?domain=${name}`)).status;
  const asked = [await ask(host), await ask("plus.example"), await ask("tabellar-nobody.plus.example"), await ask("evil.example")];
  ok("paying for Tabellar++ makes one server on its own network, taken up again after a failure", () => {
    assert.ok(p1.error && !p1.machine && waiting.body.link === null);
    assert.ok(p2.machine && !p2.error && box.running);
    assert.equal(host, `${p2.app}.plus.example`);
    assert.deepEqual([...networks.get(p2.app)!].sort(), ["caddy", p2.app].sort(), "only Caddy shares its network");
    assert.deepEqual(box.config.NetworkingConfig.EndpointsConfig[p2.app].Aliases, [host]);
    assert.equal(boxEnv.TABELLAR_PUBLIC_URL, `https://${host}`);
    assert.equal(ready.body.link, `https://${host}/?code=${boxEnv.TABELLAR_FIRST_CODE}`);
    assert.equal(new Set([boxEnv.TABELLAR_PASSPHRASE, boxEnv.TABELLAR_FIRST_CODE, boxEnv.TABELLAR_PLUS_CODE]).size, 3);
    assert.deepEqual(asked, [200, 200, 404, 404], "Caddy gets certificates only for our names");
  });
  const own = await post("/api/key", { code: boxEnv.TABELLAR_PLUS_CODE });
  const notFirst = await post("/api/key", { code: boxEnv.TABELLAR_FIRST_CODE });
  const back = (state: string) => fetch(`${base}/oauth/microsoft?code=c&state=${state}`, { redirect: "manual" });
  const [toIt, toEvil] = [await back(`ms.abc.${host}`), await back("ms.abc.evil.example")];
  ok("the server's own code gets its key, its first code does not, and a sign-in goes back only to a server of ours", () => {
    assert.deepEqual([own.status, notFirst.status], [200, 404]);
    assert.equal(toIt.status, 302);
    assert.ok(toIt.headers.get("location")!.startsWith(`https://${host}/oauth/callback?code=c&state=ms.abc.`));
    assert.equal(toEvil.status, 400);
  });
  await t.updateServers("image:2");
  ok("an update makes the container anew on the new image and keeps the volume", () => {
    const c = containers.get(p2.app)!;
    assert.equal(c.config.Image, "image:2");
    assert.ok(c.running);
    assert.deepEqual(c.config.HostConfig.Binds, [`${p2.app}:/data`]);
    assert.ok(volumes.has(p2.app));
    assert.equal(t.one("id = ?", p2.id).machine, c.id);
  });

  const cancelled = event("sub_1", "canceled", now + 2000);
  await post("/paddle", cancelled, sign(cancelled));
  const late = event("sub_1", "active", now + 1000);
  await post("/paddle", late, sign(late));
  const ended = t.one("subscription = ?", "sub_1");
  const refused = await post("/api/key", { code: paidCode });
  await t.sweep();
  const kept = containers.size;
  await t.sweep(Date.now() + 31 * 86_400_000);
  ok("cancelling ends the model at once and the server after 30 days; a late event does not bring it back", () => {
    assert.equal(ended.status, "ended");
    assert.equal(refused.status, 402);
    assert.deepEqual([kept, containers.size, volumes.size, networks.has(p2.app), t.one("subscription = ?", "sub_1")], [1, 0, 0, false, undefined]);
    assert.ok(t.one("id = ?", plus.id), "the other subscription is untouched");
  });
  process.env.TELEGRAM_MANAGER = "tabellar_setup_bot";
  process.env.TELEGRAM_MANAGER_TOKEN = "123:manager";
  const name = "tabellar_0123456789_bot";
  const claim = randomBytes(32).toString("base64url");
  const link = await post("/api/telegram/expect", { username: name, claim });
  const badNames = [await post("/api/telegram/expect", { username: "someone_else_bot", claim }), await post("/api/telegram/expect", { username: name, claim: newCode() })];
  const early = await post("/api/telegram/claim", { username: name, claim });
  const hook = (body: unknown, secret = t.derive("telegram", "webhook")) => fetch(`${base}/telegram`, { method: "POST", headers: { "x-telegram-bot-api-secret-token": secret }, body: JSON.stringify(body) });
  const forged = await hook({ managed_bot: { bot: { id: 99, username: name } } }, "wrong");
  const stillEarly = await post("/api/telegram/claim", { username: name, claim });
  await hook({ update_id: 1, managed_bot: { user: { id: 5 }, bot: { id: 777, username: name } } });
  const stranger = await post("/api/telegram/claim", { username: name, claim: newCode() });
  const got2 = await post("/api/telegram/claim", { username: name, claim });
  const again = await post("/api/telegram/claim", { username: name, claim });
  ok("a bot made in one tap goes to the Tabellar with the secret, once, and to nobody else", () => {
    assert.equal(link.body.link, `https://t.me/newbot/tabellar_setup_bot/${name}?name=Tabellar`);
    assert.deepEqual(badNames.map((r) => r.status), [400, 400]);
    assert.deepEqual([early.status, forged.status, stillEarly.status, stranger.status], [202, 401, 202, 404]);
    assert.equal(got2.status, 200);
    assert.equal(got2.body.token, "777:token");
    assert.equal(again.status, 404);
    assert.deepEqual(calls.filter((c) => c.path === "/getManagedBotToken").map((c) => c.body), [{ user_id: 777 }]);
  });
  const pages = [await fetch(`${base}/`), await fetch(`${base}/start`), await fetch(`${base}/nothing`)];
  const front = await pages[0].text();
  process.env.PADDLE_CLIENT_TOKEN = "live_token";
  const selling = await (await fetch(`${base}/`)).text();
  const plusLink = await (await fetch(`${base}/plus`)).text();
  const plusplusLink = await (await fetch(`${base}/plusplus`)).text();
  delete process.env.PADDLE_CLIENT_TOKEN;
  ok("without Paddle the plans are by invitation; with it anyone can pay, and each plan has a link that opens its checkout", () => {
    assert.deepEqual(pages.map((r) => r.status), [200, 200, 404]);
    assert.ok(!front.includes("paddle.js") && !front.includes("<button disabled") && !front.includes("Paddle") && front.includes("by invitation"));
    assert.ok(selling.includes("paddle.js") && selling.includes('data-price="pri_plus"') && selling.includes('data-price="pri_plusplus"'));
    assert.ok(!selling.includes("[data-plan="));
    assert.ok(plusLink.includes(`[data-plan="plus"]`) && plusplusLink.includes(`[data-plan="plusplus"]`));
  });
  const gift = await t.invite("plus", "0.75", "1");
  const giftKey = await post("/api/key", { code: gift.code });
  const giftLimit = [...keys.values()].at(-1)!.limit;
  await t.sweep(Date.now() + 29 * 86_400_000);
  const stillOn = t.one("id = ?", gift.person.id).status;
  await t.sweep(Date.now() + 31 * 86_400_000);
  const giftAfter = await post("/api/key", { code: gift.code });
  const wrong = await Promise.allSettled([t.invite("plus", "-1"), t.invite("plus", "1", "0.5"), t.invite("free")]);
  ok("a free code has its own limit and ends after its months", () => {
    assert.equal(giftKey.status, 200);
    assert.equal(giftLimit, 0.75);
    assert.equal(stillOn, "active");
    assert.equal(giftAfter.status, 404);
    assert.ok(![...keys.values()].some((k) => k.limit === 0.75 && !k.disabled));
    assert.deepEqual(wrong.map((r) => r.status), ["rejected", "rejected", "rejected"]);
  });
  const friends = t.gift("plus", "2", "1", "6");
  const inApp = await post("/api/key", { code: friends[0].toLowerCase() });
  const onPage = await post("/api/redeem", { code: friends[1].replaceAll("-", " ") });
  const ownCode = await post("/api/key", { code: onPage.body.code });
  const usedUp = await post("/api/redeem", { code: friends[0] });
  const unknownGift = await post("/api/redeem", { code: "AAAA-BBBB-CCCC" });
  const [servers] = t.gift("plusplus", "");
  const serverInApp = await post("/api/key", { code: servers });
  const serverOnPage = await post("/api/redeem", { code: servers });
  const badGifts = [() => t.gift("plus", "0"), () => t.gift("plus", "101"), () => t.gift("free", "1")].map((f) => { try { f(); return "made"; } catch { return "refused"; } });
  ok("a code for a friend works once, and gives them a code of their own", () => {
    assert.equal(friends.length, 2);
    assert.notEqual(friends[0], friends[1]);
    assert.match(friends[0], /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.equal(inApp.status, 200);
    assert.ok(inApp.body.key && inApp.body.code.length >= 32);
    assert.equal(t.one("code_hash = ?", t.hash(inApp.body.code)).free_until !== null, true);
    assert.deepEqual([onPage.status, onPage.body.plan, ownCode.status], [200, "plus", 200]);
    assert.notEqual(onPage.body.code, inApp.body.code);
    assert.deepEqual([usedUp.status, usedUp.body.error], [404, "This code has already been used."]);
    assert.equal(unknownGift.status, 404);
    assert.equal(serverInApp.status, 400);
    assert.match(serverInApp.body.error, /for Tabellar\+\+/);
    assert.deepEqual([serverOnPage.status, serverOnPage.body.plan], [200, "plusplus"]);
    assert.ok(t.one("code_hash = ?", t.hash(serverOnPage.body.code)).app);
    assert.match(serverOnPage.body.link, /^https:\/\/tabellar-[0-9a-f]+\.plus\.example\/\?code=/);
    assert.deepEqual(badGifts, ["refused", "refused", "refused"]);
  });
  const admin = { Authorization: `Bearer ${t.adminSecret()}` };
  const strangers = [await post("/api/admin/overview", {}), await post("/api/admin/overview", {}, { Authorization: `Bearer ${"x".repeat(t.adminSecret().length)}` })];
  const made = await post("/api/admin/make", { plan: "plus", dollars: "1", months: "3", name: "Sam" }, admin);
  const badMade = await post("/api/admin/make", { plan: "free" }, admin);
  const madeCode = made.body.link.split("/g/")[1];
  const giftPages = [await fetch(made.body.link.replace("https://plus.example", base)), await fetch(`${base}/g/AAAA-BBBB-CCCC`)];
  const giftText = await giftPages[0].text();
  const friend = await post("/api/redeem", { code: madeCode });
  const usedPage = await (await fetch(made.body.link.replace("https://plus.example", base))).text();
  const made2 = await post("/api/admin/make", { plan: "plus", dollars: "none" }, admin);
  const before = await post("/api/admin/overview", {}, admin);
  const friendId = t.one("code_hash = ?", t.hash(friend.body.code)).id;
  const codeEnded = await post("/api/admin/end", { id: before.body.codes.find((g: any) => g.plan === "plus").id }, admin);
  const personEnded = await post("/api/admin/end", { id: friendId }, admin);
  const after = await post("/api/admin/overview", {}, admin);
  const friendKey = await post("/api/key", { code: friend.body.code });
  const dashboard = await fetch(`${base}/admin`);
  ok("the dashboard opens only with its secret, makes codes, and ends a person or an unused code", () => {
    assert.deepEqual(strangers.map((r) => r.status), [401, 401]);
    assert.equal(made.status, 200);
    assert.match(made.body.link, /^https:\/\/plus\.example\/g\/[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.deepEqual([badMade.status, badMade.body.error], [400, "The plan is plus or plusplus."]);
    assert.deepEqual(giftPages.map((r) => r.status), [200, 404]);
    assert.ok(giftText.includes(`TABELLAR_PLUS=${madeCode} sh`), "the install line carries the code");
    assert.ok(usedPage.includes("has been used"));
    assert.equal(friend.status, 200);
    assert.equal(t.one("code_hash = ?", t.hash(friend.body.code)).name, "Sam");
    assert.equal(before.body.codes.find((g: any) => g.link === made2.body.link).limit, null);
    assert.deepEqual([codeEnded.status, personEnded.status], [200, 200]);
    assert.equal(after.body.codes.length, before.body.codes.length - 1);
    assert.equal(after.body.people.find((p: any) => p.id === friendId).status, "ended");
    assert.equal(friendKey.status, 402);
    assert.equal(dashboard.status, 200);
    assert.match(dashboard.headers.get("content-security-policy") ?? "", /script-src 'nonce-/);
  });
  const from = (ip: string) => ({ "X-Forwarded-For": ip });
  const badJoins = [await post("/api/join", { email: "not an address", plan: "plusplus" }, from("1.1.1.1")), await post("/api/join", { email: "a@b.example", plan: "free" }, from("1.1.1.1"))];
  const ann = await post("/api/join", { email: " Ann@Example.org ", plan: "plusplus" }, from("1.1.1.1"));
  const bo = await post("/api/join", { email: "bo@example.org", plan: "plus" }, from("1.1.1.2"));
  const twice = await post("/api/join", { email: "ann@example.org", plan: "plus" }, from("1.1.1.3"));
  const waitingBefore = [await post("/api/waiting", { token: ann.body.token }), await post("/api/waiting", { token: bo.body.token }), await post("/api/waiting", { token: newCode() })];
  const flood: number[] = [];
  for (let i = 0; i < 6; i++) flood.push((await post("/api/join", { email: `f${i}@example.org`, plan: "plus" }, from("9.9.9.9"))).status);
  const listed = await post("/api/admin/overview", {}, admin);
  const strangerAdmits = await post("/api/admin/admit", { id: listed.body.waiting[0].id });
  const idOf = (email: string) => listed.body.waiting.find((w: any) => w.email === email).id;
  await post("/api/admin/admit", { id: idOf("ann@example.org") }, admin);
  await post("/api/admin/admit", { id: idOf("bo@example.org") }, admin);
  await post("/api/admin/drop", { id: idOf("f0@example.org") }, admin);
  const annIn = await post("/api/waiting", { token: ann.body.token });
  const boIn = await post("/api/waiting", { token: bo.body.token });
  const listedAfter = await post("/api/admin/overview", {}, admin);
  const annPerson = t.one("name = ?", "ann@example.org");
  process.env.PADDLE_CLIENT_TOKEN = "live_token";
  const whileSelling = await post("/api/join", { email: "c@example.org", plan: "plus" }, from("1.1.1.4"));
  delete process.env.PADDLE_CLIENT_TOKEN;
  const waitPage = await fetch(`${base}/wait`);
  ok("anyone can ask to join, is let in with one tap, and their page opens their Tabellar", () => {
    assert.deepEqual(badJoins.map((r) => r.status), [400, 400]);
    assert.ok(ann.body.token.length >= 32 && bo.body.token.length >= 32);
    assert.deepEqual([twice.status, twice.body.error], [409, "This address is on the list already. The page you were shown then says where it stands."]);
    assert.deepEqual(waitingBefore.map((r) => r.body), [{ state: "waiting", ahead: 0 }, { state: "waiting", ahead: 1 }, { state: "gone" }]);
    assert.deepEqual(flood, [200, 200, 200, 200, 200, 429], "five a day from one address");
    assert.equal(strangerAdmits.status, 401);
    assert.equal(annIn.body.state, "in");
    assert.equal(annIn.body.link, `https://${t.hostOf(annPerson)}/?code=${t.derive("first", annPerson.id)}`);
    assert.ok(annPerson.machine && annPerson.plan === "plusplus");
    assert.match(boIn.body.link, /^https:\/\/plus\.example\/g\/[A-Z2-9-]{14}$/);
    assert.deepEqual(listedAfter.body.waiting.map((w: any) => w.email), ["f1@example.org", "f2@example.org", "f3@example.org", "f4@example.org"]);
    assert.equal(whileSelling.status, 400, "with payments on, the way in is paying");
    assert.equal(waitPage.status, 200);
    assert.match(waitPage.headers.get("content-security-policy") ?? "", /script-src 'nonce-/);
  });
  t.server.close();
  t.server.closeAllConnections();
  console.log(`\n${passed} checks passed.`);
}
