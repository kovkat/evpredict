import path from 'path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

// PORT and BASE_PATH override the defaults (5173, /)
const port = Number(process.env.PORT ?? 5173);
const basePath = process.env.BASE_PATH ?? '/';
// dev: /api is proxied to the server (default http://localhost:5000)
const apiTarget = process.env.API_PROXY_TARGET ?? 'http://localhost:5000';

export default defineConfig({
  base: basePath,
  plugins: [react(), tailwindcss()],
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
