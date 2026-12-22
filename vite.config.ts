import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Packaged pages ship `script-src 'self'` (audit A7): the built
 * bundles load only external module scripts, so inline script is
 * never needed in production and the CSP stays an XSS backstop.
 * The Vite dev server injects an inline React-refresh preamble,
 * so dev serving — and only dev serving — relaxes script-src.
 */
function devCspPlugin(): Plugin {
  return {
    name: 'nassau-dev-csp',
    apply: 'serve',
    transformIndexHtml(html) {
      return html.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'");
    },
  };
}

export default defineConfig({
  plugins: [react(), devCspPlugin()],
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        player: resolve(__dirname, 'player.html'),
        preview: resolve(__dirname, 'preview.html'),
      },
    },
  },
});
