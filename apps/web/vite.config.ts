import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const appVersion = (JSON.parse(readFileSync(path.join(here, 'package.json'), 'utf8')) as { version: string }).version;
// The Content-Security-Policy CloudFront sends in production (terraform/main.tf reads the same file).
// `vite preview`, which the Playwright suite runs against, sends it too, so a change that the
// production CSP would block fails the e2e tests instead of only failing on the live site.
const productionCsp = readFileSync(path.join(repoRoot, 'terraform/content-security-policy.txt'), 'utf8').trim();

export default defineConfig({
  // Written into `.satisfactories.json.gz` exports as `appVersion`.
  define: { __APP_VERSION__: JSON.stringify(appVersion) },
  server: {
    fs: { allow: [repoRoot] },
  },
  preview: {
    headers: { 'Content-Security-Policy': productionCsp },
  },
  // sqlite-wasm resolves sqlite3.wasm with `new URL(..., import.meta.url)`; pre-bundling breaks that path.
  optimizeDeps: {
    exclude: ['@sqlite.org/sqlite-wasm'],
  },
  // The snapshot worker is a module worker with code-split deps (sqlite-wasm, Comlink).
  worker: {
    format: 'es',
  },
  plugins: [
    react(),
    VitePWA({
      // Amendment 6: prompt-to-update. PwaUpdateToast asks; nothing auto-reloads.
      registerType: 'prompt',
      includeAssets: [
        'favicon.ico',
        'favicon-16x16.png',
        'favicon-32x32.png',
        'favicon-48x48.png',
        'apple-touch-icon.png',
        'og-image.png',
        'logo-master.png',
      ],
      manifest: {
        name: 'Satisfactories',
        short_name: 'Satisfactories',
        description: 'Plan and track Satisfactory factory worlds',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#0B0C0F',
        theme_color: '#0B0C0F',
        icons: [
          {
            src: '/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/maskable-icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        navigateFallback: '/index.html',
        // wasm so the snapshot store's SQLite works offline (sqlite3.wasm is ~835 KiB, under the 2 MiB default limit).
        // mjs: MapLibre's worker, shipped as an asset (src/map/maplibre.ts).
        globPatterns: ['**/*.{js,mjs,css,html,ico,png,woff2,wasm}'],
        // sqlite-wasm's Worker1 API and OPFS async proxy: emitted by the bundler, never loaded (we use opfs-sahpool in our own worker).
        globIgnores: ['**/sqlite3-worker1-bundler-friendly*', '**/sqlite3-opfs-async-proxy*'],
        // Phase 2.1: the map image (about 6 MB, public/assets/map.*) is too big to precache. It is cached on
        // first use instead, so the map works offline after one online load. A new image gets a new file name
        // (and a new calibration imageId), so CacheFirst never serves a stale one.
        runtimeCaching: [
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && /^\/assets\/map\.[^/]+$/.test(url.pathname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'map-image-v1',
              expiration: { maxEntries: 4 },
              cacheableResponse: { statuses: [200] },
            },
          },
          // The hi-res base-map tiles (src/map/tiles.ts), served from /tiles/<tileset id>/{z}/{y}/{x}.webp. Not
          // precached (they aren't in the build). Levels 0–3 (85 tiles, the whole map at fit) get a cache of
          // their own that src/map/offline.ts fills once, so offline still shows the whole map; deeper tiles are
          // cached as you look at them, capped. Only real WebP responses are kept, so a missing tile that the
          // SPA host answers with index.html never lands in the cache. A new tileset has a new id, so CacheFirst
          // never serves stale art.
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && /^\/tiles\/[^/]+\/[0-3]\/\d+\/\d+\.webp$/.test(url.pathname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'map-tiles-low-v1',
              expiration: { maxEntries: 400 },
              cacheableResponse: { statuses: [200], headers: { 'content-type': 'image/webp' } },
            },
          },
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && /^\/tiles\/[^/]+\/\d+\/\d+\/\d+\.webp$/.test(url.pathname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'map-tiles-v1',
              // About 3 KB a tile on average (most are sea), so a few tens of MB at most.
              expiration: { maxEntries: 4000, purgeOnQuotaError: true },
              cacheableResponse: { statuses: [200], headers: { 'content-type': 'image/webp' } },
            },
          },
        ],
        // Take control on first install so that first visit's map image is cached (src/map/offline.ts). Updates
        // still wait for the prompt: a waiting worker only activates (and claims) after the user picks Reload.
        clientsClaim: true,
      },
    }),
  ],
});
