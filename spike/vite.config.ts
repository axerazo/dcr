// Spike-only Vite config: serves and builds the two prototypes from spike/, nothing else.
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, '../src') } },
  server: { host: '127.0.0.1', port: 5175, strictPort: true },
  preview: { host: '127.0.0.1', port: 5175, strictPort: true },
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: path.resolve(import.meta.dirname, 'index.html'),
        a: path.resolve(import.meta.dirname, 'a/index.html'),
        c: path.resolve(import.meta.dirname, 'c/index.html'),
      },
    },
  },
})
