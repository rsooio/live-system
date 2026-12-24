/**
 * /app/routes.ts — 路由表 + 请求处理（纯模块，不持有 server）。
 *
 * server.ts 通过 loader 的稳定命名空间句柄持有本模块：
 *   reload('/app/routes.ts') -> 下一条请求即用新导出，server 不重启、端口不掉。
 *
 * 对话后端是 /agent/main.ts 的 ask(input, { onEvent })：同样用 loader 稳定句柄持有，
 *   reload('/agent/main.ts') -> 下一条请求即用新实现。
 *
 * 多会话：会话仓库在 /app/chats.ts（state.chats），页面在 /app/page.ts。
 * 每个会话各自有一份 turns（页面重放用），以及一份给模型看的 messages
 * （state.conv[id].messages —— 切换会话时把上下文换掉，互不污染）。
 *
 * 路由：
 *   GET  /                    聊天页面（侧边栏 + 多会话）
 *   GET  /api/history?chat=   当前会话 turns + 会话列表
 *   GET  /api/chats           会话列表
 *   POST /api/chats           新建会话
 *   POST /api/chats/delete    删除会话
 *   POST /api/rename          会话改名
 *   POST /api/chat            {"message","chat"} -> NDJSON 事件流
 *   POST /api/reset           清空当前会话
 *   GET  /api/health, /api/stats
 *   POST /api/save            立刻落盘会话历史（平时是防抖自动落）
 *
 * 导出契约：handle(req, res) -> Promise<void>
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import * as pageMod from './page.ts';
import * as chatsMod from './chats.ts';
import * as persist from './persist.ts';

const g = globalThis as any;

/** loader 稳定句柄：reload('/agent/main.ts') 后同一对象的 ask 指向新实现。 */
function mainHandle(): Promise<any> {
  g.appHandles ??= {};
  g.appHandles.main ??= g.host.loader.import(g.host.workspace.url('/agent/main.ts'));
  return g.appHandles.main;
}

/** 每个会话给模型看的 messages，按会话 id 分开存。 */
function convMessages(id: string): any[] {
  g.state ??= {};
  g.state.conv ??= {};
  g.state.conv[id] ??= { messages: [] };
  g.state.conv[id].messages ??= [];
  return g.state.conv[id].messages;
}

function dropConv(id: string): void {
  if (g.state?.conv) delete g.state.conv[id];
}

async function readJson(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

/** 同一个进程同时只允许一个 ask 在跑（页面也会禁用发送按钮）。 */
const busy = { value: false, chat: null as string | null };

const NOW = () => Date.now();

export async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // 首次请求前从磁盘恢复会话历史（只做一次；失败不抛，沿用内存状态）
  if (!persist.stats().loaded) await persist.load();

  const method = (req.method ?? 'GET').toUpperCase();
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname;

  if (method === 'GET' && path === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(pageMod.page());
    return;
  }

  if (method === 'GET' && path === '/api/health') {
    const main = await mainHandle();
    json(res, 200, {
      ok: true,
      pid: process.pid,
      port: (res.socket as any)?.localPort ?? null,
      serverStartedAt: g.appServer?.startedAt ?? null,
      busy: busy.value,
      busyChat: busy.chat,
      mainAskType: typeof main.ask,
      turns: chatsMod.get(chatsMod.store().active)?.turns?.length ?? 0,
      chats: chatsMod.list().length,
      active: chatsMod.store().active,
      routesLoadedAt: loadStamp.at,
      persist: persist.stats(),
    });
    return;
  }

  if (method === 'GET' && path === '/api/stats') {
    const active = chatsMod.store().active;
    json(res, 200, {
      messages: (g.state?.conv?.[active]?.messages ?? []).length,
      turns: chatsMod.get(active)?.turns?.length ?? 0,
      chats: chatsMod.list().length,
      busy: busy.value,
      pid: process.pid,
      persist: persist.stats(),
    });
    return;
  }

  if (method === 'GET' && path === '/api/chats') {
    json(res, 200, { active: chatsMod.store().active, chats: chatsMod.list(), busy: busy.value, busyChat: busy.chat });
    return;
  }

  if (method === 'GET' && path === '/api/history') {
    const chatId = url.searchParams.get('chat') ?? undefined;
    json(res, 200, { ...chatsMod.historyOf(chatId), busy: busy.value, busyChat: busy.chat });
    return;
  }

  if (method === 'POST' && path === '/api/chats') {
    const chat = chatsMod.create();
    persist.markDirty();
    json(res, 200, { chat: { id: chat.id, title: chat.title }, active: chat.id, chats: chatsMod.list() });
    return;
  }

  if (method === 'POST' && path === '/api/chats/delete') {
    const body = await readJson(req);
    const id = String(body?.id ?? '');
    const active = chatsMod.store().active;
    if (id === active && busy.value) {
      json(res, 409, { error: '该会话正在处理中，稍后再删' });
      return;
    }
    if (!chatsMod.alive(id)) {
      json(res, 404, { error: 'no such chat', id });
      return;
    }
    chatsMod.remove(id);
    dropConv(id);
    persist.markDirty();
    json(res, 200, { ok: true, active: chatsMod.store().active, chats: chatsMod.list() });
    return;
  }

  if (method === 'POST' && path === '/api/rename') {
    const body = await readJson(req);
    const id = String(body?.id ?? '');
    const c = chatsMod.get(id);
    if (!c) {
      json(res, 404, { error: 'no such chat', id });
      return;
    }
    c.title = String(body?.title ?? '').trim().slice(0, 60) || c.title;
    c.updatedAt = NOW();
    persist.markDirty();
    json(res, 200, { ok: true, chat: { id: c.id, title: c.title }, chats: chatsMod.list() });
    return;
  }

  if (method === 'POST' && path === '/api/save') {
    await persist.saveNow();
    json(res, 200, { ok: true, persist: persist.stats() });
    return;
  }

  if (method === 'POST' && path === '/api/reset') {
    if (busy.value) {
      json(res, 409, { error: 'agent is busy; cannot reset during an ask' });
      return;
    }
    const body = await readJson(req);
    const id = body?.chat && chatsMod.alive(String(body.chat)) ? String(body.chat) : chatsMod.store().active;
    const c = chatsMod.get(id);
    if (c) {
      c.turns = [];
      c.updatedAt = NOW();
    }
    dropConv(id);
    persist.markDirty(true);
    json(res, 200, { ok: true, chat: id, chats: chatsMod.list() });
    return;
  }

  if (method === 'POST' && path === '/api/chat') {
    const body = await readJson(req);
    const message = String(body?.message ?? '').trim();
    if (!message) {
      json(res, 400, { error: 'empty message' });
      return;
    }
    if (busy.value) {
      json(res, 409, { error: 'agent is busy，上一个请求还在处理中' });
      return;
    }

    // 目标会话：指定且存在就用它，否则用 active（没有会话就新建一个）
    let chat = body?.chat && chatsMod.alive(String(body.chat)) ? chatsMod.get(String(body.chat)) : chatsMod.get(chatsMod.store().active);
    if (!chat) chat = chatsMod.create();

    res.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    const send = (ev: unknown) => {
      if (!res.writableEnded) res.write(JSON.stringify(ev) + '\n');
    };

    // 先告诉页面这轮落在哪个会话（页面可能还没拿到 id）
    send({ type: 'chat', chat: chat.id });

    // 先把 user turn 入历史（页面刷新也能看到自己说过的话）
    chat.turns.push({ role: 'user', content: message, ts: NOW(), steps: [] });
    chatsMod.touch(chat.id, { title: message });
    persist.markDirty();
    send({ type: 'chats', chats: chatsMod.list(), active: chat.id });

    // 把该会话给模型看的上下文交给 /agent/main.ts（它用 state.messages）
    g.state ??= {};
    // 注意：ask 每次开头都会把 state.messages 当上下文用，这里按会话换掉
    const conv = convMessages(chat.id);
    g.state.messages = conv;

    busy.value = true;
    busy.chat = chat.id;
    // 上一轮 ask 异常中断可能留下 state.asking=true，会误报 reentrant；这里先复位
    g.state.asking = false;
    try {
      const main = await mainHandle();
      // ask 边跑边把事件推给 send，跑完返回 turn（含 steps），放进历史供刷新后重放
      const turn = await main.ask(message, { onEvent: send });
      if (turn && typeof turn === 'object') chat.turns.push(turn);
      else chat.turns.push({ role: 'assistant', content: String(turn ?? ''), ts: NOW(), steps: [] });
      // ask 的 state.messages 就是 conv（同一数组），落回去即可
      g.state.conv[chat.id] = { messages: g.state.messages ?? conv };
      chat.updatedAt = NOW();
      persist.markDirty();
      send({ type: 'chats', chats: chatsMod.list(), active: chat.id });
    } catch (error) {
      send({ type: 'error', text: String((error as Error)?.message ?? error) });
      persist.markDirty();
    } finally {
      busy.value = false;
      busy.chat = null;
      if (!res.writableEnded) res.end();
    }
    return;
  }

  json(res, 404, { error: 'not found', path });
}

/** 每次 reload 本模块都会变，用来验证路由确实换成了新的一份。 */
export const loadStamp = { at: Date.now(), pid: process.pid };
