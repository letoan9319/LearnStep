// Shows an offline page when a page cannot be opened without a network.
// It never stores pages, API responses or documents, because they hold private study data.
const CACHE = "learnstep-offline-v1";
const OFFLINE_PAGE = "/offline.html";
const FILES = [OFFLINE_PAGE, "/icons/icon-192.png"];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(FILES.map((url) => new Request(url, { cache: "reload" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith("learnstep-") && name !== CACHE).map((name) => caches.delete(name)));
    await self.registration.navigationPreload?.enable();
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (request.mode === "navigate" && !url.pathname.startsWith("/api/")) {
    event.respondWith((async () => {
      try {
        return (await event.preloadResponse) ?? (await fetch(request));
      } catch {
        return (await caches.match(OFFLINE_PAGE)) ?? Response.error();
      }
    })());
    return;
  }
  // The offline page's own image; everything else goes straight to the network.
  if (url.pathname === "/icons/icon-192.png") {
    event.respondWith(caches.match(request).then((cached) => cached ?? fetch(request)));
  }
});
