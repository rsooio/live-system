import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { DefsFile, formatDefs, syncDefsFromFile } from './file-defs.ts';
import { DefsStore } from './store.ts';
import { Workspace } from './fs.ts';
import { LiveNamespace } from './live.ts';

const ENDPOINT = 'https://api.deepseek.com/chat/completions';

const workspace = new Workspace(fileURLToPath(new URL('../workspace/', import.meta.url)));
const dbPath = path.join(workspace.root, 'defs.db');
const defsPath = path.join(workspace.root, 'defs.ts');
const seedFile = new DefsFile(fileURLToPath(new URL('../seed/defs.ts', import.meta.url)));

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

const host: Record<string, any> = { workspace, llm };

// 模块与内核共享同一个 realm
Object.assign(globalThis, { state, host });

const store = new DefsStore(dbPath);
const defsFile = new DefsFile(defsPath);

const live = new LiveNamespace(
  { state, host },
  {
    // 当前定义以 workspace/defs.ts 为准（文件编辑触发同步不回写文件）；
    // SQLite 只作历史账本（workspace/defs.db）：每个版本存一整份 defs.ts 全文。
    async onApply(snapshot, changes, meta) {
      if (!changes.length) return;
      let text: string;
      if (meta?.origin === 'file') {
        text = await readFile(defsPath, 'utf8');
      } else {
        await defsFile.write(snapshot);
        text = formatDefs(snapshot);
      }
      store.append(text, changes, { note: meta?.note ?? null, count: Object.keys(snapshot).length });
    },
    batches: (limit) => store.batches(limit),
    snapshotAt: (at) => store.snapshotAt(at),
    textAt: (at) => store.textAt(at),
  },
);
(globalThis as any).live = live;

let stopWatch: (() => void) | null = null;

try {
  // 单文件是当前定义的源：文件不存在时用最新一版快照（或 seed）生成。
  const initial = await defsFile.ensure(store.latest() ?? (await seedFile.read()));
  await live.replace(initial, { persist: false });
  // 第 1 版历史以当前文件全文为基线快照。
  if (!store.count()) {
    const text = await readFile(defsPath, 'utf8').catch(() => formatDefs(initial));
    store.append(text, [], { note: 'baseline', count: Object.keys(initial).length });
    console.log(`[defs] 初始化 ${dbPath}（${Object.keys(initial).length} 条定义）`);
  }

  const syncNow = async (): Promise<string[] | null> => {
    try {
      const changed = await syncDefsFromFile(defsFile, live);
      (state as any).defsFile = { path: defsPath, at: Date.now(), error: null };
      if (changed) {
        console.log(`[defs] 已应用 ${path.basename(defsPath)} 的变更: ${changed.join(', ')}`);
      }
      return changed;
    } catch (error) {
      const message = (error as Error).message;
      (state as any).defsFile = { path: defsPath, at: Date.now(), error: message };
      console.error(`[defs] 应用 ${defsPath} 失败（当前定义保持不变）: ${message}`);
      throw error;
    }
  };

  // 串行化文件同步（watcher 与文件工具的同步校验可能并发）
  let syncQueue: Promise<unknown> = Promise.resolve();
  const syncDefs = (): Promise<string[] | null> => {
    const next = syncQueue.then(syncNow, syncNow);
    syncQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  // 文件工具写 defs.ts 后同步校验/应用；失败时可据此回滚
  host.defs = { path: defsPath, sync: syncDefs };
  stopWatch = defsFile.watch(() => {
    void syncDefs().catch(() => {});
  });
  process.on('exit', () => stopWatch?.());
} catch (error) {
  console.error(`加载 defs 失败: ${(error as Error).message}`);
  console.error('可运行 npm run reset:defs 删除 defs.db / defs.ts 并从 seed 重建');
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
  console.log(`defs: ${defsPath}（单文件，保存后自动 diff 应用）；历史: ${dbPath}。Ctrl+D 退出。\n`);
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
