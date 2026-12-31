import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { publicMapboxToken } from './scripts/mapbox-token.ts'

export default defineConfig(({ mode }) => ({
  define: { 'import.meta.env.VITE_MAPBOX_TOKEN': JSON.stringify(publicMapboxToken(mode === 'native' ? 'app' : 'web')) },
  plugins: [
    {
      name: 'host-demo-media-on-web',
      apply: 'build',
      async writeBundle({ dir }) {
        if (mode !== 'native' || !dir) return
        // Vite copies public/ before this hook. Keep the demo recording in web deployments only.
        await rm(resolve(dir, 'demo'), { recursive: true, force: true })
      },
    },
    {
      name: 'separate-dev-server-caches',
      config(config, { command }) {
        if (command !== 'serve') return
        return { cacheDir: resolve(import.meta.dirname, `node_modules/.vite/dev-${config.server?.port ?? 4100}`) }
      },
    },
    {
      name: 'bundled-content-security-policy',
      apply: 'build',
      transformIndexHtml() {
        const headers = readFileSync(new URL('./public/_headers', import.meta.url), 'utf8')
        const policy = headers.match(/^\s+Content-Security-Policy: (.+)$/m)?.[1]
        if (!policy) throw new Error('App CSP is missing')
        return [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy.replace(/;?\s*frame-ancestors[^;]*/g, '') }, injectTo: 'head-prepend' }]
      },
    },
    tailwindcss(),
    react(),
    VitePWA({
      disable: mode === 'native',
      registerType: 'autoUpdate',
      manifest: {
        name: 'Asius',
        short_name: 'Asius',
        description: 'Control and monitor your Asius device',
        background_color: '#09090b',
        theme_color: '#09090b',
        start_url: '/',
        id: '/',
        display: 'standalone',
        icons: [
          {
            src: '/pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: '/pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
          },
          {
            src: '/maskable-icon-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      pwaAssets: mode === 'native' ? undefined : { config: 'pwa-assets.config.ts', injectThemeColor: false },
      workbox: {
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/cabana\//],
        // Keep device controls offline. Fetch recording tools and each car's
        // database only when used; these are still bundled in native apps.
        globIgnores: [
          'apple-splash-*.png',
          'assets/dbc/**',
          'assets/mapbox-gl-*.js',
          'assets/mapbox-gl-*.css',
          'assets/navigation-map-*.js',
          'assets/route-map-*.js',
          'assets/route-cabana-*.js',
          'assets/live-cabana-*.js',
          'assets/live-cabana-*.css',
          'assets/use-can-dbc-*.js',
          'assets/use-can-dbc-*.css',
          'assets/public-route-*.js',
          'assets/route-viewer-*.js',
          'assets/route-player-*.js',
          'assets/route-player-*.css',
          'assets/route-log-*.js',
          'assets/route-can-data-*.js',
          'assets/storage-client-*.js',
          'assets/storage-*.js',
          'assets/pqc-*.js',
          'assets/mediabunny-*.js',
          'assets/route-render-*.js',
          'assets/output-*.js',
          'assets/route-log-worker-*.js',
          'assets/worker-*.js',
          'assets/route-hevc*.js',
          'assets/hevc-decode-*.wasm',
          'assets/zxing-reader-*.js',
          'assets/zxing_reader-*.wasm',
          'assets/browser-ssh-*.js',
          'assets/browser-ssh-*.css',
          'assets/pairing-qr-*.js',
          'assets/demo-*.js',
        ],
        globPatterns: ['**/*.{js,mjs,css,html,ico,png,svg,webp,woff,woff2,wasm}'],
        runtimeCaching: [
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith('/assets/'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'optional-app-assets',
              cacheableResponse: { statuses: [200] },
              expiration: { maxEntries: 128, maxAgeSeconds: 30 * 24 * 60 * 60 },
            },
          },
          {
            urlPattern: /^https:\/\/fonts\.googleapis\.com/,
            handler: 'StaleWhileRevalidate',
            options: { cacheName: 'google-fonts-stylesheets' },
          },
          {
            urlPattern: /^https:\/\/fonts\.gstatic\.com/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-webfonts',
              cacheableResponse: { statuses: [0, 200] },
              expiration: { maxAgeSeconds: 365 * 24 * 60 * 60, maxEntries: 30 },
            },
          },
        ],
      },
    }),
  ],
  // The worker imports this CommonJS WASM factory directly. Prebundle it for dev,
  // as Rollup already does for production builds.
  optimizeDeps: { entries: ['index.html'], include: ['@hevcjs/hevc-decode.js', 'capnp-ts', 'fzstd', '@commaai/wasm-bz2'] },
  server: {
    // Native generation and retired local build output must not reload the web app.
    watch: { ignored: ['android', 'ios', '.cabana-build'].map((directory) => resolve(import.meta.dirname, directory, '**')) },
    // Loopback only. Tailscale Serve publishes the same port at https://john.tail086968.ts.net:<port>.
    host: '127.0.0.1',
    port: 4100,
    strictPort: true,
    allowedHosts: ['john.tail086968.ts.net'],
  },
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: {
      '@hevcjs/hevc-decode.js': resolve(import.meta.dirname, 'node_modules/@hevcjs/core/dist/wasm/hevc-decode.js'),
      '@mediabunny/aac-encoder': resolve(import.meta.dirname, 'src/empty-audio-encoder.ts'),
      '@mediabunny/mp3-encoder': resolve(import.meta.dirname, 'src/empty-audio-encoder.ts'),
      '@mediabunny/flac-encoder': resolve(import.meta.dirname, 'src/empty-audio-encoder.ts'),
    },
  },
  build: {
    target: 'esnext',
    rollupOptions: {
      output: {
        manualChunks: (id) => (id.includes('/node_modules/mediabunny/') ? 'mediabunny' : undefined),
        chunkFileNames: (chunk) =>
          chunk.facadeModuleId?.includes('/src/dbc/')
            ? 'assets/dbc/[name]-[hash].js'
            : chunk.facadeModuleId?.includes('/src/demo/')
              ? 'assets/demo-[name]-[hash].js'
              : chunk.facadeModuleId?.includes('/zxing-wasm/') && chunk.facadeModuleId.includes('/reader/')
                ? 'assets/zxing-reader-[hash].js'
                : 'assets/[name]-[hash].js',
      },
    },
  },
  worker: { format: 'es', rollupOptions: { output: { chunkFileNames: 'assets/worker-[name]-[hash].js' } } },
}))
