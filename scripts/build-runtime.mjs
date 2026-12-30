import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outDir = path.join(root, 'dist');
mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: [path.join(root, 'src/kernel.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['typescript', 'node:*'],
  outfile: path.join(outDir, 'kernel.cjs'),
  logLevel: 'warning',
});

await build({
  entryPoints: [path.join(root, 'src/host.tsx')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['react', 'react-dom', 'react-dom/client', 'scheduler'],
  outfile: path.join(outDir, 'host.cjs'),
  logLevel: 'warning',
});

const depsOut = path.join(outDir, 'runtime-deps.cjs');
await build({
  stdin: {
    contents: `export * as unoCore from '@unocss/core';
export * as unoWind from '@unocss/preset-wind3';
export * as unoIcons from '@unocss/preset-icons';
export * as reactRefresh from 'react-refresh/runtime';
export { marked } from 'marked';
export { default as lucideIcons } from '@iconify-json/lucide/icons.json' with { type: 'json' };`,
    resolveDir: root,
    loader: 'js',
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: depsOut,
  banner: { js: "const __importMetaUrl = require('node:url').pathToFileURL(__filename).href;" },
  define: { 'import.meta.url': '__importMetaUrl' },
  logLevel: 'warning',
});

console.log('built dist/kernel.cjs dist/host.cjs dist/runtime-deps.cjs');
