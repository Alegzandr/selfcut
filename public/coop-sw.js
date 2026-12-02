/**
 * The editor's service worker: cross-origin isolation, and an offline copy.
 *
 * ISOLATION. ffmpeg.wasm's multi-threaded core runs on SharedArrayBuffer, which
 * a page only gets when it is crossOriginIsolated - and that needs two response
 * headers the host cannot send (the site is static; the CSP already ships as a
 * meta tag for the same reason). A service worker sits between the page and the
 * cache, so it can add them to its own origin's responses.
 *
 * Isolation is decided when the document is created, so the very first visit is
 * never isolated - this worker only takes effect from the next navigation. That
 * is why registration is silent and never forces a reload: a transcode started
 * today runs single-threaded, and the tab the user opens tomorrow does not.
 *
 * OFFLINE. Nothing the editor does needs a server, so it should not need a
 * network either. The static host caps every response at ten minutes of HTTP
 * cache, which means a cold start revalidates each chunk one round trip at a
 * time and a plane or a dead hotspot is a blank page. Three buckets fix that:
 *
 *  - the editor document, network-first: a deploy is picked up on the next
 *    online load, and the last good copy answers when there is no network;
 *  - /assets/, cache-first: every name there carries a content hash, so a hit
 *    can never be stale and never needs a request;
 *  - the unhashed runtime files (ffmpeg cores, onnxruntime, fonts, icons),
 *    cache-first inside a bucket named after a hash of their contents, so a
 *    dependency bump starts a fresh bucket instead of serving the old core.
 *
 * The lists below are written by the build (integrations/offlineCache.ts). As
 * checked in they are empty, which leaves a worker that only isolates.
 */

/* __BUILD_START__ */
const BUILD = { precache: [], assets: [], staticRev: 'dev' };
/* __BUILD_END__ */

const SHELL_CACHE = 'selfcut-shell';
const ASSET_CACHE = 'selfcut-assets';
const STATIC_PREFIX = 'selfcut-static-';
const STATIC_CACHE = STATIC_PREFIX + BUILD.staticRev;

const SCOPE = self.registration.scope;
/** The editor. Registration takes root scope, so the landing pages come through
 * here too and must be handed back exactly as they were: isolation would gain
 * them nothing and COEP would break any cross-origin embed they later grow.
 * Resolved against the scope, which is the site base: a build for a subpath
 * (VITE_BASE) puts the editor under it. */
const EDITOR_PATH = new URL('app/', SCOPE).pathname;
const ASSETS_PATH = new URL('assets/', SCOPE).pathname;
/** Unhashed files worth keeping: the runtimes the editor loads on demand, its
 * fonts and its icons. The landing's own images are not the editor's to hold. */
const STATIC_PATHS = ['ffmpeg/', 'ffmpeg-mt/', 'onnxruntime/', 'fonts/'].map(
  (dir) => new URL(dir, SCOPE).pathname,
);
const STATIC_FILES = new Set(
  [
    'manifest.webmanifest',
    'favicon.ico',
    'favicon-16.png',
    'favicon-32.png',
    'icon-192.png',
    'icon-512.png',
    'icon-maskable-512.png',
    'apple-touch-icon.png',
  ].map((file) => new URL(file, SCOPE).pathname),
);

self.addEventListener('install', (event) => {
  self.skipWaiting();
  // The page that installs this worker loaded its files before any worker
  // existed, so none of them went through `fetch` below. Fetching the shell
  // here is what makes the SECOND visit work offline rather than the third;
  // most of it is answered by the HTTP cache the page just filled.
  //
  // A failure is swallowed: an editor that isolates but has no offline copy is
  // still better than a worker that never installs.
  event.waitUntil(precache().catch(() => undefined));
});

async function precache() {
  if (BUILD.precache.length === 0) return;
  const [shell, assets, statics] = await Promise.all([
    caches.open(SHELL_CACHE),
    caches.open(ASSET_CACHE),
    caches.open(STATIC_CACHE),
  ]);
  await Promise.all(
    BUILD.precache.map(async (path) => {
      const url = new URL(path, SCOPE);
      const cache = url.pathname.startsWith(ASSETS_PATH)
        ? assets
        : url.pathname.startsWith(EDITOR_PATH)
          ? shell
          : statics;
      if (cache !== shell && (await cache.match(url))) return;
      const response = await fetch(url, { credentials: 'same-origin' });
      if (cacheable(response)) await cache.put(url, response);
    }),
  );
}

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await prune().catch(() => undefined);
      await self.clients.claim();
    })(),
  );
});

/**
 * Drop what this build no longer ships.
 *
 * A tab still running the previous build can lose a chunk it has not imported
 * yet. That is not new - the host stopped serving that chunk the moment the
 * deploy landed - and keeping every generation instead would grow without bound
 * on the one device where storage is also holding the user's footage.
 */
async function prune() {
  if (BUILD.assets.length === 0) return;
  for (const name of await caches.keys()) {
    if (name.startsWith(STATIC_PREFIX) && name !== STATIC_CACHE) await caches.delete(name);
  }
  const live = new Set(BUILD.assets.map((path) => new URL(path, SCOPE).href));
  const assets = await caches.open(ASSET_CACHE);
  for (const request of await assets.keys()) {
    if (!live.has(request.url)) await assets.delete(request);
  }
}

/** Only a complete, same-origin 200 is kept: never an error page, a partial
 * range, or an opaque body whose size and status cannot be read. */
function cacheable(response) {
  return response.ok && response.status === 200 && response.type === 'basic';
}

/**
 * Documents and worker scripts get the isolation headers, and nothing else.
 *
 * Documents for the obvious reason. Worker scripts because a dedicated worker
 * owned by a require-corp document is REFUSED unless its own response carries
 * the same policy: an absent header means "unsafe-none", which is incompatible,
 * and the worker fails to start with an ErrorEvent carrying no message. That is
 * how this was found - the page was isolated, so the runtime picked the
 * multi-threaded core, and the core then sat for ever inside a worker that had
 * never come up.
 *
 * Under require-corp a same-origin subresource is already allowed without CORP,
 * and every file this app loads is same-origin, so the rest goes back untouched.
 */
const WORKER_DESTINATIONS = new Set(['worker', 'sharedworker']);

function isolated(response) {
  // An opaque or opaqueredirect response has no readable headers or body to
  // copy, and handing one back rewritten would blank it.
  if (response.status === 0 || response.type === 'opaqueredirect') return response;

  const headers = new Headers(response.headers);
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Keep a copy without holding the response up.
 *
 * `clone()` tees the body, so the page reads its half at its own pace while the
 * cache drains the other. A write that fails (quota, a download cut short) is
 * dropped: the cache is an optimization, and the response already went out.
 */
function keep(event, cacheName, request, response) {
  if (!cacheable(response)) return;
  const copy = response.clone();
  event.waitUntil(
    caches
      .open(cacheName)
      .then((cache) => cache.put(request, copy))
      .catch(() => undefined),
  );
}

async function cacheFirst(event, cacheName) {
  const request = event.request;
  // Matched by URL: the same file is asked for as a script, a worker, a
  // modulepreload and a plain fetch, and they are all the same bytes.
  const hit = await caches.match(request.url, { cacheName }).catch(() => undefined);
  if (hit) return hit;
  const response = await fetch(request);
  keep(event, cacheName, request.url, response);
  return response;
}

async function networkFirst(event, cacheName) {
  const request = event.request;
  // One entry for the editor however it was reached: `/app/?source=pwa` and
  // `/app/` are the same document, and offline either must find it.
  const key = new URL(EDITOR_PATH, SCOPE).href;
  try {
    const response = await fetch(request);
    keep(event, cacheName, key, response);
    return response;
  } catch (err) {
    const hit = await caches.match(key, { cacheName }).catch(() => undefined);
    if (hit) return hit;
    throw err;
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const isEditorDocument = request.mode === 'navigate' && url.pathname.startsWith(EDITOR_PATH);
  // Worker scripts are rewritten wherever they live: they are served from
  // /assets/, and only the editor ever asks for one.
  const isWorker = WORKER_DESTINATIONS.has(request.destination);

  let answer = null;
  if (isEditorDocument) {
    // Only the editor's own index is kept; anything else under /app/ is a 404
    // that must stay one.
    answer =
      url.pathname === EDITOR_PATH || url.pathname === `${EDITOR_PATH}index.html`
        ? networkFirst(event, SHELL_CACHE)
        : fetch(request);
  } else if (request.mode === 'navigate') {
    // A landing page: not ours.
    return;
  } else if (request.headers.has('range')) {
    // A partial answer cannot be built from, or stored as, a whole entry.
    if (!isWorker) return;
    answer = fetch(request);
  } else if (url.pathname.startsWith(ASSETS_PATH)) {
    answer = cacheFirst(event, ASSET_CACHE);
  } else if (
    STATIC_FILES.has(url.pathname) ||
    STATIC_PATHS.some((dir) => url.pathname.startsWith(dir))
  ) {
    answer = cacheFirst(event, STATIC_CACHE);
  } else if (isWorker) {
    answer = fetch(request);
  } else {
    return;
  }

  event.respondWith(isEditorDocument || isWorker ? answer.then(isolated) : answer);
});
