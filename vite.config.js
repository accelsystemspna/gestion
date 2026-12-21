import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
export default defineConfig({
  define: {
    // Sello de compilación: lo mostramos en la UI para poder diagnosticar si
    // un dispositivo está corriendo código viejo cacheado.
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  plugins: [
    react(),
    // La búsqueda por foto baja el motor (onnxruntime, ~21 MB) de jsDelivr: la copia local no se usa
    // y no tiene sentido subirla al hosting en cada publicación.
    {
      name: 'sin-wasm-onnx',
      generateBundle(_, bundle) {
        for (const k of Object.keys(bundle)) if (/ort-wasm.*\.wasm$/.test(k)) delete bundle[k]
      },
    },
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: null,
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.js',
      injectManifest: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,woff,woff2}'],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,   // el programa principal pasa de 2 MB
      },
      manifest: {
        name: 'Gestión — Carpintería · Melamina · Impresión 3D',
        short_name: 'Gestión',
        description: 'Panel de gestión: ventas, presupuestos, clientes y productos',
        theme_color: '#241C5C',
        background_color: '#F0ECE2',
        display: 'standalone',
        start_url: '/ventas',
        icons: [
          { src: '/icons/pwa/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/pwa/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/pwa/maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
          { src: '/icons/pwa/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
    }),
  ],
  server: {
    port: 5173,
    strictPort: true,
  },
})
