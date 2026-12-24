# /app — agent 交互应用

全部跑在同一个 Node 进程里，和模块加载器共享 `globalThis`。

## 文件

- `server.ts` — `node:http`，**只负责监听和分发**。
  `export async function start(port = 3456): Promise<{ server, url }>`，另有 `stop()` / `isRunning()` / `url()`。
  它不 import routes，而是用 loader 的**稳定命名空间句柄**持有 `/app/routes.ts`：
  `host.loader.import(host.workspace.url('/app/routes.ts'))`。
  所以 `reload('/app/routes.ts')` 之后，下一条请求直接用新导出——**server 不重启、端口不掉**。
- `routes.ts` — 路由表 + 请求处理，导出 `handle(req, res)`。
  - `GET  /`         — 聊天页面（`page.ts`：亮色主题 + 左侧会话栏）
  - `POST /api/chat` — `{"message":"...","chat":"<id>"}` → NDJSON 事件流：
    `chat`（这轮落在哪个会话）/ `chats`（会话列表）/ `assistant` / `tool_call` / `tool_result` / `error`
  - `GET  /api/chats` — `{active, chats: [{id,title,updatedAt,turns,preview}]}`
  - `POST /api/chats` — 新建会话，返回 `{chat, chats}`
  - `POST /api/chats/delete` — `{"id"}`
  - `POST /api/rename` — `{"id","title"}`
  - `GET  /api/history?chat=<id>` — `{active, turns, chats}`（每个 turn 带 `role`/`content`/`steps`）
  - `POST /api/reset` — `{"chat"}` 清空某个会话（缺省为当前会话）
  - `GET /api/health`、`GET /api/stats`（都带 `chats` / `active`）
  - 同一时刻只跑一个 ask，重复请求返回 `409`（页面也会禁用发送按钮）。
- `page.ts` — 聊天页面（`STYLE` / `SCRIPT` / `page()`），左侧栏列出会话，点条目切换，
  `×` 删除，「新会话」新建；刷新后按 `active` 恢复上次会话。
- `chats.ts` — 多会话仓库，存 `state.chats = {order, items, active}`；首次启动会把旧的
  单会话 `state.chat.turns` 迁移成一个会话。每个会话给模型看的上下文单独存在
  `state.conv[<chatId>].messages`，`/api/chat` 用哪条会话就把 `state.messages` 换成它，
  切换会话不会串上下文。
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
| `assistant` | `text` | 左侧气泡，极简 markdown 渲染（围栏代码块 / 行内 code / 粗体 / 标题 / 列表 / 段落） |
| `tool_call` | `name`, `args` | 生成一张**工具卡**（`<details>`）：单行 summary = caret + 工具名胶囊 + 一行摘要 + `running` + 黄点 |
| `tool_result` | `name`, `text` | 填进对应工具卡：summary 换成耗时/状态点，展开后是 arguments / result 两块 `<pre>`（可滚动，长输出不挤扁） |
| `error` | `text` | 红色错误气泡 |

工具卡默认折叠、单行 38px 高；一个 turn 里有多张卡时底部有「展开全部工具调用 (n)」按钮。
工具结果不再以纯文本气泡输出，而是收进卡片里的 `<pre>`（等宽、带边框、最大高度 320px）。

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
