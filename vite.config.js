import { defineConfig } from 'vite';
import { resolve } from 'path';

export default defineConfig({
  build: {
    outDir: 'shared',
    emptyOutDir: true,
    lib: {
      entry: resolve(__dirname, 'src/cloud-sync.js'),
      name: 'SadhanaCloud',
      formats: ['iife'],
      fileName: () => 'cloud-sync.js',
    },
    sourcemap: false,
    minify: 'esbuild',
  },
});
