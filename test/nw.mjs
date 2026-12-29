import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectTarget, listTargets } from '../scripts/cdp.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findNw() {
  if (process.env.NWJS && existsSync(process.env.NWJS)) return process.env.NWJS;
  const base = path.join(root, 'node_modules', 'nw');
  if (!existsSync(base)) return null;
  for (const dir of (awaitDir(base)).sort().reverse()) {
    if (!dir.startsWith('nwjs')) continue;
    const candidate = path.join(base, dir, 'nw');
    if (existsSync(candidate)) return candidate;
  }
  return null;
}
function awaitDir(dir) {
  return requireReaddir(dir);
}
import { readdirSync } from 'node:fs';
function requireReaddir(dir) {
  return readdirSync(dir);
}

async function waitFor(fn, timeoutMs, label) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await sleep(100);
  }
  throw new Error(`timeout waiting for ${label}${last ? ': ' + last.message : ''}`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function startNw({ nwBin, dataDir, cdpPort, endpoint }) {
  const profile = path.join(dataDir, 'nw-profile');
  const child = spawn(
    'xvfb-run',
    ['-a', nwBin, '--no-sandbox', `--user-data-dir=${profile}`, `--remote-debugging-port=${cdpPort}`, '.'],
    {
      cwd: root,
      detached: true,
      env: {
        ...process.env,
        LIVE_DATA_DIR: dataDir,
        DEEPSEEK_API_KEY: '',
        DEEPSEEK_ENDPOINT: endpoint,
        NW_HIDE: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let output = '';
  child.stdout.on('data', (d) => (output += String(d)));
  child.stderr.on('data', (d) => (output += String(d)));
  return {
    child,
    getLog: () => output,
    async stop() {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        /* already exited */
      }
      await waitFor(() => child.exitCode !== null || child.signalCode !== null, 5000, 'nw exit').catch(() => {});
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* already exited */
      }
    },
  };
}

const mockServer = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    try {
      const payload = JSON.parse(body || '{}');
      const messages = Array.isArray(payload.messages) ? payload.messages : [];
      const lastUserIdx = messages.map((m) => m && m.role).lastIndexOf('user');
      const lastTurn = messages.slice(lastUserIdx + 1);
      const hasToolResult = lastTurn.some((m) => m && m.role === 'tool');
      const lastInput = String(messages[lastUserIdx]?.content || '');
      let message;
      if (lastInput.includes('计数器')) {
        if (!hasToolResult) {
          const code = `function CounterView() {
  const live = useLive();
  const count = Number(live.counter || 0);
  return (
    <div class="flex min-h-screen items-center justify-center gap-6 bg-emerald-50 text-slate-900">
      <div id="count" class="text-6xl font-bold">{count}</div>
      <button id="inc" class="rounded-xl bg-slate-900 px-4 py-2 text-white" onClick={() => updateLive(() => { live.counter = count + 1; })}>+1</button>
    </div>
  );
}
var counterApp = defineApp({ name: 'counter', title: '计数器', component: CounterView });
({ url: appUrl('counter'), count: Number(state.counter || 0) })`;
          message = {
            role: 'assistant',
            content: '',
            tool_calls: [
              { id: 'call_1', type: 'function', function: { name: 'eval', arguments: JSON.stringify({ code }) } },
            ],
          };
        } else {
          message = { role: 'assistant', content: '计数器已完成：live://apps/counter' };
        }
      } else if (lastInput.includes('慢速测试')) {
        message = { role: 'assistant', content: '慢速完成' };
      } else {
        message = { role: 'assistant', content: '你好，我是 mock' };
      }
      const reply = () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message }] }));
      };
      if (lastInput.includes('慢速测试')) setTimeout(reply, 700);
      else reply();
    } catch (error) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: String(error) } }));
    }
  });
});

const nwBin = findNw();
if (!nwBin) {
  console.error('NW.js binary not found; run npm install');
  process.exit(1);
}
await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
const endpoint = `http://127.0.0.1:${mockServer.address().port}/chat/completions`;
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'live-nw-'));

let nw = null;
let chat = null;
let background = null;
const connections = [];

async function connectPageBy(selector) {
  const target = await waitFor(
    async () => (await listTargets(cdpPort)).find(selector),
    15000,
    'CDP target',
  );
  const conn = await connectTarget(cdpPort, target.id);
  connections.push(conn);
  return conn;
}

async function pageWith(selector, timeout = 15000) {
  await waitFor(async () => {
    const pages = (await listTargets(cdpPort)).filter((t) => t.type === 'page');
    for (const target of pages) {
      // 逐页连接检查 DOM
      const conn = await connectTarget(cdpPort, target.id);
      try {
        const hit = await conn.evaluate(`!!document.querySelector(${JSON.stringify(selector)})`);
        if (hit) {
          connections.push(conn);
          return conn;
        }
      } catch {
        /* retry */
      }
      conn.close();
    }
    return null;
  }, timeout, `page with ${selector}`);
  const pages = (await listTargets(cdpPort)).filter((t) => t.type === 'page');
  for (const target of pages) {
    const conn = await connectTarget(cdpPort, target.id);
    try {
      if (await conn.evaluate(`!!document.querySelector(${JSON.stringify(selector)})`)) {
        connections.push(conn);
        return conn;
      }
    } catch {
      /* ignore */
    }
    conn.close();
  }
  throw new Error('page not found: ' + selector);
}

let cdpPort = await freePort();
try {
  nw = startNw({ nwBin, dataDir, cdpPort, endpoint });
  chat = await connectPageBy((t) => t.type === 'page');
  background = await connectPageBy((t) => t.type === 'background_page');

  await waitFor(() => chat.evaluate(`!!document.querySelector('#input')`), 15000, 'home rendered');
  await waitFor(() => chat.evaluate(`document.body.innerText.includes('添加多对话功能')`), 5000, 'starters');
  assert.equal(await chat.evaluate(`document.querySelector('#input').placeholder`), '例如：做一个番茄钟计时器');
  assert.equal(await chat.evaluate(`getComputedStyle(document.querySelector('#root > div')).backgroundColor`), 'rgb(250, 250, 250)');

  // 点击预设 prompt 填入输入框
  await chat.evaluate(`[...document.querySelectorAll('button')].find((b) => b.innerText.includes('添加多对话功能')).click(); true`);
  await waitFor(() => chat.evaluate(`document.querySelector('#input').value.includes('多对话功能')`), 5000, 'prompt filled');
  console.log('home + preset ok');

  // API Key 面板：未配置时填写并保存到数据目录
  await waitFor(() => chat.evaluate(`!!document.querySelector('#api-key')`), 5000, 'api key panel');
  await chat.evaluate(`(() => {
    const el = document.querySelector('#api-key');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'sk-test-nw');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await waitFor(() => chat.evaluate(`document.querySelector('#save-key')?.disabled === false`), 5000, 'save key enabled');
  await chat.evaluate(`document.querySelector('#save-key').click(); true`);
  await waitFor(() => chat.evaluate(`document.querySelector('#api-key') === null`), 5000, 'api key saved');
  assert.equal(readFileSync(path.join(dataDir, 'api-key.txt'), 'utf8'), 'sk-test-nw');
  console.log('api key panel ok');

  // 发送普通聊天消息
  await chat.evaluate(`(() => {
    const el = document.querySelector('#input');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, '你好');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await waitFor(() => chat.evaluate(`document.querySelector('#send')?.disabled === false`), 5000, 'send enabled');
  await chat.evaluate(`document.querySelector('#send').click(); true`);
  await waitFor(() => chat.evaluate(`document.body.innerText.includes('你好，我是 mock')`), 10000, 'assistant reply');
  await waitFor(() => chat.evaluate(`document.querySelector('#input')?.disabled === false`), 5000, 'idle after reply');
  console.log('chat send ok');

  // 集中式 store：慢请求进行中重定义 ChatApp 会重新挂载组件，状态不能丢失
  await chat.evaluate(`(() => {
    const el = document.querySelector('#input');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, '慢速测试');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await waitFor(() => chat.evaluate(`document.querySelector('#send')?.disabled === false`), 5000, 'slow send enabled');
  await chat.evaluate(`document.querySelector('#send').click(); true`);
  await waitFor(() => background.evaluate(`liveStore.session.busy === true`), 5000, 'slow busy');
  await waitFor(() => chat.evaluate(`document.body.innerText.includes('正在')`), 3000, 'busy status shown');
  const altChatCode = `function ChatApp() {
  const session = useSession();
  const items = Array.isArray(session.items) ? session.items : [];
  const last = items[items.length - 1];
  return (
    <div data-testid="alt-chat" class="p-4 text-slate-900">
      <div id="alt-busy">{session.busy ? 'busy' : 'idle'}</div>
      <div id="alt-count">{String(items.length)}</div>
      <div id="alt-last">{String(last && last.text ? last.text : '')}</div>
    </div>
  );
}`;
  await background.evaluate(`globalThis.__savedChatSource = __kernel.definitionSource('ChatApp'); evalTool(${JSON.stringify({ code: altChatCode })}).then((r) => r.slice(0, 60))`);
  await waitFor(
    () => chat.evaluate(`document.querySelector('#alt-busy')?.textContent === 'busy' && document.querySelector('#alt-last')?.textContent?.includes('慢速测试') === true`),
    5000,
    'alt ChatApp mounted with preserved busy/messages',
  );
  await waitFor(
    () => chat.evaluate(`document.querySelector('#alt-busy')?.textContent === 'idle' && document.querySelector('#alt-last')?.textContent?.includes('慢速完成') === true`),
    10000,
    'alt ChatApp receives streamed reply',
  );
  const storeDebug = JSON.parse(await background.evaluate(`JSON.stringify({ stats: liveStore.stats(), log: liveStore.log().slice(-12).map((x) => x.name), hasState: !!liveStore.inspect().state })`));
  assert.ok(storeDebug.log.includes('chat/send'), 'action log should include chat/send');
  assert.ok(storeDebug.log.includes('chat/stream'), 'action log should include chat/stream');
  assert.ok(storeDebug.stats.actions > 0);
  console.log('central store + remount during ask ok');

  // 恢复原 ChatApp，store 中的消息应完整保留
  await background.evaluate(`evalTool({ code: globalThis.__savedChatSource }).then((r) => r.slice(0, 60))`);
  await waitFor(
    () => chat.evaluate(`!!document.querySelector('#input') && document.body.innerText.includes('慢速完成') && document.body.innerText.includes('你好，我是 mock')`),
    8000,
    'restored ChatApp with store state',
  );
  console.log('hot restore ChatApp keeps state ok');

  // 通过 agent eval 创建共享状态应用
  await chat.evaluate(`(() => {
    const el = document.querySelector('#input');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, '请创建一个计数器应用');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await waitFor(() => chat.evaluate(`document.querySelector('#send')?.disabled === false`), 5000, 'send2 enabled');
  await chat.evaluate(`document.querySelector('#send').click(); true`);
  await waitFor(() => chat.evaluate(`document.body.innerText.includes('计数器已完成')`), 15000, 'app created reply');
  await waitFor(() => chat.evaluate(`!!document.querySelector('a[href="live://apps/counter"]')`), 5000, 'app link rendered');
  console.log('agent eval + app link ok');

  // 点击聊天里的 live:// 链接打开应用窗口
  const beforePages = (await listTargets(cdpPort)).filter((t) => t.type === 'page').map((t) => t.id);
  await chat.evaluate(`document.querySelector('a[href="live://apps/counter"]').click(); true`);
  const appConn = await waitFor(async () => {
    const pages = (await listTargets(cdpPort)).filter((t) => t.type === 'page' && !beforePages.includes(t.id));
    for (const target of pages) {
      const conn = await connectTarget(cdpPort, target.id);
      try {
        if (await conn.evaluate(`!!document.querySelector('#inc')`)) {
          connections.push(conn);
          return conn;
        }
      } catch {
        /* retry */
      }
      conn.close();
    }
    return null;
  }, 10000, 'counter window');
  await waitFor(() => appConn.evaluate(`document.querySelector('#count')?.textContent === '0'`), 5000, 'counter initial');
  assert.equal(await appConn.evaluate(`document.querySelector('#root > div').className.includes('bg-emerald-50')`), true);
  assert.equal(await background.evaluate(`Number(state.counter || 0)`), 0);

  // 点击应用按钮 -> 共享 state 更新
  await appConn.evaluate(`document.querySelector('#inc').click(); true`);
  await waitFor(() => appConn.evaluate(`document.querySelector('#count')?.textContent === '1'`), 5000, 'counter 1');
  assert.equal(await background.evaluate(`Number(state.counter || 0)`), 1);
  console.log('app window + shared state ok');

  // 打开第二个应用窗口，状态实时同步
  await background.evaluate(`openApp('counter', { newWindow: true })`);
  const app2Conn = await waitFor(async () => {
    const pages = (await listTargets(cdpPort)).filter((t) => t.type === 'page');
    const appPages = pages.filter((t) => t.id !== chat.target.id);
    for (const target of appPages) {
      const conn = await connectTarget(cdpPort, target.id);
      try {
        const text = await conn.evaluate(`document.querySelector('#count')?.textContent`);
        if (text === '1') {
          connections.push(conn);
          return conn;
        }
      } catch {
        /* retry */
      }
      conn.close();
    }
    return null;
  }, 10000, 'second counter window');
  await app2Conn.evaluate(`document.querySelector('#inc').click(); true`);
  await waitFor(
    async () =>
      (await appConn.evaluate(`document.querySelector('#count')?.textContent`)) === '2' &&
      (await app2Conn.evaluate(`document.querySelector('#count')?.textContent`)) === '2',
    5000,
    'both windows synced',
  );
  assert.equal(await background.evaluate(`Number(state.counter || 0)`), 2);
  console.log('multi-window shared state sync ok');

  // 热更新组件 + 新样式
  const newCode = `function CounterView() {
  const live = useLive();
  const count = Number(live.counter || 0);
  return (
    <div class="flex min-h-screen items-center justify-center gap-6 bg-sky-100 text-slate-900">
      <div id="count" class="text-6xl font-bold">计数 {count}</div>
      <button id="inc" class="rounded-xl bg-slate-900 px-4 py-2 text-white" onClick={() => updateLive(() => { live.counter = count + 1; })}>加一</button>
    </div>
  );
}`;
  await background.evaluate(`evalTool(${JSON.stringify({ code: newCode })}).then((r) => r.slice(0, 80))`);
  await waitFor(
    async () =>
      (await appConn.evaluate(`document.querySelector('#count')?.textContent`)) === '计数 2' &&
      (await app2Conn.evaluate(`document.querySelector('#count')?.textContent`)) === '计数 2',
    8000,
    'hot reload component',
  );
  assert.equal(await appConn.evaluate(`document.querySelector('#root > div').className.includes('bg-sky-100')`), true);
  console.log('hot reload + live styles ok');

  // React Refresh：重定义同名组件保留组件内部 useState 状态
  const refreshViewCode = `function RefreshView() {
  const [n, setN] = useState(0);
  return (
    <div class="flex flex-col gap-2 bg-white p-4 text-slate-900">
      <div id="refresh-value">v1</div>
      <div id="refresh-local">{String(n)}</div>
      <button id="refresh-inc" onClick={() => setN(n + 1)}>+</button>
    </div>
  );
}`;
  await background.evaluate(`evalTool(${JSON.stringify({ code: refreshViewCode + `\nvar refreshApp = defineApp({ name: 'refresh', title: '刷新测试', component: RefreshView });\n'created'` })}).then((r) => r.slice(0, 80))`);
  const beforeRefreshPages = (await listTargets(cdpPort)).filter((t) => t.type === 'page').map((t) => t.id);
  await background.evaluate(`openApp('refresh')`);
  const refreshConn = await waitFor(async () => {
    const pages = (await listTargets(cdpPort)).filter((t) => t.type === 'page' && !beforeRefreshPages.includes(t.id));
    for (const target of pages) {
      const conn = await connectTarget(cdpPort, target.id);
      try {
        if (await conn.evaluate(`!!document.querySelector('#refresh-value')`)) {
          connections.push(conn);
          return conn;
        }
      } catch {
        /* retry */
      }
      conn.close();
    }
    return null;
  }, 10000, 'refresh app window');
  await refreshConn.evaluate(`document.querySelector('#refresh-inc').click(); true`);
  await waitFor(() => refreshConn.evaluate(`document.querySelector('#refresh-local')?.textContent === '1'`), 5000, 'refresh local state 1');
  await refreshConn.evaluate(`document.querySelector('#refresh-inc').click(); true`);
  await waitFor(() => refreshConn.evaluate(`document.querySelector('#refresh-local')?.textContent === '2'`), 5000, 'refresh local state 2');
  const refreshViewCode2 = refreshViewCode.replace('>v1<', '>v2<');
  await background.evaluate(`evalTool(${JSON.stringify({ code: refreshViewCode2 })}).then((r) => r.slice(0, 80))`);
  await waitFor(
    async () =>
      (await refreshConn.evaluate(`document.querySelector('#refresh-value')?.textContent`)) === 'v2' &&
      (await refreshConn.evaluate(`document.querySelector('#refresh-local')?.textContent`)) === '2',
    8000,
    'React Refresh preserves component state',
  );
  console.log('react refresh preserves component state ok');

  // 聊天 Markdown 渲染：标题、列表、代码块、表格、链接
  const markdownText = [
    '## 标题',
    '',
    '- 第一项',
    '- **第二项**',
    '',
    '1. 步骤一',
    '2. 步骤二',
    '',
    '```js',
    'const x = 1',
    '```',
    '',
    '| 名称 | 值 |',
    '|---|---|',
    '| A | 1 |',
    '',
    '[live://apps/counter](live://apps/counter)',
  ].join('\n');
  await background.evaluate(`liveStore.updateSession((ss) => { ss.items = [...ss.items, { kind: 'assistant', text: ${JSON.stringify(markdownText)} }]; })`);
  await waitFor(
    () => chat.evaluate(`!!document.querySelector('.msg.assistant h2') && !!document.querySelector('.msg.assistant ul li') && !!document.querySelector('.msg.assistant ol li') && !!document.querySelector('.msg.assistant pre code') && !!document.querySelector('.msg.assistant table td') && !!document.querySelector('.msg.assistant a[href="live://apps/counter"]')`),
    5000,
    'markdown rendered',
  );
  const markdownInfo = JSON.parse(
    await chat.evaluate(`JSON.stringify({
      h2: document.querySelector('.msg.assistant h2')?.textContent,
      ul: document.querySelectorAll('.msg.assistant ul li').length,
      ol: document.querySelectorAll('.msg.assistant ol li').length,
      code: document.querySelector('.msg.assistant pre code')?.textContent,
      cells: document.querySelectorAll('.msg.assistant table td').length,
      strong: document.querySelector('.msg.assistant strong')?.textContent
    })`),
  );
  assert.equal(markdownInfo.h2, '标题');
  assert.equal(markdownInfo.ul, 2);
  assert.equal(markdownInfo.ol, 2);
  assert.equal(markdownInfo.code, 'const x = 1');
  assert.equal(markdownInfo.cells, 2);
  assert.equal(markdownInfo.strong, '第二项');
  console.log('chat markdown ok');

  // 重启：默认无记忆（对话清空），但应用定义和 state 持久化
  for (const conn of connections.splice(0)) conn.close();
  await nw.stop();
  cdpPort = await freePort();
  nw = startNw({ nwBin, dataDir, cdpPort, endpoint });
  chat = await connectPageBy((t) => t.type === 'page');
  await waitFor(() => chat.evaluate(`!!document.querySelector('#input')`), 15000, 'home after restart');
  await waitFor(() => chat.evaluate(`document.body.innerText.includes('添加多对话功能')`), 5000, 'starters after restart');
  assert.equal(await chat.evaluate(`document.querySelectorAll('.msg').length`), 0);
  assert.equal(await chat.evaluate(`document.querySelector('#api-key') === null`), true);
  background = await connectPageBy((t) => t.type === 'background_page');
  await waitFor(() => background.evaluate(`typeof openApp === 'function'`), 5000, 'runtime restored');
  assert.equal(await background.evaluate(`liveStore.session.status === ''`), true);
  const beforeRestartPages = (await listTargets(cdpPort)).filter((t) => t.type === 'page').map((t) => t.id);
  await background.evaluate(`openApp('counter')`);
  const restoredApp = await waitFor(async () => {
    const pages = (await listTargets(cdpPort)).filter((t) => t.type === 'page' && !beforeRestartPages.includes(t.id));
    for (const target of pages) {
      const conn = await connectTarget(cdpPort, target.id);
      try {
        if (await conn.evaluate(`document.querySelector('#count')?.textContent === '计数 2'`)) {
          connections.push(conn);
          return conn;
        }
      } catch {
        /* retry */
      }
      conn.close();
    }
    return null;
  }, 10000, 'restored app state');
  assert.equal(await restoredApp.evaluate(`document.querySelector('#root > div').className.includes('bg-sky-100')`), true);
  console.log('restart persistence + no memory ok');
  console.log('nw ok');
} finally {
  for (const conn of connections) {
    try {
      conn.close();
    } catch {
      /* ignore */
    }
  }
  if (nw) await nw.stop();
  mockServer.close();
  rmSync(dataDir, { recursive: true, force: true });
}
