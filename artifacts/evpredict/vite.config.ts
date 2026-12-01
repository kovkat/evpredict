import path from 'path';
import { readFileSync, readdirSync } from 'fs';
import { createHash } from 'crypto';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';

// PORT and BASE_PATH override the defaults (5173, /)
const port = Number(process.env.PORT ?? 5173);
const basePath = process.env.BASE_PATH ?? '/';
// dev: /api is proxied to the server (default http://localhost:5000)
const apiTarget = process.env.API_PROXY_TARGET ?? 'http://localhost:5000';

// service worker with the list of built files to precache
function serviceWorker(): Plugin {
  return {
    name: 'service-worker',
    apply: 'build',
    generateBundle(_, bundle) {
      const pub = path.resolve(import.meta.dirname, 'public');
      const files = [
        '/',
        ...Object.keys(bundle).filter((f) => !f.endsWith('.map')).map((f) => `/${f}`),
        ...readdirSync(path.join(pub, 'icons')).map((f) => `/icons/${f}`),
        ...readdirSync(path.join(pub, 'fonts')).filter((f) => f.endsWith('.woff2')).map((f) => `/fonts/${f}`),
        '/favicon.svg', '/manifest.webmanifest',
      ];
      const version = createHash('sha256').update(files.join()).digest('hex').slice(0, 12);
      const source = readFileSync(path.resolve(import.meta.dirname, 'pwa/sw.js'), 'utf8')
        .replace('__VERSION__', version).replace('__PRECACHE__', JSON.stringify(files));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

export default defineConfig({
  base: basePath,
  plugins: [react(), tailwindcss(), serviceWorker()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
    },
    dedupe: ['react', 'react-dom'],
  },
  root: path.resolve(import.meta.dirname),
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist/public'),
    emptyOutDir: true,
  },
  server: {
    port,
    strictPort: true,
    host: '0.0.0.0',
    proxy: { '/api': { target: apiTarget, changeOrigin: true } },
    fs: { strict: true },
  },
  preview: {
    port,
    host: '0.0.0.0',
    proxy: { '/api': { target: apiTarget, changeOrigin: true } },
  },
});
