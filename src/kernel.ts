import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import v8 from 'node:v8';
import { stripTypeScriptTypes } from 'node:module';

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

type Def = FunctionDef | DataDef;

interface Image {
  version: 1;
  savedAt: string;
  definitions: Def[];
  state: string;
}

const RESERVED = new Set(['state', '__kernel']);
const NAME_RE = /^[A-Za-z_$][\w$]*$/;

/**
 * 极简 live runtime。
 *
 * 唯一作用域是当前 Node realm 的 globalThis：
 * - 定义由全局脚本里的顶层 var / function 声明产生
 * - eval 通过全局脚本执行，var 声明直接更新全局绑定
 * - 宿主只提供 state 与运行代码入口；工具和 agent 循环都是全局定义
 * - 每次 run 后自动捕获全局定义源码/数据并保存 image；state 也自动快照
 */
export class Kernel {
  readonly state: Record<string, any>;
  readonly imagePath: string;
  private definitions = new Map<string, Def>();
  private baseline = new Map<string, PropertyDescriptor>();
  private warned = new Set<string>();
  private lastSaved = '';
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(opts: { imagePath: string; state?: Record<string, any> }) {
    this.imagePath = path.resolve(opts.imagePath);
    this.state = opts.state ?? {};

    // 注入运行时边界对象：state 和内核入口，不进入定义注册表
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

  private compile(code: string): vm.Script {
    const js = stripTypeScriptTypes(code, { mode: 'strip' });
    return new vm.Script(js, {
      filename: 'live-runtime.js',
      // 允许 vm 全局脚本里的 import(...)
      importModuleDynamically: (vm as any).constants?.USE_MAIN_CONTEXT_DEFAULT_LOADER,
    });
  }

  /** 在当前全局作用域运行一段脚本；脚本最后一个表达式的值作为结果返回。 */
  async run(
    code: string,
    opts: { timeout?: number; capture?: boolean; save?: boolean; protect?: boolean } = {},
  ): Promise<any> {
    const script = this.compile(code);
    let value: any;
    let failure: unknown = null;
    let failed = false;
    try {
      value = script.runInThisContext({
        timeout: opts.timeout ?? 30_000,
        displayErrors: true,
      } as any);
      if (value && typeof value.then === 'function') value = await value;
    } catch (error) {
      failed = true;
      failure = error;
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

  /** 从定义源重新执行时初始化种子脚本。 */
  async loadSeed(file: string): Promise<void> {
    const source = readFileSync(file, 'utf8');
    await this.run(source, { capture: false, save: false });
    this.capture();
    this.save();
  }

  /** 从持久化 image 恢复定义与 state。 */
  async restoreImage(): Promise<void> {
    if (!existsSync(this.imagePath)) throw new Error(`image 不存在: ${this.imagePath}`);
    const image = JSON.parse(readFileSync(this.imagePath, 'utf8')) as Image;
    if (image.version !== 1 || !Array.isArray(image.definitions)) {
      throw new Error('不支持的 image 格式');
    }

    this.definitions.clear();
    for (const def of image.definitions) {
      if (!NAME_RE.test(def.name) || RESERVED.has(def.name) || this.baseline.has(def.name)) {
        throw new Error(`image 中出现非法或保留定义名: ${def.name}`);
      }
      if (def.kind === 'function') {
        await this.run(`var ${def.name} = (\n${def.source}\n);`, {
          capture: false,
          save: false,
          protect: false,
          timeout: 5_000,
        });
      } else {
        const value = v8.deserialize(Buffer.from(def.value, 'base64'));
        Object.defineProperty(globalThis, def.name, {
          value,
          writable: true,
          configurable: true,
          enumerable: true,
        });
      }
      this.definitions.set(def.name, def);
    }

    const restoredState = v8.deserialize(Buffer.from(image.state, 'base64')) as Record<string, any>;
    for (const key of Object.keys(this.state)) delete this.state[key];
    if (restoredState && typeof restoredState === 'object') Object.assign(this.state, restoredState);

    this.capture();
    this.save();
  }

  /** 扫描 globalThis，捕获所有非基线全局定义为函数源码或数据快照。 */
  capture(): void {
    const current = new Set<string>();
    for (const name of Object.getOwnPropertyNames(globalThis)) {
      if (this.baseline.has(name) || RESERVED.has(name)) continue;
      current.add(name);
      const value = (globalThis as any)[name];
      try {
        if (typeof value === 'function') {
          const source = Function.prototype.toString.call(value);
          if (source.includes('[native code]')) {
            this.warn(name, '函数是 native/bound，无法保存源码');
            continue;
          }
          this.definitions.set(name, { name, kind: 'function', source });
        } else {
          const buf = v8.serialize(value);
          this.definitions.set(name, { name, kind: 'data', value: buf.toString('base64') });
        }
      } catch (error: any) {
        this.warn(name, `无法序列化: ${error?.message ?? error}`);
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
      } else {
        let display = '<data>';
        try {
          const value = v8.deserialize(Buffer.from(def.value, 'base64'));
          display = JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v)) ?? 'undefined';
        } catch {
          /* keep placeholder */
        }
        parts.push(`var ${def.name} = ${display};`);
      }
    }
    return parts.join('\n\n') + (parts.length ? '\n' : '');
  }

  definitionsList(): Array<{ name: string; kind: 'function' | 'data' }> {
    this.capture();
    return [...this.definitions.values()].map((d) => ({ name: d.name, kind: d.kind }));
  }

  /** 原子写入 image；没有变化时跳过。 */
  save(): boolean {
    try {
      const stateBuf = v8.serialize(this.state);
      const image: Image = {
        version: 1,
        savedAt: new Date().toISOString(),
        definitions: [...this.definitions.values()],
        state: stateBuf.toString('base64'),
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
      if (key === 'state' || key === '__kernel') continue;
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
