import { watch } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { LiveNamespace } from './live.ts';

/**
 * 单文件定义存储。
 *
 * 文件是顶层声明组成的 TS/JS 源码，每个定义用一行 `// @def <名字>` 标记，
 * 块内只放一条 const/let/var/function/class 声明：
 *
 *   // @def g
 *   const g = globalThis;
 *
 *   // @def uploadsDir
 *   function uploadsDir(): string { ... }
 *
 * 直接编辑文件保存即可：宿主解析成 name -> 表达式 map，与当前命名空间 diff，
 * 仅把变化/新增/删除的名字原子地重新应用。
 */

const MARKER_RE = /^\/\/ @def ([A-Za-z_$][\w$]*)\s*$/gm;
const NAME = '[A-Za-z_$][\\w$]*';

export function parseDefs(text: string): Record<string, string> {
  const matches: RegExpExecArray[] = [];
  for (const match of text.matchAll(MARKER_RE)) matches.push(match as RegExpExecArray);

  if (!matches.length) {
    if (stripComments(text).trim()) {
      throw new Error('defs 文件缺少 // @def <名字> 标记');
    }
    return {};
  }

  const preamble = text.slice(0, matches[0].index);
  if (stripComments(preamble).trim()) {
    throw lineError(text, 0, '// @def 标记前只能有注释或空行');
  }

  const defs: Record<string, string> = {};
  matches.forEach((match, index) => {
    const name = match[1];
    const at = match.index ?? 0;
    if (name in defs) throw lineError(text, at, `重复定义: ${name}`);
    const start = at + match[0].length;
    const end = index + 1 < matches.length ? (matches[index + 1].index ?? text.length) : text.length;
    const block = text.slice(start, end).trim();
    if (!block) throw lineError(text, at, `定义 ${name} 为空`);
    try {
      defs[name] = extractBlock(name, block);
    } catch (error) {
      throw lineError(text, at, (error as Error).message);
    }
  });
  return defs;
}

export function formatDefs(defs: Record<string, string>): string {
  const parts = [
    '// live-system 定义文件：每个 // @def <名字> 块是一条顶层定义。',
    '// 直接编辑并保存：宿主会 diff 顶层声明，只把变更原子地重新应用到命名空间。',
  ];
  for (const [name, raw] of Object.entries(defs)) {
    const source = String(raw).trim().replace(/;\s*$/, '').trim();
    parts.push(`// @def ${name}\n${declarationFor(name, source)}`);
  }
  return parts.join('\n\n') + '\n';
}

export class DefsFile {
  readonly file: string;

  constructor(file: string) {
    this.file = path.resolve(file);
  }

  async read(): Promise<Record<string, string>> {
    return parseDefs(await readFile(this.file, 'utf8'));
  }

  async write(defs: Record<string, string>): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    await writeFile(this.file, formatDefs(defs), 'utf8');
  }

  /** 文件不存在时写入初始快照；存在则读取解析（解析失败会抛出）。 */
  async ensure(initial: Record<string, string>): Promise<Record<string, string>> {
    try {
      return await this.read();
    } catch (error: any) {
      if (error?.code !== 'ENOENT') throw error;
      await this.write(initial);
      return await this.read();
    }
  }

  /** 监听目录（覆盖编辑器原子替换文件的情况），只关注自己的文件名。 */
  watch(onChange: () => void): () => void {
    const dir = path.dirname(this.file);
    const base = path.basename(this.file);
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const watcher = watch(dir, (_event, filename) => {
      if (stopped) return;
      if (filename && String(filename) !== base) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (!stopped) onChange();
      }, 50);
    });
    watcher.on('error', () => {});
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      watcher.close();
    };
  }
}

export function sameDefs(a: Record<string, string>, b: Record<string, string>): boolean {
  const ak = Object.keys(a);
  const bk = Object.keys(b);
  if (ak.length !== bk.length) return false;
  for (let i = 0; i < ak.length; i++) {
    if (ak[i] !== bk[i] || a[ak[i]] !== b[ak[i]]) return false;
  }
  return true;
}

/** 读取文件并 diff；有变化时原子替换命名空间（不回写文件）。无变化返回 null。 */
export async function syncDefsFromFile(
  defsFile: DefsFile,
  live: LiveNamespace,
): Promise<string[] | null> {
  const parsed = await defsFile.read();
  if (sameDefs(parsed, live.snapshot())) return null;
  return live.replace(parsed, { note: 'file', origin: 'file' });
}

function declarationFor(name: string, source: string): string {
  const fn = source.match(new RegExp(`^(?:async\\s+)?function\\s*\\*?\\s*(${NAME})`));
  if (fn && fn[1] === name) return source;
  const cls = source.match(new RegExp(`^class\\s+(${NAME})`));
  if (cls && cls[1] === name) return source;
  return `const ${name} = ${source};`;
}

function extractBlock(name: string, block: string): string {
  const trimmed = block.replace(/;\s*$/, '').trim();

  const fn = trimmed.match(new RegExp(`^(?:async\\s+)?function\\s*\\*?\\s*(${NAME})`));
  if (fn) {
    if (fn[1] !== name) throw new Error(`块 ${name} 声明的函数名是 ${fn[1]}`);
    return trimmed;
  }
  const cls = trimmed.match(new RegExp(`^class\\s+(${NAME})`));
  if (cls) {
    if (cls[1] !== name) throw new Error(`块 ${name} 声明的类名是 ${cls[1]}`);
    return trimmed;
  }
  const decl = trimmed.match(new RegExp(`^(?:const|let|var)\\s+(${NAME})\\b`));
  if (!decl) {
    throw new Error(`定义 ${name} 必须是 const/let/var/function/class 顶层声明`);
  }
  if (decl[1] !== name) throw new Error(`块 ${name} 声明的变量名是 ${decl[1]}`);

  const eq = findAssign(trimmed, decl[0].length);
  if (eq < 0) throw new Error(`定义 ${name} 缺少 = 初始化表达式`);
  const expr = trimmed
    .slice(eq + 1)
    .trim()
    .replace(/;\s*$/, '')
    .trim();
  if (!expr) throw new Error(`定义 ${name} 初始化表达式为空`);
  return expr;
}

/** 跳过类型注解，找到声明里的赋值 `=`（忽略 `=>`、`==`、字符串和注释）。 */
function findAssign(text: string, start: number): number {
  let i = start;
  let depth = 0;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === "'" || c === '"') {
      i = skipQuoted(text, i, c);
      continue;
    }
    if (c === '`') {
      i = skipTemplate(text, i);
      continue;
    }
    if (c === '/' && next === '/') {
      const nl = text.indexOf('\n', i + 2);
      i = nl < 0 ? text.length : nl + 1;
      continue;
    }
    if (c === '/' && next === '*') {
      const close = text.indexOf('*/', i + 2);
      i = close < 0 ? text.length : close + 2;
      continue;
    }
    if (c === '(' || c === '[' || c === '{') {
      depth++;
      i++;
      continue;
    }
    if (c === ')' || c === ']' || c === '}') {
      depth = Math.max(0, depth - 1);
      i++;
      continue;
    }
    if (c === '=' && depth === 0) {
      const prev = text[i - 1] ?? '';
      if (next === '>' || next === '=' || prev === '=' || prev === '!' || prev === '<' || prev === '>') {
        i++;
        continue;
      }
      return i;
    }
    i++;
  }
  return -1;
}

function skipQuoted(text: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < text.length) {
    if (text[i] === '\\') i += 2;
    else if (text[i] === quote) return i + 1;
    else i++;
  }
  return i;
}

function skipTemplate(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length) {
    const c = text[i];
    if (c === '\\') i += 2;
    else if (c === '`') return i + 1;
    else if (c === '$' && text[i + 1] === '{') i = skipBraces(text, i + 1);
    else i++;
  }
  return i;
}

function skipBraces(text: string, start: number): number {
  let i = start + 1;
  let depth = 1;
  while (i < text.length && depth > 0) {
    const c = text[i];
    if (c === "'" || c === '"') i = skipQuoted(text, i, c);
    else if (c === '`') i = skipTemplate(text, i);
    else if (c === '/' && text[i + 1] === '/') {
      const nl = text.indexOf('\n', i + 2);
      i = nl < 0 ? text.length : nl + 1;
    } else if (c === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      i = close < 0 ? text.length : close + 2;
    } else if (c === '{') {
      depth++;
      i++;
    } else if (c === '}') {
      depth--;
      i++;
    } else i++;
  }
  return i;
}

function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
}

function lineError(text: string, index: number, message: string): Error {
  const line = text.slice(0, index).split('\n').length;
  return new Error(`defs 文件第 ${line} 行: ${message}`);
}
