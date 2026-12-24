# live-system

## 启动

```bash
cd /home/rs/live-system
export DEEPSEEK_API_KEY=sk-...
npm run play
```

运行后进入 REPL，可直接输入任务。工作区中若存在 `/app/boot.ts`，同时会启动聊天界面，
终端输出 `chat app: http://127.0.0.1:3456`，在浏览器打开该地址即可使用
（Enter 发送，Shift+Enter 换行）。

其他命令：

```bash
npm run play -- "任务描述"          # 单次执行，不进入 REPL
npm test                          # 加载器冒烟测试，不调用 API
npm run reset:agent               # 用 seed/agent 覆盖 workspace/agent，恢复 agent 源码
```

默认模型为 `deepseek-chat`，可通过 `DEEPSEEK_MODEL=deepseek-reasoner` 切换。
编写代码时注意：相对导入需要带 `.ts` 后缀；不支持 `enum`、`namespace` 和参数属性。

## 简单示范：把页面改成深色模式

在聊天界面或 REPL 中输入：

> 把聊天页面改成深色模式

agent 会修改 `/app/page.ts` 中的 `STYLE` 配色，并调用 `reload('/app/page.ts')`，
刷新浏览器即可生效。改动保存在工作区文件中，如需还原，再次提出要求即可。

同样的方式还可以：

- 在侧边栏增加一个按钮，把当前会话导出为 markdown；
- 把会话历史写入文件，重启后仍然保留；
- 用 marked 在 `/apps/notes` 创建笔记应用，监听 3457 端口。

## 思路

- **所有内容都是普通文件。** 界面是 `/app/page.ts`，对话循环是 `/agent/main.ts`，
  工具是 `/agent/tools.ts`。没有固定的插件，也没有需要单独部署的服务，agent 用同一套
  读写文件和执行代码的工具修改它们。
- **修改后立即生效。** 文件改动后执行 `reload`，下一条消息即使用新代码，无需重启进程。
  新代码有语法错误时会回退到旧版本；仍无法恢复时可用 `npm run reset:agent`。
- **一个进程可运行多个应用。** agent 可以在 `/apps/` 下新增服务，与聊天界面、agent 本身
  处于同一进程，pid 相同。

## 目录

| 路径 | 说明 |
| --- | --- |
| `src/` | 宿主：`main.ts`（REPL 与 LLM 调用）、`loader.ts`（模块加载与热更新）、`fs.ts`（工作区）、`smoke.ts`（冒烟测试） |
| `workspace/agent/` | agent 源码：`main.ts` 对话循环、`prompt.ts` 系统提示、`tools.ts` 五个工具 |
| `workspace/app/` | 聊天界面，端口 3456：`server.ts`、`routes.ts`、`page.ts`、`chats.ts`、`persist.ts` |
| `workspace/apps/markdown-notes/` | agent 创建的第二个应用，端口 3457 |
| `seed/agent/` | agent 源码的初始副本，`npm run reset:agent` 用它覆盖 |

界面细节与 HTTP 接口见 `workspace/app/README.md`。

## 注意

- 同一时间只处理一个任务，重复请求返回 409。
- 修改 agent 自身代码时，当前消息仍使用旧代码，从下一条消息开始生效。
- `npm:` 包首次加载需要联网，偶发失败时重试即可。
- 3457 端口的 notes 应用不会自动启动，重启后需要让 agent 重新拉起；3456 的聊天界面会自动启动。
