import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [{
    name: 'marca-da-landing',
    transformIndexHtml: {
      order: 'pre',
      handler: html => html.replaceAll('./public/marca/', '/marca/'),
    },
  }],
  build: { rollupOptions: { input: {
    landing: fileURLToPath(new URL('./index.html', import.meta.url)),
    workspace: fileURLToPath(new URL('./workspace.html', import.meta.url)),
  } } },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: { '/api': 'http://127.0.0.1:5098' },
  },
});
