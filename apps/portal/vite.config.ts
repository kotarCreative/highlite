import { cloudflare } from '@cloudflare/vite-plugin';
import tailwindcss from '@tailwindcss/vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import viteReact from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin, type PreviewServer, type ViteDevServer } from 'vite';

const COMPILER_WASM_PATH = '/embed/compiler-v2.wasm';
const COMPILER_WASM_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Content-Type': 'application/wasm',
  'Cross-Origin-Resource-Policy': 'cross-origin',
  'X-Content-Type-Options': 'nosniff',
};

/**
 * Cloudflare serves the production headers from `public/_headers`. The wasm
 * path is stable across compiler versions, so it must revalidate rather than
 * be immutable: a new deploy would otherwise leave old builds pinned for up to
 * a year. Vite's dev server does not read `_headers`, so it explicitly uses
 * `no-cache`; the preview server also ignores that file and does not add the
 * cross-origin headers the embed needs, so it mirrors the revalidation policy.
 */
function embedCompilerWasmHeaders(): Plugin {
  const install = (server: ViteDevServer | PreviewServer, cacheControl: string): void => {
    const headers = { ...COMPILER_WASM_HEADERS, 'Cache-Control': cacheControl };
    server.middlewares.use((request, response, next) => {
      if (request.url?.split('?')[0] === COMPILER_WASM_PATH) {
        for (const [name, value] of Object.entries(headers)) {
          response.setHeader(name, value);
        }
      }
      next();
    });
  };

  return {
    name: 'highlite-embed-compiler-wasm-headers',
    configureServer: (server) => install(server, 'no-cache'),
    configurePreviewServer: (server) => install(server, 'public, max-age=0, must-revalidate'),
  };
}

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 3000,
  },
  // The Better Auth Convex helpers are ESM-only and resolve package exports
  // through Vite's SSR pipeline. Bundling them avoids workerd module resolution
  // failures for their transitive dependencies.
  ssr: {
    noExternal: ['@convex-dev/better-auth'],
  },
  plugins: [
    embedCompilerWasmHeaders(),
    cloudflare({ viteEnvironment: { name: 'ssr' } }),
    tanstackStart(),
    tailwindcss(),
    viteReact(),
  ],
});
