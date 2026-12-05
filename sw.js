// Hintergrund-Dienst der Haushalts-App: zeigt Erinnerungen an, auch wenn die App geschlossen ist.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

async function subId(endpoint) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return [...new Uint8Array(h)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    let title = 'Haushalt', body = 'Schau mal in deine Haushalts-App.';
    try {
      const sub = await self.registration.pushManager.getSubscription();
      if (sub) {
        const r = await fetch('/api/push?msg=' + (await subId(sub.endpoint)), { cache: 'no-store' });
        const j = await r.json();
        if (j.title) title = j.title;
        if (j.body) body = j.body;
      }
    } catch (e) {}
    await self.registration.showNotification(title, {
      body, icon: 'icon-192.png', badge: 'icon-192.png', tag: 'haushalt-erinnerung', renotify: true, data: { url: './' },
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) { if ('focus' in c) return c.focus(); }
    return self.clients.openWindow('./');
  })());
});
