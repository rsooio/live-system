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
- `LIVE_IMAGE`：自定义 image 路径（默认 `workspace/image.json`）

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

workspace/image.json（version 3）
├── runtime.state           ← 运行时状态，独立持久化，不属于应用版本
├── app                     ← 当前应用版本：{ revision, at, definitions }
└── history[]               ← 应用定义版本快照列表（不包含 state）
```

`eval` 使用 Node inspector 的 `Runtime.evaluate({ replMode: true })` 在全局作用域执行代码：

- 原生支持顶层 `await`
- 顶层 `var x = ...` 会创建或更新 `globalThis.x`，已有函数闭包立即看到新绑定
- 最后一个表达式的值作为结果返回，Promise 会被自动 await
- 支持 TS 类型擦除
- 动态 `import("node:...")` / `import("pkg")` 可用（内核改写到 `__kernel.importModule`）
- `import("npm:包名@x.x.x")` 会自动安装到 image 同目录的 `npm/` 缓存并按版本隔离，再导入；`var pkg = await import("npm:...")` 这类模块 namespace 定义会作为 `kind: "import"` 记录，重启时自动恢复（必要时重新安装）
- 没有顶层 `return`
- 持久顶层定义使用 `var` / `function`；顶层 `let` / `const` 在当前会话的 global lexical 中可用且可重声明，但不进入 `globalThis`，不会写入 image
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

工作区保留了一次深度体验的结果：`workspace/image.json` 中包含打地鼠游戏、最高分和历史对话；执行 `npm run app` 打开即可看到并继续使用。`npm run reset` 可恢复空白核心。

## 自动保存、应用版本与回滚

每次 `kernel.run()` 结束后系统自动扫描 `globalThis`：

- 函数/类表达式：用 `Function.prototype.toString()` 保存源码，恢复时重新定义
- 其他全局数据：用稳定的 JSON 自定义编解码器保存值快照（支持 undefined/NaN/BigInt/Date/RegExp/Map/Set/Buffer/循环引用等；跨 Node/Electron 版本可读）
- `import("node:...")` / `import("npm:...")` 的模块 namespace：记录为 `kind: "import"`，恢复时重新导入
- 应用定义内容变化时自动追加一个新应用版本到 `history`；`state` 变化只更新 `runtime.state`，不产生新的应用版本
- 运行时可以调用 `appVersions()` 查看应用版本，调用 `await rollbackApp(revision?)` 回滚应用定义（缺省回滚到上一版）
- 回滚只恢复定义，不改 `state`；回滚本身不追加新版本，当前指针指向目标版本；之后继续修改定义会追加新的版本号
- 被回滚移除的定义从定义列表、源码视图和 image 中消失；由于顶层 `var/function` 全局属性不可配置，运行时会把它们的值置为 `undefined` 并作为墓碑屏蔽
- 另外每 500ms 轮询一次，捕获不经过 `eval` 的 `state` / 全局变化（例如 agent 循环直接写 `state.messages`）
- 写入 `workspace/image.json` 为临时文件 + rename 的原子替换
- 重启时恢复当前应用定义，再把 `runtime.state` 还原到同一个 `state` 对象

系统还会保护启动时已有的 Node/JS 标准全局（`process`、`fetch`、`console`、`Object` 等）和保留名 `state`、`__kernel`，禁止被重定义。

## 关键约定与当前边界

- 可变持久状态放 `state`；不要依赖闭包内部的隐藏局部变量（无法序列化）
- 不要保存模块 namespace、socket、timer、native/bound 函数到全局定义或 `state`
- 类的顶层声明请使用 `var Foo = class Foo { ... }`（顶层 `class` 声明不会成为 `globalThis` 属性）
- 全局脚本共享同一 realm；没有隔离沙箱
- 顶层 `let/const/class` 声明存在于 inspector REPL 的 global lexical 环境，不进入 `globalThis`，因此不会被自动写入 image；需要持久化的定义请使用 `var` / `function`
- 函数源码恢复依赖 `Function.prototype.toString()`；外部闭包状态不会保留
- 自定义 JSON 编解码器支持常见数据结构；函数、Promise、native 对象无法保存会给出警告；旧版 v1/v2 image 会尝试用 v8 反序列化后迁移

## 目录

| 路径 | 说明 |
|---|---|
| `src/kernel.ts` | 宿主内核：inspector `replMode` 全局执行、定义捕获、image 读写、自动保存、基线保护、动态 import 改写 |
| `src/main.ts` | runtime 入口：加载/恢复 image，启动自动保存，调用运行时的 `main()` 或 `bridgeMain()` |
| `seed/core.js` | 运行时内的核心定义：`eval/search/read` 工具、LLM 调用、agent 循环、REPL、IPC bridge |
| `electron/` | Electron 主进程、preload、聊天界面（HTML/CSS/JS）；主进程管理 runtime 子进程与 IPC |
| `scripts/build-runtime.mjs` | 把 `src/*.ts` 编译为 `dist/*.mjs` 供 Electron 子进程使用 |
| `test/smoke.ts` | runtime 冒烟测试：全局 `var` 更新、闭包可见性、eval 工具、应用回滚、自动保存、跨进程恢复 |
| `test/bridge.ts` | runtime IPC bridge 测试：mock LLM、工具事件、持久化、重启恢复 |
| `test/electron-smoke.mjs` / `electron-hook.cjs` | Electron 端到端测试：启动窗口、发送消息、工具卡、截图、历史恢复 |
| `workspace/image.json` | 自动生成的运行时 image（runtime.state + app + history），已忽略 |
| `workspace/npm/` | `npm:` 导入的自动安装缓存，按包/版本隔离，已忽略 |
