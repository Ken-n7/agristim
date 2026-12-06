// Shows alert notifications sent by /api/push; tapping one opens the Alerts page.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))
self.addEventListener('push', event => {
  const data = event.data ? event.data.json() : {}
  event.waitUntil(self.registration.showNotification(data.title || 'AgriSTIM alert', {
    body: data.body || '', tag: data.tag, renotify: Boolean(data.tag), icon: '/icon-192.png', badge: '/icon-192.png', data: { url: '/#alerts' },
  }))
})
self.addEventListener('notificationclick', event => {
  event.notification.close()
  const url = event.notification.data?.url || '/'
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(windows => {
    const open = windows[0]
    return open ? open.navigate(url).then(w => (w || open).focus()) : self.clients.openWindow(url)
  }))
})
