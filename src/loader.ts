import { Generator } from "@jspm/generator";
import { stripTypeScriptTypes } from "node:module";
import { Module, SourceTextModule, SyntheticModule } from "node:vm";

type Namespace = Record<string, any>;

// 稳定句柄：对象身份不变，内部指向的命名空间可被替换，且枚举/JSON 序列化正常
function liveNamespace(current: () => Namespace): Namespace {
  return new Proxy({} as Namespace, {
    get: (_, key, receiver) => Reflect.get(current(), key, receiver),
    has: (_, key) => Reflect.has(current(), key),
    ownKeys: () => Reflect.ownKeys(current()),
    getOwnPropertyDescriptor: (_, key) => {
      const desc = Reflect.getOwnPropertyDescriptor(current(), key);
      return desc && { ...desc, configurable: true };
    },
    getPrototypeOf: () => null,
    set: () => false,
  });
}

export class ModuleLoader {
  private readonly readFile: (url: string) => string | Promise<string>;
  private readonly generator = new Generator({});
  private readonly modules = new Map<string, Module>();
  private readonly dependents = new WeakMap<Module, Set<Module>>();
  private readonly namespaces = new Map<string, { current: Namespace; handle: Namespace }>();

  constructor(readFile: (url: string) => string | Promise<string>) {
    this.readFile = readFile;
  }

  async reload(url: string) {
    const module = this.modules.get(url);
    if (!module) {
      // 尚未加载或上次加载失败：直接重新加载
      const loaded = await this.load(url, undefined, true);
      const entry = this.namespaces.get(url);
      if (entry) entry.current = loaded.namespace as Namespace;
      return;
    }

    // 受影响集合：该模块及其所有（传递）依赖者
    const affected: Module[] = [];
    const seen = new Set<Module>();
    const collect = (m: Module) => {
      if (seen.has(m)) return;
      seen.add(m);
      affected.push(m);
      this.dependents.get(m)?.forEach(collect);
    };
    collect(module);

    const modules = affected.map((m) => [m, m.identifier] as const);
    const edges = affected
      .map((m) => [m, this.dependents.get(m)] as const)
      .filter(([, deps]) => deps);

    for (const m of affected) {
      this.modules.delete(m.identifier);
      this.dependents.delete(m);
    }

    try {
      const reloaded = new Map<string, Module>();
      reloaded.set(url, await this.load(url, undefined, true));
      for (const [, id] of modules) {
        if (reloaded.has(id)) continue;
        const m = this.modules.get(id) ?? (await this.load(id, undefined, true));
        reloaded.set(id, m);
      }
      for (const [id, m] of reloaded) {
        const entry = this.namespaces.get(id);
        if (entry) entry.current = m.namespace as Namespace;
      }
    } catch (error) {
      // 回滚到旧模块图，保持旧句柄有效
      for (const [m, id] of modules) {
        if (!this.modules.has(id)) this.modules.set(id, m);
      }
      for (const [m, deps] of edges) this.dependents.set(m, deps!);
      throw error;
    }
  }

  async import(url: string) {
    if (this.namespaces.has(url)) return this.namespaces.get(url)!.handle;
    const module = await this.load(url);
    const entry = { current: module.namespace as Namespace, handle: undefined as unknown as Namespace };
    entry.handle = liveNamespace(() => entry.current);
    this.namespaces.set(url, entry);
    return entry.handle;
  }

  private async load(specifier: string, referrer?: string, eager = false) {
    if (specifier.startsWith('npm:')) {
      await this.generator.install({ alias: specifier, target: specifier });
    }

    const url = this.generator.resolve(specifier, referrer);
    if (this.modules.has(url)) return this.modules.get(url)!;

    if (url.startsWith('node:')) {
      const builtin = await import(url);
      const module = new SyntheticModule(
        Object.keys(builtin),
        function () {
          for (const key of Object.keys(builtin)) {
            this.setExport(key, builtin[key]);
          }
        },
        { identifier: url },
      );
      this.modules.set(url, module);
      if (eager) await module.evaluate();
      return module;
    }

    const source = await this.readFile(url);
    const code = new URL(url).pathname.endsWith('.ts')
      ? stripTypeScriptTypes(source, { mode: 'strip' })
      : source;
    const module = new SourceTextModule(code, {
      identifier: url,
      initializeImportMeta: (meta) => meta.url = url,
      importModuleDynamically: (specifier, referrer): Promise<Module> => {
        return this.load(specifier, referrer.identifier, true);
      },
    });
    this.modules.set(url, module);
    try {
      const requests = module.moduleRequests.map(async ({ specifier }) => {
        const resolved = await this.load(specifier, url);
        this.dependents.getOrInsertComputed(resolved, () => new Set()).add(module);
        return resolved;
      });
      module.linkRequests(await Promise.all(requests));
      if (eager || referrer === undefined) {
        module.instantiate();
        await module.evaluate();
      }
    } catch (error) {
      this.modules.delete(url);
      throw error;
    }
    return module;
  }
}
