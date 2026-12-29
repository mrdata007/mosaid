// The alerts of Messages (docs/messages.md: who wrote, never what; opens that chat, or the notes) and of the assistant
// (docs/assistant-alerts.md: numbers only; opens the assistant, the tenders or the profile). It shows what the server sent.
// Nothing else: no file kept, no page answered (its scopes, /alerts/ and /alerts-assistant/, hold no page). Registered by src/pwa/push.ts
// after the person said yes. The worker that opens the app without a connection is another one (sw.js).
const ID = /^[0-9a-f-]{36}$/;
/** What an alert of the assistant opens: a fixed list, never an address sent by the server. */
const GO = {
  assistant: () => '/?assistant=1',
  tenders: (id) => (id ? `/a/marches/avis/${id}` : '/a/marches/recommandes'),
  deadlines: (id) => (id ? `/a/marches/appels-offres/${id}` : '/a/marches/echeances'),
  settings: () => '/profil',
};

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
  const go = Object.hasOwn(GO, a.go) ? a.go : '';
  e.waitUntil(self.registration.showNotification(String(a.title || 'Mosaid'), {
    body: String(a.body || ''),
    lang: a.lang === 'ar' ? 'ar' : 'fr',
    dir: 'auto',
    icon: '/icon-192.png',
    tag: go ? `assistant-${go}` : work ? `work-${work}` : `chat-${chat}`,
    renotify: true,
    data: go ? { to: GO[go](ID.test(a.id) ? a.id : '') } : { chat, notes: work !== '' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const { chat, notes, to: mine } = e.notification.data ?? {};
  const to = mine ?? `/a/messages/discussions${chat ? `?c=${chat}` : notes ? '?v=notes' : ''}`;
  e.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const app = open.find((c) => c.focused) ?? open.find((c) => c.visibilityState === 'visible') ?? open[0];
    if (!app) return self.clients.openWindow(to);
    // the app goes there by itself: what is being typed elsewhere is not lost by a reload
    app.postMessage({ mosaidOpen: to });
    return app.focus();
  })());
});
