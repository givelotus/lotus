// Retire the original /vase/ worker so subsequent launches follow the host redirect.
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', event => {
  event.waitUntil(self.registration.unregister())
})
