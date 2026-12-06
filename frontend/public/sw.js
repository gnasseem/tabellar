// Tabellar's service worker: the built interface's files from the cache, so
// the window opens at once, and Web Push (server/push.ts). Nothing of the
// mail is cached: /api, /db and /events always go to the server.

const CACHE = "tabellar-shell-1";

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

const OFFLINE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tabellar</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;color:#57534f;background:#fdfcfa}@media(prefers-color-scheme:dark){body{background:#1c1a19;color:#b9b4ae}}main{max-width:22rem;padding:1.5rem}h1{font-size:1.25rem;color:inherit}</style>
<main><h1>Tabellar is out of reach</h1><p>This device is offline, or the computer Tabellar runs on is. It opens again once both are online.</p><p><a href="/">Try again</a></p></main>`;

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // The files of a build never change under their name.
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.match(request).then(
        (hit) =>
          hit ||
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              caches.open(CACHE).then((c) => c.put(request, copy));
            }
            return response;
          }),
      ),
    );
    return;
  }
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(() => new Response(OFFLINE, { headers: { "Content-Type": "text/html; charset=utf-8" } })));
  }
});

self.addEventListener("push", (event) => {
  let m = {};
  try {
    m = event.data ? event.data.json() : {};
  } catch {
    m = { body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    self.registration.showNotification(m.title || "Tabellar", {
      body: m.body || "",
      tag: m.tag || undefined,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      data: { url: m.url || "/" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((open) => {
      const here = open.find((c) => new URL(c.url).origin === self.location.origin);
      if (here) return here.focus();
      return self.clients.openWindow(url);
    }),
  );
});
