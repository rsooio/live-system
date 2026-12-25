# /app — agent 交互应用

一个可以日常使用的本地 agent 聊天界面：左边是会话列表，右边是对话与工具调用，
所有内容跑在同一个 Node 进程里，和单一命名空间的实时定义共享 `globalThis`。

## 快速开始

```bash
# 1) 起服务（默认 3456；被占用会自动顺延到后续空闲端口，实际端口见返回的 url）
npm run play                      # main() 会自动拉起交互应用

# 2) 打开浏览器
open http://127.0.0.1:3456
```

在输入框里提问（Enter 发送，Shift+Enter 换行）。agent 会读/写工作区文件、执行代码，
工具调用以可折叠卡片展示；回答支持 markdown。

常用接口（curl 可直接用）：

```bash
curl -s localhost:3456/api/health
curl -s localhost:3456/api/chats
curl -s -X POST localhost:3456/api/chats -H 'content-type: application/json' -d '{}'
curl -s -X POST localhost:3456/api/chat  -H 'content-type: application/json' \
     -d '{"message":"看看 /app 下有哪些文件","chat":"<会话 id>"}'   # NDJSON 流
```

## 界面

- **侧边栏**：顶部是品牌行（logo + `Agent Chat` + 在线状态点）和整宽的「＋ 新建会话」按钮；
  下面是会话列表，条目标题取首条用户消息、带 turn 数与最后一句预览，悬停出现 `×` 删除，
  正在处理的那条显示黄点；底部一行是 pid 与会话数。
- **主区**：标题栏显示当前会话名与 `v4 · turns n · chats m` 徽标；消息区是对话流；
  底部是组合输入区（composer）：
  - 圆角输入框随内容**自动增高**（44–220px，超过后内部滚动），聚焦时蓝色描边；
  - 发送按钮显示状态：处理中变成「处理中」+ 旋转指示，输入为空时禁用；
  - 输入提示行：`Enter` 发送 / `Shift+Enter` 换行 / `↑` 取回上一条已发消息，右侧是字数
    `n / 8000` 计数（超长变琥珀色并禁止发送）；
  - **输入法友好**：`isComposing` 期间的回车不会误发送；`Esc` 清空当前输入；
  - **草稿**：输入内容按会话记在内存里，切会话不丢，切回来自动恢复；
  - **排队**：agent 处理中仍然可以继续输入，回车把消息排到黄色的「排队」条里
    （带序号，可 `×` 移除），当前这轮结束后自动发下一条；
  - **图片附件**：输入框左边的 `＋` 选文件、`Ctrl/⌘+V` 粘贴截图、或把图片拖进来 →
    上传后缩略图排在输入框上方（右上角 `×` 移除），发送时随消息给模型看（详见下面「图片上传」一节）；
  - 拖进来的**非图片**文件仍是把文件名追加到输入框（方便让 agent 去读那个路径）。
- **工具卡**：`tool_call` 与 `tool_result` 配对成一张 `<details>` 卡片。折叠时是 38px 的单行条
  （`▶` + 工具名胶囊 + 一行摘要 + 耗时/状态 + 状态点），展开后是 arguments / result 两块
  `<pre>`（等宽、带边框、可滚动）。一个 turn 有多张卡时底部有「展开全部工具调用 (n)」。
- **正文**：assistant 文本走极简 markdown（围栏代码块 / 行内 code / 粗体 / 标题 / 列表 / 段落）。
- 刷新页面会按当前会话重放历史（包括每一步工具调用）；切换会话互不串上下文。

## 定义（单一命名空间）

聊天界面、对话循环、工具全部是单一命名空间里的名字 -> 表达式定义，
当前定义与历史存在 SQLite（`workspace/defs.db`），没有单独的文件模块：

- `start(port = 3456)` / `stop()` / `isRunning()` / `url()` — `node:http` 监听与分发；
  每条请求通过 `call('handle', req, res)` 找最新一代的 `handle`，server 不重启、端口不掉。
- `handle(req, res)` — 路由表 + 请求处理（见下方接口表）。
- `page(base)` / `STYLE` / `SCRIPT` — 页面本身（内联 HTML/CSS/JS）；`SCRIPT` 里是会话列表、
  NDJSON 流式渲染、工具卡与工具条。
- `MAX_IMAGE_BYTES` / `sniffImageMime` / `saveImage` / `readImage` / `expandForApi` … — 上传图片落盘/读取与
  紧凑 `image_ref` → `image_url` 数据块。
- `chats` 相关：`store` / `list` / `get` / `create` / `remove` / `touch` / `historyOf` 等 —
  多会话仓库，存 `state.chats = { order, items, active }`；每个会话给模型看的上下文单独存在
  `state.conv[<chatId>].messages`。
- `persist` 相关：`load` / `saveNow` / `markDirty` / `stats` — 读写 `workspace/app/chats.json`。
- `ask` / `getSystemPrompt` / `tools` / `invoke` / `main` — 对话循环、系统提示、工具定义与执行、启动函数。

修改定义用 `define` 工具（`{ defs: { 名字: 表达式 } }`）或 `live.apply(...)`；一批修改原子生效，
宿主会在一个事务里写入 SQLite（当前定义 + 历史 + 更新时间）。不需要写文件再 reload。

定义查看器在 `/defs`，相关 JSON 接口：
- `GET /api/defs/history?name=&limit=` — 给 `name` 返回该定义的历史版本（含 `source`/`updated_at`）；
  不给 `name` 返回最近的 apply/restore 批次（含可用于还原的 `at` 时间戳）。
- `GET /api/defs/snapshot?at=<时间戳>` — 只看某个更新时间点的完整快照，不改变当前定义。
- `POST /api/defs/restore` `{"at": <时间戳>}` — 精确还原整个命名空间到 `updated_at <= at`；
  还原本身作为新批次（`note: restore:<at>`）记录，可再次还原到之后的时间点。

## Base path

应用可以整体挂在某个前缀下（默认无前缀 = 根）。设 `state.basePath = '/agent-chat'`
或环境变量 `APP_BASE_PATH=/agent-chat`：

- `/` 与裸前缀 `/agent-chat` 都 302 到 `/agent-chat/`
- 前缀之外的路径一律 404（响应里带 `base` 提示）
- `handle()` 用 `stripBase()` 剥掉前缀再走原路由表 —— 路由本身不用改
- 页面由 `page(base)` 渲染，注入 `window.__BASE` 与 `var API = window.__BASE`；
  脚本里所有请求都写成 `fetch(API + '/api/...')`，不再硬编码绝对路径

## `/cd` 工作目录

输入框里打 `/cd <目录>` 切换 agent 的工作目录。**cwd 是 per-chat 的** ——
存在 `state.cwdByChat[chatId]`，每个会话各有一份（默认 **$HOME**，`/cd` 不带参数回到它）。
切换会话时页面会重新拉该会话的 cwd，`/cd` 只改当前这条会话的。

`~` 就是 $HOME：

```
/cd ~                -> ~            ($HOME)
/cd ~/x              -> ~/x          ($HOME/x)
/cd /tmp             -> /tmp         （真实绝对路径）
/cd app              -> 相对当前 cwd
```

- `GET /api/cwd?chat=<id>` → `{ok, chatId, cwd, shown, home, root}`（`shown` 是显示串：$HOME→`~`，$HOME 下→`~/x`）
- `POST /api/cd` `{path, chat}` → `{ok, chatId, cwd, shown, from, fromShown}`；空 `path` = 回 $HOME；不存在 404、是文件 400
- `/api/files?chat=` / `/api/dirs?chat=` 也按该会话的 cwd 解析（不传就退回服务端 active 的）
- 之后 `run` 里 `fs.read` / `fs.write` / `fs.delete` / `fs.list` 的**相对路径按 cwd 解析**：
  - **工作区内**（`…/workspace/…`）仍走 host.workspace（路径还是 `/agent/x.ts` 这种相对形式）
  - **工作区外**（`$HOME`、`/tmp` 等）直读 node:fs —— 所以 `/cd ~` 之后确实能读写家目录
  - `fs.cwd` / `fs.home` / `fs.root` 能看到当前位置
- 老版本存的「工作区相对」cwd（`/`、`/app`）会在读取时自动迁移成真实绝对路径
- 页面在配置条左侧**常显** `cwd ~` / `cwd ~/live-system/workspace/app`

## `@` 文件引用（fzf 模糊搜索）

输入框里打 `@` 会在**当前 cwd 下递归**做 fzf 风格的模糊搜索（用 [npm:fzf](https://www.npmjs.com/package/fzf) 的 `extendedMatch`，不自己写打分）：

| 输入 | 含义 |
|---|---|
| `@rtes` | 模糊匹配（能命中 `app/routes.ts`） |
| `@ap/rtes` | 连相对路径一起匹配 |
| `@'routes` | `'` 精确子串 |
| `@^agent` | `^` 前缀 |
| `@.ts$` | `$` 后缀 |
| `@!ts` | `!` 排除 |

- 打 `@` 不带词 / 以 `/` 结尾 → 还是**列目录**（`..` 在，可一层层走）
- 目录部分不存在（如 `@ap/rtes`）→ 退回 cwd，整串当搜索词、匹配相对路径
- 候选来自 `GET /api/files?q=`（递归深度 ≤5、≤3000 个候选，跳过 `node_modules` / `.git` 等）
- 选中后写进输入框的是**显示路径**（相对 / `~` / 绝对，跟着你输入的形式走），
  `title` 上是完整绝对路径
- 前端 `refreshAtMenu` 有 110ms 防抖（`$HOME` 这种大目录搜一次 ~300ms）

> **`/cd`（`GET /api/dirs`）不做模糊搜索** —— 它还是 ls 语义：目录存在就列它，
> 不存在就退到父目录做**名字前缀过滤**（`/cd ap` → `app`、`apps`）。

## 图片上传（视觉对话）

输入区可以**贴图**：点输入框左边的 `＋` 选文件、`Ctrl/⌘+V` 粘贴截图、或把图片拖进来。
上传后的缩略图排在输入框上方（每张右上角 `×` 可移除），发送时随消息一起给模型 ——
模型（`deepseek-flash`）真的能看见图片内容。只发图片不打字也可以。

- **上传**：`POST /api/upload?name=x.png`，body 是图片原始字节（前端直接 `body: file`）。
  格式一律**按内容**（魔数）判断，不信文件名/声明的 content-type；支持 JPEG / PNG / GIF / WebP，
  单张 ≤ 32 MiB、一轮 ≤ 8 张。
- **落盘**：`$HOME/.agent-chat/uploads/<id>`（`id = u<base36 时间><随机>.<ext>`，自带扩展名，
  所以不需要额外的元数据表）。`GET /api/upload/<id>` 原样读回来，页面 `<img src>` 用它；
  `id` 只允许 `[A-Za-z0-9._-]`，路径穿越直接 404。
- **历史**：user turn 多一个 `images: [{id,name,mime,size}]` 字段（`/api/history` 原样带出），
  页面重放时显示缩略图 + 点开看原图。
- **给模型的是紧凑引用**：`state.messages` / `chats.json` 里存 `{type:'image_ref', id}`，
  每次调模型前由 `/agent/images.ts` 的 `expandForApi()` 换成
  `{type:'image_url', image_url:{url:'data:<mime>;base64,…'}}` ——
  所以落盘的上下文不会被 base64 撑爆，而多轮追问还能再看那张图（现读现编码，带内存缓存）。
- 用户消息末尾还会附一句「附件图片已存到本地：name -> /path」，agent 需要时能用 `run` 里的
  `fs` 去处理这些文件。
- **agent 也能主动看图**：新增工具 `view_image(path)`（JPEG/PNG/GIF/WebP，≤32 MiB）——
  图片本体作为 tool 消息的内容块附上（`chats.json` 里同样只留 `image_ref`）。
  图片按 token 计费（每张上限约 1024 token），系统提示里写了「不看就别看」。
- 拖进来的**非图片**文件还是老行为：把文件名填进输入框（方便让 agent 去读那个路径）。

## HTTP 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/` | 聊天页面 |
| POST | `/api/chat` | `{"message","chat","images":["<上传 id>"…]}` → NDJSON 事件流（见下节） |
| POST | `/api/upload?name=x.png` | 上传图片：body 就是图片原始字节 → `{ok, image:{id,name,mime,size}}` |
| GET | `/api/upload/<id>` | 取回图片（页面 `<img src>`，长缓存） |
| GET | `/api/chats` | `{active, chats: [{id,title,updatedAt,turns,preview}], busy, busyChat}` |
| POST | `/api/chats` | 新建会话，返回 `{chat, active, chats}` |
| POST | `/api/chats/delete` | `{"id"}` |
| POST | `/api/rename` | `{"id","title"}` |
| GET | `/api/history?chat=<id>` | `{active, turns, chats}`，每个 turn 带 `role`/`content`/`steps` |
| POST | `/api/reset` | `{"chat"}` 清空某个会话（缺省为当前会话） |
| GET | `/api/health` | `{ok, pid, port, serverStartedAt, busy, busyChat, mainAskType, turns, chats, active, routesLoadedAt}` |
| GET | `/api/stats` | `{messages, turns, chats, busy, pid}` |

同一时刻只跑一个 ask，重复请求返回 `409`（页面也会禁用发送按钮）。
当前会话正在处理时不允许删除它，同样返回 `409`。

## 事件流契约

`POST /api/chat` 每行一个 JSON 事件，页面按 `ev.type` 分支渲染：

| type | 字段 | 页面行为 |
|---|---|---|
| `chat` | `chat` | 这轮落在哪个会话（新会话时用于同步 id） |
| `chats` | `chats` | 会话列表变更，刷新侧边栏 |
| `assistant` | `text` | 左侧气泡，极简 markdown 渲染 |
| `tool_call` | `name`, `args` | 生成一张工具卡（`<details>`），状态 `running` |
| `tool_result` | `name`, `text` | 填进对应的工具卡，换成耗时/状态点，展开看 arguments / result |
| `error` | `text` | 红色错误气泡 |

`/api/history` 返回的每个 turn 带 `steps`（同样的这些事件），所以刷新页面能把上一轮
（含工具调用）完整重放出来。工具结果只进卡片里的 `<pre>`，不会作为正文气泡输出。

## 启动 / 热更新

```js
// 命名空间里的 main() 启动 server
await call('main');

// 合并修改并应用（原子重建整个命名空间；失败整批回滚）
await live.apply({ page: '() => "<html>new page</html>"' });
```

server 分发走 `call('handle', ...)`，所以重定义 `handle` / `page` / `ask` 等后，
下一条请求或下一条用户消息立即生效，server 不重启、端口不掉。

## 注意

- 所有名字共享同一个命名空间，新增定义前先用 `list_defs` 查重；`state` / `host` / `live` / `call` 是保留名。
- 定义（变量）每次 apply 都会重新求值；跨 apply 保留的状态放 `state`。
- 嵌在模板字符串里的页面脚本，`\n` 必须写成 `\\n`（NDJSON 按行切分依赖它）。
- 不要在 `run()` 里通过 HTTP 调用 `/api/chat` 或 `/api/reset`（会重入 / 清空当前上下文）。
