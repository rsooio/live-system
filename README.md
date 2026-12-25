# live-system

## 启动

```bash
cd /home/rs/live-system
export DEEPSEEK_API_KEY=sk-...
npm run play
```

运行后进入 REPL，可直接输入任务。启动函数 `main()` 会同时拉起聊天界面（默认端口 3456，
被占用会自动顺延），终端输出 `chat app: http://127.0.0.1:...`，在浏览器打开该地址即可使用
（Enter 发送，Shift+Enter 换行）。

其他命令：

```bash
npm run play -- "任务描述"          # 单次执行，不进入 REPL
npm test                          # 命名空间 + 单文件 diff 应用 + 历史/还原冒烟测试，不调用 API
npm run reset:defs                # 删除 workspace/defs.ts 与 workspace/defs.db；下次启动用 seed/defs.ts 重建
```

默认模型为 `deepseek-chat`，可通过 `DEEPSEEK_MODEL=deepseek-reasoner` 切换。
定义里的表达式是 JS/TS 表达式（类型注解会被擦除；不支持 `enum`、`namespace` 和参数属性），
需要 Node 模块时用 `await import("node:...")`。

## 简单示范：把页面改成深色模式

在聊天界面或 REPL 中输入：

> 把聊天页面改成深色模式

agent 会用文件工具（`search_file` / `read_file` / `edit_file`）修改 `workspace/defs.ts` 里的 `STYLE` 定义，刷新浏览器即可生效。
当前定义保存在单文件 `workspace/defs.ts`，历次修改按批次记在 SQLite（`workspace/defs.db`）；可按更新时间精确还原，如需还原直接提出要求即可。

同样的方式还可以：

- 在侧边栏增加一个按钮，把当前会话导出为 markdown；
- 把会话历史写入文件，重启后仍然保留；
- 新增笔记应用的函数定义并让它监听其他端口。

## 思路

- **单一命名空间，单文件保存当前定义。** `workspace/defs.ts` 是唯一源文件，每个定义是
  一个 `// @def <名字>` 块加一条顶层 `const/let/var/function/class` 声明。
  没有文件模块，也没有 import/export 和 reload。界面、对话循环、工具、HTTP 路由都在同一个命名空间里。
- **直接编辑文件，自动 diff 变更的顶层变量。** 保存 `workspace/defs.ts` 后，宿主解析出
  `名字 -> 表达式`，与当前命名空间比较，只重新求值变更/新增的名字（删除的名字移除）。
  已有名字变化时在同一个持久词法作用域里重新赋值：未变函数的闭包不重建，直接看到新绑定，
  顶层可变变量的值也保留；新增/删除名字才会重建整个作用域并重新执行全部定义。
  解析或求值失败时旧定义保持不变。agent 通过 `read_file` / `search_file` / `edit_file` / `append_file` 直接编辑该文件；
  `edit_file` / `append_file` 写入 `defs.ts` 后会立即校验，失败回滚并返回错误。
  通过 `live.apply` / `live.restoreTo` 修改时也会同步回写该文件（整份重写，会丢失手写注释）。
- **定义历史与精确还原。** 历史账本仍在 SQLite（`workspace/defs.db`），只有一张 append-only 的 `defs` 版本表：
  `(id, batch_id, name, source, updated_at, ord, note)`；一次 `define/apply` 追加一行一个变更
  （`source = NULL` 是删除标记），同一批共享递增的 `batch_id` 和单调的 `updated_at`。
  `workspace/defs.ts` 不存在时，会用每个名字取最大 `batch_id` 的行（再过滤删除标记）生成初始文件；批次列表直接按 `batch_id` 分组派生。
  在 `run` 里用 `live.history()` / `live.batches()` 或 `GET /api/defs/history` 查看历史/批次，
  用 `live.restoreTo(at)` 或 `POST /api/defs/restore` 精确还原到 `updated_at <= at` 的完整快照；还原本身也记成新批次。
- **合并修改并原子应用。** 文件编辑或 `live.apply({ 名字: 表达式, ... })` 都会把变更
  合并后应用：全部成功才一次性生效，任何一个失败整批不生效（部分更新已赋值项会回滚）。
  正在执行的函数体不会被中途替换；已有名字局部重定义会立即影响同一作用域里的后续调用。
- **函数互相引用无需重载。** 所有名字处在同一个持久词法作用域里：已有名字重定义时
  只改绑定槽，其他函数的旧闭包自动看到新值；新增/删除名字时重建作用域。
  长生命周期回调（如 HTTP server 路由）通过 `call('名字', ...)` 动态分发，server 不重启、端口不掉。
- **跨重建的状态放 `state`。** 新增/删除名字或 restore 会重建作用域并重新求值全部定义
  （顶层变量重置）；需要保留的运行时状态放在 `state`（`globalThis.state`）里。

## 目录

| 路径 | 说明 |
| --- | --- |
| `src/` | 宿主：`main.ts`（REPL、LLM 调用、文件监听 sync）、`file-defs.ts`（单文件解析/格式化/监听）、`store.ts`（SQLite 历史/批次/快照）、`live.ts`（单命名空间定义表）、`fs.ts`（文件系统）、`live-smoke.ts` / `file-smoke.ts` / `system-smoke.ts`（冒烟测试） |
| `workspace/defs.ts` | 当前定义的单文件源（顶层声明 + `// @def 名字` 标记），自动生成/更新、已忽略 |
| `workspace/defs.db` | SQLite 历史账本：单表 append-only `defs`（版本历史 + `batch_id` / `updated_at` / `ord`），自动生成、已忽略 |
| `seed/defs.ts` | 初始定义副本（与 `workspace/defs.ts` 同格式）；数据库与文件都为空时自动导入，`npm run reset:defs` 后下次启动也用它重建 |
| `workspace/app/chats.json` | 会话历史数据（由 `persist` 相关定义读写） |
| `workspace/app/README.md` | 聊天界面的界面细节与 HTTP 接口 |

## 注意

- 同一时间只处理一个任务，重复请求返回 409。
- 修改 agent 自身定义（文件工具或保存 `workspace/defs.ts`）时，正在执行的函数体不会被中途替换；已有名字的新定义在当前消息后续调用中立即生效，新增/删除名字后旧闭包仍指向旧一代。
- agent 可用工具：`run`、`read_file`、`search_file`、`edit_file`、`append_file`、`web_search`、`web_fetch`、`view_image`。
- 直接编辑 `workspace/defs.ts` 时保留每个块前的 `// @def <名字>` 标记，块内只放一条顶层声明；写坏文件不会影响当前运行的定义。
- 保留定义名（helper）：`state`、`host`、`live`、`call`，不能拿来定义函数/变量。
- 3456 的聊天界面由 `main()` 自动启动；被占用时会顺延端口。
