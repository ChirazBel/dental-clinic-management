import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'electron-vite';
import type { Plugin } from 'vite';
import { CONTENT_SECURITY_POLICY } from './src/shared/csp';

/** Production builds carry the strict Content-Security-Policy as a <meta> tag as well. */
function contentSecurityPolicy(): Plugin {
  return {
    name: 'dcm-csp',
    apply: 'build',
    transformIndexHtml: () => [
      {
        tag: 'meta',
        attrs: { 'http-equiv': 'Content-Security-Policy', content: CONTENT_SECURITY_POLICY },
        injectTo: 'head-prepend',
      },
    ],
  };
}

// Workspace packages are TypeScript sources: bundle them instead of externalising them.
const bundledWorkspacePackages = ['@dcm/shared', '@dcm/i18n'];

export default defineConfig({
  main: {
    build: {
      externalizeDeps: { exclude: bundledWorkspacePackages },
      rollupOptions: {
        // The worker thread script is loaded by path (src/main/backup/database-tasks.ts).
        input: {
          index: resolve(import.meta.dirname, 'src/main/index.ts'),
          'backup-worker': resolve(import.meta.dirname, 'src/main/backup/backup-worker.ts'),
        },
      },
    },
  },
  preload: {
    build: {
      externalizeDeps: { exclude: bundledWorkspacePackages },
      rollupOptions: {
        // Sandboxed preload scripts must be CommonJS.
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    plugins: [react(), tailwindcss(), contentSecurityPolicy()],
  },
});
