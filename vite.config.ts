import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';
import { devLevelApi } from './scripts/devLevelApi';
import { pwaServiceWorker, SW_ENTRY_NAME, SW_FILE } from './scripts/pwaServiceWorker';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // The level editor's "Save to repo" (dev server only).
      devLevelApi(__dirname),
      // Fills the service worker's precache list and version (roadmap 6.2).
      pwaServiceWorker(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
        },
      },
    ],
    build: {
      rollupOptions: {
        // The game, the level editor at /editor/, and the service worker at sw.js.
        input: {
          main: path.resolve(__dirname, 'index.html'),
          editor: path.resolve(__dirname, 'editor/index.html'),
          [SW_ENTRY_NAME]: path.resolve(__dirname, 'src/pwa/sw.ts'),
        },
        output: {
          // The worker keeps one name so the browser can find each new version.
          entryFileNames: (chunk) => (chunk.name === SW_ENTRY_NAME ? SW_FILE : 'assets/[name]-[hash].js'),
        },
      },
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
        '@metro/shared': path.resolve(__dirname, 'packages/shared/src/index.ts'),
        '@metro/content': path.resolve(__dirname, 'packages/content/src/index.ts'),
        '@metro/storage': path.resolve(__dirname, 'packages/storage/src/index.ts'),
        '@metro/sim': path.resolve(__dirname, 'packages/sim/src'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
