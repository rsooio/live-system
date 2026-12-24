import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Workspace } from './fs.ts';
import { ModuleLoader } from './loader.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'live-model-'));
try {
  const workspace = new Workspace(root);
  const loader = new ModuleLoader((url) => workspace.readUrl(url));

  // 基础加载 + 命名空间句柄
  await workspace.write('/dep.js', 'export const base = 10;\n');
  await workspace.write(
    '/app.js',
    'import { base } from "./dep.js";\nexport const label = "app";\nexport const total = (n) => base + n;\n',
  );
  const appUrl = workspace.url('/app.js');
  const app = await loader.import(appUrl);
  assert.equal(app.label, 'app');
  assert.equal(app.total(5), 15);
  assert.deepEqual(Object.keys(app), ['label', 'total']);

  // 只 reload 依赖：依赖者自动重建，同一个句柄看到新值
  await workspace.write('/dep.js', 'export const base = 100;\n');
  await loader.reload(workspace.url('/dep.js'));
  assert.equal(app.total(5), 105);

  // 语法错误：reload 失败并回滚，旧句柄保持可用
  await workspace.write('/app.js', 'export const x = ;');
  await assert.rejects(() => loader.reload(appUrl));
  assert.equal(app.total(5), 105);

  // 修复后同一个句柄恢复
  await workspace.write('/app.js', 'export const ok = 42;\n');
  await loader.reload(appUrl);
  assert.equal(app.ok, 42);
  assert.equal('total' in app, false);

  // node: 内置模块（静态 + 动态 import）
  await workspace.write(
    '/builtin.js',
    'import { join } from "node:path";\nexport const staticJoin = join("a", "b");\n' +
      'export async function dynamicJoin() { return (await import("node:path")).join("c", "d"); }\n',
  );
  const builtin = await loader.import(workspace.url('/builtin.js'));
  assert.equal(builtin.staticJoin, 'a/b');
  assert.equal(await builtin.dynamicJoin(), 'c/d');

  // 循环依赖
  await workspace.write('/a.js', 'import { b } from "./b.js";\nexport const a = 1;\nexport const fromB = () => b;\n');
  await workspace.write('/b.js', 'import { a } from "./a.js";\nexport const b = 2;\nexport const fromA = () => a;\n');
  const a = await loader.import(workspace.url('/a.js'));
  assert.equal(a.fromB(), 2);
  assert.equal(a.a, 1);

  // 顶层 await + globalThis.state 跨 reload 保留
  (globalThis as any).state = { n: 0 };
  await workspace.write('/tla.js', 'globalThis.state.n += 1;\nexport const n = globalThis.state.n;\n');
  const tlaUrl = workspace.url('/tla.js');
  const tla = await loader.import(tlaUrl);
  assert.equal(tla.n, 1);
  await loader.reload(tlaUrl);
  assert.equal(tla.n, 2);

  // TypeScript 模块：stripTypeScriptTypes 擦除类型后执行
  await workspace.write(
    '/typed.ts',
    'interface Point { x: number; y: number }\n' +
      'export function add(a: Point, b: Point): Point { return { x: a.x + b.x, y: a.y + b.y }; }\n',
  );
  const typed = await loader.import(workspace.url('/typed.ts'));
  assert.deepEqual(typed.add({ x: 1, y: 2 }, { x: 3, y: 4 }), { x: 4, y: 6 });

  console.log('smoke ok');
} finally {
  await rm(root, { recursive: true, force: true });
}
