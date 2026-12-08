import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './',
  optimizeDeps: {
    exclude: ['unkernel'],
  },
  build: {
    target: ['safari14', 'es2020'],
    cssTarget: 'safari14',
    sourcemap: false,
    chunkSizeWarningLimit: 300,
  },
  preview: { host: true, port: 4173 },
});
