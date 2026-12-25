import { access, cp, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Workspace } from './fs.ts';
import { LiveNamespace } from './live.ts';

const ENDPOINT = 'https://api.deepseek.com/chat/completions';

const workspace = new Workspace(fileURLToPath(new URL('../workspace/', import.meta.url)));
const defsPath = path.join(workspace.root, 'defs.json');
const seedDefs = fileURLToPath(new URL('../seed/defs.json', import.meta.url));

const apiKey = process.env.DEEPSEEK_API_KEY;
if (!apiKey) {
  console.error('DEEPSEEK_API_KEY is not set');
  process.exit(1);
}
const model = process.env.DEEPSEEK_MODEL ?? 'deepseek-chat';

const state: Record<string, any> = {};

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

// 首次运行：从 seed 拷一份初始定义快照
if (!(await access(defsPath).then(() => true, () => false))) {
  await cp(seedDefs, defsPath);
}

const live = new LiveNamespace(
  { state, host },
  {
    // 每次 define/apply 成功后自动保存快照（不需要手动写文件再 reload）
    async onApply(snapshot) {
      const tmp = defsPath + '.tmp';
      await writeFile(tmp, JSON.stringify(snapshot, null, 2), 'utf8');
      await rename(tmp, defsPath);
    },
  },
);
(globalThis as any).live = live;

try {
  const snapshot = JSON.parse(await readFile(defsPath, 'utf8')) as Record<string, string>;
  await live.apply(snapshot);
} catch (error) {
  console.error(`加载 defs.json 失败: ${(error as Error).message}`);
  console.error('可运行 npm run reset:agent 恢复初始定义');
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
  console.log('宿主只负责 llm/文件系统/定义快照；所有代码在单一命名空间的定义里。Ctrl+D 退出。\n');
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
