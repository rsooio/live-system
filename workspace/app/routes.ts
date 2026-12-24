/**
 * /app/routes.ts — 路由表 + 请求处理（纯模块，不持有 server）。
 *
 * server.ts 通过 loader 的稳定命名空间句柄持有本模块：
 *   reload('/app/routes.ts') -> 下一条请求即用新导出，server 不重启、端口不掉。
 *
 * 对话后端是 /agent/main.ts 的 ask(input, { onEvent })：同样用 loader 稳定句柄持有，
 *   reload('/agent/main.ts') -> 下一条请求即用新实现。
 * ask 边跑边通过 onEvent 推 assistant / tool_call / tool_result / error，
 * routes 把这些事件逐行写成 NDJSON，页面按 ev.type 渲染。
 *
 * 对话历史放 state.chat.turns（和 agent 的 state.messages 分开：messages 给模型看，
 * turns 给页面刷新后重放），每轮一个 turn 对象 { role, content, ts, steps }。
 *
 * 导出契约：handle(req, res) -> Promise<void>
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

const g = globalThis as any;

/** loader 稳定句柄：reload('/agent/main.ts') 后同一对象的 ask 指向新实现。 */
function mainHandle(): Promise<any> {
  g.appHandles ??= {};
  g.appHandles.main ??= g.host.loader.import(g.host.workspace.url('/agent/main.ts'));
  return g.appHandles.main;
}

/** 页面重放用的历史（存 globalThis.state，跨 reload 保留）。 */
function chatStore(): { turns: any[] } {
  g.state ??= {};
  g.state.chat ??= { turns: [] };
  g.state.chat.turns ??= [];
  return g.state.chat;
}

async function readJson(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

/** 同一个会话同时只允许一个 ask 在跑（页面也会禁用发送按钮）。 */
const busy = { value: false };

const page = () => `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Agent Chat</title>
<style>
  :root{color-scheme:light}
  *{box-sizing:border-box}
  body{margin:0;font:15px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;
       background:#f6f8fa;color:#1f2328;display:flex;flex-direction:column;height:100vh}
  header{padding:12px 18px;border-bottom:1px solid #d0d7de;display:flex;gap:12px;align-items:center;background:#fff}
  header h1{font-size:15px;margin:0;font-weight:600;letter-spacing:.02em}
  header .dot{width:8px;height:8px;border-radius:50%;background:#1a7f37;box-shadow:0 0 6px #1a7f3788}
  header button{margin-left:auto;background:#f6f8fa;color:#1f2328;border:1px solid #d0d7de;
                border-radius:6px;padding:6px 12px;cursor:pointer;font-size:13px}
  header button:hover{background:#eaeef2}
  #log{flex:1;overflow-y:auto;padding:18px;display:flex;flex-direction:column;gap:14px}
  .msg{max-width:min(760px,92%);padding:10px 14px;border-radius:12px;white-space:pre-wrap;word-break:break-word}
  .user{align-self:flex-end;background:#0969da;color:#fff;border-bottom-right-radius:4px}
  .assistant{align-self:flex-start;background:#fff;border:1px solid #d0d7de;border-bottom-left-radius:4px}
  .tool{align-self:flex-start;font:12px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;
         color:#59636e;background:#eef1f4;border:1px dashed #d0d7de;border-radius:8px;
         padding:6px 10px;max-width:min(760px,92%);white-space:pre-wrap;overflow-wrap:anywhere;
         max-height:200px;overflow:auto}
  .tool b{color:#0969da;font-weight:600}
  .pending{opacity:.65}
  #form{display:flex;gap:10px;padding:14px 18px;border-top:1px solid #d0d7de;background:#fff}
  textarea{flex:1;resize:none;height:52px;background:#fff;color:#1f2328;border:1px solid #d0d7de;
           border-radius:8px;padding:10px 12px;font:inherit}
  textarea::placeholder{color:#8c959f}
  textarea:focus{outline:none;border-color:#0969da;box-shadow:0 0 0 3px #0969da26}
  #send{background:#0969da;color:#fff;border:0;border-radius:8px;padding:0 20px;font:inherit;font-weight:600;cursor:pointer}
  #send:hover{background:#0860c4}
  #send:disabled{opacity:.5;cursor:not-allowed}
  .err{color:#cf222e}
  header .badge{font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:#0969da;
                background:#f6f8fa;border:1px solid #d0d7de;border-radius:999px;padding:3px 10px}
</style>
</head>
<body>
<header><span class="dot"></span><h1>Agent Chat</h1><span id="badge" class="badge">v2</span><button id="reset">新会话</button></header>
<div id="log"></div>
<form id="form">
  <textarea id="input" placeholder="问点什么…  (Enter 发送，Shift+Enter 换行)" autofocus></textarea>
  <button id="send" type="submit">发送</button>
</form>
<script>
const log = document.getElementById('log');
const form = document.getElementById('form');
const input = document.getElementById('input');
const send = document.getElementById('send');

function scroll(){ log.scrollTop = log.scrollHeight; }
function el(cls, text){ const d = document.createElement('div'); d.className = 'msg ' + cls; if (text != null) d.textContent = text; return d; }
function addMessage(cls, text){ const n = el(cls, text); log.appendChild(n); scroll(); return n; }

let busy = false;

function handleEvent(ev){
  if (ev.type === 'assistant') addMessage('assistant', ev.text);
  else if (ev.type === 'tool_call') addMessage('tool', '-> ' + ev.name + ' ' + String(ev.args || '').slice(0, 300));
  else if (ev.type === 'tool_result') addMessage('tool', '<- ' + (ev.text || '').slice(0, 500));
  else if (ev.type === 'error') addMessage('assistant err', 'Error: ' + ev.text);
}

async function sendMessage(text){
  if (busy || !text.trim()) return;
  busy = true; send.disabled = true;
  addMessage('user', text);
  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({ message: text }),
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
        handleEvent(ev);
      }
      scroll();
    }
  } catch (e) {
    addMessage('assistant err', 'Error: ' + (e && e.message ? e.message : e));
  } finally {
    busy = false; send.disabled = false; input.focus();
  }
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
document.getElementById('reset').addEventListener('click', async () => {
  await fetch('/api/reset', {method:'POST'});
  log.innerHTML = '';
});

const badge = document.getElementById('badge');
async function refreshStats(){
  try {
    const r = await fetch('/api/stats');
    if (!r.ok) return;
    const s = await r.json();
    badge.textContent = 'v2 · turns ' + s.turns + (s.busy ? ' · busy' : '') + ' · pid ' + s.pid;
  } catch (e) { /* 状态徽标失败不影响聊天 */ }
}
refreshStats();
setInterval(refreshStats, 5000);

(async () => {
  try {
    const r = await fetch('/api/history');
    if (!r.ok) return;
    const h = await r.json();
    for (const t of h.turns || []) {
      if (t.role === 'user') { addMessage('user', t.content); continue; }
      const steps = t.steps && t.steps.length ? t.steps : [{type: 'assistant', text: t.content}];
      for (const s of steps) handleEvent(s);
    }
    scroll();
  } catch (e) { /* 历史加载失败不影响聊天 */ }
})();
</script>
</body>
</html>`;

export async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = (req.method ?? 'GET').toUpperCase();
  const path = new URL(req.url ?? '/', 'http://localhost').pathname;

  if (method === 'GET' && path === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(page());
    return;
  }

  if (method === 'GET' && path === '/api/health') {
    const main = await mainHandle();
    json(res, 200, {
      ok: true,
      pid: process.pid,
      port: (res.socket as any)?.localPort ?? null,
      serverStartedAt: g.appServer?.startedAt ?? null,
      busy: busy.value,
      mainAskType: typeof main.ask,
      turns: chatStore().turns.length,
      routesLoadedAt: loadStamp.at,
    });
    return;
  }

  if (method === 'GET' && path === '/api/stats') {
    json(res, 200, {
      messages: (g.state?.messages ?? []).length,
      turns: chatStore().turns.length,
      busy: busy.value,
      pid: process.pid,
    });
    return;
  }

  if (method === 'GET' && path === '/api/history') {
    json(res, 200, { turns: chatStore().turns });
    return;
  }

  if (method === 'POST' && path === '/api/reset') {
    if (busy.value || g.state?.asking) {
      json(res, 409, { error: 'agent is busy; cannot reset during an ask' });
      return;
    }
    chatStore().turns = [];
    // 顺手清掉给模型看的对话上下文，否则"新会话"名不副实
    if (g.state) g.state.messages = [];
    json(res, 200, { ok: true });
    return;
  }

  if (method === 'POST' && path === '/api/chat') {
    const body = await readJson(req);
    const message = String(body?.message ?? '').trim();
    if (!message) {
      json(res, 400, { error: 'empty message' });
      return;
    }
    if (busy.value) {
      json(res, 409, { error: 'agent is busy，上一个请求还在处理中' });
      return;
    }

    res.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    const send = (ev: unknown) => {
      if (!res.writableEnded) res.write(JSON.stringify(ev) + '\n');
    };

    // 先把 user turn 入历史（页面刷新也能看到自己说过的话）
    const store = chatStore();
    store.turns.push({ role: 'user', content: message, ts: Date.now(), steps: [] });

    busy.value = true;
    try {
      const main = await mainHandle();
      // ask 边跑边把事件推给 send，跑完返回 turn（含 steps），放进历史供刷新后重放
      const turn = await main.ask(message, { onEvent: send });
      if (turn && typeof turn === 'object') store.turns.push(turn);
      else store.turns.push({ role: 'assistant', content: String(turn ?? ''), ts: Date.now(), steps: [] });
    } catch (error) {
      send({ type: 'error', text: String((error as Error)?.message ?? error) });
    } finally {
      busy.value = false;
      if (!res.writableEnded) res.end();
    }
    return;
  }

  json(res, 404, { error: 'not found', path });
}

/** 每次 reload 本模块都会变，用来验证路由确实换成了新的一份。 */
export const loadStamp = { at: Date.now(), pid: process.pid };
