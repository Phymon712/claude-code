/** Cache the HUD shell so the cover-screen app opens instantly and survives a dropped Wi-Fi. */
const CACHE = 'flip-hud-v1'
const SHELL = [
  './',
  'index.html',
  'styles.css',
  'app.js',
  'manifest.webmanifest',
  'icon.svg',
  'icon-maskable.svg',
]

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()))
})

self.addEventListener('activate', event => {
  event.waitUntil(
    caches
      .keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)

  // Never cache the API — replies are live and the key lives upstream.
  if (request.method !== 'GET' || url.pathname.startsWith('/api/')) return

  // Network-first so a redeployed shell shows up, cache as the offline floor.
  event.respondWith(
    fetch(request)
      .then(response => {
        const copy = response.clone()
        caches.open(CACHE).then(cache => cache.put(request, copy)).catch(() => {})
        return response
      })
      .catch(() => caches.match(request, { ignoreSearch: true }).then(hit => hit ?? caches.match('index.html'))),
  )
})
