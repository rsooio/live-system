// live-system 定义文件：每个 // @def <名字> 块是一条顶层定义。

// 直接编辑并保存：宿主会 diff 顶层声明，只把变更原子地重新应用到命名空间。

// @def g
const g = globalThis;

// @def nodeFs
const nodeFs = await import("node:fs/promises");

// @def nodePath
const nodePath = await import("node:path");

// @def nodeOs
const nodeOs = await import("node:os");

// @def statSync
const statSync = (await import("node:fs")).statSync;

// @def inspect
const inspect = (await import("node:util")).inspect;

// @def pathToFileURL
const pathToFileURL = (await import("node:url")).pathToFileURL;

// @def http
const http = await import("node:http");

// @def Fzf
const Fzf = (await import("fzf")).Fzf;

// @def extendedMatch
const extendedMatch = (await import("fzf")).extendedMatch;

// @def MAX_IMAGE_BYTES
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;

// @def EXT_OF
const EXT_OF = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

// @def MIME_OF
const MIME_OF = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

// @def uploadsDir
function uploadsDir(): string {
  const home = process.env.HOME || nodeOs.homedir() || '/tmp';
  return nodePath.join(home, '.agent-chat', 'uploads');
}

// @def sniffImageMime
function sniffImageMime(buf: Buffer | Uint8Array): string {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 6 && b.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return '';
}

// @def validId
function validId(id: string): boolean {
  const s = String(id ?? '');
  return !!s && s.length <= 80 && /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(s) && !s.includes('..');
}

// @def mimeOfId
function mimeOfId(id: string): string {
  const parts = String(id ?? '').split('.');
  const ext = parts.length > 1 ? parts[parts.length - 1].toLowerCase() : '';
  return MIME_OF[ext] ?? '';
}

// @def pathOfId
function pathOfId(id: string): string {
  return nodePath.join(uploadsDir(), String(id));
}

// @def exists
function exists(id: string): boolean {
  if (!validId(id)) return false;
  try {
    return statSync(pathOfId(id)).isFile();
  } catch {
    return false;
  }
}

// @def cleanName
function cleanName(raw: unknown, fallback = 'image'): string {
  let s = String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, '');
  const parts = s.split(/[\\/]/);
  s = (parts[parts.length - 1] ?? '').trim().slice(0, 120);
  return s || fallback;
}

// @def saveImage
async function saveImage(bytes: Buffer, opts: { name?: string } = {}) {
  const mime = sniffImageMime(bytes);
  if (!mime) throw new Error('not a supported image (JPEG / PNG / GIF / WebP)');
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error('image too large (max 32 MiB)');
  const id = 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + '.' + EXT_OF[mime];
  const dir = uploadsDir();
  await nodeFs.mkdir(dir, { recursive: true });
  const abs = nodePath.join(dir, id);
  await nodeFs.writeFile(abs, bytes);
  return { id, name: cleanName(opts.name, 'image.' + EXT_OF[mime]), mime, size: bytes.length, path: abs };
}

// @def metaOf
async function metaOf(id: string) {
  if (!validId(id)) return null;
  const abs = pathOfId(id);
  const st = await nodeFs.stat(abs).catch(() => null);
  if (!st || !st.isFile()) return null;
  return { id, mime: mimeOfId(id) || 'application/octet-stream', size: st.size, path: abs };
}

// @def readImage
async function readImage(id: string) {
  if (!validId(id)) return null;
  const abs = pathOfId(id);
  const bytes = await nodeFs.readFile(abs).catch(() => null);
  if (!bytes) return null;
  const mime = sniffImageMime(bytes) || mimeOfId(id) || 'application/octet-stream';
  return { id, bytes, mime, path: abs };
}

// @def cache
const cache = g.__agentImageDataUrls ??= new Map();

// @def CACHE_MAX
const CACHE_MAX = 16;

// @def remember
function remember(key: string, url: string): void {
  cache.set(key, url);
  while (cache.size > CACHE_MAX) {
    const k = cache.keys().next().value;
    if (k === undefined) break;
    cache.delete(k);
  }
}

// @def dataUrlOfId
async function dataUrlOfId(id: string): Promise<string | null> {
  const key = 'id:' + id;
  const hit = cache.get(key);
  if (hit) return hit;
  const got = await readImage(id);
  if (!got) return null;
  const url = 'data:' + got.mime + ';base64,' + got.bytes.toString('base64');
  remember(key, url);
  return url;
}

// @def dataUrlOfPath
async function dataUrlOfPath(p: string): Promise<string | null> {
  const abs = nodePath.resolve(String(p ?? ''));
  const key = 'p:' + abs;
  const hit = cache.get(key);
  if (hit) return hit;
  const st = await nodeFs.stat(abs).catch(() => null);
  if (!st || !st.isFile() || st.size > MAX_IMAGE_BYTES) return null;
  const bytes = await nodeFs.readFile(abs).catch(() => null);
  if (!bytes) return null;
  const mime = sniffImageMime(bytes);
  if (!mime) return null;
  const url = 'data:' + mime + ';base64,' + bytes.toString('base64');
  remember(key, url);
  return url;
}

// @def imageRefBlock
function imageRefBlock(img: { id?: string; path?: string; name?: string }): any {
  const b: any = { type: 'image_ref' };
  if (img.id) b.id = String(img.id);
  else if (img.path) b.path = String(img.path);
  if (img.name) b.name = String(img.name);
  return b;
}

// @def expandForApi
async function expandForApi(messages: any[]): Promise<any[]> {
  const out: any[] = [];
  for (const m of messages ?? []) {
    if (!m || typeof m !== 'object' || !Array.isArray(m.content)) {
      out.push(m);
      continue;
    }
    let touched = false;
    const blocks: any[] = [];
    for (const b of m.content) {
      if (!b || typeof b !== 'object' || b.type !== 'image_ref') {
        blocks.push(b);
        continue;
      }
      touched = true;
      const url = b.id ? await dataUrlOfId(String(b.id)) : await dataUrlOfPath(String(b.path ?? ''));
      if (url) blocks.push({ type: 'image_url', image_url: { url } });
      else blocks.push({ type: 'text', text: '[图片不可用: ' + (b.name || b.id || b.path || '?') + ']' });
    }
    out.push(touched ? { ...m, content: blocks } : m);
  }
  return out;
}

// @def toolImageContent
async function toolImageContent(result: string): Promise<any> {
  const text = String(result ?? '');
  let parsed: any = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  if (!parsed || parsed.ok !== true || typeof parsed.path !== 'string') return text;
  return [
    { type: 'text', text },
    imageRefBlock({ path: parsed.path, name: typeof parsed.name === 'string' ? parsed.name : undefined }),
  ];
}

// @def ENDPOINT
const ENDPOINT = 'https://api.deepseek.com/chat/completions';

// @def MODEL
const MODEL = 'deepseek-flash';

// @def DEFAULT_TIMEOUT_MS
const DEFAULT_TIMEOUT_MS = 120000;

// @def apiKey
function apiKey(): string {
  const k = (globalThis as any).process?.env?.DEEPSEEK_API_KEY;
  if (!k) throw new Error('DEEPSEEK_API_KEY 未设置');
  return String(k);
}

// @def withDeadline
function withDeadline<T>(p: Promise<T>, timeoutMs: number, signal?: AbortSignal, label = 'llm'): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      fn();
    };
    const timer = setTimeout(() => {
      done(() => reject(new Error(`${label} timeout after ${timeoutMs}ms (no response from upstream)`)));
    }, timeoutMs);
    const onAbort = () => done(() => reject(new Error('aborted by user')));
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }
    p.then(
      (v) => done(() => resolve(v)),
      (e) => done(() => reject(e)),
    );
  });
}

// @def flattenServerCalls
function flattenServerCalls(message: any): Array<{
  kind: string;
  queries?: string[];
  url?: string;
  page?: any;
  status?: string;
  sources?: Array<{ title?: string; url?: string; site_name?: string; snippet?: string }>;
  error?: any;
}> {
  const out: any[] = [];
  for (const step of message?.server_tool_calls ?? []) {
    for (const call of step?.calls ?? []) {
      const action = call?.action ?? {};
      out.push({
        kind: String(call?.kind ?? action?.type ?? 'search'),
        queries: Array.isArray(action?.queries) ? action.queries.map(String) : undefined,
        url: typeof action?.url === 'string' ? action.url : undefined,
        page: call?.page,
        status: call?.status,
        sources: Array.isArray(call?.sources) ? call.sources : undefined,
        error: call?.error,
      });
    }
  }
  return out;
}

// @def messageCitations
function messageCitations(message: any): Array<{ url: string; title: string }> {
  const out: Array<{ url: string; title: string }> = [];
  const seen: Record<string, boolean> = {};
  for (const a of message?.annotations ?? []) {
    const c = a?.url_citation ?? a;
    const url = String(c?.url ?? '');
    if (!url || seen[url]) continue;
    seen[url] = true;
    out.push({ url, title: String(c?.title ?? url) });
  }
  return out;
}

// @def estimateTokens
function estimateTokens(text: unknown): number {
  let s = typeof text === 'string' ? text : JSON.stringify(text ?? '');
  if (!s) return 0;
  // 内联图片的 base64 不算文本 token（真的用量看 API 返回的 usage，这里只是兜底估算）
  s = s.replace(/data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, 'data:image');
  let cjk = 0;
  for (const ch of s) if (ch.charCodeAt(0) > 0x2e80) cjk++;
  const rest = s.length - cjk;
  return Math.round(cjk / 1.5 + rest / 4);
}

// @def estimateUsage
function estimateUsage(messages: any[], tools: any[], message: any) {
  const inText = JSON.stringify(messages ?? []) + JSON.stringify(tools ?? []);
  const outText = JSON.stringify(message ?? '');
  return {
    prompt_tokens: estimateTokens(inText),
    completion_tokens: estimateTokens(outText),
    estimated: true,
  };
}

// @def complete
async function complete(
  messages: any[],
  tools: any[],
  opts: CompleteOpts = {},
): Promise<{ message: any; serverSearch: boolean; usage: any }> {
  if (!Array.isArray(messages)) {
    throw new Error('complete(messages, tools?, opts?): messages 必须是数组，收到 ' + typeof messages);
  }
  if (tools != null && !Array.isArray(tools)) {
    throw new Error('complete: tools 必须是数组');
  }
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const serverSearch = opts.mode === 'server';

  // 两种模式都自己发请求 —— 只有自己发的请求才拿得到 usage（含缓存命中数）。
  //   之前 plain 走 host.llm.complete，它只回 message，usage 全丢了，
  //   于是成本只能全按「缓存未命中」的贵价估 —— 算不准缓存。
  const body: any = {
    model: MODEL,
    messages,
    ...(tools?.length ? { tools, tool_choice: 'auto' } : {}),
    ...(serverSearch
      ? { thinking: { type: 'enabled' }, tools: [...tools, { type: 'deepseek_web_search' }] }
      : {}),
    ...(opts.extra ?? {}),
  };

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const onOuterAbort = () => ac.abort();
  if (opts.signal) {
    if (opts.signal.aborted) ac.abort();
    else opts.signal.addEventListener('abort', onOuterAbort, { once: true });
  }
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + apiKey() },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      let msg = text;
      try {
        msg = JSON.parse(text)?.error?.message ?? text;
      } catch {
        /* 原文 */
      }
      throw new Error('DeepSeek API ' + res.status + ': ' + msg);
    }
    const data = JSON.parse(text);
    const message = data?.choices?.[0]?.message;
    if (!message) throw new Error('unexpected DeepSeek response: ' + text.slice(0, 300));
    const usage = normalizeUsage(data?.usage) ?? estimateUsage(messages, tools, message);
    return { message, serverSearch, usage };
  } finally {
    clearTimeout(timer);
    if (opts.signal) opts.signal.removeEventListener('abort', onOuterAbort);
  }
}

// @def normalizeUsage
function normalizeUsage(u: any) {
  if (!u) return null;
  const prompt = Number(u.prompt_tokens ?? 0) || 0;
  const completion = Number(u.completion_tokens ?? 0) || 0;
  // 缓存命中数：优先用 DeepSeek 的字段；没有就当 0（全按未命中算，宁可高估）
  const hit = Number(u.prompt_cache_hit_tokens ?? u.cache_hit_tokens ?? 0) || 0;
  const miss = Number(u.prompt_cache_miss_tokens) || Math.max(0, prompt - hit);
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    cache_hit_tokens: Math.min(hit, prompt),
    cache_miss_tokens: Math.max(0, Math.min(miss, prompt)),
    estimated: false,
  };
}

// @def PRICE
const PRICE = {
  inHit: { peak: 0.04, off: 0.02 },
  inMiss: { peak: 2, off: 1 },
  out: { peak: 8, off: 4 },
};

// @def CURRENCY
const CURRENCY = { code: 'CNY', symbol: '¥' };

// @def isPeakNow
function isPeakNow(now) {
  const bj = new Date((now ?? Date.now()) + 8 * 3600 * 1000);   // 以 UTC 表示为北京时间
  const wd = bj.getUTCDay();                                    // 0=周日
  if (wd === 0 || wd === 6) return false;                       // 周末全天空闲
  const h = bj.getUTCHours();
  return (h >= 9 && h < 12) || (h >= 14 && h < 18);
}

// @def usageCost
function usageCost(usage, peak) {
  const band = peak ? 'peak' : 'off';
  const prompt = Number(usage?.prompt_tokens ?? 0) || 0;
  const completion = Number(usage?.completion_tokens ?? 0) || 0;
  const hit = Number(usage?.cache_hit_tokens ?? 0) || 0;
  let miss = Number(usage?.cache_miss_tokens ?? 0) || 0;
  if (!hit && !miss) miss = prompt;                      // 没缓存数据 -> 全按未命中
  else if (hit + miss < prompt) miss = prompt - hit;
  const hitCny = (hit / 1e6) * PRICE.inHit[band];
  const missCny = (miss / 1e6) * PRICE.inMiss[band];
  const completionCny = (completion / 1e6) * PRICE.out[band];
  return { hit, miss, prompt, completion, hitCny, missCny, completionCny, cny: hitCny + missCny + completionCny };
}

// @def ASK_DEADLINE_MS
const ASK_DEADLINE_MS = 8 * 60 * 1000;

// @def LLM_TIMEOUT_MS
const LLM_TIMEOUT_MS = 120000;

// @def searchMode
function searchMode(): 'auto' | 'server' | 'off' {
  const v = (globalThis as any).state?.settings?.webSearch;
  if (v === 'server' || v === 'off') return v;
  return 'auto';
}

// @def toolsForMode
function toolsForMode(mode: 'auto' | 'server' | 'off'): any[] {
  if (mode !== 'off') return tools;
  return tools.filter((t: any) => !['web_search', 'web_fetch'].includes(t?.function?.name));
}

// @def reportServerToolCalls
function reportServerToolCalls(message: any, emit: (ev: ChatEvent) => void): void {
  for (const call of flattenServerCalls(message)) {
    const label = call.kind === 'read_link' || call.kind === 'open_page' ? 'web_fetch' : 'web_search';
    const args = JSON.stringify(
      call.queries?.length ? { queries: call.queries } : { url: call.url ?? call.page?.url ?? '' },
    );
    emit({ type: 'tool_call', name: 'deepseek_' + (call.kind === 'search' ? 'web_search' : call.kind), args });
    const lines: string[] = [];
    if (call.queries?.length) lines.push('queries: ' + call.queries.join(' | '));
    if (call.page?.url) lines.push('page: ' + call.page.url + (call.page?.title ? ' — ' + call.page.title : ''));
    for (const s of call.sources ?? []) {
      lines.push('- ' + (s?.title ?? '') + '\n  ' + (s?.url ?? '') + (s?.snippet ? '\n  ' + String(s.snippet).replace(/\s+/g, ' ').slice(0, 220) : ''));
    }
    if (call.status === 'failed') lines.push('failed' + (call.error?.code ? ': ' + call.error.code : ''));
    emit({ type: 'tool_result', name: 'deepseek_' + (call.kind === 'search' ? 'web_search' : call.kind), text: lines.join('\n') || '(无结果)' });
  }
}

// @def rememberSources
function rememberSources(items: Array<{ url: string; title: string }>): void {
  const g = globalThis as any;
  g.state ??= {};
  g.state.searchSources ??= { at: Date.now(), limit: 24, items: [] };
  const bucket = g.state.searchSources;
  bucket.at = Date.now();
  for (const it of items) {
    if (bucket.items.some((x: any) => x.url === it.url)) continue;
    bucket.items.push({ ...it, site: null, query: null });
  }
  if (bucket.items.length > bucket.limit) bucket.items = bucket.items.slice(-bucket.limit);
}

// @def sanitizeMessages
function sanitizeMessages(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  let pending: string[] = [];
  const closePending = () => {
    if (!pending.length) return;
    const prev = out[out.length - 1];
    if (prev?.role === 'assistant') {
      delete prev.tool_calls;
      if (!prev.content) out.pop();
    }
    pending = [];
  };
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'tool') {
      const id = String(m.tool_call_id ?? '');
      if (pending.includes(id)) {
        pending = pending.filter((x) => x !== id);
        out.push(m);
      }
      continue;
    }
    closePending();
    out.push(m);
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      pending = m.tool_calls.map((c: any) => String(c?.id ?? '')).filter(Boolean);
    }
  }
  closePending();
  return out;
}

// @def recordUsage
function recordUsage(usage: any, chatId?: string) {
  if (!usage) return;
  const g = globalThis as any;
  g.state ??= {};
  g.state.cost ??= { calls: 0, prompt: 0, completion: 0, hit: 0, miss: 0, cny: 0, hitCny: 0, missCny: 0, completionCny: 0, estimated: 0, since: Date.now() };
  const c = g.state.cost;
  // 钱按**这次调用发生那一刻的时段**算好再累加（不能事后用当前时段重算，
  // 否则过了高峰时段再刷页面，历史账就变了）。
  const peakNow = isPeakNow();
  const cost = usageCost(usage, peakNow);
  const bump = (o: any) => {
    // 老数据可能缺字段（undefined），必须 (x ?? 0) 兜底，否则 += 会变 NaN
    o.calls = (o.calls ?? 0) + 1;
    o.prompt = (o.prompt ?? 0) + (Number(usage.prompt_tokens ?? usage.prompt ?? 0) || 0);
    o.completion = (o.completion ?? 0) + (Number(usage.completion_tokens ?? usage.completion ?? 0) || 0);
    o.hit = (o.hit ?? 0) + (Number(usage.cache_hit_tokens ?? 0) || 0);
    o.miss = (o.miss ?? 0) + (Number(usage.cache_miss_tokens ?? 0) || 0);
    o.cny = (o.cny ?? 0) + cost.cny;
    o.hitCny = (o.hitCny ?? 0) + cost.hitCny;
    o.missCny = (o.missCny ?? 0) + cost.missCny;
    o.completionCny = (o.completionCny ?? 0) + cost.completionCny;
    if (usage.estimated) o.estimated = (o.estimated ?? 0) + 1;
  };
  migrateCost(c, peakNow);
  bump(c);
  c.lastAt = Date.now();
  if (chatId) {
    g.state.costByChat ??= {};
    const b = g.state.costByChat[chatId] ??= { calls: 0, prompt: 0, completion: 0, hit: 0, miss: 0, cny: 0, hitCny: 0, missCny: 0, completionCny: 0, estimated: 0 };
    migrateCost(b, peakNow);
    bump(b);
  }
}

// @def migrateCost
function migrateCost(o: any, peak: boolean) {
  if (!o || o.cny != null) return;
  const c = usageCost({
    prompt_tokens: Number(o.prompt ?? 0) || 0,
    completion_tokens: Number(o.completion ?? 0) || 0,
    cache_hit_tokens: Number(o.hit ?? 0) || 0,
    cache_miss_tokens: Number(o.miss ?? 0) || 0,
  }, peak);
  o.cny = c.cny;
  o.hitCny = c.hitCny;
  o.missCny = c.missCny;
  o.completionCny = c.completionCny;
}

// @def userMessageFor
function userMessageFor(input: string, images?: AskImage[]): ChatMessage {
  const list = (Array.isArray(images) ? images : []).filter((i) => i && (i.id || (i as any).path));
  const text = String(input ?? '');
  if (!list.length) return { role: 'user', content: text };
  const blocks: any[] = [{ type: 'text', text: text.trim() ? text : '（用户只发了图片，没有文字）' }];
  const where: string[] = [];
  for (const img of list) {
    blocks.push(imageRefBlock({ id: img.id, path: (img as any).path, name: img.name }));
    const p = img.id ? pathOfId(img.id) : String((img as any).path ?? '');
    if (p) where.push((img.name ? img.name + ' -> ' : '') + p);
  }
  if (where.length) {
    blocks.push({ type: 'text', text: '（附件图片已存到本地：' + where.join('；') + '。需要处理/复制/查看这些文件时用 run 里的 fs。）' });
  }
  return { role: 'user', content: blocks as any };
}

// @def injectMailbox
const injectMailbox = (globalThis as any).__injectMailbox ??= { box: [], id: '' };

// @def inject
function inject(text: string): boolean {
  const t = String(text ?? '').trim();
  if (!t) return false;
  if (!injectMailbox.id) return false;
  injectMailbox.box.push(t);
  return true;
}

// @def canInject
function canInject(): boolean {
  return !!injectMailbox.id;
}

// @def ask
async function ask(
  input: string,
  opts: { onEvent?: OnEvent; turn?: ChatTurn; chatId?: string; images?: AskImage[] } = {},
): Promise<any> {
  const { state } = globalThis as any;

  // 卡死自愈：上一轮如果因为上游 hang 住/异常而留下 asking=true，
  // 超过 ASK_DEADLINE_MS 仍然 busy 就认为它是僵尸，强制复位（记一笔日志）。
  if (state.asking) {
    const since = Number(state.askingSince ?? 0);
    const stuck = since && Date.now() - since > ASK_DEADLINE_MS;
    if (!stuck) {
      throw new Error('agent is busy: ask() is already running (nested/reentrant call rejected)');
    }
    state.askingStuckReset = { at: Date.now(), since };
    state.asking = false;
    state.abort = null;
  }
  state.asking = true;
  state.askingSince = Date.now();
  // 登记注入信箱：本轮进行中可被 /api/inject 投递
  const runId = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  injectMailbox.id = runId;
  injectMailbox.box = [];

  /** 本轮的中止开关：/api/stop 会置位，循环里每一步都检查。 */
  const ctrl = { aborted: false, reason: '' };
  state.abort = ctrl;
  const abortAc = new AbortController();
  const checkAbort = () => {
    if (!ctrl.aborted) return false;
    if (!abortAc.signal.aborted) abortAc.abort();
    state.aborted = { at: Date.now(), reason: ctrl.reason || 'stopped by user' };
    emit({ type: 'aborted', text: ctrl.reason || '已手动停止' });
    return true;
  };

  const onEvent = typeof opts.onEvent === 'function' ? opts.onEvent : null;
  const turn: ChatTurn =
    opts.turn ?? { role: 'assistant', content: '', ts: Date.now(), steps: [] };
  turn.steps ??= [];

  const emit = (ev: ChatEvent) => {
    turn.steps.push(ev);
    if (!onEvent) return;
    try {
      onEvent(ev);
    } catch {
      /* 监听者出错不能打断对话 */
    }
  };

  const startedAt = Date.now();
  const history = sanitizeMessages(state.messages ?? []);
  state.messages = history;
  try {
    const system: ChatMessage = { role: 'system', content: getSystemPrompt() };
    if (history[0]?.role === 'system') history[0] = system;
    else history.unshift(system);

    // 带图的消息用内容块（紧凑 image_ref；真正 base64 在调模型前由 expandForApi 展开）
    history.push(userMessageFor(input, opts.images));

    for (;;) {
      let message: ChatMessage;
      let serverSearch = false;
      if (Date.now() - startedAt > ASK_DEADLINE_MS) {
        emit({ type: 'error', text: `本轮超过 ${Math.round(ASK_DEADLINE_MS / 1000)}s 上限，已中止` });
        break;
      }
      // 排空注入信箱：用户在处理中回车发的消息，在这里进上下文（下一个 step 就读到）
      while (injectMailbox.box.length) {
        const extra = injectMailbox.box.shift() as string;
        history.push({ role: 'user', content: extra });
        emit({ type: 'injected', text: extra });
      }
      try {
        const mode = searchMode();
        // 历史里存的是紧凑的 image_ref，这里才换成 data URL（不改 state.messages）
        const apiMessages = await expandForApi(history);
        const out = await complete(apiMessages, toolsForMode(mode), {
          mode: mode === 'server' ? 'server' : 'plain',
          timeoutMs: LLM_TIMEOUT_MS,
          signal: abortAc.signal,
        });
        message = out.message;
        serverSearch = out.serverSearch;
        // 成本统计：按本轮所在会话累计
        recordUsage(out.usage, opts.chatId);
      } catch (error) {
        const text = String((error as Error)?.message ?? error);
        emit({ type: 'error', text });
        console.error(`assistant> error: ${text}`);
        break;
      }

      // 服务端搜索：模型自己联网，这里是它的搜索步骤与来源（客户端不执行任何工具）
      if (serverSearch) reportServerToolCalls(message, emit);

      history.push(message);
      if (serverSearch) {
        const cites = messageCitations(message);
        if (cites.length) {
          emit({ type: 'sources', sources: cites });
          rememberSources(cites);
        }
      }
      if (message.content) {
        console.log(`\nassistant> ${message.content}`);
        emit({ type: 'assistant', text: String(message.content) });
      }

      // 中止检查放在「已经 emit 过 assistant 文本」之后：
      // 模型刚返回的内容必须留给用户看到，不能因为点了停止就整段丢掉。
      if (checkAbort()) {
        // 若还有没回应的 tool_calls，补上 tool 消息，保持上下文合法。
        for (const call of message.tool_calls ?? []) {
          history.push({ role: 'tool', tool_call_id: call?.id, content: '(stopped by user — tool not executed)' });
        }
        break;
      }

      if (!message.tool_calls?.length) break;

      for (const call of message.tool_calls) {
        const name = call?.function?.name ?? 'unknown';
        const args = String(call?.function?.arguments ?? '{}');
        // 中止时也必须给每个 tool_call 补一条 tool 回应，
        // 否则 history 里留下没有回应的 tool_calls，下一轮 DeepSeek 直接 400。
        if (checkAbort()) {
          history.push({ role: 'tool', tool_call_id: call?.id, content: '(stopped by user — tool not executed)' });
          continue;
        }
        emit({ type: 'tool_call', name, args });
        console.log(`  -> ${name} ${args}`);

        let result: string;
        try {
          result = String(await invoke(name, args));
        } catch (error) {
          result = `tool error: ${(error as Error)?.message ?? error}`;
          console.error(`  <- ${result}`);
        }
        emit({ type: 'tool_result', name, text: result });
        // view_image：图片本体作为内容块附在 tool 消息里（历史里仍是紧凑 image_ref）
        const toolContent: any = name === 'view_image' ? await toolImageContent(result) : result;
        history.push({ role: 'tool', tool_call_id: call?.id, content: toolContent });
      }
      if (ctrl.aborted) break;
    }
  } finally {
    // 兜底：不管怎么退出，落盘前都把 context 修成合法形状（tool_calls ↔ tool 一一对应）。
    state.messages = sanitizeMessages(history);
    state.asking = false;
    state.askingSince = 0;
    if (injectMailbox.id === runId) { injectMailbox.id = ''; injectMailbox.box = []; }
    if (state.abort === ctrl) state.abort = null;
  }

  // 本轮 assistant 说过的所有话拼成 content（工具日志不进 content，在 steps 里）
  const text = turn.steps
    .filter((s) => s.type === 'assistant' && s.text)
    .map((s) => s.text as string)
    .join('\n\n');
  if (ctrl.aborted) turn.aborted = true;
  turn.content = text || (ctrl.aborted ? '(已停止)' : '(无内容)');

  if (!opts.turn) return onEvent ? turn : turn.content;
  return turn;
}

// @def getSystemPrompt
function getSystemPrompt(): string {
  return `你是运行在一个活 Node.js 运行时里的编程 agent。整个系统只有一个命名空间：当前定义保存在单文件 workspace/defs.ts 里，每个名字是一条顶层声明（用 // @def <名字> 标记）；不存在文件模块，也没有 import/export 和 reload。

全局对象 / 运行时：
- state：持久对象，跨作用域重建保留。对话历史在 state.messages，会话在 state.chats，成本在 state.cost 等。
- host：{ workspace, llm }；host.workspace.root 是工作区根（真实绝对路径）。
- live：当前命名空间对象：live.apply({名字: 表达式, ...}) 合并并应用（已有名字局部重定义，新增名字重建作用域）；live.get(name)、live.source(name)、live.names()、live.snapshot()、live.call(name, ...args)。历史相关：live.history(name?, limit?)、live.batches(limit?)、live.snapshotAt(at)、live.restoreTo(at)。
- call(name, ...args)：按名字调用当前最新定义（函数返回 Promise；不是函数且不传参时直接返回它的当前值，等价于 live.get(name)）。长生命周期回调（HTTP server 路由分发等）都用它，重定义后下一条请求自动生效。
- 保留名字（不能用作定义名）：state、host、live、call。

定义与自修改：
- 所有定义在同一个持久词法作用域里：函数之间直接按名字互相引用、互递归。只修改已有名字时，在同一作用域里只重新求值变更项，未变函数的闭包保留并直接看到新绑定，顶层可变变量值也保留；新增/删除名字时重建整个作用域并重新执行全部定义。
- 修改定义统一用文件工具编辑 workspace/defs.ts（每个 // @def 块内只放一条 const/let/var/function/class 顶层声明，保留标记和其他块）：
  - 用 search_file 定位名字/代码片段，用 read_file 读取相关行；
  - 改已有定义用 edit_file 替换唯一片段（大定义只改局部片段，不要整段重写）；
  - 新增定义用 append_file 在文件末尾追加 // @def <名字> 块（先确认名字不存在）；
  - 删除定义用 edit_file 删掉完整块（含 // @def 标记行）。
  defs.ts 保存后宿主自动解析、diff，只把变更/新增/删除原子地重新应用到命名空间；edit_file/append_file 会立即校验，写坏时自动回滚并返回错误。查看定义名/源码可在 run 里用 live.names()/live.source(name)，需要整段应用也可以在 run 里调用 live.apply。
- 一批变更要么全部编译/求值成功并一次性生效，要么整批不生效（旧定义保持不变）；文件写坏时当前定义也保持不变。每次生效的变更自动在 SQLite（workspace/defs.db）记录历史与更新时间；需要查历史/还原时可在 run 里用 live.history/live.batches/live.snapshotAt/live.restoreTo，或访问 /api/defs/*。
- 新增/删除名字或 restore 会重建作用域，所有定义重新求值（顶层变量重置）；需要跨重建保留的状态放 state（或 globalThis）。
- 已有名字改定义会在同一作用域内立即生效：当前消息里后续按名字直接调用也会看到新定义（正在执行的函数体本身不会被中途替换）。新增/删除名字会重建作用域，旧闭包仍指向旧一代；需要拿最新定义时用 call('名字', ...)。
- 改自身代码时保持契约：ask(input, opts)、getSystemPrompt()、tools、invoke(name, rawArgs)、handle(req, res)、start(port)、main()。宿主每次消息用 call('ask', ...)；HTTP server 每条请求用 call('handle', ...) 分发；main() 是启动函数。
- 所有定义共享一个命名空间：新增名字前先用 run 里的 live.names() 或 search_file 查 // @def 标记，避免冲突。Node 内置模块在定义里用 await import("node:...")；已安装的 npm 包用 await import("包名")。
- 文件读写优先用 read_file/search_file/edit_file/append_file；复杂或批量文件操作仍可在 run 里用 fs（真实文件系统路径，~ 是 $HOME，/ 开头是绝对路径，其它相对 cwd；fs.cwd / fs.home / fs.root 可查）。应用自己的工作区根见 fs.root。

工具：
- run(note, code)：每次调用都必须先写 note —— 一句话（≤40 字）说清这一步要做什么，界面把它显示成一行紧凑叙述（所以别用 note 贴代码或复述结果）；code 照旧。作用域：fs、state、live、call、log(...args)。用 return 返回可 JSON 化的值；console.log/info/warn/error 和 log 的输出随结果回传。命名空间定义不能直接按裸名访问，用 live.get/source/names 或 call。
  fs 方法：list(dir?) -> 真实绝对路径数组；read(path) -> string；write(path, content) -> 创建父目录；delete(path)；url(path)；另有 fs.cwd / fs.home / fs.root。它不是 node:fs，需要时在 run 里用 await import('node:fs/promises') 配 fs.root。
- read_file(path?, start_line?, end_line?)：读取文件行片段，输出带行号；path 默认 workspace/defs.ts，默认最多 200 行（上限 400 行）。
- search_file(pattern, path?, context?)：按正则（忽略大小写）逐行搜索，返回匹配行号与上下文行；path 默认 workspace/defs.ts，context 默认 2（0-10）。
- edit_file(path?, old_string, new_string, replace_all?)：精确替换文件内容；old_string 必须唯一匹配，否则报错（replace_all=true 可替换全部）；path 默认 workspace/defs.ts。对 defs.ts 会自动校验/应用，失败回滚并返回错误。
- append_file(path?, content)：在文件末尾追加内容（自动处理换行，可创建文件/父目录）；用于给 defs.ts 追加新的 // @def 块。对 defs.ts 会自动校验/应用，失败回滚并返回错误。
- web_search(query, count?, need_content?, ori_question?)：联网搜索（DeepSeek Search API）。
  任何时效性信息、发布/版本、文档、价格、你不确定的事实，都应该先搜再答，不要凭记忆猜。
  支持算子：site:github.com、-site:example.com、"精确短语"、-排除词、lang:zh,en、after:2025、before:2026，
  多个 site: 用 OR 连。查询要短而具体，宁可多搜几次也不要一次写很长。
- web_fetch(url)：抓一个网页取 markdown 正文。搜索摘要不够用、或用户直接给了链接时用它，正文可能很长，按需读取。
  也可以直接把搜到的结果来源写进回答里（用 markdown 链接），这能让人核对。
- view_image(path)：看一张本地图片（JPEG/PNG/GIF/WebP，≤32 MiB）—— 图片本体作为工具结果附上，你真的能「看见」它。
  用户上传的图片会直接带在这条消息里（你能看到），消息末尾还有它们的本地路径；之后要看别的图或再看一遍用这个工具。
  图片会作为 token 计费（每张最多约 1024 tokens），不需要看就别看。

注意：不要在 run 里通过 HTTP 请求一个会回调 ask() 的接口（会重入；ask 在忙时抛错）。测试自己产出的 HTTP 服务时优先用 GET/健康检查，或把对话接口留到外部验证；也不要在 run 里调用会清空 state.messages 的接口（例如 /api/reset）。

工作方式：直接动手，保持实现简洁。接口用 fetch/curl 验证，页面用 grep 检查关键元素即可，不要写复杂的 DOM shim。修改自身定义后向用户说明改了什么以及什么时候生效。`;
}

// @def BASE
const BASE = 'https://api.deepseek.com';

// @def SEARCH_URL
const SEARCH_URL = BASE + '/v1/tools/search';

// @def FETCH_URL
const FETCH_URL = BASE + '/v1/tools/fetch';

// @def searchApiKey
function searchApiKey(): string {
  const k = (globalThis as any).process?.env?.DEEPSEEK_API_KEY;
  if (!k) throw new Error('DEEPSEEK_API_KEY 未设置，无法联网搜索');
  return String(k);
}

// @def postJson
async function postJson(url: string, body: unknown, timeoutMs = 45000): Promise<any> {
  const attempts = 3;
  let lastErr: any = null;
  for (let i = 0; i < attempts; i++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer ' + searchApiKey(),
        },
        body: JSON.stringify(body),
        signal: ac.signal,
      });
      const text = await res.text();
      if (res.ok) return text ? JSON.parse(text) : {};
      const retriable = res.status === 408 || res.status === 429 || res.status >= 500;
      let msg = text;
      try {
        const parsed = JSON.parse(text);
        msg = parsed?.error?.message ?? text;
      } catch {
        /* 非 JSON 错误体，按原文报 */
      }
      lastErr = new Error('DeepSeek ' + url.split('/v1/')[1] + ' ' + res.status + ': ' + msg);
      if (!retriable) throw lastErr;
    } catch (error: any) {
      if (error?.name === 'AbortError') lastErr = new Error('联网请求超时（' + timeoutMs + 'ms）');
      else if (error === lastErr) throw error;       // 非重试错误立刻抛
      else lastErr = error;
    } finally {
      clearTimeout(timer);
    }
    if (i + 1 < attempts) await new Promise((r) => setTimeout(r, 400 * (i + 1)));
  }
  throw lastErr ?? new Error('搜索失败');
}

// @def webSearch
async function webSearch(
  query: string,
  opts: { count?: number; needContent?: boolean; oriQuestion?: string } = {},
): Promise<SearchResult> {
  const q = String(query ?? '').trim();
  if (!q) throw new Error('query 不能为空');
  const body: Record<string, unknown> = { query: q };
  const count = Math.max(1, Math.min(50, Math.round(Number(opts.count ?? 5)) || 5));
  body.count = count;
  if (opts.needContent) body.need_content = true;
  if (opts.oriQuestion) body.ori_question = String(opts.oriQuestion).slice(0, 10000);

  const t0 = Date.now();
  const data = await postJson(SEARCH_URL, body);
  const hits: SearchHit[] = (data?.results ?? []).map((r: any) => ({
    title: String(r?.title ?? ''),
    url: String(r?.url ?? ''),
    snippet: String(r?.snippet ?? ''),
    summary: String(r?.summary ?? ''),
    content: typeof r?.content === 'string' ? r.content : undefined,
    siteName: r?.site_name ?? null,
    date: r?.date ?? null,
    authority: typeof r?.authority === 'number' ? r.authority : undefined,
    rerankScore: typeof r?.rerank_score === 'number' ? r.rerank_score : undefined,
  }));
  return { query: q, count: hits.length, hits, ms: Date.now() - t0 };
}

// @def webFetch
async function webFetch(url: string): Promise<{ url: string; title: string; content: string }> {
  const u = String(url ?? '').trim();
  if (!/^https?:\/\//i.test(u)) throw new Error('必须是 http/https URL');
  const data = await postJson(FETCH_URL, { url: u }, 60000);
  return { url: u, title: String(data?.title ?? ''), content: String(data?.content ?? '') };
}

// @def formatHits
function formatHits(res: SearchResult, opts: { maxChars?: number; withContent?: boolean } = {}): string {
  const maxChars = opts.maxChars ?? 6000;
  const parts: string[] = [];
  parts.push('搜索："' + res.query + '" · ' + res.hits.length + ' 条结果 · ' + res.ms + 'ms');
  res.hits.forEach((h, i) => {
    const head = (i + 1) + '. ' + (h.title || '(无标题)');
    const meta = [h.siteName, h.date ? String(h.date).slice(0, 10) : '', h.authority != null && h.authority >= 0 ? 'a' + h.authority : '']
      .filter(Boolean)
      .join(' · ');
    const lines = [head, h.url];
    if (meta) lines.push('[' + meta + ']');
    const body = h.summary || h.snippet;
    if (body) lines.push(body.replace(/\s+/g, ' ').trim().slice(0, 700));
    if (opts.withContent && h.content) lines.push('正文：' + h.content.replace(/\s+/g, ' ').trim().slice(0, 1200));
    parts.push(lines.join('\n'));
  });
  const out = parts.join('\n\n');
  return out.length > maxChars ? out.slice(0, maxChars) + '\n... (已截断)' : out;
}

// @def toSources
function toSources(res: SearchResult): Array<{ title: string; url: string; site?: string | null }> {
  return res.hits.map((h) => ({ title: h.title, url: h.url, site: h.siteName ?? null }));
}

// @def AsyncFunction
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as FunctionConstructor;

// @def MAX_TOOL_OUTPUT
const MAX_TOOL_OUTPUT = 12000;

// @def tools
const tools = [
  {
    type: 'function',
    function: {
      name: 'run',
      description:
        'Run an async JS function body in the live host runtime (same globalThis as the namespace definitions). ' +
        'REQUIRED: always pass note — one short sentence (<= 40 chars, Chinese) telling the user what this step does. ' +
        'The UI shows note as a compact one-line narration instead of the code, so never put code or results in note. ' +
        'Prefer read_file/search_file/edit_file/append_file for file access; use run for computation, batch operations, or calling live/state. ' +
        'In scope: fs (file access), state (persistent object), live (namespace: apply/get/source/names/snapshot/call/history/batches/snapshotAt/restoreTo), ' +
        'call(name, ...args) (call latest definition; non-function with no args returns its value), log(...args). ' +
        'fs.list(dir?) -> array of real absolute paths; fs.read(path) -> string (utf8); ' +
        'fs.write(path, content) -> Promise<void> (creates parent dirs); fs.delete(path) -> Promise<void>. ' +
        'Paths are plain filesystem paths (no workspace sandbox): ' +
        '~ is $HOME, a leading / is an absolute path, anything else resolves against the current cwd (fs.cwd; change it with /cd). ' +
        'fs.home / fs.root tell you $HOME and the app workspace root. ' +
        'Use return to return a JSON-serializable value; console.log/info/warn/error and log() are captured and returned with it. ' +
        'Example: return await fs.list(fs.root);  or  return live.names();',
      parameters: {
        type: 'object',
        properties: {
          note: {
            type: 'string',
            description: '一句话（<=40 字）说明这一步要做什么，界面会把它显示成紧凑叙述（不要贴代码/结果）',
          },
          code: { type: 'string' },
        },
        required: ['note', 'code'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description:
        'Read lines from a text file and return line-numbered output. Default path is workspace/defs.ts (fs.root/defs.ts). ' +
        'start_line/end_line are 1-based; default returns up to 200 lines from line 1, capped at 400 lines.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path; defaults to workspace/defs.ts' },
          start_line: { type: 'integer', description: 'First line (1-based)' },
          end_line: { type: 'integer', description: 'Last line (inclusive)' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_file',
      description:
        'Search a text file line by line with a case-insensitive regular expression. Default path is workspace/defs.ts. ' +
        'Returns matching lines with line numbers and surrounding context lines (context 0-10, default 2).',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path; defaults to workspace/defs.ts' },
          pattern: { type: 'string', description: 'Regular expression' },
          context: { type: 'integer', description: 'Context lines around each match (default 2)' },
        },
        required: ['pattern'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description:
        'Replace old_string with new_string in a text file. Default path is workspace/defs.ts. ' +
        'old_string must match uniquely unless replace_all=true. ' +
        'When the target is defs.ts, the change is applied/validated immediately and rolled back with an error if parsing or compiling fails.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path; defaults to workspace/defs.ts' },
          old_string: { type: 'string', description: 'Exact text to replace (must be unique unless replace_all)' },
          new_string: { type: 'string' },
          replace_all: { type: 'boolean', description: 'Replace all occurrences instead of requiring uniqueness' },
        },
        required: ['old_string', 'new_string'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'append_file',
      description:
        'Append content to the end of a text file (creates the file and parent dirs if needed; handles trailing newlines). ' +
        'Default path is workspace/defs.ts. Use it to append a new // @def block. ' +
        'When the target is defs.ts, the change is applied/validated immediately and rolled back with an error if parsing or compiling fails.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path; defaults to workspace/defs.ts' },
          content: { type: 'string', description: 'Text to append' },
        },
        required: ['content'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_search',
      description:
        'Search the live web (DeepSeek Search API) and get ranked results with title/url/summary. ' +
        'Use it for anything time-sensitive or outside the workspace: news, releases, docs, prices, facts you are unsure about. ' +
        'Supports query operators: site:github.com, -site:example.com, "exact phrase", -term, lang:zh,en, after:2025, before:2026,' +
        ' and OR between site: clauses. Keep queries short and specific; run several searches instead of one long one.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'search query (1-10000 chars)' },
          count: { type: 'integer', description: 'how many results, 1-50 (default 5)' },
          need_content: { type: 'boolean', description: 'also return page content when true (default false)' },
          ori_question: { type: 'string', description: "the user's original question, improves query understanding" },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_fetch',
      description:
        'Fetch one web page by URL and return its content as markdown (DeepSeek Fetch API). ' +
        'Use it after web_search when a snippet is not enough, or when the user pastes a link. ' +
        'The page may be large; read it selectively.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: 'http/https URL' } },
        required: ['url'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'view_image',
      description:
        'Look at an image file on disk (JPEG / PNG / GIF / WebP, max 32 MiB). ' +
        'The picture itself is attached to the tool result, so you can actually SEE it: ' +
        'use it to read screenshots, charts, UI mockups, or a photo the user uploaded. ' +
        'Users can also attach images to a message directly (those arrive already attached).',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'image file path (same rules as run fs: ~ = $HOME, relative to cwd, or absolute)' },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
];

// @def paint
const paint = (text: string, code: string) => (process.stdout.isTTY ? `\x1b[${code}m${text}\x1b[0m` : text);

// @def truncate
const truncate = (text: string, max = MAX_TOOL_OUTPUT) =>
  text.length > max ? `${text.slice(0, max)}\n... (${text.length - max} chars truncated)` : text;

// @def serialize
function serialize(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === 'function') return `[Function ${value.name || 'anonymous'}]`;
  if (typeof value === 'bigint') return `${value}n`;
  if (typeof value === 'symbol') return value.toString();
  try {
    return JSON.parse(
      JSON.stringify(value, (_, v) => {
        if (typeof v === 'function') return `[Function ${v.name || 'anonymous'}]`;
        if (typeof v === 'bigint') return `${v}n`;
        return v;
      }) ?? 'null',
    );
  } catch {
    return String(value);
  }
}

// @def summarizeCall
function summarizeCall(name: string, args: Record<string, any>): string {
  if (name === 'run') {
    const note = String(args?.note ?? '').replace(/\s+/g, ' ').trim();
    return (note ? note + '\n' : '') + String(args.code ?? '').split('\n').map((line) => '    ' + line).join('\n');
  }
  if (name === 'read_file') {
    const path = String(args.path ?? 'defs.ts');
    if (args.start_line || args.end_line) return `${path} (${args.start_line ?? 1}-${args.end_line ?? ''})`;
    return path;
  }
  if (name === 'search_file') {
    return '"' + String(args.pattern ?? '').replace(/\s+/g, ' ').slice(0, 120) + '"' + (args.path ? ' in ' + String(args.path).slice(0, 100) : '');
  }
  if (name === 'edit_file') {
    const old = String(args.old_string ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
    return String(args.path ?? 'defs.ts') + ' "' + old + '"';
  }
  if (name === 'append_file') {
    return String(args.path ?? 'defs.ts') + ' (+' + String(args.content ?? '').length + ' chars)';
  }
  if (name === 'web_search') {
    const extra = args.count ? ' (' + args.count + ')' : '';
    return '"' + String(args.query ?? '').replace(/\s+/g, ' ').slice(0, 120) + '"' + extra;
  }
  if (name === 'web_fetch') return String(args.url ?? '').slice(0, 140);
  if (name === 'view_image') return String(args.path ?? '').slice(0, 140);
  return '';
}

// @def runCode
async function runCode(code: string): Promise<string> {
  const { host, state } = globalThis as any;
  const fs = host.workspace;
  const captured: string[] = [];
  const record = (...args: unknown[]) => {
    captured.push(
      args.map((arg) => (typeof arg === 'string' ? arg : inspect(arg, { depth: 4, breakLength: 120 }))).join(' '),
    );
  };
  const originals = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  console.log = record;
  console.info = record;
  console.warn = record;
  console.error = record;

  // run 里的 fs：统一走 node:fs 真实路径
  const cwdProxy = Object.create(fs as any) as any;
  cwdProxy.cwd = cwd();
  cwdProxy.home = homeDir();
  cwdProxy.root = wsRoot();

  cwdProxy.read = (p: string) => nodeFs.readFile(resolvePath(p), 'utf8');
  cwdProxy.write = async (p: string, content: string) => {
    const abs = resolvePath(p);
    await nodeFs.mkdir(nodePath.dirname(abs), { recursive: true });
    await nodeFs.writeFile(abs, content, 'utf8');
  };
  cwdProxy.delete = (p: string) => nodeFs.rm(resolvePath(p), { force: true });
  cwdProxy.url = (p: string) => pathToFileURL(resolvePath(p)).href;

  /** list(dir?)：递归列文件，返回真实绝对路径；跳过 node_modules 和隐藏项，深度和条数有上限。 */
  cwdProxy.list = async (dir?: string) => {
    const abs = dir ? resolvePath(dir) : cwd();
    const out: string[] = [];
    const walk = async (d: string, depth: number) => {
      if (depth > 4 || out.length > 1000) return;
      const ents = await nodeFs.readdir(d, { withFileTypes: true }).catch(() => []);
      for (const e of ents) {
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
        const p = nodePath.join(d, e.name);
        if (e.isDirectory()) await walk(p, depth + 1);
        else out.push(p);
      }
    };
    await walk(abs, 0);
    return out.sort();
  };

  try {
    const fn = new AsyncFunction('fs', 'state', 'live', 'call', 'log', code);
    const value = await fn(cwdProxy, state, live, call, record);
    const payload: Record<string, unknown> = { result: serialize(value) };
    if (captured.length) payload.logs = captured;
    return JSON.stringify(payload, null, 2);
  } catch (error) {
    const err = error as Error;
    return `Error: ${err.message}\n${err.stack ?? ''}${captured.length ? `\nlogs:\n${captured.join('\n')}` : ''}`;
  } finally {
    console.log = originals.log;
    console.info = originals.info;
    console.warn = originals.warn;
    console.error = originals.error;
  }
}

// @def rememberSearch
function rememberSearch(query: string | undefined, sources: Array<{ title: string; url: string; site?: string | null }>): void {
  const g = globalThis as any;
  g.state ??= {};
  g.state.searchSources ??= { at: Date.now(), limit: 24, items: [] as any[] };
  const bucket = g.state.searchSources;
  bucket.at = Date.now();
  for (const s of sources) {
    if (!s || !s.url) continue;
    if (bucket.items.some((x: any) => x.url === s.url)) continue;
    bucket.items.push({ ...s, query: query ?? null });
  }
  if (bucket.items.length > bucket.limit) bucket.items = bucket.items.slice(-bucket.limit);
}

// @def homeDir
function homeDir(): string {
  const p = globalThis as any;
  return p.process?.env?.HOME || nodeOs.homedir() || '/';
}

// @def wsRoot
function wsRoot(): string {
  return (globalThis as any).host.workspace.root;
}

// @def cwd
function cwd(): string {
  const v = (globalThis as any).state?.cwd;
  const raw = typeof v === 'string' && v ? v : '';
  if (!raw) return homeDir();
  if (raw === homeDir() || raw.startsWith(homeDir() + '/')) return raw;
  if (raw.startsWith('/')) {
    const root = wsRoot();
    const migrated = raw === '/' ? root : nodePath.join(root, raw.slice(1));
    if (nodePath.resolve(migrated) !== raw) {
      (globalThis as any).state.cwd = migrated;
      return migrated;
    }
  }
  return raw;
}

// @def resolvePath
function resolvePath(p: string): string {
  let raw = String(p ?? '').trim();
  if (!raw) return cwd();
  if (raw === '~') raw = homeDir();
  else if (raw.startsWith('~/')) raw = homeDir() + '/' + raw.slice(2);
  const joined = raw.startsWith('/') ? raw : nodePath.join(cwd(), raw);
  return nodePath.resolve(joined);
}

// @def invoke
async function invoke(name: string, rawArgs: string): Promise<string> {
  let args: Record<string, any>;
  try {
    args = rawArgs ? JSON.parse(rawArgs) : {};
  } catch {
    return `Error: invalid JSON arguments for ${name}: ${rawArgs}`;
  }
  console.log(paint(`  -> ${name} ${summarizeCall(name, args)}`, '2'));

  let output: string;
  try {
    switch (name) {
      case 'run':
        output = await runCode(args.code);
        break;
      case 'read_file':
        output = await readFileTool(args);
        break;
      case 'search_file':
        output = await searchFileTool(args);
        break;
      case 'edit_file':
        output = await editFileTool(args);
        break;
      case 'append_file':
        output = await appendFileTool(args);
        break;
      case 'web_search': {
        const res = await webSearch(args.query, {
          count: args.count,
          needContent: args.need_content === true,
          oriQuestion: args.ori_question,
        });
        rememberSearch(res.query, toSources(res));
        output = formatHits(res, { withContent: args.need_content === true });
        break;
      }
      case 'web_fetch': {
        const page = await webFetch(args.url);
        rememberSearch(undefined, [{ title: page.title || page.url, url: page.url, site: null }]);
        const body = page.content.trim();
        output =
          'URL: ' + page.url + '\nTITLE: ' + (page.title || '(无标题)') + '\n\n' +
          (body.length > MAX_TOOL_OUTPUT ? body.slice(0, MAX_TOOL_OUTPUT) + '\n... (正文过长，已截断)' : body || '(页面没有可提取的正文)');
        break;
      }
      case 'view_image': {
        const abs = resolvePath(String(args.path ?? ''));
        const st = await nodeFs.stat(abs).catch(() => null);
        if (!st || !st.isFile()) return `Error: 图片不存在: ${abs}`;
        if (st.size > MAX_IMAGE_BYTES) return `Error: 图片太大（${st.size} bytes，上限 32 MiB）: ${abs}`;
        const buf = await nodeFs.readFile(abs);
        const mime = sniffImageMime(buf);
        if (!mime) return `Error: 不是支持的图片格式（JPEG / PNG / GIF / WebP）: ${abs}`;
        output = JSON.stringify({
          ok: true,
          path: abs,
          name: nodePath.basename(abs),
          mime,
          size: st.size,
          note: '图片本体已附在这条工具结果里，你直接能看到它。',
        });
        break;
      }
      default:
        output = `Error: unknown tool ${name}`;
    }
  } catch (error) {
    const err = error as Error;
    output = `Error: ${err.message}\n${err.stack ?? ''}`;
  }

  output = truncate(output);
  const preview = output.replace(/\s+/g, ' ').trim();
  console.log(paint(`  <- ${preview.length > 160 ? preview.slice(0, 160) + '…' : preview}`, '2'));
  return output;
}

// @def newId
function newId(): string {
  g.__chatSeq = (g.__chatSeq ?? 0) + 1;
  return `c${Date.now().toString(36)}${g.__chatSeq.toString(36)}`;
}

// @def make
function make(title = '新会话'): any {
  const now = Date.now();
  return { id: newId(), title, createdAt: now, updatedAt: now, turns: [] };
}

// @def store
function store(): { order: string[]; items: Record<string, any>; active: string } {
  g.state ??= {};
  if (!g.state.chats) {
    const legacy = g.state.chat?.turns ?? [];
    const first = make(legacy.length ? titleFromTurns(legacy) : '新会话');
    first.turns = legacy;
    g.state.chats = { order: [first.id], items: { [first.id]: first }, active: first.id };
  }
  g.state.chats.order ??= [];
  g.state.chats.items ??= {};
  if (!g.state.chats.active || !g.state.chats.items[g.state.chats.active]) {
    g.state.chats.active = g.state.chats.order[0] ?? '';
  }
  return g.state.chats;
}

// @def titleFromTurns
function titleFromTurns(turns: any[]): string {
  const firstUser = (turns || []).find((t) => t?.role === 'user' && t.content);
  const text = String(firstUser?.content ?? '').trim().replace(/\s+/g, ' ');
  return text ? text.slice(0, 28) : '新会话';
}

// @def list
function list(): any[] {
  const s = store();
  return s.order
    .map((id) => s.items[id])
    .filter(Boolean)
    .map((c) => ({
      id: c.id,
      title: c.title,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      turns: c.turns.length,
      preview: String(c.turns.filter((t: any) => t?.role === 'user').pop()?.content ?? '').slice(0, 60),
    }))
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

// @def get
function get(id: string): any | null {
  const s = store();
  return s.items[id] ?? null;
}

// @def alive
function alive(id: string): boolean {
  return !!id && !!store().items[id];
}

// @def create
function create(title?: string): any {
  const s = store();
  const c = make(title || '新会话');
  s.items[c.id] = c;
  s.order.unshift(c.id);
  s.active = c.id;
  return c;
}

// @def remove
function remove(id: string): boolean {
  const s = store();
  if (!s.items[id]) return false;
  delete s.items[id];
  s.order = s.order.filter((x) => x !== id);
  if (s.active === id) s.active = s.order[0] ?? '';
  if (!s.order.length) create();
  return true;
}

// @def setActive
function setActive(id: string): boolean {
  const s = store();
  if (!s.items[id]) return false;
  s.active = id;
  return true;
}

// @def touch
function touch(id: string, opts: { title?: string } = {}): void {
  const s = store();
  const c = s.items[id];
  if (!c) return;
  c.updatedAt = Date.now();
  if (!c.title || c.title === '新会话') c.title = opts.title || titleFromTurns(c.turns);
  s.active = id;
  s.order = [id, ...s.order.filter((x) => x !== id)];
}

// @def titleOf
function titleOf(id: string): string {
  return get(id)?.title ?? '';
}

// @def historyOf
function historyOf(id?: string): { active: string; turns: any[]; chats: any[] } {
  const s = store();
  const cid = id && s.items[id] ? id : s.active;
  const c = s.items[cid];
  return { active: cid, turns: c?.turns ?? [], chats: list() };
}

// @def T
const T = '`';

// @def STYLE
const STYLE = `
  :root{color-scheme:light}
  *{box-sizing:border-box}
  html,body{height:100%}
  body{margin:0;font:15px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;
       background:#ffffff;color:#0d0d0d;display:flex;height:100vh;overflow:hidden}
  /* ---------- 侧边栏 ---------- */
  #side{width:264px;flex:0 0 264px;background:#fff;border-right:1px solid #d0d7de;
        display:flex;flex-direction:column;min-height:0}
  /* 头部：品牌行（logo 方块 + 名称 + 状态胶囊），下方是整宽「新建会话」按钮 */
  #side-top{padding:14px 12px 12px;border-bottom:1px solid #d0d7de;background:linear-gradient(180deg,#ffffff,#f9fbfd);
            display:flex;flex-direction:column;gap:10px}
  #side-top .brand{display:flex;align-items:center;gap:9px;min-width:0}
  #side-top .logo{flex:0 0 auto;width:30px;height:30px;border-radius:9px;display:grid;place-items:center;
                  background:linear-gradient(145deg,#0969da,#0a58ca);color:#fff;font-size:15px;
                  box-shadow:0 1px 2px #0969da55,inset 0 1px 0 #ffffff44}
  #side-top .btxt{display:flex;flex-direction:column;min-width:0;line-height:1.25}
  #side-top .bname{font-size:14px;font-weight:650;letter-spacing:.01em;color:#1f2328;
                   white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #side-top .bsub{display:flex;align-items:center;gap:5px;font-size:11px;color:#8c959f;letter-spacing:.02em}
  .dot{width:6px;height:6px;border-radius:50%;background:#1a7f37;box-shadow:0 0 0 2px #1a7f3722}
  #side-top #newchat{display:flex;align-items:center;justify-content:center;gap:6px;width:100%;
                     background:#0969da;color:#fff;border:0;border-radius:8px;padding:9px 12px;
                     font:13px/1.2 inherit;font-weight:600;cursor:pointer;
                     box-shadow:0 1px 2px #0969da33;transition:background .12s,box-shadow .12s}
  #side-top #newchat .plus{font-size:15px;font-weight:400;line-height:1}
  #side-top #newchat:hover{background:#0860c4;box-shadow:0 2px 6px #0969da4d}
  #side-top #newchat:active{transform:translateY(1px)}
  #chats{padding-top:10px}
  #chats{flex:1;overflow-y:auto;padding:10px 8px 8px;display:flex;flex-direction:column;gap:4px;min-height:0}
  .chat{position:relative;border-radius:8px;padding:8px 10px;cursor:pointer;
        border:1px solid transparent;background:transparent}
  .chat:hover{background:#f6f8fa;border-color:#d0d7de}
  .chat.on{background:#ddf4ff;border-color:#54aeff}
  .chat .t{font-size:13px;font-weight:600;color:#1f2328;white-space:nowrap;overflow:hidden;
           text-overflow:ellipsis;padding-right:20px}
  .chat .p{font-size:11px;color:#59636e;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .chat .x{position:absolute;top:6px;right:6px;width:18px;height:18px;line-height:16px;text-align:center;
           border:0;border-radius:4px;background:transparent;color:#8c959f;cursor:pointer;font-size:13px;
           opacity:0}
  .chat:hover .x,.chat.on .x{opacity:1}
  .chat .x:hover{background:#ffebe9;color:#cf222e}
  .chat .busy{display:inline-block;width:6px;height:6px;border-radius:50%;background:#bf8700;
              margin-right:5px;vertical-align:middle}
  #side .foot{padding:8px 12px;border-top:1px solid #d0d7de;font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;
              color:#59636e;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  /* ---------- 主区 ---------- */
  #main{flex:1;display:flex;flex-direction:column;min-height:0;min-width:0}
  header{padding:12px 18px;border-bottom:1px solid #d0d7de;display:flex;gap:12px;align-items:center;background:#fff}
  header h1{font-size:15px;margin:0;font-weight:600;letter-spacing:.02em;white-space:nowrap;overflow:hidden;
            text-overflow:ellipsis}
  header .badge{font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:#0969da;
                background:#f6f8fa;border:1px solid #d0d7de;border-radius:999px;padding:3px 10px;
                margin-left:auto;white-space:nowrap}
  #log{flex:1;overflow-y:auto;padding:18px;display:flex;flex-direction:column;gap:12px;min-height:0}
  .turn{display:flex;flex-direction:column;gap:10px;min-width:0}
  .msg{max-width:min(760px,92%);padding:10px 14px;border-radius:12px;white-space:pre-wrap;word-break:break-word}
  .user{align-self:flex-end;background:#0969da;color:#fff;border-bottom-right-radius:4px}
  .assistant{align-self:flex-start;background:#fff;border:1px solid #d0d7de;border-bottom-left-radius:4px;
             min-width:0;max-width:min(820px,94%);white-space:normal}
  .assistant p{margin:0 0 8px;white-space:pre-wrap}
  .assistant p:last-child,.assistant ul:last-child,.assistant pre:last-child{margin-bottom:0}
  .assistant ul,.assistant ol{margin:6px 0;padding-left:20px}
  .assistant li{margin:2px 0;white-space:pre-wrap}
  .assistant h4{margin:10px 0 4px;font-size:14px}
  .assistant code{font:13px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;
                  background:#f6f8fa;border:1px solid #d0d7de;border-radius:4px;padding:1px 5px}
  .assistant pre{font:12.5px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;background:#f6f8fa;
                 border:1px solid #d0d7de;border-radius:8px;padding:10px 12px;overflow:auto;margin:8px 0;
                 max-height:340px;white-space:pre;word-break:normal}
  .assistant pre code{background:none;border:0;padding:0;font-size:inherit}
  .err{color:#cf222e}
  /* ---------- 工具卡片 ---------- */
  .tool{display:block;padding:0;width:100%;max-width:min(820px,94%);min-width:0;align-self:flex-start;
        white-space:normal;border:1px solid #d0d7de;border-radius:10px;background:#fff;
        font:12.5px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;color:#1f2328;overflow:hidden}
  .tool[open]{border-color:#54aeff;box-shadow:0 0 0 3px #0969da1a}
  .tool>summary{display:flex;align-items:center;gap:8px;padding:8px 10px;cursor:pointer;
                list-style:none;min-height:38px;background:#f6f8fa;user-select:none}
  .tool>summary::-webkit-details-marker{display:none}
  .tool>summary:hover{background:#eef1f4}
  .tool .caret{flex:0 0 auto;color:#8c959f;font-size:10px;line-height:1;transition:transform .15s}
  .tool[open] .caret{transform:rotate(90deg)}
  .tool .tname{flex:0 0 auto;font-weight:600;color:#0969da;background:#ddf4ff;border:1px solid #b6e3ff;
               border-radius:6px;padding:1px 7px;font-size:12px}
  .tool .tsum{flex:1 1 auto;min-width:0;color:#59636e;white-space:nowrap;overflow:hidden;
              text-overflow:ellipsis;font-size:12.5px}
  .tool .tmeta{flex:0 0 auto;color:#8c959f;font-size:11.5px;white-space:nowrap}
  .tool .tdot{flex:0 0 auto;width:8px;height:8px;border-radius:50%;background:#8c959f}
  .tool.pending .tdot{background:#bf8700;animation:pulse 1s ease-in-out infinite}
  .tool.pending .tmeta{color:#bf8700}
  .tool.fail .tdot{background:#cf222e}
  .tool.fail .tname{color:#cf222e;background:#ffebe9;border-color:#ffcecb}
  @keyframes pulse{0%,100%{opacity:1}50%{opacity:.25}}
  .tool .tbody{border-top:1px solid #d0d7de;padding:10px 12px 12px;display:flex;flex-direction:column;gap:8px}
  .tool .lbl{font-size:11px;font-weight:600;color:#8c959f;letter-spacing:.06em;text-transform:uppercase;
             margin-bottom:3px}
  .tool pre{margin:0;background:#f6f8fa;border:1px solid #d0d7de;border-radius:8px;padding:8px 10px;
            font:12.5px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;
            white-space:pre;overflow:auto;max-height:320px;tab-size:2}
  .tool .args pre{max-height:150px}
  .toolbar{align-self:flex-start;display:flex;gap:10px;align-items:center;
           font:12px/1.4 ui-sans-serif,system-ui,sans-serif;color:#59636e}
  .toolbar button{border:1px solid #d0d7de;background:#fff;color:#0969da;border-radius:6px;
                  padding:3px 9px;font:12px/1.4 inherit;cursor:pointer}
  .toolbar button:hover{background:#f6f8fa}
  /* ---------- 底部输入区（ChatGPT 风） ---------- */
  /* 无 border-top：靠留白和卡片阴影分隔，像 chatgpt.com 底部那样 */
  #composer{position:relative;background:#fff;padding:10px 18px 10px}
  /* 主卡片：大圆角 26px + 极浅描边 + 柔和阴影，聚焦时换成中性灰描边（不用蓝色） */
  #form{display:flex;flex-wrap:wrap;align-items:flex-end;gap:8px;max-width:min(900px,100%);margin:0 auto;
        background:#fff;border:1px solid #e5e5e5;border-radius:26px;padding:8px 8px 8px 6px;
        box-shadow:0 2px 6px #0d0d0d0d,0 1px 2px #0d0d0d08;
        transition:border-color .15s,box-shadow .15s}
  #form:focus-within{border-color:#c9c9c9;box-shadow:0 2px 10px #0d0d0d14,0 0 0 3px #0d0d0d0a}
  #form.drag{border-color:#0d0d0d;background:#fafafa}
  /* ---------- 图片附件（上传 / 粘贴 / 拖入） ---------- */
  #attaches{flex:0 0 100%;display:flex;flex-wrap:wrap;gap:8px;padding:2px 6px 6px}
  #attaches:empty{display:none}
  #attaches .att{position:relative;width:64px;height:64px;border-radius:12px;overflow:hidden;
                 border:1px solid #e5e5e5;background:#f6f8fa}
  #attaches .att img{width:100%;height:100%;object-fit:cover;display:block}
  #attaches .att.up img{opacity:.4}
  #attaches .att.bad{border-color:#ffcecb;background:#ffebe9}
  #attaches .att .attx{position:absolute;top:3px;right:3px;width:18px;height:18px;padding:0;border:0;
                       border-radius:50%;background:#0d0d0dcc;color:#fff;font:12px/1 inherit;cursor:pointer;
                       display:grid;place-items:center}
  #attaches .att .attx:hover{background:#0d0d0d}
  #attach{flex:0 0 auto;width:32px;height:32px;margin:0 0 6px 2px;border-radius:50%;
          border:1px solid #e5e5e5;background:#fff;color:#5d5d5d;font:17px/1 inherit;cursor:pointer}
  #attach:hover{background:#f4f4f4;color:#0d0d0d;border-color:#d9d9d9}
  #attach.on{border-color:#0d0d0d;color:#0d0d0d}
  /* 用户气泡里的图片 */
  .user .uthumbs{display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end;margin-bottom:6px}
  .user .uthumbs:last-child{margin-bottom:0}
  .user .uthumbs a{display:block;line-height:0;cursor:zoom-in}
  .user .uthumbs img{max-width:180px;max-height:180px;border-radius:10px;display:block}
  /* 输入区：16px 正文，行高 1.5，与卡片内边距配合出 56px 的「一行草稿」高度 */
  textarea{flex:1;resize:none;min-height:44px;max-height:220px;height:44px;background:transparent;color:#0d0d0d;
           border:0;padding:11px 6px 11px 12px;font:16px/1.5 inherit;overflow-y:auto;display:block}
  textarea::placeholder{color:#8f8f8f}
  textarea:focus{outline:none}
  textarea:disabled{background:transparent;color:#8f8f8f;-webkit-text-fill-color:#8f8f8f;cursor:progress}
  #actions{display:flex;flex-direction:column;align-items:center;gap:4px;padding-bottom:2px}
  /* 发送键：ChatGPT 的实心圆按钮（36px），黑色 / 禁用时浅灰 */
  #send{display:flex;align-items:center;justify-content:center;gap:6px;background:#0d0d0d;color:#fff;border:0;
        border-radius:999px;padding:0 14px;min-width:36px;height:36px;font:14px/1 inherit;font-weight:600;
        cursor:pointer;white-space:nowrap;transition:background .12s,opacity .12s,transform .1s}
  #send:hover:not(:disabled){background:#2f2f2f}
  #send:active:not(:disabled){transform:scale(.97)}
  #send:disabled{background:#ececec;color:#b4b4b4;opacity:1;cursor:not-allowed}
  #send .spin{width:12px;height:12px;border-radius:50%;border:2px solid #ffffff77;border-top-color:#fff;
              animation:spin .7s linear infinite;display:none}
  #send.busy .spin{display:block}
  @keyframes spin{to{transform:rotate(360deg)}}
  /* 停止键：白底 + 黑色描边（ChatGPT 是先出现停止再出现发送，这里保留并列） */
  #stop{display:none;align-items:center;justify-content:center;gap:6px;background:#fff;color:#0d0d0d;
        border:1px solid #d9d9d9;border-radius:999px;padding:0 14px;height:36px;font:14px/1 inherit;
        font-weight:600;cursor:pointer;white-space:nowrap;margin-right:6px}
  #stop:hover{background:#f4f4f4;border-color:#c9c9c9}
  #stop.on{display:flex}
  #stop.stopping{color:#8f8f8f;border-color:#ececec}
  /* 斜杠命令菜单 */
  #cmds{position:absolute;left:18px;right:18px;bottom:100%;margin-bottom:8px;max-width:min(900px,100%);
        margin-left:auto;margin-right:auto;background:#fff;border:1px solid #ececec;border-radius:14px;
        box-shadow:0 8px 24px #0d0d0d1a;padding:6px;display:none;z-index:20}
  #cmds.on{display:block}
  #cmds .c{display:flex;align-items:baseline;gap:10px;padding:8px 10px;border-radius:9px;cursor:pointer}
  #cmds .c.sel,#cmds .c:hover{background:#f4f4f4}
  #cmds .c .name{font:13px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:600;color:#0d0d0d;
                 flex:0 0 auto}
  #cmds .c .desc{font-size:12px;color:#5d5d5d;flex:1;min-width:0;white-space:nowrap;overflow:hidden;
                 text-overflow:ellipsis}
  #cmds .hintrow{font:11px/1.4 ui-sans-serif,system-ui,sans-serif;color:#8f8f8f;padding:4px 10px 6px;
                  border-bottom:1px solid #f0f0f0;margin-bottom:4px}
  #cmds .c .arg{font:11.5px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace;color:#8f8f8f;flex:0 0 auto}
  #hint{max-width:min(900px,100%);margin:7px auto 0;display:flex;align-items:center;gap:10px;
        font:11.5px/1.4 ui-sans-serif,system-ui,sans-serif;color:#8f8f8f}
  /* 注入当前轮的消息：样式上和普通 user 气泡区分（虚线边 + 小标签） */
  .injected{align-self:flex-end;max-width:min(760px,86%);padding:8px 13px;border-radius:18px;
            background:#f4f4f4;border:1px dashed #c9c9c9;color:#0d0d0d;font:14px/1.5 ui-sans-serif,system-ui,sans-serif;
            white-space:pre-wrap;word-break:break-word}
  #queued .qi button.qnow{padding:0 8px;font-size:11px}
  .sysnote{align-self:center;font:12px/1.4 ui-sans-serif,system-ui,sans-serif;color:#5d5d5d;
           background:#f4f4f4;border:1px solid #ececec;border-radius:999px;padding:3px 12px}
  #hint kbd{font:11px/1 ui-monospace,SFMono-Regular,Menlo,monospace;background:#f6f8fa;border:1px solid #d0d7de;
            border-bottom-width:2px;border-radius:4px;padding:1px 4px;color:#59636e}
  #hint .grow{flex:1}
  /* ---------- 输入框内的配置条：可点的开关（点一下就改设置） ---------- */
  #cfgbar{max-width:min(900px,100%);margin:8px auto 0;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
  #cfgbar:empty{display:none}
  #cfgbar .tog{display:inline-flex;align-items:center;gap:5px;cursor:pointer;user-select:none;
              font:11.5px/1.4 ui-sans-serif,system-ui,sans-serif;color:#5d5d5d;background:#fff;
              border:1px solid #e5e5e5;border-radius:999px;padding:2px 9px;transition:all .12s}
  #cfgbar .tog:hover{border-color:#c9c9c9;color:#0d0d0d;background:#f4f4f4}
  #cfgbar .tog:active{transform:translateY(1px)}
  #cfgbar .tog .sw{width:7px;height:7px;border-radius:50%;background:#d9d9d9;flex:0 0 auto;transition:all .12s}
  #cfgbar .tog.on{color:#0d0d0d;background:#f4f4f4;border-color:#d9d9d9;font-weight:600}
  #cfgbar .tog.on .sw{background:#0d0d0d;box-shadow:0 0 0 2px #0d0d0d22}
  #cfgbar .tog .k{color:#8f8f8f;font-weight:400}
  #cfgbar .tog.on .k{color:#8f8f8f}
  #cfgbar .sep{flex:1 1 auto}
  /* 选项入口：默认只是一个浅灰小字，点开才看到开关 */
  #cfgbar .opt{border:1px solid transparent;background:transparent;color:#8f8f8f;cursor:pointer;
               font:11.5px/1.4 ui-sans-serif,system-ui,sans-serif;border-radius:999px;padding:1px 8px}
  #cfgbar .opt:hover{color:#0d0d0d;border-color:#e5e5e5;background:#f4f4f4}
  #cfgbar .opt.open{color:#0d0d0d;border-color:#d9d9d9;background:#f4f4f4}
  #cfgbar .stat.offnote{color:#9a6700}
  #cfgbar .stat.cwdbadge{color:#0d0d0d;font-weight:600}
  /* popover：绝对定位浮在配置条上方，不撑高输入区 */
  #cfgbar{position:relative}
  #cfgbar .cfgpop{position:absolute;right:0;bottom:100%;margin-bottom:6px;z-index:40;
                  display:flex;flex-direction:column;gap:4px;min-width:190px;max-height:260px;overflow:auto;
                  background:#fff;border:1px solid #ececec;border-radius:14px;padding:8px;
                  box-shadow:0 8px 22px #0d0d0d1a}
  #cfgbar .cfgpop .tog{width:100%;justify-content:flex-start;border-color:#ececec}
  #cfgbar .cfgpop .tog.on{font-weight:600}
  /* 非默认值之外的一律弱化：不给「一切正常」的开关上色 */
  #cfgbar .cfgpop .tog.dim{color:#8f8f8f;background:#fff}
  #cfgbar .cfgpop .tog.dim.on{color:#5d5d5d;background:#f4f4f4;border-color:#ececec;font-weight:400}
  #cfgbar .cfgpop .tog.dim.on .sw{background:#8f8f8f;box-shadow:none}
  #cfgbar .stat{display:inline-flex;align-items:center;gap:4px;font:11.5px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;
                color:#8f8f8f;white-space:nowrap}
  #cfgbar .stat b{color:#0d0d0d;font-weight:600}
  #meta{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap}
  #meta .chip{display:inline-flex;align-items:center;gap:4px;font:11.5px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;
              color:#5d5d5d;background:#f4f4f4;border:1px solid #ececec;border-radius:999px;padding:1px 8px;
              white-space:nowrap;max-width:220px;overflow:hidden;text-overflow:ellipsis}
  #meta .chip b{font-weight:600;color:#0d0d0d}
  #meta .chip.c-id{color:#8f8f8f}
  #meta .chip.c-busy{color:#0d0d0d;background:#ececec;border-color:#d9d9d9}
  #meta .chip.c-queue{color:#0d0d0d;background:#f4f4f4;border-color:#d9d9d9}
  #meta .chip.c-saved{color:#5d5d5d;background:#f4f4f4;border-color:#ececec}
  .sources{align-self:flex-start;display:flex;flex-direction:column;gap:6px;max-width:min(820px,94%)}
  .sources .slbl{font:11px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:#8c959f;letter-spacing:.04em}
  .sources .sitems{display:flex;flex-wrap:wrap;gap:6px}
  .sources a.src{display:inline-flex;align-items:center;gap:5px;max-width:280px;text-decoration:none;
                 background:#f6f8fa;border:1px solid #d0d7de;border-radius:999px;padding:2px 10px;
                 font:12px/1.5 ui-sans-serif,system-ui,sans-serif;color:#0969da;overflow:hidden}
  .sources a.src:hover{background:#ddf4ff;border-color:#54aeff}
  .sources a.src .st{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .sources a.src .sn{flex:0 0 auto;font-size:10.5px;color:#8c959f}
  .sources a.src .n{flex:0 0 auto;font:10.5px/1 ui-monospace,Menlo,monospace;color:#8c959f;
                    background:#fff;border:1px solid #d0d7de;border-radius:999px;padding:1px 4px}
  #meta .dotlive{width:6px;height:6px;border-radius:50%;background:#0d0d0d;animation:pulse 1.2s ease-in-out infinite}
  #count{font:11.5px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:#8f8f8f;white-space:nowrap}
  #count.warn{color:#bf8700}
  #queued{max-width:min(900px,100%);margin:0 auto 8px;display:flex;flex-direction:column;gap:6px}
  #queued:empty{display:none}
  #queued .qi{display:flex;align-items:center;gap:8px;background:#f4f4f4;border:1px solid #ececec;
              border-radius:12px;padding:7px 10px;font:12px/1.45 ui-sans-serif,system-ui,sans-serif;color:#5d5d5d}
  #queued .qi .qtxt{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #queued .qi button{border:1px solid #d9d9d9;background:#fff;color:#5d5d5d;border-radius:8px;
                     padding:2px 8px;font:11.5px/1.4 inherit;cursor:pointer}
  #queued .qi button:hover{background:#ececec;color:#0d0d0d}
  /* ---------- 设置面板 ---------- */
  #gear{position:absolute;top:10px;right:18px;width:28px;height:28px;border-radius:9px;
        border:1px solid #ececec;background:#fff;color:#5d5d5d;cursor:pointer;font-size:14px;line-height:1;
        display:grid;place-items:center;box-shadow:0 1px 2px #0d0d0d0a;z-index:31}
  #gear:hover{background:#f4f4f4;color:#0d0d0d;border-color:#d9d9d9}
  #gear.on{background:#f4f4f4;border-color:#c9c9c9;color:#0d0d0d}
  /* 面板向上展开：composer 在页面底部，向下弹会掉出视口 */
  #panel{position:absolute;bottom:100%;right:18px;margin-bottom:8px;width:300px;
         max-height:min(60vh,440px);overflow-y:auto;
         background:#fff;border:1px solid #ececec;border-radius:16px;box-shadow:0 12px 34px #0d0d0d1f;
         padding:12px;display:none;z-index:30}
  #panel.on{display:block}
  #panel h3{margin:0 0 10px;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;
            color:#8f8f8f}
  #panel .row{display:flex;align-items:center;gap:10px;padding:7px 0;border-top:1px solid #f0f0f0}
  #panel .row:first-of-type{border-top:0}
  #panel .row label{flex:1;min-width:0;font-size:12.5px;color:#0d0d0d}
  #panel .row .num{display:flex;align-items:center;gap:6px;flex:0 0 auto}
  #panel .row input[type=number]{width:74px;border:1px solid #d0d7de;border-radius:6px;padding:3px 6px;
                                 font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:#1f2328;
                                 background:#fff;text-align:right}
  #panel .row input[type=number]:focus{outline:none;border-color:#c9c9c9;box-shadow:0 0 0 3px #0d0d0d0f}
  #panel .seg{display:flex;flex:0 0 auto;border:1px solid #d0d7de;border-radius:7px;overflow:hidden}
  #panel .seg .segb{border:0;border-left:1px solid #d0d7de;background:#fff;color:#59636e;font:11.5px/1.4 inherit;
                    padding:3px 8px;cursor:pointer}
  #panel .seg .segb:first-child{border-left:0}
  #panel .seg .segb.on{background:#0d0d0d;color:#fff}
  #panel .seg .segb:hover:not(.on){background:#f6f8fa}
  #panel .sw{position:relative;flex:0 0 auto;width:38px;height:21px;border-radius:999px;background:#d9d9d9;
             border:0;cursor:pointer;transition:background .14s;padding:0}
  #panel .sw::after{content:'';position:absolute;top:2px;left:2px;width:17px;height:17px;border-radius:50%;
                    background:#fff;box-shadow:0 1px 2px #1f232840;transition:transform .14s}
  #panel .sw.on{background:#0d0d0d}
  #panel .sw.on::after{transform:translateX(17px)}
  #panel .footrow{display:flex;gap:8px;margin-top:10px;padding-top:10px;border-top:1px solid #eaeef2}
  #panel .footrow button{flex:1;border:1px solid #e5e5e5;background:#fff;color:#0d0d0d;border-radius:9px;
                         padding:6px 10px;font:12px/1.4 inherit;font-weight:600;cursor:pointer}
  #panel .footrow button:hover{background:#f4f4f4}
  #panel .footrow button#cfgreset{color:#5d5d5d}
`;

// @def SCRIPT
const SCRIPT = `
const TICK = String.fromCharCode(96);
const FENCE = TICK + TICK + TICK;
const log = document.getElementById('log');
const form = document.getElementById('form');
const input = document.getElementById('input');
const send = document.getElementById('send');
const chatsBox = document.getElementById('chats');
const titleEl = document.getElementById('title');
const badge = document.getElementById('badge');
const foot = document.getElementById('foot');

let busy = false;
let activeId = null;
let chats = [];

function scroll(){ log.scrollTop = log.scrollHeight; }
function el(cls, text){
  const d = document.createElement('div');
  d.className = 'msg ' + cls;
  if (text != null) d.textContent = text;
  return d;
}
function addMessage(cls, text){ const n = el(cls, text); log.appendChild(n); scroll(); return n; }

/* ---------- 正文渲染（极简 markdown） ---------- */
function escHtml(s){
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function mdInline(s){
  let out = escHtml(s);
  const parts = out.split(TICK);
  for (let i = 1; i < parts.length; i += 2) parts[i] = '<code>' + parts[i] + '</code>';
  out = parts.join('');
  out = out.replace(/\\*\\*([^\\n]+?)\\*\\*/g, '<strong>$1</strong>');
  return out;
}
function renderMarkdown(src){
  const lines = String(src == null ? '' : src).split('\\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim().indexOf(FENCE) === 0) {
      const buf = [];
      i++;
      while (i < lines.length && lines[i].trim().indexOf(FENCE) !== 0) { buf.push(lines[i]); i++; }
      i++;
      out.push('<pre><code>' + escHtml(buf.join('\\n')) + '</code></pre>');
      continue;
    }
    if (/^\\s*$/.test(line)) { i++; continue; }
    if (/^\\s*#{1,6}\\s+/.test(line)) {
      out.push('<h4>' + mdInline(line.replace(/^\\s*#{1,6}\\s+/, '')) + '</h4>');
      i++;
      continue;
    }
    if (/^\\s*[-*]\\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\\s*[-*]\\s+/.test(lines[i])) {
        items.push('<li>' + mdInline(lines[i].replace(/^\\s*[-*]\\s+/, '')) + '</li>');
        i++;
      }
      out.push('<ul>' + items.join('') + '</ul>');
      continue;
    }
    const buf = [];
    while (i < lines.length && !/^\\s*$/.test(lines[i]) &&
           !/^\\s*#{1,6}\\s+/.test(lines[i]) && !/^\\s*[-*]\\s+/.test(lines[i]) &&
           lines[i].trim().indexOf(FENCE) !== 0) { buf.push(lines[i]); i++; }
    out.push('<p>' + mdInline(buf.join('\\n')) + '</p>');
  }
  return out.join('');
}
function assistantNode(text){
  const d = document.createElement('div');
  d.className = 'msg assistant';
  d.innerHTML = renderMarkdown(text);
  return d;
}

/* ---------- 工具卡片 ---------- */
function parseArgs(raw){
  try { return JSON.parse(raw || '{}'); } catch (e) { return null; }
}
function toolSummary(name, raw){
  const obj = parseArgs(raw);
  if (!obj) return String(raw || '').replace(/\\s+/g, ' ').slice(0, 120);
  if (name === 'run') return String(obj.code || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
  if (name === 'write_file') return String(obj.path || '') + '  (' + String(obj.content || '').length + ' chars)';
  if (name === 'read_file' || name === 'delete_file' || name === 'edit_file') return String(obj.path || '');
  if (name === 'list_files') return 'workspace';
  if (name === 'web_search') return (obj.queries ? obj.queries.join(' | ') : String(obj.query || '')) + (obj.count ? '  (' + obj.count + ')' : '');
  if (name === 'web_fetch') return String(obj.url || '');
  const ks = Object.keys(obj);
  return ks.length ? ks.map(k => k + '=' + String(obj[k]).slice(0, 40)).join(' ') : '';
}
function prettyArgs(name, raw){
  const obj = parseArgs(raw);
  if (!obj) return String(raw || '{}');
  if (name === 'run' && typeof obj.code === 'string') return obj.code;
  if (name === 'web_search' && Array.isArray(obj.queries)) return obj.queries.join('\\n');
  return JSON.stringify(obj, null, 2);
}
function resultText(text){
  const s = String(text == null ? '' : text);
  try {
    const j = JSON.parse(s);
    if (j && typeof j === 'object' && Object.prototype.hasOwnProperty.call(j, 'result')) {
      const head = JSON.stringify(j.result, null, 2);
      const logs = Array.isArray(j.logs) && j.logs.length ? '\\n\\n-- logs --\\n' + j.logs.join('\\n') : '';
      return head === undefined ? s : head + logs;
    }
  } catch (e) { /* 不是 JSON，原样显示 */ }
  return s;
}

function makeToolCard(name, rawArgs){
  const d = document.createElement('details');
  if (!CFG.showToolCalls) d.style.display = 'none';
  d.className = 'msg tool pending';

  const sum = document.createElement('summary');
  const caret = document.createElement('span'); caret.className = 'caret'; caret.textContent = '\\u25B6';
  const tname = document.createElement('span'); tname.className = 'tname'; tname.textContent = name || 'tool';
  const tsum = document.createElement('span'); tsum.className = 'tsum'; tsum.textContent = toolSummary(name, rawArgs);
  const tmeta = document.createElement('span'); tmeta.className = 'tmeta'; tmeta.textContent = 'running';
  const tdot = document.createElement('span'); tdot.className = 'tdot';
  sum.appendChild(caret); sum.appendChild(tname); sum.appendChild(tsum);
  sum.appendChild(tmeta); sum.appendChild(tdot);

  const body = document.createElement('div'); body.className = 'tbody';
  const argsBox = document.createElement('div'); argsBox.className = 'args';
  const argsLbl = document.createElement('div'); argsLbl.className = 'lbl'; argsLbl.textContent = 'arguments';
  const argsPre = document.createElement('pre'); argsPre.textContent = prettyArgs(name, rawArgs);
  argsBox.appendChild(argsLbl); argsBox.appendChild(argsPre);
  const resBox = document.createElement('div'); resBox.className = 'res';
  const resLbl = document.createElement('div'); resLbl.className = 'lbl'; resLbl.textContent = 'result';
  const resPre = document.createElement('pre'); resPre.textContent = '...';
  resBox.appendChild(resLbl); resBox.appendChild(resPre);
  body.appendChild(argsBox); body.appendChild(resBox);

  d.appendChild(sum); d.appendChild(body);

  d._fill = (text, ms) => {
    const full = resultText(text);
    resPre.textContent = full;
    if (ms != null) tmeta.textContent = ms + ' ms';
    if (!toolSummary(name, rawArgs)) tsum.textContent = full.replace(/\\s+/g, ' ').trim().slice(0, 120);
    d.className = 'msg tool' + (/^(Error|tool error)/.test(full) ? ' fail' : '');
  };
  return d;
}

/** 把一段步骤渲染成节点；tool_call / tool_result 配对成一张卡。 */
function renderSteps(steps){
  const nodes = [];
  let pending = null;
  for (const s of steps || []) {
    if (s.type === 'assistant') {
      if (s.text) nodes.push(assistantNode(s.text));
    } else if (s.type === 'tool_call') {
      pending = makeToolCard(s.name, s.args);
      nodes.push(pending);
    } else if (s.type === 'tool_result') {
      if (pending) { pending._fill(s.text, null); pending = null; }
      else {
        const solo = makeToolCard(s.name || 'tool', '');
        solo._fill(s.text, null);
        nodes.push(solo);
      }
    } else if (s.type === 'sources') {
      if (s.sources && s.sources.length) nodes.push(sourcesNode(s.sources));
    } else if (s.type === 'error') {
      nodes.push(el('assistant err', 'Error: ' + s.text));
    }
  }
  return { nodes: nodes, pending: pending };
}

/** 一个 turn 渲染成一个 .turn 容器（含「展开全部工具调用」条）。 */
function paintTurn(turn){
  const box = document.createElement('div'); box.className = 'turn';
  const steps = turn.steps && turn.steps.length ? turn.steps : [{ type: 'assistant', text: turn.content || '' }];
  const { nodes } = renderSteps(steps);
  for (const n of nodes) box.appendChild(n);
  const cards = nodes.filter(n => n.className && n.className.indexOf('msg tool') === 0);
  if (cards.length) {
    const bar = document.createElement('div'); bar.className = 'toolbar';
    const toggle = document.createElement('button'); toggle.type = 'button';
    const label = () => {
      toggle.textContent = cards.every(c => c.open)
        ? '收起全部工具调用'
        : '展开全部工具调用 (' + cards.length + ')';
    };
    label();
    toggle.addEventListener('click', () => {
      const open = !cards.every(c => c.open);
      for (const c of cards) c.open = open;
      label();
    });
    cards.forEach(c => c.addEventListener('toggle', label));
    bar.appendChild(toggle);
    box.appendChild(bar);
  }
  log.appendChild(box);
  scroll();
  return box;
}

/** 来源卡片：本轮联网引用（来自 assistant.annotations / 搜索工具）。 */
function sourcesNode(items){
  const box = document.createElement('div');
  box.className = 'sources';
  const lbl = document.createElement('div');
  lbl.className = 'slbl';
  lbl.textContent = '来源 · ' + items.length + ' 条';
  box.appendChild(lbl);
  const row = document.createElement('div');
  row.className = 'sitems';
  items.slice(0, 12).forEach((it, i) => {
    const a = document.createElement('a');
    a.className = 'src';
    a.href = it.url;
    a.target = '_blank';
    a.rel = 'noreferrer noopener';
    a.title = (it.title || it.url) + '\\n' + it.url;
    const n = document.createElement('span'); n.className = 'n'; n.textContent = String(i + 1);
    a.appendChild(n);
    const t = document.createElement('span'); t.className = 'st'; t.textContent = it.title || it.url;
    a.appendChild(t);
    if (it.site) { const sn = document.createElement('span'); sn.className = 'sn'; sn.textContent = it.site; a.appendChild(sn); }
    row.appendChild(a);
  });
  box.appendChild(row);
  return box;
}

/** 本轮的来源（去重）累积：轮末收一张卡。 */
function collectSources(turnBox, items){
  const box = turnBox._sources || (turnBox._sources = document.createElement('div'));
  box._items = box._items || [];
  box._seen = box._seen || {};
  for (const it of items || []) {
    if (!it || !it.url || box._seen[it.url]) continue;
    box._seen[it.url] = true;
    box._items.push(it);
  }
  let node = box._node;
  if (node && node.parentNode) node.parentNode.removeChild(node);
  if (!box._items.length) return;
  node = sourcesNode(box._items);
  box._node = node;
  turnBox.appendChild(node);
  scroll();
}

function handleEvent(ev){
  if (ev.type === 'assistant') { log.appendChild(assistantNode(ev.text)); scroll(); }
  else if (ev.type === 'error') addMessage('assistant err', 'Error: ' + ev.text);
}

/* ---------- 侧边栏 ---------- */
function renderChats(){
  chatsBox.innerHTML = '';
  if (typeof renderMeta === 'function') renderMeta();
  for (const c of chats) {
    const row = document.createElement('div');
    row.className = 'chat' + (c.id === activeId ? ' on' : '');
    const t = document.createElement('div');
    t.className = 't';
    if (c.id === activeId && busy) { const b = document.createElement('span'); b.className = 'busy'; t.appendChild(b); }
    t.appendChild(document.createTextNode(c.title || '新会话'));
    const p = document.createElement('div');
    p.className = 'p';
    p.textContent = (c.turns ? c.turns + ' turns' : '') + (c.preview ? ' · ' + c.preview : '');
    const x = document.createElement('button');
    x.className = 'x'; x.type = 'button'; x.title = '删除会话'; x.textContent = '×';
    x.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (busy && c.id === activeId) return;
      await fetch(API + '/api/chats/delete', {method:'POST', headers:{'content-type':'application/json'},
        body: JSON.stringify({id: c.id})});
      await refreshHistory(true);
    });
    row.appendChild(t); row.appendChild(p); row.appendChild(x);
    row.addEventListener('click', () => selectChat(c.id));
    chatsBox.appendChild(row);
  }
}

async function refreshChatList(){
  try {
    const r = await fetch(API + '/api/chats');
    if (!r.ok) return;
    const d = await r.json();
    chats = d.chats || [];
    if (!activeId) activeId = d.active;
    renderChats();
  } catch (e) { /* 列表失败不影响聊天 */ }
}

function paintTurns(turns){
  log.innerHTML = '';
  for (const t of turns || []) {
    if (t.role === 'user') { addUserTurn(t); continue; }
    paintTurn(t);
  }
  scroll();
}

/* ---------- 图片附件：上传 / 粘贴 / 拖入（后端 POST /api/upload，GET /api/upload/<id>） ---------- */
const attachBtn = document.getElementById('attach');
const fileInput = document.getElementById('file');
const attachesBox = document.getElementById('attaches');
let attaches = [];              // [{key,name,size,mime,id,preview,uploading,error}]
let attachSeq = 0;

function imageUrl(id){ return API + '/api/upload/' + encodeURIComponent(id); }
function fmtBytes(n){
  n = Number(n) || 0;
  if (n >= 1048576) return (n / 1048576).toFixed(1) + 'MB';
  return Math.max(1, Math.round(n / 1024)) + 'KB';
}
function renderAttaches(){
  if (!attachesBox) return;
  attachesBox.innerHTML = '';
  for (let i = 0; i < attaches.length; i++) {
    const a = attaches[i];
    const box = document.createElement('div');
    box.className = 'att' + (a.uploading ? ' up' : '') + (a.error ? ' bad' : '');
    const img = document.createElement('img');
    img.src = (a.id && !a.error) ? imageUrl(a.id) : (a.preview || '');
    img.alt = a.name || 'image';
    img.title = (a.name || 'image') + (a.size ? ' · ' + fmtBytes(a.size) : '') + (a.error ? ' · ' + a.error : '') + (a.uploading ? ' · 上传中…' : '');
    box.appendChild(img);
    const x = document.createElement('button');
    x.type = 'button'; x.className = 'attx'; x.textContent = '×'; x.title = '移除这张图';
    x.addEventListener('click', () => { attaches.splice(i, 1); renderAttaches(); updateCount(); });
    box.appendChild(x);
    attachesBox.appendChild(box);
  }
  if (attachBtn) attachBtn.classList.toggle('on', attaches.length > 0);
}
function clearAttaches(){ attaches = []; renderAttaches(); updateCount(); }
/** 已就绪的附件 -> [{id,name,mime,size}]（还在上传的跳过）。 */
function readyAttaches(){
  const out = [];
  for (const a of attaches) if (a.id && !a.error) out.push({ id: a.id, name: a.name, mime: a.mime, size: a.size });
  return out;
}
function restoreAttaches(list){
  for (const it of list || []) {
    attaches.push({ key: 'a' + (++attachSeq), name: it.name || 'image', size: it.size || 0,
                    mime: it.mime || '', id: it.id, preview: '', uploading: false, error: '' });
  }
  renderAttaches(); updateCount();
}
async function uploadOne(file){
  const ext = (String(file.type || '').split('/')[1] || 'png');
  const a = { key: 'a' + (++attachSeq), name: file.name || ('粘贴的图片.' + ext), size: file.size || 0,
              mime: file.type || '', id: '', preview: '', uploading: true, error: '' };
  try { a.preview = URL.createObjectURL(file); } catch (e) { a.preview = ''; }
  attaches.push(a); renderAttaches(); updateCount();
  try {
    const res = await fetch(API + '/api/upload?name=' + encodeURIComponent(a.name), {
      method: 'POST',
      headers: { 'content-type': file.type || 'application/octet-stream' },
      body: file,
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || !d.ok) throw new Error(d.error || ('HTTP ' + res.status));
    a.id = d.image.id; a.mime = d.image.mime; a.size = d.image.size;
    if (d.image.name) a.name = d.image.name;
    a.uploading = false;
  } catch (e) {
    a.uploading = false; a.error = String(e && e.message ? e.message : e);
    sysNote('图片上传失败：' + a.error);
  }
  renderAttaches(); updateCount();
}
function addImageFiles(files){
  const list = Array.from(files || []);
  for (const f of list) uploadOne(f);
  return list.length;
}
/** 一个 user 气泡：文字 + 缩略图（刚发出去的和历史重放共用）。 */
function userNode(text, images){
  const imgs = (images || []).filter(Boolean);
  const node = el('user', text && String(text).trim() ? String(text) : '');
  if (!imgs.length) return node;
  const row = document.createElement('div'); row.className = 'uthumbs';
  for (const im of imgs) {
    if (!im || !im.id) continue;
    const a = document.createElement('a');
    a.href = imageUrl(im.id); a.target = '_blank'; a.rel = 'noopener';
    a.title = im.name ? (im.name + ' · 点击看原图') : '点击看原图';
    const img = document.createElement('img');
    img.src = imageUrl(im.id); img.alt = im.name || 'image'; img.loading = 'lazy';
    a.appendChild(img); row.appendChild(a);
  }
  node.insertBefore(row, node.firstChild);
  return node;
}
function addUserTurn(t){ const n = userNode(t.content, t.images); log.appendChild(n); scroll(); return n; }

/* 队列条目：老版本存的是纯字符串，统一成 {text, images} */
function normalizeQueueItem(it){
  if (it && typeof it === 'object') return { text: String(it.text || ''), images: Array.isArray(it.images) ? it.images : [] };
  return { text: String(it == null ? '' : it), images: [] };
}
function qTextOf(it){
  const o = normalizeQueueItem(it);
  const n = o.images.length;
  return o.text + (n ? (o.text ? ' ' : '') + '[图片 x' + n + ']' : '');
}


async function refreshHistory(keep){
  try {
    const q = activeId ? ('?chat=' + encodeURIComponent(activeId)) : '';
    const r = await fetch(API + '/api/history' + q);
    if (!r.ok) return;
    const h = await r.json();
    chats = h.chats || [];
    activeId = h.active;
    const cur = chats.find(c => c.id === activeId);
    titleEl.textContent = cur ? cur.title : 'Agent Chat';
    if (!keep) { paintTurns(h.turns); restoreDraft(); }
    renderChats();
  } catch (e) { /* 历史加载失败不影响聊天 */ }
}

/* ---------- 前端路由：/chat/<id> ---------- */
/** 当前 URL 里带的会话 id（<base>/chat/<id> -> <id>），没有就 null。 */
function routeChatId(){
  const b = (typeof window.__BASE === 'string' ? window.__BASE : '').replace(/\\/+$/, '');
  let p = location.pathname;
  if (b && p.startsWith(b)) p = p.slice(b.length);
  const m = /^\\/chat\\/([A-Za-z0-9_-]+)\\/?$/.exec(p);
  return m ? m[1] : null;
}

/** 把当前会话写进地址栏（replace：切会话不产生一堆历史条目）。 */
function syncRoute(replace){
  const b = (typeof window.__BASE === 'string' ? window.__BASE : '').replace(/\\/+$/, '');
  if (!activeId) return;
  const want = b + '/chat/' + encodeURIComponent(activeId);
  if (location.pathname === want) return;
  try {
    if (replace) history.replaceState({chat: activeId}, '', want);
    else history.pushState({chat: activeId}, '', want);
  } catch (e) { /* 某些环境不允许改 URL，忽略 */ }
}

async function selectChat(id){
  if (busy && CFG.autoStop) { await stopGeneration(); }
  if (busy || id === activeId) return;
  saveDraft();
  activeId = id;
  // 先把新会话的 cwd / 成本拿到，再重画 —— 否则 renderChats 那次重画会用上一条会话的，闪一下
  await loadCwd();
  await refreshCost();
  renderChats();
  await refreshHistory(false);
  syncRoute(false);
}

async function newChat(){
  if (busy) return;
  const r = await fetch(API + '/api/chats', {method:'POST'});
  if (!r.ok) return;
  const d = await r.json();
  activeId = d.chat && d.chat.id;
  log.innerHTML = '';
  queue = []; renderQueue();
  await loadCwd();
  await refreshCost();
  await refreshHistory(true);
  restoreDraft();
  syncRoute(false);
  input.focus();
}

/* ---------- 发送 ---------- */
async function sendMessage(text, images){
  const imgs = (images || []).filter(Boolean);
  if (busy || (!String(text || '').trim() && !imgs.length)) return;
  setBusy(true);
  { const n = userNode(text, imgs); log.appendChild(n); scroll(); }
  const turnBox = document.createElement('div'); turnBox.className = 'turn';
  log.appendChild(turnBox); scroll();
  let liveCard = null;
  let liveCall = null;
  let chatAtSend = activeId;
  try {
    liveAbort = new AbortController();
    const res = await fetch(API + '/api/chat', {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({ message: text, chat: activeId, images: imgs.map(i => ({ id: i.id, name: i.name })) }),
      signal: liveAbort.signal,
    });
    if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + (await res.text()));
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      buf += dec.decode(value, {stream: true});
      let idx;
      while ((idx = buf.indexOf('\\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        let ev; try { ev = JSON.parse(line); } catch { continue; }
        if (ev.type === 'chat') { if (ev.chat && !activeId) activeId = ev.chat; continue; }
        if (ev.type === 'chats') { chats = ev.chats || chats; renderChats(); continue; }
        if (ev.type === 'tool_call') {
          liveCall = { name: ev.name, t0: Date.now() };
          liveCard = makeToolCard(ev.name, ev.args);
          turnBox.appendChild(liveCard);
        } else if (ev.type === 'tool_result') {
          if (liveCard) { liveCard._fill(ev.text, liveCall ? Date.now() - liveCall.t0 : null); liveCard = null; liveCall = null; }
          else {
            const solo = makeToolCard(ev.name || 'tool', '');
            solo._fill(ev.text, null);
            turnBox.appendChild(solo);
          }
        } else if (ev.type === 'assistant') {
          turnBox.appendChild(assistantNode(ev.text));
        } else if (ev.type === 'sources') {
          collectSources(turnBox, ev.sources || []);
        } else if (ev.type === 'error') {
          turnBox.appendChild(el('assistant err', 'Error: ' + ev.text));
        } else if (ev.type === 'injected') {
          // 注入的 user 消息：本地已经显示过一条，这里只在还没显示时补上
          if (!turnBox._injected) turnBox._injected = {};
          if (!turnBox._injected[ev.text]) {
            turnBox._injected[ev.text] = true;
            const n = el('injected', ev.text);
            n.title = '已注入当前这一轮';
            turnBox.appendChild(n);
          }
        } else if (ev.type === 'aborted') {
          turnBox.appendChild(el('sysnote', ev.text || '已停止生成'));
          turnBox._aborted = true;   // 别再补一条「已停止生成」
        }
        scroll();
      }
    }
  } catch (e) {
    if (e && e.name === 'AbortError') {
      // 服务端已经通过 aborted 事件报过就不再重复
      if (!turnBox._aborted) {
        const n = document.createElement('div');
        n.className = 'sysnote'; n.textContent = '已停止生成';
        turnBox.appendChild(n);
      }
    } else {
      turnBox.appendChild(el('assistant err', 'Error: ' + (e && e.message ? e.message : e)));
    }
  } finally {
    liveAbort = null;
    if (stopFallback) { clearTimeout(stopFallback); stopFallback = null; }
    stopping = false;
    markStopping(false);
    setBusy(false);
    await refreshHistory(false);
    await refreshCost();     // 一轮跑完立刻更新成本（不用等 5s 的轮询）
    updateCount();
    if (CFG.autoFocus) input.focus();
    flushQueue();
  }
}

/* ---------- 输入区：自适应高度 / 计数 / 草稿 / 历史 / 队列 ---------- */
const sendTxt = document.getElementById('sendtxt');
const countEl = document.getElementById('count');
const queuedBox = document.getElementById('queued');
let CFG = {
  sendOnEnter: true, maxChars: 8000, maxInputHeight: 220, queueWhileBusy: true,
  autoStop: false, showCount: true, showHint: true, autoFocus: true, fontPx: 15,
  showToolCalls: true, webSearch: 'auto',
};
const drafts = new Map();      // chatId -> 草稿文本
const sentHistory = [];        // 本次页面里发过的消息（↑ 取回）
let histIdx = -1;
let queue = [];                // busy 时排队待发的消息
/**
 * 队列持久化：按会话 id 存在 localStorage，刷新 / 切会话都不丢。
 * 参照 Onyx #10451 —— 队列是用户已经说出口的话，丢了就是丢了。
 */
const QUEUE_KEY = 'agentchat.queue.v1';
function queueStore(){
  try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || '{}') || {}; }
  catch (e) { return {}; }
}
function saveQueueToStore(){
  try {
    const all = queueStore();
    if (queue.length) all[activeId || '_'] = queue.slice();
    else delete all[activeId || '_'];
    localStorage.setItem(QUEUE_KEY, JSON.stringify(all));
  } catch (e) { /* 存不下就算了，别打断对话 */ }
}
function loadQueueFromStore(){
  try {
    const all = queueStore();
    queue = (all[activeId || '_'] || []).map(normalizeQueueItem);
  } catch (e) { queue = []; }
  renderQueue();
}

function autosize(){
  const cap = CFG.maxInputHeight;
  input.style.height = 'auto';
  const h = Math.min(input.scrollHeight, cap);
  input.style.height = h + 'px';
  input.style.overflowY = input.scrollHeight > cap ? 'auto' : 'hidden';
}
function updateCount(){
  const n = input.value.length;
  countEl.style.display = CFG.showCount ? '' : 'none';
  countEl.textContent = CFG.showCount && n ? (n + ' / ' + CFG.maxChars) : '';
  countEl.className = n > CFG.maxChars ? 'warn' : '';
  send.disabled = busy || (!input.value.trim() && !attaches.length);
  send.title = busy ? '正在处理中…'
    : (n > CFG.maxChars ? '内容过长'
    : (CFG.sendOnEnter ? '发送 (Enter)' : '发送 (Ctrl/⌘+Enter)'));
}

/** 把 CFG 落到 DOM 上：字号、提示行、计数、占位符。 */
function applySettings(){
  input.style.fontSize = CFG.fontPx + 'px';
  input.style.lineHeight = '1.5';
  input.style.maxHeight = CFG.maxInputHeight + 'px';
  const hintEl = document.getElementById('hint');
  if (hintEl) hintEl.style.display = CFG.showHint ? '' : 'none';
  updateCount();
  autosize();
  if (typeof renderMeta === 'function') renderMeta();
  refreshPlaceholder();
}

/**
 * 发送前契约：placeholder 要让用户知道「这次发出去会发生什么」。
 * 参照 ChatGPT teardown —— 模式不同，placeholder 就该不同；
 * Think 模式被批评正是因为「只有 chip、输出形状和默认一模一样」。
 */
function refreshPlaceholder(){
  const tail = busy
    ? (CFG.queueWhileBusy ? '（回车=注入当前轮，Ctrl/⌘+回车=排队）' : '处理中…')
    : (CFG.sendOnEnter ? '' : '（Ctrl/⌘+回车 发送）');
  let base;
  if (busy) {
    base = CFG.queueWhileBusy ? '处理中…继续输入' : '处理中，稍后再发';
  } else if (CFG.webSearch === 'off') {
    base = '纯离线，不会联网 —— 问点什么…';
  } else if (CFG.webSearch === 'server') {
    base = '联网搜索由模型自己决定（会给出引用来源）…';
  } else {
    base = '问点什么…（/ 看命令，@ 引用文件）';
  }
  input.placeholder = base + tail;
}

function saveSettings(patch){
  const body = JSON.stringify({settings: Object.assign({}, CFG, patch)});
  Object.assign(CFG, patch);
  applySettings();
  return fetch(API + '/api/settings', {method:'POST', headers:{'content-type':'application/json'}, body})
    .catch(() => {});
}

async function loadSettings(){
  try {
    const r = await fetch(API + '/api/settings');
    if (!r.ok) return;
    const d = await r.json();
    if (d && d.settings) CFG = Object.assign({}, CFG, d.settings);
  } catch (e) { /* 读不到就用默认 */ }
  applySettings();
}
function saveDraft(){
  if (activeId) drafts.set(activeId, input.value);
}
function restoreDraft(){
  if (typeof loadQueueFromStore === 'function') loadQueueFromStore();
  const d = activeId ? drafts.get(activeId) : '';
  input.value = d || '';
  histIdx = -1;
  autosize();
  updateCount();
}

function takeBackPrev(){                    // ↑ 取回上一条已发消息
  if (!sentHistory.length) return false;
  if (histIdx === -1) histIdx = sentHistory.length - 1;
  else if (histIdx > 0) histIdx--;
  else return true;
  input.value = sentHistory[histIdx];
  autosize(); updateCount();
  const end = input.value.length;
  input.setSelectionRange(end, end);
  return true;
}
function takeForwardNext(){                 // ↓ 走出历史
  if (histIdx === -1) return false;
  histIdx++;
  if (histIdx >= sentHistory.length) { histIdx = -1; input.value = ''; }
  else input.value = sentHistory[histIdx];
  autosize(); updateCount();
  const end = input.value.length;
  input.setSelectionRange(end, end);
  return true;
}

/* ---------- 输入框内的会话信息 / 配置条 ---------- */
const metaEl = document.getElementById('meta');
let lastSavedAt = 0;
let metaStats = { turns: 0, messages: 0, chats: 0, busy: false };

/** 把人民币金额格式化成好看的样子（小额多留几位小数）。 */
function fmtCny(v){
  const n = Number(v) || 0;
  if (n === 0) return '¥0';
  if (n < 0.01) return '¥' + n.toFixed(4);
  if (n < 1) return '¥' + n.toFixed(3);
  return '¥' + n.toFixed(2);
}
/** token 数的紧凑写法（pi 风格）：999、1.2K、1.5M、2.3B。 */
function fmtTok(v){
  const n = Number(v) || 0;
  if (n < 1000) return String(n);
  const trim = (x) => String(x).replace(/([.][0-9]*?)0+$/, '$1').replace(/[.]$/, '');
  if (n < 1e6) return trim((n / 1e3).toFixed(n < 1e4 ? 2 : 1)) + "K";
  if (n < 1e9) return trim((n / 1e6).toFixed(n < 1e7 ? 2 : 1)) + "M";
  return trim((n / 1e9).toFixed(1)) + "B";
}

/** 整数加千分位。 */
function fmtInt(v){
  const n = Math.round(Number(v) || 0);
  const s = String(Math.abs(n));
  let out = '';
  for (let k = 0; k < s.length; k++) {
    if (k > 0 && (s.length - k) % 3 === 0) out += ',';
    out += s[k];
  }
  return (n < 0 ? '-' : '') + out;
}

function fmtAge(ms){
  const d = Date.now() - ms;
  if (ms <= 0) return '';
  if (d < 60000) return '刚刚';
  if (d < 3600000) return Math.floor(d / 60000) + ' 分钟前';
  if (d < 86400000) return Math.floor(d / 3600000) + ' 小时前';
  return Math.floor(d / 86400000) + ' 天前';
}

/** 一颗信息胶囊：label + 可选值 + 可选 class。 */
function chip(cls, label, value, title){
  const c = document.createElement('span');
  c.className = 'chip ' + (cls || '');
  if (value != null && value !== '') {
    c.appendChild(document.createTextNode(label + ' '));
    const b = document.createElement('b'); b.textContent = String(value);
    c.appendChild(b);
  } else {
    c.textContent = label;
  }
  if (title) c.title = title;
  return c;
}

/** 输入框内的配置条：点一下直接改设置（不用开 ⚙ 面板）。 */
/** 惰性取节点：renderMeta 在脚本靠前就可能被调用，不能依赖声明顺序。 */
let cfgBarOpen = false;   // 选项 popover 是否展开（默认隐形）
let cwdPath = '~';        // 当前工作目录（真实绝对路径；~ = $HOME）
let cwdShown = '~';       // 显示用：$HOME 显示成 ~，$HOME 下显示成 ~/x

/** 记下新的 cwd 并刷新显示。p 是真实路径；shown 是后端算好的显示串。 */
function applyCwd(p, shown){
  cwdPath = p || '';
  cwdShown = shown || p || '~';
  if (typeof renderCfgBar === 'function') renderCfgBar();
}

/** 启动时拉一次 cwd（页面刷新后恢复显示）。 */
/** 当前会话的 query 后缀（服务端按 chat 区分 cwd 等 per-chat 状态）。 */
function chatQuery(){
  return activeId ? ('&chat=' + encodeURIComponent(activeId)) : '';
}

/** 拉**当前会话**自己的 cwd（切会话后要重新拉一次）。 */
async function loadCwd(){
  try {
    const q = activeId ? ('?chat=' + encodeURIComponent(activeId)) : '';
    const r = await fetch(API + '/api/cwd' + q);
    const d = await r.json();
    if (d) { if (d.cwd) cwdPath = d.cwd; if (d.shown) cwdShown = d.shown; }
  } catch (e) { /* 读不到就用默认 */ }
  if (typeof renderCfgBar === 'function') renderCfgBar();
}
function cfgBarNode(){ return document.getElementById('cfgbar'); }
const CFG_TOGGLES = [
  { key: 'sendOnEnter',    label: 'Enter 发送', on: 'Enter 发送', off: 'Ctrl+Enter 发送', title: '开启后按 Enter 直接发送，Shift+Enter 换行' },
  { key: 'queueWhileBusy', label: '排队',       title: '处理中继续输入，回车排进队列，本轮结束后自动发' },
  { key: 'webSearch',      label: '联网',       title: '联网搜索模式：auto = 工具可用由模型决定 / off = 纯离线', kind: 'web' },
  { key: 'showToolCalls',  label: '工具卡',     title: '展开显示每一步工具调用' },
  { key: 'showCount',      label: '字数',       title: '显示字数计数 n / 上限' },
  { key: 'showHint',       label: '信息行',     title: '显示输入框下方的信息行' },
  { key: 'autoFocus',      label: '自动聚焦',   title: '每轮结束后自动把光标放回输入框' },
];
function cfgToggleOn(t){
  if (t.kind === 'web') return CFG.webSearch !== 'off';
  return !!CFG[t.key];
}
function renderCfgBar(){
  const cfgBarEl = cfgBarNode();
  if (!cfgBarEl) return;
  cfgBarEl.innerHTML = '';

  // 原则：默认无形 —— 平时只留一行浅灰信息；选项收进一个 popover。
  // 只有「不等于默认值」的开关才上色（用户主动改过的才值得被看见）。
  const cur = chats.find(c => c.id === activeId);
  const offs = CFG_TOGGLES.filter(t => cfgToggleOn(t) !== cfgDefaultOf(t));

  // 当前工作目录（/cd 改它）：常显；$HOME 显示成 ~
  {
    const w = document.createElement('span');
    w.className = 'stat cwdbadge' + (cwdShown === '~' ? ' at-home' : '');
    w.title = ['当前工作目录（/cd 切换）—— fs 的相对路径按它解析',
      '绝对路径：' + cwdPath,
      (cwdShown === '~' ? '~ 就是 $HOME' : '')].filter(Boolean).join(' · ');
    w.textContent = cwdShown;
    cfgBarEl.appendChild(w);
  }

  // 成本：**当前对话**（不是累计总额），跟在 cwd 同一行。
  // 显示像 pi 那样紧凑：1.5M tok · 缓存命中 95% · ¥0.203
  {
    const cc = (costStats && costStats.chat) || null;
    if (cc && cc.calls > 0) {
      const w = document.createElement('span');
      w.className = 'stat costbadge';
      const parts = [];
      parts.push(fmtTok(cc.tokens) + ' tok');
      if (cc.prompt > 0) parts.push('缓存命中 ' + Math.round((cc.cacheRate || 0) * 100) + '%');
      parts.push(fmtCny(cc.cny || 0));
      w.textContent = parts.join(' · ');
      w.title = '本对话 ' + fmtCny(cc.cny || 0) + ' · ' + cc.calls + ' 次调用'
        + ' | 输入 ' + fmtInt(cc.prompt) + '（命中 ' + fmtInt(cc.hit || 0) + ' / 未命中 ' + fmtInt(cc.miss || 0) + '）'
        + ' · 输出 ' + fmtInt(cc.completion) + ' tokens'
        + ' | 按每次调用当时的时段单价累计（现在' + (costStats.peak ? '高峰' : '空闲') + '）'
        + ' · DeepSeek 官方人民币价';
      cfgBarEl.appendChild(w);
    }
  }

  // 左侧：信息（turns / 上下文），浅灰纯文字，不是 chip
  const st = document.createElement('span');
  st.className = 'stat';
  st.title = '当前会话轮数 / 发给模型的上下文条数';
  const b1 = document.createElement('b'); b1.textContent = (cur && cur.turns) || 0;
  st.appendChild(document.createTextNode('turns ')); st.appendChild(b1);
  st.appendChild(document.createTextNode(' · 上下文 '));
  const b2 = document.createElement('b'); b2.textContent = metaStats.messages;
  st.appendChild(b2);
  cfgBarEl.appendChild(st);

  if (offs.length) {
    const n = document.createElement('span');
    n.className = 'stat offnote';
    n.title = offs.map(t => t.label).join(' · ');
    n.textContent = '· ' + offs.length + ' 项非默认';
    cfgBarEl.appendChild(n);
  }

  const sep = document.createElement('span'); sep.className = 'sep';
  cfgBarEl.appendChild(sep);

  // 右侧：一个入口，点开才是 7 个开关
  const trig = document.createElement('button');
  trig.type = 'button';
  trig.className = 'opt' + (cfgBarOpen ? ' open' : '');
  trig.title = '输入区选项';
  trig.textContent = (cfgBarOpen ? '▾ 选项' : '▸ 选项');
  trig.addEventListener('click', () => { cfgBarOpen = !cfgBarOpen; renderCfgBar(); });
  cfgBarEl.appendChild(trig);

  if (!cfgBarOpen) return;

  const pop = document.createElement('div');
  pop.className = 'cfgpop';
  for (const t of CFG_TOGGLES) {
    const on = cfgToggleOn(t);
    const isDefault = on === cfgDefaultOf(t);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tog' + (on ? ' on' : '') + (isDefault ? ' dim' : '');
    b.title = t.title + '（点击切换）' + (isDefault ? '' : ' · 当前非默认');
    const sw = document.createElement('span'); sw.className = 'sw';
    b.appendChild(sw);
    b.appendChild(document.createTextNode(t.label));
    b.addEventListener('click', (e) => { e.stopPropagation(); toggleCfg(t); });
    pop.appendChild(b);
  }
  cfgBarEl.appendChild(pop);
}

/** 每个开关的默认值（用于「非默认才上色」）。 */
function cfgDefaultOf(t){
  if (t.kind === 'web') return CFG_DEFAULTS.webSearch !== 'off';
  return !!CFG_DEFAULTS[t.key];
}
const CFG_DEFAULTS = {
  sendOnEnter: true, queueWhileBusy: true, showToolCalls: true,
  showCount: true, showHint: true, autoFocus: true, webSearch: 'auto',
};

/** 把当前会话与运行时信息画进输入框下方那一行。 */
function renderMeta(){
  metaEl.innerHTML = '';
  const cur = chats.find(c => c.id === activeId);

  if (busy) {
    const c = document.createElement('span');
    c.className = 'chip c-busy';
    const d = document.createElement('span'); d.className = 'dotlive';
    c.appendChild(d);
    c.appendChild(document.createTextNode('处理中'));
    metaEl.appendChild(c);
  }

  if (cur) {
    metaEl.appendChild(chip('c-title', '', cur.title || '新会话', '当前会话：' + (cur.title || '新会话')));
    metaEl.appendChild(chip('', 'turns', cur.turns || 0, '这个会话已完成 ' + (cur.turns || 0) + ' 轮'));
    metaEl.appendChild(chip('c-id', '', '#' + String(cur.id || '').slice(-6), '会话 id：' + cur.id));
    if (cur.updatedAt) metaEl.appendChild(chip('', '', fmtAge(cur.updatedAt), '最后更新于 ' + new Date(cur.updatedAt).toLocaleString()));
  }

  metaEl.appendChild(chip('', '上下文', metaStats.messages + ' 条', '发给模型的上下文消息数'));
  metaEl.appendChild(chip('', '会话', metaStats.chats, '会话总数'));

  if (queue.length) metaEl.appendChild(chip('c-queue', '排队', queue.length, '处理结束后会自动发送'));
  if (lastSavedAt) metaEl.appendChild(chip('c-saved', '已落盘', fmtAge(lastSavedAt).replace('前', '前').trim(), '历史最近一次写盘时间'));

  if (!CFG.queueWhileBusy) metaEl.appendChild(chip('c-id', '', '不排队', '处理中按回车会提示稍后再发'));
  if (CFG.maxChars !== 8000) metaEl.appendChild(chip('c-id', '上限', CFG.maxChars, '输入字数上限'));

  metaEl.style.display = '';
  if (typeof renderCfgBar === 'function') renderCfgBar();
}

function renderQueue(){
  queuedBox.innerHTML = '';
  if (typeof renderMeta === 'function') renderMeta();
  queue.forEach((item, i) => {
    const text = qTextOf(item);
    const row = document.createElement('div'); row.className = 'qi';
    const n = document.createElement('span'); n.textContent = (i + 1) + '.';
    const t = document.createElement('span'); t.className = 'qtxt';
    t.textContent = text.replace(/\\s+/g, ' ').trim();
    t.title = text;
    const nowBtn = document.createElement('button'); nowBtn.type = 'button'; nowBtn.textContent = '立即发送';
    nowBtn.title = '停掉当前这一轮，马上发这条';
    nowBtn.className = 'qnow';
    nowBtn.addEventListener('click', () => { queue.splice(i, 1); renderQueue(); stopThenSend(item); });
    const del = document.createElement('button'); del.type = 'button'; del.textContent = '×';
    del.title = '移除这条排队消息';
    del.addEventListener('click', () => { queue.splice(i, 1); renderQueue(); });
    row.appendChild(n); row.appendChild(t); row.appendChild(nowBtn); row.appendChild(del);
    queuedBox.appendChild(row);
  });
  saveQueueToStore();
}

/** 把一条消息注入「当前正在跑的这一轮」。 */
async function injectNow(text){
  if (!text.trim()) return;
  const had = input.value;
  input.value = ''; drafts.delete(activeId); autosize(); updateCount();
  try {
    const r = await fetch(API + '/api/inject', {
      method: 'POST', headers: {'content-type': 'application/json'},
      body: JSON.stringify({ message: text }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) {
      // 注入不了（比如正卡在模型调用里）就退化为排队，别把用户的话弄丢
      input.value = had; saveDraft(); autosize(); updateCount();
      if (CFG.queueWhileBusy) { queue.push({ text: text, images: [] }); renderQueue(); }
      else sysNote(d.error || '暂时无法注入，稍后再发');
      return;
    }
    // 注入成功：立刻在对话里显示为自己说的话，并标记它属于当前轮
    const n = el('injected', text);
    n.title = '已注入当前这一轮';
    const tb = log.lastElementChild;
    if (tb) { tb._injected = tb._injected || {}; tb._injected[text] = true; tb.appendChild(n); }
    scroll();
  } catch (e) {
    input.value = had; saveDraft(); autosize(); updateCount();
    sysNote('注入失败：' + (e && e.message ? e.message : e));
  }
}

/** 停掉当前这一轮然后马上发这条（排队条的「立即发送」）。 */
async function stopThenSend(item){
  const it = normalizeQueueItem(item);
  if (!busy) { sendMessage(it.text, it.images); return; }
  await stopGeneration();
  queue.unshift(it);
  renderQueue();
  // sendMessage 的 finally 里会 flushQueue
}

/** 清空输入框后如果还有草稿残留就清掉（注入/排队共用）。 */
function restoreDraftIfNeeded(){
  input.value = ''; drafts.delete(activeId); autosize(); updateCount();
}

function flushQueue(){
  if (busy || queue.length === 0) return;
  const next = normalizeQueueItem(queue.shift());
  renderQueue();
  sendMessage(next.text, next.images);
}

/* ---------- 斜杠命令 ---------- */
const cmdsEl = document.getElementById('cmds');
const stopBtn = document.getElementById('stop');
let cmdList = [];          // 当前候选
let cmdSel = 0;

/** "/name arg rest" -> [full, name, rest]；rest 是整段参数（不是最后一个字符）。 */
const BS_RE = String.fromCharCode(92);
// 注意：这里必须用 BS_RE 拼而不是写字面反斜杠 ——
// SCRIPT 是模板字符串，写 \\s 会退化成 \s，在 JS 字符串里变成 's'，正则就废了。
const CMD_RE = new RegExp('^/([a-zA-Z]+)(?:' + BS_RE + 's+([' + BS_RE + 's' + BS_RE + 'S]*))?$');
function parseCmd(text){
  const m = CMD_RE.exec(text);
  return m ? [m[0], m[1], m[2] || ''] : null;
}

const COMMANDS = [
{ name: '/new', arg: '', desc: '新建一个会话', run: async () => { await newChat(); } },
  { name: '/clear', arg: '', desc: '清空当前会话（turns + 上下文）',
    run: async () => {
      if (busy) return sysNote('正在处理中，先停止再清空');
      await fetch(API + '/api/reset', {method:'POST', headers:{'content-type':'application/json'},
        body: JSON.stringify({chat: activeId})});
      await refreshHistory(false);
      sysNote('当前会话已清空');
    } },
  { name: '/rename', arg: '<标题>', desc: '给当前会话改名',
    run: async (rest) => {
      const title = rest.trim();
      if (!title) return sysNote('用法：/rename 新标题');
      const r = await fetch(API + '/api/rename', {method:'POST', headers:{'content-type':'application/json'},
        body: JSON.stringify({id: activeId, title})});
      if (r.ok) { const d = await r.json(); titleEl.textContent = d.chat.title; }
      await refreshChatList();
    } },
  { name: '/stop', arg: '', desc: '停止正在进行的生成', run: async () => { await stopGeneration(); } },
  { name: '/retry', arg: '', desc: '重发上一条用户消息',
    run: async () => {
      if (busy) return sysNote('正在处理中，先停止再重试');
      if (!sentHistory.length) return sysNote('还没有可重试的消息');
      sendMessage(sentHistory[sentHistory.length - 1]);
    } },
  { name: '/cd', arg: '<目录>', desc: '切换工作目录（不带参数回 ~ = $HOME）',
    run: async (rest) => {
      const dir = (rest || '').trim();
      // 不带参数 = 回到 ~（= $HOME），这是默认路径
      if (!dir) {
        const r0 = await fetch(API + '/api/cd', {method:'POST', headers:{'content-type':'application/json'},
          body: JSON.stringify({path: '~', chat: activeId})});
        const d0 = await r0.json().catch(() => ({}));
        if (!d0.ok) return sysNote(d0.error || '切换失败');
        applyCwd(d0.cwd, d0.shown);
        return sysNote('已回到 ~：' + (d0.shown || d0.cwd));
      }
      const r = await fetch(API + '/api/cd', {method:'POST', headers:{'content-type':'application/json'},
        body: JSON.stringify({path: dir, chat: activeId})});
      const d = await r.json().catch(() => ({}));
      if (!d.ok) return sysNote(d.error || '切换失败');
      applyCwd(d.cwd, d.shown);
      sysNote('已切换到 ' + (d.shown || d.cwd));
    } },
  { name: '/save', arg: '', desc: '立即把会话历史落盘',
    run: async () => {
      const r = await fetch(API + '/api/save', {method:'POST'});
      const d = await r.json().catch(() => ({}));
      sysNote(d.ok ? '已落盘' : '落盘失败');
    } },
  { name: '/config', arg: '', desc: '打开输入区设置面板',
    run: async () => { togglePanel(true); } },
  { name: '/help', arg: '', desc: '列出可用命令',
    run: async () => {
      const lines = COMMANDS.map(c => c.name + (c.arg ? ' ' + c.arg : '') + ' — ' + c.desc).join('\\n');
      addMessage('assistant', '可用命令：\\n' + lines);
    } },
];

/** 一行浅灰提示，不进历史、不发给模型。 */
function sysNote(text){
  const d = document.createElement('div');
  d.className = 'sysnote';
  d.textContent = text;
  log.appendChild(d); scroll();
  setTimeout(() => { if (d.parentNode) d.remove(); }, 2600);
}

let liveAbort = null;
let stopping = false;      // 正在等 /api/stop 生效
let stopFallback = null;   // 宽限期后硬断连接的定时器

/** 停止按钮的「正在停止…」态：点了立刻有反馈，不等服务端。 */
function markStopping(on){
  if (!stopBtn) return;
  stopBtn.classList.toggle('stopping', !!on);
  stopBtn.textContent = on ? '停止中…' : '■ 停止';
}      // 当前流式请求的 AbortController

/**
 * 停止当前这一轮。
 * 不要先 abort 浏览器这一侧的连接：那样服务端刚发的事件（部分文本、aborted）
 * 前端全收了不到，等于「停止了但内容丢了」。
 * 正确顺序：先 POST /api/stop 让服务端优雅收尾（发 aborted + 落部分文本），
 * 前端继续把流读到底；只有在服务端迟迟不收尾时才硬切连接。
 */
async function stopGeneration(){
  if (!busy || stopping) return;
  stopping = true;
  markStopping(true);
  try {
    await fetch(API + '/api/stop', {method:'POST', headers:{'content-type':'application/json'},
      body: JSON.stringify({reason: '用户手动停止'})});
  } catch (e) { /* 忽略：流也会自然结束 */ }
  // 服务端循环在下一步检查 ctrl.aborted 后就会 break 并 end() 流。
  // 给 2.5s 宽限期；还没结束再硬断，避免「点了停止按钮一直转」。
  stopFallback = setTimeout(() => {
    if (busy && liveAbort) { try { liveAbort.abort(); } catch (e) {} }
  }, 2500);
  stopping = false;
  markStopping(false);
}

/** 输入以 / 开头时弹候选菜单；返回 true 表示输入已被命令接管。 */
function maybeCommand(){
  const raw = input.value;
  const m = parseCmd(raw);
  if (!m) { hideCmds(); return false; }
  const typed = m[1].toLowerCase();
  const hits = COMMANDS.filter(c => c.name.slice(1).indexOf(typed) === 0);
  if (!hits.length) { cmdList = []; hideCmds(); return false; }
  cmdList = hits;
  if (typed && hits.length === 1) cmdSel = 0;
  return true;
}
function renderCmds(){
  cmdsEl.innerHTML = '';
  cmdList.forEach((c, i) => {
    const row = document.createElement('div');
    row.className = 'c' + (i === cmdSel ? ' sel' : '');
    const n = document.createElement('span'); n.className = 'name'; n.textContent = c.name;
    const d = document.createElement('span'); d.className = 'desc'; d.textContent = c.desc;
    row.appendChild(n);
    if (c.arg) { const a = document.createElement('span'); a.className = 'arg'; a.textContent = c.arg; row.appendChild(a); }
    row.appendChild(d);
    row.addEventListener('mousedown', (e) => { e.preventDefault(); cmdSel = i; runCommand(c, ''); });
    cmdsEl.appendChild(row);
  });
  cmdsEl.classList.add('on');
}
function hideCmds(){ cmdsEl.classList.remove('on'); cmdList = []; atHits = []; cdHits = []; }

/* ---------- @ 文件引用补全 ---------- */
let atToken = null;        // 当前正在补全的 @ 片段（起点下标 + 已输内容）
let atHits = [];
let atSel = 0;
let atSeq = 0;             // 防止旧请求覆盖新结果
let atHint = '';           // 候选菜单顶部那句提示（这个列表是相对哪儿算的）

/** 光标前的 @xxx（@ 前面不能是单词字符，数字/字母都算词）。 */
function findAtToken(){
  const pos = input.selectionStart ?? input.value.length;
  const before = input.value.slice(0, pos);
  const BS = String.fromCharCode(92);
  // 字符集含 fzf 扩展语法的符号：' 精确、^ 前缀、$ 后缀、! 排除
  const Q = String.fromCharCode(39);            // 单引号
  const m = new RegExp('(^|[^' + BS + 'w@])@([' + BS + 'w./~' + Q + '^$!-]*)$').exec(before);
  if (!m) return null;
  return { start: pos - (m[2].length + 1), query: m[2], end: pos };
}

/**
 * @ 的路径补全 —— 相对 cwd，'/' 从根开始，'~' 回 $HOME。
 * 目录可以一直往里走，文件选中就填成完整路径。
 */
/** @ 查询的防抖：大目录（如 $HOME）下模糊搜索要几百毫秒，别每敲一下就跑。 */
let atDebounce = null;
function refreshAtMenuSoon(){
  if (atDebounce) clearTimeout(atDebounce);
  atDebounce = setTimeout(() => { atDebounce = null; refreshAtMenu(); }, 110);
}

async function refreshAtMenu(){
  const tok = findAtToken();
  if (!tok) { atToken = null; if (cmdList.length === 0) hideCmds(); return; }
  atToken = tok;
  const seq = ++atSeq;
  try {
    const r = await fetch(API + '/api/files?q=' + encodeURIComponent(tok.query) + chatQuery());
    const d = await r.json();
    if (seq !== atSeq) return;                 // 已被更新的输入取代
    atHits = (d.items || []).slice(0, 40);
    atHint = d.hint || '';
    if (!atHits.length) { hideCmds(); return; }
    atSel = 0;
    renderAtMenu();
  } catch (e) { hideCmds(); }
}

function renderAtMenu(){
  cmdsEl.innerHTML = '';
  if (atHint) {
    const h = document.createElement('div');
    h.className = 'hintrow';
    h.textContent = atHint;
    cmdsEl.appendChild(h);
  }
  atHits.forEach((it, i) => {
    const row = document.createElement('div');
    row.className = 'c' + (i === atSel ? ' sel' : '');
    const n = document.createElement('span'); n.className = 'name';
    // 显示相对 cwd 的短路径（rel）；没有就退回完整路径
    n.textContent = (it.rel || it.path) + (it.dir ? '/' : '');
    n.title = it.path;
    const d = document.createElement('span'); d.className = 'desc';
    d.textContent = it.dir ? '目录' : '文件';
    row.appendChild(n); row.appendChild(d);
    row.addEventListener('mousedown', (e) => { e.preventDefault(); atSel = i; acceptAt(); });
    cmdsEl.appendChild(row);
  });
  cmdsEl.classList.add('on');
}

/**
 * 选中一项：
 *   目录 -> 继续往下走（把 @ 片段换成 目录 + '/'，再拉下一层）
 *   文件 -> 填完整路径，等用户继续打字/发送
 */
function acceptAt(){
  const it = atHits[atSel];
  if (!it || !atToken) return false;
  const v = input.value;
  // 补全写**显示用路径**（rel：和你输入的形式一致 —— 相对就写相对，~/ 就写 ~/，绝对就写绝对）
  const shown = (it.rel || it.path);
  const path = shown + (it.dir ? '/' : ' ');
  const next = v.slice(0, atToken.start) + '@' + path + (it.dir ? '' : v.slice(atToken.end));
  input.value = next;
  const pos = atToken.start + 1 + path.length;
  input.setSelectionRange(pos, pos);
  if (it.dir) {
    atToken = { start: atToken.start, query: shown + '/', end: pos };
    refreshAtMenu();                  // 进目录：接着列下一层（query 用同样的形式）
  } else {
    atToken = null; atHits = [];
    hideCmds();
  }
  autosize(); updateCount(); saveDraft();
  return true;
}

/* ---------- /cd 目录预览（和 @ 同一套路径逻辑，只是只列目录） ---------- */
let cdHits = [];           // 候选目录（{path,name}）
let cdSel = 0;
let cdSeq = 0;
let cdHint = '';

/** 输入是 "/cd xxx" 时返回 xxx（不含 /cd 前缀），否则 null。 */
function cdArg(){
  const BS = String.fromCharCode(92);
  const m = new RegExp('^/cd(?:' + BS + 's+(.*))?$').exec(input.value);
  return m ? (m[1] ?? '') : null;
}

/** 输入是 /cd 就实时拉候选目录（预览），不是就收起。 */
/** /cd 的目录搜索同样防抖。 */
let cdDebounce = null;
function refreshCdMenuSoon(){
  if (cdDebounce) clearTimeout(cdDebounce);
  cdDebounce = setTimeout(() => { cdDebounce = null; refreshCdMenu(); }, 110);
}

async function refreshCdMenu(){
  const arg = cdArg();
  if (arg === null) { cdHits = []; return; }
  cmdList = [];   // 这一屏是目录菜单，不是命令菜单
  // 空参数（只打了 /cd）：列**当前 cwd**的内容（后端按 cwd 处理空 q）
  const q = arg.trim();
  const seq = ++cdSeq;
  try {
    const r = await fetch(API + '/api/dirs?q=' + encodeURIComponent(q) + chatQuery());
    const d = await r.json();
    if (seq !== cdSeq) return;                 // 已被更新的输入取代
    cdHits = d.dirs || [];
    cdHint = arg.trim() === '' ? ((d.shown || d.cwd || '') + ' —— 也可直接打路径') : (d.hint || '');
    if (!cdHits.length) { hideCmds(); return; }
    cdSel = 0;
    renderCdMenu();
  } catch (e) { cdHits = []; }
}

function renderCdMenu(){
  cmdsEl.innerHTML = '';
  if (cdHint) {
    const h = document.createElement('div');
    h.className = 'hintrow';
    h.textContent = cdHint;
    cmdsEl.appendChild(h);
  }
  cdHits.forEach((d, i) => {
    const row = document.createElement('div');
    row.className = 'c' + (i === cdSel ? ' sel' : '');
    const n = document.createElement('span'); n.className = 'name';
    // '..' 显示成 ..；其它显示相对 cwd 的短路径（rel），没有就退回完整路径
    n.textContent = d.name === '..' ? '..' : (d.rel || d.path);
    n.title = d.path;
    const t = document.createElement('span'); t.className = 'desc';
    t.textContent = d.name === '..' ? '上一层' : '目录';
    row.appendChild(n); row.appendChild(t);
    row.addEventListener('mousedown', (e) => { e.preventDefault(); cdSel = i; acceptCd(); });
    cmdsEl.appendChild(row);
  });
  cmdsEl.classList.add('on');
}

/**
 * 选中目录：填进输入框（保留 /cd 前缀）并**继续列下一层**，
 * 像 @ 那样一路走进去；用户回车才算真的 /cd。
 */
function acceptCd(){
  const d = cdHits[cdSel];
  if (!d) return false;
  // 写显示用路径（rel）—— 和你输入的形式一致
  input.value = '/cd ' + (d.rel || d.path);
  const end = input.value.length;
  input.setSelectionRange(end, end);
  cdHits = [];
  hideCmds();
  autosize(); updateCount(); saveDraft();
  refreshCdMenu();          // 接着列这个目录的下一层
  return true;
}

async function runCommand(cmd, rest){
  hideCmds();
  input.value = '';
  drafts.delete(activeId);
  autosize(); updateCount();
  try { await cmd.run(rest || ''); }
  catch (e) { sysNote('命令失败：' + (e && e.message ? e.message : e)); }
}

/** 提交输入：以 / 开头走命令，处理中则排队，否则立即发送。 */
function submitInput(pendingMode){
  pendingMode = pendingMode || 'inject';
  const text = input.value;
  const ready = readyAttaches();
  if (attaches.some(a => a.uploading)) { sysNote('图片还在上传，稍等一下再发'); return; }
  if ((!text.trim() && !ready.length) || text.length > CFG.maxChars) return;
  if (!ready.length && maybeCommand()) {
    const m = parseCmd(text);
    const typed = (m && m[1] || '').toLowerCase();
    const hits = COMMANDS.filter(c => c.name.slice(1).indexOf(typed) === 0);
    if (hits.length) {
      // 输入是 /cd（带目录参数）时，菜单里对应的是目录候选不是命令候选，
      // cmdSel 可能是别的命令的旧值 —— 直接取精确匹配的 /cd。
      const exact = hits.find(c => c.name === '/' + typed);
      const pick = exact || hits[Math.min(cmdSel, hits.length - 1)] || hits[0];
      runCommand(pick, m && m[2] || '');
      return;
    }
  }
  input.value = '';
  drafts.delete(activeId);
  autosize(); updateCount();
  if (busy) {
    if (CFG.queueWhileBusy) { queue.push({ text: text, images: ready }); clearAttaches(); renderQueue(); }
    else { sysNote('正在处理中，稍后再发'); restoreAttaches(ready); }
    updateCount();
    return;
  }
  clearAttaches();
  if (text.trim()) sentHistory.push(text);
  histIdx = -1;
  sendMessage(text, ready);
}

function setBusy(b){
  busy = b;
  send.disabled = b || (!input.value.trim() && !attaches.length);
  send.classList.toggle('busy', b);
  sendTxt.textContent = b ? '处理中' : '发送';
  send.title = b ? '正在处理中…' : '发送 (Enter)';
  if (b) input.removeAttribute('disabled');
  stopBtn.classList.toggle('on', b);
  refreshPlaceholder();
  renderChats();
}

// 点空白处收起选项 popover
document.addEventListener('click', (e) => {
  if (!cfgBarOpen) return;
  const bar = cfgBarNode();
  if (bar && bar.contains(e.target)) return;
  cfgBarOpen = false;
  renderCfgBar();
});

form.addEventListener('submit', (e) => { e.preventDefault(); submitInput(); });
input.addEventListener('input', () => {
  autosize(); updateCount(); saveDraft();
  // /cd 的目录预览优先：它自己就是一个带候选的命令
  // 注意：这里必须把**别的菜单的残留状态**一起清掉。否则从 /c（命令菜单，cmdList 有值）
  // 继续打成 /cd 时，cmdList 还留着 /clear,/cd,/config 这份旧列表，回车会被
  // 「命令菜单回车」分支当成 /clear 执行 —— 把整个会话清空（曾经的真 bug）。
  if (cdArg() !== null) { cmdList = []; atHits = []; refreshCdMenuSoon(); }
  else if (maybeCommand()) { cmdSel = 0; atHits = []; cdHits = []; renderCmds(); }
  else { cmdList = []; cdHits = []; refreshAtMenuSoon(); }   // 不在输入 / 命令时看是不是 @ 文件引用
});
input.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;            // 输入法候选上屏时不误发
  // 命令候选菜单打开时，上下选择、Tab/Enter 采用、Esc 关闭
  // /cd 目录预览菜单：上下选、Tab/Enter 采用、Esc 关
  if (cdHits.length && cmdsEl.classList.contains('on')) {
    if (e.key === 'ArrowDown') { e.preventDefault(); cdSel = (cdSel + 1) % cdHits.length; renderCdMenu(); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); cdSel = (cdSel - 1 + cdHits.length) % cdHits.length; renderCdMenu(); return; }
    if (e.key === 'Tab') { e.preventDefault(); acceptCd(); return; }
    if (e.key === 'Escape') { e.preventDefault(); cdHits = []; hideCmds(); return; }
    // Enter 不拦截：让 /cd <路径> 正常回车执行
  }
  // @ 文件补全菜单优先于命令菜单（它更局部）
  if (atHits.length && cmdsEl.classList.contains('on') && !cmdList.length) {
    if (e.key === 'ArrowDown') { e.preventDefault(); atSel = (atSel + 1) % atHits.length; renderAtMenu(); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); atSel = (atSel - 1 + atHits.length) % atHits.length; renderAtMenu(); return; }
    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); acceptAt(); return; }
    if (e.key === 'Escape') { e.preventDefault(); atHits = []; hideCmds(); return; }
  }
  // 只有「这一屏显示的就是命令菜单」时才接管回车（/cd 目录菜单、@ 菜单各有自己的分支）
  if (cmdList.length && !cdHits.length && !atHits.length && cmdsEl.classList.contains('on')) {
    if (e.key === 'ArrowDown') { e.preventDefault(); cmdSel = (cmdSel + 1) % cmdList.length; renderCmds(); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); cmdSel = (cmdSel - 1 + cmdList.length) % cmdList.length; renderCmds(); return; }
    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
      e.preventDefault();
      const m = parseCmd(input.value);
      const typed = ((m && m[1]) || '').toLowerCase();
      // 用**当前输入**重新算候选，且完整命令名（如 /cd）优先 —— 绝不拿可能过期的 cmdList 下标去执行
      const hits = COMMANDS.filter(c => c.name.slice(1).indexOf(typed) === 0);
      const pick = hits.find(c => c.name === '/' + typed) || hits[Math.min(cmdSel, hits.length - 1)] || hits[0];
      if (!pick) { hideCmds(); return; }
      runCommand(pick, (m && m[2]) || '');
      return;
    }
    if (e.key === 'Escape') { e.preventDefault(); hideCmds(); return; }
  }
  if (e.key === 'Enter' && !e.shiftKey) {
    const mod = e.ctrlKey || e.metaKey;
    // 处理中：按键本身区分语义 —— Enter 注入当前轮，Ctrl/⌘+Enter 排队。
    // 空闲时沿用 sendOnEnter 配置。
    if (busy) {
      if (mod) { e.preventDefault(); submitInput('queue'); return; }
      if (CFG.sendOnEnter) { e.preventDefault(); submitInput('inject'); return; }
      return;
    }
    if (CFG.sendOnEnter ? !mod : mod) { e.preventDefault(); submitInput(); return; }
  }
  if (e.key === 'Escape' && busy) { e.preventDefault(); stopGeneration(); return; }
  if (e.key === 'ArrowUp' && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
    if (input.selectionStart === 0 && input.selectionEnd === 0 && takeBackPrev()) e.preventDefault();
    return;
  }
  if (e.key === 'ArrowDown' && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
    if (input.selectionStart === input.value.length && takeForwardNext()) e.preventDefault();
    return;
  }
  if (e.key === 'Escape') {                                   // Esc 清空输入
    if (input.value) { input.value = ''; drafts.delete(activeId); autosize(); updateCount(); }
  }
});

/* ---------- 设置面板 ---------- */
const gearBtn = document.getElementById('gear');
const panelEl = document.getElementById('panel');

const SETTING_FIELDS = [
  { key: 'sendOnEnter',     label: 'Enter 直接发送',        kind: 'bool' },
  { key: 'queueWhileBusy',  label: '处理中允许排队',        kind: 'bool' },
  { key: 'showHint',        label: '显示快捷键提示',        kind: 'bool' },
  { key: 'showCount',       label: '显示字数计数',          kind: 'bool' },
  { key: 'autoFocus',       label: '发送后聚焦输入框',      kind: 'bool' },
  { key: 'showToolCalls',   label: '显示工具调用卡片',      kind: 'bool' },
  { key: 'autoStop',        label: '切会话时停止生成',      kind: 'bool' },
  { key: 'maxChars',        label: '输入上限（字符）',      kind: 'num', min: 500, max: 200000, step: 500 },
  { key: 'maxInputHeight',  label: '输入框最大高度（px）',  kind: 'num', min: 80, max: 600, step: 10 },
  { key: 'fontPx',          label: '输入框字号（px）',      kind: 'num', min: 12, max: 20, step: 1 },
  { key: 'webSearch',       label: '联网搜索',              kind: 'enum',
    options: [['auto', '工具'], ['server', '服务端'], ['off', '关闭']] },
];

function renderPanel(){
  panelEl.innerHTML = '';
  const h = document.createElement('h3'); h.textContent = '输入区设置';
  panelEl.appendChild(h);
  for (const f of SETTING_FIELDS) {
    const row = document.createElement('div'); row.className = 'row';
    const lab = document.createElement('label'); lab.textContent = f.label;
    row.appendChild(lab);
    if (f.kind === 'enum') {
      const wrap = document.createElement('div'); wrap.className = 'seg';
      for (const opt of f.options) {
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = opt[1];
        b.className = 'segb' + (CFG[f.key] === opt[0] ? ' on' : '');
        b.title = f.label + '：' + opt[1];
        b.addEventListener('click', () => {
          CFG[f.key] = opt[0];
          saveSettings({[f.key]: opt[0]});
          wrap.querySelectorAll('.segb').forEach(x => x.classList.remove('on'));
          b.classList.add('on');
          sysNote('联网搜索：' + opt[1]);
        });
        wrap.appendChild(b);
      }
      row.appendChild(wrap);
    } else if (f.kind === 'bool') {
      const sw = document.createElement('button');
      sw.type = 'button'; sw.className = 'sw' + (CFG[f.key] ? ' on' : '');
      sw.setAttribute('role', 'switch');
      sw.setAttribute('aria-checked', CFG[f.key] ? 'true' : 'false');
      sw.title = f.label;
      sw.addEventListener('click', () => {
        sw.classList.toggle('on');
        const on = sw.classList.contains('on');
        sw.setAttribute('aria-checked', on ? 'true' : 'false');
        CFG[f.key] = on;
        saveSettings({[f.key]: on});
      });
      row.appendChild(sw);
    } else {
      const box = document.createElement('div'); box.className = 'num';
      const inp = document.createElement('input');
      inp.type = 'number';
      inp.min = String(f.min); inp.max = String(f.max); inp.step = String(f.step);
      inp.value = String(CFG[f.key]);
      inp.addEventListener('change', () => {
        let n = Math.round(Number(inp.value));
        if (!Number.isFinite(n)) n = CFG[f.key];
        n = Math.min(f.max, Math.max(f.min, n));
        inp.value = String(n);
        CFG[f.key] = n;
        saveSettings({[f.key]: n});
      });
      box.appendChild(inp);
      row.appendChild(box);
    }
    panelEl.appendChild(row);
  }
  const footrow = document.createElement('div'); footrow.className = 'footrow';
  const resetBtn = document.createElement('button');
  resetBtn.id = 'cfgreset'; resetBtn.type = 'button'; resetBtn.textContent = '恢复默认';
  resetBtn.addEventListener('click', async () => {
    try {
      const r = await fetch(API + '/api/settings/reset', {method:'POST'});
      const d = await r.json();
      if (d && d.settings) CFG = Object.assign({}, CFG, d.settings);
    } catch (e) {}
    applySettings(); renderPanel();
    sysNote('设置已恢复默认');
  });
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button'; closeBtn.textContent = '完成';
  closeBtn.addEventListener('click', () => togglePanel(false));
  footrow.appendChild(resetBtn); footrow.appendChild(closeBtn);
  panelEl.appendChild(footrow);
}

function togglePanel(on){
  const show = on === undefined ? !panelEl.classList.contains('on') : on;
  panelEl.classList.toggle('on', show);
  gearBtn.classList.toggle('on', show);
  if (show) renderPanel();
}
gearBtn.addEventListener('click', () => togglePanel());
document.addEventListener('click', (e) => {
  if (!panelEl.classList.contains('on')) return;
  if (panelEl.contains(e.target) || gearBtn.contains(e.target)) return;
  togglePanel(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && panelEl.classList.contains('on')) { togglePanel(false); }
});

/* 拖拽 / 粘贴 / 选文件：
   图片 -> 作为附件上传（模型能直接看见）；其它文件 -> 还是把文件名填进输入框 */
const composer = document.getElementById('composer');
['dragover', 'dragenter'].forEach(ev => composer.addEventListener(ev, (e) => {
  if (e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf('Files') >= 0) {
    e.preventDefault(); form.classList.add('drag');
  }
}));
['dragleave', 'drop'].forEach(ev => composer.addEventListener(ev, () => form.classList.remove('drag')));
function isImageFile(f){ return f && String(f.type || '').indexOf('image/') === 0; }
composer.addEventListener('drop', (e) => {
  const files = e.dataTransfer && e.dataTransfer.files;
  if (!files || !files.length) return;
  e.preventDefault();
  const all = Array.from(files);
  const imgs = all.filter(isImageFile);
  const others = all.filter(f => !isImageFile(f));
  if (imgs.length) addImageFiles(imgs);
  if (others.length) {
    const names = others.map(f => f.name).join(' ');
    input.value = (input.value ? input.value.replace(/\\s*$/, ' ') : '') + names + ' ';
    autosize(); updateCount();
  }
  input.focus();
});
/* 粘贴截图：剪贴板里有图片就直接变成附件（文字照常粘贴进输入框） */
input.addEventListener('paste', (e) => {
  const items = (e.clipboardData && e.clipboardData.items) || [];
  const files = [];
  for (const it of Array.from(items)) {
    if (it && it.kind === 'file' && String(it.type || '').indexOf('image/') === 0) {
      const f = it.getAsFile();
      if (f) files.push(f);
    }
  }
  if (!files.length) return;
  e.preventDefault();
  addImageFiles(files);
  input.focus();
});
/* 附件按钮 / 文件选择框 */
if (attachBtn && fileInput) {
  attachBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const fs = fileInput.files;
    if (fs && fs.length) addImageFiles(fs);
    fileInput.value = '';
    input.focus();
  });
}

stopBtn.addEventListener('click', () => stopGeneration());
document.addEventListener('click', (e) => {
  if (!cmdsEl.contains(e.target) && e.target !== input) hideCmds();
});
document.getElementById('newchat').addEventListener('click', newChat);

/* ---------- 状态徽标 ---------- */
/** 成本：token 用量 + 折算金额（后端按 DeepSeek 定价算好的）。 */
let costStats = null;
/**
 * 拉当前**会话**的成本。必须带 ?chat=<activeId>：
 * 服务端只认自己的 active，前端切会话后不同步过去会显示错的那条。
 */
async function refreshCost(){
  try {
    const q = activeId ? ('?chat=' + encodeURIComponent(activeId)) : '';
    const r = await fetch(API + '/api/cost' + q);
    if (!r.ok) return;
    const d = await r.json();
    if (d && d.ok) costStats = d;
    if (typeof renderCfgBar === 'function') renderCfgBar();
  } catch (e) { /* 拿不到就不显示 */ }
}

async function refreshStats(){
  try {
    const q = activeId ? ('?chat=' + encodeURIComponent(activeId)) : '';
    const r = await fetch(API + '/api/stats' + q);
    if (!r.ok) return;
    const s = await r.json();
    badge.textContent = 'v4 · turns ' + s.turns + (s.busy ? ' · busy' : '') + ' · chats ' + s.chats;
    foot.textContent = 'pid ' + s.pid + ' · 会话 ' + s.chats;
    metaStats = { turns: s.turns || 0, messages: s.messages || 0, chats: s.chats || 0, busy: !!s.busy };
    if (s.persist && s.persist.lastSavedAt) lastSavedAt = s.persist.lastSavedAt;
    await refreshCost();
    renderMeta();
  } catch (e) { /* 状态徽标失败不影响聊天 */ }
}
refreshStats();
setInterval(refreshStats, 5000);

applySettings();

/** 启动：URL 里有 /chat/<id> 就选它，否则用服务端的 active。 */
async function boot(){
  await loadSettings();
  const fromUrl = routeChatId();
  if (fromUrl) {
    activeId = fromUrl;
    saveDraft();          // 先记下（随后 restoreDraft 会读它）
  }
  await refreshHistory(false);
  if (fromUrl && typeof activeId === 'string' && activeId !== fromUrl) {
    // URL 里的会话不存在（被删了 / 手打了错的）：退回服务端 active 并纠正 URL
    activeId = fromUrl;
    await refreshHistory(false);
  }
  // cwd 是 per-chat 的 —— 得等 activeId 定下来再拉（原来在 refreshHistory 之前调，
  // 那时候 activeId 还是 null，拿的是服务端 active 的，会张冠李戴）
  await loadCwd();
  syncRoute(true);
}
boot();

// 浏览器前进 / 后退：按 URL 切会话
window.addEventListener('popstate', () => {
  const id = routeChatId();
  if (!id || id === activeId || busy) return;
  saveDraft();
  activeId = id;
  renderChats();
  refreshHistory(false);
  refreshCost();            // 后退/前进换会话，成本也要跟着换
  loadCwd();                // cwd 也是 per-chat 的
});
`;

// @def page
function page(base = ''): string {
  const B = String(base || '').replace(/\/+$/, '');
  let html = pageApp(base);
  const link = '<a id="defs-link" href="' + B + '/defs" target="_blank" title="查看 live 命名空间里的定义" style="margin-left:8px;font-size:12px;color:#6ea8fe;text-decoration:none;border:1px solid rgba(110,168,254,.45);padding:2px 7px;border-radius:6px;white-space:nowrap;font-family:ui-monospace,Menlo,monospace">defs</a>';
  const i = html.indexOf('</header>');
  if (i >= 0) html = html.slice(0, i) + link + html.slice(i);
  return html;
}

// @def DATA_FILE
const DATA_FILE = nodePath.join(host.workspace.root, 'app', 'chats.json');

// @def P
const P = g.chatPersist ??= {
  loaded: false,
  loading: null as Promise<boolean> | null,
  timer: null as any,
  dirty: false,
  writes: 0,
  lastSavedAt: 0,
  lastError: '' as string,
};

// @def DEBOUNCE_MS
const DEBOUNCE_MS = 800;

// @def dataFile
function dataFile(): string {
  return DATA_FILE;
}

// @def load
async function load(): Promise<boolean> {
  if (P.loaded) return true;
  if (P.loading) return P.loading;
  P.loading = (async () => {
    try {
      const raw = await nodeFs.readFile(DATA_FILE, 'utf8');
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

// @def saveNow
async function saveNow(): Promise<boolean> {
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
    await nodeFs.mkdir(nodePath.dirname(DATA_FILE), { recursive: true });
    const tmp = DATA_FILE + '.tmp';
    await nodeFs.writeFile(tmp, JSON.stringify(payload), 'utf8');
    await nodeFs.rename(tmp, DATA_FILE);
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

// @def markDirty
function markDirty(immediately = false): void {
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

// @def flush
async function flush(): Promise<void> {
  if (P.timer) {
    clearTimeout(P.timer);
    P.timer = null;
  }
  if (P.dirty) await saveNow();
}

// @def stats
function stats() {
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

// @def ROOT
const ROOT = host.workspace.root;

// @def parseUrl
function parseUrl(req: IncomingMessage): URL {
  return new URL(req.url || '/', 'http://127.0.0.1');
}

// @def convMessages
function convMessages(id: string): any[] {
  g.state ??= {};
  g.state.conv ??= {};
  g.state.conv[id] ??= { messages: [] };
  g.state.conv[id].messages ??= [];
  return g.state.conv[id].messages;
}

// @def dropConv
function dropConv(id: string): void {
  if (g.state?.conv) delete g.state.conv[id];
}

// @def cwdOf
function cwdOf(chatId) {
  const v = chatId ? g.state?.cwdByChat?.[chatId] : "";
  const raw = typeof v === "string" && v ? v : "";
  if (!raw) return homeDir();
  if (raw === homeDir() || raw.startsWith(homeDir() + "/")) return raw;
  // 兼容超老的「工作区相对」值（/app）—— 转成真实路径
  if (raw.startsWith("/")) {
    const migrated = raw === "/" ? ROOT : nodePath.join(ROOT, raw.slice(1));
    if (nodePath.resolve(migrated) !== raw) {
      if (chatId && g.state?.cwdByChat) g.state.cwdByChat[chatId] = migrated;
      return migrated;
    }
  }
  return raw;
}

// @def ensureCwdMap
function ensureCwdMap() {
  g.state ??= {};
  if (g.state.cwdByChat) return;
  g.state.cwdByChat = {};
  const old = g.state.cwd;
  const id = g.state.chats?.active;
  if (typeof old === "string" && old && id) g.state.cwdByChat[id] = old;
}

// @def currentCwd
function currentCwd(chatId) {
  ensureCwdMap();
  const id = chatId && alive(String(chatId)) ? String(chatId) : g.state.chats?.active;
  return cwdOf(id);
}

// @def resolveCwd
function resolveCwd(p, baseCwd) {
  let raw = String(p ?? "").trim();
  if (raw === "~") raw = homeDir();
  else if (raw.startsWith("~/")) raw = nodePath.join(homeDir(), raw.slice(2));
  const base = baseCwd || currentCwd();
  const joined = raw.startsWith("/") ? raw : nodePath.join(base, raw || ".");
  return nodePath.resolve(joined);
}

// @def displayCwd
function displayCwd(p) {
  const abs = p || currentCwd();
  const h = homeDir();
  if (abs === h) return '~';
  if (abs.startsWith(h + '/')) return '~' + abs.slice(h.length);
  return abs;
}

// @def SKIP_DIRS
const SKIP_DIRS = new Set(['node_modules', '.git', '.cache', 'dist', 'build', '.next', 'coverage', 'target', '.venv', '__pycache__']);

// @def FUZZY_MAX_DEPTH
const FUZZY_MAX_DEPTH = 5;

// @def FUZZY_MAX_CANDIDATES
const FUZZY_MAX_CANDIDATES = 3000;

// @def listWorkspacePath
async function listWorkspacePath(
  q,
  cwd,
  opts = {},
) {
  const raw = String(q ?? '').trim();
  const dirsOnly = opts.dirsOnly === true;

  // 1) 拆「目录部分 + 搜索词」。以 / 结尾（或空 / ~）= 只想列目录，不是搜索。
  let dirPart = '';
  let term = '';
  if (raw === '' || raw === '~' || raw.endsWith('/')) {
    dirPart = raw;
  } else {
    const cut = raw.lastIndexOf('/');
    if (cut < 0) term = raw;
    else { dirPart = raw.slice(0, cut + 1); term = raw.slice(cut + 1); }
  }
  let base = dirPart === '' ? (cwd || homeDir()) : resolveCwd(dirPart, cwd);

  // 显示形式跟着输入走（绝对/~/相对）
  const style = (raw === '~' || raw.startsWith('~/')) ? 'tilde'
    : raw.startsWith('/') ? 'abs'
    : 'rel';
  const home = homeDir();

  // —— /cd（dirsOnly）：**不做模糊搜索**，就是 ls ——
  //    目标目录存在就列它；不存在就退到父目录做「名字前缀过滤」（老行为）。
  if (dirsOnly) {
    let db = resolveCwd(raw, cwd);            // '' -> cwd；'~' -> $HOME；'/x' -> /x
    let leaf = '';
    let st0 = null;
    try { st0 = await nodeFs.stat(db); } catch { st0 = null; }
    if (!st0 || !st0.isDirectory()) {
      const cut = db.lastIndexOf('/');
      leaf = db.slice(cut + 1);
      db = cut <= 0 ? '/' : db.slice(0, cut);
    }
    const res = [];
    if (!leaf && db !== '/') {
      res.push({ path: db.slice(0, db.lastIndexOf('/')) || '/', name: '..', dir: true });
    }
    try {
      const ents = await nodeFs.readdir(db, { withFileTypes: true });
      for (const e of ents) {
        const name = String(e.name);
        if (name === 'node_modules') continue;
        if (!e.isDirectory?.()) continue;                       // /cd 只列目录
        if (leaf && !name.toLowerCase().startsWith(leaf.toLowerCase())) continue;
        if (name.startsWith('.') && !raw.includes('.')) continue;
        res.push({ path: (db === '/' ? '/' : db + '/') + name, name, dir: true });
      }
    } catch { /* 读不了就当空 */ }
    res.sort((a, b) => (a.name === '..' ? -1 : b.name === '..' ? 1 : a.name.localeCompare(b.name)));
    for (const it of res) it.rel = displayFor(it, style, home, cwd || home);
    return { items: res.slice(0, 60), base: db, leaf, style, mode: 'ls' };
  }

  let out = [];

  // 2) 没搜索词：列目录
  if (!term) {
    let st = null;
    try { st = await nodeFs.stat(base); } catch { st = null; }
    if (st && st.isDirectory()) {
      // 「上一层」入口
      if (base !== '/') {
        out.push({ path: base.slice(0, base.lastIndexOf('/')) || '/', name: '..', dir: true });
      }
      try {
        const ents = await nodeFs.readdir(base, { withFileTypes: true });
        for (const e of ents) {
          const name = String(e.name);
          if (name === 'node_modules') continue;
          const isDir = !!e.isDirectory?.();
          if (dirsOnly && !isDir) continue;
          // 默认不列隐藏项（输入里出现 . 时才显示）
          if (name.startsWith('.') && !raw.includes('.')) continue;
          out.push({ path: (base === '/' ? '/' : base + '/') + name, name, dir: isDir });
        }
      } catch { /* 读不了就当空 */ }
      out.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : (a.dir ? -1 : 1)));
    } else {
      // 目录不存在 -> 把最后一段当搜索词，退到父目录去模糊搜
      const cut = base.lastIndexOf('/');
      term = base.slice(cut + 1);
      base = cut <= 0 ? '/' : base.slice(0, cut);
    }
  }

  // 3) 有搜索词：递归收集候选，交给 fzf 模糊匹配
  if (term) {
    // 目录部分不存在（比如打的是 @ap/rtes）：退回 cwd，整串当搜索词，
    // 并让 fzf 去匹配**相对路径**（这样 ap/rtes 能命中 app/routes.ts）。
    let st = null;
    try { st = await nodeFs.stat(base); } catch { st = null; }
    if (!st || !st.isDirectory()) { base = cwd || homeDir(); term = raw; }
    const cands = [];
    const walk = async (dir, depth, relPrefix) => {
      if (depth > FUZZY_MAX_DEPTH || cands.length >= FUZZY_MAX_CANDIDATES) return;
      let ents = [];
      try { ents = await nodeFs.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        const name = String(e.name);
        if (SKIP_DIRS.has(name)) continue;
        if (name.startsWith('.') && !term.startsWith('.')) continue;
        const isDir = !!e.isDirectory?.();
        const abs = dir === '/' ? '/' + name : dir + '/' + name;
        const rel = relPrefix ? relPrefix + '/' + name : name;
        if (!dirsOnly || isDir) cands.push({ path: abs, name, dir: isDir, relToBase: rel });
        if (isDir) await walk(abs, depth + 1, rel);
      }
    };
    await walk(base, 0, '');
    if (cands.length) {
      const fzf = new Fzf(cands, { limit: 60, match: extendedMatch, selector: (x) => x.relToBase });
      out = fzf.find(term).map((r) => r.item);
    }
  }

  // 4) 显示用路径（相对 cwd / ~ / 绝对，跟着输入风格）
  for (const it of out) it.rel = displayFor(it, style, home, cwd || home);
  return { items: out.slice(0, 60), base, leaf: term, style };
}

// @def displayFor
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

// @def listWorkspaceDirs
async function listWorkspaceDirs(q: string, cwd: string): Promise<Array<{ path: string; name: string }>> {
  const r = await listWorkspacePath(q, cwd, { dirsOnly: true });
  return r.items.map((x) => ({ path: x.path, name: x.name }));
}

// @def lsHint
function lsHint(q: string): string {
  const raw = String(q ?? '').trim();
  if (!raw) return '相对当前目录；~ 回 $HOME';
  if (raw === '~') return '~ = $HOME';
  if (raw.startsWith('~/')) return '从 $HOME 开始';
  if (raw.startsWith('/')) return '真实绝对路径';
  return '相对当前目录（前缀匹配）';
}

// @def previewHint
function previewHint(q: string): string {
  const raw = String(q ?? '').trim();
  if (!raw) return '相对当前目录；~ 回 $HOME';
  if (raw === '~') return '~ = $HOME';
  // 不以 / 结尾 = 在模糊搜索（用 fzf 扩展语法）
  if (!raw.endsWith('/')) return "模糊搜索：'精确 ^前缀 后缀$ !排除";
  if (raw.startsWith('~/')) return '从 $HOME 开始';
  if (raw.startsWith('/')) return '真实绝对路径';
  return '相对当前目录';
}

// @def listWorkspaceFiles
async function listWorkspaceFiles(base = ''): Promise<string[]> {
  const out: string[] = [];
  const skip = new Set(['node_modules', '.git', '.cache', 'dist', 'build']);
  const root = String(base || '').replace(/^\/+|\/+$/g, '');
  async function walk(rel: string, depth: number) {
    if (depth > 4 || out.length > 400) return;
    let entries: any[];
    try { entries = await nodeFs.readdir(nodePath.join(ROOT, rel), { withFileTypes: true }); }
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

// @def readJson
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

// @def readRawBody
async function readRawBody(req: IncomingMessage, limit = MAX_IMAGE_BYTES + 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    const b = c as Buffer;
    size += b.length;
    if (size > limit) throw new Error('body too large (max ' + Math.round(limit / 1048576) + ' MiB)');
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}

// @def SETTINGS_DEFAULTS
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

// @def SETTINGS_BOUNDS
const SETTINGS_BOUNDS = {
  maxChars: [500, 200000],
  maxInputHeight: [80, 600],
  fontPx: [12, 20],
};

// @def settingsStore
function settingsStore(): Record<string, unknown> {
  g.state ??= {};
  const cur = (g.state.settings ??= {}) as Record<string, unknown>;
  for (const [k, v] of Object.entries(SETTINGS_DEFAULTS)) {
    if (cur[k] === undefined) cur[k] = v;
  }
  return cur;
}

// @def sanitizeSettings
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

// @def json
const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

// @def busy
const busy = (globalThis as any).appBusy ??= { value: false, chat: null };

// @def NOW
const NOW = () => Date.now();

// @def basePath
function basePath(): string {
  const raw = String(g.state?.basePath ?? process.env.APP_BASE_PATH ?? '').trim();
  if (!raw || raw === '/') return '';
  return '/' + raw.replace(/^\/+|\/+$/g, '');
}

// @def stripBase
function stripBase(pathname: string): string | null {
  const b = basePath();
  if (!b) return pathname;
  if (pathname === b) return '/';
  if (pathname.startsWith(b + '/')) return pathname.slice(b.length);
  return null;
}

// @def costOf
function costOf(c, peak) {
  const prompt = Number(c?.prompt ?? 0);
  const completion = Number(c?.completion ?? 0);
  let hit = Number(c?.hit ?? 0);
  let miss = Number(c?.miss ?? 0);
  if (!hit && !miss) miss = prompt;                        // 老数据：全按未命中算
  else if (hit + miss < prompt) miss = prompt - hit;       // 对齐一下总数
  const cacheRate = prompt > 0 ? hit / prompt : 0;

  // recordUsage 里已经按「**这次调用发生那一刻**的时段」把钱算好了，
  // 这里直接累加值 —— 不能拿当前时段去重算历史（过了高峰账就变了）。
  if (c && typeof c.cny === 'number' && c.cny > 0) {
    const hitCny = Number(c.hitCny ?? 0);
    const missCny = Number(c.missCny ?? 0);
    const completionCny = Number(c.completionCny ?? 0);
    return { hit, miss, hitCny, missCny, promptCny: hitCny + missCny, completionCny, cny: c.cny, cacheRate };
  }

  // 兜底（老数据没记钱）：按当前时段重算
  const band = peak ? 'peak' : 'off';
  const hitCny = (hit / 1e6) * PRICE.inHit[band];
  const missCny = (miss / 1e6) * PRICE.inMiss[band];
  const completionCny = (completion / 1e6) * PRICE.out[band];
  const promptCny = hitCny + missCny;
  return { hit, miss, hitCny, missCny, promptCny, completionCny, cny: promptCny + completionCny, cacheRate };
}

// @def costSummary
function costSummary(chatId) {
  const empty = { calls: 0, prompt: 0, completion: 0, hit: 0, miss: 0, estimated: 0 };
  const c = g.state?.cost ?? empty;
  const peak = isPeakNow();
  const total = costOf(c, peak);
  // 哪条会话的成本：**参数优先**（前端切换会话时传 activeId），
  // 否则退回服务端记录的 active —— 之前只认服务端 active，
  // 前端切到别的会话后显示的仍是旧会话的成本。
  const stored = store().active;
  const active = chatId && alive(String(chatId)) ? String(chatId) : stored;
  const byChat = g.state?.costByChat ?? {};
  const cur = byChat[active] ?? empty;
  const curCost = costOf(cur, peak);
  const pack = (c, cost) => ({
    calls: c.calls ?? 0,
    prompt: c.prompt ?? 0,
    completion: c.completion ?? 0,
    tokens: (c.prompt ?? 0) + (c.completion ?? 0),
    estimatedTimes: c.estimated ?? 0,
    ...cost,
  });
  return {
    chatId: active,
    peak,
    currency: CURRENCY,
    price: PRICE,
    total: pack(c, total),
    chat: pack(cur, curCost),
  };
}

// @def handle
async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // def 查看器走独立处理；其余全部交给原 handle（handleApp）
  const url = new URL(req.url ?? '/', 'http://localhost');
  const stripped = stripBase(url.pathname);
  const method = (req.method ?? 'GET').toUpperCase();
  if (stripped !== null && (
      (method === 'GET'
        && (stripped === '/defs' || stripped === '/defs/' || stripped === '/api/defs' || stripped.startsWith('/api/defs/')))
      || (method === 'POST' && stripped.startsWith('/api/defs/'))
  )) {
    return handleDefs(req, res, stripped, url);
  }
  return handleApp(req, res);
}

// @def loadStamp
const loadStamp = { at: Date.now(), pid: process.pid };

// @def appServer
const appServer = g.appServer ??= {};

// @def DEFAULT_PORT
const DEFAULT_PORT = 3456;

// @def isRunning
function isRunning(): boolean {
  return !!g.appServer.server?.listening;
}

// @def url
function url(): string {
  return g.appServer.url ?? `http://127.0.0.1:${g.appServer.port ?? DEFAULT_PORT}`;
}

// @def start
async function start(port: number = DEFAULT_PORT): Promise<{ server: http.Server; url: string }> {
  const live = g.appServer.server as http.Server | undefined;
  if (live?.listening) {
    // 已经在监听：直接复用（requestedPort 才是"要过什么"，实际端口可能因占用而顺延）
    const bound = (live.address() as any)?.port;
    const asked = g.appServer.requestedPort ?? bound;
    if (bound === port || asked === port) return { server: live, url: g.appServer.url };
    // 真的换了端口要求才让出
    g.appServer.server = undefined;
    await new Promise<void>((resolve) => live.close(() => resolve()));
  }

  const server = http.createServer((req, res) => {
    // 每次请求用 call 取最新一代的 handle -> 重定义后下一条请求立刻生效
    Promise.resolve()
      .then(() => call('handle', req, res))
      .catch((error: Error) => {
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: error.message }));
      });
  });

  const bind = (p: number) =>
    new Promise<void>((resolve, reject) => {
      const onError = (e: NodeJS.ErrnoException) => {
        server.removeListener('listening', onListening);
        reject(e);
      };
      const onListening = () => {
        server.removeListener('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(p, '127.0.0.1');
    });

  let bound = port;
  try {
    await bind(port);
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err.code !== 'EADDRINUSE') throw error;
    // 端口被别人占着：依次试后续端口，直到绑上为止（并明确记录实际端口）
    console.warn(`[app] 端口 ${port} 被占用，尝试后续端口…`);
    for (let i = 1; i <= 20; i++) {
      try {
        await bind(port + i);
        bound = port + i;
        break;
      } catch (e2) {
        if ((e2 as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e2;
      }
      if (i === 20) throw new Error(`端口 ${port}..${port + 20} 都被占用`);
    }
  }

  const addr = server.address() as any;
  g.appServer.server = server;
  g.appServer.requestedPort = port;
  g.appServer.port = addr?.port ?? bound;
  g.appServer.url = `http://127.0.0.1:${g.appServer.port}`;
  g.appServer.startedAt = Date.now();
  // 记录当前路由时间戳，便于诊断
  g.appServer.routesStamp = () => loadStamp?.at;

  console.log(`[app] listening on ${g.appServer.url}`);
  return { server, url: g.appServer.url };
}

// @def stop
async function stop(): Promise<void> {
  const server = g.appServer.server as http.Server | undefined;
  if (!server) return;
  g.appServer.server = undefined;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  console.log('[app] stopped');
}

// @def main
const main = async () => {
  const app = await start(3456);
  state.chatApp = { server: app.server, url: app.url };
  console.log('chat app: ' + app.url);
  return app;
};

// @def handleApp
const handleApp = async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // 首次请求前从磁盘恢复会话历史（只做一次；失败不抛，沿用内存状态）
  if (!stats().loaded) await load();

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
    res.end(page(base));
    return;
  }

  // 上传图片：body 就是图片原始字节（前端直接 body: file），?name= 只用于展示
  if (method === 'POST' && path === '/api/upload') {
    const name = String(url.searchParams.get('name') || 'image').slice(0, 160);
    const ctype = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (ctype && !ctype.startsWith('image/') && ctype !== 'application/octet-stream') {
      json(res, 415, { error: '只支持上传图片（content-type: image/*）', got: ctype });
      return;
    }
    let bytes: Buffer;
    try {
      bytes = await readRawBody(req);
    } catch (e) {
      json(res, 413, { error: String((e as Error)?.message ?? e) });
      return;
    }
    if (!bytes.length) {
      json(res, 400, { error: 'empty body' });
      return;
    }
    // 格式一律按内容判断（不信文件名 / 声明的 content-type）
    const mime = sniffImageMime(bytes);
    if (!mime) {
      json(res, 415, { error: '不是支持的图片格式（JPEG / PNG / GIF / WebP）' });
      return;
    }
    if (bytes.length > MAX_IMAGE_BYTES) {
      json(res, 413, { error: '图片太大（上限 32 MiB）' });
      return;
    }
    const image = await saveImage(bytes, { name });
    json(res, 200, { ok: true, image: { id: image.id, name: image.name, mime: image.mime, size: image.size } });
    return;
  }

  // 取回上传的图片（页面里的 <img src="/api/upload/<id>">）
  if (method === 'GET' && path.startsWith('/api/upload/')) {
    const id = decodeURIComponent(path.slice('/api/upload/'.length));
    const got = await readImage(id);
    if (!got) {
      json(res, 404, { error: 'image not found', id });
      return;
    }
    res.writeHead(200, {
      'content-type': got.mime,
      'content-length': String(got.bytes.length),
      'cache-control': 'private, max-age=31536000, immutable',
      'content-disposition': 'inline; filename="' + id.replace(/[^A-Za-z0-9._-]/g, '_') + '"',
    });
    res.end(got.bytes);
    return;
  }

  if (method === 'GET' && path === '/api/health') {
    json(res, 200, {
      ok: true,
      pid: process.pid,
      port: (res.socket as any)?.localPort ?? null,
      serverStartedAt: g.appServer?.startedAt ?? null,
      busy: busy.value,
      busyChat: busy.chat,
      canStop: typeof g.state?.abort === 'object' && g.state.abort !== null,
      mainAskType: typeof ask,
      turns: get(store().active)?.turns?.length ?? 0,
      chats: list().length,
      active: store().active,
      routesLoadedAt: loadStamp.at,
      persist: stats(),
    });
    return;
  }

  // 成本统计：token 用量 + 折算金额（DeepSeek deepseek-flash 定价）
  if (method === 'GET' && path === '/api/cost') {
    const chatId = parseUrl(req).searchParams.get('chat') || undefined;
    json(res, 200, { ok: true, ...costSummary(chatId) });
    return;
  }

  if (method === 'GET' && path === '/api/stats') {
    // 同 /api/cost：前端会传 ?chat=<activeId>，否则用服务端 active
    // （服务端 active 不会因前端切会话而变，之前 turns/上下文 显示的是别的会话）
    const qchat = parseUrl(req).searchParams.get('chat') || undefined;
    const active = qchat && alive(String(qchat)) ? String(qchat) : store().active;
    json(res, 200, {
      chatId: active,
      messages: (g.state?.conv?.[active]?.messages ?? []).length,
      turns: get(active)?.turns?.length ?? 0,
      chats: list().length,
      busy: busy.value,
      pid: process.pid,
      persist: stats(),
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
    json(res, 200, { active: store().active, chats: list(), busy: busy.value, busyChat: busy.chat });
    return;
  }

  if (method === 'GET' && path === '/api/history') {
    const chatId = url.searchParams.get('chat') ?? undefined;
    json(res, 200, { ...historyOf(chatId), busy: busy.value, busyChat: busy.chat });
    return;
  }

  if (method === 'POST' && path === '/api/chats') {
    const chat = create();
    markDirty();
    json(res, 200, { chat: { id: chat.id, title: chat.title }, active: chat.id, chats: list() });
    return;
  }

  if (method === 'POST' && path === '/api/chats/delete') {
    const body = await readJson(req);
    const id = String(body?.id ?? '');
    const active = store().active;
    if (id === active && busy.value) {
      json(res, 409, { error: '该会话正在处理中，稍后再删' });
      return;
    }
    if (!alive(id)) {
      json(res, 404, { error: 'no such chat', id });
      return;
    }
    remove(id);
    dropConv(id);
    markDirty();
    json(res, 200, { ok: true, active: store().active, chats: list() });
    return;
  }

  if (method === 'POST' && path === '/api/rename') {
    const body = await readJson(req);
    const id = String(body?.id ?? '');
    const c = get(id);
    if (!c) {
      json(res, 404, { error: 'no such chat', id });
      return;
    }
    c.title = String(body?.title ?? '').trim().slice(0, 60) || c.title;
    c.updatedAt = NOW();
    markDirty();
    json(res, 200, { ok: true, chat: { id: c.id, title: c.title }, chats: list() });
    return;
  }

  // 当前工作目录（**按会话**）：/cd 改它，fs 的相对路径按它解析
  if (method === 'GET' && path === '/api/cwd') {
    const qchat = parseUrl(req).searchParams.get('chat') || undefined;
    const cwd = currentCwd(qchat);
    json(res, 200, { ok: true, chatId: qchat || g.state?.chats?.active, cwd, shown: displayCwd(cwd), home: homeDir(), root: ROOT });
    return;
  }
  if (method === 'POST' && path === '/api/cd') {
    const body = await readJson(req);
    ensureCwdMap();
    // 改哪个会话的 cwd：body.chat 优先，否则服务端 active
    const chatId = body?.chat && alive(String(body.chat)) ? String(body.chat) : g.state.chats?.active;
    const raw = String(body?.path ?? body?.dir ?? '').trim();
    const from = currentCwd(chatId);
    // 空参数 = 回 ~（$HOME）；相对路径以该会话的 cwd 为基准
    const target = raw ? resolveCwd(raw, from) : homeDir();
    let stat: any = null;
    try { stat = await nodeFs.stat(target); } catch { stat = null; }
    if (!stat) {
      json(res, 404, { ok: false, error: '没有这个目录：' + displayCwd(target), cwd: from, shown: displayCwd(from) });
      return;
    }
    if (!stat.isDirectory()) {
      json(res, 400, { ok: false, error: '这是一个文件，不是目录：' + displayCwd(target), cwd: from, shown: displayCwd(from) });
      return;
    }
    g.state.cwdByChat[chatId] = target;
    // 运行时镜像：tools 里的 nodeFs.cwd() 读 state.cwd（ask 开始时也会被重设一次）
    g.state.cwd = target;
    markDirty();
    json(res, 200, { ok: true, chatId, cwd: target, shown: displayCwd(target), from, fromShown: displayCwd(from) });
    return;
  }

  // 目录列表：给 /cd 的候选菜单用（只列目录，含一个 .. 上一层）
  if (method === 'GET' && path === '/api/dirs') {
    try {
      const qs2 = parseUrl(req).searchParams;
      const q = String(qs2.get('q') ?? '').trim();
      const ccwd = currentCwd(qs2.get('chat') || undefined);
      const r = await listWorkspacePath(q, ccwd, { dirsOnly: true });
      json(res, 200, {
        ok: true,
        cwd: ccwd,
        shown: displayCwd(ccwd),
        base: r.base,
        leaf: r.leaf,
        style: r.style,
        hint: lsHint(q),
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
      const qs3 = parseUrl(req).searchParams;
      const q = String(qs3.get('q') ?? '').trim();
      const dirsOnly = qs3.get('dirs') === '1';
      const ccwd = currentCwd(qs3.get('chat') || undefined);
      const r = await listWorkspacePath(q, ccwd, { dirsOnly });
      json(res, 200, {
        ok: true,
        cwd: ccwd,
        shown: displayCwd(ccwd),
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
      const ok = typeof inject === 'function' ? inject(text) : false;
      if (!ok) {
        json(res, 409, { ok: false, error: '这一轮暂不可注入（可能正处于模型调用中）', injectable: false });
        return;
      }
      // 也把这条 user 消息记进会话历史，刷新页面能看到自己说过的话
      const chat = get(busy.chat);
      if (chat && Array.isArray(chat.turns)) {
        chat.turns.push({ role: 'user', content: text, ts: NOW(), steps: [] });
        touch(chat.id, {});
        markDirty();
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
    if (JSON.stringify(cur) !== before) markDirty();
    json(res, 200, { ok: true, settings: cur, applied: Object.keys(patch) });
    return;
  }

  // 恢复默认设置
  if (method === 'POST' && path === '/api/settings/reset') {
    const cur = settingsStore();
    for (const k of Object.keys(cur)) delete cur[k];
    const fresh = settingsStore();
    markDirty();
    json(res, 200, { ok: true, settings: fresh });
    return;
  }

  if (method === 'POST' && path === '/api/save') {
    await saveNow();
    json(res, 200, { ok: true, persist: stats() });
    return;
  }

  if (method === 'POST' && path === '/api/reset') {
    if (busy.value) {
      json(res, 409, { error: 'agent is busy; cannot reset during an ask' });
      return;
    }
    const body = await readJson(req);
    const id = body?.chat && alive(String(body.chat)) ? String(body.chat) : store().active;
    const c = get(id);
    if (c) {
      c.turns = [];
      c.updatedAt = NOW();
    }
    dropConv(id);
    markDirty(true);
    json(res, 200, { ok: true, chat: id, chats: list() });
    return;
  }

  if (method === 'POST' && path === '/api/chat') {
    const body = await readJson(req);
    const message = String(body?.message ?? '').trim();
    // 这一轮附带的图片：只认真正存在 uploads 目录里的 id（最多 8 张）
    const images: Array<{ id: string; name: string; mime: string; size: number }> = [];
    for (const it of (Array.isArray(body?.images) ? body.images : []).slice(0, 8)) {
      const id = typeof it === 'string' ? it : String(it?.id ?? '');
      const meta = await metaOf(id);
      if (!meta) continue;
      const name = typeof it === 'object' && it?.name ? cleanName(it.name, id) : id;
      images.push({ id: meta.id, name, mime: meta.mime, size: meta.size });
    }
    if (!message && !images.length) {
      json(res, 400, { error: 'empty message' });
      return;
    }
    if (busy.value) {
      json(res, 409, { error: 'agent is busy，上一个请求还在处理中' });
      return;
    }
    // 目标会话：指定且存在就用它，否则用 active（没有会话就新建一个）
    let chat = body?.chat && alive(String(body.chat)) ? get(String(body.chat)) : get(store().active);
    if (!chat) chat = create();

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
    chat.turns.push({
      role: 'user',
      content: message,
      ts: NOW(),
      steps: [],
      ...(images.length ? { images: images.map((i) => ({ id: i.id, name: i.name, mime: i.mime, size: i.size })) } : {}),
    });
    touch(chat.id, { title: message || ('图片：' + (images[0]?.name ?? 'image')) });
    markDirty();
    send({ type: 'chats', chats: list(), active: chat.id });

    // 把该会话给模型看的上下文交给 /agent/main.ts（它用 state.messages）
    g.state ??= {};
    // 注意：ask 每次开头都会把 state.messages 当上下文用，这里按会话换掉
    const conv = convMessages(chat.id);
    g.state.messages = conv;
    // 这一轮用的 cwd = **该会话自己的 cwd**（tools 里的 nodeFs.cwd() 读 state.cwd）
    ensureCwdMap();
    g.state.cwd = currentCwd(chat.id);

    busy.value = true;
    busy.chat = chat.id;
    // 上一轮 ask 异常中断可能留下 state.asking=true，会误报 reentrant；这里先复位
    g.state.asking = false;
    try {
      // ask 边跑边把事件推给 send，跑完返回 turn（含 steps），放进历史供刷新后重放
      const turn = await ask(message, { onEvent: send, chatId: chat.id, images });
      if (turn && typeof turn === 'object') chat.turns.push(turn);
      else chat.turns.push({ role: 'assistant', content: String(turn ?? ''), ts: NOW(), steps: [] });
      // ask 的 state.messages 就是 conv（同一数组），落回去即可
      g.state.conv[chat.id] = { messages: g.state.messages ?? conv };
      chat.updatedAt = NOW();
      markDirty();
      send({ type: 'chats', chats: list(), active: chat.id });
    } catch (error) {
      send({ type: 'error', text: String((error as Error)?.message ?? error) });
      markDirty();
    } finally {
      busy.value = false;
      busy.chat = null;
      if (!res.writableEnded) res.end();
    }
    return;
  }

  json(res, 404, { error: 'not found', path });
};

// @def pageApp
const pageApp = function page(base = ''): string {
  const B = String(base || '').replace(/\/+$/, '');   // '' 或 '/agent-chat'
  const boot = '<script>window.__BASE=' + JSON.stringify(B) + ';var API=window.__BASE;</script>';
  return `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Agent Chat</title>
<style>${STYLE}</style>
</head>
<body>
<aside id="side">
  <div id="side-top">
    <div class="brand">
      <span class="logo">A</span>
      <span class="btxt"><span class="bname">Agent Chat</span><span class="bsub"><span class="dot"></span>在线</span></span>
    </div>
    <button id="newchat" type="button"><span class="plus">＋</span>新建会话</button>
  </div>
  <div id="chats"></div>
  <div id="foot" class="foot"></div>
</aside>
<div id="main">
  <header><h1 id="title">Agent Chat</h1><span id="badge" class="badge">v4</span></header>
  <div id="log"></div>
  <div id="composer">
    <div id="cmds"></div>
    <button id="gear" type="button" title="输入区设置">⚙</button>
    <div id="panel"></div>
    <div id="queued"></div>
    <form id="form">
      <div id="attaches"></div>
      <button id="attach" type="button" title="上传图片（Ctrl/⌘+V 粘贴，或直接拖进来）">＋</button>
      <input id="file" type="file" accept="image/*" multiple hidden>
      <textarea id="input" rows="1" placeholder="问点什么…" autofocus
                aria-label="消息" spellcheck="false"></textarea>
      <div id="actions">
        <button id="stop" type="button" title="停止生成 (Esc)">■ 停止</button>
        <button id="send" type="submit" title="发送 (Enter)"><span class="spin"></span><span id="sendtxt">发送</span></button>
      </div>
    </form>
    <div id="cfgbar"></div>
    <div id="hint">
      <span id="meta"></span>
      <span class="grow"></span>
      <span id="count"></span>
    </div>
  </div>
</div>
${boot}<script>${SCRIPT}</script>
</body>
</html>`;
};

// @def defsIndex
function defsIndex(): { name: string; kind: string; size: number; lines: number; summary: string }[] {
  const out: any[] = [];
  for (const n of live.names()) {
    let src = '';
    try { src = String(live.source(n) ?? ''); } catch { src = ''; }
    let kind = 'unknown';
    try { kind = typeof live.get(n); } catch { kind = 'unknown'; }
    const lines = src ? src.split('\n') : [];
    const first = (lines.find((l) => l.trim()) ?? '').trim();
    out.push({ name: n, kind, size: src.length, lines: lines.length, summary: first.length > 110 ? first.slice(0, 110) + '…' : first });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

// @def handleDefs
async function handleDefs(req: IncomingMessage, res: ServerResponse, path: string, url: URL): Promise<void> {
  const method = (req.method ?? 'GET').toUpperCase();
  const base = basePath();

  if (method === 'GET' && (path === '/defs' || path === '/defs/')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(defsPage(base));
    return;
  }

  if (method === 'GET' && path === '/api/defs') {
    const items = defsIndex();
    const q = String(url.searchParams.get('q') ?? '').trim().toLowerCase();
    const vis = q
      ? items.filter((x) => x.name.toLowerCase().includes(q) || x.summary.toLowerCase().includes(q))
      : items;
    json(res, 200, { ok: true, total: items.length, count: vis.length, stamp: loadStamp?.at ?? 0, items: vis });
    return;
  }

  if (method === 'GET' && path === '/api/defs/history') {
    const name = url.searchParams.get('name') || undefined;
    const limit = Number(url.searchParams.get('limit') ?? 50) || 50;
    json(res, 200, { ok: true, ...(name ? { name, versions: live.history(name, limit) } : { batches: live.batches(limit) }) });
    return;
  }

  if (method === 'GET' && path === '/api/defs/snapshot') {
    const at = Number(url.searchParams.get('at') ?? 0);
    const snapshot = live.snapshotAt(at);
    json(res, 200, { ok: true, at, names: Object.keys(snapshot), defs: snapshot });
    return;
  }

  if (method === 'POST' && path === '/api/defs/restore') {
    const body = await readJson(req);
    const at = Number(body?.at ?? 0);
    if (!at) {
      json(res, 400, { ok: false, error: 'at is required' });
      return;
    }
    const result = await live.restoreTo(at);
    json(res, 200, { ok: true, ...result });
    return;
  }

  if (method === 'GET' && path.startsWith('/api/defs/')) {
    const name = decodeURIComponent(path.slice('/api/defs/'.length));
    if (!name || !live.names().includes(name)) {
      json(res, 404, { ok: false, error: 'no such def', name });
      return;
    }
    const source = String(live.source(name) ?? '');
    json(res, 200, { ok: true, name, source, size: source.length, lines: source ? source.split('\n').length : 0 });
    return;
  }

  json(res, 404, { ok: false, error: 'unknown defs route', path });
}

// @def defsPage
function defsPage(base = ''): string {
  let B = String(base || '');
  while (B.endsWith('/')) B = B.slice(0, -1);
  return `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>defs · live namespace</title>
<script>(function(){var t=null;try{t=localStorage.getItem('defs-theme');}catch(e){}if(!t)t=(window.matchMedia&&window.matchMedia('(prefers-color-scheme: light)').matches)?'light':'dark';document.documentElement.setAttribute('data-theme',t);})();</script>
<style>
:root{color-scheme:dark;--bg:#0f1115;--panel:#161a22;--sub:#12151c;--line:#252b37;--line2:#191e27;--fg:#e6e8ee;--dim:#8b93a7;--acc:#6ea8fe;--input:#0b0d11;--hov:#181d26;--hov2:#1c2331;--sel:#1c2a41;--btn:#1b2130;--btnh:#243046;--ln:#4a5262;--kfn:#8fd694;--kfnb:#2f4a34;--kob:#e6c07b;--kobb:#4a3f28;--kst:#c3a6ff;--kstb:#3c3252;--knu:#7fd1e6;--knub:#28424a;--sha:0 1px 0 rgba(255,255,255,.03)}
html[data-theme="light"]{color-scheme:light;--bg:#ffffff;--panel:#f7f8fa;--sub:#fbfcfd;--line:#e2e6ed;--line2:#eef1f6;--fg:#1b2230;--dim:#6b7480;--acc:#2563eb;--input:#ffffff;--hov:#eef3fb;--hov2:#e8eef9;--sel:#dbeafe;--btn:#eef1f6;--btnh:#e3e9f3;--ln:#a8b0bd;--kfn:#1a7f37;--kfnb:#bcdcc4;--kob:#8a5a00;--kobb:#e6d192;--kst:#6b46c1;--kstb:#d8caf2;--knu:#0b6b7b;--knub:#a6d5dd;--sha:0 1px 0 rgba(0,0,0,.02)}
*{box-sizing:border-box}
html,body{height:100%}
body{margin:0;background:var(--bg);color:var(--fg);font:13px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;display:flex;flex-direction:column;overflow:hidden;-webkit-font-smoothing:antialiased}
header{display:flex;align-items:center;gap:10px;padding:9px 14px;border-bottom:1px solid var(--line);background:var(--panel);flex:none;box-shadow:var(--sha)}
header h1{margin:0;font-size:13px;font-weight:600;letter-spacing:.4px;white-space:nowrap}
header .cnt{color:var(--dim);font-size:12px;white-space:nowrap}
header input{flex:1;min-width:100px;background:var(--input);border:1px solid var(--line);color:var(--fg);border-radius:6px;padding:6px 10px;font:inherit;outline:none}
header input:focus{border-color:var(--acc)}
header a,header button#theme{color:var(--acc);background:transparent;text-decoration:none;border:1px solid var(--line);border-radius:6px;padding:5px 9px;font:inherit;font-size:12px;white-space:nowrap;cursor:pointer;line-height:1.2}
header a:hover,header button#theme:hover{background:var(--hov2)}
header button#theme{min-width:34px;text-align:center}
main{flex:1;display:flex;min-height:0}
#list{width:290px;flex:none;overflow:auto;border-right:1px solid var(--line);background:var(--sub)}
#list .hd{position:sticky;top:0;background:var(--sub);border-bottom:1px solid var(--line);padding:6px 12px;color:var(--dim);font-size:11px;letter-spacing:.5px}
#list .item{display:flex;gap:8px;align-items:baseline;padding:6px 12px;border-bottom:1px solid var(--line2);cursor:pointer}
#list .item:hover{background:var(--hov)}
#list .item.on{background:var(--sel)}
#list .n{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#list .k{font-size:10px;color:var(--dim);border:1px solid var(--line);border-radius:4px;padding:0 4px}
#list .k-function{color:var(--kfn);border-color:var(--kfnb)}
#list .k-object{color:var(--kob);border-color:var(--kobb)}
#list .k-string{color:var(--kst);border-color:var(--kstb)}
#list .k-number{color:var(--knu);border-color:var(--knub)}
#pane{flex:1;min-width:0;display:flex;flex-direction:column;background:var(--bg)}
#bar{flex:none;display:flex;align-items:center;gap:10px;padding:7px 12px;border-bottom:1px solid var(--line);background:var(--panel)}
#bar b{font-size:13px}
#bar .sz{color:var(--dim);font-size:11px}
#bar .grow{flex:1}
#bar button{background:var(--btn);color:var(--fg);border:1px solid var(--line);border-radius:6px;padding:4px 9px;font:inherit;font-size:12px;cursor:pointer}
#bar button:hover{background:var(--btnh)}
#src{flex:1;overflow:auto;padding:8px 0 40px}
#src .row{display:flex}
#src .row:hover{background:var(--hov)}
#src .ln{flex:none;width:56px;text-align:right;padding-right:14px;color:var(--ln);user-select:none}
#src .tx{flex:1;white-space:pre-wrap;word-break:break-word;padding-right:16px}
</style>
</head>
<body>
<header>
  <h1>defs</h1>
  <span class="cnt" id="cnt"></span>
  <input id="q" placeholder="搜索名字 / 首行…" spellcheck="false">
  <button id="theme" type="button" title="切换浅色 / 深色">☾</button>
  <a id="refresh" href="#">刷新</a>
  <a href="${B}/">← 聊天</a>
</header>
<main>
  <div id="list"></div>
  <div id="pane">
    <div id="bar"><b id="name">—</b><span class="sz" id="sz"></span><span class="grow"></span><button id="copy" type="button">复制</button></div>
    <div id="src"></div>
  </div>
</main>
<script>window.__BASE=${JSON.stringify(B)};</script>
<script>
(function(){
  var NL = String.fromCharCode(10);
  var B = window.__BASE || '';
  var items = [], sel = '';
  var $ = function(id){ return document.getElementById(id); };
  var listEl = $('list'), srcEl = $('src'), nameEl = $('name'), szEl = $('sz'), cntEl = $('cnt'), qEl = $('q'), thEl = $('theme');
  function esc(s){ return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
  function paintTheme(){
    var t = document.documentElement.getAttribute('data-theme') || 'dark';
    thEl.textContent = t === 'light' ? '☀' : '☾';
    thEl.title = t === 'light' ? '切到深色' : '切到浅色';
  }
  function setTheme(t){
    document.documentElement.setAttribute('data-theme', t);
    try { localStorage.setItem('defs-theme', t); } catch(e){}
    paintTheme();
  }
  function load(){
    fetch(B + '/api/defs', { cache: 'no-store' }).then(function(r){ return r.json(); }).then(function(d){
      items = (d && d.items) || [];
      cntEl.textContent = items.length + ' defs';
      render();
      var h = decodeURIComponent((location.hash || '').replace(/^#/, ''));
      if (h && !sel) show(h); else if (!h) nameEl.textContent = '—';
    }).catch(function(e){ cntEl.textContent = '加载失败: ' + e.message; });
  }
  function render(){
    var q = qEl.value.trim().toLowerCase();
    var vis = items.filter(function(x){ return !q || x.name.toLowerCase().indexOf(q) >= 0 || (x.summary || '').toLowerCase().indexOf(q) >= 0; });
    var html = '<div class="hd">' + (q ? vis.length + ' / ' + items.length + ' 匹配' : items.length + ' 个定义') + '</div>';
    for (var i = 0; i < vis.length; i++) {
      var x = vis[i];
      html += '<div class="item' + (x.name === sel ? ' on' : '') + '" data-n="' + esc(x.name) + '" title="' + esc(x.summary) + '"><span class="n">' + esc(x.name) + '</span><span class="k k-' + esc(x.kind) + '">' + esc(x.kind) + '</span></div>';
    }
    listEl.innerHTML = html;
  }
  function show(name){
    sel = name;
    render();
    if (name && decodeURIComponent((location.hash || '').replace(/^#/, '')) !== name) location.hash = encodeURIComponent(name);
    nameEl.textContent = name || '—';
    szEl.textContent = '加载中…';
    srcEl.innerHTML = '';
    fetch(B + '/api/defs/' + encodeURIComponent(name), { cache: 'no-store' }).then(function(r){ return r.json(); }).then(function(d){
      if (sel !== name) return;
      if (!d || !d.ok) { szEl.textContent = (d && d.error) || '取不到'; return; }
      szEl.textContent = d.size + ' 字符 · ' + d.lines + ' 行';
      var lines = String(d.source).split(NL);
      var out = '';
      for (var i = 0; i < lines.length; i++) out += '<div class="row"><span class="ln">' + (i + 1) + '</span><span class="tx">' + esc(lines[i]) + '</span></div>';
      srcEl.innerHTML = out;
    }).catch(function(e){ szEl.textContent = '失败: ' + e.message; });
  }
  listEl.addEventListener('click', function(e){
    var el = e.target;
    while (el && el !== listEl && !(el.className && String(el.className).split(' ')[0] === 'item')) el = el.parentNode;
    if (el && el.getAttribute && el.getAttribute('data-n')) show(el.getAttribute('data-n'));
  });
  qEl.addEventListener('input', render);
  thEl.addEventListener('click', function(){
    var t = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
    setTheme(t);
  });
  $('copy').addEventListener('click', function(){
    if (!sel) return;
    fetch(B + '/api/defs/' + encodeURIComponent(sel), { cache: 'no-store' }).then(function(r){ return r.json(); }).then(function(d){
      if (!d || !d.ok) return;
      if (navigator.clipboard) navigator.clipboard.writeText(d.source);
      var b = $('copy');
      b.textContent = '已复制';
      setTimeout(function(){ b.textContent = '复制'; }, 1200);
    });
  });
  $('refresh').addEventListener('click', function(e){ e.preventDefault(); load(); });
  window.addEventListener('hashchange', function(){
    var h = decodeURIComponent((location.hash || '').replace(/^#/, ''));
    if (h && h !== sel) show(h);
  });
  if (window.matchMedia) {
    var mq = window.matchMedia('(prefers-color-scheme: light)');
    var onChange = function(){ var saved = null; try { saved = localStorage.getItem('defs-theme'); } catch(e){} if (!saved) setTheme(mq.matches ? 'light' : 'dark'); };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
  }
  paintTheme();
  load();
})();
</script>
</body>
</html>`;
}

// @def defsFilePath
function defsFilePath(): string {
  const host = (globalThis as any).host;
  return nodePath.resolve(String(host?.defs?.path ?? nodePath.join(wsRoot(), 'defs.ts')));
}

// @def writeFileChecked
async function writeFileChecked(abs: string, before: string, after: string): Promise<string> {
  await nodeFs.mkdir(nodePath.dirname(abs), { recursive: true });
  await nodeFs.writeFile(abs, after, 'utf8');
  if (nodePath.resolve(abs) !== defsFilePath()) return '';
  const host = (globalThis as any).host;
  if (typeof host?.defs?.sync !== 'function') return '';
  try {
    await host.defs.sync();
    return '';
  } catch (error) {
    await nodeFs.writeFile(abs, before, 'utf8');
    try {
      await host.defs.sync();
    } catch {
      /* 回滚后仍失败时保留原始错误 */
    }
    return (error as Error)?.message ?? String(error);
  }
}

// @def readFileTool
async function readFileTool(args: Record<string, any>): Promise<string> {
  const abs = resolvePath(String(args.path || defsFilePath()));
  const text = await nodeFs.readFile(abs, 'utf8');
  const lines = text.split('\n');
  const start = Math.max(1, Math.floor(Number(args.start_line ?? 1)) || 1);
  if (start > lines.length) return `Error: start_line ${start} 超过文件行数 ${lines.length}`;
  const wanted = args.end_line ? Math.floor(Number(args.end_line)) - start + 1 : 200;
  const end = Math.min(lines.length, start + Math.max(1, Math.min(Number.isFinite(wanted) ? wanted : 200, 400)) - 1);
  const out: string[] = [];
  for (let i = start; i <= end; i++) out.push(`${String(i).padStart(5, ' ')}| ${lines[i - 1]}`);
  if (end < lines.length) out.push(`... (${lines.length} lines total)`);
  return truncate(out.join('\n'));
}

// @def searchFileTool
async function searchFileTool(args: Record<string, any>): Promise<string> {
  const abs = resolvePath(String(args.path || defsFilePath()));
  const text = await nodeFs.readFile(abs, 'utf8');
  const lines = text.split('\n');
  const re = new RegExp(String(args.pattern ?? ''), 'i');
  const ctx = args.context == null ? 2 : Math.max(0, Math.min(10, Math.floor(Number(args.context)) || 0));
  const hits: number[] = [];
  for (let i = 0; i < lines.length; i++) if (re.test(lines[i])) hits.push(i);
  if (!hits.length) return 'no matches';
  const shown = new Set<number>();
  const out: string[] = [];
  for (const h of hits.slice(0, 80)) {
    const a = Math.max(0, h - ctx);
    const b = Math.min(lines.length - 1, h + ctx);
    for (let i = a; i <= b; i++) {
      if (shown.has(i)) continue;
      shown.add(i);
      out.push(`${String(i + 1).padStart(5, ' ')}| ${lines[i]}`);
    }
    out.push('--');
  }
  if (hits.length > 80) out.push(`... (${hits.length} matches total)`);
  return truncate(out.join('\n'));
}

// @def editFileTool
async function editFileTool(args: Record<string, any>): Promise<string> {
  const abs = resolvePath(String(args.path || defsFilePath()));
  const oldText = String(args.old_string ?? '');
  const newText = String(args.new_string ?? '');
  if (!oldText) throw new Error('old_string 不能为空');
  const before = await nodeFs.readFile(abs, 'utf8');
  const count = before.split(oldText).length - 1;
  if (!count) throw new Error('old_string 在文件中未找到');
  if (count > 1 && args.replace_all !== true) {
    throw new Error(`old_string 匹配 ${count} 处，请提供更长的唯一片段或设置 replace_all=true`);
  }
  const after =
    args.replace_all === true
      ? before.split(oldText).join(newText)
      : before.replace(oldText, () => newText);
  const error = await writeFileChecked(abs, before, after);
  if (error) throw new Error(`defs.ts 应用失败，已回滚: ${error}`);
  return JSON.stringify({ ok: true, path: abs, replacements: args.replace_all === true ? count : 1 }, null, 2);
}

// @def appendFileTool
async function appendFileTool(args: Record<string, any>): Promise<string> {
  const abs = resolvePath(String(args.path || defsFilePath()));
  const before = await nodeFs.readFile(abs, 'utf8').catch((error: any) => {
    if (error?.code === 'ENOENT') return '';
    throw error;
  });
  let after = before;
  if (after && !after.endsWith('\n')) after += '\n';
  after += String(args.content ?? '');
  if (after && !after.endsWith('\n')) after += '\n';
  const error = await writeFileChecked(abs, before, after);
  if (error) throw new Error(`defs.ts 应用失败，已回滚: ${error}`);
  return JSON.stringify({ ok: true, path: abs, length: after.length }, null, 2);
}
