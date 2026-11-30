// Keeps the app's own files on the phone so it opens with no signal. The house itself is kept
// by the page (see store.js); nothing that goes to or from the cloud passes through here.
const VERSION = 'backroom-web-2';
const FILES = [
  './', 'index.html', 'app.css', 'app.js', 'config.js', 'store.js', 'manifest.webmanifest',
  'icon-192.png', 'icon-512.png', 'core/house.js', 'core/actions.js', 'core/sync.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION)
      .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'no-cache' }))))
      .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((name) => name !== VERSION).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // Only the app's own files. Calls to the cloud always go to the cloud.
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  // The newest copy when there is signal (asked for afresh, so an update never arrives as half
  // new files and half old ones), the kept one when there is not.
  event.respondWith(
    fetch(event.request, { cache: 'no-cache' })
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(VERSION).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(() => caches.match(event.request, { ignoreSearch: true }).then((kept) => kept ?? Response.error())));
});
