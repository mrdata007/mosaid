// The alerts of Messages (docs/messages.md). It shows what the server sent (who wrote, never what) and opens that chat, or the notes.
// Nothing else: no file kept, no page answered (its scope, /alerts/, holds no page). Registered by src/apps/messages/alerts.ts
// after the person said yes. The worker that opens the app without a connection is another one (sw.js).
const ID = /^[0-9a-f-]{36}$/;

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('push', (e) => {
  let a = {};
  try {
    a = e.data.json();
  } catch {
    // an alert must always be shown: iPhone ends the permission of a silent one
  }
  const chat = ID.test(a.chat) ? a.chat : '';
  // a note under a document: its id only keeps one alert per document
  const work = ID.test(a.work) ? a.work : '';
  e.waitUntil(self.registration.showNotification(String(a.title || 'Mosaid'), {
    body: String(a.body || ''),
    lang: a.lang === 'ar' ? 'ar' : 'fr',
    dir: 'auto',
    icon: '/icon-192.png',
    tag: work ? `work-${work}` : `chat-${chat}`,
    renotify: true,
    data: { chat, notes: work !== '' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const { chat, notes } = e.notification.data ?? {};
  const to = `/a/messages/discussions${chat ? `?c=${chat}` : notes ? '?v=notes' : ''}`;
  e.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const app = open.find((c) => c.focused) ?? open.find((c) => c.visibilityState === 'visible') ?? open[0];
    if (!app) return self.clients.openWindow(to);
    // the app goes there by itself: what is being typed elsewhere is not lost by a reload
    app.postMessage({ mosaidOpen: to });
    return app.focus();
  })());
});
