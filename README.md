# live-system

一个极简的 live runtime：

- 唯一作用域是 Node 的 `globalThis`
- 顶层 `var` / `function` 声明直接成为全局定义，可随时重定义
- agent 只用三个工具：`eval`、`search`、`read`
- 工具实现、agent 循环本身也是全局定义
- 宿主只负责创建 `state`、执行代码；代码定义和 `state` 由系统自动保存为 image
- 没有 `// @def` 标记、没有文件编辑工具、没有 `define/save` 工具

## 运行

### 桌面应用（Electron）

```bash
cd /home/rs/live-system
npm install
export DEEPSEEK_API_KEY=sk-...
npm run app
```

`npm run app` 会先把 runtime 编译到 `dist/`，再启动 Electron 窗口。
窗口只负责聊天界面；runtime 运行在独立子进程中，通过 IPC 通信，包含持久作用域、工具和 agent 循环。

- 开发模式下 image 默认在 `workspace/image.json`（与 CLI 共用）
- 打包后的应用 image 在 Electron `userData/workspace/image.json`
- `npm run build` 只编译 runtime
- `npm run test:electron` 运行 Electron 端到端冒烟测试（xvfb / 无头 Linux 可用）
- `npm run test:all` 同时跑 runtime/bridge 与 Electron 端到端测试
- `npm run reset` 删除 `workspace/`
- 新会话、工具调用卡片、历史恢复、应用自动持久化都在 UI 中直接可见
- 聊天消息中的 `http://127.0.0.1:...` / `http://localhost:...` 链接点击后会在独立的 Electron 应用窗口中打开，可直接操作 agent 创建的游戏/小应用
- 运行时支持 `async function boot()`：每次启动/恢复后自动执行，用于重新启动 agent 创建的本地 HTTP 服务
- `globalThis.__xxx` 双下划线字段是进程内临时句柄区域，不进入定义列表和 image；`removeDefs([...])` 可清理临时定义

### 命令行 REPL

```bash
export DEEPSEEK_API_KEY=sk-...
npm run play
```

启动后进入 REPL，直接输入任务即可。运行时数据保存在 `workspace/image.json`，重启自动恢复。
`npm test` 运行 runtime + IPC bridge 冒烟测试。

环境变量：

- `DEEPSEEK_API_KEY`：模型 API key
- `DEEPSEEK_MODEL`：默认 `deepseek-chat`
- `DEEPSEEK_ENDPOINT`：默认 DeepSeek completions 接口
- `LIVE_IMAGE`：自定义数据目录里的入口路径（默认 `workspace/image.json`；实际使用其所在目录存放源码快照/state）

## 模型

```text
宿主 Kernel
├── 创建 state（挂到 globalThis.state）
├── 提供运行代码的能力
└── 自动捕获全局定义并保存 image

globalThis（唯一持久作用域）
├── state                     ← 唯一持久数据根
├── 顶层 function / var 定义  ← 运行时代码
├── evalTool / searchTool / readTool
├── tools                     ← 暴露给 LLM 的 3 个工具 schema
└── complete / invoke / ask / main ...（agent 循环与 REPL）

workspace/
├── app.working.ts          ← 当前工作源码（每次 eval 更新；崩溃恢复用，不进入历史版本列表）
├── snapshots/NNNN.ts       ← 完整 TypeScript 源码快照（每个版本一份完整文件）
├── snapshots.json          ← 快照索引：current + [{ revision, at, note, file, definitions }]
├── runtime-state.json      ← 独立编码的 runtime state，不属于应用快照
└── npm/                    ← npm: 导入缓存
```

`eval` 使用 Node inspector 的 `Runtime.evaluate({ replMode: true })` 在全局作用域执行代码：

- 原生支持顶层 `await`
- 顶层 `var x = ...` 会创建或更新 `globalThis.x`，已有函数闭包立即看到新绑定
- 最后一个表达式的值作为结果返回，Promise 会被自动 await
- 支持 TS 类型擦除
- 动态 `import("node:...")` / `import("pkg")` 可用（内核改写到 `__kernel.importModule`）
- `import("npm:包名@x.x.x")` 会自动安装到同目录的 `npm/` 缓存并按版本隔离，再导入；源码中的 `await import(...)` 会原样进入快照，重启时重新执行（必要时重新安装）
- 没有顶层 `return`
- 持久顶层定义使用 `var` / `function`；顶层 `let` / `const` 在当前会话的 global lexical 中可用且可重声明，但不进入 `globalThis`，不会进入快照
- 需要 Node 内置模块也可同步使用 `process.getBuiltinModule("node:...")`

## 工具

| 工具 | 说明 |
|---|---|
| `eval(code)` | 在全局作用域执行脚本，修改定义/state 并直接测试 |
| `search(pattern, context?)` | 在当前运行时源码视图中正则搜索 |
| `read(start_line?, end_line?)` | 读取源码视图行片段 |

没有 `define`：在 `eval` 中直接写顶层 `var` / `function` 即可更新定义，系统自动持久化。

## 用户自定义应用与游戏

在聊天里可以直接要求 agent 创建完整可交互应用，例如：

> 实现一个本地可玩的打地鼠小游戏，通过 node:http 提供页面，定义 boot() 自动启动服务。

agent 会通过 `eval` 定义 HTML/CSS/JS、请求处理函数、`boot()` 和必要的 import 定义，然后回复本地地址。
点击消息里的本地地址会在 Electron 应用窗口中打开，可直接操作。应用数据放 `state`（独立于应用版本持久化），服务句柄放 `globalThis.__xxx` 临时字段，重启后 `boot()` 会自动重新建立服务并恢复 `state` 数据。

工作区保留了一次深度体验的结果：`workspace/app.working.ts`、`snapshots/` 和 `runtime-state.json` 中包含打地鼠游戏、最高分 13 和历史对话；执行 `npm run app` 打开即可看到并继续使用。`npm run reset` 可恢复空白核心。

## 持久化：TS 源码快照 + working + 独立 state

**定义源码保留完整 TypeScript 信息。** `eval` 提交的代码会先用 TypeScript AST 提取顶层定义声明（`var` / `function`，以及顶层 `name = rhs` 赋值），直接保存原始源码切片：类型注解、泛型、注释、格式都不丢失。不再使用 `Function.prototype.toString()`。

**每次 eval 更新 working 源码，不生成历史快照。**
- `kernel.run(code)` 执行后解析本次代码中的定义源码，更新当前定义源码表，并把完整当前源码原子写入 `workspace/app.working.ts`
- working 是崩溃恢复用的“最新工作状态”，不属于历史版本列表
- 只改变 `state` 的操作不触碰 working

**历史快照是完整的 TS 源文件。**
- 快照文件 `workspace/snapshots/NNNN.ts` 包含当前全部定义的完整 TS 声明源码（不是增量，不重放 changes）
- `workspace/snapshots.json` 保存索引：`current`、`[{ revision, at, note, file, definitions }]`
- 快照生成时机：
  1. `loadSeed()` 生成 baseline 快照
  2. agent 每一轮对话结束时由 `ask` 自动调用 `snapshotIfChanged('turn: ...')`：只有定义源码相对当前快照发生变化才生成一个完整快照，避免每个中间 eval 都产生版本
  3. agent/用户可在 `eval` 中调用 `snapshot(note?)` 手动打完整检查点（例如长任务中途）
- 这样不需要把快照概念强加给 agent 做常规操作，又允许在需要时手动打点

**回滚与状态分离。**
- `appVersions()` 返回快照列表（revision = 快照号，含 at/note/current/definitions 数量）
- `await rollbackApp(revision?)` 读取目标完整快照源文件，在当前全局作用域重新执行并移除不在目标快照中的定义；缺省回滚到上一快照；回滚本身不创建新快照
- 回滚只恢复应用定义源码，**不修改 `state`**；`runtime-state.json` 独立保存 `state`，state 变化只写该文件
- 重启时优先加载 `app.working.ts`（崩溃恢复最新状态），同时加载快照索引与 `runtime-state.json`；回滚/手动快照使用快照源文件
- 被回滚移除的定义会从定义列表、源码视图和 working 中消失；由于顶层 `var/function` 全局属性不可配置，运行时把值置为 `undefined` 并作为墓碑屏蔽
- 每 500ms 轮询一次只保存 `state` 到 `runtime-state.json`，不写 working/快照
- 兼容迁移旧版单文件 `image.json`（v1/v2/v3/v4）：首次加载时把每个旧版本完整定义转换成完整 TS 快照文件，写入新的 working/snapshots/index/state 布局，然后删除旧 manifest

**为什么不用增量 changes / Function.toString：**
- 增量重放会让每个版本都依赖前序快照链，损坏一个中间版本就无法恢复；完整快照文件独立可读、可单独复制/回滚/用 git 查看
- `Function.prototype.toString()` 只能拿到擦除类型后的 JS 源码，丢失 TypeScript 类型注解、泛型和注释；TypeScript AST 提取原始声明能保留这些信息

系统会保护启动时已有的 Node/JS 标准全局（`process`、`fetch`、`console`、`Object` 等）和保留名 `state`、`__kernel`，禁止被重定义。

## 关键约定与当前边界

- 可变持久状态放 `state`；不要依赖闭包内部的隐藏局部变量（无法序列化）
- 不要保存模块 namespace、socket、timer、native/bound 函数到全局定义或 `state`
- 类的顶层声明请使用 `var Foo = class Foo { ... }`（顶层 `class` 声明不会成为 `globalThis` 属性）
- 全局脚本共享同一 realm；没有隔离沙箱
- 顶层 `let/const/class` 声明存在于 inspector REPL 的 global lexical 环境，不进入 `globalThis`，不会进入源码快照；需要持久化的定义请使用 `var` / `function`（类用 `var Foo = class Foo {}`）
- 源码快照保存的是定义源码，不会快照任意全局可变对象状态；需要跨重启保留的可变数据放 `state`；`globalThis.__xxx` 是进程内临时句柄，不进入快照
- 没有源码的全局定义（例如用 `Object.defineProperty` 动态创建，或未通过顶层声明的修改）会给出警告，不会进入源码快照
- 顶层赋值语句会转换成 `var name = rhs;` 保存；保留变量已有的类型注解；函数外部闭包状态不会保留
- 自定义 JSON 编解码器用于 `state`，支持常见数据结构；函数/Promise/native 对象无法保存会报错
- 旧版 v1/v2 image 迁移时会用 v8 反序列化旧数据；新版持久化不再依赖 v8 序列化

## 目录

| 路径 | 说明 |
|---|---|
| `src/kernel.ts` | 宿主内核：inspector `replMode` 全局执行、TS AST 源码捕获、working/完整快照文件、独立 state、基线保护、动态 import 改写 |
| `src/main.ts` | runtime 入口：加载/恢复 image，启动自动保存，调用运行时的 `main()` 或 `bridgeMain()` |
| `seed/core.js` | 运行时内的核心定义：`eval/search/read` 工具、LLM 调用、agent 循环、REPL、IPC bridge |
| `electron/` | Electron 主进程、preload、聊天界面（HTML/CSS/JS）；主进程管理 runtime 子进程与 IPC |
| `scripts/build-runtime.mjs` | 把 `src/*.ts` 编译为 `dist/*.mjs` 供 Electron 子进程使用 |
| `test/smoke.ts` | runtime 冒烟测试：全局 `var` 更新、闭包可见性、eval 工具、应用回滚、自动保存、跨进程恢复 |
| `test/bridge.ts` | runtime IPC bridge 测试：mock LLM、工具事件、持久化、重启恢复 |
| `test/electron-smoke.mjs` / `electron-hook.cjs` | Electron 端到端测试：启动窗口、发送消息、工具卡、截图、历史恢复 |
| `workspace/app.working.ts` | 当前工作 TS 源码（每次 eval 自动更新，崩溃恢复用），已忽略 |
| `workspace/snapshots/NNNN.ts` | 完整 TS 源码快照文件（每个历史版本一份完整源码），已忽略 |
| `workspace/snapshots.json` | 快照索引（current + revision/at/note/file/definitions），已忽略 |
| `workspace/runtime-state.json` | 运行时状态文件（独立编码的 state），已忽略 |
| `workspace/npm/` | `npm:` 导入的自动安装缓存，按包/版本隔离，已忽略 |
