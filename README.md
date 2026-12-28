# live-system

一个极简的 live runtime：

- 唯一作用域是 Node 的 `globalThis`
- 顶层 `var` / `function` 声明直接成为全局定义，可随时重定义
- agent 只用三个工具：`eval`、`search`、`read`
- 工具实现、agent 循环本身也是全局定义
- 宿主只负责创建 `state`、执行代码；代码定义和 `state` 由系统自动保存为 image
- 所有前端都由运行时提供：聊天界面、应用页面、客户端 JSX 脚本和 UnoCSS wind 样式都在 `seed/core.tsx` 中定义，Electron 只是加载运行时 URL 的窗口壳

## 运行

```bash
cd /home/rs/live-system
npm install
export DEEPSEEK_API_KEY=sk-...
npm run app          # 构建 runtime 并打开 Electron 窗口
```

`npm run app` 先把 runtime 编译到 `dist/`，再启动 Electron。窗口等待 runtime 启动后加载 `http://127.0.0.1:43123/`（`LIVE_PORT` 可覆盖）。

### 命令行 REPL

```bash
export DEEPSEEK_API_KEY=sk-...
npm run play
```

启动后进入 REPL；同时运行时会在 `http://127.0.0.1:43123/` 提供聊天界面。`Ctrl+D` 退出。

环境变量：

- `DEEPSEEK_API_KEY`：模型 API key
- `DEEPSEEK_MODEL`：默认 `deepseek-chat`
- `DEEPSEEK_ENDPOINT`：默认 DeepSeek completions 接口
- `LIVE_DATA_DIR`：数据目录（默认 `workspace/`，数据库为其中的 `runtime.db`；Electron 打包版在 `userData/workspace/`）
- `LIVE_PORT`：运行时唯一 Web 端口，默认 `43123`；`0` 表示随机端口（测试用）

### 测试

- `npm test`：runtime/kernel、IPC bridge、Web 运行时冒烟测试
- `npm run test:electron`：Electron 端到端测试（窗口加载运行时界面、发送消息、流式事件、历史恢复）
- `npm run test:all`：以上全部
- `npm run reset`：删除 `workspace/`

## 架构

```text
宿主 Kernel（src/kernel.ts，框架无关）
├── 创建 state（挂到 globalThis.state）
├── inspector Runtime.evaluate({ replMode: true }) 执行代码
├── 通用 TS/TSX 解析与转换：TS 类型擦除 + JSX → jsx / Fragment 工厂调用
├── 快照保存完整的 TS/TSX 原始源码
├── 模块解析：node: / 相对 / 裸模块（cwd 与运行时根目录） / npm:缓存
└── 自动捕获全局定义并保存 image

globalThis（唯一持久作用域，seed/core.tsx 初始化）
├── state                     ← 唯一持久数据根
├── 顶层 function / var 定义  ← 运行时代码（含 JSX 组件）
├── jsx / Fragment / hooks    ← 运行时注入的 JSX 工厂与 React 兼容 hooks
├── tools / evalTool / searchTool / readTool
├── 统一 Web 运行时：Hono app、UnoCSS 生成器、客户端脚本编译、ChatApp、defineApp
└── complete / invoke / ask / main / bridgeMain / boot

workspace/runtime.db（SQLite）
├── meta(key, value)        ← current_revision / working_source 等元数据
├── snapshots(revision, at, note, source, definitions)
│                            ← 完整 TS/TSX 源码快照（不是增量）
└── runtime_state(id=1, at, data)
                             ← 独立编码的 runtime state，不属于应用快照
```

### Kernel 的通用 TSX 转换

- `src/kernel.ts` 不引用 Hono / UnoCSS / 应用注册逻辑。
- 检测到 JSX 时使用 TypeScript `transpileModule` 输出经典工厂调用（默认工厂名 `jsx` / `Fragment`，可通过 `Kernel` 构造参数 `jsxFactory` / `jsxFragmentFactory` 配置）；普通 TS/JS 仍使用 Node `stripTypeScriptTypes`。
- 运行时 seed 在全局定义 `var jsx = liveJsxServer.jsx; var Fragment = ...` 和 hooks，把具体工厂注入给 kernel 生成的代码。
- `parseDefinitionSources` 识别 TSX 并保留 JSX 原文切片；快照、`read`/`search` 源码视图看到的都是原始 TSX。
- `__kernel.transform(code)` 提供不执行的通用 TS/TSX → JS 转换，供运行时编译浏览器客户端组件。

### 运行时依赖

`seed/core.tsx` 通过顶层 `var ... = await import(...)` 加载以下宿主依赖（在 `package.json` 中声明，kernel 会从运行时根目录 `node_modules` 解析）：

- `hono`：统一 Web app 与 SSR JSX
- `@hono/node-server`：Node HTTP 适配（`overrideGlobalObjects: false`，不污染宿主全局）
- `@unocss/core` + `@unocss/preset-wind3`：wind 原子类 CSS
- `@unocss/preset-icons` + `@iconify-json/lucide`：Lucide 图标库（首页选项图标，`i-lucide-*`）
- `hono/jsx/dom`：客户端 JSX DOM 渲染与 hooks；浏览器直接加载 `/__live/vendor/hono/...` 下的原始 ESM 模块

任意第三方包仍可通过 `await import("npm:包名@版本")` 导入，自动安装到 `<dataDir>/npm/` 缓存。

## 统一 Web 运行时

所有应用共享同一个 Hono app 和唯一端口（默认 `43123`）：

| 路径 | 作用 |
|---|---|
| `/` | 运行时提供的浅色 ChatGPT 风格聊天首页（`ChatApp`，hono/jsx/dom 客户端状态 + UnoCSS） |
| `/apps/<name>/` | 应用页面（自动带 UnoCSS 与客户端组件脚本） |
| `/apps/<name>/api/...` 等 | 应用自己的 Hono 路由（由 `routes(app)` 注册） |
| `/__live/uno.css` | 从当前运行时源码自动生成的 UnoCSS wind CSS（按源码缓存） |
| `/__live/client/chat.js` | 从 `ChatApp` 定义实时编译的客户端 JS |
| `/__live/client/<name>.js` | 从应用 `component` 定义实时编译的客户端 JS |
| `/__live/vendor/hono/*` | Hono JSX DOM 浏览器运行时 ESM 文件 |
| `/__live/api/history` | 当前进程内的聊天记录（默认无记忆，重启清空） |
| `/__live/api/chat` | POST 聊天，NDJSON 流式返回 agent 事件与结果 |

- 页面 HTML 是客户端渲染壳：`<div id="app"></div>` + 模块脚本 + `/__live/uno.css`。
- 首页默认浅色模式：中间是 logo 和输入框（占位示例「例如：做一个番茄钟计时器」），下方是 4 个预设 prompt 选项；点击选项只把预设提示词填入输入框，由用户确认后发送。未配置 API Key 时首页会显示填写面板，保存到数据目录 `api-key.txt`。
- 默认无记忆：对话消息保存在当前进程的内存会话里（`sessionMessages()` / `globalThis.__liveSession`），关闭或重启后清空；应用定义、`state` 和快照仍然持久化。
- `boot()` 在每次启动/恢复后建立唯一的 `@hono/node-server` 服务；应用定义、路由和组件都从恢复后的全局定义实时解析，不需要重启。
- 服务端渲染可直接使用 `renderPage(title, <Page />)` 生成带 UnoCSS 的完整 HTML。

### 应用开发规范

agent 在 `eval` 中用顶层 `var` 定义应用并注册：

```tsx
function CounterView() {
  const [count, setCount] = useState(0);
  return (
    <div class="flex min-h-screen items-center justify-center bg-slate-900">
      <button class="rounded-xl bg-blue-600 px-4 py-2 text-white" onClick={() => setCount(count + 1)}>
        {count}
      </button>
    </div>
  );
}

var counterApp = defineApp({
  name: 'counter',
  title: '计数器',
  component: CounterView, // 可选：顶层具名客户端组件，组件体自包含
  routes: (app) => {      // 可选：挂载在 /apps/counter 下的 Hono 路由
    app.get('/api/count', (c) => c.json({ count: Number(state.counterValue ?? 0) }));
    app.post('/api/count', async (c) => {
      const body = await c.req.json();
      state.counterValue = Number(body.value);
      return c.json({ count: state.counterValue });
    });
  },
});
```

约束：

- 所有应用必须用 `defineApp({ name, title, component?, routes? })` 注册到同一个 Hono app；禁止创建 `node:http` 服务或监听其他端口。
- `component` 必须是顶层具名定义且自包含：只能在内部定义辅助函数，不能引用其他运行时全局变量；可用名字只有 `jsx`、`Fragment`、hooks（`useState` / `useEffect` / `useRef` / `useMemo` / `useCallback` / `useReducer` / `useContext` / `useLayoutEffect` / `useId`）和浏览器 API。
- 样式直接用 UnoCSS wind 原子类；服务端持久数据放 `state`，客户端通过 `/apps/<name>/api/...` 访问。
- 用 `appUrl('name')` 生成完整 URL（如 `http://127.0.0.1:43123/apps/counter/`）；应用前缀的根路由 `/` 由运行时自动挂载页面壳。应用内可在顶栏放一个返回 Agent 对话的链接（`href="/"`）。
- 实现新功能时可以扩展或重定义运行时已有定义（如 `ChatApp`、`ask`、`tools`、`historyList`）；修改 `ChatApp` 时仍需保持顶层具名定义、组件体自包含。
- 应用定义或组件被重定义后立即生效（路由和客户端脚本按请求解析当前全局函数）；`removeDefs([...])` 与 `rollbackApp()` 会同步重建应用注册表。

## 工具与 agent

| 工具 | 说明 |
|---|---|
| `eval(code)` | 在全局作用域执行 JS/TS/TSX 脚本，修改定义/state 并直接测试 |
| `search(pattern, context?)` | 在当前运行时源码视图中正则搜索 |
| `read(start_line?, end_line?)` | 读取源码视图行片段 |

没有 `define`：在 `eval` 中直接写顶层 `var` / `function` 即可更新定义，系统自动持久化。回复时给出 `appUrl('<name>')` 得到的地址。

## 持久化

数据库：`workspace/runtime.db`

- `meta`：`current_revision`、`working_source`
- `snapshots`：`revision / at / note / source / definitions`，每行保存完整 TS/TSX 源码快照
- `runtime_state`：独立编码的 runtime `state`，每 500ms 自动保存

每次 `eval` 更新 working（崩溃恢复用），不生成历史快照；`ask` 回合结束时由 `snapshotIfChanged` 仅在源码变化时生成快照，`snapshot(note?)` 可手动打检查点，默认保留最近 100 个快照。`rollbackApp(revision?)` 只恢复应用源码，不修改 `state`，并同步重建应用注册表。重启时从 `working_source` 恢复最新定义、重新执行 `boot()` 启动共享 Web 服务。

`globalThis.__xxx` 双下划线字段是进程内临时句柄区域，不进入定义列表和 image。

## 首页预设 Prompt

首页 4 个选项的提示词都使用声明式写法，点击后填入输入框：

1. **添加多对话功能**：请为当前对话界面添加多对话功能：每次打开应用先显示首页，首页列出历史对话；点击“新对话”清空当前内容并回到首页，在首页发送消息会开始一个新对话。每次对话都会自动保存，点击历史对话可以在不同对话之间切换并继续之前的话题。界面保持现在的浅色简洁风格。
2. **丰富 Agent 能力**：请为 Agent 接入 DeepSeek 提供的联网搜索、文件和图片、语音输入能力，并完善对话框，让这些能力可以直接使用。
3. **做一个 TODO 应用**：请做一个实际可用的 TODO 应用：可以添加待办、勾选完成和删除待办，刷新页面后数据仍然保留。界面使用浅色简洁风格，并在应用顶栏放一个返回 Agent 对话的入口。
4. **做一个扫雷游戏**：请做一个可以直接在浏览器里玩的扫雷游戏：包含棋盘、地雷、旗子、剩余雷数和重新开始按钮，第一次点击不会踩雷，胜利或失败都有清楚提示。界面简洁美观，并在顶栏放一个返回 Agent 对话的入口。

## Windows 打包

- 产物：`release/live-runtime-win32-x64.zip`（便携版，解压后运行 `live-runtime.exe`）
- 打包后的运行时依赖在 `resources/runtime/node_modules`，`resources/runtime/seed` 和 `dist` 一并带入
- API Key：支持直接在首页界面填写并保存（保存在 `%APPDATA%/live-runtime/workspace/api-key.txt`，下次启动自动读取）；也兼容环境变量 `DEEPSEEK_API_KEY`、exe 同目录 `api-key.txt` 或用户数据目录 `api-key.txt`
- 界面服务只监听 `127.0.0.1:43123`，首次启动自动创建 `%APPDATA%/live-runtime/workspace/runtime.db`

## 当前工作区与存档

- 旧版打地鼠应用数据库：`archive/runtime-whack-a-mole-2026-12-27.db`
- 上一轮真实使用的计数器应用数据库：`archive/runtime-counter-2026-12-27.db`
- 当前 `workspace/runtime.db` 从新 seed 重新初始化：浅色 ChatGPT 风格首页、默认无记忆；首页截图验证过 logo、输入框、4 个预设 prompt 和 Lucide 图标，Electron 端到端测试通过

## 目录

| 路径 | 说明 |
|---|---|
| `src/kernel.ts` | 宿主内核：inspector 全局执行、通用 TS/TSX 转换、TS/TSX 源码快照、SQLite、模块解析 |
| `src/main.ts` | runtime 入口：恢复/加载 seed，执行 `boot()`，再进入 REPL 或 IPC bridge |
| `seed/core.tsx` | 运行时全部核心定义：工具/agent 循环 + Hono Web 运行时 + ChatApp + UnoCSS + 应用注册 |
| `electron/main.cjs` | Electron 主进程：启动 runtime 子进程，加载运行时界面，管理本地应用窗口 |
| `scripts/build-runtime.mjs` | 把 `src/*.ts` 编译为 `dist/*.mjs` |
| `test/smoke.ts` | kernel 冒烟测试：全局定义、TSX 转换与快照保留、回滚、自动保存、跨进程恢复 |
| `test/bridge.ts` | IPC bridge 测试：mock LLM、工具事件、持久化、重启恢复 |
| `test/web.ts` | Web 运行时测试：聊天 UI、预设 prompts、统一 Hono app、客户端 JSX 编译、UnoCSS、应用路由、重启恢复与默认无记忆 |
| `test/electron-smoke.mjs` / `electron-hook.cjs` | Electron 端到端测试 |
| `archive/` | 旧版应用数据库存档 |
| `workspace/runtime.db` | 当前真实使用产生的 SQLite 数据（已忽略） |
