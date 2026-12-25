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
npm test                          # 命名空间 + 定义快照冒烟测试，不调用 API
npm run reset:defs                # 用 seed/defs.json 覆盖 workspace/defs.json，恢复初始定义
```

默认模型为 `deepseek-chat`，可通过 `DEEPSEEK_MODEL=deepseek-reasoner` 切换。
定义里的表达式是 JS/TS 表达式（类型注解会被擦除；不支持 `enum`、`namespace` 和参数属性），
需要 Node 模块时用 `await import("node:...")`。

## 简单示范：把页面改成深色模式

在聊天界面或 REPL 中输入：

> 把聊天页面改成深色模式

agent 会调用 `define` 工具重定义命名空间里的 `STYLE` 表达式，刷新浏览器即可生效。
所有定义会自动保存到 `workspace/defs.json`（重启后恢复），如需还原，再次提出要求即可。

同样的方式还可以：

- 在侧边栏增加一个按钮，把当前会话导出为 markdown；
- 把会话历史写入文件，重启后仍然保留；
- 新增笔记应用的函数定义并让它监听其他端口。

## 思路

- **单一命名空间，每个函数/变量单独一条定义。** 每个定义就是「名字 + 表达式」，
  全部保存在 `workspace/defs.json` 里；没有文件模块，也没有 import/export 和 reload。
  界面、对话循环、工具、HTTP 路由都在同一个命名空间里。
- **合并修改并原子应用。** `define({ defs: { 名字: 表达式, ... } })` 会把这些定义合并后
  整体重建并求值：全部成功才一次性生效，任何一个失败整批不生效（旧定义保持可用）。
  当前这一轮正在执行的旧代码不会被中途替换，从下一条用户消息起用新定义。
- **函数互相引用无需重载。** 所有名字处在同一个词法作用域里，任意定义变化后整体重建，
  其他函数自动指向新定义。长生命周期回调（如 HTTP server 路由）通过 `call('名字', ...)`
  动态分发，server 不重启、端口不掉。
- **跨 apply 的状态放 `state`。** 定义（变量）每次 apply 都会重新求值；需要保留的运行时
  状态放在 `state`（`globalThis.state`）里。

## 目录

| 路径 | 说明 |
| --- | --- |
| `src/` | 宿主：`main.ts`（REPL、LLM 调用、定义快照持久化）、`live.ts`（单命名空间定义表）、`fs.ts`（文件系统）、`live-smoke.ts` / `system-smoke.ts`（冒烟测试） |
| `workspace/defs.json` | 当前全部定义（名字 -> 表达式）的快照，每次 define/apply 自动更新 |
| `seed/defs.json` | 初始定义副本，`npm run reset:defs` 用它覆盖 |
| `workspace/app/chats.json` | 会话历史数据（由 `persist` 相关定义读写） |
| `workspace/app/README.md` | 聊天界面的界面细节与 HTTP 接口 |

## 注意

- 同一时间只处理一个任务，重复请求返回 409。
- 修改 agent 自身定义时，当前消息仍使用旧代码，从下一条消息开始生效。
- 保留定义名（helper）：`state`、`host`、`live`、`call`，不能拿来定义函数/变量。
- 3456 的聊天界面由 `main()` 自动启动；被占用时会顺延端口。
