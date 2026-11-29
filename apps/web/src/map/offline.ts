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
