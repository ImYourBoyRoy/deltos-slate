import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin, type ViteDevServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

const host = process.env.TAURI_DEV_HOST;

const projectRoot = process.cwd();
const graphvizAsset = resolve(projectRoot, 'node_modules/@viz-js/viz/dist/viz.js');

function assertFile(path: string, label: string): void {
  if (!statSync(path, { throwIfNoEntry: false })) {
    throw new Error(`Missing ${label} required for the optional renderer bundle: ${path}`);
  }
}

function optionalRendererAssets(): Plugin {
  return {
    name: 'deltos-slate-optional-renderer-assets',
    configureServer(server: ViteDevServer) {
      server.middlewares.use('/vendor/graphviz.js', (_request, response) => {
        assertFile(graphvizAsset, 'Graphviz module');
        response.statusCode = 200;
        response.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        response.setHeader('Cache-Control', 'no-store');
        response.end(readFileSync(graphvizAsset));
      });

    },
    generateBundle() {
      assertFile(graphvizAsset, 'Graphviz module');
      this.emitFile({
        type: 'asset',
        fileName: 'vendor/graphviz.js',
        source: readFileSync(graphvizAsset),
      });
    },
  };
}

/** Every supported web view reads woff2, so KaTeX's older font copies stay out of the bundle. */
function katexWoff2Only(): Plugin {
  return {
    name: 'deltos-slate-katex-woff2',
    enforce: 'pre',
    transform(code, id) {
      if (!/katex(\.min)?\.css/.test(id)) return null;
      return { code: code.replace(/,\s*url\([^)]*\.(?:woff|ttf)\)\s*format\([^)]*\)/g, ''), map: null };
    },
  };
}

export default defineConfig(() => ({
  plugins: [katexWoff2Only(), svelte(), optionalRendererAssets()],
  // Keep the repository's curated static asset folder as Vite's public root.
  // This ensures the supplied logo is copied into dist and into Tauri bundles.
  publicDir: 'static',

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`.
  clearScreen: false,

  build: {
    // Vite's default "baseline widely available" floor is explicit here so a Vite upgrade cannot
    // silently raise it; it sits at or below the WebView2 / WKWebView / WebKitGTK versions Tauri 2 requires.
    target: 'baseline-widely-available',
  },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    ...(host ? { hmr: { protocol: 'ws', host, port: 1421 } } : {}),
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
}));
