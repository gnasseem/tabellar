// The three pages of the Tabellar+ service: what it is and paying, after paying, and the
// plain one. Colours are the app's.

const STYLE = `:root{--bg:#fff;--ink:#23211f;--ink2:#57534f;--line:#e6e3df;--wax:#a33a24}
@media(prefers-color-scheme:dark){:root{--bg:#1d1b1a;--ink:#efece8;--ink2:#b9b4ae;--line:#3a3735;--wax:#e58a72}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink2);font:16px/1.6 system-ui,-apple-system,sans-serif}main{max-width:44rem;margin:0 auto;padding:4rem 1.25rem}
h1{color:var(--ink);font-size:1.9rem;line-height:1.2;margin:0 0 .75rem}h2{color:var(--ink);font-size:1.1rem;margin:0}a{color:var(--wax)}
.plans{display:grid;gap:1rem;grid-template-columns:repeat(auto-fit,minmax(15rem,1fr));margin:2rem 0}.plan{border:1px solid var(--line);border-radius:14px;padding:1.25rem}.price{color:var(--ink);font-size:1.5rem;font-weight:650}
button,.go{display:inline-block;font:inherit;font-weight:600;border:0;border-radius:10px;padding:.6rem 1.1rem;background:var(--wax);color:var(--bg);cursor:pointer;text-decoration:none}button:disabled{opacity:.5;cursor:default}
form{display:flex;flex-wrap:wrap;gap:.5rem;margin:.75rem 0 0}input{font:inherit;flex:1;min-width:12rem;padding:.55rem .75rem;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--ink);text-transform:uppercase}
table{width:100%;border-collapse:collapse;font-size:.9rem}td{padding:.45rem .5rem .45rem 0;border-bottom:1px solid var(--line);vertical-align:middle}td:last-child{text-align:right}button.small{padding:.3rem .7rem;font-size:.85rem;margin-left:.5rem}select{font:inherit;padding:.55rem .75rem;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--ink)}input[type=number]{text-transform:none;min-width:7rem;flex:0 1 9rem}form.make{align-items:flex-end}form.make label{display:flex;flex-direction:column;gap:.25rem;font-size:.8rem;flex:1 1 7rem}form.make input,form.make select{flex:none;min-width:0;width:100%}#made p{display:flex;align-items:center;gap:.5rem}#made code{flex:1}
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
    `<h1>Tabellar+ and Tabellar++</h1><p>Tabellar is free, and all of it stays free. These are for what needs someone else's computer.${selling ? "" : " For now they are by invitation: a code from us gives you either one."}</p>
<div class="plans">
<div class="plan"><h2>Tabellar+</h2><p>Tabellar on your own computer, with the AI included. No API key. Your mail goes from your computer to the model, at companies that keep none of it, and not through us.</p>${buy("Tabellar+", "plus", o.plus, false)}</div>
<div class="plan"><h2>Tabellar++</h2><p>Everything in Tabellar+, on a server of your own that works with your computer off, opened from any browser with a passkey. For Outlook, iCloud, Fastmail, Yahoo, and Gmail with an app password.</p>${buy("Tabellar++", "plusplus", o.plusplus, o.full)}</div>
</div>
<div class="plan"><h2>Have a code?</h2><p>${selling ? "A code from a friend gives you either plan for free." : "Enter it here and your plan starts."}</p>
<form id="redeem"><input id="gift" placeholder="XXXX-XXXX-XXXX" autocomplete="off" spellcheck="false" aria-label="Your code"><button>Use it</button></form><p id="said" class="small" role="status"></p></div>
<script>
const form = document.getElementById("redeem"), gift = document.getElementById("gift"), said = document.getElementById("said");
gift.value = decodeURIComponent(location.hash.slice(1));
form.onsubmit = async (e) => {
  e.preventDefault();
  const b = form.querySelector("button");
  b.disabled = true;
  said.textContent = "One moment. A Tabellar++ server takes a minute.";
  const r = await fetch("/api/redeem", { method: "POST", body: JSON.stringify({ code: gift.value }) }).catch(() => null);
  const d = r ? await r.json().catch(() => ({})) : {};
  if (r && r.ok && d.code) return void (location.href = "/start#" + d.code);
  said.textContent = d.error || "That did not work. Try again in a minute.";
  b.disabled = false;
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

// The dashboard: codes to give, who has one, and ending either. The secret
// comes in the link's fragment once and is kept in this browser.
export function adminPage(nonce: string): string {
  return page(
    "Tabellar+ dashboard",
    `<h1>Tabellar+ dashboard</h1><p id="note" role="status"></p>
<div id="in" hidden>
<div class="plan"><h2>Make codes</h2><p class="small">One code a friend, good once. They enter it on the front page (the link fills it in), or a Tabellar+ code in Tabellar's model step. A Tabellar++ code takes a server only once it is used.</p>
<form id="make" class="make"><label>Plan<select id="plan"><option value="plus">Tabellar+</option><option value="plusplus">Tabellar++</option></select></label>
<label>Most a month, $<input id="dollars" type="number" min="1" max="50" step="0.5" value="1"></label>
<label>Months<input id="months" type="number" min="1" step="1" placeholder="No end"></label>
<label>How many<input id="count" type="number" min="1" max="100" value="1"></label>
<button>Make</button></form>
<div id="made"></div></div>
<h2 style="margin-top:2rem">People</h2><table id="people"></table>
<h2 style="margin-top:2rem">Codes not used yet</h2><table id="codes"></table>
</div>
<script nonce="${nonce}">
if (location.hash.length > 20) { try { localStorage.setItem("tabellar-admin", location.hash.slice(1)); } catch {} history.replaceState(null, "", "/admin"); }
let secret = ""; try { secret = localStorage.getItem("tabellar-admin") || ""; } catch {}
const $ = (id) => document.getElementById(id);
const el = (tag, text, more) => Object.assign(document.createElement(tag), { textContent: text ?? "" }, more);
const day = (iso) => iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "";
const PLAN = { plus: "Tabellar+", plusplus: "Tabellar++" };
const call = async (what, body) => {
  const r = await fetch("/api/admin/" + what, { method: "POST", headers: { Authorization: "Bearer " + secret }, body: JSON.stringify(body || {}) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || "That did not work.");
  return d;
};
const row = (table, cells, action) => {
  const tr = table.appendChild(el("tr"));
  for (const c of cells) tr.appendChild(el("td", c));
  const td = tr.appendChild(el("td"));
  if (action) td.appendChild(el("button", action.label, { className: "small", onclick: action.run }));
};
const ender = (id, what) => ({ label: "End", run: async () => {
  if (!confirm("End " + what + "? It stops working at once.")) return;
  try { await call("end", { id }); load(); } catch (e) { $("note").textContent = e.message; }
} });
async function load() {
  let d;
  try { d = await call("overview"); } catch (e) { $("note").textContent = secret ? e.message : "Open the dashboard from its link."; return; }
  $("in").hidden = false;
  $("note").textContent = (d.keys ? "Model keys come from " + d.keys + ". " : "No model keys yet: codes cannot get a key. ") + "Tabellar++ servers: " + d.servers.used + " of " + d.servers.max + ".";
  $("people").replaceChildren();
  if (!d.people.length) row($("people"), ["Nobody yet."]);
  for (const p of d.people) row($("people"), [PLAN[p.plan], "$" + p.limit + " a month", p.status === "active" ? (p.until ? "until " + day(p.until) : "no end") : "ended" + (p.ends_at ? ", server kept until " + day(p.ends_at) : ""), p.seen_at ? "seen " + day(p.seen_at) : "not used yet", p.error || ""], p.status === "active" ? ender(p.id, "this person's " + PLAN[p.plan]) : null);
  $("codes").replaceChildren();
  if (!d.codes.length) row($("codes"), ["None."]);
  for (const g of d.codes) row($("codes"), [PLAN[g.plan], "$" + g.limit + " a month", g.months ? g.months + " months" : "no end", "made " + day(g.created_at)], ender(g.id, "this unused code"));
}
$("make").onsubmit = async (e) => {
  e.preventDefault();
  const b = e.submitter || $("make").querySelector("button");
  b.disabled = true;
  try {
    const codes = await call("codes", { plan: $("plan").value, dollars: $("dollars").value, months: $("months").value, count: $("count").value });
    $("made").replaceChildren(el("p", "Shown only now. Send each friend their link.", { className: "small" }));
    for (const c of codes) {
      const line = $("made").appendChild(el("p"));
      line.appendChild(el("code", c.link));
      line.appendChild(el("button", "Copy", { className: "small", onclick: (ev) => navigator.clipboard.writeText(c.link).then(() => (ev.target.textContent = "Copied")) }));
    }
    load();
  } catch (err) { $("note").textContent = err.message; }
  b.disabled = false;
};
load();
</script>`,
  );
}
