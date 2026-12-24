import { access, cp } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Workspace } from './fs.ts';
import { ModuleLoader } from './loader.ts';

const ENDPOINT = 'https://api.deepseek.com/chat/completions';

const workspace = new Workspace(fileURLToPath(new URL('../workspace/', import.meta.url)));
const seedDir = fileURLToPath(new URL('../seed/agent/', import.meta.url));

// agent 自身源码也是工作区文件；首次运行从 seed 拷一份
const agentDir = path.join(workspace.root, 'agent');
if (!(await access(agentDir).then(() => true, () => false))) {
  await cp(seedDir, agentDir, { recursive: true });
}

const apiKey = process.env.DEEPSEEK_API_KEY;
if (!apiKey) {
  console.error('DEEPSEEK_API_KEY is not set');
  process.exit(1);
}
const model = process.env.DEEPSEEK_MODEL ?? 'deepseek-chat';

const state: Record<string, any> = {};
const loader = new ModuleLoader((url) => workspace.readUrl(url));

const llm = {
  async complete(messages: unknown[], tools?: unknown[]) {
    const body: Record<string, unknown> = { model, messages };
    if (tools?.length) Object.assign(body, { tools, tool_choice: 'auto' });
    const response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`DeepSeek API ${response.status}: ${text}`);
    const data = JSON.parse(text) as { choices?: { message: unknown }[] };
    const message = data.choices?.[0]?.message;
    if (!message) throw new Error(`unexpected DeepSeek response: ${text}`);
    return message;
  },
};

// 模块与内核共享同一个 realm
Object.assign(globalThis, { state, loader, host: { workspace, loader, llm } });

const agentUrl = workspace.url('/agent/main.ts');
let agent: Record<string, any>;
try {
  agent = await loader.import(agentUrl);
} catch (error) {
  console.error(`加载 /agent/main.ts 失败: ${(error as Error).message}`);
  console.error('可运行 npm run reset:agent 恢复初始 agent 代码');
  process.exit(1);
}

const oneShot = process.argv.slice(2).join(' ').trim();

// 交互应用已构建时自动拉起（存在才启动，失败不阻塞）
if (await access(path.join(workspace.root, 'app/boot.ts')).then(() => true, () => false)) {
  try {
    const boot = await loader.import(workspace.url('/app/boot.ts'));
    const app = await boot.ensure(3456);
    state.chatApp = { server: app.server, url: app.url };
    console.log(`chat app: ${app.url}`);
  } catch (error) {
    console.error(`启动 /app 失败: ${(error as Error).message}`);
  }
}

if (oneShot) {
  try {
    await agent.ask(oneShot);
  } catch (error) {
    console.error('\nError:', (error as Error).message);
    process.exit(1);
  }
} else {
  console.log(`live-model playground  model=${model}  workspace=${workspace.root}`);
  console.log('宿主只负责 llm/文件系统/加载器；agent 源码在 /agent/ 下，agent 可自行改写并 reload。Ctrl+D 退出。\n');
  const reader = createLineReader();
  for (;;) {
    const line = await reader.next();
    if (line === null) break;
    if (!line.trim()) continue;
    try {
      await agent.ask(line.trim());
    } catch (error) {
      console.error('\nError:', (error as Error).message);
    }
  }
  reader.close();
}

function createLineReader() {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const lines: string[] = [];
  const waiters: ((line: string | null) => void)[] = [];
  let closed = false;

  rl.on('line', (line) => {
    const waiter = waiters.shift();
    if (waiter) waiter(line);
    else lines.push(line);
  });
  rl.on('close', () => {
    closed = true;
    for (const waiter of waiters.splice(0)) waiter(null);
  });

  return {
    async next(): Promise<string | null> {
      if (lines.length) return lines.shift()!;
      if (closed) return null;
      process.stdout.write('you> ');
      return new Promise((resolve) => waiters.push(resolve));
    },
    close: () => rl.close(),
  };
}
