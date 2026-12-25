import { getSystemPrompt } from './prompt.ts';
import { tools, invoke } from './tools.ts';
import { complete, flattenServerCalls, messageCitations, isPeakNow, usageCost } from './llm.ts';
import { expandForApi, toolImageContent, imageRefBlock, pathOfId } from './images.ts';

export interface ChatMessage {
  role: string;
  content?: string | null;
  tool_calls?: any[];
  tool_call_id?: string;
  [key: string]: unknown;
}

/** 事件类型：/api/chat 直接把它们逐行写进 NDJSON，页面按 type 渲染。 */
export interface ChatEvent {
  type: 'assistant' | 'tool_call' | 'tool_result' | 'error' | 'sources' | 'aborted' | 'injected';
  text?: string;
  name?: string;
  args?: string;
  /** type==='sources'：本轮联网引用（url + title）。 */
  sources?: Array<{ url: string; title: string }>;
}

export type OnEvent = (ev: ChatEvent) => void;

/** 一次 ask 的产物；同时是 /api/history 里的一轮对话。 */
export interface ChatTurn {
  role: 'assistant';
  content: string;
  ts: number;
  steps: ChatEvent[];
}

/** 一次 ask 最长允许跑多久（防止整个循环卡在某个工具上）。 */
const ASK_DEADLINE_MS = 8 * 60 * 1000;
/** 单次模型调用超时。 */
const LLM_TIMEOUT_MS = 120000;

/**
 * 联网搜索模式（state.settings.webSearch）：
 *   'auto'   —— 客户端 web_search / web_fetch 工具可用，模型自行决定是否联网（默认）
 *   'server' —— 改走 DeepSeek 服务端搜索工具 deepseek_web_search，模型自己搜、带 citations
 *   'off'    —— 去掉所有搜索工具，纯离线
 */
function searchMode(): 'auto' | 'server' | 'off' {
  const v = (globalThis as any).state?.settings?.webSearch;
  if (v === 'server' || v === 'off') return v;
  return 'auto';
}

/** 本轮实际给模型的工具：off 时摘掉 web_search / web_fetch。 */
function toolsForMode(mode: 'auto' | 'server' | 'off'): any[] {
  if (mode !== 'off') return tools;
  return tools.filter((t: any) => !['web_search', 'web_fetch'].includes(t?.function?.name));
}

/** 把模型的服务端搜索步骤摊成页面上的工具卡事件。 */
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

/** 把本轮引用记进 state.searchSources，页面/下次会话可以读到。 */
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

/** 修掉损坏的上下文：孤立的 tool 消息、没有回应的 tool_calls（DeepSeek 会 400）。 */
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

/**
 * 记录一次模型调用的 token 用量 —— 累进 state.cost（总计）和 state.costByChat（按会话）。
 * 记录的是「估算」还是「真实」(usage.estimated) 也一并留痕。
 */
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

/**
 * 老记录（累计了 prompt/completion 但**没有 cny**）按此刻时段补算一次钱，
 * 之后由 recordUsage 继续累加、不再重算。
 * 不做这步的话：从某一刻起 cny 只含新调用的钱，历史那几十块就丢了。
 */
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

/**
 * 本轮进行中的「注入」信箱：用户在处理中继续打字并回车，语义是
 * 「注入当前轮」—— 不新建对话，而是在下一个 step 之前塞进上下文。
 * key 是 ask 的轮次 id；只有正在跑的那一轮会被投递。
 */
/** 用户这一轮附带的图片（来自 /api/chat 的 images）。 */
export interface AskImage {
  id?: string;
  name?: string;
  mime?: string;
  size?: number;
}

/**
 * 本轮 user 消息：
 *   没有图 -> 纯字符串 content（和以前一样）
 *   有图   -> 内容块数组：text + 每张图一个紧凑的 image_ref（调模型前才展开成 base64）
 * 另外把图片的本地路径也告诉模型 —— 需要时它可以用 run 里的 fs 去处理这个文件。
 */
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

const injectMailbox: { box: string[]; id: string } = { box: [], id: '' };

/** /api/inject 调用：把一条用户消息排进当前轮。没有在跑就返回 false。 */
export function inject(text: string): boolean {
  const t = String(text ?? '').trim();
  if (!t) return false;
  if (!injectMailbox.id) return false;
  injectMailbox.box.push(t);
  return true;
}

/** 当前是否有可注入的轮次。 */
export function canInject(): boolean {
  return !!injectMailbox.id;
}

/**
 * 跑一轮对话。
 *
 * ask(input)                      -> string|null   （旧签名，仍可用）
 * ask(input, { onEvent })         -> ChatTurn      （/api/chat 用：边跑边推事件）
 * ask(input, { onEvent, turn })    -> 把事件也记进已有的 turn
 */
export async function ask(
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
