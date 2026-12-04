/**
 * The map image is cached by a runtime CacheFirst route in the service worker (vite.config.ts),
 * not precached (it is about 6 MB). On the very first visit the page loads the image before the
 * new service worker controls it, so that request is not cached. Once the worker takes control
 * (`clientsClaim`), fetch the image once more through it so the map works offline after one
 * online load. Later visits are already controlled and need nothing.
 */
export function warmMapImageCache(url: string): void {
  const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
  if (!sw || sw.controller) return;
  sw.addEventListener(
    'controllerchange',
    () => {
      void fetch(url).catch(() => undefined);
    },
    { once: true },
  );
}

/**
 * The hi-res tiles' low levels (`offlineTileUrls`, 85 small files) are what lets the whole map show
 * sharp-ish offline. They aren't precached (they aren't in the build; they live in the bucket), so
 * fetch them once through the service worker, which keeps them in their own cache (vite.config.ts).
 * Runs once per tileset per browser, in idle time, and only when a service worker controls the page
 * (now or after the first install's `controllerchange`).
 */
export function warmMapTileCache(urls: string[]): void {
  const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
  if (!sw || urls.length === 0) return;
  const key = `satisfactories.tilesWarmed:${new URL(urls[0]).pathname.split('/')[2] ?? ''}`;
  try {
    if (localStorage.getItem(key)) return;
  } catch {
    // Storage blocked: warm anyway, the requests are cheap and cached.
  }
  const run = () => {
    const idle = (window as { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 2000));
    idle(() => {
      void (async () => {
        let ok = 0;
        // A few at a time so the warm-up never competes with the tiles on screen.
        for (let i = 0; i < urls.length; i += 6) {
          const batch = await Promise.all(urls.slice(i, i + 6).map((u) => fetch(u).then((r) => r.ok && (r.headers.get('content-type') ?? '').startsWith('image/'), () => false)));
          ok += batch.filter(Boolean).length;
        }
        if (ok === urls.length) {
          try {
            localStorage.setItem(key, String(Date.now()));
          } catch {
            // Not remembered: it runs again next time, which is harmless.
          }
        }
      })();
    });
  };
  if (sw.controller) run();
  else sw.addEventListener('controllerchange', run, { once: true });
}
