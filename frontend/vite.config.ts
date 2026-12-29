import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  define: {
    __BUILD_SHA__: JSON.stringify(process.env.BUILD_SHA || 'local'),
  },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
    // autoUpdate: new SW activates itself (skipWaiting+clientsClaim) so
    // phones never stay on a stale bundle — prompt mode left 110px safe-area
    // gaps from old precached index.html (Aug 2026 incident)
    registerType: 'autoUpdate',
    // manual registration in src/lib/pwa.ts (update toast + periodic checks)
    injectRegister: null,
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'ITMS — IT Management System',
        short_name: 'ITMS',
        description: 'Unified IT Management System — ITAM, ITSM & CMDB',
        start_url: './',
        scope: './',
        id: './',
        display: 'standalone',
        theme_color: '#ffcdbd',
        background_color: '#ffcdbd',
        icons: [
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        navigateFallback: 'index.html',
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [
          {
            // What's-new manifest: always network (no-store fetch) so a
            // pending deploy's notes read fresh even before Reload; never
            // precached (not in globPatterns — .json is not globbed).
            urlPattern: /^https?:\/\/[^/]+\/whats-new\.json$/,
            handler: 'NetworkOnly',
            method: 'GET',
          },
          {
            // R3-CT-08 (#294): CSV exports (assets/tickets /export) must NEVER
            // be cached as fresh API data — otherwise an offline re-export
            // silently downloads stale CSV and evicts real list entries.
            // Workbox is first-match-wins, so this NetworkOnly rule precedes
            // the api-fresh rule below (which the /export paths also match).
            urlPattern: /^https?:\/\/[^/]+\/api\/v1\/[^?/]+\/export(\?.*)?$/,
            handler: 'NetworkOnly',
            method: 'GET',
          },
          {
            // Fresh-first: ALL list/CRUD surfaces — audit log, dashboard
            // metrics, masters, users, assets, tickets, cmdb. Network wins
            // when online; the short cache is only an offline fallback.
            // NetworkFirst never blocks the page on CacheStorage (iOS hangs
            // on cache.match with a stale SWR cache — permanent loading
            // skeletons). Cache reads happen only when the network fetch
            // fails or exceeds the 3s Workbox timeout.
            urlPattern: /^https?:\/\/[^/]+\/api\/v1\/(audit|dashboard|masters|users|assets|tickets|cmdb|templates|kb|notifications|sla|locations|vendors|claims|licenses|requests|onboarding|reports)(\/|\?|$).*/,
            handler: 'NetworkFirst',
            method: 'GET',
            options: {
              cacheName: 'api-fresh',
              networkTimeoutSeconds: 3,
              expiration: { maxEntries: 60, maxAgeSeconds: 60 * 60 * 24 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // Everything else under /api — never cache (mutations bypass SW anyway;
            // this guards unknown/uncached GETs). Workbox v7: regex matches FULL url.
            urlPattern: /^https?:\/\/[^/]+\/api\/.*/,
            handler: 'NetworkOnly',
            method: 'GET',
          },
        ],
      },
      devOptions: { enabled: false },
    }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  build: {
    target: 'es2023',
    // F1 (C16 follow-up): the motion program's entry growth is +6,484 B gzip
    // on the broad definition (index.html preload set) vs the 6 KB budget;
    // index-chunk-only is +4,805 B. The 1,664 B useExitGhost chunk is the
    // only new preloaded chunk — drop its parallel preload hint from the
    // HTML (it is still a static import of the entry graph, fetched as soon
    // as the entry chunk parses) so the broad growth returns to ~+4,820 B,
    // inside budget, with no code split.
    modulePreload: {
      resolveDependencies(_filename, deps) {
        return deps.filter((dep) => !dep.includes('useExitGhost'));
      },
    },
    rollupOptions: {
      output: {
        // Stable vendor chunk: framework libs change rarely → cached long-term;
        // lazy route chunks + small app core change every build.
        manualChunks(id) {
          if (
            id.includes('node_modules/react') ||
            id.includes('node_modules/react-dom') ||
            id.includes('node_modules/react-router') ||
            id.includes('node_modules/@tanstack')
          ) {
            return 'vendor';
          }
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:8080',
        changeOrigin: true,
      },
    },
  },
});
