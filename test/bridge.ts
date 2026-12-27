import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeValue } from '../src/kernel.ts';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const runtimeEntry = path.join(root, 'src', 'main.ts');
const tempDir = mkdtempSync(path.join(os.tmpdir(), 'live-bridge-'));
const imagePath = path.join(tempDir, 'image.json');

let llmCalls = 0;
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    try {
      const payload = JSON.parse(body);
      const messages = Array.isArray(payload.messages) ? payload.messages : [];
      llmCalls++;
      const hasToolResult = messages.some((m: any) => m && m.role === 'tool');
      let message;
      if (!hasToolResult) {
        message = {
          role: 'assistant',
          content: '',
          tool_calls: [
            {
              id: 'call_bridge_1',
              type: 'function',
              function: {
                name: 'eval',
                arguments: JSON.stringify({
                  code: 'var bridgeAnswer = 20 + 22; state.bridge = bridgeAnswer; bridgeAnswer',
                }),
              },
            },
          ],
        };
      } else {
        message = { role: 'assistant', content: 'bridge done: 42' };
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
    } catch (error) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: String(error) } }));
    }
  });
});

await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
const address = server.address();
const endpoint = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/chat/completions`;

interface ChildHandle {
  child: ReturnType<typeof fork>;
  ready: Promise<void>;
  request: (payload: Record<string, unknown>) => Promise<any>;
  events: any[];
  close: () => Promise<void>;
}

function spawnRuntime(): ChildHandle {
  const child = fork(runtimeEntry, [], {
    cwd: tempDir,
    execArgv: ['--disable-warning=ExperimentalWarning'],
    env: {
      ...process.env,
      LIVE_IPC: '1',
      LIVE_IMAGE: imagePath,
      DEEPSEEK_ENDPOINT: endpoint,
      DEEPSEEK_API_KEY: 'test-key',
      DEEPSEEK_MODEL: 'mock-model',
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const events: any[] = [];
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  let nextId = 1;
  let resolveReady!: () => void;
  let rejectReady!: (e: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const readyTimer = setTimeout(() => rejectReady(new Error('runtime ready timeout')), 20_000);

  child.on('message', (msg: any) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'ready') {
      clearTimeout(readyTimer);
      resolveReady();
      return;
    }
    if (msg.type === 'event') {
      events.push(msg);
      return;
    }
    if (msg.id != null && pending.has(msg.id)) {
      const p = pending.get(msg.id)!;
      pending.delete(msg.id);
      if (msg.type === 'error') p.reject(new Error(msg.error || 'runtime error'));
      else p.resolve(msg.text != null ? msg.text : msg.data);
    }
  });
  child.on('error', (error) => rejectReady(error));
  child.on('exit', (code) => {
    for (const p of pending.values()) p.reject(new Error(`runtime exited ${code}`));
    pending.clear();
  });

  return {
    child,
    ready,
    events,
    request(payload) {
      return new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        child.send({ ...payload, id });
      });
    },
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

try {
  // 1. 首次运行：ask 触发 eval 工具修改定义/state，事件流完整，image 自动保存
  const runtime = spawnRuntime();
  await runtime.ready;
  const askResult = await runtime.request({ type: 'ask', input: '测试自升级' });
  assert.equal(askResult, 'bridge done: 42');
  assert.equal(llmCalls, 2);
  assert.ok(runtime.events.length >= 3);
  assert.ok(runtime.events.some((m) => m.event?.type === 'tool_call' && m.event?.name === 'eval'));
  assert.ok(runtime.events.some((m) => m.event?.type === 'tool_result' && String(m.event?.text).includes('42')));
  assert.ok(runtime.events.some((m) => m.event?.type === 'assistant' && m.event?.text === 'bridge done: 42'));

  const history1 = await runtime.request({ type: 'history' });
  assert.equal(history1.length, 2);
  assert.equal(history1[0].role, 'user');
  assert.equal(history1[0].content, '测试自升级');
  assert.equal(history1[1].role, 'assistant');
  assert.equal(history1[1].content, 'bridge done: 42');

  const versions = await runtime.request({ type: 'versions' });
  assert.ok(Array.isArray(versions) && versions.length >= 1);
  await runtime.close();

  const dir = path.dirname(imagePath);
  assert.ok(existsSync(path.join(dir, 'app.working.ts')));
  assert.ok(existsSync(path.join(dir, 'snapshots.json')));
  assert.ok(existsSync(path.join(dir, 'runtime-state.json')));
  assert.equal(existsSync(imagePath), false);
  const index = JSON.parse(readFileSync(path.join(dir, 'snapshots.json'), 'utf8'));
  assert.equal(index.version, 1);
  assert.ok(index.snapshots.length >= 2, 'baseline + 回合结束快照');
  const currentMeta = index.snapshots.find((s: any) => s.revision === index.current);
  const snapshotText = readFileSync(path.join(dir, 'snapshots', currentMeta.file), 'utf8');
  assert.ok(snapshotText.includes('var bridgeAnswer = 20 + 22;'));
  assert.ok(readFileSync(path.join(dir, 'app.working.ts'), 'utf8').includes('var bridgeAnswer = 20 + 22;'));
  const stateFile = JSON.parse(readFileSync(path.join(dir, 'runtime-state.json'), 'utf8'));
  const state = decodeValue(stateFile.state) as any;
  assert.equal(state.bridge, 42);
  assert.ok(Array.isArray(state.messages) && state.messages.length >= 4);

  // 2. 重启恢复：历史、state、定义都还在
  const runtime2 = spawnRuntime();
  await runtime2.ready;
  const history2 = await runtime2.request({ type: 'history' });
  assert.equal(history2.length, 2);
  assert.equal(history2[1].content, 'bridge done: 42');
  assert.equal(globalThis.bridgeAnswer, undefined);
  const ping = await runtime2.request({ type: 'ping' });
  assert.equal(ping, 'pong');
  await runtime2.close();

  console.log('bridge ok');
} finally {
  server.close();
  rmSync(tempDir, { recursive: true, force: true });
}
