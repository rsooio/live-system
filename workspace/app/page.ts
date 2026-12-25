/**
 * /app/page.ts — 聊天页面（单文件内联 HTML/CSS/JS，亮色主题 + 侧边栏多会话）。
 *
 * 导出：page() -> string  （另有 STYLE / SCRIPT 便于检查）
 *
 * 前端交互依赖的接口（都在 /app/routes.ts）：
 *   GET  /api/history?chat=<id>  -> { active, turns, chats }
 *   GET  /api/chats             -> { active, chats }
 *   POST /api/chats             -> 新建会话 { chat }
 *   POST /api/chat              -> { message, chat }  NDJSON 事件流
 *   POST /api/chats/delete      -> { id }
 *   POST /api/rename            -> { id, title }
 *   GET  /api/stats             -> { turns, chats, busy, pid }
 *
 * 渲染要点：
 *   - tool_call / tool_result 配对成一张「工具卡」(details)：单行工具条（caret + 工具名胶囊
 *     + 一行摘要 + 耗时/状态 + 状态点），最低 38px，不会被挤扁；展开后是 arguments / result
 *     两块 <pre>（等宽、可滚动），再加「展开全部 / 收起全部」条。
 *   - 工具卡里的内容只走 <pre>，不再作为正文文本气泡直接吐出来。
 *   - assistant 文本走极简 markdown（围栏代码块 / 行内 code / 粗体 / 标题 / 列表 / 段落），
 *     代码块有边框和最大高度，长回答不会被压成一坨纯文本。
 */

const T = '`'; // 反引号不能在嵌套模板里直接写，统一用这个常量拼

export const STYLE = `
  :root{color-scheme:light}
  *{box-sizing:border-box}
  html,body{height:100%}
  body{margin:0;font:15px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;
       background:#ffffff;color:#0d0d0d;display:flex;height:100vh;overflow:hidden}
  /* ---------- 侧边栏 ---------- */
  #side{width:264px;flex:0 0 264px;background:#fff;border-right:1px solid #d0d7de;
        display:flex;flex-direction:column;min-height:0}
  /* 头部：品牌行（logo 方块 + 名称 + 状态胶囊），下方是整宽「新建会话」按钮 */
  #side-top{padding:14px 12px 12px;border-bottom:1px solid #d0d7de;background:linear-gradient(180deg,#ffffff,#f9fbfd);
            display:flex;flex-direction:column;gap:10px}
  #side-top .brand{display:flex;align-items:center;gap:9px;min-width:0}
  #side-top .logo{flex:0 0 auto;width:30px;height:30px;border-radius:9px;display:grid;place-items:center;
                  background:linear-gradient(145deg,#0969da,#0a58ca);color:#fff;font-size:15px;
                  box-shadow:0 1px 2px #0969da55,inset 0 1px 0 #ffffff44}
  #side-top .btxt{display:flex;flex-direction:column;min-width:0;line-height:1.25}
  #side-top .bname{font-size:14px;font-weight:650;letter-spacing:.01em;color:#1f2328;
                   white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #side-top .bsub{display:flex;align-items:center;gap:5px;font-size:11px;color:#8c959f;letter-spacing:.02em}
  .dot{width:6px;height:6px;border-radius:50%;background:#1a7f37;box-shadow:0 0 0 2px #1a7f3722}
  #side-top #newchat{display:flex;align-items:center;justify-content:center;gap:6px;width:100%;
                     background:#0969da;color:#fff;border:0;border-radius:8px;padding:9px 12px;
                     font:13px/1.2 inherit;font-weight:600;cursor:pointer;
                     box-shadow:0 1px 2px #0969da33;transition:background .12s,box-shadow .12s}
  #side-top #newchat .plus{font-size:15px;font-weight:400;line-height:1}
  #side-top #newchat:hover{background:#0860c4;box-shadow:0 2px 6px #0969da4d}
  #side-top #newchat:active{transform:translateY(1px)}
  #chats{padding-top:10px}
  #chats{flex:1;overflow-y:auto;padding:10px 8px 8px;display:flex;flex-direction:column;gap:4px;min-height:0}
  .chat{position:relative;border-radius:8px;padding:8px 10px;cursor:pointer;
        border:1px solid transparent;background:transparent}
  .chat:hover{background:#f6f8fa;border-color:#d0d7de}
  .chat.on{background:#ddf4ff;border-color:#54aeff}
  .chat .t{font-size:13px;font-weight:600;color:#1f2328;white-space:nowrap;overflow:hidden;
           text-overflow:ellipsis;padding-right:20px}
  .chat .p{font-size:11px;color:#59636e;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .chat .x{position:absolute;top:6px;right:6px;width:18px;height:18px;line-height:16px;text-align:center;
           border:0;border-radius:4px;background:transparent;color:#8c959f;cursor:pointer;font-size:13px;
           opacity:0}
  .chat:hover .x,.chat.on .x{opacity:1}
  .chat .x:hover{background:#ffebe9;color:#cf222e}
  .chat .busy{display:inline-block;width:6px;height:6px;border-radius:50%;background:#bf8700;
              margin-right:5px;vertical-align:middle}
  #side .foot{padding:8px 12px;border-top:1px solid #d0d7de;font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;
              color:#59636e;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  /* ---------- 主区 ---------- */
  #main{flex:1;display:flex;flex-direction:column;min-height:0;min-width:0}
  header{padding:12px 18px;border-bottom:1px solid #d0d7de;display:flex;gap:12px;align-items:center;background:#fff}
  header h1{font-size:15px;margin:0;font-weight:600;letter-spacing:.02em;white-space:nowrap;overflow:hidden;
            text-overflow:ellipsis}
  header .badge{font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:#0969da;
                background:#f6f8fa;border:1px solid #d0d7de;border-radius:999px;padding:3px 10px;
                margin-left:auto;white-space:nowrap}
  #log{flex:1;overflow-y:auto;padding:18px;display:flex;flex-direction:column;gap:12px;min-height:0}
  .turn{display:flex;flex-direction:column;gap:10px;min-width:0}
  .msg{max-width:min(760px,92%);padding:10px 14px;border-radius:12px;white-space:pre-wrap;word-break:break-word}
  .user{align-self:flex-end;background:#0969da;color:#fff;border-bottom-right-radius:4px}
  .assistant{align-self:flex-start;background:#fff;border:1px solid #d0d7de;border-bottom-left-radius:4px;
             min-width:0;max-width:min(820px,94%);white-space:normal}
  .assistant p{margin:0 0 8px;white-space:pre-wrap}
  .assistant p:last-child,.assistant ul:last-child,.assistant pre:last-child{margin-bottom:0}
  .assistant ul,.assistant ol{margin:6px 0;padding-left:20px}
  .assistant li{margin:2px 0;white-space:pre-wrap}
  .assistant h4{margin:10px 0 4px;font-size:14px}
  .assistant code{font:13px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;
                  background:#f6f8fa;border:1px solid #d0d7de;border-radius:4px;padding:1px 5px}
  .assistant pre{font:12.5px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;background:#f6f8fa;
                 border:1px solid #d0d7de;border-radius:8px;padding:10px 12px;overflow:auto;margin:8px 0;
                 max-height:340px;white-space:pre;word-break:normal}
  .assistant pre code{background:none;border:0;padding:0;font-size:inherit}
  .err{color:#cf222e}
  /* ---------- 工具卡片 ---------- */
  .tool{display:block;padding:0;width:100%;max-width:min(820px,94%);min-width:0;align-self:flex-start;
        white-space:normal;border:1px solid #d0d7de;border-radius:10px;background:#fff;
        font:12.5px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;color:#1f2328;overflow:hidden}
  .tool[open]{border-color:#54aeff;box-shadow:0 0 0 3px #0969da1a}
  .tool>summary{display:flex;align-items:center;gap:8px;padding:8px 10px;cursor:pointer;
                list-style:none;min-height:38px;background:#f6f8fa;user-select:none}
  .tool>summary::-webkit-details-marker{display:none}
  .tool>summary:hover{background:#eef1f4}
  .tool .caret{flex:0 0 auto;color:#8c959f;font-size:10px;line-height:1;transition:transform .15s}
  .tool[open] .caret{transform:rotate(90deg)}
  .tool .tname{flex:0 0 auto;font-weight:600;color:#0969da;background:#ddf4ff;border:1px solid #b6e3ff;
               border-radius:6px;padding:1px 7px;font-size:12px}
  .tool .tsum{flex:1 1 auto;min-width:0;color:#59636e;white-space:nowrap;overflow:hidden;
              text-overflow:ellipsis;font-size:12.5px}
  .tool .tmeta{flex:0 0 auto;color:#8c959f;font-size:11.5px;white-space:nowrap}
  .tool .tdot{flex:0 0 auto;width:8px;height:8px;border-radius:50%;background:#8c959f}
  .tool.pending .tdot{background:#bf8700;animation:pulse 1s ease-in-out infinite}
  .tool.pending .tmeta{color:#bf8700}
  .tool.fail .tdot{background:#cf222e}
  .tool.fail .tname{color:#cf222e;background:#ffebe9;border-color:#ffcecb}
  @keyframes pulse{0%,100%{opacity:1}50%{opacity:.25}}
  .tool .tbody{border-top:1px solid #d0d7de;padding:10px 12px 12px;display:flex;flex-direction:column;gap:8px}
  .tool .lbl{font-size:11px;font-weight:600;color:#8c959f;letter-spacing:.06em;text-transform:uppercase;
             margin-bottom:3px}
  .tool pre{margin:0;background:#f6f8fa;border:1px solid #d0d7de;border-radius:8px;padding:8px 10px;
            font:12.5px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;
            white-space:pre;overflow:auto;max-height:320px;tab-size:2}
  .tool .args pre{max-height:150px}
  .toolbar{align-self:flex-start;display:flex;gap:10px;align-items:center;
           font:12px/1.4 ui-sans-serif,system-ui,sans-serif;color:#59636e}
  .toolbar button{border:1px solid #d0d7de;background:#fff;color:#0969da;border-radius:6px;
                  padding:3px 9px;font:12px/1.4 inherit;cursor:pointer}
  .toolbar button:hover{background:#f6f8fa}
  /* ---------- 底部输入区（ChatGPT 风） ---------- */
  /* 无 border-top：靠留白和卡片阴影分隔，像 chatgpt.com 底部那样 */
  #composer{position:relative;background:#fff;padding:10px 18px 10px}
  /* 主卡片：大圆角 26px + 极浅描边 + 柔和阴影，聚焦时换成中性灰描边（不用蓝色） */
  #form{display:flex;flex-wrap:wrap;align-items:flex-end;gap:8px;max-width:min(900px,100%);margin:0 auto;
        background:#fff;border:1px solid #e5e5e5;border-radius:26px;padding:8px 8px 8px 6px;
        box-shadow:0 2px 6px #0d0d0d0d,0 1px 2px #0d0d0d08;
        transition:border-color .15s,box-shadow .15s}
  #form:focus-within{border-color:#c9c9c9;box-shadow:0 2px 10px #0d0d0d14,0 0 0 3px #0d0d0d0a}
  #form.drag{border-color:#0d0d0d;background:#fafafa}
  /* ---------- 图片附件（上传 / 粘贴 / 拖入） ---------- */
  #attaches{flex:0 0 100%;display:flex;flex-wrap:wrap;gap:8px;padding:2px 6px 6px}
  #attaches:empty{display:none}
  #attaches .att{position:relative;width:64px;height:64px;border-radius:12px;overflow:hidden;
                 border:1px solid #e5e5e5;background:#f6f8fa}
  #attaches .att img{width:100%;height:100%;object-fit:cover;display:block}
  #attaches .att.up img{opacity:.4}
  #attaches .att.bad{border-color:#ffcecb;background:#ffebe9}
  #attaches .att .attx{position:absolute;top:3px;right:3px;width:18px;height:18px;padding:0;border:0;
                       border-radius:50%;background:#0d0d0dcc;color:#fff;font:12px/1 inherit;cursor:pointer;
                       display:grid;place-items:center}
  #attaches .att .attx:hover{background:#0d0d0d}
  #attach{flex:0 0 auto;width:32px;height:32px;margin:0 0 6px 2px;border-radius:50%;
          border:1px solid #e5e5e5;background:#fff;color:#5d5d5d;font:17px/1 inherit;cursor:pointer}
  #attach:hover{background:#f4f4f4;color:#0d0d0d;border-color:#d9d9d9}
  #attach.on{border-color:#0d0d0d;color:#0d0d0d}
  /* 用户气泡里的图片 */
  .user .uthumbs{display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end;margin-bottom:6px}
  .user .uthumbs:last-child{margin-bottom:0}
  .user .uthumbs a{display:block;line-height:0;cursor:zoom-in}
  .user .uthumbs img{max-width:180px;max-height:180px;border-radius:10px;display:block}
  /* 输入区：16px 正文，行高 1.5，与卡片内边距配合出 56px 的「一行草稿」高度 */
  textarea{flex:1;resize:none;min-height:44px;max-height:220px;height:44px;background:transparent;color:#0d0d0d;
           border:0;padding:11px 6px 11px 12px;font:16px/1.5 inherit;overflow-y:auto;display:block}
  textarea::placeholder{color:#8f8f8f}
  textarea:focus{outline:none}
  textarea:disabled{background:transparent;color:#8f8f8f;-webkit-text-fill-color:#8f8f8f;cursor:progress}
  #actions{display:flex;flex-direction:column;align-items:center;gap:4px;padding-bottom:2px}
  /* 发送键：ChatGPT 的实心圆按钮（36px），黑色 / 禁用时浅灰 */
  #send{display:flex;align-items:center;justify-content:center;gap:6px;background:#0d0d0d;color:#fff;border:0;
        border-radius:999px;padding:0 14px;min-width:36px;height:36px;font:14px/1 inherit;font-weight:600;
        cursor:pointer;white-space:nowrap;transition:background .12s,opacity .12s,transform .1s}
  #send:hover:not(:disabled){background:#2f2f2f}
  #send:active:not(:disabled){transform:scale(.97)}
  #send:disabled{background:#ececec;color:#b4b4b4;opacity:1;cursor:not-allowed}
  #send .spin{width:12px;height:12px;border-radius:50%;border:2px solid #ffffff77;border-top-color:#fff;
              animation:spin .7s linear infinite;display:none}
  #send.busy .spin{display:block}
  @keyframes spin{to{transform:rotate(360deg)}}
  /* 停止键：白底 + 黑色描边（ChatGPT 是先出现停止再出现发送，这里保留并列） */
  #stop{display:none;align-items:center;justify-content:center;gap:6px;background:#fff;color:#0d0d0d;
        border:1px solid #d9d9d9;border-radius:999px;padding:0 14px;height:36px;font:14px/1 inherit;
        font-weight:600;cursor:pointer;white-space:nowrap;margin-right:6px}
  #stop:hover{background:#f4f4f4;border-color:#c9c9c9}
  #stop.on{display:flex}
  #stop.stopping{color:#8f8f8f;border-color:#ececec}
  /* 斜杠命令菜单 */
  #cmds{position:absolute;left:18px;right:18px;bottom:100%;margin-bottom:8px;max-width:min(900px,100%);
        margin-left:auto;margin-right:auto;background:#fff;border:1px solid #ececec;border-radius:14px;
        box-shadow:0 8px 24px #0d0d0d1a;padding:6px;display:none;z-index:20}
  #cmds.on{display:block}
  #cmds .c{display:flex;align-items:baseline;gap:10px;padding:8px 10px;border-radius:9px;cursor:pointer}
  #cmds .c.sel,#cmds .c:hover{background:#f4f4f4}
  #cmds .c .name{font:13px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:600;color:#0d0d0d;
                 flex:0 0 auto}
  #cmds .c .desc{font-size:12px;color:#5d5d5d;flex:1;min-width:0;white-space:nowrap;overflow:hidden;
                 text-overflow:ellipsis}
  #cmds .hintrow{font:11px/1.4 ui-sans-serif,system-ui,sans-serif;color:#8f8f8f;padding:4px 10px 6px;
                  border-bottom:1px solid #f0f0f0;margin-bottom:4px}
  #cmds .c .arg{font:11.5px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace;color:#8f8f8f;flex:0 0 auto}
  #hint{max-width:min(900px,100%);margin:7px auto 0;display:flex;align-items:center;gap:10px;
        font:11.5px/1.4 ui-sans-serif,system-ui,sans-serif;color:#8f8f8f}
  /* 注入当前轮的消息：样式上和普通 user 气泡区分（虚线边 + 小标签） */
  .injected{align-self:flex-end;max-width:min(760px,86%);padding:8px 13px;border-radius:18px;
            background:#f4f4f4;border:1px dashed #c9c9c9;color:#0d0d0d;font:14px/1.5 ui-sans-serif,system-ui,sans-serif;
            white-space:pre-wrap;word-break:break-word}
  #queued .qi button.qnow{padding:0 8px;font-size:11px}
  .sysnote{align-self:center;font:12px/1.4 ui-sans-serif,system-ui,sans-serif;color:#5d5d5d;
           background:#f4f4f4;border:1px solid #ececec;border-radius:999px;padding:3px 12px}
  #hint kbd{font:11px/1 ui-monospace,SFMono-Regular,Menlo,monospace;background:#f6f8fa;border:1px solid #d0d7de;
            border-bottom-width:2px;border-radius:4px;padding:1px 4px;color:#59636e}
  #hint .grow{flex:1}
  /* ---------- 输入框内的配置条：可点的开关（点一下就改设置） ---------- */
  #cfgbar{max-width:min(900px,100%);margin:8px auto 0;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
  #cfgbar:empty{display:none}
  #cfgbar .tog{display:inline-flex;align-items:center;gap:5px;cursor:pointer;user-select:none;
              font:11.5px/1.4 ui-sans-serif,system-ui,sans-serif;color:#5d5d5d;background:#fff;
              border:1px solid #e5e5e5;border-radius:999px;padding:2px 9px;transition:all .12s}
  #cfgbar .tog:hover{border-color:#c9c9c9;color:#0d0d0d;background:#f4f4f4}
  #cfgbar .tog:active{transform:translateY(1px)}
  #cfgbar .tog .sw{width:7px;height:7px;border-radius:50%;background:#d9d9d9;flex:0 0 auto;transition:all .12s}
  #cfgbar .tog.on{color:#0d0d0d;background:#f4f4f4;border-color:#d9d9d9;font-weight:600}
  #cfgbar .tog.on .sw{background:#0d0d0d;box-shadow:0 0 0 2px #0d0d0d22}
  #cfgbar .tog .k{color:#8f8f8f;font-weight:400}
  #cfgbar .tog.on .k{color:#8f8f8f}
  #cfgbar .sep{flex:1 1 auto}
  /* 选项入口：默认只是一个浅灰小字，点开才看到开关 */
  #cfgbar .opt{border:1px solid transparent;background:transparent;color:#8f8f8f;cursor:pointer;
               font:11.5px/1.4 ui-sans-serif,system-ui,sans-serif;border-radius:999px;padding:1px 8px}
  #cfgbar .opt:hover{color:#0d0d0d;border-color:#e5e5e5;background:#f4f4f4}
  #cfgbar .opt.open{color:#0d0d0d;border-color:#d9d9d9;background:#f4f4f4}
  #cfgbar .stat.offnote{color:#9a6700}
  #cfgbar .stat.cwdbadge{color:#0d0d0d;font-weight:600}
  /* popover：绝对定位浮在配置条上方，不撑高输入区 */
  #cfgbar{position:relative}
  #cfgbar .cfgpop{position:absolute;right:0;bottom:100%;margin-bottom:6px;z-index:40;
                  display:flex;flex-direction:column;gap:4px;min-width:190px;max-height:260px;overflow:auto;
                  background:#fff;border:1px solid #ececec;border-radius:14px;padding:8px;
                  box-shadow:0 8px 22px #0d0d0d1a}
  #cfgbar .cfgpop .tog{width:100%;justify-content:flex-start;border-color:#ececec}
  #cfgbar .cfgpop .tog.on{font-weight:600}
  /* 非默认值之外的一律弱化：不给「一切正常」的开关上色 */
  #cfgbar .cfgpop .tog.dim{color:#8f8f8f;background:#fff}
  #cfgbar .cfgpop .tog.dim.on{color:#5d5d5d;background:#f4f4f4;border-color:#ececec;font-weight:400}
  #cfgbar .cfgpop .tog.dim.on .sw{background:#8f8f8f;box-shadow:none}
  #cfgbar .stat{display:inline-flex;align-items:center;gap:4px;font:11.5px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;
                color:#8f8f8f;white-space:nowrap}
  #cfgbar .stat b{color:#0d0d0d;font-weight:600}
  #meta{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap}
  #meta .chip{display:inline-flex;align-items:center;gap:4px;font:11.5px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;
              color:#5d5d5d;background:#f4f4f4;border:1px solid #ececec;border-radius:999px;padding:1px 8px;
              white-space:nowrap;max-width:220px;overflow:hidden;text-overflow:ellipsis}
  #meta .chip b{font-weight:600;color:#0d0d0d}
  #meta .chip.c-id{color:#8f8f8f}
  #meta .chip.c-busy{color:#0d0d0d;background:#ececec;border-color:#d9d9d9}
  #meta .chip.c-queue{color:#0d0d0d;background:#f4f4f4;border-color:#d9d9d9}
  #meta .chip.c-saved{color:#5d5d5d;background:#f4f4f4;border-color:#ececec}
  .sources{align-self:flex-start;display:flex;flex-direction:column;gap:6px;max-width:min(820px,94%)}
  .sources .slbl{font:11px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:#8c959f;letter-spacing:.04em}
  .sources .sitems{display:flex;flex-wrap:wrap;gap:6px}
  .sources a.src{display:inline-flex;align-items:center;gap:5px;max-width:280px;text-decoration:none;
                 background:#f6f8fa;border:1px solid #d0d7de;border-radius:999px;padding:2px 10px;
                 font:12px/1.5 ui-sans-serif,system-ui,sans-serif;color:#0969da;overflow:hidden}
  .sources a.src:hover{background:#ddf4ff;border-color:#54aeff}
  .sources a.src .st{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .sources a.src .sn{flex:0 0 auto;font-size:10.5px;color:#8c959f}
  .sources a.src .n{flex:0 0 auto;font:10.5px/1 ui-monospace,Menlo,monospace;color:#8c959f;
                    background:#fff;border:1px solid #d0d7de;border-radius:999px;padding:1px 4px}
  #meta .dotlive{width:6px;height:6px;border-radius:50%;background:#0d0d0d;animation:pulse 1.2s ease-in-out infinite}
  #count{font:11.5px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:#8f8f8f;white-space:nowrap}
  #count.warn{color:#bf8700}
  #queued{max-width:min(900px,100%);margin:0 auto 8px;display:flex;flex-direction:column;gap:6px}
  #queued:empty{display:none}
  #queued .qi{display:flex;align-items:center;gap:8px;background:#f4f4f4;border:1px solid #ececec;
              border-radius:12px;padding:7px 10px;font:12px/1.45 ui-sans-serif,system-ui,sans-serif;color:#5d5d5d}
  #queued .qi .qtxt{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #queued .qi button{border:1px solid #d9d9d9;background:#fff;color:#5d5d5d;border-radius:8px;
                     padding:2px 8px;font:11.5px/1.4 inherit;cursor:pointer}
  #queued .qi button:hover{background:#ececec;color:#0d0d0d}
  /* ---------- 设置面板 ---------- */
  #gear{position:absolute;top:10px;right:18px;width:28px;height:28px;border-radius:9px;
        border:1px solid #ececec;background:#fff;color:#5d5d5d;cursor:pointer;font-size:14px;line-height:1;
        display:grid;place-items:center;box-shadow:0 1px 2px #0d0d0d0a;z-index:31}
  #gear:hover{background:#f4f4f4;color:#0d0d0d;border-color:#d9d9d9}
  #gear.on{background:#f4f4f4;border-color:#c9c9c9;color:#0d0d0d}
  /* 面板向上展开：composer 在页面底部，向下弹会掉出视口 */
  #panel{position:absolute;bottom:100%;right:18px;margin-bottom:8px;width:300px;
         max-height:min(60vh,440px);overflow-y:auto;
         background:#fff;border:1px solid #ececec;border-radius:16px;box-shadow:0 12px 34px #0d0d0d1f;
         padding:12px;display:none;z-index:30}
  #panel.on{display:block}
  #panel h3{margin:0 0 10px;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;
            color:#8f8f8f}
  #panel .row{display:flex;align-items:center;gap:10px;padding:7px 0;border-top:1px solid #f0f0f0}
  #panel .row:first-of-type{border-top:0}
  #panel .row label{flex:1;min-width:0;font-size:12.5px;color:#0d0d0d}
  #panel .row .num{display:flex;align-items:center;gap:6px;flex:0 0 auto}
  #panel .row input[type=number]{width:74px;border:1px solid #d0d7de;border-radius:6px;padding:3px 6px;
                                 font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:#1f2328;
                                 background:#fff;text-align:right}
  #panel .row input[type=number]:focus{outline:none;border-color:#c9c9c9;box-shadow:0 0 0 3px #0d0d0d0f}
  #panel .seg{display:flex;flex:0 0 auto;border:1px solid #d0d7de;border-radius:7px;overflow:hidden}
  #panel .seg .segb{border:0;border-left:1px solid #d0d7de;background:#fff;color:#59636e;font:11.5px/1.4 inherit;
                    padding:3px 8px;cursor:pointer}
  #panel .seg .segb:first-child{border-left:0}
  #panel .seg .segb.on{background:#0d0d0d;color:#fff}
  #panel .seg .segb:hover:not(.on){background:#f6f8fa}
  #panel .sw{position:relative;flex:0 0 auto;width:38px;height:21px;border-radius:999px;background:#d9d9d9;
             border:0;cursor:pointer;transition:background .14s;padding:0}
  #panel .sw::after{content:'';position:absolute;top:2px;left:2px;width:17px;height:17px;border-radius:50%;
                    background:#fff;box-shadow:0 1px 2px #1f232840;transition:transform .14s}
  #panel .sw.on{background:#0d0d0d}
  #panel .sw.on::after{transform:translateX(17px)}
  #panel .footrow{display:flex;gap:8px;margin-top:10px;padding-top:10px;border-top:1px solid #eaeef2}
  #panel .footrow button{flex:1;border:1px solid #e5e5e5;background:#fff;color:#0d0d0d;border-radius:9px;
                         padding:6px 10px;font:12px/1.4 inherit;font-weight:600;cursor:pointer}
  #panel .footrow button:hover{background:#f4f4f4}
  #panel .footrow button#cfgreset{color:#5d5d5d}
`;

export const SCRIPT = `
const TICK = String.fromCharCode(96);
const FENCE = TICK + TICK + TICK;
const log = document.getElementById('log');
const form = document.getElementById('form');
const input = document.getElementById('input');
const send = document.getElementById('send');
const chatsBox = document.getElementById('chats');
const titleEl = document.getElementById('title');
const badge = document.getElementById('badge');
const foot = document.getElementById('foot');

let busy = false;
let activeId = null;
let chats = [];

function scroll(){ log.scrollTop = log.scrollHeight; }
function el(cls, text){
  const d = document.createElement('div');
  d.className = 'msg ' + cls;
  if (text != null) d.textContent = text;
  return d;
}
function addMessage(cls, text){ const n = el(cls, text); log.appendChild(n); scroll(); return n; }

/* ---------- 正文渲染（极简 markdown） ---------- */
function escHtml(s){
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function mdInline(s){
  let out = escHtml(s);
  const parts = out.split(TICK);
  for (let i = 1; i < parts.length; i += 2) parts[i] = '<code>' + parts[i] + '</code>';
  out = parts.join('');
  out = out.replace(/\\*\\*([^\\n]+?)\\*\\*/g, '<strong>$1</strong>');
  return out;
}
function renderMarkdown(src){
  const lines = String(src == null ? '' : src).split('\\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim().indexOf(FENCE) === 0) {
      const buf = [];
      i++;
      while (i < lines.length && lines[i].trim().indexOf(FENCE) !== 0) { buf.push(lines[i]); i++; }
      i++;
      out.push('<pre><code>' + escHtml(buf.join('\\n')) + '</code></pre>');
      continue;
    }
    if (/^\\s*$/.test(line)) { i++; continue; }
    if (/^\\s*#{1,6}\\s+/.test(line)) {
      out.push('<h4>' + mdInline(line.replace(/^\\s*#{1,6}\\s+/, '')) + '</h4>');
      i++;
      continue;
    }
    if (/^\\s*[-*]\\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\\s*[-*]\\s+/.test(lines[i])) {
        items.push('<li>' + mdInline(lines[i].replace(/^\\s*[-*]\\s+/, '')) + '</li>');
        i++;
      }
      out.push('<ul>' + items.join('') + '</ul>');
      continue;
    }
    const buf = [];
    while (i < lines.length && !/^\\s*$/.test(lines[i]) &&
           !/^\\s*#{1,6}\\s+/.test(lines[i]) && !/^\\s*[-*]\\s+/.test(lines[i]) &&
           lines[i].trim().indexOf(FENCE) !== 0) { buf.push(lines[i]); i++; }
    out.push('<p>' + mdInline(buf.join('\\n')) + '</p>');
  }
  return out.join('');
}
function assistantNode(text){
  const d = document.createElement('div');
  d.className = 'msg assistant';
  d.innerHTML = renderMarkdown(text);
  return d;
}

/* ---------- 工具卡片 ---------- */
function parseArgs(raw){
  try { return JSON.parse(raw || '{}'); } catch (e) { return null; }
}
function toolSummary(name, raw){
  const obj = parseArgs(raw);
  if (!obj) return String(raw || '').replace(/\\s+/g, ' ').slice(0, 120);
  if (name === 'run') return String(obj.code || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
  if (name === 'write_file') return String(obj.path || '') + '  (' + String(obj.content || '').length + ' chars)';
  if (name === 'read_file' || name === 'delete_file' || name === 'edit_file') return String(obj.path || '');
  if (name === 'list_files') return 'workspace';
  if (name === 'web_search') return (obj.queries ? obj.queries.join(' | ') : String(obj.query || '')) + (obj.count ? '  (' + obj.count + ')' : '');
  if (name === 'web_fetch') return String(obj.url || '');
  const ks = Object.keys(obj);
  return ks.length ? ks.map(k => k + '=' + String(obj[k]).slice(0, 40)).join(' ') : '';
}
function prettyArgs(name, raw){
  const obj = parseArgs(raw);
  if (!obj) return String(raw || '{}');
  if (name === 'run' && typeof obj.code === 'string') return obj.code;
  if (name === 'web_search' && Array.isArray(obj.queries)) return obj.queries.join('\\n');
  return JSON.stringify(obj, null, 2);
}
function resultText(text){
  const s = String(text == null ? '' : text);
  try {
    const j = JSON.parse(s);
    if (j && typeof j === 'object' && Object.prototype.hasOwnProperty.call(j, 'result')) {
      const head = JSON.stringify(j.result, null, 2);
      const logs = Array.isArray(j.logs) && j.logs.length ? '\\n\\n-- logs --\\n' + j.logs.join('\\n') : '';
      return head === undefined ? s : head + logs;
    }
  } catch (e) { /* 不是 JSON，原样显示 */ }
  return s;
}

function makeToolCard(name, rawArgs){
  const d = document.createElement('details');
  if (!CFG.showToolCalls) d.style.display = 'none';
  d.className = 'msg tool pending';

  const sum = document.createElement('summary');
  const caret = document.createElement('span'); caret.className = 'caret'; caret.textContent = '\\u25B6';
  const tname = document.createElement('span'); tname.className = 'tname'; tname.textContent = name || 'tool';
  const tsum = document.createElement('span'); tsum.className = 'tsum'; tsum.textContent = toolSummary(name, rawArgs);
  const tmeta = document.createElement('span'); tmeta.className = 'tmeta'; tmeta.textContent = 'running';
  const tdot = document.createElement('span'); tdot.className = 'tdot';
  sum.appendChild(caret); sum.appendChild(tname); sum.appendChild(tsum);
  sum.appendChild(tmeta); sum.appendChild(tdot);

  const body = document.createElement('div'); body.className = 'tbody';
  const argsBox = document.createElement('div'); argsBox.className = 'args';
  const argsLbl = document.createElement('div'); argsLbl.className = 'lbl'; argsLbl.textContent = 'arguments';
  const argsPre = document.createElement('pre'); argsPre.textContent = prettyArgs(name, rawArgs);
  argsBox.appendChild(argsLbl); argsBox.appendChild(argsPre);
  const resBox = document.createElement('div'); resBox.className = 'res';
  const resLbl = document.createElement('div'); resLbl.className = 'lbl'; resLbl.textContent = 'result';
  const resPre = document.createElement('pre'); resPre.textContent = '...';
  resBox.appendChild(resLbl); resBox.appendChild(resPre);
  body.appendChild(argsBox); body.appendChild(resBox);

  d.appendChild(sum); d.appendChild(body);

  d._fill = (text, ms) => {
    const full = resultText(text);
    resPre.textContent = full;
    if (ms != null) tmeta.textContent = ms + ' ms';
    if (!toolSummary(name, rawArgs)) tsum.textContent = full.replace(/\\s+/g, ' ').trim().slice(0, 120);
    d.className = 'msg tool' + (/^(Error|tool error)/.test(full) ? ' fail' : '');
  };
  return d;
}

/** 把一段步骤渲染成节点；tool_call / tool_result 配对成一张卡。 */
function renderSteps(steps){
  const nodes = [];
  let pending = null;
  for (const s of steps || []) {
    if (s.type === 'assistant') {
      if (s.text) nodes.push(assistantNode(s.text));
    } else if (s.type === 'tool_call') {
      pending = makeToolCard(s.name, s.args);
      nodes.push(pending);
    } else if (s.type === 'tool_result') {
      if (pending) { pending._fill(s.text, null); pending = null; }
      else {
        const solo = makeToolCard(s.name || 'tool', '');
        solo._fill(s.text, null);
        nodes.push(solo);
      }
    } else if (s.type === 'sources') {
      if (s.sources && s.sources.length) nodes.push(sourcesNode(s.sources));
    } else if (s.type === 'error') {
      nodes.push(el('assistant err', 'Error: ' + s.text));
    }
  }
  return { nodes: nodes, pending: pending };
}

/** 一个 turn 渲染成一个 .turn 容器（含「展开全部工具调用」条）。 */
function paintTurn(turn){
  const box = document.createElement('div'); box.className = 'turn';
  const steps = turn.steps && turn.steps.length ? turn.steps : [{ type: 'assistant', text: turn.content || '' }];
  const { nodes } = renderSteps(steps);
  for (const n of nodes) box.appendChild(n);
  const cards = nodes.filter(n => n.className && n.className.indexOf('msg tool') === 0);
  if (cards.length) {
    const bar = document.createElement('div'); bar.className = 'toolbar';
    const toggle = document.createElement('button'); toggle.type = 'button';
    const label = () => {
      toggle.textContent = cards.every(c => c.open)
        ? '收起全部工具调用'
        : '展开全部工具调用 (' + cards.length + ')';
    };
    label();
    toggle.addEventListener('click', () => {
      const open = !cards.every(c => c.open);
      for (const c of cards) c.open = open;
      label();
    });
    cards.forEach(c => c.addEventListener('toggle', label));
    bar.appendChild(toggle);
    box.appendChild(bar);
  }
  log.appendChild(box);
  scroll();
  return box;
}

/** 来源卡片：本轮联网引用（来自 assistant.annotations / 搜索工具）。 */
function sourcesNode(items){
  const box = document.createElement('div');
  box.className = 'sources';
  const lbl = document.createElement('div');
  lbl.className = 'slbl';
  lbl.textContent = '来源 · ' + items.length + ' 条';
  box.appendChild(lbl);
  const row = document.createElement('div');
  row.className = 'sitems';
  items.slice(0, 12).forEach((it, i) => {
    const a = document.createElement('a');
    a.className = 'src';
    a.href = it.url;
    a.target = '_blank';
    a.rel = 'noreferrer noopener';
    a.title = (it.title || it.url) + '\\n' + it.url;
    const n = document.createElement('span'); n.className = 'n'; n.textContent = String(i + 1);
    a.appendChild(n);
    const t = document.createElement('span'); t.className = 'st'; t.textContent = it.title || it.url;
    a.appendChild(t);
    if (it.site) { const sn = document.createElement('span'); sn.className = 'sn'; sn.textContent = it.site; a.appendChild(sn); }
    row.appendChild(a);
  });
  box.appendChild(row);
  return box;
}

/** 本轮的来源（去重）累积：轮末收一张卡。 */
function collectSources(turnBox, items){
  const box = turnBox._sources || (turnBox._sources = document.createElement('div'));
  box._items = box._items || [];
  box._seen = box._seen || {};
  for (const it of items || []) {
    if (!it || !it.url || box._seen[it.url]) continue;
    box._seen[it.url] = true;
    box._items.push(it);
  }
  let node = box._node;
  if (node && node.parentNode) node.parentNode.removeChild(node);
  if (!box._items.length) return;
  node = sourcesNode(box._items);
  box._node = node;
  turnBox.appendChild(node);
  scroll();
}

function handleEvent(ev){
  if (ev.type === 'assistant') { log.appendChild(assistantNode(ev.text)); scroll(); }
  else if (ev.type === 'error') addMessage('assistant err', 'Error: ' + ev.text);
}

/* ---------- 侧边栏 ---------- */
function renderChats(){
  chatsBox.innerHTML = '';
  if (typeof renderMeta === 'function') renderMeta();
  for (const c of chats) {
    const row = document.createElement('div');
    row.className = 'chat' + (c.id === activeId ? ' on' : '');
    const t = document.createElement('div');
    t.className = 't';
    if (c.id === activeId && busy) { const b = document.createElement('span'); b.className = 'busy'; t.appendChild(b); }
    t.appendChild(document.createTextNode(c.title || '新会话'));
    const p = document.createElement('div');
    p.className = 'p';
    p.textContent = (c.turns ? c.turns + ' turns' : '') + (c.preview ? ' · ' + c.preview : '');
    const x = document.createElement('button');
    x.className = 'x'; x.type = 'button'; x.title = '删除会话'; x.textContent = '×';
    x.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (busy && c.id === activeId) return;
      await fetch(API + '/api/chats/delete', {method:'POST', headers:{'content-type':'application/json'},
        body: JSON.stringify({id: c.id})});
      await refreshHistory(true);
    });
    row.appendChild(t); row.appendChild(p); row.appendChild(x);
    row.addEventListener('click', () => selectChat(c.id));
    chatsBox.appendChild(row);
  }
}

async function refreshChatList(){
  try {
    const r = await fetch(API + '/api/chats');
    if (!r.ok) return;
    const d = await r.json();
    chats = d.chats || [];
    if (!activeId) activeId = d.active;
    renderChats();
  } catch (e) { /* 列表失败不影响聊天 */ }
}

function paintTurns(turns){
  log.innerHTML = '';
  for (const t of turns || []) {
    if (t.role === 'user') { addUserTurn(t); continue; }
    paintTurn(t);
  }
  scroll();
}

/* ---------- 图片附件：上传 / 粘贴 / 拖入（后端 POST /api/upload，GET /api/upload/<id>） ---------- */
const attachBtn = document.getElementById('attach');
const fileInput = document.getElementById('file');
const attachesBox = document.getElementById('attaches');
let attaches = [];              // [{key,name,size,mime,id,preview,uploading,error}]
let attachSeq = 0;

function imageUrl(id){ return API + '/api/upload/' + encodeURIComponent(id); }
function fmtBytes(n){
  n = Number(n) || 0;
  if (n >= 1048576) return (n / 1048576).toFixed(1) + 'MB';
  return Math.max(1, Math.round(n / 1024)) + 'KB';
}
function renderAttaches(){
  if (!attachesBox) return;
  attachesBox.innerHTML = '';
  for (let i = 0; i < attaches.length; i++) {
    const a = attaches[i];
    const box = document.createElement('div');
    box.className = 'att' + (a.uploading ? ' up' : '') + (a.error ? ' bad' : '');
    const img = document.createElement('img');
    img.src = (a.id && !a.error) ? imageUrl(a.id) : (a.preview || '');
    img.alt = a.name || 'image';
    img.title = (a.name || 'image') + (a.size ? ' · ' + fmtBytes(a.size) : '') + (a.error ? ' · ' + a.error : '') + (a.uploading ? ' · 上传中…' : '');
    box.appendChild(img);
    const x = document.createElement('button');
    x.type = 'button'; x.className = 'attx'; x.textContent = '×'; x.title = '移除这张图';
    x.addEventListener('click', () => { attaches.splice(i, 1); renderAttaches(); updateCount(); });
    box.appendChild(x);
    attachesBox.appendChild(box);
  }
  if (attachBtn) attachBtn.classList.toggle('on', attaches.length > 0);
}
function clearAttaches(){ attaches = []; renderAttaches(); updateCount(); }
/** 已就绪的附件 -> [{id,name,mime,size}]（还在上传的跳过）。 */
function readyAttaches(){
  const out = [];
  for (const a of attaches) if (a.id && !a.error) out.push({ id: a.id, name: a.name, mime: a.mime, size: a.size });
  return out;
}
function restoreAttaches(list){
  for (const it of list || []) {
    attaches.push({ key: 'a' + (++attachSeq), name: it.name || 'image', size: it.size || 0,
                    mime: it.mime || '', id: it.id, preview: '', uploading: false, error: '' });
  }
  renderAttaches(); updateCount();
}
async function uploadOne(file){
  const ext = (String(file.type || '').split('/')[1] || 'png');
  const a = { key: 'a' + (++attachSeq), name: file.name || ('粘贴的图片.' + ext), size: file.size || 0,
              mime: file.type || '', id: '', preview: '', uploading: true, error: '' };
  try { a.preview = URL.createObjectURL(file); } catch (e) { a.preview = ''; }
  attaches.push(a); renderAttaches(); updateCount();
  try {
    const res = await fetch(API + '/api/upload?name=' + encodeURIComponent(a.name), {
      method: 'POST',
      headers: { 'content-type': file.type || 'application/octet-stream' },
      body: file,
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || !d.ok) throw new Error(d.error || ('HTTP ' + res.status));
    a.id = d.image.id; a.mime = d.image.mime; a.size = d.image.size;
    if (d.image.name) a.name = d.image.name;
    a.uploading = false;
  } catch (e) {
    a.uploading = false; a.error = String(e && e.message ? e.message : e);
    sysNote('图片上传失败：' + a.error);
  }
  renderAttaches(); updateCount();
}
function addImageFiles(files){
  const list = Array.from(files || []);
  for (const f of list) uploadOne(f);
  return list.length;
}
/** 一个 user 气泡：文字 + 缩略图（刚发出去的和历史重放共用）。 */
function userNode(text, images){
  const imgs = (images || []).filter(Boolean);
  const node = el('user', text && String(text).trim() ? String(text) : '');
  if (!imgs.length) return node;
  const row = document.createElement('div'); row.className = 'uthumbs';
  for (const im of imgs) {
    if (!im || !im.id) continue;
    const a = document.createElement('a');
    a.href = imageUrl(im.id); a.target = '_blank'; a.rel = 'noopener';
    a.title = im.name ? (im.name + ' · 点击看原图') : '点击看原图';
    const img = document.createElement('img');
    img.src = imageUrl(im.id); img.alt = im.name || 'image'; img.loading = 'lazy';
    a.appendChild(img); row.appendChild(a);
  }
  node.insertBefore(row, node.firstChild);
  return node;
}
function addUserTurn(t){ const n = userNode(t.content, t.images); log.appendChild(n); scroll(); return n; }

/* 队列条目：老版本存的是纯字符串，统一成 {text, images} */
function normalizeQueueItem(it){
  if (it && typeof it === 'object') return { text: String(it.text || ''), images: Array.isArray(it.images) ? it.images : [] };
  return { text: String(it == null ? '' : it), images: [] };
}
function qTextOf(it){
  const o = normalizeQueueItem(it);
  const n = o.images.length;
  return o.text + (n ? (o.text ? ' ' : '') + '[图片 x' + n + ']' : '');
}


async function refreshHistory(keep){
  try {
    const q = activeId ? ('?chat=' + encodeURIComponent(activeId)) : '';
    const r = await fetch(API + '/api/history' + q);
    if (!r.ok) return;
    const h = await r.json();
    chats = h.chats || [];
    activeId = h.active;
    const cur = chats.find(c => c.id === activeId);
    titleEl.textContent = cur ? cur.title : 'Agent Chat';
    if (!keep) { paintTurns(h.turns); restoreDraft(); }
    renderChats();
  } catch (e) { /* 历史加载失败不影响聊天 */ }
}

/* ---------- 前端路由：/chat/<id> ---------- */
/** 当前 URL 里带的会话 id（<base>/chat/<id> -> <id>），没有就 null。 */
function routeChatId(){
  const b = (typeof window.__BASE === 'string' ? window.__BASE : '').replace(/\\/+$/, '');
  let p = location.pathname;
  if (b && p.startsWith(b)) p = p.slice(b.length);
  const m = /^\\/chat\\/([A-Za-z0-9_-]+)\\/?$/.exec(p);
  return m ? m[1] : null;
}

/** 把当前会话写进地址栏（replace：切会话不产生一堆历史条目）。 */
function syncRoute(replace){
  const b = (typeof window.__BASE === 'string' ? window.__BASE : '').replace(/\\/+$/, '');
  if (!activeId) return;
  const want = b + '/chat/' + encodeURIComponent(activeId);
  if (location.pathname === want) return;
  try {
    if (replace) history.replaceState({chat: activeId}, '', want);
    else history.pushState({chat: activeId}, '', want);
  } catch (e) { /* 某些环境不允许改 URL，忽略 */ }
}

async function selectChat(id){
  if (busy && CFG.autoStop) { await stopGeneration(); }
  if (busy || id === activeId) return;
  saveDraft();
  activeId = id;
  // 先把新会话的 cwd / 成本拿到，再重画 —— 否则 renderChats 那次重画会用上一条会话的，闪一下
  await loadCwd();
  await refreshCost();
  renderChats();
  await refreshHistory(false);
  syncRoute(false);
}

async function newChat(){
  if (busy) return;
  const r = await fetch(API + '/api/chats', {method:'POST'});
  if (!r.ok) return;
  const d = await r.json();
  activeId = d.chat && d.chat.id;
  log.innerHTML = '';
  queue = []; renderQueue();
  await loadCwd();
  await refreshCost();
  await refreshHistory(true);
  restoreDraft();
  syncRoute(false);
  input.focus();
}

/* ---------- 发送 ---------- */
async function sendMessage(text, images){
  const imgs = (images || []).filter(Boolean);
  if (busy || (!String(text || '').trim() && !imgs.length)) return;
  setBusy(true);
  { const n = userNode(text, imgs); log.appendChild(n); scroll(); }
  const turnBox = document.createElement('div'); turnBox.className = 'turn';
  log.appendChild(turnBox); scroll();
  let liveCard = null;
  let liveCall = null;
  let chatAtSend = activeId;
  try {
    liveAbort = new AbortController();
    const res = await fetch(API + '/api/chat', {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({ message: text, chat: activeId, images: imgs.map(i => ({ id: i.id, name: i.name })) }),
      signal: liveAbort.signal,
    });
    if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + (await res.text()));
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      buf += dec.decode(value, {stream: true});
      let idx;
      while ((idx = buf.indexOf('\\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        let ev; try { ev = JSON.parse(line); } catch { continue; }
        if (ev.type === 'chat') { if (ev.chat && !activeId) activeId = ev.chat; continue; }
        if (ev.type === 'chats') { chats = ev.chats || chats; renderChats(); continue; }
        if (ev.type === 'tool_call') {
          liveCall = { name: ev.name, t0: Date.now() };
          liveCard = makeToolCard(ev.name, ev.args);
          turnBox.appendChild(liveCard);
        } else if (ev.type === 'tool_result') {
          if (liveCard) { liveCard._fill(ev.text, liveCall ? Date.now() - liveCall.t0 : null); liveCard = null; liveCall = null; }
          else {
            const solo = makeToolCard(ev.name || 'tool', '');
            solo._fill(ev.text, null);
            turnBox.appendChild(solo);
          }
        } else if (ev.type === 'assistant') {
          turnBox.appendChild(assistantNode(ev.text));
        } else if (ev.type === 'sources') {
          collectSources(turnBox, ev.sources || []);
        } else if (ev.type === 'error') {
          turnBox.appendChild(el('assistant err', 'Error: ' + ev.text));
        } else if (ev.type === 'injected') {
          // 注入的 user 消息：本地已经显示过一条，这里只在还没显示时补上
          if (!turnBox._injected) turnBox._injected = {};
          if (!turnBox._injected[ev.text]) {
            turnBox._injected[ev.text] = true;
            const n = el('injected', ev.text);
            n.title = '已注入当前这一轮';
            turnBox.appendChild(n);
          }
        } else if (ev.type === 'aborted') {
          turnBox.appendChild(el('sysnote', ev.text || '已停止生成'));
          turnBox._aborted = true;   // 别再补一条「已停止生成」
        }
        scroll();
      }
    }
  } catch (e) {
    if (e && e.name === 'AbortError') {
      // 服务端已经通过 aborted 事件报过就不再重复
      if (!turnBox._aborted) {
        const n = document.createElement('div');
        n.className = 'sysnote'; n.textContent = '已停止生成';
        turnBox.appendChild(n);
      }
    } else {
      turnBox.appendChild(el('assistant err', 'Error: ' + (e && e.message ? e.message : e)));
    }
  } finally {
    liveAbort = null;
    if (stopFallback) { clearTimeout(stopFallback); stopFallback = null; }
    stopping = false;
    markStopping(false);
    setBusy(false);
    await refreshHistory(false);
    await refreshCost();     // 一轮跑完立刻更新成本（不用等 5s 的轮询）
    updateCount();
    if (CFG.autoFocus) input.focus();
    flushQueue();
  }
}

/* ---------- 输入区：自适应高度 / 计数 / 草稿 / 历史 / 队列 ---------- */
const sendTxt = document.getElementById('sendtxt');
const countEl = document.getElementById('count');
const queuedBox = document.getElementById('queued');
let CFG = {
  sendOnEnter: true, maxChars: 8000, maxInputHeight: 220, queueWhileBusy: true,
  autoStop: false, showCount: true, showHint: true, autoFocus: true, fontPx: 15,
  showToolCalls: true, webSearch: 'auto',
};
const drafts = new Map();      // chatId -> 草稿文本
const sentHistory = [];        // 本次页面里发过的消息（↑ 取回）
let histIdx = -1;
let queue = [];                // busy 时排队待发的消息
/**
 * 队列持久化：按会话 id 存在 localStorage，刷新 / 切会话都不丢。
 * 参照 Onyx #10451 —— 队列是用户已经说出口的话，丢了就是丢了。
 */
const QUEUE_KEY = 'agentchat.queue.v1';
function queueStore(){
  try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || '{}') || {}; }
  catch (e) { return {}; }
}
function saveQueueToStore(){
  try {
    const all = queueStore();
    if (queue.length) all[activeId || '_'] = queue.slice();
    else delete all[activeId || '_'];
    localStorage.setItem(QUEUE_KEY, JSON.stringify(all));
  } catch (e) { /* 存不下就算了，别打断对话 */ }
}
function loadQueueFromStore(){
  try {
    const all = queueStore();
    queue = (all[activeId || '_'] || []).map(normalizeQueueItem);
  } catch (e) { queue = []; }
  renderQueue();
}

function autosize(){
  const cap = CFG.maxInputHeight;
  input.style.height = 'auto';
  const h = Math.min(input.scrollHeight, cap);
  input.style.height = h + 'px';
  input.style.overflowY = input.scrollHeight > cap ? 'auto' : 'hidden';
}
function updateCount(){
  const n = input.value.length;
  countEl.style.display = CFG.showCount ? '' : 'none';
  countEl.textContent = CFG.showCount && n ? (n + ' / ' + CFG.maxChars) : '';
  countEl.className = n > CFG.maxChars ? 'warn' : '';
  send.disabled = busy || (!input.value.trim() && !attaches.length);
  send.title = busy ? '正在处理中…'
    : (n > CFG.maxChars ? '内容过长'
    : (CFG.sendOnEnter ? '发送 (Enter)' : '发送 (Ctrl/⌘+Enter)'));
}

/** 把 CFG 落到 DOM 上：字号、提示行、计数、占位符。 */
function applySettings(){
  input.style.fontSize = CFG.fontPx + 'px';
  input.style.lineHeight = '1.5';
  input.style.maxHeight = CFG.maxInputHeight + 'px';
  const hintEl = document.getElementById('hint');
  if (hintEl) hintEl.style.display = CFG.showHint ? '' : 'none';
  updateCount();
  autosize();
  if (typeof renderMeta === 'function') renderMeta();
  refreshPlaceholder();
}

/**
 * 发送前契约：placeholder 要让用户知道「这次发出去会发生什么」。
 * 参照 ChatGPT teardown —— 模式不同，placeholder 就该不同；
 * Think 模式被批评正是因为「只有 chip、输出形状和默认一模一样」。
 */
function refreshPlaceholder(){
  const tail = busy
    ? (CFG.queueWhileBusy ? '（回车=注入当前轮，Ctrl/⌘+回车=排队）' : '处理中…')
    : (CFG.sendOnEnter ? '' : '（Ctrl/⌘+回车 发送）');
  let base;
  if (busy) {
    base = CFG.queueWhileBusy ? '处理中…继续输入' : '处理中，稍后再发';
  } else if (CFG.webSearch === 'off') {
    base = '纯离线，不会联网 —— 问点什么…';
  } else if (CFG.webSearch === 'server') {
    base = '联网搜索由模型自己决定（会给出引用来源）…';
  } else {
    base = '问点什么…（/ 看命令，@ 引用文件）';
  }
  input.placeholder = base + tail;
}

function saveSettings(patch){
  const body = JSON.stringify({settings: Object.assign({}, CFG, patch)});
  Object.assign(CFG, patch);
  applySettings();
  return fetch(API + '/api/settings', {method:'POST', headers:{'content-type':'application/json'}, body})
    .catch(() => {});
}

async function loadSettings(){
  try {
    const r = await fetch(API + '/api/settings');
    if (!r.ok) return;
    const d = await r.json();
    if (d && d.settings) CFG = Object.assign({}, CFG, d.settings);
  } catch (e) { /* 读不到就用默认 */ }
  applySettings();
}
function saveDraft(){
  if (activeId) drafts.set(activeId, input.value);
}
function restoreDraft(){
  if (typeof loadQueueFromStore === 'function') loadQueueFromStore();
  const d = activeId ? drafts.get(activeId) : '';
  input.value = d || '';
  histIdx = -1;
  autosize();
  updateCount();
}

function takeBackPrev(){                    // ↑ 取回上一条已发消息
  if (!sentHistory.length) return false;
  if (histIdx === -1) histIdx = sentHistory.length - 1;
  else if (histIdx > 0) histIdx--;
  else return true;
  input.value = sentHistory[histIdx];
  autosize(); updateCount();
  const end = input.value.length;
  input.setSelectionRange(end, end);
  return true;
}
function takeForwardNext(){                 // ↓ 走出历史
  if (histIdx === -1) return false;
  histIdx++;
  if (histIdx >= sentHistory.length) { histIdx = -1; input.value = ''; }
  else input.value = sentHistory[histIdx];
  autosize(); updateCount();
  const end = input.value.length;
  input.setSelectionRange(end, end);
  return true;
}

/* ---------- 输入框内的会话信息 / 配置条 ---------- */
const metaEl = document.getElementById('meta');
let lastSavedAt = 0;
let metaStats = { turns: 0, messages: 0, chats: 0, busy: false };

/** 把人民币金额格式化成好看的样子（小额多留几位小数）。 */
function fmtCny(v){
  const n = Number(v) || 0;
  if (n === 0) return '¥0';
  if (n < 0.01) return '¥' + n.toFixed(4);
  if (n < 1) return '¥' + n.toFixed(3);
  return '¥' + n.toFixed(2);
}
/** token 数的紧凑写法（pi 风格）：999、1.2K、1.5M、2.3B。 */
function fmtTok(v){
  const n = Number(v) || 0;
  if (n < 1000) return String(n);
  const trim = (x) => String(x).replace(/([.][0-9]*?)0+$/, '$1').replace(/[.]$/, '');
  if (n < 1e6) return trim((n / 1e3).toFixed(n < 1e4 ? 2 : 1)) + "K";
  if (n < 1e9) return trim((n / 1e6).toFixed(n < 1e7 ? 2 : 1)) + "M";
  return trim((n / 1e9).toFixed(1)) + "B";
}

/** 整数加千分位。 */
function fmtInt(v){
  const n = Math.round(Number(v) || 0);
  const s = String(Math.abs(n));
  let out = '';
  for (let k = 0; k < s.length; k++) {
    if (k > 0 && (s.length - k) % 3 === 0) out += ',';
    out += s[k];
  }
  return (n < 0 ? '-' : '') + out;
}

function fmtAge(ms){
  const d = Date.now() - ms;
  if (ms <= 0) return '';
  if (d < 60000) return '刚刚';
  if (d < 3600000) return Math.floor(d / 60000) + ' 分钟前';
  if (d < 86400000) return Math.floor(d / 3600000) + ' 小时前';
  return Math.floor(d / 86400000) + ' 天前';
}

/** 一颗信息胶囊：label + 可选值 + 可选 class。 */
function chip(cls, label, value, title){
  const c = document.createElement('span');
  c.className = 'chip ' + (cls || '');
  if (value != null && value !== '') {
    c.appendChild(document.createTextNode(label + ' '));
    const b = document.createElement('b'); b.textContent = String(value);
    c.appendChild(b);
  } else {
    c.textContent = label;
  }
  if (title) c.title = title;
  return c;
}

/** 输入框内的配置条：点一下直接改设置（不用开 ⚙ 面板）。 */
/** 惰性取节点：renderMeta 在脚本靠前就可能被调用，不能依赖声明顺序。 */
let cfgBarOpen = false;   // 选项 popover 是否展开（默认隐形）
let cwdPath = '~';        // 当前工作目录（真实绝对路径；~ = $HOME）
let cwdShown = '~';       // 显示用：$HOME 显示成 ~，$HOME 下显示成 ~/x

/** 记下新的 cwd 并刷新显示。p 是真实路径；shown 是后端算好的显示串。 */
function applyCwd(p, shown){
  cwdPath = p || '';
  cwdShown = shown || p || '~';
  if (typeof renderCfgBar === 'function') renderCfgBar();
}

/** 启动时拉一次 cwd（页面刷新后恢复显示）。 */
/** 当前会话的 query 后缀（服务端按 chat 区分 cwd 等 per-chat 状态）。 */
function chatQuery(){
  return activeId ? ('&chat=' + encodeURIComponent(activeId)) : '';
}

/** 拉**当前会话**自己的 cwd（切会话后要重新拉一次）。 */
async function loadCwd(){
  try {
    const q = activeId ? ('?chat=' + encodeURIComponent(activeId)) : '';
    const r = await fetch(API + '/api/cwd' + q);
    const d = await r.json();
    if (d) { if (d.cwd) cwdPath = d.cwd; if (d.shown) cwdShown = d.shown; }
  } catch (e) { /* 读不到就用默认 */ }
  if (typeof renderCfgBar === 'function') renderCfgBar();
}
function cfgBarNode(){ return document.getElementById('cfgbar'); }
const CFG_TOGGLES = [
  { key: 'sendOnEnter',    label: 'Enter 发送', on: 'Enter 发送', off: 'Ctrl+Enter 发送', title: '开启后按 Enter 直接发送，Shift+Enter 换行' },
  { key: 'queueWhileBusy', label: '排队',       title: '处理中继续输入，回车排进队列，本轮结束后自动发' },
  { key: 'webSearch',      label: '联网',       title: '联网搜索模式：auto = 工具可用由模型决定 / off = 纯离线', kind: 'web' },
  { key: 'showToolCalls',  label: '工具卡',     title: '展开显示每一步工具调用' },
  { key: 'showCount',      label: '字数',       title: '显示字数计数 n / 上限' },
  { key: 'showHint',       label: '信息行',     title: '显示输入框下方的信息行' },
  { key: 'autoFocus',      label: '自动聚焦',   title: '每轮结束后自动把光标放回输入框' },
];
function cfgToggleOn(t){
  if (t.kind === 'web') return CFG.webSearch !== 'off';
  return !!CFG[t.key];
}
function renderCfgBar(){
  const cfgBarEl = cfgBarNode();
  if (!cfgBarEl) return;
  cfgBarEl.innerHTML = '';

  // 原则：默认无形 —— 平时只留一行浅灰信息；选项收进一个 popover。
  // 只有「不等于默认值」的开关才上色（用户主动改过的才值得被看见）。
  const cur = chats.find(c => c.id === activeId);
  const offs = CFG_TOGGLES.filter(t => cfgToggleOn(t) !== cfgDefaultOf(t));

  // 当前工作目录（/cd 改它）：常显；$HOME 显示成 ~
  {
    const w = document.createElement('span');
    w.className = 'stat cwdbadge' + (cwdShown === '~' ? ' at-home' : '');
    w.title = ['当前工作目录（/cd 切换）—— fs 的相对路径按它解析',
      '绝对路径：' + cwdPath,
      (cwdShown === '~' ? '~ 就是 $HOME' : '')].filter(Boolean).join(' · ');
    w.textContent = cwdShown;
    cfgBarEl.appendChild(w);
  }

  // 成本：**当前对话**（不是累计总额），跟在 cwd 同一行。
  // 显示像 pi 那样紧凑：1.5M tok · 缓存命中 95% · ¥0.203
  {
    const cc = (costStats && costStats.chat) || null;
    if (cc && cc.calls > 0) {
      const w = document.createElement('span');
      w.className = 'stat costbadge';
      const parts = [];
      parts.push(fmtTok(cc.tokens) + ' tok');
      if (cc.prompt > 0) parts.push('缓存命中 ' + Math.round((cc.cacheRate || 0) * 100) + '%');
      parts.push(fmtCny(cc.cny || 0));
      w.textContent = parts.join(' · ');
      w.title = '本对话 ' + fmtCny(cc.cny || 0) + ' · ' + cc.calls + ' 次调用'
        + ' | 输入 ' + fmtInt(cc.prompt) + '（命中 ' + fmtInt(cc.hit || 0) + ' / 未命中 ' + fmtInt(cc.miss || 0) + '）'
        + ' · 输出 ' + fmtInt(cc.completion) + ' tokens'
        + ' | 按每次调用当时的时段单价累计（现在' + (costStats.peak ? '高峰' : '空闲') + '）'
        + ' · DeepSeek 官方人民币价';
      cfgBarEl.appendChild(w);
    }
  }

  // 左侧：信息（turns / 上下文），浅灰纯文字，不是 chip
  const st = document.createElement('span');
  st.className = 'stat';
  st.title = '当前会话轮数 / 发给模型的上下文条数';
  const b1 = document.createElement('b'); b1.textContent = (cur && cur.turns) || 0;
  st.appendChild(document.createTextNode('turns ')); st.appendChild(b1);
  st.appendChild(document.createTextNode(' · 上下文 '));
  const b2 = document.createElement('b'); b2.textContent = metaStats.messages;
  st.appendChild(b2);
  cfgBarEl.appendChild(st);

  if (offs.length) {
    const n = document.createElement('span');
    n.className = 'stat offnote';
    n.title = offs.map(t => t.label).join(' · ');
    n.textContent = '· ' + offs.length + ' 项非默认';
    cfgBarEl.appendChild(n);
  }

  const sep = document.createElement('span'); sep.className = 'sep';
  cfgBarEl.appendChild(sep);

  // 右侧：一个入口，点开才是 7 个开关
  const trig = document.createElement('button');
  trig.type = 'button';
  trig.className = 'opt' + (cfgBarOpen ? ' open' : '');
  trig.title = '输入区选项';
  trig.textContent = (cfgBarOpen ? '▾ 选项' : '▸ 选项');
  trig.addEventListener('click', () => { cfgBarOpen = !cfgBarOpen; renderCfgBar(); });
  cfgBarEl.appendChild(trig);

  if (!cfgBarOpen) return;

  const pop = document.createElement('div');
  pop.className = 'cfgpop';
  for (const t of CFG_TOGGLES) {
    const on = cfgToggleOn(t);
    const isDefault = on === cfgDefaultOf(t);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tog' + (on ? ' on' : '') + (isDefault ? ' dim' : '');
    b.title = t.title + '（点击切换）' + (isDefault ? '' : ' · 当前非默认');
    const sw = document.createElement('span'); sw.className = 'sw';
    b.appendChild(sw);
    b.appendChild(document.createTextNode(t.label));
    b.addEventListener('click', (e) => { e.stopPropagation(); toggleCfg(t); });
    pop.appendChild(b);
  }
  cfgBarEl.appendChild(pop);
}

/** 每个开关的默认值（用于「非默认才上色」）。 */
function cfgDefaultOf(t){
  if (t.kind === 'web') return CFG_DEFAULTS.webSearch !== 'off';
  return !!CFG_DEFAULTS[t.key];
}
const CFG_DEFAULTS = {
  sendOnEnter: true, queueWhileBusy: true, showToolCalls: true,
  showCount: true, showHint: true, autoFocus: true, webSearch: 'auto',
};

/** 把当前会话与运行时信息画进输入框下方那一行。 */
function renderMeta(){
  metaEl.innerHTML = '';
  const cur = chats.find(c => c.id === activeId);

  if (busy) {
    const c = document.createElement('span');
    c.className = 'chip c-busy';
    const d = document.createElement('span'); d.className = 'dotlive';
    c.appendChild(d);
    c.appendChild(document.createTextNode('处理中'));
    metaEl.appendChild(c);
  }

  if (cur) {
    metaEl.appendChild(chip('c-title', '', cur.title || '新会话', '当前会话：' + (cur.title || '新会话')));
    metaEl.appendChild(chip('', 'turns', cur.turns || 0, '这个会话已完成 ' + (cur.turns || 0) + ' 轮'));
    metaEl.appendChild(chip('c-id', '', '#' + String(cur.id || '').slice(-6), '会话 id：' + cur.id));
    if (cur.updatedAt) metaEl.appendChild(chip('', '', fmtAge(cur.updatedAt), '最后更新于 ' + new Date(cur.updatedAt).toLocaleString()));
  }

  metaEl.appendChild(chip('', '上下文', metaStats.messages + ' 条', '发给模型的上下文消息数'));
  metaEl.appendChild(chip('', '会话', metaStats.chats, '会话总数'));

  if (queue.length) metaEl.appendChild(chip('c-queue', '排队', queue.length, '处理结束后会自动发送'));
  if (lastSavedAt) metaEl.appendChild(chip('c-saved', '已落盘', fmtAge(lastSavedAt).replace('前', '前').trim(), '历史最近一次写盘时间'));

  if (!CFG.queueWhileBusy) metaEl.appendChild(chip('c-id', '', '不排队', '处理中按回车会提示稍后再发'));
  if (CFG.maxChars !== 8000) metaEl.appendChild(chip('c-id', '上限', CFG.maxChars, '输入字数上限'));

  metaEl.style.display = '';
  if (typeof renderCfgBar === 'function') renderCfgBar();
}

function renderQueue(){
  queuedBox.innerHTML = '';
  if (typeof renderMeta === 'function') renderMeta();
  queue.forEach((item, i) => {
    const text = qTextOf(item);
    const row = document.createElement('div'); row.className = 'qi';
    const n = document.createElement('span'); n.textContent = (i + 1) + '.';
    const t = document.createElement('span'); t.className = 'qtxt';
    t.textContent = text.replace(/\\s+/g, ' ').trim();
    t.title = text;
    const nowBtn = document.createElement('button'); nowBtn.type = 'button'; nowBtn.textContent = '立即发送';
    nowBtn.title = '停掉当前这一轮，马上发这条';
    nowBtn.className = 'qnow';
    nowBtn.addEventListener('click', () => { queue.splice(i, 1); renderQueue(); stopThenSend(item); });
    const del = document.createElement('button'); del.type = 'button'; del.textContent = '×';
    del.title = '移除这条排队消息';
    del.addEventListener('click', () => { queue.splice(i, 1); renderQueue(); });
    row.appendChild(n); row.appendChild(t); row.appendChild(nowBtn); row.appendChild(del);
    queuedBox.appendChild(row);
  });
  saveQueueToStore();
}

/** 把一条消息注入「当前正在跑的这一轮」。 */
async function injectNow(text){
  if (!text.trim()) return;
  const had = input.value;
  input.value = ''; drafts.delete(activeId); autosize(); updateCount();
  try {
    const r = await fetch(API + '/api/inject', {
      method: 'POST', headers: {'content-type': 'application/json'},
      body: JSON.stringify({ message: text }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) {
      // 注入不了（比如正卡在模型调用里）就退化为排队，别把用户的话弄丢
      input.value = had; saveDraft(); autosize(); updateCount();
      if (CFG.queueWhileBusy) { queue.push({ text: text, images: [] }); renderQueue(); }
      else sysNote(d.error || '暂时无法注入，稍后再发');
      return;
    }
    // 注入成功：立刻在对话里显示为自己说的话，并标记它属于当前轮
    const n = el('injected', text);
    n.title = '已注入当前这一轮';
    const tb = log.lastElementChild;
    if (tb) { tb._injected = tb._injected || {}; tb._injected[text] = true; tb.appendChild(n); }
    scroll();
  } catch (e) {
    input.value = had; saveDraft(); autosize(); updateCount();
    sysNote('注入失败：' + (e && e.message ? e.message : e));
  }
}

/** 停掉当前这一轮然后马上发这条（排队条的「立即发送」）。 */
async function stopThenSend(item){
  const it = normalizeQueueItem(item);
  if (!busy) { sendMessage(it.text, it.images); return; }
  await stopGeneration();
  queue.unshift(it);
  renderQueue();
  // sendMessage 的 finally 里会 flushQueue
}

/** 清空输入框后如果还有草稿残留就清掉（注入/排队共用）。 */
function restoreDraftIfNeeded(){
  input.value = ''; drafts.delete(activeId); autosize(); updateCount();
}

function flushQueue(){
  if (busy || queue.length === 0) return;
  const next = normalizeQueueItem(queue.shift());
  renderQueue();
  sendMessage(next.text, next.images);
}

/* ---------- 斜杠命令 ---------- */
const cmdsEl = document.getElementById('cmds');
const stopBtn = document.getElementById('stop');
let cmdList = [];          // 当前候选
let cmdSel = 0;

/** "/name arg rest" -> [full, name, rest]；rest 是整段参数（不是最后一个字符）。 */
const BS_RE = String.fromCharCode(92);
// 注意：这里必须用 BS_RE 拼而不是写字面反斜杠 ——
// SCRIPT 是模板字符串，写 \\s 会退化成 \s，在 JS 字符串里变成 's'，正则就废了。
const CMD_RE = new RegExp('^/([a-zA-Z]+)(?:' + BS_RE + 's+([' + BS_RE + 's' + BS_RE + 'S]*))?$');
function parseCmd(text){
  const m = CMD_RE.exec(text);
  return m ? [m[0], m[1], m[2] || ''] : null;
}

const COMMANDS = [
{ name: '/new', arg: '', desc: '新建一个会话', run: async () => { await newChat(); } },
  { name: '/clear', arg: '', desc: '清空当前会话（turns + 上下文）',
    run: async () => {
      if (busy) return sysNote('正在处理中，先停止再清空');
      await fetch(API + '/api/reset', {method:'POST', headers:{'content-type':'application/json'},
        body: JSON.stringify({chat: activeId})});
      await refreshHistory(false);
      sysNote('当前会话已清空');
    } },
  { name: '/rename', arg: '<标题>', desc: '给当前会话改名',
    run: async (rest) => {
      const title = rest.trim();
      if (!title) return sysNote('用法：/rename 新标题');
      const r = await fetch(API + '/api/rename', {method:'POST', headers:{'content-type':'application/json'},
        body: JSON.stringify({id: activeId, title})});
      if (r.ok) { const d = await r.json(); titleEl.textContent = d.chat.title; }
      await refreshChatList();
    } },
  { name: '/stop', arg: '', desc: '停止正在进行的生成', run: async () => { await stopGeneration(); } },
  { name: '/retry', arg: '', desc: '重发上一条用户消息',
    run: async () => {
      if (busy) return sysNote('正在处理中，先停止再重试');
      if (!sentHistory.length) return sysNote('还没有可重试的消息');
      sendMessage(sentHistory[sentHistory.length - 1]);
    } },
  { name: '/cd', arg: '<目录>', desc: '切换工作目录（不带参数回 ~ = $HOME）',
    run: async (rest) => {
      const dir = (rest || '').trim();
      // 不带参数 = 回到 ~（= $HOME），这是默认路径
      if (!dir) {
        const r0 = await fetch(API + '/api/cd', {method:'POST', headers:{'content-type':'application/json'},
          body: JSON.stringify({path: '~', chat: activeId})});
        const d0 = await r0.json().catch(() => ({}));
        if (!d0.ok) return sysNote(d0.error || '切换失败');
        applyCwd(d0.cwd, d0.shown);
        return sysNote('已回到 ~：' + (d0.shown || d0.cwd));
      }
      const r = await fetch(API + '/api/cd', {method:'POST', headers:{'content-type':'application/json'},
        body: JSON.stringify({path: dir, chat: activeId})});
      const d = await r.json().catch(() => ({}));
      if (!d.ok) return sysNote(d.error || '切换失败');
      applyCwd(d.cwd, d.shown);
      sysNote('已切换到 ' + (d.shown || d.cwd));
    } },
  { name: '/save', arg: '', desc: '立即把会话历史落盘',
    run: async () => {
      const r = await fetch(API + '/api/save', {method:'POST'});
      const d = await r.json().catch(() => ({}));
      sysNote(d.ok ? '已落盘' : '落盘失败');
    } },
  { name: '/config', arg: '', desc: '打开输入区设置面板',
    run: async () => { togglePanel(true); } },
  { name: '/help', arg: '', desc: '列出可用命令',
    run: async () => {
      const lines = COMMANDS.map(c => c.name + (c.arg ? ' ' + c.arg : '') + ' — ' + c.desc).join('\\n');
      addMessage('assistant', '可用命令：\\n' + lines);
    } },
];

/** 一行浅灰提示，不进历史、不发给模型。 */
function sysNote(text){
  const d = document.createElement('div');
  d.className = 'sysnote';
  d.textContent = text;
  log.appendChild(d); scroll();
  setTimeout(() => { if (d.parentNode) d.remove(); }, 2600);
}

let liveAbort = null;
let stopping = false;      // 正在等 /api/stop 生效
let stopFallback = null;   // 宽限期后硬断连接的定时器

/** 停止按钮的「正在停止…」态：点了立刻有反馈，不等服务端。 */
function markStopping(on){
  if (!stopBtn) return;
  stopBtn.classList.toggle('stopping', !!on);
  stopBtn.textContent = on ? '停止中…' : '■ 停止';
}      // 当前流式请求的 AbortController

/**
 * 停止当前这一轮。
 * 不要先 abort 浏览器这一侧的连接：那样服务端刚发的事件（部分文本、aborted）
 * 前端全收了不到，等于「停止了但内容丢了」。
 * 正确顺序：先 POST /api/stop 让服务端优雅收尾（发 aborted + 落部分文本），
 * 前端继续把流读到底；只有在服务端迟迟不收尾时才硬切连接。
 */
async function stopGeneration(){
  if (!busy || stopping) return;
  stopping = true;
  markStopping(true);
  try {
    await fetch(API + '/api/stop', {method:'POST', headers:{'content-type':'application/json'},
      body: JSON.stringify({reason: '用户手动停止'})});
  } catch (e) { /* 忽略：流也会自然结束 */ }
  // 服务端循环在下一步检查 ctrl.aborted 后就会 break 并 end() 流。
  // 给 2.5s 宽限期；还没结束再硬断，避免「点了停止按钮一直转」。
  stopFallback = setTimeout(() => {
    if (busy && liveAbort) { try { liveAbort.abort(); } catch (e) {} }
  }, 2500);
  stopping = false;
  markStopping(false);
}

/** 输入以 / 开头时弹候选菜单；返回 true 表示输入已被命令接管。 */
function maybeCommand(){
  const raw = input.value;
  const m = parseCmd(raw);
  if (!m) { hideCmds(); return false; }
  const typed = m[1].toLowerCase();
  const hits = COMMANDS.filter(c => c.name.slice(1).indexOf(typed) === 0);
  if (!hits.length) { cmdList = []; hideCmds(); return false; }
  cmdList = hits;
  if (typed && hits.length === 1) cmdSel = 0;
  return true;
}
function renderCmds(){
  cmdsEl.innerHTML = '';
  cmdList.forEach((c, i) => {
    const row = document.createElement('div');
    row.className = 'c' + (i === cmdSel ? ' sel' : '');
    const n = document.createElement('span'); n.className = 'name'; n.textContent = c.name;
    const d = document.createElement('span'); d.className = 'desc'; d.textContent = c.desc;
    row.appendChild(n);
    if (c.arg) { const a = document.createElement('span'); a.className = 'arg'; a.textContent = c.arg; row.appendChild(a); }
    row.appendChild(d);
    row.addEventListener('mousedown', (e) => { e.preventDefault(); cmdSel = i; runCommand(c, ''); });
    cmdsEl.appendChild(row);
  });
  cmdsEl.classList.add('on');
}
function hideCmds(){ cmdsEl.classList.remove('on'); cmdList = []; atHits = []; cdHits = []; }

/* ---------- @ 文件引用补全 ---------- */
let atToken = null;        // 当前正在补全的 @ 片段（起点下标 + 已输内容）
let atHits = [];
let atSel = 0;
let atSeq = 0;             // 防止旧请求覆盖新结果
let atHint = '';           // 候选菜单顶部那句提示（这个列表是相对哪儿算的）

/** 光标前的 @xxx（@ 前面不能是单词字符，数字/字母都算词）。 */
function findAtToken(){
  const pos = input.selectionStart ?? input.value.length;
  const before = input.value.slice(0, pos);
  const BS = String.fromCharCode(92);
  // 字符集含 fzf 扩展语法的符号：' 精确、^ 前缀、$ 后缀、! 排除
  const Q = String.fromCharCode(39);            // 单引号
  const m = new RegExp('(^|[^' + BS + 'w@])@([' + BS + 'w./~' + Q + '^$!-]*)$').exec(before);
  if (!m) return null;
  return { start: pos - (m[2].length + 1), query: m[2], end: pos };
}

/**
 * @ 的路径补全 —— 相对 cwd，'/' 从根开始，'~' 回 $HOME。
 * 目录可以一直往里走，文件选中就填成完整路径。
 */
/** @ 查询的防抖：大目录（如 $HOME）下模糊搜索要几百毫秒，别每敲一下就跑。 */
let atDebounce = null;
function refreshAtMenuSoon(){
  if (atDebounce) clearTimeout(atDebounce);
  atDebounce = setTimeout(() => { atDebounce = null; refreshAtMenu(); }, 110);
}

async function refreshAtMenu(){
  const tok = findAtToken();
  if (!tok) { atToken = null; if (cmdList.length === 0) hideCmds(); return; }
  atToken = tok;
  const seq = ++atSeq;
  try {
    const r = await fetch(API + '/api/files?q=' + encodeURIComponent(tok.query) + chatQuery());
    const d = await r.json();
    if (seq !== atSeq) return;                 // 已被更新的输入取代
    atHits = (d.items || []).slice(0, 40);
    atHint = d.hint || '';
    if (!atHits.length) { hideCmds(); return; }
    atSel = 0;
    renderAtMenu();
  } catch (e) { hideCmds(); }
}

function renderAtMenu(){
  cmdsEl.innerHTML = '';
  if (atHint) {
    const h = document.createElement('div');
    h.className = 'hintrow';
    h.textContent = atHint;
    cmdsEl.appendChild(h);
  }
  atHits.forEach((it, i) => {
    const row = document.createElement('div');
    row.className = 'c' + (i === atSel ? ' sel' : '');
    const n = document.createElement('span'); n.className = 'name';
    // 显示相对 cwd 的短路径（rel）；没有就退回完整路径
    n.textContent = (it.rel || it.path) + (it.dir ? '/' : '');
    n.title = it.path;
    const d = document.createElement('span'); d.className = 'desc';
    d.textContent = it.dir ? '目录' : '文件';
    row.appendChild(n); row.appendChild(d);
    row.addEventListener('mousedown', (e) => { e.preventDefault(); atSel = i; acceptAt(); });
    cmdsEl.appendChild(row);
  });
  cmdsEl.classList.add('on');
}

/**
 * 选中一项：
 *   目录 -> 继续往下走（把 @ 片段换成 目录 + '/'，再拉下一层）
 *   文件 -> 填完整路径，等用户继续打字/发送
 */
function acceptAt(){
  const it = atHits[atSel];
  if (!it || !atToken) return false;
  const v = input.value;
  // 补全写**显示用路径**（rel：和你输入的形式一致 —— 相对就写相对，~/ 就写 ~/，绝对就写绝对）
  const shown = (it.rel || it.path);
  const path = shown + (it.dir ? '/' : ' ');
  const next = v.slice(0, atToken.start) + '@' + path + (it.dir ? '' : v.slice(atToken.end));
  input.value = next;
  const pos = atToken.start + 1 + path.length;
  input.setSelectionRange(pos, pos);
  if (it.dir) {
    atToken = { start: atToken.start, query: shown + '/', end: pos };
    refreshAtMenu();                  // 进目录：接着列下一层（query 用同样的形式）
  } else {
    atToken = null; atHits = [];
    hideCmds();
  }
  autosize(); updateCount(); saveDraft();
  return true;
}

/* ---------- /cd 目录预览（和 @ 同一套路径逻辑，只是只列目录） ---------- */
let cdHits = [];           // 候选目录（{path,name}）
let cdSel = 0;
let cdSeq = 0;
let cdHint = '';

/** 输入是 "/cd xxx" 时返回 xxx（不含 /cd 前缀），否则 null。 */
function cdArg(){
  const BS = String.fromCharCode(92);
  const m = new RegExp('^/cd(?:' + BS + 's+(.*))?$').exec(input.value);
  return m ? (m[1] ?? '') : null;
}

/** 输入是 /cd 就实时拉候选目录（预览），不是就收起。 */
/** /cd 的目录搜索同样防抖。 */
let cdDebounce = null;
function refreshCdMenuSoon(){
  if (cdDebounce) clearTimeout(cdDebounce);
  cdDebounce = setTimeout(() => { cdDebounce = null; refreshCdMenu(); }, 110);
}

async function refreshCdMenu(){
  const arg = cdArg();
  if (arg === null) { cdHits = []; return; }
  cmdList = [];   // 这一屏是目录菜单，不是命令菜单
  // 空参数（只打了 /cd）：列**当前 cwd**的内容（后端按 cwd 处理空 q）
  const q = arg.trim();
  const seq = ++cdSeq;
  try {
    const r = await fetch(API + '/api/dirs?q=' + encodeURIComponent(q) + chatQuery());
    const d = await r.json();
    if (seq !== cdSeq) return;                 // 已被更新的输入取代
    cdHits = d.dirs || [];
    cdHint = arg.trim() === '' ? ((d.shown || d.cwd || '') + ' —— 也可直接打路径') : (d.hint || '');
    if (!cdHits.length) { hideCmds(); return; }
    cdSel = 0;
    renderCdMenu();
  } catch (e) { cdHits = []; }
}

function renderCdMenu(){
  cmdsEl.innerHTML = '';
  if (cdHint) {
    const h = document.createElement('div');
    h.className = 'hintrow';
    h.textContent = cdHint;
    cmdsEl.appendChild(h);
  }
  cdHits.forEach((d, i) => {
    const row = document.createElement('div');
    row.className = 'c' + (i === cdSel ? ' sel' : '');
    const n = document.createElement('span'); n.className = 'name';
    // '..' 显示成 ..；其它显示相对 cwd 的短路径（rel），没有就退回完整路径
    n.textContent = d.name === '..' ? '..' : (d.rel || d.path);
    n.title = d.path;
    const t = document.createElement('span'); t.className = 'desc';
    t.textContent = d.name === '..' ? '上一层' : '目录';
    row.appendChild(n); row.appendChild(t);
    row.addEventListener('mousedown', (e) => { e.preventDefault(); cdSel = i; acceptCd(); });
    cmdsEl.appendChild(row);
  });
  cmdsEl.classList.add('on');
}

/**
 * 选中目录：填进输入框（保留 /cd 前缀）并**继续列下一层**，
 * 像 @ 那样一路走进去；用户回车才算真的 /cd。
 */
function acceptCd(){
  const d = cdHits[cdSel];
  if (!d) return false;
  // 写显示用路径（rel）—— 和你输入的形式一致
  input.value = '/cd ' + (d.rel || d.path);
  const end = input.value.length;
  input.setSelectionRange(end, end);
  cdHits = [];
  hideCmds();
  autosize(); updateCount(); saveDraft();
  refreshCdMenu();          // 接着列这个目录的下一层
  return true;
}

async function runCommand(cmd, rest){
  hideCmds();
  input.value = '';
  drafts.delete(activeId);
  autosize(); updateCount();
  try { await cmd.run(rest || ''); }
  catch (e) { sysNote('命令失败：' + (e && e.message ? e.message : e)); }
}

/** 提交输入：以 / 开头走命令，处理中则排队，否则立即发送。 */
function submitInput(pendingMode){
  pendingMode = pendingMode || 'inject';
  const text = input.value;
  const ready = readyAttaches();
  if (attaches.some(a => a.uploading)) { sysNote('图片还在上传，稍等一下再发'); return; }
  if ((!text.trim() && !ready.length) || text.length > CFG.maxChars) return;
  if (!ready.length && maybeCommand()) {
    const m = parseCmd(text);
    const typed = (m && m[1] || '').toLowerCase();
    const hits = COMMANDS.filter(c => c.name.slice(1).indexOf(typed) === 0);
    if (hits.length) {
      // 输入是 /cd（带目录参数）时，菜单里对应的是目录候选不是命令候选，
      // cmdSel 可能是别的命令的旧值 —— 直接取精确匹配的 /cd。
      const exact = hits.find(c => c.name === '/' + typed);
      const pick = exact || hits[Math.min(cmdSel, hits.length - 1)] || hits[0];
      runCommand(pick, m && m[2] || '');
      return;
    }
  }
  input.value = '';
  drafts.delete(activeId);
  autosize(); updateCount();
  if (busy) {
    if (CFG.queueWhileBusy) { queue.push({ text: text, images: ready }); clearAttaches(); renderQueue(); }
    else { sysNote('正在处理中，稍后再发'); restoreAttaches(ready); }
    updateCount();
    return;
  }
  clearAttaches();
  if (text.trim()) sentHistory.push(text);
  histIdx = -1;
  sendMessage(text, ready);
}

function setBusy(b){
  busy = b;
  send.disabled = b || (!input.value.trim() && !attaches.length);
  send.classList.toggle('busy', b);
  sendTxt.textContent = b ? '处理中' : '发送';
  send.title = b ? '正在处理中…' : '发送 (Enter)';
  if (b) input.removeAttribute('disabled');
  stopBtn.classList.toggle('on', b);
  refreshPlaceholder();
  renderChats();
}

// 点空白处收起选项 popover
document.addEventListener('click', (e) => {
  if (!cfgBarOpen) return;
  const bar = cfgBarNode();
  if (bar && bar.contains(e.target)) return;
  cfgBarOpen = false;
  renderCfgBar();
});

form.addEventListener('submit', (e) => { e.preventDefault(); submitInput(); });
input.addEventListener('input', () => {
  autosize(); updateCount(); saveDraft();
  // /cd 的目录预览优先：它自己就是一个带候选的命令
  // 注意：这里必须把**别的菜单的残留状态**一起清掉。否则从 /c（命令菜单，cmdList 有值）
  // 继续打成 /cd 时，cmdList 还留着 /clear,/cd,/config 这份旧列表，回车会被
  // 「命令菜单回车」分支当成 /clear 执行 —— 把整个会话清空（曾经的真 bug）。
  if (cdArg() !== null) { cmdList = []; atHits = []; refreshCdMenuSoon(); }
  else if (maybeCommand()) { cmdSel = 0; atHits = []; cdHits = []; renderCmds(); }
  else { cmdList = []; cdHits = []; refreshAtMenuSoon(); }   // 不在输入 / 命令时看是不是 @ 文件引用
});
input.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;            // 输入法候选上屏时不误发
  // 命令候选菜单打开时，上下选择、Tab/Enter 采用、Esc 关闭
  // /cd 目录预览菜单：上下选、Tab/Enter 采用、Esc 关
  if (cdHits.length && cmdsEl.classList.contains('on')) {
    if (e.key === 'ArrowDown') { e.preventDefault(); cdSel = (cdSel + 1) % cdHits.length; renderCdMenu(); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); cdSel = (cdSel - 1 + cdHits.length) % cdHits.length; renderCdMenu(); return; }
    if (e.key === 'Tab') { e.preventDefault(); acceptCd(); return; }
    if (e.key === 'Escape') { e.preventDefault(); cdHits = []; hideCmds(); return; }
    // Enter 不拦截：让 /cd <路径> 正常回车执行
  }
  // @ 文件补全菜单优先于命令菜单（它更局部）
  if (atHits.length && cmdsEl.classList.contains('on') && !cmdList.length) {
    if (e.key === 'ArrowDown') { e.preventDefault(); atSel = (atSel + 1) % atHits.length; renderAtMenu(); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); atSel = (atSel - 1 + atHits.length) % atHits.length; renderAtMenu(); return; }
    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); acceptAt(); return; }
    if (e.key === 'Escape') { e.preventDefault(); atHits = []; hideCmds(); return; }
  }
  // 只有「这一屏显示的就是命令菜单」时才接管回车（/cd 目录菜单、@ 菜单各有自己的分支）
  if (cmdList.length && !cdHits.length && !atHits.length && cmdsEl.classList.contains('on')) {
    if (e.key === 'ArrowDown') { e.preventDefault(); cmdSel = (cmdSel + 1) % cmdList.length; renderCmds(); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); cmdSel = (cmdSel - 1 + cmdList.length) % cmdList.length; renderCmds(); return; }
    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
      e.preventDefault();
      const m = parseCmd(input.value);
      const typed = ((m && m[1]) || '').toLowerCase();
      // 用**当前输入**重新算候选，且完整命令名（如 /cd）优先 —— 绝不拿可能过期的 cmdList 下标去执行
      const hits = COMMANDS.filter(c => c.name.slice(1).indexOf(typed) === 0);
      const pick = hits.find(c => c.name === '/' + typed) || hits[Math.min(cmdSel, hits.length - 1)] || hits[0];
      if (!pick) { hideCmds(); return; }
      runCommand(pick, (m && m[2]) || '');
      return;
    }
    if (e.key === 'Escape') { e.preventDefault(); hideCmds(); return; }
  }
  if (e.key === 'Enter' && !e.shiftKey) {
    const mod = e.ctrlKey || e.metaKey;
    // 处理中：按键本身区分语义 —— Enter 注入当前轮，Ctrl/⌘+Enter 排队。
    // 空闲时沿用 sendOnEnter 配置。
    if (busy) {
      if (mod) { e.preventDefault(); submitInput('queue'); return; }
      if (CFG.sendOnEnter) { e.preventDefault(); submitInput('inject'); return; }
      return;
    }
    if (CFG.sendOnEnter ? !mod : mod) { e.preventDefault(); submitInput(); return; }
  }
  if (e.key === 'Escape' && busy) { e.preventDefault(); stopGeneration(); return; }
  if (e.key === 'ArrowUp' && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
    if (input.selectionStart === 0 && input.selectionEnd === 0 && takeBackPrev()) e.preventDefault();
    return;
  }
  if (e.key === 'ArrowDown' && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
    if (input.selectionStart === input.value.length && takeForwardNext()) e.preventDefault();
    return;
  }
  if (e.key === 'Escape') {                                   // Esc 清空输入
    if (input.value) { input.value = ''; drafts.delete(activeId); autosize(); updateCount(); }
  }
});

/* ---------- 设置面板 ---------- */
const gearBtn = document.getElementById('gear');
const panelEl = document.getElementById('panel');

const SETTING_FIELDS = [
  { key: 'sendOnEnter',     label: 'Enter 直接发送',        kind: 'bool' },
  { key: 'queueWhileBusy',  label: '处理中允许排队',        kind: 'bool' },
  { key: 'showHint',        label: '显示快捷键提示',        kind: 'bool' },
  { key: 'showCount',       label: '显示字数计数',          kind: 'bool' },
  { key: 'autoFocus',       label: '发送后聚焦输入框',      kind: 'bool' },
  { key: 'showToolCalls',   label: '显示工具调用卡片',      kind: 'bool' },
  { key: 'autoStop',        label: '切会话时停止生成',      kind: 'bool' },
  { key: 'maxChars',        label: '输入上限（字符）',      kind: 'num', min: 500, max: 200000, step: 500 },
  { key: 'maxInputHeight',  label: '输入框最大高度（px）',  kind: 'num', min: 80, max: 600, step: 10 },
  { key: 'fontPx',          label: '输入框字号（px）',      kind: 'num', min: 12, max: 20, step: 1 },
  { key: 'webSearch',       label: '联网搜索',              kind: 'enum',
    options: [['auto', '工具'], ['server', '服务端'], ['off', '关闭']] },
];

function renderPanel(){
  panelEl.innerHTML = '';
  const h = document.createElement('h3'); h.textContent = '输入区设置';
  panelEl.appendChild(h);
  for (const f of SETTING_FIELDS) {
    const row = document.createElement('div'); row.className = 'row';
    const lab = document.createElement('label'); lab.textContent = f.label;
    row.appendChild(lab);
    if (f.kind === 'enum') {
      const wrap = document.createElement('div'); wrap.className = 'seg';
      for (const opt of f.options) {
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = opt[1];
        b.className = 'segb' + (CFG[f.key] === opt[0] ? ' on' : '');
        b.title = f.label + '：' + opt[1];
        b.addEventListener('click', () => {
          CFG[f.key] = opt[0];
          saveSettings({[f.key]: opt[0]});
          wrap.querySelectorAll('.segb').forEach(x => x.classList.remove('on'));
          b.classList.add('on');
          sysNote('联网搜索：' + opt[1]);
        });
        wrap.appendChild(b);
      }
      row.appendChild(wrap);
    } else if (f.kind === 'bool') {
      const sw = document.createElement('button');
      sw.type = 'button'; sw.className = 'sw' + (CFG[f.key] ? ' on' : '');
      sw.setAttribute('role', 'switch');
      sw.setAttribute('aria-checked', CFG[f.key] ? 'true' : 'false');
      sw.title = f.label;
      sw.addEventListener('click', () => {
        sw.classList.toggle('on');
        const on = sw.classList.contains('on');
        sw.setAttribute('aria-checked', on ? 'true' : 'false');
        CFG[f.key] = on;
        saveSettings({[f.key]: on});
      });
      row.appendChild(sw);
    } else {
      const box = document.createElement('div'); box.className = 'num';
      const inp = document.createElement('input');
      inp.type = 'number';
      inp.min = String(f.min); inp.max = String(f.max); inp.step = String(f.step);
      inp.value = String(CFG[f.key]);
      inp.addEventListener('change', () => {
        let n = Math.round(Number(inp.value));
        if (!Number.isFinite(n)) n = CFG[f.key];
        n = Math.min(f.max, Math.max(f.min, n));
        inp.value = String(n);
        CFG[f.key] = n;
        saveSettings({[f.key]: n});
      });
      box.appendChild(inp);
      row.appendChild(box);
    }
    panelEl.appendChild(row);
  }
  const footrow = document.createElement('div'); footrow.className = 'footrow';
  const resetBtn = document.createElement('button');
  resetBtn.id = 'cfgreset'; resetBtn.type = 'button'; resetBtn.textContent = '恢复默认';
  resetBtn.addEventListener('click', async () => {
    try {
      const r = await fetch(API + '/api/settings/reset', {method:'POST'});
      const d = await r.json();
      if (d && d.settings) CFG = Object.assign({}, CFG, d.settings);
    } catch (e) {}
    applySettings(); renderPanel();
    sysNote('设置已恢复默认');
  });
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button'; closeBtn.textContent = '完成';
  closeBtn.addEventListener('click', () => togglePanel(false));
  footrow.appendChild(resetBtn); footrow.appendChild(closeBtn);
  panelEl.appendChild(footrow);
}

function togglePanel(on){
  const show = on === undefined ? !panelEl.classList.contains('on') : on;
  panelEl.classList.toggle('on', show);
  gearBtn.classList.toggle('on', show);
  if (show) renderPanel();
}
gearBtn.addEventListener('click', () => togglePanel());
document.addEventListener('click', (e) => {
  if (!panelEl.classList.contains('on')) return;
  if (panelEl.contains(e.target) || gearBtn.contains(e.target)) return;
  togglePanel(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && panelEl.classList.contains('on')) { togglePanel(false); }
});

/* 拖拽 / 粘贴 / 选文件：
   图片 -> 作为附件上传（模型能直接看见）；其它文件 -> 还是把文件名填进输入框 */
const composer = document.getElementById('composer');
['dragover', 'dragenter'].forEach(ev => composer.addEventListener(ev, (e) => {
  if (e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf('Files') >= 0) {
    e.preventDefault(); form.classList.add('drag');
  }
}));
['dragleave', 'drop'].forEach(ev => composer.addEventListener(ev, () => form.classList.remove('drag')));
function isImageFile(f){ return f && String(f.type || '').indexOf('image/') === 0; }
composer.addEventListener('drop', (e) => {
  const files = e.dataTransfer && e.dataTransfer.files;
  if (!files || !files.length) return;
  e.preventDefault();
  const all = Array.from(files);
  const imgs = all.filter(isImageFile);
  const others = all.filter(f => !isImageFile(f));
  if (imgs.length) addImageFiles(imgs);
  if (others.length) {
    const names = others.map(f => f.name).join(' ');
    input.value = (input.value ? input.value.replace(/\\s*$/, ' ') : '') + names + ' ';
    autosize(); updateCount();
  }
  input.focus();
});
/* 粘贴截图：剪贴板里有图片就直接变成附件（文字照常粘贴进输入框） */
input.addEventListener('paste', (e) => {
  const items = (e.clipboardData && e.clipboardData.items) || [];
  const files = [];
  for (const it of Array.from(items)) {
    if (it && it.kind === 'file' && String(it.type || '').indexOf('image/') === 0) {
      const f = it.getAsFile();
      if (f) files.push(f);
    }
  }
  if (!files.length) return;
  e.preventDefault();
  addImageFiles(files);
  input.focus();
});
/* 附件按钮 / 文件选择框 */
if (attachBtn && fileInput) {
  attachBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const fs = fileInput.files;
    if (fs && fs.length) addImageFiles(fs);
    fileInput.value = '';
    input.focus();
  });
}

stopBtn.addEventListener('click', () => stopGeneration());
document.addEventListener('click', (e) => {
  if (!cmdsEl.contains(e.target) && e.target !== input) hideCmds();
});
document.getElementById('newchat').addEventListener('click', newChat);

/* ---------- 状态徽标 ---------- */
/** 成本：token 用量 + 折算金额（后端按 DeepSeek 定价算好的）。 */
let costStats = null;
/**
 * 拉当前**会话**的成本。必须带 ?chat=<activeId>：
 * 服务端只认自己的 active，前端切会话后不同步过去会显示错的那条。
 */
async function refreshCost(){
  try {
    const q = activeId ? ('?chat=' + encodeURIComponent(activeId)) : '';
    const r = await fetch(API + '/api/cost' + q);
    if (!r.ok) return;
    const d = await r.json();
    if (d && d.ok) costStats = d;
    if (typeof renderCfgBar === 'function') renderCfgBar();
  } catch (e) { /* 拿不到就不显示 */ }
}

async function refreshStats(){
  try {
    const q = activeId ? ('?chat=' + encodeURIComponent(activeId)) : '';
    const r = await fetch(API + '/api/stats' + q);
    if (!r.ok) return;
    const s = await r.json();
    badge.textContent = 'v4 · turns ' + s.turns + (s.busy ? ' · busy' : '') + ' · chats ' + s.chats;
    foot.textContent = 'pid ' + s.pid + ' · 会话 ' + s.chats;
    metaStats = { turns: s.turns || 0, messages: s.messages || 0, chats: s.chats || 0, busy: !!s.busy };
    if (s.persist && s.persist.lastSavedAt) lastSavedAt = s.persist.lastSavedAt;
    await refreshCost();
    renderMeta();
  } catch (e) { /* 状态徽标失败不影响聊天 */ }
}
refreshStats();
setInterval(refreshStats, 5000);

applySettings();

/** 启动：URL 里有 /chat/<id> 就选它，否则用服务端的 active。 */
async function boot(){
  await loadSettings();
  const fromUrl = routeChatId();
  if (fromUrl) {
    activeId = fromUrl;
    saveDraft();          // 先记下（随后 restoreDraft 会读它）
  }
  await refreshHistory(false);
  if (fromUrl && typeof activeId === 'string' && activeId !== fromUrl) {
    // URL 里的会话不存在（被删了 / 手打了错的）：退回服务端 active 并纠正 URL
    activeId = fromUrl;
    await refreshHistory(false);
  }
  // cwd 是 per-chat 的 —— 得等 activeId 定下来再拉（原来在 refreshHistory 之前调，
  // 那时候 activeId 还是 null，拿的是服务端 active 的，会张冠李戴）
  await loadCwd();
  syncRoute(true);
}
boot();

// 浏览器前进 / 后退：按 URL 切会话
window.addEventListener('popstate', () => {
  const id = routeChatId();
  if (!id || id === activeId || busy) return;
  saveDraft();
  activeId = id;
  renderChats();
  refreshHistory(false);
  refreshCost();            // 后退/前进换会话，成本也要跟着换
  loadCwd();                // cwd 也是 per-chat 的
});
`;

/**
 * base path：整个应用挂在 <base> 下（默认 ''，即根）。
 * 页面里所有 fetch 都用注入的 API 常量拼，不再硬编码 '/api/...'。
 */
export function page(base = ''): string {
  const B = String(base || '').replace(/\/+$/, '');   // '' 或 '/agent-chat'
  const boot = '<script>window.__BASE=' + JSON.stringify(B) + ';var API=window.__BASE;</script>';
  return `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Agent Chat</title>
<style>${STYLE}</style>
</head>
<body>
<aside id="side">
  <div id="side-top">
    <div class="brand">
      <span class="logo">A</span>
      <span class="btxt"><span class="bname">Agent Chat</span><span class="bsub"><span class="dot"></span>在线</span></span>
    </div>
    <button id="newchat" type="button"><span class="plus">＋</span>新建会话</button>
  </div>
  <div id="chats"></div>
  <div id="foot" class="foot"></div>
</aside>
<div id="main">
  <header><h1 id="title">Agent Chat</h1><span id="badge" class="badge">v4</span></header>
  <div id="log"></div>
  <div id="composer">
    <div id="cmds"></div>
    <button id="gear" type="button" title="输入区设置">⚙</button>
    <div id="panel"></div>
    <div id="queued"></div>
    <form id="form">
      <div id="attaches"></div>
      <button id="attach" type="button" title="上传图片（Ctrl/⌘+V 粘贴，或直接拖进来）">＋</button>
      <input id="file" type="file" accept="image/*" multiple hidden>
      <textarea id="input" rows="1" placeholder="问点什么…" autofocus
                aria-label="消息" spellcheck="false"></textarea>
      <div id="actions">
        <button id="stop" type="button" title="停止生成 (Esc)">■ 停止</button>
        <button id="send" type="submit" title="发送 (Enter)"><span class="spin"></span><span id="sendtxt">发送</span></button>
      </div>
    </form>
    <div id="cfgbar"></div>
    <div id="hint">
      <span id="meta"></span>
      <span class="grow"></span>
      <span id="count"></span>
    </div>
  </div>
</div>
${boot}<script>${SCRIPT}</script>
</body>
</html>`;
}
