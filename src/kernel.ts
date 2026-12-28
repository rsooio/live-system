import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { isDeepStrictEqual, promisify } from 'node:util';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import * as inspector from 'node:inspector';
import { DatabaseSync } from 'node:sqlite';
import { runInThisContext } from 'node:vm';

/** 稳定的 JSON 编解码器：不依赖 V8 内部序列化版本，跨 Node/Electron 版本可读。 */
export function encodeValue(value: unknown): string {
  const seen = new Map<object, number>();
  let nextId = 1;
  const enc = (v: any): any => {
    if (v === null || typeof v === 'boolean' || typeof v === 'string') return v;
    if (typeof v === 'number') {
      if (Number.isFinite(v) && !Object.is(v, -0)) return v;
      if (Number.isNaN(v)) return { $t: 'number', v: 'NaN' };
      if (v === Infinity) return { $t: 'number', v: 'Infinity' };
      if (v === -Infinity) return { $t: 'number', v: '-Infinity' };
      return { $t: 'number', v: '-0' };
    }
    if (v === undefined) return { $t: 'undefined' };
    if (typeof v === 'bigint') return { $t: 'bigint', v: v.toString() };
    if (typeof v === 'function') throw new Error('function could not be cloned');
    if (typeof v === 'symbol') throw new Error('symbol could not be cloned');
    if (typeof v !== 'object') throw new Error('unsupported value');
    if (seen.has(v)) return { $t: 'ref', id: seen.get(v) };
    const id = nextId++;
    seen.set(v, id);
    if (Array.isArray(v)) return { $t: 'array', id, v: v.map(enc) };
    if (v instanceof Date) return { $t: 'date', id, v: v.toISOString() };
    if (v instanceof RegExp) return { $t: 'regexp', id, source: v.source, flags: v.flags };
    if (v instanceof Map) return { $t: 'map', id, v: [...v.entries()].map(([k, val]) => [enc(k), enc(val)]) };
    if (v instanceof Set) return { $t: 'set', id, v: [...v].map(enc) };
    if (Buffer.isBuffer(v)) return { $t: 'buffer', id, v: v.toString('base64') };
    if (ArrayBuffer.isView(v)) {
      const name = v.constructor && v.constructor.name;
      if (name !== 'Uint8Array') throw new Error(`${name} could not be cloned`);
      return { $t: 'typed', id, type: name, v: Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64') };
    }
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) {
      throw new Error(`${(v.constructor && v.constructor.name) || 'object'} could not be cloned`);
    }
    const entries = Object.entries(v).map(([k, val]) => [k, enc(val)]);
    return { $t: 'object', id, v: entries };
  };
  return JSON.stringify(enc(value));
}

export function decodeValue(text: string): any {
  const root = JSON.parse(text);
  const refs = new Map<number, any>();
  const dec = (node: any): any => {
    if (node === null || typeof node !== 'object') return node;
    if (!node.$t) return node;
    switch (node.$t) {
      case 'undefined':
        return undefined;
      case 'number':
        if (node.v === 'NaN') return NaN;
        if (node.v === 'Infinity') return Infinity;
        if (node.v === '-Infinity') return -Infinity;
        if (node.v === '-0') return -0;
        return Number(node.v);
      case 'bigint':
        return BigInt(node.v);
      case 'ref': {
        if (!refs.has(node.id)) throw new Error('invalid reference');
        return refs.get(node.id);
      }
      case 'array': {
        const arr: any[] = [];
        refs.set(node.id, arr);
        for (const item of node.v) arr.push(dec(item));
        return arr;
      }
      case 'object': {
        const obj: Record<string, any> = {};
        refs.set(node.id, obj);
        for (const [k, val] of node.v) obj[k] = dec(val);
        return obj;
      }
      case 'date': {
        const d = new Date(node.v);
        refs.set(node.id, d);
        return d;
      }
      case 'regexp': {
        const r = new RegExp(node.source, node.flags);
        refs.set(node.id, r);
        return r;
      }
      case 'map': {
        const m = new Map();
        refs.set(node.id, m);
        for (const [k, val] of node.v) m.set(dec(k), dec(val));
        return m;
      }
      case 'set': {
        const set = new Set();
        refs.set(node.id, set);
        for (const val of node.v) set.add(dec(val));
        return set;
      }
      case 'buffer': {
        const b = Buffer.from(node.v, 'base64');
        refs.set(node.id, b);
        return b;
      }
      case 'typed': {
        const bytes = Buffer.from(node.v, 'base64');
        let val: any;
        if (node.type === 'Buffer') val = bytes;
        else if (node.type === 'Uint8Array') val = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        else throw new Error(`unsupported typed array: ${node.type}`);
        refs.set(node.id, val);
        return val;
      }
      default:
        throw new Error(`unsupported encoded type: ${node.$t}`);
    }
  };
  return dec(root);
}

interface SnapshotMeta {
  revision: number;
  at: string;
  note: string;
  definitions: number;
}

interface ParsedDefinitionSources {
  declarations: Array<{ name: string; source: string }>;
  assignments: Array<{ name: string; rhs: string }>;
}

interface ParsedSource {
  sf: ts.SourceFile;
  tsx: boolean;
}

function hasJsxNode(sf: ts.SourceFile): boolean {
  let found = false;
  const visit = (node: ts.Node) => {
    if (found) return;
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/** 识别 TSX：TS 解析失败且 TSX 解析出 JSX 节点时按 TSX 处理。 */
function parseSource(code: string, fileNameBase: string): ParsedSource {
  const tsSf = ts.createSourceFile(`${fileNameBase}.ts`, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const tsErrors = ((tsSf as any).parseDiagnostics?.length ?? 0) as number;
  if (!tsErrors) return { sf: tsSf, tsx: false };
  const tsxSf = ts.createSourceFile(`${fileNameBase}.tsx`, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  if (hasJsxNode(tsxSf)) return { sf: tsxSf, tsx: true };
  return { sf: tsSf, tsx: false };
}

function leadingComments(raw: string, sf: ts.SourceFile, node: ts.Node): string {
  const ranges = ts.getLeadingCommentRanges(raw, node.getFullStart()) || [];
  return ranges.map((r) => raw.slice(r.pos, r.end)).join('\n');
}

function withComments(comments: string, text: string): string {
  const trimmed = text.trim();
  const c = comments.trim();
  return c ? `${c}\n${trimmed}` : trimmed;
}

/** 用 TypeScript AST 提取顶层定义源码：保留类型注解、注释和原始格式。 */
function parseDefinitionSources(code: string): ParsedDefinitionSources {
  const { sf } = parseSource(code, 'defs');
  const declarations: Array<{ name: string; source: string }> = [];
  const assignments: Array<{ name: string; rhs: string }> = [];

  for (const stmt of sf.statements) {
    const comments = leadingComments(code, sf, stmt);
    if (ts.isVariableStatement(stmt)) {
      const flags = stmt.declarationList.flags;
      // 顶层只持久化 var 声明；let/const 是 global lexical 临时绑定
      if ((flags & ts.NodeFlags.Let) !== 0 || (flags & ts.NodeFlags.Const) !== 0) continue;
      const decls = stmt.declarationList.declarations;
      for (let i = 0; i < decls.length; i++) {
        const decl = decls[i];
        if (!ts.isIdentifier(decl.name)) continue;
        const name = decl.name.text;
        let source: string;
        if (decls.length === 1) {
          source = withComments(comments, code.slice(stmt.getStart(sf), stmt.getEnd()));
        } else {
          const declText = code.slice(decl.getStart(sf), decl.getEnd()).trim();
          source = withComments(i === 0 ? comments : '', `var ${declText};`);
        }
        declarations.push({ name, source });
      }
    } else if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      const source = withComments(comments, code.slice(stmt.getStart(sf), stmt.getEnd()));
      declarations.push({ name: stmt.name.text, source });
    } else if (ts.isExpressionStatement(stmt) && ts.isBinaryExpression(stmt.expression)) {
      const expr = stmt.expression;
      if (expr.operatorToken.kind !== ts.SyntaxKind.EqualsToken) continue;
      let name = '';
      if (ts.isIdentifier(expr.left)) {
        name = expr.left.text;
      } else if (
        ts.isPropertyAccessExpression(expr.left) &&
        ts.isIdentifier(expr.left.expression) &&
        expr.left.expression.text === 'globalThis' &&
        ts.isIdentifier(expr.left.name)
      ) {
        name = expr.left.name.text;
      }
      if (!name) continue;
      const rhs = code.slice(expr.right.getStart(sf), expr.right.getEnd()).trim();
      assignments.push({ name, rhs });
    }
  }
  return { declarations, assignments };
}

function mergeAssignmentSource(oldSource: string | undefined, name: string, rhs: string): string {
  if (oldSource) {
    try {
      const { sf } = parseSource(oldSource, 'old');
      const stmt = sf.statements[0];
      if (stmt && ts.isVariableStatement(stmt)) {
        const decl = stmt.declarationList.declarations[0];
        if (decl && ts.isIdentifier(decl.name) && decl.name.text === name) {
          const typeText = decl.type
            ? oldSource.slice(decl.type.getStart(sf), decl.type.getEnd())
            : '';
          const comments = leadingComments(oldSource, sf, stmt);
          return withComments(comments, `var ${name}${typeText ? ': ' + typeText : ''} = ${rhs};`);
        }
      }
      const commentMatch = oldSource.match(/^(\s*\/\*[\s\S]*?\*\/|\s*\/\/[^\n]*\n)*/);
      const prefix = commentMatch && commentMatch[0].trim() ? commentMatch[0].trim() + '\n' : '';
      return `${prefix}var ${name} = ${rhs};`;
    } catch {
      /* fall through */
    }
  }
  return `var ${name} = ${rhs};`;
}

function hasTopLevelReturn(sf: ts.SourceFile): boolean {
  let found = false;
  const visit = (node: ts.Node, fnDepth: number) => {
    if (found) return;
    const nextDepth = ts.isFunctionLike(node) ? fnDepth + 1 : fnDepth;
    if (nextDepth === 0 && ts.isReturnStatement(node)) {
      found = true;
      return;
    }
    ts.forEachChild(node, (child) => visit(child, nextDepth));
  };
  for (const stmt of sf.statements) visit(stmt, 0);
  return found;
}

/**
 * 把一段已编译的 JS 包进 async IIFE，使顶层 await 可用；
 * 顶层 var/function 改写成 globalThis 赋值，保留单作用域语义。
 */
function buildAsyncVmSource(js: string): string {
  const sf = ts.createSourceFile('live-runtime.js', js, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (hasTopLevelReturn(sf)) throw new SyntaxError('Illegal return statement');
  const hoisted: string[] = [];
  const body: string[] = [];
  const statements = sf.statements;
  const last = statements.length ? statements[statements.length - 1] : undefined;
  const lastExpr = last && ts.isExpressionStatement(last) ? last : undefined;
  for (const stmt of statements) {
    if (stmt === lastExpr) continue;
    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      const name = stmt.name.text;
      const src = js.slice(stmt.getStart(sf), stmt.getEnd());
      hoisted.push(`globalThis[${JSON.stringify(name)}] = (${src});`);
      continue;
    }
    if (ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt) || ts.isExportAssignment(stmt)) {
      throw new SyntaxError('不支持顶层 import/export 声明');
    }
    if (
      ts.isVariableStatement(stmt) &&
      (stmt.declarationList.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) === 0 &&
      stmt.declarationList.declarations.every((d) => ts.isIdentifier(d.name))
    ) {
      for (const decl of stmt.declarationList.declarations) {
        const name = (decl.name as ts.Identifier).text;
        if (decl.initializer) {
          const init = js.slice(decl.initializer.getStart(sf), decl.initializer.getEnd());
          body.push(`globalThis[${JSON.stringify(name)}] = (${init});`);
        } else {
          body.push(`if (!(${JSON.stringify(name)} in globalThis)) globalThis[${JSON.stringify(name)}] = undefined;`);
        }
      }
      continue;
    }
    body.push(js.slice(stmt.getStart(sf), stmt.getEnd()));
  }
  if (lastExpr) {
    const expr = js.slice(lastExpr.expression.getStart(sf), lastExpr.expression.getEnd());
    body.push(`return (${expr});`);
  }
  return `(async () => {\n${hoisted.join('\n')}\n${body.join('\n')}\n})()`;
}

const RESERVED = new Set(['state', '__kernel', '__kernel_stash']);
const NAME_RE = /^[A-Za-z_$][\w$]*$/;

function skipString(s: string, i: number, quote: string): number {
  let j = i + 1;
  while (j < s.length) {
    if (s[j] === '\\') j += 2;
    else if (s[j] === quote) return j + 1;
    else j++;
  }
  return j;
}

function skipTemplateExpr(s: string, i: number): number {
  let j = i;
  let depth = 0;
  while (j < s.length) {
    const c = s[j];
    if (c === "'" || c === '"') {
      j = skipString(s, j, c);
      continue;
    }
    if (c === '`') {
      j = skipTemplate(s, j);
      continue;
    }
    if (c === '/' && s[j + 1] === '/') {
      const nl = s.indexOf('\n', j + 2);
      j = nl < 0 ? s.length : nl + 1;
      continue;
    }
    if (c === '/' && s[j + 1] === '*') {
      const close = s.indexOf('*/', j + 2);
      j = close < 0 ? s.length : close + 2;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return j + 1;
    }
    j++;
  }
  return j;
}

function skipTemplate(s: string, i: number): number {
  let j = i + 1;
  while (j < s.length) {
    const c = s[j];
    if (c === '\\') j += 2;
    else if (c === '`') return j + 1;
    else if (c === '$' && s[j + 1] === '{') j = skipTemplateExpr(s, j + 1);
    else j++;
  }
  return j;
}

interface NpmSpecifier {
  pkg: string;
  version: string;
  subpath: string;
  installSpec: string;
  bare: string;
}

function parseNpmSpecifier(specifier: string): NpmSpecifier {
  const raw = specifier.slice('npm:'.length);
  if (!raw) throw new Error('无效的 npm: 导入: ' + specifier);
  let nameEnd: number;
  if (raw.startsWith('@')) {
    const first = raw.indexOf('/');
    if (first < 0) throw new Error('无效的 scoped package: ' + specifier);
    const second = raw.indexOf('/', first + 1);
    nameEnd = second < 0 ? raw.length : second;
  } else {
    const slash = raw.indexOf('/');
    nameEnd = slash < 0 ? raw.length : slash;
  }
  const namePart = raw.slice(0, nameEnd);
  const subpath = raw.slice(nameEnd);
  let pkg = namePart;
  let version = '';
  const at = pkg.startsWith('@')
    ? pkg.indexOf('@', pkg.indexOf('/') + 1)
    : pkg.indexOf('@');
  if (at > 0) {
    version = pkg.slice(at + 1);
    pkg = pkg.slice(0, at);
  }
  if (!pkg) throw new Error('无效的 npm: 导入: ' + specifier);
  return {
    pkg,
    version,
    subpath,
    installSpec: version ? `${pkg}@${version}` : pkg,
    bare: pkg + subpath,
  };
}

/** 将独立的动态 import(...) 改写为 __kernel.importModule(...)（AST 方式，避免正则/模板干扰）。 */
function rewriteDynamicImports(code: string): string {
  const sf = ts.createSourceFile('rewrite.js', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const ranges: Array<[number, number]> = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      ranges.push([node.expression.getStart(sf), node.expression.getEnd()]);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (!ranges.length) return code;
  let out = code;
  for (let i = ranges.length - 1; i >= 0; i--) {
    const [a, b] = ranges[i];
    out = out.slice(0, a) + '__kernel.importModule' + out.slice(b);
  }
  return out;
}

/**
 * 极简 live runtime（源码快照持久化版）。
 *
 * 唯一作用域是当前 Node realm 的 globalThis；代码通过 inspector
 * Runtime.evaluate({ replMode: true }) 执行：
 * - 原生支持顶层 await，返回值是 live 对象
 * - 顶层 var/function 定义通过 TypeScript AST 捕获原始 TS 源码（保留类型和注释）
 * - 每次 run 更新 working.ts（崩溃恢复用），不生成历史版本
 * - 历史快照是完整的 TS 源文件（snapshots/NNNN.ts）；
 *   自动在 agent 回合结束时通过 snapshotIfChanged 生成，也可手动调用 snapshot(note)
 * - state 独立保存在 runtime-state.json
 */
export class Kernel {
  readonly state: Record<string, any>;
  readonly dataDir: string;
  readonly dbPath: string;
  private readonly db: DatabaseSync;
  private sources = new Map<string, string>();
  private snapshotHistory: SnapshotMeta[] = [];
  private currentRevision = 0;
  private currentSnapshotSource = '';
  private lastWorkingSource = '';
  private lastStateEncoded = '';
  private baseline = new Map<string, PropertyDescriptor>();
  private warned = new Set<string>();
  private removed = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private session: inspector.Session | null = null;
  private ready: Promise<void> | null = null;
  private stashObjectId = '';
  private readonly objectGroup = `live-runtime-${Math.random().toString(36).slice(2)}`;
  private readonly stashGroup = `live-runtime-stash-${Math.random().toString(36).slice(2)}`;
  private readonly requireFromCwd = createRequire(path.join(process.cwd(), '__live_runtime__.cjs'));
  private readonly requireFromRoot: ReturnType<typeof createRequire>;
  private readonly jsxFactory: string;
  private readonly jsxFragmentFactory: string;
  private readonly evaluator: 'inspector' | 'vm';
  private readonly moduleOverrides: Record<string, any>;
  private readonly npmInstalls = new Map<string, Promise<void>>();
  private readonly historyLimit = 100;

  constructor(opts: {
    dir: string;
    state?: Record<string, any>;
    jsxFactory?: string;
    jsxFragmentFactory?: string;
    evaluator?: 'inspector' | 'vm';
    rootDir?: string;
    modules?: Record<string, any>;
  }) {
    this.jsxFactory = opts.jsxFactory ?? 'jsx';
    this.jsxFragmentFactory = opts.jsxFragmentFactory ?? 'Fragment';
    this.evaluator = opts.evaluator ?? 'inspector';
    this.moduleOverrides = opts.modules ?? {};
    const runtimeRoot = path.resolve(opts.rootDir ?? process.cwd());
    this.requireFromRoot = createRequire(path.join(runtimeRoot, 'package.json'));
    this.dataDir = path.resolve(opts.dir);
    this.dbPath = path.join(this.dataDir, 'runtime.db');
    mkdirSync(this.dataDir, { recursive: true });
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(`
      PRAGMA journal_mode = DELETE;
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS snapshots (
        revision INTEGER PRIMARY KEY,
        at TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL,
        definitions INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS runtime_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        at TEXT NOT NULL,
        data TEXT NOT NULL
      );
    `);
    this.state = opts.state ?? {};

    if (!Object.prototype.hasOwnProperty.call(globalThis, '__kernel_stash')) {
      Object.defineProperty(globalThis, '__kernel_stash', {
        value: { value: undefined as unknown },
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
    Object.defineProperty(globalThis, 'state', {
      value: this.state,
      writable: false,
      configurable: false,
      enumerable: false,
    });
    Object.defineProperty(globalThis, '__kernel', {
      value: this,
      writable: false,
      configurable: false,
      enumerable: false,
    });

    for (const key of Object.getOwnPropertyNames(globalThis)) {
      const desc = Object.getOwnPropertyDescriptor(globalThis, key);
      if (desc) this.baseline.set(key, { ...desc });
    }
  }

  private post(method: string, params: Record<string, unknown>): Promise<any> {
    return new Promise((resolve, reject) => {
      this.session!.post(method, params, (error: Error | null, result: any) => {
        if (error) reject(error);
        else resolve(result);
      });
    });
  }

  private ensureInspector(): Promise<void> {
    if (!this.ready) this.ready = this.setupInspector();
    return this.ready;
  }

  private async setupInspector(): Promise<void> {
    const session = new inspector.Session();
    session.connect();
    this.session = session;
    await this.post('Runtime.enable', {});
    const res = await this.post('Runtime.evaluate', {
      expression: 'globalThis.__kernel_stash',
      objectGroup: this.stashGroup,
      silent: true,
    });
    this.stashObjectId = res?.result?.objectId;
    if (!this.stashObjectId) throw new Error('无法创建 inspector stash');
  }

  /** 将 inspector 返回值转换为当前 realm 的 live JS 值。 */
  private async toLiveValue(remote: any): Promise<any> {
    if (!remote) return undefined;
    if (remote.objectId !== undefined) {
      const response = await this.post('Runtime.callFunctionOn', {
        functionDeclaration: 'function(stash) { stash.value = this; }',
        objectId: remote.objectId,
        arguments: [{ objectId: this.stashObjectId }],
        objectGroup: this.objectGroup,
      });
      if (response?.exceptionDetails) throw new Error('无法取回 live value');
      const value = (globalThis as any).__kernel_stash.value;
      (globalThis as any).__kernel_stash.value = undefined;
      return value;
    }
    if (remote.type === 'undefined') return undefined;
    if (Object.prototype.hasOwnProperty.call(remote, 'value')) return remote.value;
    if (remote.unserializableValue !== undefined) {
      const u = String(remote.unserializableValue);
      if (u === 'NaN') return NaN;
      if (u === 'Infinity') return Infinity;
      if (u === '-Infinity') return -Infinity;
      if (u === '-0') return -0;
      if (u.endsWith('n')) {
        try {
          return BigInt(u.slice(0, -1));
        } catch {
          return u;
        }
      }
      return u;
    }
    return undefined;
  }

  private async exceptionToError(details: any, result: any): Promise<unknown> {
    try {
      const value = await this.toLiveValue(details.exception ?? result);
      if (value instanceof Error) return value;
      return new Error(String(value));
    } catch {
      return new Error(details?.text || 'evaluation failed');
    }
  }

  /** 在当前全局作用域运行脚本，replMode 原生支持顶层 await。 */
  async run(
    code: string,
    opts: { timeout?: number; capture?: boolean; save?: boolean; protect?: boolean } = {},
  ): Promise<any> {
    if (this.evaluator === 'inspector') await this.ensureInspector();

    let failure: unknown = null;
    let failed = false;
    let value: any;
    let parsed: ParsedDefinitionSources = { declarations: [], assignments: [] };
    try {
      parsed = parseDefinitionSources(code);
    } catch {
      /* 语法错误由 inspector 执行阶段报告 */
    }

    try {
      const js = this.compileCode(code);
      if (this.evaluator === 'vm') {
        const source = buildAsyncVmSource(js);
        value = await runInThisContext(source, {
          filename: 'live-runtime.js',
          displayErrors: true,
          timeout: opts.timeout ?? 30_000,
        });
      } else {
        const response = await this.post('Runtime.evaluate', {
          expression: `${js}\n//# sourceURL=live-runtime.js`,
          replMode: true,
          awaitPromise: false,
          returnByValue: false,
          generatePreview: false,
          throwOnSideEffect: false,
          timeout: opts.timeout ?? 30_000,
          objectGroup: this.objectGroup,
        });
        if (response?.exceptionDetails) {
          failure = await this.exceptionToError(response.exceptionDetails, response.result);
          failed = true;
        } else {
          value = await this.toLiveValue(response.result);
          if (value && typeof value.then === 'function') value = await value;
        }
      }
    } catch (error) {
      failed = true;
      failure = error;
    } finally {
      try {
        await this.post('Runtime.releaseObjectGroup', { objectGroup: this.objectGroup });
      } catch {
        /* ignore */
      }
    }

    if (opts.protect !== false) {
      const changed = this.protectBaseline();
      if (changed.length && !failed) {
        failed = true;
        failure = new Error(`保留的全局名不能被重定义: ${changed.join(', ')}`);
      }
    }

    if (opts.capture !== false) {
      this.syncSources(parsed);
      this.writeWorking();
      if (opts.save !== false) this.saveState();
    }
    if (failed) throw failure;
    return value;
  }

  private compileCode(code: string, opts: { rewriteImports?: boolean } = {}): string {
    const { tsx } = parseSource(code, 'defs');
    const out = ts.transpileModule(code, {
      fileName: tsx ? 'defs.tsx' : 'defs.ts',
      reportDiagnostics: true,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        jsx: ts.JsxEmit.React,
        jsxFactory: this.jsxFactory,
        jsxFragmentFactory: this.jsxFragmentFactory,
      },
    });
    const errorDiagnostic = (out.diagnostics || []).find((d) => d.category === ts.DiagnosticCategory.Error);
    if (errorDiagnostic) {
      throw new SyntaxError(ts.flattenDiagnosticMessageText(errorDiagnostic.messageText, '\n'));
    }
    const js = out.outputText;
    return opts.rewriteImports === false ? js : rewriteDynamicImports(js);
  }

  /** 通用 TS/TSX 转换：去掉类型并转换 JSX，不执行代码。 */
  transform(code: string): string {
    return this.compileCode(code, { rewriteImports: false });
  }

  /** 取某个顶层定义的原始 TS/TSX 源码。 */
  definitionSource(name: string): string | undefined {
    return this.sources.get(name);
  }

  /** 解析模块说明符对应的文件路径（供运行时提供静态资源等使用）。 */
  resolveModulePath(specifier: string): string {
    const target = String(specifier);
    if (target.startsWith('node:')) throw new Error('Node 内置模块没有文件路径: ' + target);
    for (const require of [this.requireFromCwd, this.requireFromRoot]) {
      try {
        return require.resolve(target);
      } catch {
        /* try next */
      }
    }
    throw new Error('无法解析模块: ' + target);
  }

  private requireModulePath(filePath: string, options?: Record<string, any>): any {
    if (/\.json$/i.test(filePath)) {
      return { default: this.requireFromCwd(filePath) };
    }
    return this.requireFromCwd(filePath);
  }

  /** 运行时动态 import 的解析入口（由代码里的 import(...) 改写而来）。 */
  async importModule(specifier: string, options?: Record<string, any>): Promise<any> {
    const importOptions =
      options && typeof options === 'object' && Object.keys(options).length
        ? options.with || options.assert
          ? options
          : { with: options }
        : undefined;
    const target = String(specifier);
    if (Object.prototype.hasOwnProperty.call(this.moduleOverrides, target)) {
      return this.moduleOverrides[target];
    }
    if (target.startsWith('npm:')) {
      return await this.importNpm(target, importOptions);
    }
    if (target.startsWith('node:')) {
      return this.requireFromCwd(target);
    }
    if (target.startsWith('data:')) {
      return await import(target, importOptions as any);
    }
    if (target.startsWith('file:')) {
      return this.requireModulePath(fileURLToPath(target), importOptions);
    }
    if (path.isAbsolute(target) || /^[A-Za-z]:[\\/]/.test(target)) {
      return this.requireModulePath(target, importOptions);
    }
    let resolved: string;
    try {
      resolved = this.requireFromCwd.resolve(target);
    } catch {
      resolved = this.requireFromRoot.resolve(target);
    }
    return this.requireModulePath(resolved, importOptions);
  }

  private npmDir(spec: string): string {
    const dir = path.join(this.dataDir, 'npm');
    const name = 'npm-' + Buffer.from(spec).toString('base64url');
    return path.join(dir, name);
  }

  private ensureNpmPackage(pkgDir: string, pkgName: string, version: string, installSpec: string): Promise<void> {
    const prev = this.npmInstalls.get(pkgDir) ?? Promise.resolve();
    const next = prev.then(async () => {
      const pkgJson = path.join(pkgDir, 'node_modules', ...pkgName.split('/'), 'package.json');
      let installedVersion = '';
      if (existsSync(pkgJson)) {
        try {
          installedVersion = String(JSON.parse(readFileSync(pkgJson, 'utf8')).version ?? '');
        } catch {
          /* ignore */
        }
      }
      if (existsSync(pkgJson) && (!version || installedVersion === version)) return;
      mkdirSync(pkgDir, { recursive: true });
      const manifest = path.join(pkgDir, 'package.json');
      if (!existsSync(manifest)) {
        writeFileSync(manifest, JSON.stringify({ name: 'live-runtime-npm', private: true }, null, 2) + '\n');
      }
      console.error(`[kernel] npm install ${installSpec}`);
      const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      await promisify(execFile)(
        npm,
        [
          'install',
          '--prefix',
          pkgDir,
          '--no-save',
          '--no-package-lock',
          '--ignore-scripts',
          '--no-audit',
          '--no-fund',
          installSpec,
        ],
        { timeout: 120_000, maxBuffer: 16 * 1024 * 1024 },
      );
    });
    this.npmInstalls.set(
      pkgDir,
      next.catch(() => {}),
    );
    return next;
  }

  private async importNpm(specifier: string, attributes?: Record<string, string>): Promise<any> {
    const parsed = parseNpmSpecifier(specifier);
    const pkgDir = this.npmDir(parsed.installSpec);
    await this.ensureNpmPackage(pkgDir, parsed.pkg, parsed.version, parsed.installSpec);
    const shimName = 'entry-' + Buffer.from(parsed.bare).toString('base64url').slice(0, 32) + '.mjs';
    const shim = path.join(pkgDir, shimName);
    const source = `export * as pkg from ${JSON.stringify(parsed.bare)};\n`;
    if (!existsSync(shim) || readFileSync(shim, 'utf8') !== source) writeFileSync(shim, source);
    const mod = this.requireFromCwd(shim);
    return mod.pkg ?? mod.default?.pkg ?? mod;
  }

  private renderSource(): string {
    const parts = [...this.sources.values()].map((s) => s.trim()).filter(Boolean);
    return parts.join('\n\n') + (parts.length ? '\n' : '');
  }

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* ignore */
      }
      throw error;
    }
  }

  private getMeta(key: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as any;
    return row ? String(row.value) : undefined;
  }

  private setMeta(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  private dbHasData(): boolean {
    const row = this.db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM snapshots) +
           (SELECT COUNT(*) FROM runtime_state) +
           (SELECT COUNT(*) FROM meta WHERE key IN ('working_source', 'current_revision')) AS c`,
      )
      .get() as any;
    return Number(row?.c ?? 0) > 0;
  }

  private writeWorking(force = false): boolean {
    const source = this.renderSource();
    if (!force && source === this.lastWorkingSource) return false;
    this.tx(() => this.setMeta('working_source', source));
    this.lastWorkingSource = source;
    return true;
  }

  private syncSources(parsed: ParsedDefinitionSources): void {
    const currentNames = new Set<string>();
    for (const name of Object.getOwnPropertyNames(globalThis)) {
      if (this.baseline.has(name) || RESERVED.has(name) || name.startsWith('__')) continue;
      const value = (globalThis as any)[name];
      if (this.removed.has(name)) {
        if (value === undefined) continue;
        this.removed.delete(name);
      }
      currentNames.add(name);
    }

    const declMap = new Map<string, string>();
    for (const item of parsed.declarations) declMap.set(item.name, item.source);
    for (const item of parsed.assignments) {
      const old = this.sources.get(item.name);
      declMap.set(item.name, mergeAssignmentSource(old, item.name, item.rhs));
    }

    for (const [name, source] of declMap) {
      if (!NAME_RE.test(name) || RESERVED.has(name) || name.startsWith('__') || this.baseline.has(name)) continue;
      if (!currentNames.has(name)) continue;
      this.sources.set(name, source);
      this.removed.delete(name);
    }

    for (const name of [...this.sources.keys()]) {
      if (!currentNames.has(name)) this.sources.delete(name);
    }

    for (const name of currentNames) {
      if (!this.sources.has(name)) {
        this.warn(name, '全局定义没有可追踪的 TypeScript 源码（只支持顶层 var/function 声明或赋值），不会进入快照');
      }
    }
  }

  /** 兼容接口：同步全局变化并刷新 working（不生成历史快照）。 */
  capture(): void {
    this.syncSources({ declarations: [], assignments: [] });
    this.writeWorking();
  }

  sourceView(): string {
    return this.renderSource();
  }

  definitionsList(): Array<{ name: string; kind: 'source' }> {
    return [...this.sources.keys()].map((name) => ({ name, kind: 'source' }));
  }

  definitionsCount(): number {
    return this.sources.size;
  }

  private async applySourceSnapshot(source: string): Promise<void> {
    const parsed = parseDefinitionSources(source);
    const targetNames = new Set(parsed.declarations.map((d) => d.name));
    for (const name of [...this.sources.keys()]) {
      if (!targetNames.has(name)) this.removeDefinition(name);
    }
    if (source.trim()) {
      await this.run(source, { capture: false, save: false, protect: false });
    }
    this.sources = new Map(parsed.declarations.map((d) => [d.name, d.source]));
    for (const name of targetNames) this.removed.delete(name);
    for (const name of [...this.removed]) {
      const desc = Object.getOwnPropertyDescriptor(globalThis, name);
      if (desc?.configurable) {
        try {
          if (delete (globalThis as any)[name]) this.removed.delete(name);
        } catch {
          /* ignore */
        }
      }
    }
  }

  private removeDefinition(name: string): void {
    const desc = Object.getOwnPropertyDescriptor(globalThis, name);
    let deleted = false;
    if (desc?.configurable) {
      try {
        deleted = delete (globalThis as any)[name];
      } catch {
        deleted = false;
      }
    }
    if (!deleted) {
      try {
        (globalThis as any)[name] = undefined;
      } catch {
        /* ignore */
      }
      this.removed.add(name);
    }
    this.sources.delete(name);
  }

  /** 删除一批顶层定义（从运行时源码快照中移除，不改 state）。 */
  deleteDefinitions(names: string[]): string[] {
    const removed: string[] = [];
    for (const name of names) {
      if (!NAME_RE.test(name) || RESERVED.has(name) || name.startsWith('__') || this.baseline.has(name)) continue;
      if (!this.sources.has(name)) continue;
      this.removeDefinition(name);
      removed.push(name);
    }
    if (removed.length) this.writeWorking();
    return removed;
  }

  /** 生成一个完整 TS 源码快照（快照行保存完整源码，不是增量）。 */
  snapshot(note = '', force = false): { revision: number; at: string; created: boolean } {
    this.writeWorking();
    const source = this.renderSource();
    const current = this.snapshotHistory.find((s) => s.revision === this.currentRevision);
    if (!force && current && source === this.currentSnapshotSource) {
      return { revision: current.revision, at: current.at, created: false };
    }
    const revision =
      this.snapshotHistory.reduce((max, s) => Math.max(max, s.revision), this.currentRevision) + 1;
    const at = new Date().toISOString();
    const meta: SnapshotMeta = {
      revision,
      at,
      note: String(note || ''),
      definitions: this.sources.size,
    };
    this.tx(() => {
      this.db
        .prepare('INSERT INTO snapshots (revision, at, note, source, definitions) VALUES (?, ?, ?, ?, ?)')
        .run(revision, at, meta.note, source, meta.definitions);
      this.setMeta('current_revision', String(revision));
      this.setMeta('working_source', source);
      this.pruneSnapshots(revision);
    });
    this.snapshotHistory.push(meta);
    this.snapshotHistory.sort((a, b) => a.revision - b.revision);
    this.pruneMemorySnapshots(revision);
    this.currentRevision = revision;
    this.currentSnapshotSource = source;
    this.lastWorkingSource = source;
    return { revision, at, created: true };
  }

  private pruneSnapshots(currentRevision: number): void {
    const rows = this.db
      .prepare('SELECT revision FROM snapshots ORDER BY revision DESC')
      .all() as Array<{ revision: number }>;
    if (rows.length <= this.historyLimit) return;
    const keep = new Set(rows.slice(0, this.historyLimit).map((r) => Number(r.revision)));
    keep.add(currentRevision);
    const del = this.db.prepare('DELETE FROM snapshots WHERE revision = ?');
    for (const row of rows) {
      const rev = Number(row.revision);
      if (!keep.has(rev)) del.run(rev);
    }
  }

  private pruneMemorySnapshots(currentRevision: number): void {
    if (this.snapshotHistory.length <= this.historyLimit) return;
    const keep = new Set(
      this.snapshotHistory
        .slice(-this.historyLimit)
        .map((s) => s.revision),
    );
    keep.add(currentRevision);
    this.snapshotHistory = this.snapshotHistory.filter((s) => keep.has(s.revision));
  }

  snapshotIfChanged(note = ''): { revision: number; at: string; created: boolean } {
    return this.snapshot(note, false);
  }

  appVersions(): Array<{
    revision: number;
    at: string;
    note: string;
    current: boolean;
    definitions: number;
  }> {
    return this.snapshotHistory.map((s) => ({
      revision: s.revision,
      at: s.at,
      note: s.note,
      current: s.revision === this.currentRevision,
      definitions: s.definitions,
    }));
  }

  snapshotSource(revision?: number): string {
    const rev = revision == null ? this.currentRevision : Number(revision);
    const row = this.db.prepare('SELECT source FROM snapshots WHERE revision = ?').get(rev) as any;
    if (!row) throw new Error(`找不到应用快照 ${rev}`);
    return String(row.source);
  }

  /** 回滚到完整源码快照（缺省上一版）；只恢复定义，不改 state。 */
  async rollbackApp(revision?: number): Promise<{ from: number; to: number }> {
    const from = this.currentRevision;
    let target: SnapshotMeta | undefined;
    if (revision == null) {
      target = this.snapshotHistory
        .filter((s) => s.revision < from)
        .sort((a, b) => b.revision - a.revision)[0];
    } else {
      target = this.snapshotHistory.find((s) => s.revision === Number(revision));
    }
    if (!target) {
      throw new Error(revision == null ? '没有更早的应用快照可回滚' : `找不到应用快照 ${revision}`);
    }
    const source = this.snapshotSource(target.revision);
    await this.applySourceSnapshot(source);
    this.tx(() => {
      this.setMeta('current_revision', String(target!.revision));
      this.setMeta('working_source', source);
    });
    this.currentRevision = target.revision;
    this.currentSnapshotSource = source;
    this.lastWorkingSource = source;
    return { from, to: target.revision };
  }

  hasPersistedState(): boolean {
    return this.dbHasData();
  }

  /** 初始化种子源文件（解析顶层定义源码，写 working 并生成 baseline 快照）。 */
  async loadSeed(file: string): Promise<void> {
    const source = readFileSync(file, 'utf8');
    const parsed = parseDefinitionSources(source);
    await this.run(source, { capture: false, save: false, protect: false });
    this.sources = new Map(parsed.declarations.map((d) => [d.name, d.source]));
    this.snapshotHistory = [];
    this.currentRevision = 0;
    this.currentSnapshotSource = '';
    this.lastWorkingSource = '';
    this.removed.clear();
    this.tx(() => {
      this.db.exec('DELETE FROM snapshots; DELETE FROM runtime_state; DELETE FROM meta;');
    });
    this.writeWorking(true);
    this.snapshot('baseline', true);
    this.saveState(true);
  }

  private loadFromDb(): void {
    const rows = this.db
      .prepare('SELECT revision, at, note, definitions FROM snapshots ORDER BY revision ASC')
      .all() as any[];
    this.snapshotHistory = rows.map((r) => ({
      revision: Number(r.revision),
      at: String(r.at),
      note: String(r.note ?? ''),
      definitions: Number(r.definitions ?? 0),
    }));
    const currentMeta = this.getMeta('current_revision');
    this.currentRevision = currentMeta ? Number(currentMeta) : this.snapshotHistory.at(-1)?.revision ?? 0;
    this.lastWorkingSource = '';
  }

  /** 从 SQLite 恢复应用源码和独立 runtime state；没有数据时返回 false。 */
  async restoreImage(): Promise<boolean> {
    if (!this.dbHasData()) return false;
    this.loadFromDb();
    const workingSource =
      this.getMeta('working_source') ??
      (this.currentRevision ? this.snapshotSource(this.currentRevision) : '');
    if (this.currentRevision) {
      try {
        this.currentSnapshotSource = this.snapshotSource(this.currentRevision);
      } catch {
        this.currentSnapshotSource = workingSource;
      }
    }
    await this.applySourceSnapshot(workingSource);
    this.lastWorkingSource = '';
    this.writeWorking(true);
    const row = this.db.prepare('SELECT data FROM runtime_state WHERE id = 1').get() as any;
    const stateEncoded = row ? String(row.data) : encodeValue({});
    const restoredState = decodeValue(stateEncoded) as Record<string, any>;
    for (const key of Object.keys(this.state)) delete this.state[key];
    if (restoredState && typeof restoredState === 'object') Object.assign(this.state, restoredState);
    this.lastStateEncoded = stateEncoded;
    return true;
  }

  private saveState(force = false): boolean {
    try {
      const encoded = encodeValue(this.state);
      if (!force && encoded === this.lastStateEncoded) return false;
      this.tx(() => {
        this.db
          .prepare(
            `INSERT INTO runtime_state (id, at, data) VALUES (1, ?, ?)
             ON CONFLICT(id) DO UPDATE SET at = excluded.at, data = excluded.data`,
          )
          .run(new Date().toISOString(), encoded);
      });
      this.lastStateEncoded = encoded;
      return true;
    } catch (error: any) {
      console.error(`[kernel] 保存 runtime state 失败: ${error?.message ?? error}`);
      return false;
    }
  }

  /** 兼容接口：返回当前 working 源码并保存 state；不生成历史快照。 */
  save(): boolean {
    const working = this.writeWorking();
    const state = this.saveState();
    return working || state;
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      /* ignore */
    }
  }

  startAutoSave(intervalMs = 500): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try {
        this.saveState();
      } catch (error: any) {
        console.error(`[kernel] 自动保存失败: ${error?.message ?? error}`);
      }
    }, intervalMs);
    this.timer.unref?.();
  }

  stopAutoSave(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** 恢复被覆盖/删除的基线全局对象，返回发生变化的键。 */
  private protectBaseline(): string[] {
    const changed: string[] = [];
    for (const [key, saved] of this.baseline) {
      const now = Object.getOwnPropertyDescriptor(globalThis, key);
      let dirty = !now;
      if (!dirty && now && saved) {
        if (now.get !== saved.get || now.set !== saved.set) dirty = true;
        else if ('value' in saved && 'value' in now) dirty = !Object.is(now.value, saved.value);
        else if (now.writable !== saved.writable || now.configurable !== saved.configurable) dirty = true;
      }
      if (!dirty) continue;
      changed.push(key);
      if (key === 'state' || key === '__kernel' || key === '__kernel_stash') continue;
      try {
        Object.defineProperty(globalThis, key, saved);
      } catch {
        /* ignore */
      }
    }
    return changed;
  }

  private warn(name: string, message: string): void {
    const key = `${name}:${message}`;
    if (this.warned.has(key)) return;
    this.warned.add(key);
    console.warn(`[kernel] 定义 ${name} 未写入 image: ${message}`);
  }
}
