import { inspect } from 'node:util';
import * as nodeFs from 'node:fs/promises';
import * as nodePath from 'node:path';
import * as nodeOs from 'node:os';
import { pathToFileURL } from 'node:url';
import { webSearch, webFetch, formatHits, toSources } from './search.ts';
import { sniffImageMime, MAX_IMAGE_BYTES } from './images.ts';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as FunctionConstructor;
const MAX_TOOL_OUTPUT = 12000;

export const tools = [
  {
    type: 'function',
    function: {
      name: 'run',
      description:
        'Run an async JS function body in the live host runtime (same globalThis as loaded modules). ' +
        'In scope: loader, fs (file access), state (persistent object), load(pathOrUrl), reload(pathOrUrl), log(...args). ' +
        'This is THE way to read/write/list files (there are no separate file tools). ' +
        'fs.list(dir?) -> array of real absolute paths; fs.read(path) -> string (utf8); ' +
        'fs.write(path, content) -> Promise<void> (creates parent dirs); fs.delete(path) -> Promise<void>. ' +
        'Paths are plain filesystem paths and behave the SAME everywhere (no workspace sandbox): ' +
        '~ is $HOME, a leading / is an absolute path, anything else resolves against the current cwd (fs.cwd; change it with /cd). ' +
        'fs.home / fs.root tell you $HOME and the app workspace root. ' +
        'Use return to return a JSON-serializable value; console.log/info/warn/error and log() are captured and returned with it. ' +
        'Example: const s = await fs.read("/etc/hostname"); return s.length; ' +
        'Modules are live (load/reload use WORKSPACE paths, separate from fs — so /agent/x.ts works even after /cd to $HOME): ' +
        'await reload("/app/routes.ts"); return (await load("/app/routes.ts")).handle ? "ok" : "bad";',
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
  if (name === 'run') {
    return '\n' + String(args.code ?? '').split('\n').map((line) => '    ' + line).join('\n');
  }
  if (name === 'web_search') {
    const extra = args.count ? ' (' + args.count + ')' : '';
    return '"' + String(args.query ?? '').replace(/\s+/g, ' ').slice(0, 120) + '"' + extra;
  }
  if (name === 'web_fetch') return String(args.url ?? '').slice(0, 140);
  if (name === 'view_image') return String(args.path ?? '').slice(0, 140);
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

  // run 里的 fs：**一套行为**（统一走 node:fs 真实路径）——
  // 工作区内外没有两套逻辑：同样的路径解析、同样的过滤、同样的返回值形状。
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

  /**
   * list(dir?)：递归列文件，返回**真实绝对路径**（和 read/write 用的是同一套路径）。
   * 不给 dir 就用当前 cwd。跳过 node_modules 和隐藏项，深度和条数有上限。
   */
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

  /**
   * load/reload 走**工作区路径**（应用自修改那一套），和 fs 的真实 cwd 路径分开：
   *   load('/agent/main.ts')           -> workspace/agent/main.ts
   *   load('/home/rs/...')             -> 原样（真实绝对路径也行）
   *   load('file://…' / node: / npm:)  -> 原样
   * 这样即使 /cd 到 $HOME，改自己的模块仍然用 /agent/*.ts 这种工作区路径。
   */
  const wsAbs = (p: string) => {
    const raw = String(p ?? '');
    if (raw.startsWith('file:') || raw.startsWith('node:') || raw.startsWith('npm:')) return raw;
    const root = wsRoot();
    if (raw === root || raw.startsWith(root + '/')) return 'file://' + raw;   // 已经是真实路径
    return (globalThis as any).host.workspace.url(raw);                       // 工作区相对路径
  };
  const load = (p: string) => loader.import(wsAbs(p));
  const reload = (p: string) => loader.reload(wsAbs(p));

  try {
    const fn = new AsyncFunction('loader', 'fs', 'state', 'load', 'reload', 'log', code);
    const value = await fn(loader, cwdProxy, state, load, reload, record);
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

/**
 * 当前工作目录（state.cwd）。默认是工作区根 '/'。
 * 输入框里 /cd <dir> 会改它；之后给模型的相对路径都按它解析。
 */
/** $HOME —— `~` 展开成它。 */
function homeDir(): string {
  const p = globalThis as any;
  return p.process?.env?.HOME || nodeOs.homedir() || '/';
}

/** 工作区根（真实绝对路径）。 */
function wsRoot(): string {
  return (globalThis as any).host.workspace.root;
}

/**
 * 当前工作目录（state.cwd）—— 真实绝对路径，默认 $HOME。
 * 老版本存的是「工作区相对」路径（'/'、'/app'），这里会把它迁移成真实路径。
 */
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

/** 解析成真实绝对路径：~ -> $HOME，相对 -> 基于 cwd，绝对 -> 原样；折叠 . 和 .. */
function resolvePath(p: string): string {
  let raw = String(p ?? '').trim();
  if (!raw) return cwd();
  if (raw === '~') raw = homeDir();
  else if (raw.startsWith('~/')) raw = homeDir() + '/' + raw.slice(2);
  const joined = raw.startsWith('/') ? raw : nodePath.join(cwd(), raw);
  return nodePath.resolve(joined);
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
