import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const build = new Date().toISOString().replace('T', ' ').slice(0, 16);

export default defineConfig({
  build: { target: 'es2022' },
  define: { __BUILD__: JSON.stringify(build) },
  plugins: [
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: null,
      includeAssets: ['icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'],
      manifest: {
        id: '/',
        name: 'ScooterMI',
        short_name: 'ScooterMI',
        description: 'Percorsi per scooter a Milano: corsie riservate, ZTL, pavé.',
        lang: 'it',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        display_override: ['standalone'],
        orientation: 'portrait',
        background_color: '#0b1220',
        theme_color: '#0f172a',
        categories: ['navigation', 'travel'],
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
        ]
      },
      workbox: {
        globPatterns: ['**/*.{js,css,svg,geojson}'],
        // Le pagine vanno sempre prese dalla rete quando possibile: così un
        // deploy nuovo si vede subito invece di restare bloccati su una copia
        // vecchia in cache. Offline si usa comunque l'ultima copia salvata.
        navigateFallbackDenylist: [/^\/.*$/],
        maximumFileSizeToCacheInBytes: 16 * 1024 * 1024,
        runtimeCaching: [
          {
            urlPattern: ({ request }) => request.mode === 'navigate',
            handler: 'NetworkFirst',
            options: {
              cacheName: 'scootermi-pages',
              networkTimeoutSeconds: 4,
              expiration: { maxEntries: 10 }
            }
          },
          {
            urlPattern: /\/data\/graph\.(json|bin)/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'scootermi-graph',
              expiration: { maxEntries: 3, maxAgeSeconds: 60 * 60 * 24 * 90 }
            }
          },
          {
            urlPattern: /^https:\/\/tiles\.openfreemap\.org\//,
            handler: 'CacheFirst',
            options: {
              cacheName: 'scootermi-tiles',
              expiration: { maxEntries: 4000, maxAgeSeconds: 60 * 60 * 24 * 30 }
            }
          }
        ]
      }
    })
  ]
});
