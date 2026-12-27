import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { isDeepStrictEqual, promisify } from 'node:util';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import ts from 'typescript';
import * as inspector from 'node:inspector';
import v8 from 'node:v8';

interface FunctionDef {
  name: string;
  kind: 'function';
  source: string;
}

interface DataDef {
  name: string;
  kind: 'data';
  value: string;
}

interface ImportDef {
  name: string;
  kind: 'import';
  specifier: string;
  attributes?: Record<string, string>;
}

type Def = FunctionDef | DataDef | ImportDef;

interface AppSnapshot {
  revision: number;
  at: string;
  definitions: Def[];
}

interface DefChangeRecord {
  name: string;
  def: Def | null;
}

interface RevisionRecord {
  revision: number;
  at: string;
  changes: DefChangeRecord[];
}

interface Image {
  version: 4;
  savedAt: string;
  current: number;
  base: AppSnapshot;
  revisions: RevisionRecord[];
}

interface StateFile {
  version: 1;
  savedAt: string;
  state: string;
}

function materializeHistory(raw: any): AppSnapshot[] {
  const base: AppSnapshot = {
    revision: Number(raw.base.revision),
    at: String(raw.base.at),
    definitions: raw.base.definitions as Def[],
  };
  const snapshots: AppSnapshot[] = [base];
  const current = new Map<string, Def>(base.definitions.map((d) => [d.name, d]));
  for (const rev of raw.revisions || []) {
    for (const change of rev.changes || []) {
      if (change.def === null) current.delete(change.name);
      else current.set(change.name, change.def);
    }
    snapshots.push({
      revision: Number(rev.revision),
      at: String(rev.at),
      definitions: [...current.values()],
    });
  }
  return snapshots;
}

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

function convertLegacyDataDefs(defs: any[]): Def[] {
  return defs.map((def) => {
    if (def && def.kind === 'data' && typeof def.value === 'string') {
      try {
        const value = v8.deserialize(Buffer.from(def.value, 'base64'));
        return { name: def.name, kind: 'data', value: encodeValue(value) } as DataDef;
      } catch {
        return def as Def;
      }
    }
    return def as Def;
  });
}

function decodeLegacyState(state: string): string {
  try {
    return encodeValue(v8.deserialize(Buffer.from(state, 'base64')));
  } catch {
    return state;
  }
}

function fingerprintDefs(defs: Def[]): string {
  return JSON.stringify([...defs].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)));
}

interface SnapshotMeta {
  revision: number;
  at: string;
  note: string;
  file: string;
  definitions: number;
}

interface HistoryIndex {
  version: 1;
  current: number;
  snapshots: SnapshotMeta[];
}

interface ParsedDefinitionSources {
  declarations: Array<{ name: string; source: string }>;
  assignments: Array<{ name: string; rhs: string }>;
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
  const sf = ts.createSourceFile('defs.ts', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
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
      const sf = ts.createSourceFile('old.ts', oldSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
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

function toJsExpression(v: any): string {
  if (v === undefined) return 'undefined';
  if (v === null) return 'null';
  if (typeof v === 'number') {
    if (Number.isNaN(v)) return 'NaN';
    if (v === Infinity) return 'Infinity';
    if (v === -Infinity) return '-Infinity';
    if (Object.is(v, -0)) return '-0';
    return String(v);
  }
  if (typeof v === 'bigint') return `${v}n`;
  if (typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v);
  if (v instanceof Date) return `new Date(${JSON.stringify(v.toISOString())})`;
  if (v instanceof RegExp) return `new RegExp(${JSON.stringify(v.source)}, ${JSON.stringify(v.flags)})`;
  if (Buffer.isBuffer(v)) return `Buffer.from(${JSON.stringify(v.toString('base64'))}, 'base64')`;
  if (v instanceof Uint8Array) {
    return `new Uint8Array(Buffer.from(${JSON.stringify(Buffer.from(v).toString('base64'))}, 'base64'))`;
  }
  if (Array.isArray(v)) return `[${v.map(toJsExpression).join(', ')}]`;
  if (v instanceof Map) {
    return `new Map([${[...v].map(([k, val]) => `[${toJsExpression(k)}, ${toJsExpression(val)}]`).join(', ')}])`;
  }
  if (v instanceof Set) return `new Set([${[...v].map(toJsExpression).join(', ')}])`;
  if (typeof v === 'object') {
    return `({ ${Object.entries(v)
      .map(([k, val]) => `${JSON.stringify(k)}: ${toJsExpression(val)}`)
      .join(', ')} })`;
  }
  return 'undefined';
}

/** 把旧版 image 中的 definitions 转成完整 TS/JS 源码定义（仅用于迁移）。 */
function legacyDefinitionsToSource(defs: any[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const def of defs || []) {
    if (!def || !def.name) continue;
    try {
      if (def.kind === 'function') {
        out.set(def.name, `var ${def.name} = (\n${def.source}\n);`);
      } else if (def.kind === 'import') {
        const attrs =
          def.attributes && Object.keys(def.attributes).length
            ? ', ' + JSON.stringify(def.attributes)
            : '';
        out.set(def.name, `var ${def.name} = await import(${JSON.stringify(def.specifier)}${attrs});`);
      } else if (def.kind === 'data' && typeof def.value === 'string') {
        const value = decodeValue(def.value);
        out.set(def.name, `var ${def.name} = ${toJsExpression(value)};`);
      }
    } catch {
      /* skip unsupported legacy def */
    }
  }
  return out;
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

/**
 * inspector Runtime.evaluate 的 replMode 不提供动态 import 回调，
 * 这里把独立的 import(...) 改写到 kernel.importModule(...)。
 */
function rewriteDynamicImports(code: string): string {
  let out = '';
  let i = 0;
  let prevSig = '';
  while (i < code.length) {
    const c = code[i];
    const next = code[i + 1];
    if (c === '/' && next === '/') {
      const nl = code.indexOf('\n', i + 2);
      const j = nl < 0 ? code.length : nl;
      out += code.slice(i, j);
      i = j;
      continue;
    }
    if (c === '/' && next === '*') {
      const close = code.indexOf('*/', i + 2);
      const j = close < 0 ? code.length : close + 2;
      out += code.slice(i, j);
      i = j;
      continue;
    }
    if (c === "'" || c === '"') {
      const j = skipString(code, i, c);
      out += code.slice(i, j);
      i = j;
      prevSig = c;
      continue;
    }
    if (c === '`') {
      const j = skipTemplate(code, i);
      out += code.slice(i, j);
      i = j;
      prevSig = '`';
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1;
      while (j < code.length && /[\w$]/.test(code[j])) j++;
      const word = code.slice(i, j);
      if (word === 'import' && prevSig !== '.') {
        let k = j;
        while (k < code.length && /\s/.test(code[k])) k++;
        if (code[k] === '(') {
          out += '__kernel.importModule';
          i = j;
          prevSig = 'e';
          continue;
        }
      }
      out += word;
      i = j;
      prevSig = word[word.length - 1];
      continue;
    }
    if (!/\s/.test(c)) prevSig = c;
    out += c;
    i++;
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
  readonly imagePath: string;
  private readonly workingPath: string;
  private readonly snapshotsDir: string;
  private readonly historyPath: string;
  private readonly statePath: string;
  private sources = new Map<string, string>();
  private snapshotHistory: SnapshotMeta[] = [];
  private currentRevision = 0;
  private currentSnapshotSource = '';
  private lastWorkingSource = '';
  private lastHistoryIndexText = '';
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
  private readonly npmInstalls = new Map<string, Promise<void>>();
  private readonly historyLimit = 100;

  constructor(opts: { imagePath: string; state?: Record<string, any> }) {
    this.imagePath = path.resolve(opts.imagePath);
    const dataDir = path.dirname(this.imagePath);
    this.workingPath = path.join(dataDir, 'app.working.ts');
    this.snapshotsDir = path.join(dataDir, 'snapshots');
    this.historyPath = path.join(dataDir, 'snapshots.json');
    this.statePath = path.join(dataDir, 'runtime-state.json');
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
    await this.ensureInspector();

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
      let js = stripTypeScriptTypes(code, { mode: 'strip' });
      js = rewriteDynamicImports(js);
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

  /** 运行时动态 import 的解析入口（由代码里的 import(...) 改写而来）。 */
  async importModule(specifier: string, attributes?: Record<string, string>): Promise<any> {
    let target = String(specifier);
    if (target.startsWith('npm:')) {
      return await this.importNpm(target, attributes);
    }
    if (!target.startsWith('node:') && !target.startsWith('file:') && !target.startsWith('data:')) {
      try {
        target = this.requireFromCwd.resolve(target);
      } catch {
        /* 留给 import 自己解析 */
      }
    }
    if (target.startsWith('/') || /^[A-Za-z]:[\\/]/.test(target)) {
      target = pathToFileURL(target).href;
    }
    const opts = attributes && Object.keys(attributes).length ? { with: attributes } : undefined;
    return await import(target, opts as any);
  }

  private npmDir(spec: string): string {
    const dir = path.join(path.dirname(this.imagePath), 'npm');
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
    const mod = await import(pathToFileURL(shim).href);
    return mod.pkg;
  }

  private renderSource(): string {
    const parts = [...this.sources.values()].map((s) => s.trim()).filter(Boolean);
    return parts.join('\n\n') + (parts.length ? '\n' : '');
  }

  private writeAtomic(file: string, content: string): void {
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, content, 'utf8');
    renameSync(tmp, file);
  }

  private writeWorking(force = false): boolean {
    const source = this.renderSource();
    if (!force && source === this.lastWorkingSource) return false;
    this.writeAtomic(this.workingPath, source);
    this.lastWorkingSource = source;
    return true;
  }

  private writeHistoryIndex(): void {
    const index: HistoryIndex = {
      version: 1,
      current: this.currentRevision,
      snapshots: this.snapshotHistory,
    };
    const text = JSON.stringify(index, null, 2);
    if (text === this.lastHistoryIndexText) return;
    this.writeAtomic(this.historyPath, text + '\n');
    this.lastHistoryIndexText = text;
  }

  private snapshotPath(meta: Pick<SnapshotMeta, 'file'>): string {
    return path.join(this.snapshotsDir, meta.file);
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

  /** 兼容旧接口：同步全局变化并刷新 working（不生成历史快照）。 */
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
    // 确保没有残留的已删除定义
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

  /** 生成一个完整 TS 源码快照（快照文件是完整定义集合，不是增量）。 */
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
    const file = `${String(revision).padStart(4, '0')}.ts`;
    mkdirSync(this.snapshotsDir, { recursive: true });
    this.writeAtomic(this.snapshotPath({ file }), source);
    const meta: SnapshotMeta = {
      revision,
      at,
      note: String(note || ''),
      file,
      definitions: this.sources.size,
    };
    this.snapshotHistory.push(meta);
    this.currentRevision = revision;
    this.currentSnapshotSource = source;
    // 只保留最近 historyLimit 个快照（当前快照必须保留）
    while (this.snapshotHistory.length > this.historyLimit) {
      const idx = this.snapshotHistory.findIndex((s) => s.revision !== this.currentRevision);
      if (idx < 0) break;
      const [dropped] = this.snapshotHistory.splice(idx, 1);
      try {
        unlinkSync(this.snapshotPath(dropped));
      } catch {
        /* ignore */
      }
    }
    this.writeHistoryIndex();
    this.writeWorking();
    return { revision, at, created: true };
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
    const source = readFileSync(this.snapshotPath(target), 'utf8');
    await this.applySourceSnapshot(source);
    this.currentRevision = target.revision;
    this.currentSnapshotSource = source;
    this.writeWorking(true);
    this.writeHistoryIndex();
    return { from, to: target.revision };
  }

  hasPersistedState(): boolean {
    return existsSync(this.historyPath) || existsSync(this.workingPath) || existsSync(this.imagePath);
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
    this.writeWorking(true);
    this.snapshot('baseline', true);
    this.saveState(true);
  }

  private parseLegacyImage(raw: any): {
    snapshots: Array<{ revision: number; at: string; note?: string; definitions: any[] }>;
    current: number;
    stateEncoded: string;
    legacyState: boolean;
  } | null {
    if (raw?.version === 4 && raw.base && Array.isArray(raw.base.definitions) && Array.isArray(raw.revisions)) {
      return {
        snapshots: materializeHistory(raw).map((s) => ({ revision: s.revision, at: s.at, definitions: s.definitions })),
        current: Number(raw.current),
        stateEncoded: '',
        legacyState: false,
      };
    }
    if (raw?.version === 3 && raw.runtime && raw.app && Array.isArray(raw.history)) {
      return {
        snapshots: raw.history.map((s: any) => ({
          revision: Number(s.revision),
          at: String(s.at),
          definitions: s.definitions,
        })),
        current: Number(raw.app.revision),
        stateEncoded: String(raw.runtime.state || ''),
        legacyState: true,
      };
    }
    if (raw?.version === 2 && raw.runtime && raw.app && Array.isArray(raw.history)) {
      return {
        snapshots: raw.history.map((s: any) => ({
          revision: Number(s.revision),
          at: String(s.at),
          definitions: convertLegacyDataDefs(s.definitions || []),
        })),
        current: Number(raw.app.revision),
        stateEncoded: decodeLegacyState(raw.runtime.state),
        legacyState: true,
      };
    }
    if (raw?.version === 1 && Array.isArray(raw.definitions)) {
      return {
        snapshots: [
          {
            revision: 1,
            at: String(raw.savedAt || new Date().toISOString()),
            definitions: convertLegacyDataDefs(raw.definitions),
          },
        ],
        current: 1,
        stateEncoded: decodeLegacyState(raw.state),
        legacyState: true,
      };
    }
    return null;
  }

  /** 恢复持久化应用源码和独立 runtime state；没有历史时返回 false。 */
  async restoreImage(): Promise<boolean> {
    if (existsSync(this.historyPath) || existsSync(this.workingPath)) {
      let index: HistoryIndex = { version: 1, current: 0, snapshots: [] };
      if (existsSync(this.historyPath)) {
        index = JSON.parse(readFileSync(this.historyPath, 'utf8')) as HistoryIndex;
      }
      this.snapshotHistory = Array.isArray(index.snapshots) ? index.snapshots : [];
      this.currentRevision = Number(index.current || 0);
      this.lastHistoryIndexText = '';
      const currentMeta =
        this.snapshotHistory.find((s) => s.revision === this.currentRevision) ||
        this.snapshotHistory.sort((a, b) => b.revision - a.revision)[0];
      if (currentMeta && existsSync(this.snapshotPath(currentMeta))) {
        this.currentRevision = currentMeta.revision;
        this.currentSnapshotSource = readFileSync(this.snapshotPath(currentMeta), 'utf8');
      }
      let workingSource = '';
      if (existsSync(this.workingPath)) workingSource = readFileSync(this.workingPath, 'utf8');
      else if (this.currentSnapshotSource) workingSource = this.currentSnapshotSource;
      if (!workingSource && !this.currentSnapshotSource) {
        // 空快照也算合法状态
        workingSource = '';
      }
      if (workingSource) await this.applySourceSnapshot(workingSource);
      else {
        this.sources = new Map();
        // 清空当前定义
        await this.applySourceSnapshot('');
      }
      this.lastWorkingSource = '';
      this.writeWorking(true);

      let stateEncoded = encodeValue({});
      if (existsSync(this.statePath)) {
        try {
          const sf = JSON.parse(readFileSync(this.statePath, 'utf8')) as StateFile;
          stateEncoded = String(sf.state ?? stateEncoded);
        } catch {
          /* ignore */
        }
      }
      const restoredState = decodeValue(stateEncoded) as Record<string, any>;
      for (const key of Object.keys(this.state)) delete this.state[key];
      if (restoredState && typeof restoredState === 'object') Object.assign(this.state, restoredState);
      this.lastStateEncoded = stateEncoded;
      this.writeHistoryIndex();
      return true;
    }

    if (!existsSync(this.imagePath)) return false;

    // 迁移旧版单文件 image（v1/v2/v3/v4）为完整源码快照文件
    const raw = JSON.parse(readFileSync(this.imagePath, 'utf8')) as any;
    const legacy = this.parseLegacyImage(raw);
    if (!legacy) throw new Error('不支持的 image 格式');

    const legacyState = existsSync(this.statePath)
      ? (() => {
          try {
            return String((JSON.parse(readFileSync(this.statePath, 'utf8')) as StateFile).state || '');
          } catch {
            return '';
          }
        })()
      : '';
    const stateEncoded = legacy.legacyState ? legacy.stateEncoded : legacyState || encodeValue({});

    mkdirSync(this.snapshotsDir, { recursive: true });
    this.snapshotHistory = [];
    let currentSource = '';
    for (const snap of legacy.snapshots) {
      const sourceMap = legacyDefinitionsToSource(snap.definitions);
      const source = [...sourceMap.values()].map((s) => s.trim()).filter(Boolean).join('\n\n') + '\n';
      const file = `${String(snap.revision).padStart(4, '0')}.ts`;
      this.writeAtomic(this.snapshotPath({ file }), source);
      this.snapshotHistory.push({
        revision: Number(snap.revision),
        at: String(snap.at),
        note: snap.note || 'migrated',
        file,
        definitions: sourceMap.size,
      });
      if (Number(snap.revision) === Number(legacy.current)) currentSource = source;
    }
    this.snapshotHistory.sort((a, b) => a.revision - b.revision);
    if (!currentSource && this.snapshotHistory.length) {
      const last = this.snapshotHistory[this.snapshotHistory.length - 1];
      currentSource = readFileSync(this.snapshotPath(last), 'utf8');
      this.currentRevision = last.revision;
    } else {
      this.currentRevision = Number(legacy.current);
    }
    this.currentSnapshotSource = currentSource;
    this.lastHistoryIndexText = '';
    this.writeHistoryIndex();
    await this.applySourceSnapshot(currentSource);
    this.lastWorkingSource = '';
    this.writeWorking(true);
    const restoredState = decodeValue(stateEncoded) as Record<string, any>;
    for (const key of Object.keys(this.state)) delete this.state[key];
    if (restoredState && typeof restoredState === 'object') Object.assign(this.state, restoredState);
    this.lastStateEncoded = '';
    this.saveState(true);
    try {
      unlinkSync(this.imagePath);
    } catch {
      /* ignore */
    }
    return true;
  }

  private saveState(force = false): boolean {
    try {
      const encoded = encodeValue(this.state);
      if (!force && encoded === this.lastStateEncoded) return false;
      const payload: StateFile = { version: 1, savedAt: new Date().toISOString(), state: encoded };
      this.writeAtomic(this.statePath, JSON.stringify(payload));
      this.lastStateEncoded = encoded;
      return true;
    } catch (error: any) {
      console.error(`[kernel] 保存 runtime state 失败: ${error?.message ?? error}`);
      return false;
    }
  }

  /** 兼容接口：刷新 working 源码并保存 state；不生成历史快照。 */
  save(): boolean {
    const working = this.writeWorking();
    const state = this.saveState();
    return working || state;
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
