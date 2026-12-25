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
    meta?: { note?: string; origin?: 'file' },
  ) => void | Promise<void>;
  /** 定义历史（由宿主注入，一般来自 SQLite store）。 */
  history?: (name?: string, limit?: number) => any;
  /** apply / restore 批次列表。 */
  batches?: (limit?: number) => any;
  /** 某个更新时间点的完整快照。 */
  snapshotAt?: (at: number) => Record<string, string>;
}

interface ScopeRuntime {
  get(name: string): unknown;
  set(name: string, value: unknown): void;
  /** 在当前持久作用域里求值一个 JS 表达式（支持顶层 await）。 */
  evaluate(js: string): Promise<unknown>;
}

/**
 * 单一命名空间的实时定义表（类似 Lisp 的 define）。
 *
 * 启动时把全部定义编译进一个持久词法作用域：
 *
 *   let x, inc, describe;
 *   x = (1);
 *   inc = ((n) => n + x);
 *   describe = ((n) => `x=${x}, inc=${inc(n)}`);
 *   return { get(name), set(name, value), evaluate(js) };
 *
 * 之后更新已有名字时，只在这个同一作用域里重新求值变更的名字并写入原绑定槽：
 * - 未变更函数的闭包不重建，直接看到新的变量绑定；
 * - 顶层可变变量的值也跨这类更新保留；
 * - 新增/删除名字导致绑定集合变化时，才重新执行整份定义建立新作用域；
 * - 编译或求值失败时整批不提交（部分更新会回滚已赋值项），旧命名空间保持不变；
 * - 需要跨整体重建保留的状态放 helpers（如 state）或 globalThis。
 */
export class LiveNamespace {
  private defs = new Map<string, string>();
  private runtime: ScopeRuntime | null = null;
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
    return this.runtime?.get(name);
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
   * 合并一批定义并应用；只有已有名字变化时在持久作用域里重定义这些名字，
   * 新增名字才重建整个作用域。任一表达式失败则整批不生效。
   * opts.persist=false 用于宿主启动时恢复当前定义（不重复写历史）。
   */
  async apply(entries: Record<string, string>, opts: { persist?: boolean } = {}): Promise<string[]> {
    const prev = this.defs;
    const next = new Map(prev);
    for (const [name, source] of Object.entries(entries)) {
      this.validateName(name);
      next.set(name, String(source));
    }

    const changes: DefChange[] = [];
    for (const [name, source] of next) {
      if (prev.get(name) !== source) changes.push({ name, source });
    }

    const hasNewName = changes.some((c) => !prev.has(c.name));
    if (hasNewName || !this.runtime) {
      const runtime = await this.boot(next);
      this.defs = next;
      this.runtime = runtime;
    } else {
      await this.redefine(changes);
      this.defs = next;
    }

    if (opts.persist !== false && this.options.onApply) {
      await this.options.onApply(this.snapshot(), changes);
    }
    return Object.keys(entries);
  }

  /** 用一份完整快照替换命名空间（用于文件同步 / 精确还原）；名字集合不变时只重定义变更项。 */
  async replace(
    entries: Record<string, string>,
    opts: { persist?: boolean; note?: string; origin?: 'file' } = {},
  ): Promise<string[]> {
    const prev = this.defs;
    const next = new Map<string, string>();
    for (const [name, source] of Object.entries(entries)) {
      this.validateName(name);
      next.set(name, String(source));
    }

    const changes: DefChange[] = [];
    for (const [name, source] of next) {
      if (prev.get(name) !== source) changes.push({ name, source });
    }
    for (const name of prev.keys()) {
      if (!next.has(name)) changes.push({ name, source: null });
    }

    const sameNames = prev.size === next.size && [...next.keys()].every((name) => prev.has(name));
    if (!sameNames || !this.runtime) {
      const runtime = await this.boot(next);
      this.defs = next;
      this.runtime = runtime;
    } else {
      await this.redefine(changes.filter((c) => c.source !== null));
      this.defs = next;
    }

    if (opts.persist !== false && this.options.onApply) {
      const meta = opts.note || opts.origin ? { note: opts.note, origin: opts.origin } : undefined;
      await this.options.onApply(this.snapshot(), changes, meta);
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
    const value = this.get(name);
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

  /** 首次/名字集合变化时：新建一个作用域，按定义顺序执行全部声明，返回读写入口。 */
  private async boot(defs: Map<string, string>): Promise<ScopeRuntime> {
    const factory = this.compile(defs);
    return (await factory(...this.helperNames.map((name) => this.helpers[name]))) as ScopeRuntime;
  }

  /** 在当前持久作用域里只重定义变更的名字；任一失败则回滚已赋值项。 */
  private async redefine(changes: DefChange[]): Promise<void> {
    if (!changes.length) return;
    const runtime = this.runtime!;
    const previous = new Map<string, unknown>();
    for (const change of changes) {
      if (change.source === null) throw new Error(`不能直接删除定义: ${change.name}`);
      previous.set(change.name, runtime.get(change.name));
    }
    const applied: string[] = [];
    try {
      for (const change of changes) {
        const value = await runtime.evaluate(this.toJs(change.source!));
        runtime.set(change.name, value);
        applied.push(change.name);
      }
    } catch (error) {
      for (const name of applied.reverse()) runtime.set(name, previous.get(name));
      throw error;
    }
  }

  private compile(defs: Map<string, string>): Function {
    const names = [...defs.keys()];
    const used = new Set([...names, ...this.helperNames]);
    let seq = 0;
    const unique = (base: string) => {
      let name = base;
      while (used.has(name)) name = `${base}_${++seq}`;
      used.add(name);
      return name;
    };
    const getFn = unique('__liveGet');
    const setFn = unique('__liveSet');
    const evalFn = unique('__liveEval');
    const argName = unique('__liveName');
    const argValue = unique('__liveValue');
    const argJs = unique('__liveJs');

    const declarations = names.length ? `let ${names.join(', ')};` : '';
    const assignments = [...defs]
      .map(([name, source]) => `${name} = ${this.toJs(source)};`)
      .join('\n');
    const getCases = names
      .map((name) => `case ${JSON.stringify(name)}: return ${name};`)
      .join(' ');
    const setCases = names
      .map((name) => `case ${JSON.stringify(name)}: ${name} = ${argValue}; return;`)
      .join(' ');
    const body = `${declarations}
const ${getFn} = (${argName}) => { switch (${argName}) { ${getCases} default: return undefined; } };
const ${setFn} = (${argName}, ${argValue}) => { switch (${argName}) { ${setCases} default: throw new Error('unknown def: ' + ${argName}); } };
const ${evalFn} = async (${argJs}) => await eval("(async () => (" + ${argJs} + "))()");
${assignments}
return { get: ${getFn}, set: ${setFn}, evaluate: ${evalFn} };`;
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
