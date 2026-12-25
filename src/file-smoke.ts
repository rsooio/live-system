import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DefsFile, formatDefs, parseDefs, syncDefsFromFile } from './file-defs.ts';
import { LiveNamespace } from './live.ts';

const log = (step: string, detail = '') => console.log(`✓ ${step}${detail ? ' — ' + detail : ''}`);
const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'live-defs-file-'));
const file = path.join(tmpDir, 'defs.ts');

try {
  // 1. 序列化 / 解析 roundtrip：函数声明、箭头/变量表达式、函数别名保持一致
  const defs = {
    x: '1',
    inc: '(n: number) => n + x',
    uploads: 'async function uploads(): Promise<string> { return "ok"; }',
    alias: 'function real(a: number) { return a + 1; }',
  };
  const text = formatDefs(defs);
  assert.deepEqual(parseDefs(text), defs);
  assert.ok(text.includes('// @def uploads\nasync function uploads'));
  assert.ok(text.includes('// @def alias\nconst alias = function real'));
  log('formatDefs / parseDefs roundtrip');

  // 2. 解析错误：块名不符、重复、缺标记、非声明块
  assert.throws(() => parseDefs('const x = 1;'), /缺少/);
  assert.throws(() => parseDefs('// @def x\nconst y = 1;'), /变量名/);
  assert.throws(() => parseDefs('// @def x\nconst x = 1;\n// @def x\nconst x = 2;'), /重复定义/);
  assert.throws(() => parseDefs('// @def x\nreturn 1;'), /顶层声明/);
  log('解析错误定位');

  // 3. 启动：文件不存在时 ensure 写入初始快照
  const defsFile = new DefsFile(file);
  const initial = await defsFile.ensure({
    x: '1',
    inc: '(n) => n + x',
    old: '"old"',
    n: '0',
    bump: '() => ++n',
  });
  assert.deepEqual(Object.keys(initial), ['x', 'inc', 'old', 'n', 'bump']);

  const state: Record<string, any> = {};
  const applies: Array<{ names: string[]; note?: string; origin?: string }> = [];
  const live = new LiveNamespace(
    { state },
    {
      onApply(snapshot, changes, meta) {
        applies.push({
          names: changes.map((c) => `${c.name}:${c.source === null ? 'del' : 'set'}`),
          note: meta?.note,
          origin: meta?.origin,
        });
      },
    },
  );
  await live.replace(initial, { persist: false });
  assert.equal(live.get('x'), 1);
  assert.equal(await live.call('inc', 2), 3);
  await live.call('bump');
  await live.call('bump');
  assert.equal(live.get('n'), 2);
  log('DefsFile.ensure 初始化文件并加载命名空间');

  // 4. 直接改文件：自动 diff，只提交变更的顶层名字（改 x、删 old、增 fresh）
  const stop = defsFile.watch(() => {
    void syncDefsFromFile(defsFile, live).catch(() => {});
  });
  const waitFor = async (pred: () => boolean, timeoutMs = 3000) => {
    const start = Date.now();
    while (!pred()) {
      if (Date.now() - start > timeoutMs) throw new Error('等待文件同步超时');
      await new Promise((r) => setTimeout(r, 20));
    }
  };

  await defsFile.write({ x: '10', inc: '(n) => n + x', fresh: '"fresh"', n: '0', bump: '() => ++n' });
  await waitFor(() => live.get('x') === 10 && live.has('fresh') && !live.has('old'));
  assert.equal(await live.call('inc', 2), 12);
  assert.equal(live.get('fresh'), 'fresh');
  assert.equal(live.get('n'), 0); // 名字集合变化 -> 重建全部定义
  await live.call('bump');
  await live.call('bump');
  assert.equal(live.get('n'), 2);
  const last = applies.at(-1)!;
  assert.equal(last.note, 'file');
  assert.equal(last.origin, 'file');
  assert.deepEqual(last.names.sort(), ['fresh:set', 'old:del', 'x:set']);
  log('文件保存触发 diff 并原子应用', last.names.join(', '));

  // 5. 内容未变化的保存不重复 apply
  const count = applies.length;
  await defsFile.write({ x: '10', inc: '(n) => n + x', fresh: '"fresh"', n: '0', bump: '() => ++n' });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(applies.length, count);
  log('无变化保存不触发重算');

  // 5b. 只改已有名字：同作用域局部重定义，未变函数的闭包和顶层可变值保留
  await defsFile.write({ x: '42', inc: '(n) => n + x', fresh: '"fresh"', n: '0', bump: '() => ++n' });
  await waitFor(() => live.get('x') === 42);
  assert.equal(live.get('n'), 2); // 没重建作用域，bump 的修改保留
  assert.equal(await live.call('inc', 1), 43); // inc 未重建也看到新 x
  const partial = applies.at(-1)!;
  assert.deepEqual(partial.names, ['x:set']);
  assert.equal(partial.note, 'file');
  log('已有名字变更局部重定义，闭包/变量保留');

  // 6. 文件写坏（解析或编译失败）时旧定义保持不变
  await writeFile(file, '// @def x\nconst x = ;\n', 'utf8');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(live.get('x'), 42);
  assert.equal(live.has('fresh'), true);
  log('坏文件不影响当前定义');

  // 7. 修复后继续应用
  await defsFile.write({ x: '43', inc: '(n) => n + x', fresh: '"fresh"', n: '0', bump: '() => ++n' });
  await waitFor(() => live.get('x') === 43);
  assert.equal(await live.call('inc', 1), 44);
  assert.equal(live.get('n'), 2); // 仍是局部重定义
  stop();
  log('修复文件后恢复同步');
} finally {
  await rm(tmpDir, { recursive: true, force: true });
}

console.log('file smoke ok');
