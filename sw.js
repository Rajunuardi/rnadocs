/* =========================================================
   RNADocs — service worker
   Taruh file ini di folder utama, sejajar index.html (menimpa sw.js lama).

   Cara kerja:
   - Saat pertama kali dibuka, semua file penting disimpan supaya
     aplikasi bisa dipakai tanpa internet.
   - Setiap kali dibuka, aplikasi mencoba mengambil versi terbaru
     dari server dulu. Salinan tersimpan hanya dipakai saat offline.
   - Cache versi lama otomatis dibuang.

   Kalau suatu saat kamu mengubah file lagi dan ingin semua pengguna
   langsung dapat versi baru, cukup naikkan angka di VERSI (v2 -> v3).
   ========================================================= */

const VERSI = 'rnadocs-v4';

const FILE_PENTING = [
  './',
  './index.html',
  './manifest.json',
  './assets/css/style.css',
  './assets/js/utils.js',
  './assets/js/app.js',
  './libs/pdf.min.js',
  './libs/pdf.worker.min.js',
  './libs/jspdf.umd.min.js',
  './libs/pdf-lib.min.js',
  './libs/jszip.min.js',
  './libs/heic2any.min.js',
  './libs/tesseract.min.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSI)
      // Satu file gagal tidak membatalkan yang lain
      .then((cache) => Promise.all(
        FILE_PENTING.map((url) => cache.add(new Request(url, { cache: 'reload' })).catch(() => {}))
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((n) => n !== VERSI).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || !req.url.startsWith('http')) return;

  event.respondWith(
    fetch(req, { cache: 'no-cache' })
      .then((res) => {
        if (res && res.ok && new URL(req.url).origin === self.location.origin) {
          const copy = res.clone();
          caches.open(VERSI).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }))
  );
});
