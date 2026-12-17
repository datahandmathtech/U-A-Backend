// Ultra-reliable PWA Service Worker for Unnati Arts ERP (Push Notifications + App Icon Badge)
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

const updateWorkerAppBadge = async (count) => {
  const safeCount = Math.max(0, Math.floor(Number(count) || 0));
  try {
    if (self.registration && typeof self.registration.setAppBadge === 'function') {
      if (safeCount > 0) {
        await self.registration.setAppBadge(safeCount);
      } else if (typeof self.registration.clearAppBadge === 'function') {
        await self.registration.clearAppBadge();
      } else {
        await self.registration.setAppBadge(0);
      }
      return;
    }
    if (self.navigator && typeof self.navigator.setAppBadge === 'function') {
      if (safeCount > 0) {
        await self.navigator.setAppBadge(safeCount);
      } else if (typeof self.navigator.clearAppBadge === 'function') {
        await self.navigator.clearAppBadge();
      }
    }
  } catch {
    // Ignore on platforms where Badging API is unsupported
  }
};

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    const txt = event.data ? event.data.text() : '';
    payload = { title: 'Unnati Chat', body: txt || 'New message received' };
  }

  const title = String(payload.title || 'Unnati Chat');
  const body = String(payload.body || 'New team message');
  const rawUnread = Number(payload.unreadCount);
  const hasUnreadCount = !Number.isNaN(rawUnread);
  const projectId = String(payload.projectId || '');
  const slabId = String(payload.slabId || '');
  const url = String(payload.url || '/?openChat=1');
  const tag = String(payload.tag || (projectId ? `unnati-chat-${projectId}` : 'unnati-chat'));

  const showOsNotification = async () => {
    try {
      await self.registration.showNotification(title, {
        body,
        icon: payload.icon || '/pwa-192x192.png',
        badge: payload.badge || '/pwa-192x192.png',
        tag,
        renotify: true,
        silent: false,
        requireInteraction: false,
        timestamp: Number(payload.timestamp) || Date.now(),
        vibrate: [200, 100, 200],
        data: {
          url,
          projectId,
          slabId,
          unreadCount: hasUnreadCount ? rawUnread : 0
        }
      });
    } catch {
      // Minimal fallback if platform rejects extended options
      await self.registration.showNotification(title, {
        body,
        data: { url, projectId, slabId }
      });
    }
  };

  const notifyClients = async () => {
    const windowClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windowClients) {
      client.postMessage({
        type: 'PUSH_RECEIVED',
        payload: { projectId, slabId, unreadCount: hasUnreadCount ? rawUnread : undefined, title, body }
      });
    }
  };

  event.waitUntil(
    Promise.allSettled([
      showOsNotification(),
      hasUnreadCount ? updateWorkerAppBadge(rawUnread) : Promise.resolve(),
      notifyClients()
    ])
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const targetUrl = data.url || '/?openChat=1';

  const openTarget = (async () => {
    const windowClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windowClients) {
      if ('focus' in client) {
        await client.focus();
      }
      client.postMessage({
        type: 'OPEN_CHAT_ROOM',
        projectId: data.projectId || '',
        slabId: data.slabId || '',
        url: targetUrl
      });
      return;
    }
    if (self.clients.openWindow) {
      await self.clients.openWindow(targetUrl);
    }
  })();

  event.waitUntil(openTarget);
});

self.addEventListener('message', (event) => {
  if (!event.data) return;
  if (event.data.type === 'SET_APP_BADGE') {
    event.waitUntil(updateWorkerAppBadge(event.data.count));
  }
});

// Pass all requests directly through to network with zero interference
self.addEventListener('fetch', () => {
  return;
});
