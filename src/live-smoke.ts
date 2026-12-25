import assert from 'node:assert/strict';
import { LiveNamespace } from './live.ts';

const state: Record<string, any> = {};
const live = new LiveNamespace({ state });
const log = (step: string, detail = '') => console.log(`✓ ${step}${detail ? ' — ' + detail : ''}`);

// 1. 直接给名字 + 表达式；变量/函数存在同一个命名空间里，支持 TS 类型擦除
await live.apply({
  x: '1',
  inc: '(n) => n + x',
  describe: '(n: number) => `x=${x}, inc=${inc(n)}`',
});
assert.equal(live.get('x'), 1);
assert.equal(live.call('x'), 1);           // 非函数且无参数：直接返回值
assert.equal(typeof live.get('inc'), 'function');
assert.deepEqual(live.names().sort(), ['describe', 'inc', 'x']);
assert.equal(await live.call('inc', 1), 2);
assert.equal(await live.call('describe', 1), 'x=1, inc=2');
log('define 名字 + 表达式', await live.call('describe', 1));

// 2. 只改 x，整体重建后 inc / describe 自动指向新定义（不用改依赖者、不用 reload）
await live.define('x', '10');
assert.equal(await live.call('inc', 1), 11);
assert.equal(await live.call('describe', 1), 'x=10, inc=11');
log('重定义变量 x', await live.call('describe', 1));

// 3. 改函数 inc，依赖它的 describe 自动看到新实现
await live.define('inc', '(n) => n * 10');
assert.equal(await live.call('describe', 2), 'x=10, inc=20');
log('重定义函数 inc', await live.call('describe', 2));

// 4. 批量 apply 原子性：编译失败/求值失败，整批都不生效
await assert.rejects(() => live.apply({ x: '99', broken: '() => {' }));
assert.equal(live.get('x'), 10);
assert.equal(live.has('broken'), false);
await assert.rejects(() => live.apply({ x: '1', boom: '(() => { throw new Error("boom"); })()' }));
assert.equal(live.get('x'), 10);
assert.equal(live.has('boom'), false);
log('原子 apply：失败整批回滚');

// 5. 同一命名空间内互递归（名声明在同一个词法作用域里）
await live.apply({
  even: '(n) => n === 0 ? true : odd(n - 1)',
  odd: '(n) => n === 0 ? false : even(n - 1)',
});
assert.equal(await live.call('even', 10), true);
assert.equal(await live.call('odd', 7), true);
assert.equal(await live.call('even', 7), false);
log('互递归定义');

// 6. 变量可被函数修改，getter 始终读到当前词法绑定
await live.apply({ n: '0', bump: '() => ++n' });
await live.call('bump');
await live.call('bump');
assert.equal(live.get('n'), 2);
await live.define('tag', '"t"');
assert.equal(live.get('n'), 0); // 整体重建会重新求值定义；跨 apply 状态放 state
state.kept = 'persisted';
await live.define('tag', '"t2"');
assert.equal(state.kept, 'persisted');
log('变量可修改；跨 apply 状态放 state');

// 7. main 作为启动函数 + HTTP 服务热改：server 不重启，请求通过 call 分发到最新定义
await live.apply({
  http: 'await import("node:http")',
  message: '"hello"',
  respond: '(res) => { res.writeHead(200, { "content-type": "text/plain" }); res.end(message); }',
  handler: '(req, res) => respond(res)',
  main: `async () => {
    if (state.server?.listening) return state.url;
    const server = http.createServer((req, res) => call('handler', req, res));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    state.server = server;
    state.url = 'http://127.0.0.1:' + server.address().port;
    return state.url;
  }`,
});

const url = await live.start();
try {
  assert.equal(await (await fetch(url)).text(), 'hello');
  log('main() 启动 HTTP 服务', url);

  await live.define('message', '"hi"');
  assert.equal(await (await fetch(url)).text(), 'hi');

  await live.define(
    'respond',
    '(res) => { res.writeHead(200); res.end("[" + message + "]"); }',
  );
  assert.equal(await (await fetch(url)).text(), '[hi]');

  // main 再次调用：复用同一个 server
  assert.equal(await live.start(), url);
  assert.equal(await (await fetch(url)).text(), '[hi]');
  log('重定义后下一次请求立即生效，server 未重启');
} finally {
  await new Promise<void>((resolve) => state.server.close(() => resolve()));
  delete state.server;
  delete state.url;
}

// 未 await 的异步失败调用不应触发 unhandledRejection 带崩进程；await 时仍能收到错误
await live.define('rejectLater', 'async () => { throw new Error("boom"); }');
live.call('rejectLater');
await new Promise((r) => setTimeout(r, 10));
await assert.rejects(() => live.call('rejectLater'), /boom/);

// 8. 未定义名字保持 ReferenceError
await live.define('typoCheck', '() => noSuchName + 1');
await assert.rejects(() => live.call('typoCheck'), /noSuchName is not defined/);

// 9. 保留名字（helpers）不能被定义覆盖
await assert.rejects(() => live.define('state', '1'), /保留名字/);
await assert.rejects(() => live.define('call', '1'), /保留名字/);

// 10. snapshot 保存每个定义的表达式
const snap = live.snapshot();
assert.equal(snap.x, '10');
assert.equal(snap.main.includes('http.createServer'), true);
log('snapshot 导出定义', Object.keys(snap).sort().join(', '));

// 11. 持久作用域：只重定义已有名字时，未变函数闭包与顶层可变值保留；新增名字才整体重建
await live.apply({
  p: '1',
  pfn: '(n) => n + p',
  counter: '0',
  bumpCounter: '() => ++counter',
});
await live.call('bumpCounter');
await live.call('bumpCounter');
assert.equal(live.get('counter'), 2);
await live.define('p', '5');
assert.equal(await live.call('pfn', 1), 6); // pfn 闭包未重建，直接看到新 p
assert.equal(live.get('counter'), 2); // 无关定义变更不重置顶层变量
await assert.rejects(() =>
  live.apply({ p: '7', pfn: '(() => { throw new Error("boom"); })()' }),
);
assert.equal(live.get('p'), 5); // 部分更新失败时回滚
assert.equal(await live.call('pfn', 1), 6);
await live.define('pExtra', '"extra"'); // 新增名字 -> 重建全部定义
assert.equal(live.get('counter'), 0);
log('持久作用域：已有名字局部重定义，闭包/变量保留');

console.log('live smoke ok');
