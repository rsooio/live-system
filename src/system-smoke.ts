import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LiveNamespace } from './live.ts';
import { DefStore } from './store.ts';

const workspaceRoot = fileURLToPath(new URL('../workspace/', import.meta.url));
const seedDefs = JSON.parse(await readFile(new URL('../seed/defs.json', import.meta.url), 'utf8'));
const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'live-system-'));
const dbPath = path.join(tmpDir, 'defs.db');
let store = new DefStore(dbPath);
store.seed(seedDefs, 'seed');

const state: Record<string, any> = {};
const host = { workspace: { root: workspaceRoot }, llm: {} };
(globalThis as any).state = state;
(globalThis as any).host = host;

const live = new LiveNamespace(
  { state, host },
  {
    onApply(snapshot, changes, meta) {
      store.applyChanges(changes, { order: Object.keys(snapshot), note: meta?.note });
    },
    history: (name, limit) => store.history(name, limit),
    batches: (limit) => store.batches(limit),
    snapshotAt: (at) => store.snapshotAt(at),
  },
);
try {
  const applied = await live.apply(store.load(), { persist: false });
  assert.ok(applied.includes('ask'));
  assert.ok(applied.includes('handle'));
  assert.ok(applied.includes('main'));
  assert.equal(
    live.get('tools').map((t: any) => t.function.name).join(','),
    'define,list_defs,read_def,def_history,restore_defs,run,web_search,web_fetch,view_image',
  );

  // 系统提示、页面、工具都来自命名空间定义
  assert.ok((await live.call('getSystemPrompt')).includes('SQLite'));
  assert.equal(live.call('DEFAULT_PORT'), 3456);
  await assert.rejects(() => live.call('complete'), /messages 必须是数组/);
  assert.ok((await live.call('page')).includes('Agent Chat'));

  // 初始 seed 是一个历史批次
  assert.equal(store.batches().at(-1)?.note, 'seed');
  const batches0 = store.batches(1);
  assert.equal(batches0[0].count, Object.keys(seedDefs).length);

  // define 工具 + 历史记录 + 更新时间
  const defined = await live.call(
    'invoke',
    'define',
    JSON.stringify({ defs: { liveSmokeAdd: '(a: number, b: number) => a + b' } }),
  );
  assert.equal(JSON.parse(defined).ok, true);
  assert.equal(await live.call('liveSmokeAdd', 2, 3), 5);
  assert.equal(
    await live.call('invoke', 'read_def', JSON.stringify({ name: 'liveSmokeAdd' })),
    '(a: number, b: number) => a + b',
  );
  const t1 = store.batches(1)[0].at;
  const hist1 = JSON.parse(await live.call('invoke', 'def_history', JSON.stringify({ name: 'liveSmokeAdd' })));
  assert.equal(hist1.versions.length, 1);
  assert.equal(hist1.versions[0].source, '(a: number, b: number) => a + b');
  assert.equal(hist1.versions[0].updated_at, t1);

  // 再改一次 + 新增一个定义：同一批共享同一个更新时间
  await live.call(
    'invoke',
    'define',
    JSON.stringify({
      defs: {
        liveSmokeAdd: '(a, b) => a + b + 1',
        liveSmokeExtra: '"extra"',
      },
    }),
  );
  const t2 = store.batches(1)[0].at;
  assert.ok(t2 > t1);
  assert.equal(await live.call('liveSmokeAdd', 2, 3), 6);
  assert.equal(live.get('liveSmokeExtra'), 'extra');
  const hist2 = JSON.parse(await live.call('invoke', 'def_history', JSON.stringify({ name: 'liveSmokeAdd' })));
  assert.deepEqual(hist2.versions.map((v: any) => v.updated_at), [t2, t1]);

  // 精确还原到 t1：新增的 liveSmokeExtra 被移除，liveSmokeAdd 回到 v1
  const snap1 = live.snapshotAt(t1);
  assert.equal(snap1.liveSmokeAdd, '(a: number, b: number) => a + b');
  assert.equal('liveSmokeExtra' in snap1, false);
  const restored = JSON.parse(await live.call('invoke', 'restore_defs', JSON.stringify({ at: t1 })));
  assert.equal(restored.ok, true);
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
  store = new DefStore(dbPath);
  assert.deepEqual(store.load(), expected);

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
    const histJson = await (await fetch(app.url + '/api/defs/history?name=liveSmokeAdd')).json();
    assert.equal(histJson.ok, true);
    assert.ok(histJson.versions.length >= 2);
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

  const batchesViaTool = JSON.parse(await live.call('invoke', 'def_history', JSON.stringify({ limit: 3 })));
  assert.equal(batchesViaTool.batches.length, 3);
  assert.ok(batchesViaTool.batches[0].at >= batchesViaTool.batches[1].at);

  console.log('system smoke ok');
} finally {
  store.close();
  await rm(tmpDir, { recursive: true, force: true });
}
