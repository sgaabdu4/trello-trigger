// Pass-through service worker for Android PWA install without caching live API state.
/** @typedef {import('../types/internal.d.ts').ServiceWorkerScope} ServiceWorkerScope */

/** @param {typeof self} scope @returns {scope is ServiceWorkerScope & typeof self} */
function isServiceWorker(scope) {
  return "skipWaiting" in scope && "clients" in scope;
}

/** @param {ServiceWorkerScope} worker */
function passThrough(worker) {
  worker.addEventListener("install", () => {
    worker.skipWaiting();
  });

  worker.addEventListener("activate", (event) => {
    event.waitUntil(worker.clients.claim());
  });

  worker.addEventListener("fetch", (event) => {
    const url = new URL(event.request.url);
    if (url.pathname.startsWith("/api/") || event.request.method !== "GET") {
      return;
    }
    event.respondWith(fetch(event.request));
  });
}

if (isServiceWorker(self)) passThrough(self);
