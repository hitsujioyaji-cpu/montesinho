// Offline copy of the walk-through. Page and code: network first, cache when offline. Data, textures and
// libraries: cache first (filled as they are used). A new build changes VERSION and drops the old cache.
const VERSION = "202612222338";
// Other apps live on the same address: name the cache after this app's folder and only delete its own old ones.
const PREFIX = `walk-${new URL(self.registration.scope).pathname}-`, CACHE = PREFIX + VERSION;
self.addEventListener("install", (e) => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE && (k.startsWith(PREFIX) || /^walk-[0-9]+$/.test(k))) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  const fresh = req.mode === "navigate" || /\.(js|html|webmanifest)$/.test(url.pathname) && url.origin === location.origin;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const key = url.origin === location.origin ? url.origin + url.pathname : req.url;   // ignore ?v= on our files
    if (fresh) {
      try {
        const res = await fetch(req);
        if (res.ok) cache.put(key, res.clone());
        return res;
      } catch (err) {
        const hit = await cache.match(key);
        if (hit) return hit;
        throw err;
      }
    }
    const hit = await cache.match(key);
    if (hit) return hit;
    const res = await fetch(req);
    if (res.ok || res.type === "opaque") cache.put(key, res.clone());
    return res;
  })());
});
