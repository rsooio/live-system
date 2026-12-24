# live-system

一个单进程运行时实验：宿主只提供文件系统、模块加载器（支持 `.ts` 与 `npm:` 包）和 LLM 调用；agent 的实现、agent 交互应用、以及 agent 构建出来的新应用全部通过同一个 `ModuleLoader` 跑在同一个进程里，共享 `globalThis`。

## 运行

```bash
export DEEPSEEK_API_KEY=sk-...
npm run play                          # REPL；若 /app/boot.ts 存在会自动拉起交互应用 (3456)
npm run play -- "你的任务描述"          # 单次执行
npm test                              # 不调 API 的加载器冒烟测试
npm run reset:agent                   # 用 seed/agent 恢复 workspace/agent
```

默认模型 `deepseek-chat`，可用 `DEEPSEEK_MODEL=deepseek-reasoner`。Node 26 原生跑 `.ts`；工作区 `.ts` 模块在加载时用 `node:module` 的 `stripTypeScriptTypes(..., { mode: 'strip' })` 擦除类型，支持可擦除语法（注解、interface、type、泛型、as；不支持 enum/namespace/参数属性），相对导入写 `.ts` 后缀。

## 当前结构（全部在工作区，跨进程持久化）

| 路径 | 作用 |
| --- | --- |
| `src/main.ts` | 宿主内核：Workspace、ModuleLoader、`host.llm.complete`、REPL；存在 `/app/boot.ts` 时自动启动交互应用 |
| `src/loader.ts` | `import()` 返回稳定 Proxy 句柄；`reload()` 重建模块及依赖者、失败回滚；`.ts` 擦类型；`npm:`/`node:`/相对导入 |
| `src/fs.ts` | `Workspace`：磁盘 `workspace/`，`/foo.ts` ↔ `file://` URL |
| `workspace/agent/` | agent 自身源码（也是可编辑模块）：`main.ts`（对话循环，导出 `ask`）、`prompt.ts`（系统提示）、`tools.ts`（工具 schema 与 `invoke`） |
| `workspace/app/` | agent 交互应用：`server.ts`（`start`，通过 loader 稳定句柄持有 routes）、`routes.ts`（页面 + 聊天 API + 静态/流式响应）、`boot.ts`（`ensure`）、`agent.ts` |
| `workspace/apps/markdown-notes/` | 通过交互应用前端（`POST /api/chat`）构建的新应用：`index.ts`（`ensure`）、`routes.ts`、`store.ts`、`page.ts`、`data.json` |

全局：`globalThis.state`（`messages` 给模型看，`chat.turns` 给界面重放，`chatApp`/`notesApp` 存服务对象）、`globalThis.host = { workspace, loader, llm }`。

## 交互应用（`workspace/app/`，3456）

- `GET /`：单文件聊天 UI（消息流、输入框、工具调用日志、新会话按钮、v2 徽标）
- `POST /api/chat {message}`：`application/x-ndjson` 事件流（`tool_call` / `tool_result` / `assistant` / `error`），调用 `/agent/main.ts` 的 `ask(message, { onEvent })`
- `GET /api/history`、`POST /api/reset`（ask 忙碌时 409）、`GET /api/health`、`GET /api/stats`
- 路由通过 server 里缓存的 loader 稳定句柄调用，`reload('/app/routes.ts')` 后不重启即时生效；`reload('/agent/...')` 后 agent 行为从下轮生效。

## 已验证的交互流程

1. **构建 agent 交互应用**：通过 REPL 让 agent 写成 `/app`（`server.ts` + `routes.ts` + 内联 UI），启动在 3456，`state.chatApp = { server, url }`。
2. **通过应用修改其自身**：从外部 `POST http://127.0.0.1:3456/api/chat` 发消息，agent 在自身 `ask` 运行中：
   - 改 `/agent/prompt.ts` 追加规则“最终回复最后一行写 `[self-evolved]`”，`reload`（级联重建 `main.ts`）；
   - 改 `/app/routes.ts` 增加 `GET /api/stats` 和页面 v2 徽标，`reload`；
   - 3456 端口、`state.chatApp`、pid、`serverStartedAt` 不变；下一轮聊天回复带上了 `[self-evolved]`，页面出现 `id="badge"`。
3. **通过应用前端交互构建新应用**：再次 `POST /api/chat`，agent 在 `/apps/markdown-notes` 下用 `npm:marked@12.0.2` 构建 Markdown 笔记应用并启动在 3457（同进程 pid），写入 `/apps/markdown-notes/data.json`。外部 `curl` 验证页面和渲染（`# Hello **world**` → `<h1>Hello <strong>world</strong></h1>`）、增删笔记、数据落盘。

## 注意 / 限制

- 单线程同进程：`/agent/main.ts` 的 `ask` 有重入保护（`state.asking` 忙时抛错），`/api/chat` 有 busy 409 队列；不要在 agent 的 `run` 里调用 `/api/chat` 或 `/api/reset`（会撞上 busy 或清空对话上下文导致 400）。
- 修改自身代码后只在下一轮生效；`reload` 失败回滚旧模块图；改坏且能加载时需人工修或 `npm run reset:agent`。
- `state` 仅在进程内存活；`workspace/` 文件（含 agent 源码、应用、`data.json`）持久化。
- 3457 的 notes 应用不会自动重启，重启进程后在聊天里让 agent `load('/apps/markdown-notes/index.ts')` 并 `ensure(3457)` 即可（3456 交互应用会自动拉起）。
- `npm:` 依赖首次加载依赖网络访问 jspm CDN，偶尔 `fetch failed` 重试即可；带复杂裸依赖的包未必能解析。
