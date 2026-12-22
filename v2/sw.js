// LiftBuddy v2 service worker (TECHNICAL_ARCHITECTURE §10).
// Scope: /v2/ only (it is served from /v2/sw.js, so it can never control v1 at /).
// scripts/build.mjs stamps VERSION and FILES at deploy time; an unstamped copy
// (served straight from the repo) caches nothing and passes every request through.
const VERSION = '__LB_VERSION__';
const FILES = ['__LB_FILES__'];
const STAMPED = !VERSION.startsWith('__');
const CACHE = `liftbuddy-v2-shell-${VERSION}`;
const PREFIX = 'liftbuddy-v2-shell-';

self.addEventListener('install', event => {
  // No skipWaiting() here: a new version waits until the user taps "Update"
  // (or every v2 tab is closed), so code never changes mid-session.
  if (!STAMPED) return;
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    // Only this app's own old shells. Never touches any other cache on the origin.
    await Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
  if (event.data && event.data.type === 'GET_VERSION' && event.ports[0]) event.ports[0].postMessage(VERSION);
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (!STAMPED || req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return; // fonts, future Supabase: not handled here
  if (url.pathname === '/lb-release.json') return; // which build is deployed: only the origin may answer (ROLLBACK_SPEC §2.1)
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    if (req.mode === 'navigate') {
      // App shell: the cached index for any /v2/ page, network if it isn't cached.
      return (await cache.match(new URL('./', self.registration.scope).href)) || fetch(req);
    }
    return (await cache.match(req, { ignoreSearch: true })) || fetch(req);
  })());
});
