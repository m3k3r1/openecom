import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { productName } from './src/shared/name.ts';

const here = import.meta.dirname;

// Sets the page title from the one place that spells the product's name.
function productTitle(): Plugin {
  return {
    name: 'product-title',
    transformIndexHtml: () => [{ tag: 'title', children: productName, injectTo: 'head' }],
  };
}

// `vite build` builds the web app into dist/web, and `vite build --ssr` builds
// the server into dist/server. In development the server loads this config and
// runs Vite inside its own process, so there is no separate Vite command.
//
// The server build also builds the command-line scripts, each to a file of its
// own name next to main.js. A production install has no dev dependencies and
// so no `tsx`, and runs them with plain Node: `node dist/server/<name>.js`.
export default defineConfig(({ isSsrBuild }) => ({
  root: resolve(here, 'src/web'),
  plugins: [react(), tailwindcss(), productTitle()],
  build: isSsrBuild
    ? {
        rolldownOptions: {
          input: {
            main: resolve(here, 'src/server/main.ts'),
            'reset-password': resolve(here, 'scripts/reset-password.ts'),
            'adjust-balance': resolve(here, 'scripts/adjust-balance.ts'),
          },
        },
        outDir: resolve(here, 'dist/server'),
        emptyOutDir: true,
        // The public folder holds files of the web app. The web build copies
        // them, and the server serves them from there.
        copyPublicDir: false,
      }
    : {
        outDir: resolve(here, 'dist/web'),
        emptyOutDir: true,
        // Hex hashes have no separators and one letter case. The default
        // base64 hashes can spell a word part that the name check forbids,
        // which would fail a build at random.
        rolldownOptions: { output: { hashCharacters: 'hex' as const } },
      },
}));
