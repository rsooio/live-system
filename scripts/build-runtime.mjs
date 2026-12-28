import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { build } from 'esbuild';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outDir = path.join(root, 'dist');
mkdirSync(outDir, { recursive: true });

function emit(srcRel, outName) {
  const src = readFileSync(path.join(root, srcRel), 'utf8');
  const result = ts.transpileModule(src, {
    fileName: srcRel,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
  });
  const js = result.outputText.replace(/from\s+['"](\.\/[^'"]+)\.ts['"]/g, "from '$1.mjs'");
  writeFileSync(path.join(outDir, outName), js, 'utf8');
  console.log(`built dist/${outName}`);
}

emit('src/kernel.ts', 'kernel.mjs');
emit('src/main.ts', 'main.mjs');

// 运行时 ESM 依赖统一打包为 CJS，供 NW.js 主进程通过 importModule 映射注入
const depsOut = path.join(outDir, 'runtime-deps.cjs');
await build({
  stdin: {
    contents: `export * as unoCore from '@unocss/core';
export * as unoWind from '@unocss/preset-wind3';
export * as unoIcons from '@unocss/preset-icons';
export { default as lucideIcons } from '@iconify-json/lucide/icons.json' with { type: 'json' };`,
    resolveDir: root,
    loader: 'js',
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: depsOut,
  define: { 'import.meta.url': JSON.stringify(pathToFileURL(depsOut).href) },
  logLevel: 'warning',
});
console.log('built dist/runtime-deps.cjs');
