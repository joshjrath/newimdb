/*
 * Specular service worker.
 *
 * WHAT IS CACHED (and nothing else):
 *   - build assets under /_next/static/ (content-hashed, public code and CSS), app icons under
 *     /icons/, and font files;
 *   - the offline shell page /offline (no personal data in its HTML) and the assets it needs.
 * WHAT IS NEVER CACHED: any /api/ response (auth, backups, uploads, posters, data), any other
 *   HTML page (they are private and personalised), anything cross-origin, anything not GET.
 * Library content you mark "available offline" is kept by the page in IndexedDB, not here.
 *
 * Versioned by the ?v= query on registration: a new deploy registers a new script URL, which
 * installs alongside the old one and waits until you choose "Reload" (no surprise reloads).
 */
const VERSION = new URL(self.location.href).searchParams.get("v") || "dev";
const PREFIX = "specular-";
const STATIC = `${PREFIX}static-${VERSION}`;
const SHELL = `${PREFIX}shell-${VERSION}`;
const OFFLINE_URL = "/offline";
const SHELL_EXTRAS = ["/icons/icon-192.png", "/icons/apple-touch-icon.png"];

function isStaticAsset(url) {
  return url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/") || /\.(woff2?|ttf|otf)$/.test(url.pathname);
}
function neverCache(url) {
  return url.pathname.startsWith("/api/") || url.pathname.startsWith("/_next/image") || url.pathname.startsWith("/_next/data");
}
function cacheable(res) {
  return res && res.ok && res.type === "basic" && !res.redirected;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const shell = await caches.open(SHELL);
      const res = await fetch(OFFLINE_URL, { credentials: "same-origin", cache: "no-store" });
      if (!cacheable(res)) return; // signed out or server trouble: try again next time
      const html = await res.clone().text();
      await shell.put(OFFLINE_URL, res);
      const assets = new Set(SHELL_EXTRAS);
      for (const m of html.matchAll(/(?:src|href)="(\/_next\/static\/[^"?#]+)"/g)) assets.add(m[1]);
      const stat = await caches.open(STATIC);
      await Promise.all(
        [...assets].map(async (a) => {
          try {
            const r = await fetch(a, { credentials: "same-origin" });
            if (cacheable(r)) await stat.put(a, r);
          } catch {}
        }),
      );
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k.startsWith(PREFIX) && k !== STATIC && k !== SHELL) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "skip-waiting") self.skipWaiting();
  if (event.data && event.data.type === "clear-caches") {
    event.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith(PREFIX)).map((k) => caches.delete(k)))));
  }
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || neverCache(url)) return; // straight to the network

  if (isStaticAsset(url)) {
    event.respondWith(
      (async () => {
        const hit = await caches.match(req, { ignoreVary: true });
        if (hit) return hit;
        const res = await fetch(req);
        if (cacheable(res)) {
          const copy = res.clone();
          caches.open(STATIC).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })(),
    );
    return;
  }

  if (req.mode === "navigate") {
    // Pages are private: always from the network, never stored. Offline → the offline shell.
    event.respondWith(
      (async () => {
        try {
          return await fetch(req);
        } catch {
          const shell = await caches.match(OFFLINE_URL);
          return shell || new Response("You're offline.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
        }
      })(),
    );
  }
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {}
  const title = typeof data.title === "string" ? data.title.slice(0, 80) : "Specular";
  const href = typeof data.href === "string" && data.href.startsWith("/") && !data.href.startsWith("//") ? data.href : "/";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === "string" ? data.body.slice(0, 200) : "",
      tag: typeof data.tag === "string" ? data.tag : undefined,
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      data: { href },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const href = (event.notification.data && event.notification.data.href) || "/";
  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const c of all) {
        if (new URL(c.url).origin === self.location.origin) {
          await c.focus();
          return c.navigate(href);
        }
      }
      return self.clients.openWindow(href);
    })(),
  );
});
