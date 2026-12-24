# /app — agent 交互应用

全部跑在同一个 Node 进程里，和模块加载器共享 `globalThis`。

## 文件

- `server.ts` — `node:http`，**只负责监听和分发**。
  `export async function start(port = 3456): Promise<{ server, url }>`，另有 `stop()` / `isRunning()` / `url()`。
  它不 import routes，而是用 loader 的**稳定命名空间句柄**持有 `/app/routes.ts`：
  `host.loader.import(host.workspace.url('/app/routes.ts'))`。
  所以 `reload('/app/routes.ts')` 之后，下一条请求直接用新导出——**server 不重启、端口不掉**。
- `routes.ts` — 路由表 + 请求处理，导出 `handle(req, res)`。
  - `GET  /`         — 聊天页面（单文件内联 HTML/CSS/JS）
  - `POST /api/chat` — `{"message":"..."}` → NDJSON 事件流：`assistant` / `tool_call` / `tool_result` / `error`
  - `GET  /api/history` — `{turns: ChatTurn[]}`（每个 turn 带 `role`/`content`/`steps`，页面直接重放）
  - `POST /api/reset`、`GET /api/health`
  - 同一时刻只跑一个 ask，重复请求返回 `409`（页面也会禁用发送按钮）。
- `agent.ts` — 对话后端，**`/api/chat` 真正调用的模块**。
  `ask(input, { onEvent })` 逐步把 `assistant` / `tool_call` / `tool_result` / `error` 事件推给
  `onEvent`（routes 直接把这些事件写进 NDJSON），并返回一个 `ChatTurn`：
  `{ role:'assistant', content, ts, steps }`。历史存在 `state.chat`（`messages` + `turns`），
  另有 `history()` / `reset()`。工具来自 `/agent/tools.ts`（`tools` / `invoke`）。
- `boot.ts` — 薄封装：`ensure()` 返回 `{server, url, port, restarted}`。

## 事件流契约

`POST /api/chat` 每行一个 JSON 事件，页面按 `ev.type` 分支渲染：

| type | 字段 | 页面行为 |
|---|---|---|
| `assistant` | `text` | 左侧气泡 |
| `tool_call` | `name`, `args` | `-> name args(前 300 字)` |
| `tool_result` | `name`, `text` | `<- text(前 500 字)` |
| `error` | `text` | 红色错误气泡 |

`/api/history` 返回的每个 turn 带 `steps`（同样的四种事件），所以刷新页面能把上一轮
（含工具调用）完整重放出来。

## 启动

```js
const { server, url } = await (await load('/app/server.ts')).start(3456);
await reload('/app/routes.ts');   // 换路由，不用重启
await reload('/app/agent.ts');    // 换对话循环，不用重启
```

**端口**：默认 3456。若被占用，`start()` 会自动顺延到后续空闲端口（实际端口见返回的 `url`）。
当前实例：`http://127.0.0.1:3456`。

## 注意

- 相对导入要带扩展名，且用 `./routes.ts` / `../agent/tools.ts`，不要写 `/app/x.ts`（裸 `/` 会被当成宿主绝对路径，ENOENT）。
- `reload(x)` 只重建 x 及其**依赖者**，不会向下重建 x 导入的模块。
- 嵌在模板字符串里的页面脚本，`\n` 必须写成 `\\n`（NDJSON 按行切分依赖它）。
