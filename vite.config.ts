import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

const base = '/'

export default defineConfig({
  base,
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      workbox: {
        navigateFallbackDenylist: [/^\/docs(?:\/|$)/],
        runtimeCaching: [{
          urlPattern: /^https:\/\/(?:raw\.githubusercontent\.com\/libretro-thumbnails|thumbnails\.libretro\.com)\/.*\.png$/,
          handler: 'CacheFirst',
          options: {
            cacheName: 'libretro-covers',
            matchOptions: { ignoreVary: true },
            // The status of these responses cannot be read here, so src/coverCache.ts stores the covers that loaded.
            plugins: [{ cacheWillUpdate: async () => null }],
          },
        }],
      },
      includeAssets: [
        'favicon.svg',
        'logo.png',
        'icons.svg',
        'icons/icon-192.png',
        'icons/icon-512.png',
        // Featured cartridge covers, so the home page cover flow works offline.
        'boxart/*.webp',
      ],
      manifest: {
        name: 'Pecten',
        short_name: 'Pecten',
        description: 'Retro gaming emulator shell built with Rust and WebAssembly.',
        id: base,
        theme_color: '#19171e',
        background_color: '#19171e',
        display: 'fullscreen',
        display_override: ['fullscreen', 'standalone'],
        start_url: base,
        scope: base,
        icons: [
          {
            src: `${base}icons/icon-192.png`,
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any maskable',
          },
          {
            src: `${base}icons/icon-512.png`,
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
        ],
      },
    }),
  ],
})
