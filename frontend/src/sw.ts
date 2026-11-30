/// <reference lib="webworker" />
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from "workbox-precaching";
import { NavigationRoute, registerRoute } from "workbox-routing";
import { CacheFirst, NetworkFirst } from "workbox-strategies";
import { ExpirationPlugin } from "workbox-expiration";

declare let self: ServiceWorkerGlobalScope;

precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();
registerRoute(new NavigationRoute(createHandlerBoundToURL("/index.html"), { denylist: [/^\/api\//] }));
registerRoute(
  ({ url }) => url.hostname === "i.ytimg.com",
  new CacheFirst({ cacheName: "yt-thumbs", plugins: [new ExpirationPlugin({ maxEntries: 300, maxAgeSeconds: 7 * 86400 })] }),
);
// offline: last-seen project list per workspace (URL carries ?ws=)
registerRoute(
  ({ url }) => url.pathname === "/api/projects",
  new NetworkFirst({ cacheName: "api-projects", networkTimeoutSeconds: 5, plugins: [new ExpirationPlugin({ maxEntries: 20 })] }),
);

self.addEventListener("push", (event) => {
  let d: { title?: string; body?: string; url?: string } = {};
  try {
    d = event.data?.json() ?? {};
  } catch {
    d = { title: event.data?.text() };
  }
  event.waitUntil(
    self.registration.showNotification(d.title || "ClipKaro", {
      body: d.body || "",
      icon: "/pwa-192.png",
      badge: "/pwa-192.png",
      data: { url: d.url || "/" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data as { url?: string })?.url || "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ("focus" in c) {
          (c as WindowClient).navigate(url);
          return (c as WindowClient).focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});

self.addEventListener("message", (e) => {
  if (e.data?.type === "SKIP_WAITING") self.skipWaiting();
});
