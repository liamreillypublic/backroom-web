// Keeps the app's own files on the phone so it opens with no signal. The house itself is kept
// by the page (see store.js); nothing that goes to or from the cloud passes through here.
//
// Which files: the one list in files.txt, the same list the publishing script copies from.
const VERSION = 'backroom-web-3';

async function fileList() {
  const reply = await fetch('files.txt', { cache: 'no-cache' });
  if (!reply.ok) throw new Error('The list of files could not be fetched.');
  return (await reply.text()).split('\n').map((line) => line.trim()).filter(Boolean);
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION)
      // Asked for afresh, never from the browser's own store of older copies.
      .then(async (cache) => cache.addAll(['./', 'files.txt', ...(await fileList())].map((file) => new Request(file, { cache: 'no-cache' }))))
      .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      // Only Backroom's own older copies. Anything else kept under this address belongs to another page.
      .then((names) => Promise.all(names.filter((name) => name.startsWith('backroom-web-') && name !== VERSION).map((name) => caches.delete(name))))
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
