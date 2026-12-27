import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Kernel, decodeValue } from '../src/kernel.ts';

const seedFile = fileURLToPath(new URL('../seed/core.tsx', import.meta.url));
const phase = process.env.SMOKE_PHASE;

if (!phase) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'live-runtime-'));
  try {
    for (const p of ['phase1', 'phase2']) {
      const res = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(import.meta.url)], {
        cwd: path.dirname(path.dirname(fileURLToPath(import.meta.url))),
        env: { ...process.env, SMOKE_PHASE: p, SMOKE_DIR: dir },
        stdio: 'inherit',
      });
      if (res.status !== 0) process.exit(res.status ?? 1);
    }
    assert.ok(existsSync(path.join(dir, 'runtime.db')), 'SQLite 数据库应存在');
    assert.equal(existsSync(path.join(dir, 'image.json')), false);
    const db = new DatabaseSync(path.join(dir, 'runtime.db'));
    const count = Number((db.prepare('SELECT COUNT(*) AS c FROM snapshots').get() as any).c);
    assert.ok(count >= 2, '应有完整源码快照行');
    db.close();
    console.log('smoke ok');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
} else if (phase === 'phase1') {
  const dir = process.env.SMOKE_DIR!;
  const kernel = new Kernel({ dir });
  await kernel.loadSeed(seedFile);

  assert.equal(globalThis.state, kernel.state);
  assert.equal(typeof globalThis.ask, 'function');
  assert.equal(typeof globalThis.evalTool, 'function');
  assert.equal(typeof globalThis.main, 'function');
  assert.deepEqual(
    globalThis.tools.map((t: any) => t.function.name),
    ['eval', 'search', 'read'],
  );
  assert.equal(kernel.appVersions().length, 1, 'loadSeed 生成 baseline 快照');
  assert.ok(existsSync(path.join(dir, 'runtime.db')), 'SQLite 数据库应已创建');

  assert.equal(await kernel.run('1 + 2'), 3);
  assert.equal(await kernel.run('var x = 10; x'), 10);
  assert.equal(globalThis.x, 10);
  assert.equal(await kernel.run('function add(a, b) { return a + b + x; } add(1, 2)'), 13);
  assert.equal(await kernel.run('var x = 20; add(1, 2)'), 23);

  const out = JSON.parse(await kernel.run('evalTool({ code: "var y = 5; y * 2" })'));
  assert.equal(out.result, 10);
  assert.equal(globalThis.y, 5);

  // inspector replMode: 原生顶层 await、async 初始化、动态 import
  assert.equal(await kernel.run('await Promise.resolve(40) + 2'), 42);
  assert.equal(await kernel.run('var ax = await Promise.resolve(5); ax * 2'), 10);
  assert.equal(globalThis.ax, 5);
  const awaitOut = JSON.parse(await kernel.run('evalTool({ code: "var ay = await Promise.resolve(7); ay + 1" })'));
  assert.equal(awaitOut.result, 8);
  assert.equal(globalThis.ay, 7);
  assert.equal(await kernel.run('(await import("node:path")).join("a", "b")'), 'a/b');
  assert.equal(await kernel.run('var pathNs = await import("node:path"); pathNs.join("x", "y")'), 'x/y');
  assert.equal(await kernel.run('var httpMod = process.getBuiltinModule("node:http"); typeof httpMod.createServer'), 'function');
  assert.equal(await kernel.run('let tempLexical = await Promise.resolve(3); tempLexical'), 3);
  assert.ok(kernel.sourceView().includes('var pathNs = await import("node:path");'));
  assert.ok(kernel.sourceView().includes('process.getBuiltinModule("node:http")'));

  assert.equal(await kernel.run('var mul = (a, b) => a * b; mul(6, 7)'), 42);
  assert.equal(await kernel.run('function add(a, b) { return a * b; } add(3, 4)'), 12);

  // TypeScript 源码（类型注解 + JSDoc）必须原样保存在快照中
  await kernel.run(`/** typed helper */
function typedAdd(a: number, b: number): { sum: number } {
  return { sum: a + b };
}
var typedConfig: { label: string } = { label: 'v1' };`);
  assert.equal(globalThis.typedAdd(1, 2).sum, 3);
  assert.equal(kernel.appVersions().length, 1, '单次 eval 不自动生成历史快照');
  const typedSnap = kernel.snapshot('typed');
  assert.equal(typedSnap.created, true);
  const typedSource = kernel.snapshotSource(typedSnap.revision);
  assert.ok(typedSource.includes('/** typed helper */'));
  assert.ok(typedSource.includes('function typedAdd(a: number, b: number): { sum: number }'));
  assert.ok(typedSource.includes('var typedConfig: { label: string } = { label: \'v1\' };'));
  {
    const db = new DatabaseSync(path.join(dir, 'runtime.db'));
    const row = db.prepare('SELECT source, definitions FROM snapshots WHERE revision = ?').get(typedSnap.revision) as any;
    assert.ok(String(row.source).includes('function typedAdd(a: number, b: number): { sum: number }'));
    assert.ok(Number(row.definitions) >= 2);
    db.close();
  }

  // 通用 TSX：执行转换、快照保留 TSX 原文、服务端渲染
  const jsxOut = await kernel.run(
    `var JsxCard = (props: { label: string }) => <div class="p-2">{props.label}</div>; JsxCard({ label: "tsx" })`,
  );
  assert.equal(jsxOut.tag, 'div');
  assert.equal(jsxOut.props.class, 'p-2');
  assert.ok(kernel.sourceView().includes('<div class="p-2">{props.label}</div>'));
  const jsxSsr = String(await kernel.run(`renderPage('T', <JsxCard label="ssr" />)`));
  assert.ok(jsxSsr.includes('<div class="p-2">ssr</div>'));

  const search = String(await kernel.run('searchTool({ pattern: "function add", context: 0 })'));
  assert.ok(search.includes('function add'));
  const read = String(await kernel.run('readTool({ start_line: 1, end_line: 3 })'));
  assert.match(read, /\d+\| /);

  assert.equal(await kernel.run('state.answer = 42; state.nested = { arr: [1, 2] }; state.answer'), 42);
  assert.equal(await kernel.run('state.nested.arr.push(3); state.nested.arr.length'), 3);

  await assert.rejects(() => kernel.run('var = ;'), /SyntaxError|Unexpected/);
  await assert.rejects(() => kernel.run('var fetch = 1;'), /保留的全局名/);
  assert.equal(typeof globalThis.fetch, 'function');

  // 手动确认快照与回滚：只回滚定义，不改 state
  globalThis.state.keepAcrossRollback = 'yes';
  await kernel.run('state.keepAcrossRollback = "yes"; state.keepAcrossRollback');
  await kernel.run('var setupMarker: string = "ok";');
  const setupSnap = kernel.snapshot('setup');
  assert.equal(setupSnap.created, true);
  const beforeVersion = setupSnap.revision;
  const countBeforeBad = kernel.appVersions().length;

  await kernel.run('function add(a, b) { return 999; } var brokenDef = 123;');
  assert.equal(kernel.appVersions().length, countBeforeBad, 'eval 修改只更新 working，不生成历史快照');
  const badSnap = kernel.snapshot('bad');
  assert.equal(badSnap.created, true);
  assert.equal(globalThis.add(3, 4), 999);
  assert.equal(globalThis.brokenDef, 123);

  const rolled = await kernel.rollbackApp(beforeVersion);
  assert.equal(rolled.from, badSnap.revision);
  assert.equal(rolled.to, beforeVersion);
  assert.equal(globalThis.add(3, 4), 12);
  assert.equal(globalThis.brokenDef, undefined);
  assert.equal(kernel.definitionsList().some((d) => d.name === 'brokenDef'), false);
  assert.equal(kernel.sourceView().includes('brokenDef'), false);
  assert.equal(globalThis.state.keepAcrossRollback, 'yes');
  assert.equal(globalThis.state.answer, 42);
  assert.equal(kernel.appVersions().find((v) => v.current)?.revision, beforeVersion);
  const historyCount = kernel.appVersions().length;
  assert.equal(historyCount, countBeforeBad + 1);

  // 回滚后继续修改不会自动生成快照，直到 snapshot/回合结束
  await kernel.run('var afterRollback = 1; afterRollback');
  assert.equal(kernel.appVersions().length, historyCount);
  const afterRollbackSnap = kernel.snapshot('after rollback');
  assert.equal(afterRollbackSnap.created, true);
  assert.equal(kernel.appVersions().length, historyCount + 1);
  assert.ok(afterRollbackSnap.revision > badSnap.revision);

  // state-only 自动保存不应改变 working 或快照表
  const revCount = kernel.appVersions().length;
  const dbCheck = new DatabaseSync(path.join(dir, 'runtime.db'));
  const snapshotsBefore = Number((dbCheck.prepare('SELECT COUNT(*) AS c FROM snapshots').get() as any).c);
  const workingBefore = String((dbCheck.prepare("SELECT value FROM meta WHERE key = 'working_source'").get() as any).value);
  dbCheck.close();
  kernel.startAutoSave(50);
  globalThis.state.autoSaved = 'yes';
  await new Promise((resolve) => setTimeout(resolve, 160));
  kernel.stopAutoSave();
  assert.equal(kernel.appVersions().length, revCount);
  const dbAfter = new DatabaseSync(path.join(dir, 'runtime.db'));
  assert.equal(Number((dbAfter.prepare('SELECT COUNT(*) AS c FROM snapshots').get() as any).c), snapshotsBefore);
  assert.equal(String((dbAfter.prepare("SELECT value FROM meta WHERE key = 'working_source'").get() as any).value), workingBefore);
  const stateRow = dbAfter.prepare('SELECT data FROM runtime_state WHERE id = 1').get() as any;
  assert.equal(decodeValue(String(stateRow.data)).autoSaved, 'yes');
  dbAfter.close();
  assert.equal(existsSync(path.join(dir, 'app.working.ts')), false);
  assert.equal(existsSync(path.join(dir, 'snapshots.json')), false);
  assert.equal(existsSync(path.join(dir, 'runtime-state.json')), false);
  assert.equal(existsSync(path.join(dir, 'image.json')), false);
  console.log('phase1 ok');
} else if (phase === 'phase2') {
  const dir = process.env.SMOKE_DIR!;
  const kernel = new Kernel({ dir });
  assert.equal(await kernel.restoreImage(), true);

  assert.equal(globalThis.x, 20);
  assert.equal(globalThis.y, 5);
  assert.equal(globalThis.ax, 5);
  assert.equal(globalThis.ay, 7);
  assert.equal(globalThis.pathNs.join('p', 'q'), 'p/q');
  assert.equal(typeof globalThis.httpMod.createServer, 'function');
  assert.equal(globalThis.typedAdd(1, 2).sum, 3);
  assert.deepEqual(globalThis.typedConfig, { label: 'v1' });
  assert.equal(globalThis.state.answer, 42);
  assert.equal(globalThis.state.autoSaved, 'yes');
  assert.equal(globalThis.state.keepAcrossRollback, 'yes');
  assert.deepEqual(globalThis.state.nested.arr, [1, 2, 3]);
  assert.equal(globalThis.afterRollback, 1);
  assert.equal('brokenDef' in globalThis, false);
  assert.equal(globalThis.add(3, 4), 12);
  assert.ok(kernel.appVersions().length >= 2);
  assert.equal(typeof globalThis.add, 'function');
  assert.equal(typeof globalThis.mul, 'function');
  assert.equal(typeof globalThis.evalTool, 'function');
  assert.ok(kernel.snapshotSource().includes('/** typed helper */'));
  assert.ok(kernel.sourceView().includes('/** typed helper */'));
  assert.ok(kernel.sourceView().includes('<div class="p-2">{props.label}</div>'));
  const jsxRestored = String(await kernel.run(`renderPage('T', <JsxCard label="restore" />)`));
  assert.ok(jsxRestored.includes('<div class="p-2">restore</div>'));
  assert.ok(kernel.sourceView().includes('function typedAdd(a: number, b: number): { sum: number }'));
  assert.ok(kernel.sourceView().includes('var typedConfig: { label: string }'));
  assert.equal(await kernel.run('add(3, 4)'), 12);
  assert.equal(await kernel.run('mul(6, 7)'), 42);
  assert.equal(await kernel.run('state.answer + state.nested.arr.length'), 45);

  const out = JSON.parse(String(await kernel.run('evalTool({ code: "x + y" })')));
  assert.equal(out.result, 25);
  console.log('phase2 ok');
}
