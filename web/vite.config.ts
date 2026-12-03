import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// The Go server (port 8000) owns /ws and /api. In dev, Vite serves the
// frontend with hot reload and forwards those paths to Go.
const GO_SERVER = 'localhost:8000';

export default defineConfig({
  plugins: [svelte()],
  server: {
    host: true, // reachable from other devices on the LAN
    proxy: {
      '/ws': { target: `ws://${GO_SERVER}`, ws: true },
      '/api': { target: `http://${GO_SERVER}` },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // Never inline assets as data: URLs: the CSP allows fonts and scripts
    // only from this origin, so an inlined font would be blocked.
    assetsInlineLimit: 0,
  },
});
