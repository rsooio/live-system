import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const runtimeEntry = path.join(root, 'src', 'main.ts');
const tempDir = mkdtempSync(path.join(os.tmpdir(), 'live-web-'));

let llmCalls = 0;
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    try {
      const payload = JSON.parse(body || '{}');
      const messages = Array.isArray(payload.messages) ? payload.messages : [];
      llmCalls++;
      const lastUserIdx = messages.map((m: any) => m && m.role).lastIndexOf('user');
      const lastTurn = messages.slice(lastUserIdx + 1);
      const hasToolResult = lastTurn.some((m: any) => m && m.role === 'tool');
      const lastInput = String(messages[lastUserIdx]?.content || '');
      let code = `function WebCounterView() {
  const [n, setN] = useState(0);
  return (
    <div class="p-4">
      <button id="inc" class="rounded bg-blue-600 px-3 py-2 text-white" onClick={() => setN(n + 1)}>+{n}</button>
    </div>
  );
}
var webCounterApp = defineApp({
  name: 'web-counter',
  title: 'Web Counter',
  component: WebCounterView,
  routes: (app) => {
    app.get('/api/state', (c) => c.json({ value: Number(state.webValue ?? 0) }));
    app.post('/api/state', async (c) => {
      const body = await c.req.json().catch(() => ({}));
      state.webValue = Number(body?.value ?? 0);
      return c.json({ value: state.webValue });
    });
  },
});
({ url: appUrl('web-counter'), status: (await fetch(appUrl('web-counter'))).status })`;
      if (lastInput.includes('删除')) {
        code = "var removed = removeDefs(['webCounterApp', 'WebCounterView']); removed";
      } else if (lastInput.includes('second')) {
        code = `function SecondView() {
  return <p id="second" class="p-2 text-emerald-400">second</p>;
}
var secondApp = defineApp({ name: 'second', title: 'Second', component: SecondView, routes: (app) => { app.get('/api/state', (c) => c.json({ value: Number(state.webValue ?? 0) })); } });
appUrl('second')`;
      }
      const message = !hasToolResult
        ? {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'call_web_1',
                type: 'function',
                function: { name: 'eval', arguments: JSON.stringify({ code }) },
              },
            ],
          }
        : {
            role: 'assistant',
            content: lastInput.includes('删除')
              ? 'web counter deleted'
              : lastInput.includes('second')
                ? 'second created'
                : 'web counter created',
          };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message }] }));
    } catch (error) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: String(error) } }));
    }
  });
});

await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
const address = server.address();
const endpoint = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/chat/completions`;

interface RuntimeHandle {
  child: ReturnType<typeof fork>;
  ready: Promise<{ url: string }>;
  close: () => Promise<void>;
}

function spawnRuntime(): RuntimeHandle {
  const child = fork(runtimeEntry, [], {
    cwd: tempDir,
    execArgv: ['--disable-warning=ExperimentalWarning'],
    env: {
      ...process.env,
      LIVE_DATA_DIR: tempDir,
      LIVE_PORT: '0',
      LIVE_IPC: '1',
      DEEPSEEK_ENDPOINT: endpoint,
      DEEPSEEK_API_KEY: '',
      DEEPSEEK_MODEL: 'mock-model',
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const ready = new Promise<{ url: string }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('runtime ready timeout')), 20_000);
    child.on('message', (msg: any) => {
      if (msg && msg.type === 'ready') {
        clearTimeout(timer);
        resolve({ url: String(msg.url || '') });
      }
    });
    child.on('error', (error) => reject(error));
    child.on('exit', (code) => reject(new Error(`runtime exited ${code}`)));
  });
  return {
    child,
    ready,
    async close() {
      if (child.exitCode === null) {
        child.kill('SIGTERM');
        await new Promise<void>((resolve) => {
          child.once('exit', () => resolve());
          setTimeout(resolve, 2000);
        });
      }
    },
  };
}

async function postChat(baseUrl: string, input: string): Promise<string> {
  const res = await fetch(baseUrl + '/__live/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ input }),
  });
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.ok(text.includes('"type":"result"'), 'stream should contain result');
  return text;
}

try {
  // 1. 从 seed 启动：聊天界面、共享 Hono app、JSX 客户端组件、UnoCSS 全部由运行时提供
  const runtime = spawnRuntime();
  const { url } = await runtime.ready;
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(llmCalls, 0);

  const ui = await fetch(url + '/');
  assert.equal(ui.status, 200);
  const uiHtml = await ui.text();
  assert.ok(uiHtml.includes('/__live/uno.css'));
  assert.ok(uiHtml.includes('/__live/client/chat.js'));

  const chatJs = await (await fetch(url + '/__live/client/chat.js')).text();
  assert.ok(chatJs.includes('/__live/vendor/hono/jsx/dom/index.js'));
  assert.ok(chatJs.includes('function ChatApp'));

  assert.ok(chatJs.includes('添加多对话功能'));
  assert.ok(chatJs.includes('做一个扫雷游戏'));
  assert.ok(chatJs.includes('placeholder'));
  assert.ok(chatJs.includes('i-lucide-messages-square'));

  const css = await (await fetch(url + '/__live/uno.css')).text();
  assert.ok(css.includes('h-screen'));
  assert.ok(css.includes('bg-neutral-50'));

  const vendor = await fetch(url + '/__live/vendor/hono/jsx/dom/index.js');
  assert.equal(vendor.status, 200);
  assert.match(vendor.headers.get('content-type') || '', /javascript/);

  // 未配置 API Key 时首页可填写并保存到数据目录
  assert.deepEqual(await (await fetch(url + '/__live/api/config')).json(), { hasKey: false });
  const savedKey = await fetch(url + '/__live/api/config', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ apiKey: 'sk-test-saved' }),
  });
  assert.equal(savedKey.status, 200);
  assert.deepEqual(await savedKey.json(), { hasKey: true });
  assert.equal(readFileSync(path.join(tempDir, 'api-key.txt'), 'utf8'), 'sk-test-saved');
  assert.deepEqual(await (await fetch(url + '/__live/api/config')).json(), { hasKey: true });

  const stream = await postChat(url, '创建 web-counter');
  assert.ok(stream.includes('"type":"tool_call"'));
  assert.ok(stream.includes('web counter created'));
  assert.equal(llmCalls, 2);

  const appHtml = await fetch(url + '/apps/web-counter/');
  assert.equal(appHtml.status, 200);
  const appHtmlText = await appHtml.text();
  assert.ok(appHtmlText.includes('/__live/client/web-counter.js'));

  const clientJs = await (await fetch(url + '/__live/client/web-counter.js')).text();
  assert.ok(clientJs.includes('function WebCounterView'));
  assert.ok(clientJs.includes('useState'));
  assert.ok(!clientJs.includes('useState<number>'));

  const css2 = await (await fetch(url + '/__live/uno.css')).text();
  assert.ok(css2.includes('bg-blue-600'));

  assert.equal((await fetch(url + '/apps')).status, 404);

  const post = await fetch(url + '/apps/web-counter/api/state', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ value: 9 }),
  });
  assert.deepEqual(await post.json(), { value: 9 });
  assert.deepEqual(await (await fetch(url + '/apps/web-counter/api/state')).json(), { value: 9 });

  // 多应用共享一个端口；删除其中一个不影响其他应用
  await postChat(url, '创建 second');
  assert.equal((await fetch(url + '/apps/second/')).status, 200);
  assert.ok((await (await fetch(url + '/__live/client/second.js')).text()).includes('function SecondView'));
  await postChat(url, '删除 web-counter');
  assert.equal((await fetch(url + '/apps/web-counter/')).status, 404);
  assert.equal((await fetch(url + '/apps/second/')).status, 200);
  assert.equal(llmCalls, 6);

  await runtime.close();

  // 2. 重启恢复：应用定义、state、聊天历史自动恢复；删除脚本重放不影响其他应用
  const runtime2 = spawnRuntime();
  const ready2 = await runtime2.ready;
  assert.equal(llmCalls, 6, '重启后不再调用 LLM');
  assert.deepEqual(await (await fetch(ready2.url + '/__live/api/config')).json(), { hasKey: true });
  assert.equal((await fetch(ready2.url + '/apps/web-counter/')).status, 404);
  assert.equal((await fetch(ready2.url + '/apps/second/')).status, 200);
  const clientJs2 = await (await fetch(ready2.url + '/__live/client/second.js')).text();
  assert.ok(clientJs2.includes('function SecondView'));
  assert.deepEqual(await (await fetch(ready2.url + '/apps/second/api/state')).json(), { value: 9 });
  const history = (await (await fetch(ready2.url + '/__live/api/history')).json()) as any[];
  assert.deepEqual(history, [], '关闭后默认无对话记忆');
  await runtime2.close();

  console.log('web ok');
} finally {
  server.close();
  rmSync(tempDir, { recursive: true, force: true });
}
