import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { LiveNamespace } from './live.ts';

const workspaceRoot = fileURLToPath(new URL('../workspace/', import.meta.url));
const defs = JSON.parse(await readFile(new URL('../workspace/defs.json', import.meta.url), 'utf8'));
const state: Record<string, any> = {};
const host = { workspace: { root: workspaceRoot }, llm: {} };
(globalThis as any).state = state;
(globalThis as any).host = host;

const live = new LiveNamespace({ state, host });
const applied = await live.apply(defs);
assert.ok(applied.includes('ask'));
assert.ok(applied.includes('handle'));
assert.ok(applied.includes('main'));
assert.equal(typeof live.get('tools'), 'object');
assert.equal(live.get('tools').map((t: any) => t.function.name).join(','), 'define,list_defs,read_def,run,web_search,web_fetch,view_image');

// 系统提示、页面、工具都来自命名空间定义
assert.ok((await live.call('getSystemPrompt')).includes('只有一个命名空间'));
assert.ok((await live.call('page')).includes('Agent Chat'));

// define / list_defs / read_def 工具
const defined = await live.call('invoke', 'define', JSON.stringify({ defs: { liveSmokeAdd: '(a: number, b: number) => a + b' } }));
assert.equal(JSON.parse(defined).ok, true);
assert.equal(await live.call('liveSmokeAdd', 2, 3), 5);
assert.equal(await live.call('invoke', 'read_def', JSON.stringify({ name: 'liveSmokeAdd' })), '(a: number, b: number) => a + b');
assert.ok((await live.call('invoke', 'list_defs', '{}')).includes('liveSmokeAdd'));

// main 的服务器分发通过 call('handle')：重定义 page 后同一 server 立即生效
const app = await live.call('start', 0);
try {
  assert.ok((await (await fetch(app.url + '/')).text()).includes('Agent Chat'));
  const orig = live.source('page');
  await live.define('page', '() => "<html>LIVE-V2</html>"');
  assert.equal(await (await fetch(app.url + '/')).text(), '<html>LIVE-V2</html>');
  await live.define('page', orig);
  assert.ok((await (await fetch(app.url + '/')).text()).includes('Agent Chat'));
} finally {
  await live.call('stop');
}

console.log('system smoke ok');
