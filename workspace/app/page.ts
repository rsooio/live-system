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
  #form{display:flex;gap:10px;padding:14px 18px;border-top:1px solid #d0d7de;background:#fff}
  textarea{flex:1;resize:none;height:52px;background:#fff;color:#1f2328;border:1px solid #d0d7de;
           border-radius:8px;padding:10px 12px;font:inherit}
  textarea::placeholder{color:#8c959f}
  textarea:focus{outline:none;border-color:#0969da;box-shadow:0 0 0 3px #0969da26}
  #send{background:#0969da;color:#fff;border:0;border-radius:8px;padding:0 20px;font:inherit;font-weight:600;cursor:pointer}
  #send:hover{background:#0860c4}
  #send:disabled{opacity:.5;cursor:not-allowed}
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
  const ks = Object.keys(obj);
  return ks.length ? ks.map(k => k + '=' + String(obj[k]).slice(0, 40)).join(' ') : '';
}
function prettyArgs(name, raw){
  const obj = parseArgs(raw);
  if (!obj) return String(raw || '{}');
  if (name === 'run' && typeof obj.code === 'string') return obj.code;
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

function handleEvent(ev){
  if (ev.type === 'assistant') { log.appendChild(assistantNode(ev.text)); scroll(); }
  else if (ev.type === 'error') addMessage('assistant err', 'Error: ' + ev.text);
}

/* ---------- 侧边栏 ---------- */
function renderChats(){
  chatsBox.innerHTML = '';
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
      await fetch('/api/chats/delete', {method:'POST', headers:{'content-type':'application/json'},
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
    const r = await fetch('/api/chats');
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
    if (t.role === 'user') { addMessage('user', t.content); continue; }
    paintTurn(t);
  }
  scroll();
}

async function refreshHistory(keep){
  try {
    const q = activeId ? ('?chat=' + encodeURIComponent(activeId)) : '';
    const r = await fetch('/api/history' + q);
    if (!r.ok) return;
    const h = await r.json();
    chats = h.chats || [];
    activeId = h.active;
    const cur = chats.find(c => c.id === activeId);
    titleEl.textContent = cur ? cur.title : 'Agent Chat';
    if (!keep) paintTurns(h.turns);
    renderChats();
  } catch (e) { /* 历史加载失败不影响聊天 */ }
}

async function selectChat(id){
  if (busy || id === activeId) return;
  activeId = id;
  renderChats();
  await refreshHistory(false);
}

async function newChat(){
  if (busy) return;
  const r = await fetch('/api/chats', {method:'POST'});
  if (!r.ok) return;
  const d = await r.json();
  activeId = d.chat && d.chat.id;
  log.innerHTML = '';
  await refreshHistory(true);
  input.focus();
}

/* ---------- 发送 ---------- */
async function sendMessage(text){
  if (busy || !text.trim()) return;
  setBusy(true);
  addMessage('user', text);
  const turnBox = document.createElement('div'); turnBox.className = 'turn';
  log.appendChild(turnBox); scroll();
  let liveCard = null;
  let liveCall = null;
  let chatAtSend = activeId;
  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({ message: text, chat: activeId }),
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
        } else if (ev.type === 'error') {
          turnBox.appendChild(el('assistant err', 'Error: ' + ev.text));
        }
        scroll();
      }
    }
  } catch (e) {
    turnBox.appendChild(el('assistant err', 'Error: ' + (e && e.message ? e.message : e)));
  } finally {
    setBusy(false);
    await refreshHistory(false);
    input.focus();
  }
}

function setBusy(b){
  busy = b; send.disabled = b;
  if (b) input.setAttribute('disabled', 'disabled'); else input.removeAttribute('disabled');
  renderChats();
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = input.value;
  input.value = '';
  sendMessage(text);
});
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
});
document.getElementById('newchat').addEventListener('click', newChat);

/* ---------- 状态徽标 ---------- */
async function refreshStats(){
  try {
    const r = await fetch('/api/stats');
    if (!r.ok) return;
    const s = await r.json();
    badge.textContent = 'v4 · turns ' + s.turns + (s.busy ? ' · busy' : '') + ' · chats ' + s.chats;
    foot.textContent = 'pid ' + s.pid + ' · 会话 ' + s.chats;
  } catch (e) { /* 状态徽标失败不影响聊天 */ }
}
refreshStats();
setInterval(refreshStats, 5000);

(async () => {
  await refreshHistory(false);
})();
`;

export function page(): string {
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
  <form id="form">
    <textarea id="input" placeholder="问点什么…  (Enter 发送，Shift+Enter 换行)" autofocus></textarea>
    <button id="send" type="submit">发送</button>
  </form>
</div>
<script>${SCRIPT}</script>
</body>
</html>`;
}
