/**
 * /agent/search.ts — DeepSeek 官方 Search / Fetch API 的薄封装。
 *
 * 依据 api-docs.deepseek.com/guides/search：
 *   POST /v1/tools/search  { query, count?, need_content?, ori_question? } -> { results: [...] }
 *   POST /v1/tools/fetch   { url } -> { title, content(markdown) }
 * 都走 Bearer 鉴权（和 chat 同一个 DEEPSEEK_API_KEY）。
 *
 * 计费：每 1000 次成功请求 $0.75；失败 / 空结果不计费。
 * 限流：Search 100 QPS、Fetch 25 QPS（账号级），408/429/5xx 可重试。
 */

const BASE = 'https://api.deepseek.com';
const SEARCH_URL = BASE + '/v1/tools/search';
const FETCH_URL = BASE + '/v1/tools/fetch';

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
  summary: string;
  content?: string;
  siteName?: string | null;
  date?: string | null;
  authority?: number;
  rerankScore?: number;
}

export interface SearchResult {
  query: string;
  count: number;
  hits: SearchHit[];
  ms: number;
}

function apiKey(): string {
  const k = (globalThis as any).process?.env?.DEEPSEEK_API_KEY;
  if (!k) throw new Error('DEEPSEEK_API_KEY 未设置，无法联网搜索');
  return String(k);
}

/** 带重试的 POST：只对 408 / 429 / 5xx 重试（官方文档建议）。 */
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
          authorization: 'Bearer ' + apiKey(),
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

/** 联网搜索。query 支持 site: / -site: / "短语" / lang: / after: / before: 等官方算子。 */
export async function webSearch(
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

/** 抓取单个 URL，返回 markdown 正文。 */
export async function webFetch(url: string): Promise<{ url: string; title: string; content: string }> {
  const u = String(url ?? '').trim();
  if (!/^https?:\/\//i.test(u)) throw new Error('必须是 http/https URL');
  const data = await postJson(FETCH_URL, { url: u }, 60000);
  return { url: u, title: String(data?.title ?? ''), content: String(data?.content ?? '') };
}

/** 把搜索结果压成给模型看的紧凑文本（省 token，保留 url 便于引用）。 */
export function formatHits(res: SearchResult, opts: { maxChars?: number; withContent?: boolean } = {}): string {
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

/** 结构化引用列表，供页面展示来源。 */
export function toSources(res: SearchResult): Array<{ title: string; url: string; site?: string | null }> {
  return res.hits.map((h) => ({ title: h.title, url: h.url, site: h.siteName ?? null }));
}
