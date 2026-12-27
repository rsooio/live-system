import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { isDeepStrictEqual, promisify } from 'node:util';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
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

interface Image {
  version: 3;
  savedAt: string;
  runtime: {
    state: string;
  };
  app: AppSnapshot;
  history: AppSnapshot[];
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
 * 极简 live runtime。
 *
 * 唯一作用域是当前 Node realm 的 globalThis；代码通过 inspector
 * Runtime.evaluate({ replMode: true }) 执行，因此：
 * - 原生支持顶层 await
 * - 顶层 var/function/let/const 都进入同一个持久全局环境
 * - 返回值是真正的 live 对象，不经过 JSON 反序列化
 *
 * 每次求值后自动扫描 globalThis 捕获全局定义：
 * - 函数/类表达式通过 Function.prototype.toString() 保存源码
 * - 非函数全局数据通过 v8.serialize() 保存值快照
 * - state 通过 v8.serialize() 保存
 */
export class Kernel {
  readonly state: Record<string, any>;
  readonly imagePath: string;
  private definitions = new Map<string, Def>();
  private baseline = new Map<string, PropertyDescriptor>();
  private warned = new Set<string>();
  private lastSaved = '';
  private timer: ReturnType<typeof setInterval> | null = null;
  private session: inspector.Session | null = null;
  private ready: Promise<void> | null = null;
  private stashObjectId = '';
  private readonly objectGroup = `live-runtime-${Math.random().toString(36).slice(2)}`;
  private readonly stashGroup = `live-runtime-stash-${Math.random().toString(36).slice(2)}`;
  private readonly requireFromCwd = createRequire(path.join(process.cwd(), '__live_runtime__.cjs'));
  private readonly npmInstalls = new Map<string, Promise<void>>();
  private readonly moduleOrigins = new WeakMap<object, { specifier: string; attributes?: Record<string, string> }>();
  private appRevision = 0;
  private appHistory: AppSnapshot[] = [];
  private lastAppFingerprint = '';
  private readonly historyLimit = 100;
  private readonly removed = new Set<string>();

  constructor(opts: { imagePath: string; state?: Record<string, any> }) {
    this.imagePath = path.resolve(opts.imagePath);
    this.state = opts.state ?? {};

    // 记录 process.getBuiltinModule 返回的内置模块，便于按 import 定义持久化
    if (typeof process.getBuiltinModule === 'function') {
      const kernel = this;
      const original = process.getBuiltinModule.bind(process);
      const patched = function (id: string, ...args: any[]) {
        const mod = (original as any)(id, ...args);
        if (mod && (typeof mod === 'object' || typeof mod === 'function')) {
          const spec = String(id).startsWith('node:') ? String(id) : 'node:' + String(id);
          if (!kernel.moduleOrigins.has(mod)) kernel.moduleOrigins.set(mod, { specifier: spec });
        }
        return mod;
      };
      Object.defineProperty(patched, '__liveRuntimePatched', { value: true });
      if (!(process.getBuiltinModule as any).__liveRuntimePatched) {
        (process as any).getBuiltinModule = patched;
      }
    }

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
      this.capture();
      if (opts.save !== false) this.save();
    }
    if (failed) throw failure;
    return value;
  }

  /** 运行时动态 import 的解析入口（由代码里的 import(...) 改写而来）。 */
  async importModule(specifier: string, attributes?: Record<string, string>): Promise<any> {
    let target = String(specifier);
    if (target.startsWith('npm:')) {
      const ns = await this.importNpm(target, attributes);
      if (ns && (typeof ns === 'object' || typeof ns === 'function')) {
        this.moduleOrigins.set(ns, { specifier: target, attributes });
      }
      return ns;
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
    const ns = await import(target, opts as any);
    if (ns && (typeof ns === 'object' || typeof ns === 'function')) {
      this.moduleOrigins.set(ns, { specifier: String(specifier), attributes });
    }
    return ns;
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

  /** 从定义源重新执行时初始化种子脚本。 */
  async loadSeed(file: string): Promise<void> {
    const source = readFileSync(file, 'utf8');
    await this.run(source, { capture: false, save: false });
    this.capture();
    this.save();
  }

  /** 从持久化 image 恢复应用定义与运行时 state。 */
  async restoreImage(): Promise<void> {
    if (!existsSync(this.imagePath)) throw new Error(`image 不存在: ${this.imagePath}`);
    const raw = JSON.parse(readFileSync(this.imagePath, 'utf8')) as any;
    let image: Image;
    if (raw?.version === 1 && Array.isArray(raw.definitions)) {
      const at = String(raw.savedAt ?? new Date().toISOString());
      const defs = convertLegacyDataDefs(raw.definitions);
      const snap: AppSnapshot = { revision: 1, at, definitions: defs };
      image = {
        version: 3,
        savedAt: at,
        runtime: { state: decodeLegacyState(raw.state) },
        app: snap,
        history: [snap],
      };
    } else if (raw?.version === 2 && raw.runtime && raw.app && Array.isArray(raw.app.definitions) && Array.isArray(raw.history)) {
      const history = raw.history.map((snap: any) => ({
        revision: snap.revision,
        at: snap.at,
        definitions: convertLegacyDataDefs(snap.definitions || []),
      }));
      const appSnap = history.find((s: any) => s.revision === raw.app.revision) || {
        revision: raw.app.revision,
        at: raw.app.at,
        definitions: convertLegacyDataDefs(raw.app.definitions),
      };
      image = {
        version: 3,
        savedAt: String(raw.savedAt ?? new Date().toISOString()),
        runtime: { state: decodeLegacyState(raw.runtime.state) },
        app: appSnap,
        history,
      };
    } else if (raw?.version === 3 && raw.runtime && raw.app && Array.isArray(raw.app.definitions) && Array.isArray(raw.history)) {
      image = raw as Image;
    } else {
      throw new Error('不支持的 image 格式');
    }

    this.definitions.clear();
    this.removed.clear();
    await this.applyDefinitions(image.app.definitions);

    const restoredState = decodeValue(image.runtime.state) as Record<string, any>;
    for (const key of Object.keys(this.state)) delete this.state[key];
    if (restoredState && typeof restoredState === 'object') Object.assign(this.state, restoredState);

    this.appHistory = image.history.length ? image.history : [image.app];
    this.appRevision = image.app.revision;
    if (!this.appHistory.some((s) => s.revision === this.appRevision)) this.appHistory.push(image.app);
    this.definitions = new Map(image.app.definitions.map((d) => [d.name, d]));
    this.lastAppFingerprint = fingerprintDefs(image.app.definitions);
    this.capture();
    this.lastAppFingerprint = fingerprintDefs([...this.definitions.values()]);
    this.save();
  }

  /** 将一份应用定义集合应用到当前全局作用域（保持 state 不变）。 */
  private async applyDefinitions(defs: Def[]): Promise<void> {
    const targetNames = new Set(defs.map((d) => d.name));
    for (const name of [...this.definitions.keys()]) {
      if (!targetNames.has(name)) this.removeDefinition(name);
    }
    for (const def of defs) {
      if (!NAME_RE.test(def.name) || RESERVED.has(def.name) || this.baseline.has(def.name)) {
        throw new Error(`image 中出现非法或保留定义名: ${def.name}`);
      }
      this.removed.delete(def.name);
      if (def.kind === 'function') {
        await this.run(`var ${def.name} = (\n${def.source}\n);`, {
          capture: false,
          save: false,
          protect: false,
          timeout: 5_000,
        });
      } else if (def.kind === 'import') {
        const value = await this.importModule(def.specifier, def.attributes);
        (globalThis as any)[def.name] = value;
      } else {
        const value = decodeValue(def.value);
        (globalThis as any)[def.name] = value;
      }
    }
    this.definitions = new Map(defs.map((d) => [d.name, d]));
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
    this.definitions.delete(name);
  }

  /** 删除一批顶层定义（从运行时与 image 中移除，不改 state）。 */
  deleteDefinitions(names: string[]): string[] {
    const removed: string[] = [];
    for (const name of names) {
      if (!NAME_RE.test(name) || RESERVED.has(name) || name.startsWith('__') || this.baseline.has(name)) continue;
      if (!this.definitions.has(name)) continue;
      this.removeDefinition(name);
      removed.push(name);
    }
    if (removed.length) {
      this.lastAppFingerprint = '';
      this.save();
    }
    return removed;
  }

  /** 当前应用版本列表（不包含 state）。 */
  appVersions(): Array<{ revision: number; at: string; current: boolean; definitions: number }> {
    return this.appHistory.map((s) => ({
      revision: s.revision,
      at: s.at,
      current: s.revision === this.appRevision,
      definitions: s.definitions.length,
    }));
  }

  /** 回滚应用定义到指定版本（缺省上一版）；只改定义，不改 state。 */
  async rollbackApp(revision?: number): Promise<{ from: number; to: number }> {
    const from = this.appRevision;
    let target: AppSnapshot | undefined;
    if (revision == null) {
      target = this.appHistory
        .filter((s) => s.revision < from)
        .sort((a, b) => b.revision - a.revision)[0];
    } else {
      target = this.appHistory.find((s) => s.revision === Number(revision));
    }
    if (!target) {
      throw new Error(revision == null ? '没有更早的应用版本可回滚' : `找不到应用版本 ${revision}`);
    }
    this.capture();
    await this.applyDefinitions(target.definitions);
    this.definitions = new Map(target.definitions.map((d) => [d.name, d]));
    this.appRevision = target.revision;
    this.lastAppFingerprint = fingerprintDefs([...this.definitions.values()]);
    this.save();
    return { from, to: target.revision };
  }

  /** 扫描 globalThis，捕获所有非基线全局定义为函数源码或数据快照。 */
  capture(): void {
    const current = new Set<string>();
    for (const name of Object.getOwnPropertyNames(globalThis)) {
      if (this.baseline.has(name) || RESERVED.has(name) || name.startsWith('__')) continue;
      const value = (globalThis as any)[name];
      if (this.removed.has(name)) {
        if (value === undefined) continue;
        this.removed.delete(name);
      }
      current.add(name);
      try {
        if (typeof value === 'function') {
          const source = Function.prototype.toString.call(value);
          if (source.includes('[native code]')) {
            this.warn(name, '函数是 native/bound，无法保存源码');
            continue;
          }
          this.definitions.set(name, { name, kind: 'function', source });
        } else if (value && (typeof value === 'object' || typeof value === 'function') && this.moduleOrigins.has(value)) {
          const origin = this.moduleOrigins.get(value)!;
          this.definitions.set(name, {
            name,
            kind: 'import',
            specifier: origin.specifier,
            ...(origin.attributes && Object.keys(origin.attributes).length ? { attributes: origin.attributes } : {}),
          });
        } else {
          const existing = this.definitions.get(name);
          if (existing && existing.kind === 'data') {
            try {
              const prevValue = decodeValue(existing.value);
              if (isDeepStrictEqual(prevValue, value)) continue;
            } catch {
              /* reserialize */
            }
          }
          this.definitions.set(name, { name, kind: 'data', value: encodeValue(value) });
        }
      } catch (error: any) {
        this.warn(name, `无法序列化，重启后将恢复为 undefined: ${error?.message ?? error}`);
        this.definitions.set(name, { name, kind: 'data', value: encodeValue(undefined) });
      }
    }
    for (const name of [...this.definitions.keys()]) {
      if (!current.has(name)) this.definitions.delete(name);
    }
  }

  /** 给 search / read 工具提供的当前定义源码视图。 */
  sourceView(): string {
    this.capture();
    const parts: string[] = [];
    for (const def of this.definitions.values()) {
      if (def.kind === 'function') {
        parts.push(def.source);
      } else if (def.kind === 'import') {
        const attrs = def.attributes ? ', ' + JSON.stringify(def.attributes) : '';
        parts.push(`var ${def.name} = await import(${JSON.stringify(def.specifier)}${attrs});`);
      } else {
        let display = '<data>';
        try {
          const value = decodeValue(def.value);
          display = JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v)) ?? 'undefined';
        } catch {
          /* keep placeholder */
        }
        parts.push(`var ${def.name} = ${display};`);
      }
    }
    return parts.join('\n\n') + (parts.length ? '\n' : '');
  }

  definitionsList(): Array<{ name: string; kind: 'function' | 'data' | 'import' }> {
    this.capture();
    return [...this.definitions.values()].map((d) => ({ name: d.name, kind: d.kind }));
  }

  /** 原子写入 image：应用定义变更追加版本，state 单独保存、不进入应用版本。 */
  save(): boolean {
    try {
      const encodedState = encodeValue(this.state);
      const now = new Date().toISOString();
      const defs = [...this.definitions.values()];
      const fp = fingerprintDefs(defs);

      if (fp !== this.lastAppFingerprint) {
        const maxRev = this.appHistory.reduce((m, s) => Math.max(m, s.revision), 0);
        const revision = Math.max(maxRev, this.appRevision) + 1;
        this.appRevision = revision;
        this.appHistory.push({ revision, at: now, definitions: defs });
        this.lastAppFingerprint = fp;
        if (this.appHistory.length > this.historyLimit) {
          this.appHistory = this.appHistory.slice(-this.historyLimit);
        }
      }

      let current = this.appHistory.find((s) => s.revision === this.appRevision);
      if (!current) {
        this.appRevision = Math.max(1, this.appRevision);
        current = { revision: this.appRevision, at: now, definitions: defs };
        this.appHistory.push(current);
        this.lastAppFingerprint = fp;
      }

      const image: Image = {
        version: 3,
        savedAt: now,
        runtime: { state: encodedState },
        app: current,
        history: this.appHistory,
      };
      const withoutTime = JSON.stringify({ ...image, savedAt: '' });
      if (withoutTime === this.lastSaved) return false;
      mkdirSync(path.dirname(this.imagePath), { recursive: true });
      const tmp = `${this.imagePath}.tmp`;
      writeFileSync(tmp, JSON.stringify(image, null, 2), 'utf8');
      renameSync(tmp, this.imagePath);
      this.lastSaved = withoutTime;
      return true;
    } catch (error: any) {
      console.error(`[kernel] 保存 image 失败: ${error?.message ?? error}`);
      return false;
    }
  }

  startAutoSave(intervalMs = 500): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try {
        this.capture();
        this.save();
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
