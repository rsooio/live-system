import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outDir = path.join(root, 'dist');
mkdirSync(outDir, { recursive: true });

function emit(srcRel, outName) {
  const src = readFileSync(path.join(root, srcRel), 'utf8');
  let js = stripTypeScriptTypes(src, { mode: 'strip' });
  js = js.replace(/from\s+['"](\.\/[^'"]+)\.ts['"]/g, "from '$1.mjs'");
  writeFileSync(path.join(outDir, outName), js, 'utf8');
  console.log(`built dist/${outName}`);
}

emit('src/kernel.ts', 'kernel.mjs');
emit('src/main.ts', 'main.mjs');
