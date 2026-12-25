export const BACKUP_STYLE = `
  :root{color-scheme:light}
  *{box-sizing:border-box}
  html,body{height:100%}
  body{margin:0;font:15px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;
       background:#f6f8fa;color:#1f2328;display:flex;height:100vh;overflow:hidden}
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
  /* ---------- 底部输入区 ---------- */
  #composer{position:relative;border-top:1px solid #d0d7de;background:#fff;padding:12px 18px 14px}
  #form{display:flex;align-items:flex-end;gap:10px;max-width:min(900px,100%);margin:0 auto;
        background:#fff;border:1px solid #d0d7de;border-radius:12px;padding:8px 8px 8px 4px;
        box-shadow:0 1px 2px #1f23280d;transition:border-color .12s,box-shadow .12s}
  #form:focus-within{border-color:#0969da;box-shadow:0 0 0 3px #0969da26}
  #form.drag{border-color:#0969da;background:#f6fbff}
  textarea{flex:1;resize:none;min-height:44px;max-height:220px;height:44px;background:transparent;color:#1f2328;
           border:0;padding:10px 8px;font:15px/1.5 inherit;overflow-y:auto;display:block}
  textarea::placeholder{color:#8c959f}
  textarea:focus{outline:none}
  textarea:disabled{background:transparent;color:#8c959f;-webkit-text-fill-color:#8c959f;cursor:progress}
  #actions{display:flex;flex-direction:column;align-items:flex-end;gap:4px;padding-bottom:2px}
  #send{display:flex;align-items:center;gap:6px;background:#0969da;color:#fff;border:0;border-radius:9px;
        padding:0 16px;height:36px;font:14px/1 inherit;font-weight:600;cursor:pointer;white-space:nowrap;
        transition:background .12s,opacity .12s}
  #send:hover{background:#0860c4}
  #send:disabled{opacity:.45;cursor:not-allowed}
  #send .spin{width:12px;height:12px;border-radius:50%;border:2px solid #ffffff77;border-top-color:#fff;
              animation:spin .7s linear infinite;display:none}
  #send.busy .spin{display:block}
  @keyframes spin{to{transform:rotate(360deg)}}
  #stop{display:none;align-items:center;gap:6px;background:#fff;color:#cf222e;border:1px solid #cf222e55;
        border-radius:9px;padding:0 14px;height:36px;font:14px/1 inherit;font-weight:600;cursor:pointer;
        white-space:nowrap;margin-right:8px}
  #stop:hover{background:#ffebe9;border-color:#cf222e}
  #stop.on{display:flex}
  /* 斜杠命令菜单 */
  #cmds{position:absolute;left:18px;right:18px;bottom:100%;margin-bottom:8px;max-width:min(900px,100%);
        margin-left:auto;margin-right:auto;background:#fff;border:1px solid #d0d7de;border-radius:10px;
        box-shadow:0 8px 24px #1f23281f;padding:4px;display:none;z-index:20}
  #cmds.on{display:block}
  #cmds .c{display:flex;align-items:baseline;gap:10px;padding:7px 10px;border-radius:7px;cursor:pointer}
  #cmds .c.sel,#cmds .c:hover{background:#ddf4ff}
  #cmds .c .name{font:13px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:600;color:#0969da;
                 flex:0 0 auto}
  #cmds .c .desc{font-size:12px;color:#59636e;flex:1;min-width:0;white-space:nowrap;overflow:hidden;
                 text-overflow:ellipsis}
  #cmds .c .arg{font:11.5px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace;color:#8c959f;flex:0 0 auto}
  #hint{max-width:min(900px,100%);margin:7px auto 0;display:flex;align-items:center;gap:10px;
        font:11.5px/1.4 ui-sans-serif,system-ui,sans-serif;color:#8c959f}
  /* 注入当前轮的消息：样式上和普通 user 气泡区分（虚线边 + 小标签） */
  .injected{align-self:flex-end;max-width:min(760px,86%);padding:7px 12px;border-radius:14px;
            background:#ddf4ff;border:1px dashed #54aeff;color:#0a3069;font:14px/1.5 ui-sans-serif,system-ui,sans-serif;
            white-space:pre-wrap;word-break:break-word}
  #queued .qi button.qnow{padding:0 8px;font-size:11px}
  .sysnote{align-self:center;font:12px/1.4 ui-sans-serif,system-ui,sans-serif;color:#59636e;
           background:#f6f8fa;border:1px solid #d0d7de;border-radius:999px;padding:3px 12px}
  #hint kbd{font:11px/1 ui-monospace,SFMono-Regular,Menlo,monospace;background:#f6f8fa;border:1px solid #d0d7de;
            border-bottom-width:2px;border-radius:4px;padding:1px 4px;color:#59636e}
  #hint .grow{flex:1}
  /* ---------- 输入框内的配置条：可点的开关（点一下就改设置） ---------- */
  #cfgbar{max-width:min(900px,100%);margin:8px auto 0;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
  #cfgbar:empty{display:none}
  #cfgbar .tog{display:inline-flex;align-items:center;gap:5px;cursor:pointer;user-select:none;
              font:11.5px/1.4 ui-sans-serif,system-ui,sans-serif;color:#59636e;background:#fff;
              border:1px solid #d0d7de;border-radius:999px;padding:2px 9px;transition:all .12s}
  #cfgbar .tog:hover{border-color:#0969da88;color:#0969da;background:#f6faff}
  #cfgbar .tog:active{transform:translateY(1px)}
  #cfgbar .tog .sw{width:7px;height:7px;border-radius:50%;background:#d0d7de;flex:0 0 auto;transition:all .12s}
  #cfgbar .tog.on{color:#0969da;background:#ddf4ff;border-color:#b6e3ff;font-weight:600}
  #cfgbar .tog.on .sw{background:#0969da;box-shadow:0 0 0 2px #0969da22}
  #cfgbar .tog .k{color:#8c959f;font-weight:400}
  #cfgbar .tog.on .k{color:#0969da99}
  #cfgbar .sep{flex:1 1 auto}
  /* 选项入口：默认只是一个浅灰小字，点开才看到开关 */
  #cfgbar .opt{border:1px solid transparent;background:transparent;color:#8c959f;cursor:pointer;
               font:11.5px/1.4 ui-sans-serif,system-ui,sans-serif;border-radius:999px;padding:1px 8px}
  #cfgbar .opt:hover{color:#0969da;border-color:#d0d7de;background:#f6faff}
  #cfgbar .opt.open{color:#0969da;border-color:#b6e3ff;background:#ddf4ff}
  #cfgbar .stat.offnote{color:#9a6700}
  /* popover：绝对定位浮在配置条上方，不撑高输入区 */
  #cfgbar{position:relative}
  #cfgbar .cfgpop{position:absolute;right:0;bottom:100%;margin-bottom:6px;z-index:40;
                  display:flex;flex-direction:column;gap:4px;min-width:190px;max-height:260px;overflow:auto;
                  background:#fff;border:1px solid #d0d7de;border-radius:12px;padding:8px;
                  box-shadow:0 6px 18px #1f23281f}
  #cfgbar .cfgpop .tog{width:100%;justify-content:flex-start;border-color:#d0d7de}
  #cfgbar .cfgpop .tog.on{font-weight:600}
  /* 非默认值之外的一律弱化：不给「一切正常」的开关上色 */
  #cfgbar .cfgpop .tog.dim{color:#8c959f;background:#fff}
  #cfgbar .cfgpop .tog.dim.on{color:#59636e;background:#f6f8fa;border-color:#d0d7de;font-weight:400}
  #cfgbar .cfgpop .tog.dim.on .sw{background:#8c959f;box-shadow:none}
  #cfgbar .stat{display:inline-flex;align-items:center;gap:4px;font:11.5px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;
                color:#8c959f;white-space:nowrap}
  #cfgbar .stat b{color:#59636e;font-weight:600}
  #meta{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap}
  #meta .chip{display:inline-flex;align-items:center;gap:4px;font:11.5px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;
              color:#59636e;background:#f6f8fa;border:1px solid #d0d7de;border-radius:999px;padding:1px 8px;
              white-space:nowrap;max-width:220px;overflow:hidden;text-overflow:ellipsis}
  #meta .chip b{font-weight:600;color:#1f2328}
  #meta .chip.c-id{color:#8c959f}
  #meta .chip.c-busy{color:#7d4e00;background:#fff8c5;border-color:#d4a72c66}
  #meta .chip.c-queue{color:#0969da;background:#ddf4ff;border-color:#b6e3ff}
  #meta .chip.c-saved{color:#1a7f37;background:#dafbe1;border-color:#aceebb}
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
  #meta .dotlive{width:6px;height:6px;border-radius:50%;background:#1a7f37;animation:pulse 1.2s ease-in-out infinite}
  #count{font:11.5px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:#8c959f;white-space:nowrap}
  #count.warn{color:#bf8700}
  #queued{max-width:min(900px,100%);margin:0 auto 8px;display:flex;flex-direction:column;gap:6px}
  #queued:empty{display:none}
  #queued .qi{display:flex;align-items:center;gap:8px;background:#fff8c5;border:1px solid #d4a72c66;
              border-radius:8px;padding:6px 10px;font:12px/1.45 ui-sans-serif,system-ui,sans-serif;color:#7d4e00}
  #queued .qi .qtxt{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #queued .qi button{border:1px solid #d4a72c80;background:#fff;color:#7d4e00;border-radius:6px;
                     padding:2px 8px;font:11.5px/1.4 inherit;cursor:pointer}
  #queued .qi button:hover{background:#fff8c5}
  /* ---------- 设置面板 ---------- */
  #gear{position:absolute;top:14px;right:14px;width:30px;height:30px;border-radius:8px;border:1px solid #d0d7de;
        background:#fff;color:#59636e;cursor:pointer;font-size:15px;line-height:1;display:grid;place-items:center;
        box-shadow:0 1px 2px #1f23280d}
  #gear:hover{background:#f6f8fa;color:#0969da;border-color:#54aeff}
  #gear.on{background:#ddf4ff;border-color:#54aeff;color:#0969da}
  #panel{position:absolute;top:52px;right:18px;width:300px;max-height:min(70vh,460px);overflow-y:auto;
         background:#fff;border:1px solid #d0d7de;border-radius:12px;box-shadow:0 12px 32px #1f232826;
         padding:12px;display:none;z-index:30}
  #panel.on{display:block}
  #panel h3{margin:0 0 10px;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;
            color:#8c959f}
  #panel .row{display:flex;align-items:center;gap:10px;padding:7px 0;border-top:1px solid #eaeef2}
  #panel .row:first-of-type{border-top:0}
  #panel .row label{flex:1;min-width:0;font-size:12.5px;color:#1f2328}
  #panel .row .num{display:flex;align-items:center;gap:6px;flex:0 0 auto}
  #panel .row input[type=number]{width:74px;border:1px solid #d0d7de;border-radius:6px;padding:3px 6px;
                                 font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:#1f2328;
                                 background:#fff;text-align:right}
  #panel .row input[type=number]:focus{outline:none;border-color:#0969da;box-shadow:0 0 0 3px #0969da26}
  #panel .seg{display:flex;flex:0 0 auto;border:1px solid #d0d7de;border-radius:7px;overflow:hidden}
  #panel .seg .segb{border:0;border-left:1px solid #d0d7de;background:#fff;color:#59636e;font:11.5px/1.4 inherit;
                    padding:3px 8px;cursor:pointer}
  #panel .seg .segb:first-child{border-left:0}
  #panel .seg .segb.on{background:#0969da;color:#fff}
  #panel .seg .segb:hover:not(.on){background:#f6f8fa}
  #panel .sw{position:relative;flex:0 0 auto;width:38px;height:21px;border-radius:999px;background:#d0d7de;
             border:0;cursor:pointer;transition:background .14s;padding:0}
  #panel .sw::after{content:'';position:absolute;top:2px;left:2px;width:17px;height:17px;border-radius:50%;
                    background:#fff;box-shadow:0 1px 2px #1f232840;transition:transform .14s}
  #panel .sw.on{background:#1a7f37}
  #panel .sw.on::after{transform:translateX(17px)}
  #panel .footrow{display:flex;gap:8px;margin-top:10px;padding-top:10px;border-top:1px solid #eaeef2}
  #panel .footrow button{flex:1;border:1px solid #d0d7de;background:#fff;color:#0969da;border-radius:7px;
                         padding:6px 10px;font:12px/1.4 inherit;font-weight:600;cursor:pointer}
  #panel .footrow button:hover{background:#f6f8fa}
  #panel .footrow button#cfgreset{color:#59636e}
`;
