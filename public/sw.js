/* BARBETHEUS: online-first PWA. Only the anonymous offline document is cached. */
const STATIC_CACHE = 'barbetheus-pwa-static-v2';
const OFFLINE_URL = '/offline.html';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) =>
        cache.add(new Request(OFFLINE_URL, { cache: 'reload', credentials: 'omit' })),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (key) =>
                key !== STATIC_CACHE &&
                (key.startsWith('barbetheus-shell-') || key.startsWith('barbetheus-pwa-static-')),
            )
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  // API, RSC, cross-origin and mutations never enter CacheStorage or receive an HTML fallback.
  if (
    request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    url.pathname === '/api' ||
    url.pathname.startsWith('/api/') ||
    request.mode !== 'navigate'
  ) {
    return;
  }
  event.respondWith(
    fetch(request, { cache: 'no-store' }).catch(async () => {
      const cache = await caches.open(STATIC_CACHE);
      return (await cache.match(OFFLINE_URL)) || Response.error();
    }),
  );
});

function notificationTarget(value) {
  if (typeof value !== 'string' || !value.startsWith('/')) return '/login';
  try {
    const url = new URL(value, self.location.origin);
    return url.origin === self.location.origin ? url.pathname + url.search : '/login';
  } catch {
    return '/login';
  }
}

self.addEventListener('push', (event) => {
  const payload = event.data ? event.data.json() : {};
  const title = typeof payload.title === 'string' ? payload.title : 'BARBETHEUS';
  const body =
    typeof payload.body === 'string' ? payload.body : 'Tienes una actualización en tu agenda.';
  const targetUrl = notificationTarget(payload.url);

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      data: { url: targetUrl },
      tag: typeof payload.tag === 'string' ? payload.tag : 'barbetheus-notification',
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = notificationTarget(event.notification.data?.url);
  event.waitUntil(self.clients.openWindow(targetUrl));
});
