import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Kernel } from '../src/kernel.ts';

const seedFile = fileURLToPath(new URL('../seed/core.js', import.meta.url));
const phase = process.env.SMOKE_PHASE;

if (!phase) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'live-runtime-'));
  const imagePath = path.join(dir, 'image.json');
  try {
    for (const p of ['phase1', 'phase2']) {
      const res = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(import.meta.url)], {
        cwd: path.dirname(path.dirname(fileURLToPath(import.meta.url))),
        env: { ...process.env, SMOKE_PHASE: p, SMOKE_IMAGE: imagePath },
        stdio: 'inherit',
      });
      if (res.status !== 0) process.exit(res.status ?? 1);
    }
    assert.ok(existsSync(imagePath), 'image 文件应存在');
    console.log('smoke ok');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
} else if (phase === 'phase1') {
  const imagePath = process.env.SMOKE_IMAGE!;
  const kernel = new Kernel({ imagePath });
  await kernel.loadSeed(seedFile);

  assert.equal(globalThis.state, kernel.state);
  assert.equal(typeof globalThis.ask, 'function');
  assert.equal(typeof globalThis.evalTool, 'function');
  assert.equal(typeof globalThis.main, 'function');
  assert.deepEqual(
    globalThis.tools.map((t: any) => t.function.name),
    ['eval', 'search', 'read'],
  );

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
  assert.equal(kernel.definitionsList().find((d) => d.name === 'pathNs')?.kind, 'import');
  assert.equal(await kernel.run('var httpMod = process.getBuiltinModule("node:http"); typeof httpMod.createServer'), 'function');
  assert.equal(kernel.definitionsList().find((d) => d.name === 'httpMod')?.kind, 'import');
  assert.equal(await kernel.run('let tempLexical = await Promise.resolve(3); tempLexical'), 3);

  assert.equal(await kernel.run('var mul = (a, b) => a * b; mul(6, 7)'), 42);
  assert.equal(await kernel.run('function add(a, b) { return a * b; } add(3, 4)'), 12);

  const search = String(await kernel.run('searchTool({ pattern: "function add", context: 0 })'));
  assert.ok(search.includes('function add'));
  const read = String(await kernel.run('readTool({ start_line: 1, end_line: 3 })'));
  assert.ok(read.includes('| function'));

  assert.equal(await kernel.run('state.answer = 42; state.nested = { arr: [1, 2] }; state.answer'), 42);
  assert.equal(await kernel.run('state.nested.arr.push(3); state.nested.arr.length'), 3);

  await assert.rejects(() => kernel.run('var = ;'), /SyntaxError|Unexpected/);
  await assert.rejects(() => kernel.run('var fetch = 1;'), /保留的全局名/);
  assert.equal(typeof globalThis.fetch, 'function');

  // 应用版本回滚：只回滚定义，不改 state
  globalThis.state.keepAcrossRollback = 'yes';
  await kernel.run('state.keepAcrossRollback = "yes"; state.keepAcrossRollback');
  const versionsBefore = kernel.appVersions();
  const beforeVersion = versionsBefore.find((v) => v.current)!;
  assert.ok(beforeVersion);
  await kernel.run('function add(a, b) { return 999; } var brokenDef = 123;');
  const afterBadVersion = kernel.appVersions().find((v) => v.current)!;
  assert.ok(afterBadVersion.revision > beforeVersion.revision);
  assert.equal(globalThis.add(3, 4), 999);
  assert.equal(globalThis.brokenDef, 123);

  const rolled = await kernel.rollbackApp(beforeVersion.revision);
  assert.equal(rolled.from, afterBadVersion.revision);
  assert.equal(rolled.to, beforeVersion.revision);
  assert.equal(globalThis.add(3, 4), 12);
  assert.equal(globalThis.brokenDef, undefined);
  assert.equal(kernel.definitionsList().some((d) => d.name === 'brokenDef'), false);
  assert.equal(kernel.sourceView().includes('brokenDef'), false);
  assert.equal(globalThis.state.keepAcrossRollback, 'yes');
  assert.equal(globalThis.state.answer, 42);
  assert.equal(kernel.appVersions().find((v) => v.current)?.revision, beforeVersion.revision);
  const historyCount = kernel.appVersions().length;
  assert.equal(historyCount, versionsBefore.length + 1);

  // 回滚后继续修改会追加新版本
  await kernel.run('var afterRollback = 1; afterRollback');
  assert.equal(kernel.appVersions().length, historyCount + 1);
  assert.ok(kernel.appVersions().find((v) => v.current)!.revision > afterBadVersion.revision);

  // 状态变化不经过 run 时也应被自动保存，且不产生新的应用版本
  const revCount = kernel.appVersions().length;
  kernel.startAutoSave(50);
  globalThis.state.autoSaved = 'yes';
  await new Promise((resolve) => setTimeout(resolve, 160));
  kernel.stopAutoSave();
  assert.equal(kernel.appVersions().length, revCount);

  assert.ok(existsSync(imagePath));
  const rawImage = JSON.parse(readFileSync(imagePath, 'utf8'));
  assert.equal(rawImage.version, 3);
  assert.equal(typeof rawImage.runtime.state, 'string');
  assert.ok(Array.isArray(rawImage.app.definitions));
  assert.ok(Array.isArray(rawImage.history));
  assert.equal(rawImage.app.definitions.some((d: any) => d.name === 'state'), false);
  console.log('phase1 ok');
} else if (phase === 'phase2') {
  const imagePath = process.env.SMOKE_IMAGE!;
  const kernel = new Kernel({ imagePath });
  await kernel.restoreImage();

  assert.equal(globalThis.x, 20);
  assert.equal(globalThis.y, 5);
  assert.equal(globalThis.ax, 5);
  assert.equal(globalThis.ay, 7);
  assert.equal(globalThis.pathNs.join('p', 'q'), 'p/q');
  assert.equal(typeof globalThis.httpMod.createServer, 'function');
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
  assert.equal(await kernel.run('add(3, 4)'), 12);
  assert.equal(await kernel.run('mul(6, 7)'), 42);
  assert.equal(await kernel.run('state.answer + state.nested.arr.length'), 45);

  const out = JSON.parse(String(await kernel.run('evalTool({ code: "x + y" })')));
  assert.equal(out.result, 25);
  console.log('phase2 ok');
}
