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

export async function complete(
  messages: any[],
  tools: any[],
  opts: CompleteOpts = {},
): Promise<{ message: any; serverSearch: boolean }> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const serverSearch = opts.mode === 'server';

  if (!serverSearch) {
    const message = await withDeadline(
      Promise.resolve((globalThis as any).host.llm.complete(messages, tools)),
      timeoutMs,
      opts.signal,
      'host.llm.complete',
    );
    return { message, serverSearch: false };
  }

  const body: any = {
    model: MODEL,
    thinking: { type: 'enabled' },
    tools: [...tools, { type: 'deepseek_web_search' }],
    messages,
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
    return { message, serverSearch: true };
  } finally {
    clearTimeout(timer);
    if (opts.signal) opts.signal.removeEventListener('abort', onOuterAbort);
  }
}
