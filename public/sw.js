const SHELL = "nutritrack-shell-v14", DATA = "nutritrack-data-v3";
const FILES = ["/", "/app.js", "/chat.js", "/report.js", "/barcode.js", "/scanner.js", "/health.js", "/coach.js", "/telegram.js", "/plus.js", "/tour.js", "/review.js", "/style.css", "/manifest.webmanifest", "/icon-192.png"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== SHELL && k !== DATA).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
// Netzwerk zuerst, bei Ausfall der letzte gespeicherte Stand: App-Hülle und GET-Daten bleiben offline lesbar. Schreiben geht nur online.
self.addEventListener("fetch", (e) => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== "GET" || u.origin !== location.origin || u.pathname === "/mcp" || ["/api/tokens", "/api/sessions", "/api/config", "/api/report.pdf", "/api/export.csv", "/api/export/all.zip"].includes(u.pathname)) return; // sensible Daten nie zwischenspeichern
  const cacheName = u.pathname.startsWith("/api/") ? DATA : SHELL;
  e.respondWith(fetch(r).then((res) => { if (res.status === 401) caches.delete(DATA); if (res.ok) { const c = res.clone(); caches.open(cacheName).then((ch) => ch.put(r, c)); } return res; }).catch(() => caches.match(r).then((m) => m || Response.error())));
});
