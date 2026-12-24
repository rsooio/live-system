/**
 * /app/persist.ts — 会话历史的落盘/读盘。
 *
 * 数据文件：/app/chats.json（与本模块同目录），形状：
 *   { version: 1, savedAt, active, chats: [{ id, title, createdAt, updatedAt, turns }],
 *     conv: { <chatId>: messages[] } }
 *
 * 为什么不放在 chats.ts 里：routes.ts 对 chats.ts 是同步调用（list()/create()/remove()…），
 * 加异步 IO 会打乱调用方；这里用「快照 + 防抖原子写」单独一层，不阻塞请求路径。
 *
 * 防抖：markDirty() 只置脏标记并排一次 setTimeout（默认 800ms）；一轮 ask 结束、删会话、
 * 改名都会调它，短时间内多次修改只落一次盘。写盘用 tmp + rename，避免半截文件。
 *
 * 导出：dataFile() / load() / markDirty(immediately?) / flush() / saveNow() / stats()
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const g = globalThis as any;

const DATA_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'chats.json');

const P = (g.chatPersist ??= {
  loaded: false,
  loading: null as Promise<boolean> | null,
  timer: null as any,
  dirty: false,
  writes: 0,
  lastSavedAt: 0,
  lastError: '' as string,
});

const DEBOUNCE_MS = 800;

export function dataFile(): string {
  return DATA_FILE;
}

/** 从磁盘读回会话与上下文；文件不存在/解析失败都不抛（视为首次启动）。 */
export async function load(): Promise<boolean> {
  if (P.loaded) return true;
  if (P.loading) return P.loading;
  P.loading = (async () => {
    try {
      const raw = await fsp.readFile(DATA_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      const state = (g.state ??= {});
      const chats = parsed?.chats;
      if (Array.isArray(chats) && chats.length) {
        state.chats = {
          order: chats.map((c: any) => c.id),
          items: Object.fromEntries(chats.map((c: any) => [c.id, c])),
          active: parsed.active && chats.some((c: any) => c.id === parsed.active) ? parsed.active : chats[0].id,
        };
        for (const c of chats) c.turns ??= [];
      }
      if (parsed?.conv && typeof parsed.conv === 'object') {
        state.conv ??= {};
        for (const [id, v] of Object.entries(parsed.conv)) {
          if (v && Array.isArray((v as any).messages)) state.conv[id] = { messages: (v as any).messages };
        }
      }
      P.loaded = true;
      P.lastSavedAt = Number(parsed?.savedAt) || 0;
      return true;
    } catch (e: any) {
      if (e?.code !== 'ENOENT') {
        P.lastError = String(e?.message ?? e);
        console.warn('[persist] load failed:', P.lastError);
      }
      P.loaded = true; // 首次启动（文件不存在）也算加载完，之后不再重试读盘
      return false;
    } finally {
      P.loading = null;
    }
  })();
  return P.loading;
}

/** 把当前内存状态序列化写盘（原子：tmp + rename）。 */
export async function saveNow(): Promise<boolean> {
  const state = (g.state ??= {});
  const s = state.chats;
  const chats = s
    ? s.order.map((id: string) => s.items[id]).filter(Boolean)
    : [];
  const conv: Record<string, { messages: any[] }> = {};
  for (const [id, v] of Object.entries(state.conv ?? {})) {
    const msgs = (v as any)?.messages;
    if (Array.isArray(msgs) && msgs.length) conv[id] = { messages: msgs };
  }
  // state.messages 是当前会话的 messages 引用，一并核对（新会话可能还没写进 state.conv）
  const active = s?.active;
  if (active && Array.isArray(state.messages) && state.messages.length && !conv[active]) {
    conv[active] = { messages: state.messages };
  }
  const payload = { version: 1, savedAt: Date.now(), active: active ?? '', chats, conv };
  try {
    await fsp.mkdir(path.dirname(DATA_FILE), { recursive: true });
    const tmp = DATA_FILE + '.tmp';
    await fsp.writeFile(tmp, JSON.stringify(payload), 'utf8');
    await fsp.rename(tmp, DATA_FILE);
    P.writes += 1;
    P.lastSavedAt = payload.savedAt;
    P.lastError = '';
    P.dirty = false;
    return true;
  } catch (e: any) {
    P.lastError = String(e?.message ?? e);
    console.warn('[persist] save failed:', P.lastError);
    return false;
  }
}

/** 标记内存有改动，防抖后落盘。immediately=true 则立刻写（仍会取消待执行的定时器）。 */
export function markDirty(immediately = false): void {
  P.dirty = true;
  if (P.timer) {
    clearTimeout(P.timer);
    P.timer = null;
  }
  if (immediately) {
    void saveNow();
    return;
  }
  P.timer = setTimeout(() => {
    P.timer = null;
    if (P.dirty) void saveNow();
  }, DEBOUNCE_MS);
  // 后台定时器不应拖住进程退出
  if (typeof P.timer?.unref === 'function') P.timer.unref();
}

/** 等待待执行的写盘完成（测试/关闭时用）。 */
export async function flush(): Promise<void> {
  if (P.timer) {
    clearTimeout(P.timer);
    P.timer = null;
  }
  if (P.dirty) await saveNow();
}

export function stats() {
  return {
    file: DATA_FILE,
    loaded: P.loaded,
    dirty: P.dirty,
    pending: !!P.timer,
    writes: P.writes,
    lastSavedAt: P.lastSavedAt,
    lastError: P.lastError,
  };
}
