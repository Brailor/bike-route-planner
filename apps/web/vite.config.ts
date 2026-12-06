import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  build: {
    // maplibre-gl alone is ~1.1 MB minified (already its own chunk); don't warn about it.
    chunkSizeWarningLimit: 1200,
  },
  server: {
    // Bind IPv4 loopback so both http://localhost and http://127.0.0.1 (required by OSM OAuth, ADR 0020) work.
    host: '127.0.0.1',
    proxy: {
      // GraphHopper (services/routing). Same-origin from the browser's point of view, so no CORS setup. GH_URL points
      // it elsewhere, e.g. at the engine's container on another port (as e2e:live's contract tests already read it).
      '/gh': {
        target: process.env.GH_URL ?? 'http://localhost:8989',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/gh/, ''),
      },
      // Photon address search (ADR 0006): the public API for now, a self-hosted instance later. Same-origin like /gh,
      // so switching is a change of target here.
      '/geo': {
        target: 'https://photon.komoot.io',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/geo/, ''),
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', 'scripts/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      // main.tsx is bootstrapping only; the map's WebGL behaviour is covered by Playwright (e2e/).
      exclude: ['**/*.test.*', 'src/test/**', '**/__fixtures__/**', 'src/main.tsx'],
      reporter: ['text-summary', 'html'],
    },
  },
});
