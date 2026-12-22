// No API caching, even on errors. A waiting worker activates once old tabs close.
const cacheName = "sekret-public-1";
const files = [
  "/logo.svg",
  "/icon-192.png",
  "/icon-512.png",
  "/touch.png",
  "/offline.html",
];
self.addEventListener("install", (e) =>
  e.waitUntil(caches.open(cacheName).then((c) => c.addAll(files))),
);
self.addEventListener("activate", (e) =>
  e.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (name.startsWith("sekret-public-") && name !== cacheName)
          await caches.delete(name);
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener("fetch", (e) => {
  const req = e.request,
    url = new URL(req.url);
  if (
    req.method !== "GET" ||
    url.origin !== location.origin ||
    req.headers.has("authorization") ||
    url.search ||
    url.pathname.startsWith("/api") ||
    url.pathname === "/ws"
  )
    return;
  if (req.mode === "navigate" && url.pathname === "/") {
    e.respondWith(
      fetch(req).catch(() =>
        caches.open(cacheName).then((c) => c.match("/offline.html")),
      ),
    );
  } else if (files.includes(url.pathname)) {
    e.respondWith(
      caches
        .open(cacheName)
        .then(async (c) => (await c.match(req)) || fetch(req)),
    );
  }
});
