import { stripTypeScriptTypes } from 'node:module';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as FunctionConstructor;

const NAME_RE = /^[A-Za-z_$][\w$]*$/;
const RESERVED = new Set(['arguments', 'eval']);

export interface DefChange {
  name: string;
  /** null 表示删除 */
  source: string | null;
}

export interface LiveNamespaceOptions {
  /** 每次 apply / replace 成功提交后调用；changes 只包含真正发生变化的定义。 */
  onApply?: (
    snapshot: Record<string, string>,
    changes: DefChange[],
    meta?: { note?: string },
  ) => void | Promise<void>;
  /** 定义历史（由宿主注入，一般来自 SQLite store）。 */
  history?: (name?: string, limit?: number) => any;
  /** apply / restore 批次列表。 */
  batches?: (limit?: number) => any;
  /** 某个更新时间点的完整快照。 */
  snapshotAt?: (at: number) => Record<string, string>;
}

/**
 * 单一命名空间的实时定义表（类似 Lisp 的 define）。
 *
 * 不用 with，也不用 Proxy：每个定义就是「名字 + 表达式」。
 * apply 时把所有定义合并成一段函数体整体求值：
 *
 *   let x, inc, describe;
 *   x = (1);
 *   inc = ((n) => n + x);
 *   describe = ((n) => `x=${x}, inc=${inc(n)}`);
 *   return { get x() { return x }, get inc() { return inc }, ... };
 *
 * 所有名字都是同一个函数体里的词法变量：
 * - 函数可以互相引用/互递归；
 * - 任意一个定义变了，整体重建后所有函数自动指向新定义（没有依赖图、没有 import/export、没有文件）；
 * - 编译或求值失败时整批不提交，旧命名空间保持不变；
 * - 跨 apply 保留的状态放在 helpers（如 state）里，因为定义会被重新求值。
 */
export class LiveNamespace {
  private defs = new Map<string, string>();
  private values: Record<string, unknown> = {};
  private readonly helpers: Record<string, unknown>;
  private readonly helperNames: string[];
  private readonly options: LiveNamespaceOptions;
  private readonly jsCache = new Map<string, string>();

  constructor(helpers: Record<string, unknown> = {}, options: LiveNamespaceOptions = {}) {
    this.helpers = {
      call: (name: string, ...args: unknown[]) => this.call(name, ...args),
      live: this,
      ...helpers,
    };
    this.helperNames = Object.keys(this.helpers);
    this.options = options;
  }

  private validateName(name: string): void {
    if (!NAME_RE.test(name)) throw new Error(`非法定义名: ${name}`);
    if (RESERVED.has(name) || this.helperNames.includes(name)) {
      throw new Error(`保留名字: ${name}`);
    }
  }

  has(name: string): boolean {
    return this.defs.has(name);
  }

  get(name: string): unknown {
    return this.values[name];
  }

  source(name: string): string | undefined {
    return this.defs.get(name);
  }

  names(): string[] {
    return [...this.defs.keys()];
  }

  /** 所有定义的「名字 -> 表达式」，保持当前定义顺序。 */
  snapshot(): Record<string, string> {
    return Object.fromEntries(this.defs);
  }

  /** 定义/重定义单个名字。 */
  async define(name: string, source: string): Promise<unknown> {
    await this.apply({ [name]: source });
    return this.get(name);
  }

  /**
   * 合并一批定义并整体应用；任一表达式编译/求值失败则整批不生效。
   * opts.persist=false 用于宿主启动时从数据库恢复当前定义（不重复写历史）。
   */
  async apply(entries: Record<string, string>, opts: { persist?: boolean } = {}): Promise<string[]> {
    const prev = this.defs;
    const next = new Map(prev);
    for (const [name, source] of Object.entries(entries)) {
      this.validateName(name);
      next.set(name, String(source));
    }

    const factory = this.compile(next);
    const values = (await factory(...this.helperNames.map((name) => this.helpers[name]))) as Record<
      string,
      unknown
    >;

    const changes: DefChange[] = [];
    for (const [name, source] of next) {
      if (prev.get(name) !== source) changes.push({ name, source });
    }

    // 全部成功后才提交
    this.defs = next;
    this.values = values;
    if (opts.persist !== false && this.options.onApply) {
      await this.options.onApply(this.snapshot(), changes);
    }
    return Object.keys(entries);
  }

  /** 用一份完整快照原子替换整个命名空间（用于精确还原到某个时间点）。 */
  async replace(entries: Record<string, string>, opts: { persist?: boolean; note?: string } = {}): Promise<string[]> {
    const prev = this.defs;
    const next = new Map<string, string>();
    for (const [name, source] of Object.entries(entries)) {
      this.validateName(name);
      next.set(name, String(source));
    }

    const factory = this.compile(next);
    const values = (await factory(...this.helperNames.map((name) => this.helpers[name]))) as Record<
      string,
      unknown
    >;

    const changes: DefChange[] = [];
    for (const [name, source] of next) {
      if (prev.get(name) !== source) changes.push({ name, source });
    }
    for (const name of prev.keys()) {
      if (!next.has(name)) changes.push({ name, source: null });
    }

    this.defs = next;
    this.values = values;
    if (opts.persist !== false && this.options.onApply) {
      await this.options.onApply(this.snapshot(), changes, opts.note ? { note: opts.note } : undefined);
    }
    return changes.map((c) => c.name);
  }

  async remove(...names: string[]): Promise<string[]> {
    const entries = this.snapshot();
    for (const name of names) delete entries[name];
    return this.replace(entries);
  }

  /**
   * 按名字调用当前定义。
   * - 是函数：调用并返回 Promise（异常变成 rejected Promise，和 async 函数一致）。
   * - 不是函数且没传参数：同步返回它的当前值（等价于 live.get(name)，方便 call('DEFAULT_PORT')；
   *   调用非函数不会产生未处理的 rejected Promise 把进程带崩）。
   */
  call(name: string, ...args: unknown[]): any {
    if (!this.defs.has(name)) throw new Error(`未定义: ${name}`);
    const value = this.values[name];
    if (typeof value !== 'function') {
      if (args.length === 0) return value;
      throw new Error(`不是函数: ${name}（当前值是 ${typeof value}）`);
    }
    const p = Promise.resolve().then(() => (value as (...a: unknown[]) => unknown)(...args));
    // 未 await 的调用不应触发 unhandledRejection 把整个宿主带崩；
    // 挂一个内部空 catch 标记已处理，await p 仍然会收到原始 rejection。
    p.catch(() => {});
    return p;
  }

  /** 启动入口：调用 main()。 */
  start(): any {
    return this.call('main');
  }

  /** 定义变更历史；name 省略时返回最近的变更摘要。 */
  history(name?: string, limit?: number): any {
    if (!this.options.history) throw new Error('未配置定义历史存储');
    return this.options.history(name, limit);
  }

  /** apply / restore 批次列表（含更新时间）。 */
  batches(limit?: number): any {
    if (!this.options.batches) throw new Error('未配置定义历史存储');
    return this.options.batches(limit);
  }

  /** 某个更新时间点的完整定义快照（不改变当前命名空间）。 */
  snapshotAt(at: number): Record<string, string> {
    if (!this.options.snapshotAt) throw new Error('未配置定义历史存储');
    return this.options.snapshotAt(at);
  }

  /** 精确还原到某个更新时间点（含该时刻），并把还原本身记录为一个新批次。 */
  async restoreTo(at: number): Promise<{ at: number; changed: string[] }> {
    const snapshot = this.snapshotAt(at);
    const changed = await this.replace(snapshot, { note: `restore:${at}` });
    return { at, changed };
  }

  private compile(defs: Map<string, string>): Function {
    const names = [...defs.keys()];
    const declarations = names.length ? `let ${names.join(', ')};` : '';
    const assignments = [...defs]
      .map(([name, source]) => `${name} = ${this.toJs(source)};`)
      .join('\n');
    const accessors = names.map((name) => `get ${name}() { return ${name}; }`).join(', ');
    const body = `${declarations}\n${assignments}\nreturn { ${accessors} };`;
    return new AsyncFunction(...this.helperNames, body);
  }

  /** 把表达式源码（TS 可擦除类型）转成可嵌入函数体的 JS 表达式；用括号包住对象字面量等。 */
  private toJs(source: string): string {
    let js = this.jsCache.get(source);
    if (js === undefined) {
      js = stripTypeScriptTypes(`(\n${source}\n)`, { mode: 'strip' });
      this.jsCache.set(source, js);
    }
    return js;
  }
}
