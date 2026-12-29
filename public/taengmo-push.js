// No fetch handler and no chat data in caches.
self.addEventListener("push", (event) => {
  let test = false;
  try {
    test = event.data?.json()?.test === true;
  } catch {
    /* A payload is optional. */
  }
  event.waitUntil(
    self.registration.showNotification("Taengmo", {
      body: test ? "Push notifications are working." : "New message",
      tag: test ? "taengmo-test" : "taengmo-chat",
      renotify: true,
    }),
  );
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const url = new URL("/", self.location.origin);
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const chat = windows.find((client) => new URL(client.url).origin === url.origin && new URL(client.url).pathname === url.pathname);
      if (chat) return chat.focus();
      return self.clients.openWindow(url.href);
    })(),
  );
});
