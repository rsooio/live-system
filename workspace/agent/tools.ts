import { inspect } from 'node:util';
import { webSearch, webFetch, formatHits, toSources } from './search.ts';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as FunctionConstructor;
const MAX_TOOL_OUTPUT = 12000;

export const tools = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'List all files in the workspace as paths like /agent/main.ts.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a workspace file (path like /agent/main.ts).',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description:
        'Create or overwrite a workspace file. Does not reload loaded modules; call reload(path) from run afterwards. ' +
        'Agent source files live in /agent/ and can be rewritten this way.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          content: { type: 'string' },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_file',
      description: 'Delete a workspace file.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run',
      description:
        'Run an async JS function body in the live host runtime (same globalThis as loaded modules). ' +
        'In scope: loader, fs (workspace), state (persistent object), load(pathOrUrl), reload(pathOrUrl), log(...args). ' +
        'Use return to return a JSON-serializable value; console.log/info/warn/error and log() are captured and returned with it. ' +
        'Example: await reload("/app/routes.ts"); return (await load("/app/routes.ts")).handle ? "ok" : "bad";',
      parameters: {
        type: 'object',
        properties: { code: { type: 'string' } },
        required: ['code'],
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
];

const paint = (text: string, code: string) => (process.stdout.isTTY ? `\x1b[${code}m${text}\x1b[0m` : text);
const truncate = (text: string, max = MAX_TOOL_OUTPUT) =>
  text.length > max ? `${text.slice(0, max)}\n... (${text.length - max} chars truncated)` : text;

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

function summarizeCall(name: string, args: Record<string, any>): string {
  if (name === 'write_file') return `${args.path} (${String(args.content ?? '').length} chars)`;
  if (name === 'run') {
    return '\n' + String(args.code ?? '').split('\n').map((line) => '    ' + line).join('\n');
  }
  if (name === 'read_file' || name === 'delete_file') return String(args.path ?? '');
  if (name === 'web_search') {
    const extra = args.count ? ' (' + args.count + ')' : '';
    return '"' + String(args.query ?? '').replace(/\s+/g, ' ').slice(0, 120) + '"' + extra;
  }
  if (name === 'web_fetch') return String(args.url ?? '').slice(0, 140);
  return '';
}

async function runCode(code: string): Promise<string> {
  const { host, state } = globalThis as any;
  const loader = host.loader;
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

  const toUrl = (p: string) =>
    p.startsWith('file:') || p.startsWith('node:') || p.startsWith('npm:') ? p : fs.url(p);
  const load = (p: string) => loader.import(toUrl(p));
  const reload = (p: string) => loader.reload(toUrl(p));

  try {
    const fn = new AsyncFunction('loader', 'fs', 'state', 'load', 'reload', 'log', code);
    const value = await fn(loader, fs, state, load, reload, record);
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

/** 把用到的联网来源记进本轮，页面可以据此展示来源列表。 */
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

export async function invoke(name: string, rawArgs: string): Promise<string> {
  const { host } = globalThis as any;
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
      case 'list_files':
        output = JSON.stringify(await host.workspace.list());
        break;
      case 'read_file':
        output = await host.workspace.read(args.path);
        break;
      case 'write_file':
        await host.workspace.write(args.path, args.content);
        output = `wrote ${args.path} (${String(args.content).length} chars)`;
        break;
      case 'delete_file':
        await host.workspace.delete(args.path);
        output = `deleted ${args.path}`;
        break;
      case 'run':
        output = await runCode(args.code);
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
