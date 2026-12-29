# live-system

一个极简的 live agent runtime，桌面宿主使用 **NW.js**：

- 唯一作用域是主进程的 `globalThis`
- 顶层 `var` / `function` 声明直接成为全局定义，可随时重定义
- agent 只用三个工具：`eval`、`search`、`read`
- 工具实现、agent 循环、界面组件本身也是全局定义
- 主进程(Node 上下文)拥有全部状态和 React 组件；后台页唯一的 React root 用 portal 渲染所有窗口
- 所有窗口共享同一份状态和组件，不需要 HTTP、端口或 IPC
- React 组件就是普通顶层函数；重定义同名组件由 React Refresh 热替换
- 代码定义和 `state` 自动保存到 SQLite

## 运行

```bash
cd /home/rs/live-system
npm install
npm start            # 构建 runtime 并启动 NW.js 应用
```

环境变量：

- `DEEPSEEK_API_KEY`：DeepSeek API Key（也可以首次在首页面板填写，保存到数据目录 `api-key.txt`）
- `DEEPSEEK_MODEL`：默认 `deepseek-chat`
- `DEEPSEEK_ENDPOINT`：默认 DeepSeek completions 接口
- `LIVE_DATA_DIR`：数据目录（默认 `workspace/`，数据库为其中的 `runtime.db`）
- `NW_HIDE=1`：隐藏窗口启动（测试用）

### 命令行 REPL

```bash
npm run play
```

不打开窗口，只在终端里用 agent（调试 kernel/工具用）。

### 测试

```bash
npm test
```

包含：

- `test/smoke.ts`：kernel 冒烟测试（全局定义、快照、回滚、自动保存、恢复）
- `test/vm.ts`：不使用 inspector 的 vm 求值后端测试
- `test/nw.mjs`：NW.js 端到端测试（首页、预设 prompt、API Key 面板、聊天、agent 创建应用、`live://` 链接打开应用窗口、多窗口共享状态、React Refresh 热更新、重启持久化与默认无记忆）

Linux 下 NW 测试通过 `xvfb-run` 无头运行；需要 `xvfb-run`。

## 架构

```text
Kernel（src/kernel.ts，框架无关）
├── 创建 state（挂到 globalThis.state）
├── 单作用域求值：evaluator: 'vm'（node:vm + TS AST 重写），不依赖 node:inspector
├── 通用 TS/TSX 编译：typescript.transpileModule，JSX -> jsx / Fragment 工厂
├── 快照保留完整 TS/TSX 原始源码，SQLite 持久化
└── 自动捕获全局定义并保存 image

NW.js 主进程（src/nw-main.js，Node 上下文）
├── 加载 seed/core.tsx（第一份定义）
├── React / React Refresh / React hooks / UnoCSS / Lucide 图标
├── 共享状态与响应式：state + useLive() + updateLive()
├── 唯一 React root（src/host.tsx）挂在后台页隐藏 DOM
├── 窗口管理：nw.Window.open('src/window.html') 后登记为 portal 目标
└── 窗口页面（src/window.html）只是 <div id="root"></div> 静态壳，不加载 react-dom

globalThis（唯一持久作用域）
├── state                     ← 共享实时状态 + 唯一持久数据根
├── React 组件 / hooks / jsx  ✓
├── useLive / updateLive      ← 所有窗口同步
├── defineApp / openApp       ← 应用注册与窗口
├── openAgentWindow           ← 打开/聚焦对话窗口
├── tools / evalTool / searchTool / readTool
└── complete / invoke / ask / ChatApp / main
```

### 为什么不需要 HTTP / IPC

agent 定义的 React 组件和普通运行时函数都在同一个 Node 上下文里。后台页中挂载唯一的 React root，每个窗口只是该 root 的一个 `createPortal` 目标，渲染的是 globalThis 里的组件对象；窗口页面不需要 Node `require` 或自己的 ReactDOM。组件闭包直接读取和修改运行时 `globalThis` / `state`，所以：

- 不需要为应用写后端 API、路由、fetch 或客户端脚本
- 不需要端口和跨进程同步
- 所有窗口天然共享同一个 `state`
- agent 可以直接从 eval 里打开应用窗口并操作真实 DOM 做验证

### 集中式状态管理

运行时的 `liveStore` 是唯一状态中心，React 组件只订阅和渲染，不持有业务状态：

- `liveStore.state`：持久状态（kernel 自动写入 SQLite，重启恢复）
- `liveStore.session`：进程内临时状态（默认无记忆的对话 items/messages、输入、busy 等）
- `liveStore.dispatch('模块/动作', ({ state, session }, payload) => {...})`：具名动作，执行后通知所有窗口
- `liveStore.update(mutator)` / `liveStore.updateSession(mutator)` / `updateLive` / `updateSession`：简写入口
- `useStore(selector?)`、`useLive()`、`useSession()`：React 订阅 hooks
- `liveStore.log()` / `inspect()` / `stats()`：查看动作历史、状态和订阅情况，方便调试
- ChatApp 本身是纯渲染组件，发送消息、流式更新、输入、busy、API Key 面板等逻辑都在运行时 action 函数里；组件重挂载、重定义或热更新时状态不会丢失，动作函数也可以单独热替换

应用示例：

```tsx
function CounterView() {
  const live = useLive();
  const count = Number(live.count || 0);
  return (
    <div class="flex min-h-screen items-center justify-center bg-neutral-50">
      <button class="rounded-xl bg-slate-900 px-6 py-3 text-white" onClick={() => updateLive(() => { live.count = count + 1; })}>
        {count}
      </button>
    </div>
  );
}

var counterApp = defineApp({ name: 'counter', title: '计数器', component: CounterView });
```

- `openApp('counter')` 打开应用窗口；`openAgentWindow()` 打开或聚焦对话窗口
- `appUrl('counter')` 返回 `live://apps/counter`；聊天回复里的 `live://` 链接点击后直接打开应用窗口
- 应用顶栏常用 `onClick={() => openAgentWindow()}` 做「返回 Agent 对话」
- 样式直接用 UnoCSS wind 原子类；图标使用 Lucide：`i-lucide-*`，不用 emoji

### 默认无记忆

对话消息默认只存在当前进程内存（`sessionMessages()` / `globalThis.__liveSession`），关闭应用后清空；应用定义、`state` 和快照仍然持久化。首页预设选项「添加多对话功能」会要求 agent 把对话保存进 `state` 并修改 `ChatApp` / `ask` / `historyList`。

### JSX / React 适配

- 内核把 TSX 转成经典 `jsx(Fragment)` 工厂调用
- seed 定义 `jsx` 适配器：把 `class` 转成 `className`、`for` 转成 `htmlFor` 等，再调用 `React.createElement`
- 全局注入 React hooks：`useState`、`useEffect`、`useRef`、`useMemo`、`useCallback`、`useReducer`、`useContext`、`useLayoutEffect`、`useId`、`useSyncExternalStore`
- React 组件与普通函数一致：顶层函数/变量直接定义在 globalThis；每次 eval/回滚后按定义名注册到 `react-refresh/runtime` 并执行 `performReactRefresh()`。hooks 结构不变时只更新实现并保留组件内部 state；从 TSX 源码提取 hook 签名，hooks 结构变化时自动重新挂载
- 输入控件使用 `value` + `onChange`；需要 DOM 时用 React ref，不要直接访问浏览器 `window`/`document`

### Kernel 的 vm 求值后端

NW.js 主进程里 `node:inspector` 的 `Runtime.evaluate` 不会返回；kernel 使用 `evaluator: 'vm'`：

- 代码包进 `(async () => { ... })()` 执行，原生支持顶层 `await`
- TypeScript AST 把顶层 `var` / `function` 改为全局赋值，保持单作用域、全局更新和闭包可见性
- 最后一个表达式作为返回值
- 禁止顶层 `return` 和顶层 `import/export`
- 模块加载基于 `require`（`node:` 内置模块、本地文件、JSON、npm 包）
- 代码编译统一使用 `typescript.transpileModule`

`evaluator: 'inspector'` 仍保留给普通 Node CLI 环境。

### 运行时依赖

- 生产依赖：`react`、`react-dom`、`react-refresh`、`@unocss/core`、`@unocss/preset-wind3`、`@unocss/preset-icons`、`@iconify-json/lucide`、`typescript`
- 构建时用 `esbuild` 把 UnoCSS / 图标 / React Refresh 运行时打成 `dist/runtime-deps.cjs`，避免 NW.js 主进程加载 ESM 包时的 `import.meta.url` 崩溃问题；`src/host.tsx` 单独打包为 `dist/host.cjs`（react/react-dom external，与 seed 共享同一实例）
- NW.js 运行时在 `devDependencies`（开发/测试用）

### 持久化

`workspace/runtime.db`（或 `LIVE_DATA_DIR`）：

- `meta`：`current_revision` / `working_source`
- `snapshots`：完整 TS/TSX 源码快照（保留类型注解和注释）
- `runtime_state`：独立编码的 `state`

每次 eval 更新 working，不产生历史快照；`ask` 回合结束自动生成快照（仅源码变化时），也可用 `snapshot(note?)` 手动打点；`rollbackApp(revision?)` 只回滚应用源码，不改 `state`。

## 首页预设 Prompt

1. **添加多对话功能**：请为当前对话界面添加多对话功能：每次打开应用先显示首页，首页列出历史对话；点击“新对话”清空当前内容并回到首页，在首页发送消息会开始一个新对话。每次对话都会自动保存，点击历史对话可以在不同对话之间切换并继续之前的话题。界面保持现在的浅色简洁风格。
2. **丰富 Agent 能力**：请为 Agent 接入 DeepSeek 提供的联网搜索、文件和图片、语音输入能力，并完善对话框，让这些能力可以直接使用。
3. **做一个 TODO 应用**：请做一个实际可用的 TODO 应用：可以添加待办、勾选完成和删除待办，关闭再打开后数据仍然保留。界面使用浅色简洁风格，并在应用顶栏放一个返回 Agent 对话的入口。
4. **做一个扫雷游戏**：请做一个可以直接玩的扫雷游戏：包含棋盘、地雷、旗子、剩余雷数和重新开始按钮，第一次点击不会踩雷，胜利或失败都有清楚提示。界面简洁美观，并在顶栏放一个返回 Agent 对话的入口。

## 目录

| 路径 | 说明 |
|---|---|
| `src/kernel.ts` | 宿主内核：全局执行、TSX 转换、源码快照、SQLite、vm/inspector 求值 |
| `src/nw-main.js` | NW.js 主进程入口：加载 kernel/seed，注入 React Refresh，挂载 host，启动窗口 |
| `src/host.tsx` | 唯一的 React root：后台页隐藏 DOM 挂载，管理窗口 portal、错误边界 |
| `src/window.html` | 窗口静态页面壳，仅作为 portal 容器 |
| `src/main.ts` | 命令行 REPL 入口 |
| `seed/core.tsx` | 全部运行时定义：agent 工具/循环、共享状态、React 适配、React Refresh 注册、UnoCSS、窗口管理、ChatApp、预设 prompts |
| `scripts/build-runtime.mjs` | 编译 kernel/main/host，并把运行时依赖打包为 `dist/runtime-deps.cjs` |
| `scripts/cdp.mjs` | 测试/调试用的最小 CDP 客户端 |
| `test/smoke.ts` | kernel 持久化/回滚/恢复测试 |
| `test/vm.ts` | vm 求值后端测试 |
| `test/nw.mjs` | NW.js 端到端测试 |
| `workspace/runtime.db` | 本地持久化数据库（已忽略） |
| `archive/` | 历史版本数据库存档（已忽略） |
