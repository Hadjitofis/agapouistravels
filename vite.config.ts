import { defineConfig } from 'vite';

declare const process: { env: Record<string, string | undefined> };

// `base: './'` makes every asset URL relative, so the build works on
// https://<user>.github.io/<repo>/ (or any sub-path) without changes.
// Set VITE_BASE=/<repo>/ to use an absolute base instead.
export default defineConfig({
  base: process.env.VITE_BASE ?? './',
  worker: { format: 'es' },
  optimizeDeps: {
    // ffmpeg.wasm spawns its worker via `new URL('./worker.js', import.meta.url)`;
    // pre-bundling would break that path in dev.
    exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util'],
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
    assetsInlineLimit: 0,
  },
});
