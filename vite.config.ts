/// <reference types="vitest/config" />
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import preact from '@preact/preset-vite';
import { FIXTURE_GRAPH_FILE, FIXTURE_GRAPH_PATH } from './src/ui/fixture_path.ts';

// GitHub Pages serves a project site under /<repo>/. CI sets BASE_PATH; local runs use "/".
const rawBase = process.env.BASE_PATH ?? '/';
const trimmedBase = rawBase.replace(/^\/+|\/+$/g, '');
const base = trimmedBase === '' ? '/' : `/${trimmedBase}/`;

/**
 * `npm run dev:fixture` (Vite mode `fixture`, dev server only): serve the
 * committed synthetic fixture graph. It is never copied into a build.
 */
function fixtureGraph(): Plugin {
  const file = fileURLToPath(new URL(FIXTURE_GRAPH_FILE, import.meta.url));
  const url = `${base}${FIXTURE_GRAPH_PATH}`;
  return {
    name: 'bachatlas-fixture-graph',
    apply: (_config, env) => env.command === 'serve' && env.mode === 'fixture',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.split('?')[0] !== url) return next();
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-cache');
        res.end(readFileSync(file));
      });
    },
  };
}

export default defineConfig({
  base,
  plugins: [preact(), fixtureGraph()],
  worker: {
    // Plan §5: the Relate WASM engine runs in a dedicated module worker.
    format: 'es',
  },
  build: {
    target: 'es2022',
  },
  test: {
    include: ['tests/**/*.test.ts', 'src/**/*.test.ts', 'src/**/*.test.tsx'],
    environment: 'node',
  },
});
