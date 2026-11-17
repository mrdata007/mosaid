// Vite: static build with relative asset paths (the phone wrap later loads web/dist as files).
// Dev: /v1 goes to the local API, so the browser talks to one origin (plan W-D3).
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    proxy: {
      '/v1': { target: 'http://localhost:8080', changeOrigin: false },
    },
  },
  preview: { port: 4173, strictPort: true },
  build: { outDir: 'dist', sourcemap: false, emptyOutDir: true },
});
