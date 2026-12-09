import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ command }) => ({
  // plugin-react (Babel) is only needed for dev Fast Refresh. In production
  // builds esbuild handles JSX via the automatic runtime (tsconfig react-jsx).
  plugins: [...(command === 'serve' ? [react()] : []), tailwindcss()],
  base: './',
  esbuild: {
    jsx: 'automatic',
  },
  optimizeDeps: {
    exclude: ['unkernel'],
  },
  build: {
    target: ['safari14', 'es2020'],
    cssTarget: 'safari14',
    sourcemap: false,
    minify: 'esbuild',
    // Gzipping every chunk only to print sizes is slow on large lazy chunks.
    reportCompressedSize: false,
    // Safari < 15 lacks <link rel="modulepreload">; keep the polyfill so
    // dynamic-import dependencies (vendor, hls.js, unkernel) still preload.
    modulePreload: { polyfill: true },
    chunkSizeWarningLimit: 300,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Long-lived framework chunk: functional form also captures
          // react/jsx-runtime and react-dom/client subpath entries.
          if (/[/\\]node_modules[/\\](?:react|react-dom|scheduler)[/\\]/.test(id)) {
            return 'vendor-react';
          }
          return undefined;
        },
      },
    },
  },
  preview: { host: true, port: 4173 },
}));
