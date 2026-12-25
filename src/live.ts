import { stripTypeScriptTypes } from 'node:module';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as FunctionConstructor;

const NAME_RE = /^[A-Za-z_$][\w$]*$/;
const RESERVED = new Set(['arguments', 'eval']);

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
  private readonly onApply?: (snapshot: Record<string, string>) => void | Promise<void>;
  private readonly jsCache = new Map<string, string>();

  constructor(
    helpers: Record<string, unknown> = {},
    options: { onApply?: (snapshot: Record<string, string>) => void | Promise<void> } = {},
  ) {
    this.helpers = {
      call: (name: string, ...args: unknown[]) => this.call(name, ...args),
      live: this,
      ...helpers,
    };
    this.helperNames = Object.keys(this.helpers);
    this.onApply = options.onApply;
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

  /** 所有定义的「名字 -> 表达式」，可直接落盘或作为一次 apply 的输入。 */
  snapshot(): Record<string, string> {
    return Object.fromEntries(this.defs);
  }

  /** 定义/重定义单个名字。 */
  async define(name: string, source: string): Promise<unknown> {
    await this.apply({ [name]: source });
    return this.get(name);
  }

  /** 合并一批定义并整体应用；任一表达式编译/求值失败则整批不生效。 */
  async apply(entries: Record<string, string>): Promise<string[]> {
    const next = new Map(this.defs);
    for (const [name, source] of Object.entries(entries)) {
      if (!NAME_RE.test(name)) throw new Error(`非法定义名: ${name}`);
      if (RESERVED.has(name) || this.helperNames.includes(name)) {
        throw new Error(`保留名字: ${name}`);
      }
      next.set(name, String(source));
    }

    const factory = this.compile(next);
    const values = (await factory(...this.helperNames.map((name) => this.helpers[name]))) as Record<
      string,
      unknown
    >;

    // 全部成功后才提交
    this.defs = next;
    this.values = values;
    if (this.onApply) await this.onApply(this.snapshot());
    return Object.keys(entries);
  }

  /** 调用命名空间里的函数。 */
  async call(name: string, ...args: unknown[]): Promise<any> {
    if (!this.defs.has(name)) throw new Error(`未定义: ${name}`);
    const value = this.values[name];
    if (typeof value !== 'function') throw new Error(`不是函数: ${name}`);
    return await (value as (...a: unknown[]) => unknown)(...args);
  }

  /** 启动入口：调用 main()。 */
  start(): Promise<any> {
    return this.call('main');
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
