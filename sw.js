const CACHE_NAME = "card-vault-v62";
const VENDOR_CACHE = "card-vault-vendor-v1";
const APP_SHELL = [
  "./",
  "./index.html",
  "./wealth.js",
  "./manifest.webmanifest",
  "./icon.svg",
  "./icon-192.png",
  "./icon-512.png",
  "./apple-touch-icon.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((c) => c.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((k) => (k === CACHE_NAME || k === VENDOR_CACHE ? null : caches.delete(k)))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.pathname.endsWith("/version.json")) return;
  if (url.hostname.endsWith(".supabase.co") || url.hostname.endsWith(".supabase.in")) return;
  if (url.hostname.includes("cdn.jsdelivr.net")) {
    event.respondWith(
      caches.open(VENDOR_CACHE).then((c) => c.match(req).then((hit) => {
        const net = fetch(req).then((r) => { if (r && r.ok) c.put(req, r.clone()); return r; }).catch(() => hit);
        return hit || net;
      }))
    );
    return;
  }
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(new Request(req, { cache: "no-cache" }))
        .then((res) => { if (res && res.ok) { const cp = res.clone(); caches.open(CACHE_NAME).then((c) => c.put(req, cp)); } return res; })
        .catch(() => caches.match(req).then((h) => h || caches.match("./index.html")))
    );
  }
});
