import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Workspace } from './fs.ts';
import { LiveNamespace } from './live.ts';
import { DefStore } from './store.ts';

const ENDPOINT = 'https://api.deepseek.com/chat/completions';

const workspace = new Workspace(fileURLToPath(new URL('../workspace/', import.meta.url)));
const dbPath = path.join(workspace.root, 'defs.db');
const seedDefs = fileURLToPath(new URL('../seed/defs.json', import.meta.url));

const apiKey = process.env.DEEPSEEK_API_KEY;
if (!apiKey) {
  console.error('DEEPSEEK_API_KEY is not set');
  process.exit(1);
}
const model = process.env.DEEPSEEK_MODEL ?? 'deepseek-chat';

const state: Record<string, any> = {};

// 兜底：漏掉的 Promise rejection 只记录，不杀进程（live 系统里一次 run 的疏忽不应导致整个服务退出）
process.on('unhandledRejection', (reason: any) => {
  console.error('[unhandledRejection]', reason?.stack ?? reason);
});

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

const host = { workspace, llm };

// 模块与内核共享同一个 realm
Object.assign(globalThis, { state, host });

const store = new DefStore(dbPath);

// 首次运行（或 reset 后）：初始化 SQLite，并记录第 1 个历史批次。
// 兼容旧版：如果 workspace/defs.json 还在，先把它迁移进 SQLite。
if (!store.hasData()) {
  const legacy = path.join(workspace.root, 'defs.json');
  const hasLegacy = await access(legacy).then(() => true, () => false);
  const from = hasLegacy ? legacy : seedDefs;
  const seed = JSON.parse(await readFile(from, 'utf8')) as Record<string, string>;
  store.seed(seed, hasLegacy ? 'migrate:defs.json' : 'seed');
  console.log(`[defs] 初始化 ${dbPath}（${Object.keys(seed).length} 条定义，来源 ${path.basename(from)}）`);
}

const live = new LiveNamespace(
  { state, host },
  {
    // 每次 define/apply 成功后写入 SQLite：当前 defs + 历史 + 批次更新时间
    onApply(snapshot, changes, meta) {
      store.applyChanges(changes, { order: Object.keys(snapshot), note: meta?.note });
    },
    history: (name, limit) => store.history(name, limit),
    batches: (limit) => store.batches(limit),
    snapshotAt: (at) => store.snapshotAt(at),
  },
);
(globalThis as any).live = live;

try {
  const current = store.load();
  await live.apply(current, { persist: false });
} catch (error) {
  console.error(`加载 defs.db 失败: ${(error as Error).message}`);
  console.error('可运行 npm run reset:defs 删除数据库并从 seed 重建');
  process.exit(1);
}

const oneShot = process.argv.slice(2).join(' ').trim();

// 启动函数：main()
try {
  await live.start();
} catch (error) {
  console.error(`启动 main() 失败: ${(error as Error).message}`);
}

if (oneShot) {
  try {
    await live.call('ask', oneShot);
  } catch (error) {
    console.error('\nError:', (error as Error).message);
    process.exit(1);
  }
} else {
  console.log(`live namespace playground  model=${model}  workspace=${workspace.root}`);
  console.log(`defs: ${dbPath}  defs/history/batches 均存 SQLite。Ctrl+D 退出。\n`);
  const reader = createLineReader();
  for (;;) {
    const line = await reader.next();
    if (line === null) break;
    if (!line.trim()) continue;
    try {
      await live.call('ask', line.trim());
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
