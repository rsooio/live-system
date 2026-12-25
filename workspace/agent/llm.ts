/**
 * /agent/llm.ts — 模型调用层。
 *
 * 两种模式：
 *   plain  （默认）：走宿主 host.llm.complete(messages, tools)，只有客户端函数工具。
 *   search （server 搜索）：自己发 /chat/completions，tools 里追加上
 *           {type:'deepseek_web_search'}，并开 thinking —— 这是 DeepSeek 文档的唯一可行组合：
 *           「client tools can only be used together with deepseek_web_search in thinking mode」。
 *           模型自己决定何时联网，返回 message.server_tool_calls（含 queries/sources）+ annotations。
 *
 * 两种模式都**必须有超时**：之前 plain 模式直接 await host.llm.complete，
 * 一旦上游 hang 住，ask() 就永远不返回、state.asking 永远为 true（卡死整个应用）。
 *
 * 导出：complete(messages, tools, { mode, timeoutMs }) -> { message, serverSearch: boolean }
 */

const ENDPOINT = 'https://api.deepseek.com/chat/completions';
const MODEL = 'deepseek-flash';

/** 默认单次模型调用上限：2 分钟。避免上游无响应把 ask 卡死。 */
const DEFAULT_TIMEOUT_MS = 120000;

export interface CompleteOpts {
  /** 'server' 时启用 DeepSeek 服务端联网搜索工具。 */
  mode?: 'plain' | 'server';
  /** 额外追传给 API 的字段（如 safety_check / title）。 */
  extra?: Record<string, unknown>;
  /** 单次调用超时（毫秒），默认 120000。 */
  timeoutMs?: number;
  /** 外部中止信号（/api/stop）。 */
  signal?: AbortSignal;
}

function apiKey(): string {
  const k = (globalThis as any).process?.env?.DEEPSEEK_API_KEY;
  if (!k) throw new Error('DEEPSEEK_API_KEY 未设置');
  return String(k);
}

/** 给一个 Promise 套上超时 + 外部 signal，超时后 reject（带可读信息）。 */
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

/** 把服务端工具调用摊平成一串 {kind, queries|url, sources}，供循环里发事件。 */
export function flattenServerCalls(message: any): Array<{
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

/** 引用列表（annotations 里的 url_citation）。 */
export function messageCitations(message: any): Array<{ url: string; title: string }> {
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

/**
 * 粗略估算 token 数（plain 模式 host.llm.complete 不返回 usage）。
 * 经验值：中文约 1.5 字/token，英文约 4 字符/token；这里统一按「字符数 / 3」粗估。
 * 只用于显示成本量级，不要当账单依据。
 */
export function estimateTokens(text: unknown): number {
  let s = typeof text === 'string' ? text : JSON.stringify(text ?? '');
  if (!s) return 0;
  // 内联图片的 base64 不算文本 token（真的用量看 API 返回的 usage，这里只是兜底估算）
  s = s.replace(/data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, 'data:image');
  let cjk = 0;
  for (const ch of s) if (ch.charCodeAt(0) > 0x2e80) cjk++;
  const rest = s.length - cjk;
  return Math.round(cjk / 1.5 + rest / 4);
}

/** 估算一次调用的 usage（messages + tools 算输入，message 算输出）。 */
export function estimateUsage(messages: any[], tools: any[], message: any) {
  const inText = JSON.stringify(messages ?? []) + JSON.stringify(tools ?? []);
  const outText = JSON.stringify(message ?? '');
  return {
    prompt_tokens: estimateTokens(inText),
    completion_tokens: estimateTokens(outText),
    estimated: true,
  };
}

export async function complete(
  messages: any[],
  tools: any[],
  opts: CompleteOpts = {},
): Promise<{ message: any; serverSearch: boolean; usage: any }> {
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

/**
 * 把 DeepSeek 的 usage 归一成我们用的字段（含缓存命中）。
 * DeepSeek 返回：prompt_tokens / completion_tokens /
 *                prompt_cache_hit_tokens / prompt_cache_miss_tokens
 */
export function normalizeUsage(u: any) {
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

/**
 * DeepSeek deepseek-flash 价格（**人民币** / 百万 tokens，官方价格页）：
 *   输入(缓存命中) 空闲 ¥0.02 / 高峰 ¥0.04
 *   输入(未命中)   空闲 ¥1    / 高峰 ¥2
 *   输出          空闲 ¥4    / 高峰 ¥8
 * 高峰 = 北京时间 周一~周五 9:00-12:00、14:00-18:00；其余（含周末）空闲。
 */
export const PRICE = {
  inHit: { peak: 0.04, off: 0.02 },
  inMiss: { peak: 2, off: 1 },
  out: { peak: 8, off: 4 },
};

/** 货币：人民币。 */
export const CURRENCY = { code: 'CNY', symbol: '¥' };

/** 现在（按北京时间）是不是高峰时段。 */
export function isPeakNow(now) {
  const bj = new Date((now ?? Date.now()) + 8 * 3600 * 1000);   // 以 UTC 表示为北京时间
  const wd = bj.getUTCDay();                                    // 0=周日
  if (wd === 0 || wd === 6) return false;                       // 周末全天空闲
  const h = bj.getUTCHours();
  return (h >= 9 && h < 12) || (h >= 14 && h < 18);
}

/**
 * 一次调用的 usage 折算成人民币 —— **按调用发生那一刻的时段**算。
 * 不能按「现在的时段」重算历史：过了高峰再打开页面，账会变。
 */
export function usageCost(usage, peak) {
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
