import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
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

/**
 * What the PDF viewer (PdfPages.tsx) loads by name at run time, served by the application itself:
 * fonts for documents that do not embed theirs, character maps, and image decoders. Only the
 * JavaScript decoders: the Content-Security-Policy allows no WebAssembly. Licences go along.
 */
function pdfViewerData(): Plugin {
  const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  const files = ['cmaps', 'standard_fonts', 'wasm']
    .flatMap((folder) => readdirSync(join(root, folder)).map((name) => `${folder}/${name}`))
    .filter((file) => !file.startsWith('wasm/') || /LICENSE|_nowasm_fallback\.js$/.test(file));
  return {
    name: 'dcm-pdf-viewer-data',
    generateBundle() {
      for (const file of [...files, 'LICENSE']) {
        this.emitFile({
          type: 'asset',
          fileName: `pdfjs/${file}`,
          source: readFileSync(join(root, file)),
        });
      }
    },
    configureServer(server) {
      server.middlewares.use('/pdfjs/', (request, response, next) => {
        const file = files.find((f) => `/${f}` === request.url?.split('?')[0]);
        if (!file) return next();
        if (file.endsWith('.js')) response.setHeader('Content-Type', 'text/javascript');
        response.end(readFileSync(join(root, file)));
      });
    },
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
    plugins: [react(), tailwindcss(), contentSecurityPolicy(), pdfViewerData()],
  },
});
