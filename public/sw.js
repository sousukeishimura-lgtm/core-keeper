const CACHE_NAME = 'abyssal-core-v1';
const CORE_SHELL = ['./', './index.html', './manifest.webmanifest', './icon.svg'];
const PRECACHE_ASSETS = [/* __PRECACHE_ASSETS__ */];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll([...CORE_SHELL, ...PRECACHE_ASSETS]))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

function isValidCacheableResponse(res, expectHtml) {
  if (!res || !res.ok) return false;
  const contentType = (res.headers && res.headers.get('content-type') || '').toLowerCase();
  if (expectHtml) {
    return !contentType || contentType.includes('text/html');
  }
  return !contentType.includes('text/html');
}

function getNormalizedNavCacheKey() {
  const base =
    self.registration && self.registration.scope
      ? self.registration.scope
      : self.location.href;
  return new Request(new URL('./index.html', base).toString());
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (
    url.pathname === '/api' ||
    url.pathname.startsWith('/api/') ||
    url.pathname === '/ws' ||
    url.pathname.startsWith('/ws/')
  ) {
    return;
  }

  const isNavigation = req.mode === 'navigate' || req.destination === 'document';
  if (isNavigation) {
    const navCacheKey = getNormalizedNavCacheKey();
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (isValidCacheableResponse(res, true)) {
            const copy = res.clone();
            void caches.open(CACHE_NAME).then((cache) => cache.put(navCacheKey, copy));
          }
          return res;
        })
        .catch(() =>
          caches
            .match(navCacheKey)
            .then((hit) => hit || caches.match('./index.html'))
            .then((res) => res || Response.error()),
        ),
    );
    return;
  }

  // Non-hashed root shell assets use Stale-While-Revalidate so updates propagate promptly
  const isNonHashedShellAsset =
    url.pathname.endsWith('/icon.svg') || url.pathname.endsWith('/manifest.webmanifest');
  if (isNonHashedShellAsset) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(req).then((cached) => {
          const networkFetch = fetch(req)
            .then((res) => {
              if (isValidCacheableResponse(res, false)) {
                void cache.put(req, res.clone());
              }
              return res;
            })
            .catch(() => cached || Response.error());
          if (cached) {
            event.waitUntil(networkFetch);
            return cached;
          }
          return networkFetch;
        }),
      ),
    );
    return;
  }

  // Content-hashed build assets (/assets/*) and static media use Cache-First
  const isStaticAsset =
    url.pathname.includes('/assets/') || /\.(js|css|svg|png|webp|woff2|wasm)$/i.test(url.pathname);
  if (isStaticAsset) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req)
          .then((res) => {
            if (isValidCacheableResponse(res, false)) {
              const copy = res.clone();
              void caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
            }
            return res;
          })
          .catch(() => Response.error());
      }),
    );
  }
});
