const CACHE_NAME = 'absensi-smp-v4';
const ASSETS = ['./', './index.html', './styles.css', './app.js', './config.js', './manifest.json', './icon-192.png', './icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((c) => c.addAll(ASSETS)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  // Jangan cache request ke Apps Script (selalu ambil data terbaru)
  if (event.request.url.includes('script.google.com') || event.request.url.includes('googleusercontent.com')) return;
  event.respondWith(fetch(event.request).catch(() => caches.match(event.request)));
});
