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
 *   POST /api/stop            停止当前这一轮（置 state.abort）
 *   GET  /api/settings        读取输入区配置（含 defaults / bounds）
 *   POST /api/settings        改配置（{settings:{...}} 或直接 {...}）
 *   POST /api/settings/reset  恢复默认配置
 *
 * 导出契约：handle(req, res) -> Promise<void>
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import * as fs from 'node:fs/promises';
import * as nodePath from 'node:path';
import * as os from 'node:os';
import { fileURLToPath } from 'node:url';

/** 工作区根目录（/api/files 列文件用）。 */
const ROOT = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), '..');

/** req.url -> URL（带 query）。 */
function parseUrl(req: IncomingMessage): URL {
  return new URL(req.url || '/', 'http://127.0.0.1');
}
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

/** 用户家目录（$HOME）—— `~` 展开成它。 */
function homeDir() {
  return process.env.HOME || os.homedir() || '/';
}

/**
 * 当前工作目录（state.cwd）：**真实绝对路径**，默认 $HOME。
 * 允许跑到工作区之外（/cd 可以走到 $HOME 或任何存在的目录）。
 */
function currentCwd() {
  const v = g.state?.cwd;
  const raw = typeof v === 'string' && v ? v : '';
  if (!raw) return homeDir();
  if (raw === homeDir() || raw.startsWith(homeDir() + '/')) return raw;
  // 迁移：老版本存的是「工作区相对」路径（如 '/'、'/app'）—— 转成真实绝对路径
  if (raw.startsWith('/') ) {
    const migrated = raw === '/' ? ROOT : nodePath.join(ROOT, raw.slice(1));
    if (nodePath.resolve(migrated) !== raw) {
      g.state.cwd = migrated;
      return migrated;
    }
  }
  return raw;
}

/**
 * 解析 /cd 的路径参数成**真实绝对路径**：
 *   '~' / '~/x'  -> $HOME / $HOME/x
 *   '/x'         -> /x（真实绝对路径）
 *   其它         -> 相对当前 cwd
 * 折叠 . 和 ..
 */
function resolveCwd(p) {
  let raw = String(p ?? '').trim();
  if (raw === '~') raw = homeDir();
  else if (raw.startsWith('~/')) raw = nodePath.join(homeDir(), raw.slice(2));
  const joined = raw.startsWith('/') ? raw : nodePath.join(currentCwd(), raw || '.');
  return nodePath.resolve(joined);
}

/** 显示用：$HOME 显示成 '~'，$HOME 之下显示成 '~/x'，其它原样（真实绝对路径）。 */
function displayCwd(p) {
  const abs = p || currentCwd();
  const h = homeDir();
  if (abs === h) return '~';
  if (abs.startsWith(h + '/')) return '~' + abs.slice(h.length);
  return abs;
}

/** 列目录（不递归）：给 /cd 候选菜单用。q 支持 '~'、绝对、相对。 */
/**
 * 路径补全（@ 和 /cd 共用同一套逻辑）：
 *   q 为空        -> 列当前 cwd 的内容
 *   q = '~'       -> 列工作区根（「~」这个家）
 *   q 以 '/' 开头 -> 从工作区根开始（绝对路径）
 *   q 以 '~/' 开头 -> 从工作区根开始
 *   其它          -> 相对当前 cwd
 * 打了一半的名字会自动退到父目录做前缀过滤。
 * dirsOnly=true 只列目录（/cd 用）；否则文件和目录都列（@ 用）。
 */
/**
 * 路径补全（@ 和 /cd 共用）：全部用**真实绝对路径**。
 *   q 为空        -> 列当前 cwd
 *   q = '~'       -> 列 $HOME
 *   q 以 '/' 开头 -> 真实绝对路径
 *   q 以 '~/' 开头 -> $HOME 下的路径
 *   其它          -> 相对当前 cwd
 * 打了一半的名字会自动退到父目录做前缀过滤。
 * dirsOnly=true 只列目录（/cd 用）；否则文件和目录都列（@ 用）。
 */
async function listWorkspacePath(
  q,
  cwd,
  opts = {},
) {
  const raw = String(q ?? '').trim();
  const dirsOnly = opts.dirsOnly === true;
  let base;
  let leaf = '';
  if (raw === '~') base = homeDir();
  else if (raw === '') base = cwd || homeDir();
  else base = resolveCwd(raw);

  let st = null;
  try { st = await fs.stat(base); } catch { st = null; }
  // 不是已存在的目录（可能打了半个名字）-> 退到父目录 + 前缀过滤
  if (!st || !st.isDirectory()) {
    const cut = base.lastIndexOf('/');
    leaf = base.slice(cut + 1);
    base = cut <= 0 ? '/' : base.slice(0, cut);
  }
  const out = [];
  // 「上一层」：base 不是根、且没在做前缀过滤时，给一个可以回去的入口
  if (base !== '/' && !leaf) {
    out.push({ path: base.slice(0, base.lastIndexOf('/')) || '/', name: '..', dir: true });
  }
  try {
    const ents = await fs.readdir(base, { withFileTypes: true });
    for (const e of ents) {
      const name = String(e.name);
      if (name === 'node_modules') continue;
      const isDir = !!e.isDirectory?.();
      if (dirsOnly && !isDir) continue;
      if (leaf && !name.toLowerCase().startsWith(leaf.toLowerCase())) continue;
      // 只有没在做前缀过滤时才隐藏点文件（打 . 的时候要能看到）
      if (name.startsWith('.') && !leaf.startsWith('.')) continue;
      out.push({ path: (base === '/' ? '/' : base + '/') + name, name, dir: isDir });
    }
  } catch { /* 读不了就当空 */ }
  out.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : (a.dir ? -1 : 1)));
  // 给每项补一个「显示路径」rel —— 形式跟着用户输入走（像 bash 补全那样）：
  //   @/ho        -> /home/...     （输入绝对路径 -> 显示绝对路径）
  //   @~/ag       -> ~/agent/...   （输入带 ~ -> 显示也带 ~）
  //   @age / @../ap -> agent、../app（相对输入 -> 显示相对）
  // 选中时仍然用真实绝对路径 path（写进输入框 / 传给 fs）。
  const qs = String(q ?? '').trim();
  const style = (qs === '~' || qs.startsWith('~/')) ? 'tilde'
    : qs.startsWith('/') ? 'abs'
    : 'rel';
  const home = homeDir();
  for (const it of out) it.rel = displayFor(it, style, home, cwd || home);
  return { items: out.slice(0, 60), base, leaf, style };
}

/** 按输入风格给出一项该显示成什么。 */
function displayFor(it, style, home, cwdAbs) {
  const abs = it.path;
  if (style === 'abs') return abs;
  if (style === 'tilde') {
    if (abs === home) return '~';
    if (abs.startsWith(home + '/')) return '~' + abs.slice(home.length);
    return abs;
  }
  if (it.name === '..') return '..';
  if (abs === cwdAbs) return it.name;
  const prefix = cwdAbs.endsWith('/') ? cwdAbs : cwdAbs + '/';
  if (abs.startsWith(prefix)) return abs.slice(prefix.length);
  const up = abs.split('/').filter(Boolean);
  const down = cwdAbs.split('/').filter(Boolean);
  let k = 0;
  while (k < up.length && k < down.length && up[k] === down[k]) k++;
  const hops = down.length - k;
  const rest = up.slice(k).join('/');
  if (hops > 2) return abs;
  return '../'.repeat(hops) + rest;
}

/** 兼容旧签名：/api/dirs 只列目录。 */
async function listWorkspaceDirs(q: string, cwd: string): Promise<Array<{ path: string; name: string }>> {
  const r = await listWorkspacePath(q, cwd, { dirsOnly: true });
  return r.items.map((x) => ({ path: x.path, name: x.name }));
}

/** 候选菜单顶部那句提示：告诉你这个列表是相对哪儿算的。 */
function previewHint(q: string): string {
  const raw = String(q ?? '').trim();
  if (raw === '~') return '~ = $HOME';
  if (raw.startsWith('~/')) return '从 $HOME 开始';
  if (raw.startsWith('/')) return '真实绝对路径';
  if (!raw) return '相对当前目录；~ 回 $HOME';
  return '相对当前目录';
}

/** 递归列出工作区文件（相对路径），跳过 node_modules / .git / 隐藏目录。 */
async function listWorkspaceFiles(base = ''): Promise<string[]> {
  const out: string[] = [];
  const skip = new Set(['node_modules', '.git', '.cache', 'dist', 'build']);
  const root = String(base || '').replace(/^\/+|\/+$/g, '');
  async function walk(rel: string, depth: number) {
    if (depth > 4 || out.length > 400) return;
    let entries: any[];
    try { entries = await fs.readdir(nodePath.join(ROOT, rel), { withFileTypes: true }); }
    catch { return; }
    for (const e of entries) {
      const name = String(e.name);
      if (name.startsWith('.') || skip.has(name)) continue;
      const r = rel ? rel + '/' + name : name;
      if (e.isDirectory?.()) await walk(r, depth + 1);
      else if (e.isFile?.()) out.push('/' + r);
    }
  }
  await walk(root, 0);
  return out.sort();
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

/** 页面设置：状态存在 state.settings，随 persist 一起落盘。 */
const SETTINGS_DEFAULTS = {
  sendOnEnter: true,      // Enter 发送（false = Ctrl/Cmd+Enter 发送）
  maxChars: 8000,         // 输入上限
  maxInputHeight: 220,    // 输入框最大高度 px
  queueWhileBusy: true,   // 处理中允许排队
  autoStop: false,        // 切会话时自动停止当前生成
  showCount: true,        // 显示字数计数
  showHint: true,         // 显示快捷键提示行
  autoFocus: true,        // 发送结束后焦点回到输入框
  fontPx: 15,             // 输入框字号
  showToolCalls: true,    // 渲染工具卡
  webSearch: 'auto',      // 'auto' | 'server' | 'off' 联网搜索模式
};

const SETTINGS_BOUNDS: Record<string, [number, number]> = {
  maxChars: [500, 200000],
  maxInputHeight: [80, 600],
  fontPx: [12, 20],
};

function settingsStore(): Record<string, unknown> {
  g.state ??= {};
  const cur = (g.state.settings ??= {}) as Record<string, unknown>;
  for (const [k, v] of Object.entries(SETTINGS_DEFAULTS)) {
    if (cur[k] === undefined) cur[k] = v;
  }
  return cur;
}

/** 把任意输入洗成合法 settings（未知键丢弃、数值夹在区间内）。 */
function sanitizeSettings(patch: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, def] of Object.entries(SETTINGS_DEFAULTS)) {
    if (!patch || !(k in patch)) continue;
    const raw = patch[k];
    if (k === 'webSearch') {
      const v = String(raw);
      if (v === 'auto' || v === 'server' || v === 'off') out[k] = v;
      continue;
    }
    if (typeof def === 'boolean') {
      out[k] = raw === true || raw === 'true' || raw === 1;
    } else if (typeof def === 'number') {
      const n = Math.round(Number(raw));
      if (!Number.isFinite(n)) continue;
      const [lo, hi] = SETTINGS_BOUNDS[k] ?? [0, 1e9];
      out[k] = Math.min(hi, Math.max(lo, n));
    }
  }
  return out;
}

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

/** 同一个进程同时只允许一个 ask 在跑（页面也会禁用发送按钮）。 */
const busy = { value: false, chat: null as string | null };

const NOW = () => Date.now();

/**
 * base path：应用挂在 <base> 前缀下（默认 ''，即根）。
 * 来源：state.basePath（可在 run 里改）> 环境变量 APP_BASE_PATH。
 * 归一化成 '' 或 '/x/y'（无尾斜杠）。
 */
function basePath(): string {
  const raw = String(g.state?.basePath ?? process.env.APP_BASE_PATH ?? '').trim();
  if (!raw || raw === '/') return '';
  return '/' + raw.replace(/^\/+|\/+$/g, '');
}

/** 把请求路径剥掉 base 前缀；不在 base 下返回 null。 */
function stripBase(pathname: string): string | null {
  const b = basePath();
  if (!b) return pathname;
  if (pathname === b) return '/';
  if (pathname.startsWith(b + '/')) return pathname.slice(b.length);
  return null;
}

export async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // 首次请求前从磁盘恢复会话历史（只做一次；失败不抛，沿用内存状态）
  if (!persist.stats().loaded) await persist.load();

  const method = (req.method ?? 'GET').toUpperCase();
  const url = new URL(req.url ?? '/', 'http://localhost');
  const base = basePath();

  // 配了 base path 时：裸根 / 直接跳到 base（方便记忆，不用手打前缀）
  if (base && method === 'GET' && (url.pathname === '/' || url.pathname === base)) {
    res.writeHead(302, { location: base + '/' });
    res.end();
    return;
  }

  // 只认 base 下的路径；其余一律 404（带着 base 提示，方便排查）
  const stripped = stripBase(url.pathname);
  if (stripped === null) {
    json(res, 404, { error: 'not found (this app is served under ' + base + ')', path: url.pathname, base });
    return;
  }
  const path = stripped;

  // 页面：'/' 和 SPA 路由 '/chat/<id>' 都返回同一份 HTML
  // （前端从 location.pathname 解析会话 id，刷新/直达/分享链接都能到对的那条会话）
  if (method === 'GET' && (path === '/' || /^\/chat\/[A-Za-z0-9_-]+\/?$/.test(path))) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(pageMod.page(base));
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
      canStop: typeof g.state?.abort === 'object' && g.state.abort !== null,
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
      settings: settingsStore(),
    });
    return;
  }

  if (method === 'GET' && path === '/api/sources') {
    const bucket = g.state?.searchSources ?? { at: 0, items: [] };
    json(res, 200, { ok: true, at: bucket.at ?? 0, sources: bucket.items ?? [], webSearch: settingsStore().webSearch });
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

  // 当前工作目录：/cd 命令改它，fs 的相对路径按它解析（真实绝对路径）
  if (method === 'GET' && path === '/api/cwd') {
    const cwd = currentCwd();
    json(res, 200, { ok: true, cwd, shown: displayCwd(cwd), home: homeDir(), root: ROOT });
    return;
  }
  if (method === 'POST' && path === '/api/cd') {
    const body = await readJson(req);
    const raw = String(body?.path ?? body?.dir ?? '').trim();
    // 空参数 = 回 ~（$HOME）
    const target = raw ? resolveCwd(raw) : homeDir();
    let stat: any = null;
    try { stat = await fs.stat(target); } catch { stat = null; }
    if (!stat) {
      json(res, 404, { ok: false, error: '没有这个目录：' + displayCwd(target), cwd: currentCwd(), shown: displayCwd(currentCwd()) });
      return;
    }
    if (!stat.isDirectory()) {
      json(res, 400, { ok: false, error: '这是一个文件，不是目录：' + displayCwd(target), cwd: currentCwd(), shown: displayCwd(currentCwd()) });
      return;
    }
    const from = currentCwd();
    g.state ??= {};
    g.state.cwd = target;
    persist.markDirty();
    json(res, 200, { ok: true, cwd: target, shown: displayCwd(target), from, fromShown: displayCwd(from) });
    return;
  }

  // 目录列表：给 /cd 的候选菜单用（只列目录，含一个 .. 上一层）
  if (method === 'GET' && path === '/api/dirs') {
    try {
      const q = String(parseUrl(req).searchParams.get('q') ?? '').trim();
      const r = await listWorkspacePath(q, currentCwd(), { dirsOnly: true });
      json(res, 200, {
        ok: true,
        cwd: currentCwd(),
        shown: displayCwd(currentCwd()),
        base: r.base,
        leaf: r.leaf,
        style: r.style,
        hint: previewHint(q),
        dirs: r.items.map((x) => ({ path: x.path, name: x.name, rel: x.rel })),
      });
    } catch (error) {
      json(res, 500, { ok: false, error: String((error as Error)?.message ?? error), dirs: [] });
    }
    return;
  }

  // 工作区文件列表：给输入框里的 @ 引用补全用（只列路径，不读内容）
  // 路径补全（@ 用）：和 /cd 同一套逻辑 —— 相对 cwd，'/' 从根开始，'~' 回根
  if (method === 'GET' && path === '/api/files') {
    try {
      const q = String(parseUrl(req).searchParams.get('q') ?? '').trim();
      const dirsOnly = parseUrl(req).searchParams.get('dirs') === '1';
      const r = await listWorkspacePath(q, currentCwd(), { dirsOnly });
      json(res, 200, {
        ok: true,
        cwd: currentCwd(),
        shown: displayCwd(currentCwd()),
        base: r.base,
        leaf: r.leaf,
        style: r.style,
        hint: previewHint(q),
        items: r.items,
        files: r.items.map((x) => x.path),   // 兼容旧字段
      });
    } catch (error) {
      json(res, 500, { ok: false, error: String((error as Error)?.message ?? error), items: [], files: [] });
    }
    return;
  }

  // 把一条用户消息注入「当前正在跑的这一轮」（处理中用户回车默认就是这个语义）
  if (method === 'POST' && path === '/api/inject') {
    if (!busy.value) {
      json(res, 409, { ok: false, error: '当前没有正在处理的轮次', injectable: false });
      return;
    }
    const text = String((await readJson(req))?.message ?? '').trim();
    if (!text) {
      json(res, 400, { ok: false, error: 'message 不能为空' });
      return;
    }
    try {
      const main = await mainHandle();
      const ok = typeof main.inject === 'function' ? main.inject(text) : false;
      if (!ok) {
        json(res, 409, { ok: false, error: '这一轮暂不可注入（可能正处于模型调用中）', injectable: false });
        return;
      }
      // 也把这条 user 消息记进会话历史，刷新页面能看到自己说过的话
      const chat = chatsMod.get(busy.chat);
      if (chat && Array.isArray(chat.turns)) {
        chat.turns.push({ role: 'user', content: text, ts: NOW(), steps: [] });
        chatsMod.touch(chat.id, {});
        persist.markDirty();
      }
      json(res, 200, { ok: true, injected: true, chat: busy.chat });
    } catch (error) {
      json(res, 500, { ok: false, error: String((error as Error)?.message ?? error) });
    }
    return;
  }

  // 停止当前这一轮：置位 state.abort，/agent/main.ts 的循环会在下一步检查并跳出
  if (method === 'POST' && path === '/api/stop') {
    const ctrl = g.state?.abort;
    if (!busy.value) {
      json(res, 200, { ok: true, stopped: false, note: '当前没有正在处理的请求' });
      return;
    }
    const reason = String((await readJson(req))?.reason ?? '').trim() || '用户手动停止';
    if (ctrl && typeof ctrl === 'object') {
      ctrl.aborted = true;
      ctrl.reason = reason;
    } else {
      g.state ??= {};
      g.state.aborted = { at: Date.now(), reason };
    }
    json(res, 200, { ok: true, stopped: true, reason, chat: busy.chat });
    return;
  }

  if (method === 'GET' && path === '/api/settings') {
    json(res, 200, { ok: true, settings: settingsStore(), defaults: SETTINGS_DEFAULTS, bounds: SETTINGS_BOUNDS });
    return;
  }

  if (method === 'POST' && path === '/api/settings') {
    const body = await readJson(req);
    const patch = sanitizeSettings(body?.settings ?? body);
    const cur = settingsStore();
    const before = JSON.stringify(cur);
    Object.assign(cur, patch);
    if (JSON.stringify(cur) !== before) persist.markDirty();
    json(res, 200, { ok: true, settings: cur, applied: Object.keys(patch) });
    return;
  }

  // 恢复默认设置
  if (method === 'POST' && path === '/api/settings/reset') {
    const cur = settingsStore();
    for (const k of Object.keys(cur)) delete cur[k];
    const fresh = settingsStore();
    persist.markDirty();
    json(res, 200, { ok: true, settings: fresh });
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
