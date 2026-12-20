/* sw.js — Service worker : interface mise en cache (ouverture rapide, « Installer l'application » sur Android),
 * données (/api) toujours par le réseau, et NOTIFICATIONS (tâche terminée, question / autorisation en attente). */
const CACHE = 'claudette-v6';
const SHELL = ['/', '/app.css', '/app.js', '/lib/marked.js', '/lib/purify.js', '/lib/i18n.js', '/icon-192.png', '/icon-512.png', '/manifest.webmanifest'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.pathname.startsWith('/api/') || e.request.method !== 'GET') return;
  // réseau d'abord (toujours la dernière version), cache si le PC ne répond pas
  e.respondWith(fetch(e.request).then((r) => {
    const copy = r.clone();
    caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
    return r;
  }).catch(() => caches.match(e.request)));
});

// notification envoyée par Claudette (Web Push)
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'Claudette', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Claudette', {
    body: d.body || '', tag: d.tag || 'claudette', renotify: true,
    icon: '/icon-192.png', badge: '/icon-192.png', data: { url: d.url || '/' }
  }));
});
// toucher la notification : ouvre (ou ramène) l'appli sur la bonne conversation
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url || '/';
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin === self.location.origin) { await w.focus(); w.postMessage({ open: url }); return; }
    }
    await self.clients.openWindow(url);
  })());
});
