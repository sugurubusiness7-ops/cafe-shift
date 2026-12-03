// Café Shift サービスワーカー（通知の表示とタップ時の画面復帰を担当）
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// 通知をタップしたらアプリを前面に出す（閉じていれば開く）
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) { if ('focus' in c) return c.focus(); }
      return self.clients.openWindow('/');
    })
  );
});

// 将来 Web Push に対応したときのための受け口
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data.json(); } catch { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || '☕ Café Shift', {
    body: d.body || '', icon: '/icon-192.png', badge: '/icon-192.png',
  }));
});
