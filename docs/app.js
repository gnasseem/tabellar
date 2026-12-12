// The home page's working copy of Tabellar's window, with made-up mail, and the
// install box. Everything the window shows is worked out from S each time.

const app = document.getElementById("app");
const sheet = app.querySelector(".sheet");
const toastEl = app.querySelector(".toast");
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

const LEVELS = {
  observe: "Sorts and tells you. Nothing is drafted.",
  suggest: "Drafts and todos wait for your yes.",
  assist: "Drafts replies and adds todos. You send.",
  autopilot: "Sends simple replies after five minutes, unless you stop it.",
};

const MAIL = {
  maya: { who: "Maya Okafor", ini: "MO", addr: "maya@northgate.example", when: "today 0:56", subject: "Contract for the March pilot", group: "Needs you", status: "Reply ready", summary: "Maya asks whether the pilot starts on 2 or 9 March. Legal has agreed to the terms.", body: ["Hi Iris,", "Legal is happy with the pilot terms. The only open point is the start date. Can you do Monday 2 March, or would the 9th be safer for your team?", "Maya"] },
  daniel: { who: "Daniel Reyes", ini: "DR", addr: "daniel@reyes.example", when: "today 0:23", subject: "Dinner on Thursday?", group: "Needs you", status: "Reply ready", summary: "Daniel asks whether you are free for dinner on Thursday at 8.", body: ["Hi Iris,", "Are you free for dinner on Thursday? I was thinking 8, at Ferro.", "Daniel"] },
  priya: { who: "Priya Natarajan", ini: "PN", addr: "priya@studio.example", when: "Wed", subject: "Review moved to 3pm?", group: "Needs you", status: "Meeting to confirm", summary: "Priya wants to move Thursday's design review to 15:00.", body: ["Hi Iris,", "Could we move Thursday's design review to 3pm? The prototype needs one more morning.", "Priya"] },
  tomas: { who: "Tomas Lind", ini: "TL", addr: "tomas@lindprint.example", when: "Wed", subject: "Proofs are on their way", group: "Clients", status: "", summary: "The printed proofs leave on Friday by courier.", body: ["Hi Iris,", "The proofs leave on Friday. I will send the tracking link once they are with the courier.", "Tomas"] },
  bank: { who: "Northwind Bank", ini: "NB", addr: "statements@northwind.example", when: "Wed", subject: "Your November statement is ready", group: "Money", status: "Labelled Money", summary: "November's statement. Nothing to pay.", body: ["Your statement for November is ready in online banking."] },
  juno: { who: "Juno Park", ini: "JP", addr: "juno@quarterly.example", when: "Wed", subject: "Interview on independent studios", group: "Press", status: "", summary: "Juno thanks you for the call and will send a draft next week.", body: ["Hi Iris,", "Thanks for your time today. I will send the draft over next week for a fact check.", "Juno"] },
  sam: { who: "Sam Whitaker", ini: "SW", addr: "sam@whitaker.example", when: "Wed", subject: "Notes from Tuesday", group: "People", status: "Todo added", summary: "Sam asks for the notes from Tuesday's call.", body: ["Hi Iris,", "Could you send me your notes from Tuesday's call? No rush, end of the week is fine.", "Sam"] },
  weekly: { who: "The Weekly", ini: "TW", addr: "hello@theweekly.example", when: "Wed", subject: "Five things this week", group: "People", status: "Summed up", summary: "A newsletter: five links on design tools and studio pricing.", body: ["Five things worth your time this week, from new design tools to how small studios price their work."] },
};

const LINES = [
  { id: "daniel", sub: "Dinner on Thursday?", tag: "Reply drafted", draft: { to: "daniel@reyes.example", hi: "Hi Daniel,", choices: [["Yes", "Thursday at 8 sounds lovely. See you there."], ["No", "I can't make Thursday, sorry. Another evening soon?"]] }, answers: ["Yes", "No", "Discard"], said: { Yes: "Sent to Daniel", No: "Sent to Daniel", Discard: "Draft discarded" } },
  { id: "maya", sub: "Contract for the March pilot", tag: "Reply drafted", draft: { to: "maya@northgate.example", hi: "Hi Maya,", lead: "Legal is happy with the terms, so we can start on", choices: [["2 March", "Monday 2 March."], ["9 March", "Monday 9 March, which gives the team a week."]] }, answers: ["2 March", "9 March", "Discard"], said: { "2 March": "Sent to Maya", "9 March": "Sent to Maya", Discard: "Draft discarded" } },
  { id: "priya", sub: "Design review with Priya", tag: "Thursday 15:00", answers: ["Add to calendar", "Dismiss"], said: { "Add to calendar": "On your calendar, Thursday 15:00", Dismiss: "Dismissed" } },
  { id: "sam", sub: "Send Sam the notes from Tuesday's call", tag: "Today", answers: ["Done", "Tomorrow", "Next week"], said: { Done: "Done", Tomorrow: "Moved to tomorrow", "Next week": "Moved to next week" } },
];

const ASK = [
  ["What does Maya need from me?", "A start date for the March pilot: Monday 2 March or the 9th. Legal has agreed the terms, so that is the only open point. Your reply is drafted with both dates; pick one in the Brief."],
  ["Who owes me an answer?", "Juno Park, on the interview questions you sent on Monday, and Tomas Lind, who has not said which address the proofs go to. Both are in Follow-ups, with a nudge ready if you want one."],
  ["What came in overnight?", "Nine emails. Four need you: two replies, a meeting to confirm and a todo. The rest is done: a statement labelled Money, a newsletter summed up, a sign-in code copied, a sale marked read and a train receipt labelled Travel."],
];

const S = {
  view: "brief",
  level: "assist",
  open: "daniel",
  answered: {}, // line id: the answer picked
  gone: {}, // line id: true once it has left the Brief
  mail: "maya",
  todo: { notes: false, contract: false, train: true },
  nudged: {},
  rules: [
    { text: "Archive receipts and label them Money", read: "When a receipt arrives: label it Money, archive it.", on: true, note: "14 this month" },
    { text: "Newsletters go in the Brief once a day, not the inbox", read: "When a newsletter arrives: keep it out of the inbox, list it in tomorrow's Brief.", on: true, note: "31 this month" },
    { text: "Tell me on Telegram when Maya writes", read: "When Maya Okafor writes: send it to Telegram at once.", on: false, note: "Off" },
  ],
  chat: [],
  countdown: null,
  enter: true, // the view is new, so its rows come in
  opening: null, // the line whose draft just opened
  just: null, // the line just answered
};

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const CHECK = '<svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>';
const UP = '<svg viewBox="0 0 24 24"><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></svg>';

// What follows from the answers.
const samDone = () => S.answered.sam === "Done" || S.todo.notes;
const handled = (id) => (id === "sam" ? !!S.answered.sam || S.todo.notes : !!S.answered[id]);
const waiting = () => LINES.filter((l) => !handled(l.id) || (S.answered[l.id] && !S.gone[l.id]));
const counts = () => ({
  inbox: ["maya", "daniel", "priya"].filter((id) => !S.answered[id]).length,
  replies: ["maya", "daniel"].filter((id) => !S.answered[id]).length,
  todos: samDone() || S.answered.sam ? 0 : 1,
  meetings: S.answered.priya ? 0 : 1,
  waiting: ["juno", "tomas"].filter((id) => !S.nudged[id]).length,
});

// ---------- Views ----------

function briefView() {
  const lines = waiting();
  const left = LINES.filter((l) => !handled(l.id)).length;
  const words = ["Nothing needs you.", "1 thing needs you.", "2 things need you.", "3 things need you.", "4 things need you."];
  if (!lines.length)
    return `<div class="v brief">
      <h2 class="date">Thursday <span>26 November</span></h2>
      <div class="clear"><span class="tick">${CHECK}</span><b>Nothing needs you.</b><p>13 emails handled today. The rest of the day is yours.</p><button class="link" data-reset>Start over</button></div>
    </div>`;
  return `<div class="v brief">
    <h2 class="date">Thursday <span>26 November</span></h2>
    <p class="sub">${words[left]}</p>
    <h3>Needs you today</h3>
    <ul class="lines">${lines.map(lineView).join("")}</ul>
  </div>`;
}

function lineView(l) {
  const m = MAIL[l.id === "sam" ? "sam" : l.id];
  const picked = S.answered[l.id];
  if (picked)
    return `<li class="line said${S.just === l.id ? " just" : ""}" data-line="${l.id}"><div><div class="line-head"><i class="av ok">${CHECK}</i><div class="who"><b>${esc(l.said[picked])}</b><span>${esc(l.sub)}</span></div><div class="answers"><button class="ghost" data-undo="${l.id}">Undo</button></div></div></div></li>`;
  const open = S.open === l.id && l.draft && S.level !== "observe";
  let tag = l.tag;
  if (l.draft && S.level === "observe") tag = "Needs a reply";
  if (l.id === "daniel" && S.level === "autopilot" && S.countdown !== null) tag = `Replying in ${Math.floor(S.countdown / 60)}:${String(S.countdown % 60).padStart(2, "0")}`;
  const answers = l.draft && S.level === "observe" ? ["Open"] : l.answers;
  return `<li class="line${open ? " open" : ""}${open && S.opening === l.id ? " opening" : ""}" data-line="${l.id}"><div>
    <div class="line-head" ${l.draft ? `data-toggle="${l.id}"` : ""}>
      <i class="av">${m.ini}</i>
      <div class="who"><b>${esc(m.who)}</b><em class="${tag.startsWith("Replying") ? "going" : ""}">${esc(tag)}</em><span>${esc(l.sub)}</span></div>
      <div class="answers">${answers.map((a, i) => `<button class="${i ? "ghost" : "pri"}" data-answer="${l.id}" data-pick="${esc(a)}">${esc(a)}</button>`).join("")}</div>
    </div>
    ${open ? draftView(l.draft) : ""}
  </div></li>`;
}

function draftView(d) {
  return `<div class="draft">
    <p class="to">To ${esc(d.to)}</p>
    <p>${esc(d.hi)}</p>
    ${d.lead ? `<p>${esc(d.lead)}</p>` : ""}
    <dl>${d.choices.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
    <p>Iris</p>
  </div>`;
}

function inboxView() {
  const groups = {};
  for (const [id, m] of Object.entries(MAIL)) (groups[m.group] ??= []).push(id);
  const n = counts().inbox;
  const m = MAIL[S.mail];
  const status = (id) => (["maya", "daniel"].includes(id) && S.answered[id] ? (S.answered[id] === "Discard" ? "" : "Replied") : id === "priya" && S.answered.priya ? (S.answered.priya === "Dismiss" ? "" : "On your calendar") : id === "sam" && samDone() ? "Done" : MAIL[id].status);
  const needs = (id) => MAIL[id].group === "Needs you" && !S.answered[id];
  return `<div class="v inbox">
    <header class="bar"><h2>Inbox</h2><span class="seg"><span>Needs you <i>${n || ""}</i></span><span class="on">All</span></span><span class="search"><svg viewBox="0 0 24 24"><path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/></svg>Search mail</span></header>
    <div class="split${S.reading ? " reading" : ""}">
      <div class="list">${Object.entries(groups)
        .map(([g, ids]) => `<h4>${g}</h4>${ids.map((id) => `<button class="mail${S.mail === id ? " sel" : ""}${needs(id) ? " needs" : ""}" data-mail="${id}"><i></i><b>${esc(MAIL[id].who)}</b><span>${esc(MAIL[id].subject)}</span><em>${esc(status(id))}</em><time>${MAIL[id].when.replace("today ", "")}</time></button>`).join("")}`)
        .join("")}</div>
      <article class="reader">
        <button class="back" data-back>Inbox</button>
        <h3>${esc(m.who)}</h3>
        <p class="addr">${esc(m.addr)}, ${esc(m.when)}</p>
        <h4>${esc(m.subject)}</h4>
        <p class="summary">${esc(m.summary)}</p>
        ${status(S.mail) ? `<p class="state"><i class="${needs(S.mail) ? "dot" : "dot quiet"}"></i>${esc(status(S.mail))}</p>` : ""}
        <div class="body">${m.body.map((p) => `<p>${esc(p)}</p>`).join("")}</div>
      </article>
    </div>
  </div>`;
}

function askView() {
  const asked = new Set(S.chat.filter((c) => c.me).map((c) => c.text));
  const chips = ASK.filter(([q]) => !asked.has(q));
  return `<div class="v ask">
    <div class="thread">${
      S.chat.length
        ? S.chat.map((c) => `<p class="${c.me ? "me" : "it"}">${esc(c.shown ?? c.text)}</p>`).join("")
        : `<div class="ask-empty"><h2>Ask about your mail</h2><p>It knows your inbox, your calendar and how you write.</p></div>`
    }</div>
    ${chips.length ? `<div class="chips">${chips.map(([q]) => `<button data-ask="${esc(q)}">${esc(q)}</button>`).join("")}</div>` : ""}
    <form class="composer" data-form="ask"><input name="q" placeholder="Ask about your mail" autocomplete="off" aria-label="Ask about your mail" /><button aria-label="Ask">${UP}</button></form>
  </div>`;
}

function rulesView() {
  return `<div class="v page">
    <h2 class="title">Automations</h2>
    <p class="sub">Say what Tabellar should do from now on.</p>
    <form class="composer rule-say" data-form="rule"><input name="r" placeholder="From now on, label anything from Juno as Press" autocomplete="off" aria-label="A new automation" /><button aria-label="Add">${UP}</button></form>
    <ul class="rows">${S.rules
      .map(
        (r, i) => `<li class="row${r.fresh ? " fresh" : ""}"><div><b>${esc(r.text)}</b><span>${esc(r.read)}</span></div><em>${esc(r.on ? r.note : r.tried ?? "Off")}</em><button class="switch${r.on ? " on" : ""}" role="switch" aria-checked="${r.on}" aria-label="Turn on" data-rule="${i}"><i></i></button></li>`,
      )
      .join("")}</ul>
  </div>`;
}

function listView(title, sub, rows, empty) {
  return `<div class="v page">
    <h2 class="title">${title}</h2>
    <p class="sub">${sub}</p>
    ${rows.length ? `<ul class="rows">${rows.join("")}</ul>` : `<p class="none">${empty}</p>`}
  </div>`;
}

function repliesView() {
  const rows = ["daniel", "maya"]
    .filter((id) => !S.answered[id])
    .map((id) => `<li class="row"><i class="av">${MAIL[id].ini}</i><div><b>${esc(MAIL[id].who)}</b><span>${esc(MAIL[id].subject)}</span></div><button class="pri" data-review="${id}">Review</button></li>`);
  return listView("Replies", "Drafted in your voice, waiting for you.", rows, "No replies waiting. Everything drafted has gone out.");
}

function todosView() {
  const due = S.answered.sam === "Tomorrow" ? "Tomorrow" : S.answered.sam === "Next week" ? "Next week" : "Today";
  const items = [
    ["notes", "Send Sam the notes from Tuesday's call", due, samDone()],
    ["contract", "Sign the pilot contract", "Friday", S.todo.contract],
    ["train", "Book the train to Lyon", "Done", S.todo.train],
  ];
  const rows = items.map(([id, text, when, done]) => `<li class="row todo${done ? " done" : ""}"><button class="box" role="checkbox" aria-checked="${done}" aria-label="Done" data-todo="${id}">${CHECK}</button><div><b>${esc(text)}</b></div><em>${esc(done ? "Done" : when)}</em></li>`);
  return listView("Todos", "Only from mail that asks you to do something.", rows, "");
}

function meetingsView() {
  const rows = [];
  if (S.answered.priya !== "Dismiss")
    rows.push(`<li class="row"><i class="av">PN</i><div><b>Design review with Priya</b><span>Thursday 15:00, your calendar is free</span></div>${S.answered.priya ? `<em class="ok">On your calendar</em>` : `<button class="pri" data-answer="priya" data-pick="Add to calendar">Add to calendar</button>`}</li>`);
  if (S.answered.daniel === "Yes") rows.push(`<li class="row"><i class="av">DR</i><div><b>Dinner with Daniel</b><span>Thursday 20:00, Ferro</span></div><em class="ok">On your calendar</em></li>`);
  return listView("Meetings", "Times taken from mail, checked against your calendar.", rows, "No meetings to confirm.");
}

function waitingView() {
  const items = [
    ["juno", "JP", "Juno Park", "Interview questions, sent Monday"],
    ["tomas", "TL", "Tomas Lind", "Which address the proofs go to, sent Tuesday"],
  ];
  const rows = items.map(([id, ini, who, what]) => `<li class="row"><i class="av">${ini}</i><div><b>${who}</b><span>${what}</span></div>${S.nudged[id] ? `<em class="ok">Nudge drafted</em>` : `<button class="ghost" data-nudge="${id}">Nudge</button>`}</li>`);
  return listView("Follow-ups", "People who owe you an answer.", rows, "");
}

const VIEWS = { brief: briefView, inbox: inboxView, ask: askView, rules: rulesView, replies: repliesView, todos: todosView, meetings: meetingsView, waiting: waitingView };

// ---------- Drawing ----------

function paint() {
  sheet.innerHTML = VIEWS[S.view]();
  if (S.enter) sheet.firstElementChild.classList.add("enter");
  S.enter = false;
  S.opening = S.just = null;
  const c = counts();
  for (const b of app.querySelectorAll("[data-count]")) {
    const n = c[b.dataset.count];
    if (b.textContent !== String(n || "")) {
      b.textContent = n || "";
      b.classList.remove("bump");
      void b.offsetWidth;
      b.classList.add("bump");
    }
    b.classList.toggle("red", b.dataset.count === "inbox");
  }
  for (const t of app.querySelectorAll("[data-view]")) t.setAttribute("aria-selected", String(t.dataset.view === S.view));
  movePill();
  const thread = sheet.querySelector(".thread");
  if (thread) thread.scrollTop = thread.scrollHeight;
}

function movePill() {
  const on = app.querySelector(`[data-view="${S.view}"]`);
  const pill = app.querySelector(".pill-bg");
  if (!on) return;
  pill.style.width = `${on.offsetWidth}px`;
  pill.style.height = `${on.offsetHeight}px`;
  pill.style.transform = `translate(${on.offsetLeft}px, ${on.offsetTop}px)`;
}

function go(view) {
  if (view === S.view) return;
  S.view = view;
  S.enter = true;
  S.reading = false;
  S.opening = S.open;
  if (document.startViewTransition && !still) document.startViewTransition(paint);
  else paint();
}

let toastTimer;
function toast(text) {
  toastEl.textContent = text;
  toastEl.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("on"), 2600);
}

// An answer stays on its line with Undo for a moment, then the line folds away.
const leaving = {};
function answer(id, pick) {
  if (pick === "Open") {
    S.mail = id;
    return go("inbox");
  }
  S.answered[id] = pick;
  if (id === "daniel") S.countdown = null;
  const next = LINES.find((l) => l.draft && !S.answered[l.id]);
  if (S.open === id) S.open = next?.id ?? null;
  S.just = id;
  S.opening = S.open;
  paint();
  clearTimeout(leaving[id]);
  leaving[id] = setTimeout(() => {
    const li = sheet.querySelector(`[data-line="${id}"]`);
    if (!li || S.view !== "brief") return (S.gone[id] = true), paint();
    li.classList.add("leaving");
    setTimeout(() => {
      S.gone[id] = true;
      paint();
    }, still ? 0 : 450);
  }, 2400);
}

function undo(id) {
  clearTimeout(leaving[id]);
  delete S.answered[id];
  delete S.gone[id];
  if (id === "sam") S.todo.notes = false;
  if (LINES.find((l) => l.id === id).draft) S.open = S.opening = id;
  if (id === "daniel" && S.level === "autopilot") S.countdown = 300;
  paint();
}

function ask(q) {
  q = q.trim();
  if (!q) return;
  const known = ASK.find(([k]) => k.toLowerCase() === q.toLowerCase());
  const reply = known ? known[1] : "This preview only knows the made-up mail here. Install Tabellar and ask about yours.";
  S.chat.push({ me: true, text: q });
  const it = { me: false, text: reply, shown: "" };
  S.chat.push(it);
  paint();
  const words = reply.split(" ");
  let i = 0;
  const t = setInterval(() => {
    i++;
    it.shown = words.slice(0, i).join(" ");
    const last = sheet.querySelector(".thread .it:last-child");
    if (last && S.view === "ask") {
      last.textContent = it.shown;
      last.parentElement.scrollTop = last.parentElement.scrollHeight;
    }
    if (i >= words.length) {
      clearInterval(t);
      delete it.shown;
    }
  }, still ? 0 : 32);
}

function addRule(text) {
  text = text.trim().replace(/^from now on,?\s*/i, "");
  if (!text) return;
  text = text[0].toUpperCase() + text.slice(1);
  const n = 2 + (text.length % 5);
  S.rules.unshift({ text, read: "Off until you turn it on. Tried on the last 30 days first.", on: false, note: "New", tried: `Would have caught ${n}`, fresh: true });
  paint();
  setTimeout(() => delete S.rules[0].fresh, 800);
}

// ---------- Events ----------

app.addEventListener("click", (e) => {
  const t = e.target.closest("button, [data-toggle]");
  app.classList.add("touched");
  if (!t) return;
  const d = t.dataset;
  if (d.view) return go(d.view);
  if (d.answer) {
    e.stopPropagation();
    const l = LINES.find((x) => x.id === d.answer);
    if (S.view !== "brief") toast(l.said[d.pick]);
    return answer(d.answer, d.pick);
  }
  if (d.undo) return undo(d.undo);
  if (d.toggle) {
    S.open = S.open === d.toggle ? null : d.toggle;
    S.opening = S.open;
    return paint();
  }
  if ("back" in d) {
    S.reading = false;
    return paint();
  }
  if (d.mail) {
    S.mail = d.mail;
    S.reading = true;
    return paint();
  }
  if (d.ask) return ask(d.ask);
  if (d.review) {
    S.open = d.review;
    return go("brief");
  }
  if (d.todo) {
    if (d.todo === "notes") {
      if (samDone()) return undo("sam");
      S.todo.notes = true;
      S.answered.sam = "Done";
      S.gone.sam = true;
    } else S.todo[d.todo] = !S.todo[d.todo];
    return paint();
  }
  if (d.nudge) {
    S.nudged[d.nudge] = true;
    toast("A short nudge is in your Drafts");
    return paint();
  }
  if (d.rule) {
    const r = S.rules[+d.rule];
    r.on = !r.on;
    toast(r.on ? "On. It runs on new mail from now." : "Off");
    return paint();
  }
  if ("reset" in d) {
    for (const k of ["answered", "gone", "nudged"]) S[k] = {};
    S.todo = { notes: false, contract: false, train: true };
    S.open = "daniel";
    if (S.level === "autopilot") S.countdown = 300;
    return paint();
  }
});

app.addEventListener("submit", (e) => {
  e.preventDefault();
  const f = e.target;
  if (f.dataset.form === "ask") ask(f.q.value);
  if (f.dataset.form === "rule") addRule(f.r.value);
  const input = sheet.querySelector(`[data-form="${f.dataset.form}"] input`);
  if (input) input.focus();
});

// The level, as in the app's sidebar.
const levelBtn = app.querySelector(".level-btn");
const levelMenu = app.querySelector(".level-menu");
levelMenu.innerHTML = Object.entries(LEVELS)
  .map(([k, v]) => `<button role="menuitemradio" data-level-pick="${k}"><b>${k[0].toUpperCase() + k.slice(1)}</b><span>${v}</span></button>`)
  .join("");
levelBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  const open = levelMenu.hidden;
  levelMenu.hidden = !open;
  levelBtn.setAttribute("aria-expanded", String(open));
  for (const b of levelMenu.querySelectorAll("button")) b.setAttribute("aria-checked", String(b.dataset.levelPick === S.level));
});
levelMenu.addEventListener("click", (e) => {
  const b = e.target.closest("[data-level-pick]");
  if (!b) return;
  e.stopPropagation();
  S.level = b.dataset.levelPick;
  app.querySelector("[data-level]").textContent = b.querySelector("b").textContent;
  app.dataset.level = S.level;
  levelMenu.hidden = true;
  levelBtn.setAttribute("aria-expanded", "false");
  S.countdown = S.level === "autopilot" && !S.answered.daniel ? 300 : null;
  toast(`${b.querySelector("b").textContent}: ${LEVELS[S.level]}`);
  if (S.view !== "brief") go("brief");
  else paint();
});
document.addEventListener("click", () => {
  levelMenu.hidden = true;
  levelBtn.setAttribute("aria-expanded", "false");
});

// Autopilot's countdown on Daniel's reply, sped up so it can be seen to go.
setInterval(() => {
  if (S.countdown === null) return;
  S.countdown = Math.max(0, S.countdown - 15);
  if (S.countdown === 0) {
    S.countdown = null;
    toast("Autopilot sent your reply to Daniel");
    return answer("daniel", "Yes");
  }
  const em = sheet.querySelector('[data-line="daniel"] em');
  if (em) em.textContent = `Replying in ${Math.floor(S.countdown / 60)}:${String(S.countdown % 60).padStart(2, "0")}`;
}, 1000);

addEventListener("resize", movePill);
app.dataset.level = S.level;
paint();

// The never list is struck through as it comes into view.
const never = document.querySelector(".never ul");
if (never)
  new IntersectionObserver(
    ([e], o) => {
      if (!e.isIntersecting) return;
      never.classList.add("struck");
      o.disconnect();
    },
    { threshold: 0.6 },
  ).observe(never);

// The installer for this computer, and the other a tap away.
const pickOs = (os) => {
  for (const t of document.querySelectorAll("[data-os]")) t.setAttribute("aria-selected", String(t.dataset.os === os));
  for (const d of document.querySelectorAll("[data-for]")) d.hidden = d.dataset.for !== os;
};
for (const t of document.querySelectorAll("[data-os]")) t.addEventListener("click", () => pickOs(t.dataset.os));
if (/Windows/.test(navigator.userAgent)) pickOs("win");
for (const b of document.querySelectorAll("[data-copy]"))
  b.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(b.dataset.copy);
      b.textContent = "Copied";
    } catch {
      b.textContent = "Select it";
    }
    setTimeout(() => (b.textContent = "Copy"), 1800);
  });
