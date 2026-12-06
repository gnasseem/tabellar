// The pages of the Tabellar+ service: what it is and paying (or asking to
// join), after paying, where a request to join stands, a code given to a
// friend, the dashboard, and the plain one. Colours are the app's.

const STYLE = `:root{--bg:#fff;--ink:#23211f;--ink2:#57534f;--line:#e6e3df;--wax:#a33a24}
@media(prefers-color-scheme:dark){:root{--bg:#1d1b1a;--ink:#efece8;--ink2:#b9b4ae;--line:#3a3735;--wax:#e58a72}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink2);font:16px/1.6 system-ui,-apple-system,sans-serif}main{max-width:44rem;margin:0 auto;padding:4rem 1.25rem}
h1{color:var(--ink);font-size:1.9rem;line-height:1.2;margin:0 0 .75rem}h2{color:var(--ink);font-size:1.1rem;margin:0}a{color:var(--wax)}
.plans{display:grid;gap:1rem;grid-template-columns:repeat(auto-fit,minmax(15rem,1fr));margin:2rem 0}.plan{border:1px solid var(--line);border-radius:14px;padding:1.25rem}.price{color:var(--ink);font-size:1.5rem;font-weight:650}
button,.go{display:inline-block;font:inherit;font-weight:600;border:0;border-radius:10px;padding:.6rem 1.1rem;background:var(--wax);color:var(--bg);cursor:pointer;text-decoration:none}button:disabled{opacity:.5;cursor:default}
form{display:flex;flex-wrap:wrap;gap:.5rem;margin:.75rem 0 0}input{font:inherit;flex:1;min-width:12rem;padding:.55rem .75rem;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--ink);text-transform:uppercase}
table{width:100%;border-collapse:collapse;font-size:.9rem}td{padding:.45rem .5rem .45rem 0;border-bottom:1px solid var(--line);vertical-align:middle}td:last-child{text-align:right}button.small{padding:.3rem .7rem;font-size:.85rem;margin-left:.5rem}select{font:inherit;padding:.55rem .75rem;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--ink)}input[type=number]{text-transform:none;min-width:7rem;flex:0 1 9rem}form.make{align-items:flex-end}form.make label{display:flex;flex-direction:column;gap:.25rem;font-size:.8rem;flex:1 1 7rem}form.make input,form.make select{flex:none;min-width:0;width:100%;text-transform:none}.row{display:flex;align-items:center;gap:.5rem}.row code{flex:1}
code{display:block;padding:.75rem;border:1px solid var(--line);border-radius:10px;overflow-wrap:anywhere;color:var(--ink);user-select:all}.small{font-size:.875rem}`;

export function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
}

const SITE = "https://gnasseem.github.io/tabellar";

// The front page. At /plus or /plusplus, that plan's checkout opens at once.
export function checkoutPage(o: { full: boolean; token: string; sandbox: boolean; plus: string; plusplus: string; pick?: "plus" | "plusplus" }): string {
  const selling = !!o.token;
  const buy = (plan: string, id: string, price: string, closed: boolean) =>
    `<p class="price" data-cost="${price}"></p>` +
    (!selling ? (closed ? `<p class="small">Full for now.</p>` : "") : price && !closed ? `<button data-price="${price}" data-plan="${id}">Choose ${plan}</button>` : `<button disabled>${closed ? "Full for now" : "Soon"}</button>`);
  return page(
    "Tabellar+",
    `<h1>Tabellar+ and Tabellar++</h1><p>Tabellar is free, and all of it stays free. These are for what needs someone else's computer.${selling ? "" : " For now they are by invitation: ask to join below, or use a code from us."}</p>
<div class="plans">
<div class="plan"><h2>Tabellar+</h2><p>Tabellar on your own computer, with the AI included. No API key. Your mail goes from your computer to the model, at companies that keep none of it, and not through us.</p>${buy("Tabellar+", "plus", o.plus, false)}</div>
<div class="plan"><h2>Tabellar++</h2><p>Everything in Tabellar+, on a server of your own that works with your computer off, opened from any browser with a passkey. For Outlook, iCloud, Fastmail, Yahoo, and Gmail with an app password.</p>${buy("Tabellar++", "plusplus", o.plusplus, o.full)}</div>
</div>
${
  selling
    ? ""
    : `<div class="plan" id="join-box"><h2>Ask to join</h2><p>Leave your email address and pick a plan. You are let in by hand, usually within a few days; this browser keeps the page that says when, and opens your Tabellar from there. Tabellar++ is made for you then, and you sign in to it with a passkey: Face ID, Touch ID, Windows Hello or your phone.</p>
<form id="join"><input id="email" type="email" placeholder="you@example.com" autocomplete="email" spellcheck="false" aria-label="Your email address" required style="text-transform:none">
<select id="want" aria-label="Plan"><option value="plusplus">Tabellar++</option><option value="plus">Tabellar+</option></select><button>Ask to join</button></form>
<p id="joined" class="small" role="status"></p></div>`
}
<div class="plan"><h2>Have a code?</h2><p>${selling ? "A code from a friend gives you either plan for free." : "Enter it here and your plan starts."}</p>
<form id="redeem"><input id="gift" placeholder="XXXX-XXXX-XXXX" autocomplete="off" spellcheck="false" aria-label="Your code"><button>Use it</button></form></div>
<script>
const form = document.getElementById("redeem"), gift = document.getElementById("gift");
gift.value = decodeURIComponent(location.hash.slice(1));
form.onsubmit = (e) => {
  e.preventDefault();
  if (gift.value.trim()) location.href = "/g/" + encodeURIComponent(gift.value.trim());
};
const join = document.getElementById("join"), joined = document.getElementById("joined");
let waiting = ""; try { waiting = localStorage.getItem("tabellar-wait") || ""; } catch {}
if (join && waiting) joined.replaceChildren("You asked already. ", Object.assign(document.createElement("a"), { href: "/wait#" + waiting, textContent: "See where it stands" }));
if (join) join.onsubmit = async (e) => {
  e.preventDefault();
  const b = join.querySelector("button");
  b.disabled = true;
  const r = await fetch("/api/join", { method: "POST", body: JSON.stringify({ email: document.getElementById("email").value, plan: document.getElementById("want").value }) }).catch(() => null);
  const d = r ? await r.json().catch(() => ({})) : {};
  b.disabled = false;
  if (!r || !r.ok || !d.token) return void (joined.textContent = d.error || "That did not work. Try again in a minute.");
  try { localStorage.setItem("tabellar-wait", d.token); } catch {}
  location.href = "/wait#" + d.token;
};
</script>
<p class="small">Tabellar++ keeps your mail on a server we look after, backed up weekly, each backup kept 4 weeks; your sign-ins there are encrypted. We do not read your mail, but nothing technical would stop whoever looks after that server. When you leave, the server stays 30 days so you can move out, then it is deleted, and its backups within 4 weeks.</p>
<p class="small">${selling ? "Monthly, cancel any time. Payments are handled by Paddle. " : ""}<a href="${SITE}/terms.html">Terms</a> · <a href="${SITE}/privacy.html">Privacy</a> · <a href="https://github.com/gnasseem/tabellar">Tabellar is open source</a></p>
${
  selling
    ? `<script src="https://cdn.paddle.com/paddle/v2/paddle.js"></script><script>
${o.sandbox ? 'Paddle.Environment.set("sandbox");' : ""}Paddle.Initialize({ token: ${JSON.stringify(o.token)} });
const b64 = (b) => btoa(String.fromCharCode(...b)).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
for (const b of document.querySelectorAll("[data-price]")) b.onclick = async () => {
  // The code is made here and only its hash is sent with the payment.
  const code = b64(crypto.getRandomValues(new Uint8Array(32)));
  const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code)));
  try { localStorage.setItem("tabellar-code", code); } catch {}
  Paddle.Checkout.open({ items: [{ priceId: b.dataset.price, quantity: 1 }], customData: { code_hash: [...sum].map((x) => x.toString(16).padStart(2, "0")).join("") }, settings: { successUrl: location.origin + "/start#" + code } });
};
// Prices as Paddle has them, in the visitor's currency.
for (const p of document.querySelectorAll("[data-cost]")) if (p.dataset.cost) {
  Paddle.PricePreview({ items: [{ priceId: p.dataset.cost, quantity: 1 }] })
    .then((r) => { const line = r.data.details.lineItems[0]; p.textContent = line.formattedTotals.total + (line.price && line.price.billingCycle ? " a " + line.price.billingCycle.interval : ""); })
    .catch(() => {});
}
${o.pick ? `document.querySelector('[data-plan="${o.pick}"]')?.click();` : ""}
</script>`
    : ""
}`,
  );
}

const INSTALL = "curl -fsSL https://gnasseem.github.io/tabellar/install.sh";

// A code given to a friend. Tabellar+ is installed with the code in the one
// line, so Tabellar starts with the AI on; nothing here spends it. Tabellar++
// is made when they press Start, then they go to their server to make a passkey.
export function giftPage(nonce: string, g: { plan: "plus" | "plusplus"; code: string; used: boolean } | undefined): string {
  const copy = `<script nonce="${nonce}">for (const b of document.querySelectorAll("[data-copy]")) b.onclick = () => navigator.clipboard.writeText(b.dataset.copy).then(() => (b.textContent = "Copied"));</script>`;
  if (!g) return page("Tabellar+", `<h1>No such code</h1><p>Check the link you were sent.</p>`);
  if (g.used) return page("Tabellar+", `<h1>This code has been used</h1><p>If it was you, Tabellar has it already.</p>`);
  if (g.plan === "plus") {
    const line = `${INSTALL} | TABELLAR_PLUS=${g.code} sh`;
    return page(
      "Tabellar+",
      `<h1>Tabellar+ is yours</h1><p>Tabellar on your Mac, with the AI included.</p>
<p>Open Terminal (press Command and Space, type Terminal, press Return), paste this and press Return:</p>
<p class="row"><code>${line}</code><button data-copy="${line}">Copy</button></p>
<p>Tabellar opens. Connect your mail and you are set.</p>
<p class="small">Have Tabellar already? Open Settings, Plan, and enter <b>${g.code}</b>.</p>${copy}`,
    );
  }
  return page(
    "Tabellar++",
    `<h1>Tabellar++ is yours</h1><p>Your own Tabellar, always on, opened from any browser.</p>
<p><button id="go">Start</button></p><p id="said" class="small" role="status"></p>
<script nonce="${nonce}">
const go = document.getElementById("go"), said = document.getElementById("said");
go.onclick = async () => {
  go.disabled = true;
  said.textContent = "Making your Tabellar. About a minute.";
  const r = await fetch("/api/redeem", { method: "POST", body: JSON.stringify({ code: ${JSON.stringify(g.code)} }) }).catch(() => null);
  const d = r ? await r.json().catch(() => ({})) : {};
  if (r && r.ok && d.link) return void location.replace(d.link);
  said.textContent = d.error || "That did not work. Try again in a minute.";
  go.disabled = false;
};
</script>`,
  );
}

export function startPage(nonce: string): string {
  return page(
    "Tabellar+",
    `<h1 id="title">One moment</h1><div id="body"></div>
<script nonce="${nonce}">
let code = location.hash.slice(1);
try { code = code || localStorage.getItem("tabellar-code") || ""; } catch {}
const title = document.getElementById("title"), body = document.getElementById("body");
const add = (tag, text, more) => body.appendChild(Object.assign(document.createElement(tag), { textContent: text }, more));
const show = (t) => { title.textContent = t; body.replaceChildren(); };
const look = async (n) => {
  const r = await fetch("/api/status", { method: "POST", body: JSON.stringify({ code }) }).catch(() => null);
  const s = r ? await r.json().catch(() => ({})) : {};
  if (!r || !r.ok) {
    if (code && n < 40) return setTimeout(look, 3000, n + 1);
    show("No subscription found");
    return add("p", "If you have just paid, wait a minute and reload this page. Otherwise open the link you were given.");
  }
  if (s.status !== "active") { show("This subscription has ended"); return s.plan === "plusplus" ? add("p", "Your server is deleted after " + new Date(s.ends_at).toLocaleDateString() + ".") : undefined; }
  if (s.plan === "plusplus" && !s.link) { show("Making your server"); add("p", "This takes a minute or two."); return setTimeout(look, 3000, 0); }
  show("Ready");
  if (s.plan === "plusplus") {
    add("p", "Open it and make a passkey. Keep the address: it is yours.");
    add("p", "").appendChild(Object.assign(document.createElement("a"), { className: "go", href: s.link, textContent: "Open my Tabellar" }));
  } else add("p", "In Tabellar, choose Tabellar+ under Settings, Models, Cloud, and paste this code.");
  add("p", "Your code. Keep it somewhere safe, like a password:");
  add("code", code);
};
look(0);
</script>`,
  );
}

// Where someone who asked to join stands. The token is in the fragment, so it
// is in no log, and kept in this browser.
export function waitPage(nonce: string): string {
  return page(
    "Tabellar+",
    `<h1 id="title">One moment</h1><div id="body"></div>
<script nonce="${nonce}">
let token = location.hash.slice(1);
try { if (token) localStorage.setItem("tabellar-wait", token); else token = localStorage.getItem("tabellar-wait") || ""; } catch {}
const title = document.getElementById("title"), body = document.getElementById("body");
const add = (tag, text, more) => body.appendChild(Object.assign(document.createElement(tag), { textContent: text }, more));
const show = (t) => { title.textContent = t; body.replaceChildren(); };
const look = async () => {
  const r = await fetch("/api/waiting", { method: "POST", body: JSON.stringify({ token }) }).catch(() => null);
  const s = r && r.ok ? await r.json().catch(() => null) : null;
  if (!s) return setTimeout(look, 15000);
  if (s.state === "gone") {
    show("Not on the list");
    return add("p", "This page belongs to no request, or it was taken off the list. Ask again from the front page.").appendChild(Object.assign(document.createElement("a"), { href: "/", textContent: " Front page" }));
  }
  if (s.state === "waiting") {
    show("You are on the list");
    add("p", s.ahead ? (s.ahead === 1 ? "One person asked before you." : s.ahead + " people asked before you.") : "You are next.");
    add("p", "Keep this page: it opens your Tabellar once you are let in. On a phone, add it to your Home Screen; it checks by itself while open.");
    return setTimeout(look, 30000);
  }
  if (s.state === "making") { show("Making your Tabellar"); add("p", "This takes a minute or two."); return setTimeout(look, 5000); }
  if (s.plan === "plus") return void location.replace(s.link);
  show("You are in");
  add("p", "Open it and make a passkey. Keep its address: it is yours, and this page stops working once your passkey is made.");
  add("p", "").appendChild(Object.assign(document.createElement("a"), { className: "go", href: s.link, textContent: "Open my Tabellar" }));
};
token ? look() : (show("Not on the list"), add("p", "Ask to join from the front page."));
</script>`,
  );
}

// The dashboard: a link for each friend, and everyone given one. The secret
// comes in the link's fragment once and is kept in this browser.
export function adminPage(nonce: string): string {
  return page(
    "Tabellar+ dashboard",
    `<h1>Tabellar+</h1><p id="note" class="small" role="status"></p>
<div id="in" hidden>
<form id="make" class="make"><label>For<input id="name" placeholder="Name" autocomplete="off"></label>
<label>Plan<select id="plan"><option value="plus">Tabellar+</option><option value="plusplus">Tabellar++</option></select></label>
<label>AI a month<select id="dollars"><option value="1">Up to $1</option><option value="2">Up to $2</option><option value="5">Up to $5</option><option value="none">No limit</option></select></label>
<button>Make link</button></form>
<div id="made"></div>
<div id="list" hidden><h2 style="margin-top:2rem">Asked to join</h2><table id="waiting"></table></div>
<h2 style="margin-top:2rem">Given</h2><table id="people"></table>
</div>
<script nonce="${nonce}">
if (location.hash.length > 20) { try { localStorage.setItem("tabellar-admin", location.hash.slice(1)); } catch {} history.replaceState(null, "", "/admin"); }
let secret = ""; try { secret = localStorage.getItem("tabellar-admin") || ""; } catch {}
const $ = (id) => document.getElementById(id);
const el = (tag, text, more) => Object.assign(document.createElement(tag), { textContent: text ?? "" }, more);
const PLAN = { plus: "Tabellar+", plusplus: "Tabellar++" };
const call = async (what, body) => {
  const r = await fetch("/api/admin/" + what, { method: "POST", headers: { Authorization: "Bearer " + secret }, body: JSON.stringify(body || {}) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || "That did not work.");
  return d;
};
const copier = (link) => el("button", "Copy link", { className: "small", onclick: (ev) => navigator.clipboard.writeText(link).then(() => (ev.target.textContent = "Copied")) });
const row = (cells, link, end) => {
  const tr = $("people").appendChild(el("tr"));
  for (const c of cells) tr.appendChild(el("td", c));
  const td = tr.appendChild(el("td"));
  if (link) td.appendChild(copier(link));
  if (end) td.appendChild(el("button", "End", { className: "small", onclick: async () => {
    if (!confirm("End it? It stops working at once.")) return;
    try { await call("end", { id: end }); load(); } catch (e) { $("note").textContent = e.message; }
  } }));
};
const limit = (n) => (n === null ? "no limit" : "$" + n + " a month");
async function load() {
  let d;
  try { d = await call("overview"); } catch (e) { $("note").textContent = secret ? e.message : "Open the dashboard from its link."; return; }
  $("in").hidden = false;
  $("note").textContent = d.keys ? "" : "No model keys are set up, so codes cannot get one yet.";
  $("people").replaceChildren();
  for (const g of d.codes) row([g.name || "Someone", PLAN[g.plan], limit(g.limit), "not opened yet"], g.link, g.id);
  for (const p of d.people) row([p.name || "Someone", PLAN[p.plan], limit(p.limit), p.status !== "active" ? "ended" : p.using ? "using it" : "not opened yet"], p.link, p.status === "active" ? p.id : null);
  if (!d.codes.length && !d.people.length) row(["Nobody yet."]);
  $("list").hidden = !d.waiting.length;
  $("waiting").replaceChildren();
  for (const w of d.waiting) {
    const tr = $("waiting").appendChild(el("tr"));
    for (const c of [w.email, PLAN[w.plan], new Date(w.created_at).toLocaleDateString()]) tr.appendChild(el("td", c));
    const td = tr.appendChild(el("td"));
    const act = (label, what) => td.appendChild(el("button", label, { className: "small", onclick: async (ev) => {
      ev.target.disabled = true;
      try { await call(what, { id: w.id }); load(); } catch (e) { $("note").textContent = e.message; ev.target.disabled = false; }
    } }));
    act("Let in", "admit");
    act("Remove", "drop");
  }
}
$("make").onsubmit = async (e) => {
  e.preventDefault();
  const b = $("make").querySelector("button");
  b.disabled = true;
  try {
    const made = await call("make", { name: $("name").value, plan: $("plan").value, dollars: $("dollars").value });
    $("made").replaceChildren(el("p", "", { className: "row" }));
    $("made").firstChild.append(el("code", made.link), copier(made.link));
    $("name").value = "";
    load();
  } catch (err) { $("note").textContent = err.message; }
  b.disabled = false;
};
load();
</script>`,
  );
}
