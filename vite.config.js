import { defineConfig } from 'vite';

// base: './' — все пути к JS/CSS/арту относительные, поэтому сборка работает
// и локально, и на GitHub Pages в подкаталоге /<repo>/.
export default defineConfig({
  base: './',
  publicDir: 'assets',
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    watch: {
      // DSH/редакторы создают временные каталоги при сохранении файлов;
      // Windows-наблюдатель падает на EBUSY, если пытается их открыть.
      ignored: ['**/.*.tmpdir/**', '**/.*.tmpdir', '**/*.tmp', '**/.tmp-build/**'],
    },
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    assetsDir: 'bundle',
    emptyOutDir: true,
    target: 'es2020',
    sourcemap: false,
    chunkSizeWarningLimit: 2200,
    rollupOptions: {
      output: {
        manualChunks: {
          phaser: ['phaser'],
        },
      },
    },
  },
});
