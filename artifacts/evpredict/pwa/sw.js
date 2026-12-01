// Service worker: app shell and built assets are cached on install, so the app opens
// without network; a few GET endpoints fall back to the last response.
const VERSION = "__VERSION__";
const SHELL = `shell-${VERSION}`;
const DATA = "data";
const PRECACHE = __PRECACHE__;
// read-only data the app needs to open and show saved plans
const DATA_PATHS = ["/api/auth/me", "/api/me/state", "/api/me/routes", "/api/me/personal-models", "/api/me/stations",
  "/api/route/cities", "/api/vehicles/catalog", "/api/simulator/profiles"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith("shell-") && k !== SHELL).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// personal data leaves the device cache on logout and account deletion
self.addEventListener("message", (e) => {
  if (e.data === "clear-user-data") e.waitUntil(caches.delete(DATA));
});

async function networkFirst(req, cacheName, fallbackUrl) {
  try {
    const res = await fetch(req);
    if (res.ok) (await caches.open(cacheName)).put(fallbackUrl ?? req, res.clone());
    return res;
  } catch {
    const hit = await caches.match(fallbackUrl ?? req);
    if (hit) return hit;
    throw new Error("offline");
  }
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  if (req.mode === "navigate") {
    e.respondWith(networkFirst(req, SHELL, "/").catch(() => caches.match("/")));
    return;
  }
  if (url.pathname.startsWith("/api/")) {
    if (DATA_PATHS.includes(url.pathname)) e.respondWith(networkFirst(req, DATA));
    return;
  }
  // hashed assets, fonts and icons do not change under the same name
  e.respondWith(caches.match(req).then((hit) => hit ?? fetch(req).then((res) => {
    if (res.ok && (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/fonts/") || url.pathname.startsWith("/icons/"))) {
      const copy = res.clone();
      caches.open(SHELL).then((c) => c.put(req, copy));
    }
    return res;
  })));
});
