import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatDefs, parseDefs } from './file-defs.ts';
import { LiveNamespace } from './live.ts';
import { DefsStore } from './store.ts';

const workspaceRoot = fileURLToPath(new URL('../workspace/', import.meta.url));
const seedDefs = parseDefs(await readFile(new URL('../seed/defs.ts', import.meta.url), 'utf8'));
const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'live-system-'));
const dbPath = path.join(tmpDir, 'defs.db');
let store = new DefsStore(dbPath);
const seedText = formatDefs(seedDefs);
store.append(seedText, [], { note: 'seed', count: Object.keys(seedDefs).length });

const state: Record<string, any> = {};
const tmpDefsPath = path.join(tmpDir, 'defs.ts');
const host: Record<string, any> = {
  workspace: { root: workspaceRoot },
  llm: {},
  defs: {
    path: tmpDefsPath,
    async sync() {
      parseDefs(await readFile(tmpDefsPath, 'utf8'));
    },
  },
};
(globalThis as any).state = state;
(globalThis as any).host = host;

const live = new LiveNamespace(
  { state, host },
  {
    onApply(snapshot, changes, meta) {
      store.append(formatDefs(snapshot), changes, { note: meta?.note ?? null, count: Object.keys(snapshot).length });
    },
    batches: (limit) => store.batches(limit),
    snapshotAt: (at) => store.snapshotAt(at),
  },
);
try {
  const applied = await live.apply(store.latest() ?? {}, { persist: false });
  assert.ok(applied.includes('ask'));
  assert.ok(applied.includes('handle'));
  assert.ok(applied.includes('main'));
  assert.equal(
    live.get('tools').map((t: any) => t.function.name).join(','),
    'run,read_file,search_file,edit_file,append_file,web_search,web_fetch,view_image',
  );

  // 系统提示、页面、工具都来自命名空间定义
  assert.ok((await live.call('getSystemPrompt')).includes('live.batches'));
  assert.equal(live.call('DEFAULT_PORT'), 3456);
  await assert.rejects(() => live.call('complete'), /messages 必须是数组/);
  assert.ok((await live.call('page')).includes('Agent Chat'));

  // 初始 seed 是一个历史批次
  assert.equal(store.batches().at(-1)?.note, 'seed');
  const batches0 = store.batches(1);
  assert.equal(batches0[0].count, Object.keys(seedDefs).length);

  // 文件工具：通用文件 read/search/edit/append
  const notesPath = path.join(tmpDir, 'notes.txt');
  const appended = JSON.parse(
    await live.call('invoke', 'append_file', JSON.stringify({ path: notesPath, content: 'hello\nworld' })),
  );
  assert.equal(appended.ok, true);
  const notesText = await live.call('invoke', 'read_file', JSON.stringify({ path: notesPath }));
  assert.ok(notesText.includes('1| hello') && notesText.includes('2| world'));
  const found = await live.call('invoke', 'search_file', JSON.stringify({ path: notesPath, pattern: 'WORLD', context: 0 }));
  assert.ok(found.includes('2| world'));
  const editedNote = JSON.parse(
    await live.call('invoke', 'edit_file', JSON.stringify({ path: notesPath, old_string: 'hello', new_string: 'hi' })),
  );
  assert.equal(editedNote.replacements, 1);
  assert.equal(await readFile(notesPath, 'utf8'), 'hi\nworld\n');
  const missingEdit = await live.call('invoke', 'edit_file', JSON.stringify({ path: notesPath, old_string: 'nope', new_string: 'x' }));
  assert.match(missingEdit, /old_string 在文件中未找到/);

  // defs.ts 写入：校验 + 失败回滚
  const appendedDef = JSON.parse(
    await live.call('invoke', 'append_file', JSON.stringify({ content: '// @def fileSmokeX\nconst fileSmokeX = 1;\n' })),
  );
  assert.equal(appendedDef.ok, true);
  assert.ok((await live.call('invoke', 'read_file', JSON.stringify({}))).includes('// @def fileSmokeX'));
  const badDefEdit = await live.call(
    'invoke',
    'edit_file',
    JSON.stringify({ old_string: 'const fileSmokeX = 1;', new_string: 'const fileSmokeX = ;' }),
  );
  assert.match(badDefEdit, /defs\.ts 应用失败，已回滚/);
  assert.ok((await readFile(tmpDefsPath, 'utf8')).includes('const fileSmokeX = 1;'));

  // 通过 live API 修改定义 + 历史记录 + 更新时间
  await live.apply({ liveSmokeAdd: '(a: number, b: number) => a + b' });
  assert.equal(await live.call('liveSmokeAdd', 2, 3), 5);
  assert.equal(live.source('liveSmokeAdd'), '(a: number, b: number) => a + b');
  const v1 = store.batches(1)[0];
  const t1 = v1.at;
  assert.ok(v1.names.includes('liveSmokeAdd'));
  assert.equal(store.snapshotAt(t1).liveSmokeAdd, '(a: number, b: number) => a + b');

  // 再改一次 + 新增一个定义：同一批共享同一个更新时间
  await live.apply({
    liveSmokeAdd: '(a, b) => a + b + 1',
    liveSmokeExtra: '"extra"',
  });
  const t2 = store.batches(1)[0].at;
  assert.ok(t2 > t1);
  assert.equal(await live.call('liveSmokeAdd', 2, 3), 6);
  assert.equal(live.get('liveSmokeExtra'), 'extra');
  // 每个版本是一整份快照：都能读到当时的 liveSmokeAdd
  assert.equal(store.snapshotAt(t1).liveSmokeAdd, '(a: number, b: number) => a + b');
  assert.equal(store.snapshotAt(t2).liveSmokeAdd, '(a, b) => a + b + 1');
  assert.deepEqual(store.batches(1)[0].names.slice().sort(), ['liveSmokeAdd', 'liveSmokeExtra']);

  // 精确还原到 t1：新增的 liveSmokeExtra 被移除，liveSmokeAdd 回到 v1
  const snap1 = live.snapshotAt(t1);
  assert.equal(snap1.liveSmokeAdd, '(a: number, b: number) => a + b');
  assert.equal('liveSmokeExtra' in snap1, false);
  await live.restoreTo(t1);
  assert.equal(await live.call('liveSmokeAdd', 2, 3), 5);
  assert.equal(live.has('liveSmokeExtra'), false);
  // 还原本身也是一条新历史批次（note restore:<at>）
  const batchesAfterRestore = store.batches(1)[0];
  assert.ok(batchesAfterRestore.at > t2);
  assert.equal(batchesAfterRestore.note, `restore:${t1}`);
  // 还能还原回 t2
  await live.restoreTo(t2);
  assert.equal(await live.call('liveSmokeAdd', 2, 3), 6);
  assert.equal(live.get('liveSmokeExtra'), 'extra');

  // 重启（重新打开数据库）后当前定义一致
  const expected = live.snapshot();
  store.close();
  store = new DefsStore(dbPath);
  assert.deepEqual(store.latest(), expected);

  // main 的服务器分发通过 call('handle')：重定义 page 后同一 server 立即生效
  const app = await live.call('start', 0);
  try {
    assert.ok((await (await fetch(app.url + '/')).text()).includes('Agent Chat'));
    const orig = live.source('page');
    await live.define('page', '() => "<html>LIVE-V2</html>"');
    assert.equal(await (await fetch(app.url + '/')).text(), '<html>LIVE-V2</html>');
    await live.define('page', orig);
    assert.ok((await (await fetch(app.url + '/')).text()).includes('Agent Chat'));

    // 定义历史 / 快照 HTTP 接口
    const verJson = await (await fetch(app.url + '/api/defs/versions?limit=5')).json();
    assert.equal(verJson.ok, true);
    assert.ok(verJson.versions.length >= 2);
    assert.ok(verJson.versions[0].names.length >= 1);
    const snapJson = await (await fetch(app.url + `/api/defs/snapshot?at=${t1}`)).json();
    assert.equal(snapJson.ok, true);
    assert.ok(snapJson.names.includes('liveSmokeAdd'));
    assert.equal(snapJson.names.includes('liveSmokeExtra'), false);

    // HTTP 精确还原
    const restoredHttp = await (
      await fetch(app.url + '/api/defs/restore', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ at: t1 }),
      })
    ).json();
    assert.equal(restoredHttp.ok, true);
    assert.equal(await live.call('liveSmokeAdd', 2, 3), 5);
    assert.equal(live.has('liveSmokeExtra'), false);
    await live.restoreTo(t2);
    assert.equal(await live.call('liveSmokeAdd', 2, 3), 6);
  } finally {
    await live.call('stop');
  }

  const batches = live.batches(3);
  assert.equal(batches.length, 3);
  assert.ok(batches[0].at >= batches[1].at);

  console.log('system smoke ok');
} finally {
  store.close();
  await rm(tmpDir, { recursive: true, force: true });
}
