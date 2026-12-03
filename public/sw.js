// Café Shift サービスワーカー：プッシュ通知の表示と、タップ時の画面復帰
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// サーバーから届いたプッシュ通知を表示（ロック画面・通知センター・バナー）
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  const title = d.title || 'Café Shift';
  e.waitUntil((async () => {
    await self.registration.showNotification(title, {
      body: d.body || '新しいお知らせがあります',
      tag: d.tag || ('cafe-' + Date.now()),
      renotify: true,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      data: { url: d.url || '/' },
    });
    try { if (self.navigator && self.navigator.setAppBadge) { const n = await self.registration.getNotifications(); await self.navigator.setAppBadge(n.length); } } catch {}
  })());
});

// 通知をタップしたらアプリを前面に出す（閉じていれば開く）
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) { if ('focus' in c) return c.focus(); }
      return self.clients.openWindow(url);
    })
  );
});
