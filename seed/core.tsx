// live runtime 的核心定义。整份文件在 globalThis 中作为普通脚本执行一次，
// 之后所有修改都由 eval 直接对同一个全局作用域完成，系统自动保存代码与 state。

// ---- 运行时依赖与 JSX 运行时（不进入 kernel，全部是运行时定义） ----

var liveHono = await import('hono');
var liveNodeServer = await import('@hono/node-server');
var liveJsxServer = await import('hono/jsx');
var liveJsxRenderer = await import('hono/jsx/dom/server');
var liveUnoCore = await import('@unocss/core');
var liveUnoWind = await import('@unocss/preset-wind3');
var liveUnoIcons = await import('@unocss/preset-icons');
var liveFs = await import('node:fs');
var livePath = await import('node:path');
var lucideIconsPath = __kernel.resolveModulePath('@iconify-json/lucide/icons.json');
var lucideIcons = (await import('@iconify-json/lucide/icons.json', { with: { type: 'json' } })).default;
var iconResolveRoot = livePath.resolve(livePath.dirname(lucideIconsPath), '..', '..', '..');

// kernel 的通用 TSX 转换会输出对 jsx / Fragment 的调用；工厂函数由运行时在这里注入。
var jsx = liveJsxServer.jsx;
var Fragment = liveJsxServer.Fragment;
var useState = liveJsxServer.useState;
var useEffect = liveJsxServer.useEffect;
var useRef = liveJsxServer.useRef;
var useMemo = liveJsxServer.useMemo;
var useCallback = liveJsxServer.useCallback;
var useReducer = liveJsxServer.useReducer;
var useContext = liveJsxServer.useContext;
var useLayoutEffect = liveJsxServer.useLayoutEffect;
var useId = liveJsxServer.useId;
var Hono = liveHono.Hono;
var renderToString = liveJsxRenderer.renderToString;

var LIVE_BASE_CSS =
  '*,::before,::after{box-sizing:border-box}' +
  'html,body,#app{margin:0;padding:0}' +
  'body{font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}' +
  'button,input,textarea{font:inherit;color:inherit;background:transparent;border:0;padding:0;margin:0}' +
  'button{cursor:pointer}button:disabled{cursor:default}';

var unoGenerator = await liveUnoCore.createGenerator({
  presets: [
    liveUnoWind.presetWind3(),
    liveUnoIcons.presetIcons({ collections: { lucide: lucideIcons }, collectionsNodeResolvePath: iconResolveRoot }),
  ],
  preflights: [{ getCSS: () => LIVE_BASE_CSS }],
});

var LIVE_PORT_DEFAULT = 43123;

// ---- 基础工具 ----

function serialize(value) {
  if (value === undefined) return null;
  if (typeof value === 'function') return '[Function ' + (value.name || 'anonymous') + ']';
  if (typeof value === 'bigint') return String(value) + 'n';
  if (typeof value === 'symbol') return value.toString();
  try {
    return JSON.parse(
      JSON.stringify(value, (_, v) => {
        if (typeof v === 'function') return '[Function ' + (v.name || 'anonymous') + ']';
        if (typeof v === 'bigint') return String(v) + 'n';
        if (typeof v === 'symbol') return v.toString();
        return v;
      }) ?? 'null',
    );
  } catch {
    return String(value);
  }
}

function truncate(text, max = 12000) {
  const s = String(text ?? '');
  return s.length > max ? s.slice(0, max) + `\n... (${s.length - max} chars truncated)` : s;
}

function sourceLines() {
  return __kernel.sourceView().split('\n');
}

function searchTool(args) {
  const pattern = String(args && args.pattern != null ? args.pattern : '');
  if (!pattern) return 'Error: pattern 不能为空';
  let re;
  try {
    re = new RegExp(pattern, 'i');
  } catch (error) {
    return 'Error: 无效正则: ' + (error && error.message ? error.message : error);
  }
  const context = Math.max(0, Math.min(10, Number(args && args.context != null ? args.context : 2) || 0));
  const lines = sourceLines();
  const hits = [];
  for (let i = 0; i < lines.length; i++) if (re.test(lines[i])) hits.push(i);
  if (!hits.length) return 'no matches';
  const shown = new Set();
  const out = [];
  for (const h of hits.slice(0, 80)) {
    const a = Math.max(0, h - context);
    const b = Math.min(lines.length - 1, h + context);
    for (let i = a; i <= b; i++) {
      if (shown.has(i)) continue;
      shown.add(i);
      out.push(`${String(i + 1).padStart(5, ' ')}| ${lines[i]}`);
    }
    out.push('--');
  }
  if (hits.length > 80) out.push(`... (${hits.length} matches total)`);
  return truncate(out.join('\n'));
}

function readTool(args) {
  const lines = sourceLines();
  const start = Math.max(1, Math.floor(Number(args && args.start_line != null ? args.start_line : 1)) || 1);
  if (start > lines.length) return `Error: start_line ${start} 超过总行数 ${lines.length}`;
  const requested = args && args.end_line != null ? Math.floor(Number(args.end_line)) - start + 1 : 200;
  const span = Math.max(1, Math.min(Number.isFinite(requested) ? requested : 200, 400));
  const end = Math.min(lines.length, start + span - 1);
  const out = [];
  for (let i = start; i <= end; i++) out.push(`${String(i).padStart(5, ' ')}| ${lines[i - 1]}`);
  if (end < lines.length) out.push(`... (${lines.length} lines total)`);
  return truncate(out.join('\n'));
}

async function evalTool(args) {
  const code = String(args && args.code != null ? args.code : '');
  if (!code.trim()) return 'Error: code 不能为空';
  const util = process.getBuiltinModule('node:util');
  const logs = [];
  const record = (...parts) => {
    logs.push(parts.map((x) => (typeof x === 'string' ? x : util.inspect(x, { depth: 4, breakLength: 120 }))).join(' '));
  };
  const original = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  console.log = record;
  console.info = record;
  console.warn = record;
  console.error = record;
  try {
    const value = await __kernel.run(code);
    const payload = { result: serialize(value) };
    if (logs.length) payload.logs = logs;
    return JSON.stringify(payload, null, 2);
  } catch (error) {
    const msg = error && error.message ? error.message : String(error);
    return `Error: ${msg}\n${error && error.stack ? error.stack : ''}${logs.length ? '\nlogs:\n' + logs.join('\n') : ''}`;
  } finally {
    console.log = original.log;
    console.info = original.info;
    console.warn = original.warn;
    console.error = original.error;
  }
}

var tools = [
  {
    type: 'function',
    function: {
      name: 'eval',
      description:
        '在当前全局运行时作用域执行 JS/TS/TSX 脚本（支持 JSX）。支持顶层 await；顶层 var/function 声明会直接创建或更新全局定义；最后一个表达式的值作为结果返回，Promise 会自动 await。没有顶层 return。代码与 state 由系统自动保存。',
      parameters: {
        type: 'object',
        properties: {
          code: { type: 'string', description: '要执行的顶层脚本/表达式（可含 JSX）' },
        },
        required: ['code'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search',
      description: '在当前运行时的源码视图中按正则逐行搜索，返回带行号的匹配行和上下文。',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string' },
          context: { type: 'integer', description: '上下文行数，默认 2' },
        },
        required: ['pattern'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read',
      description: '读取当前运行时源码视图的行片段，返回带行号的内容。',
      parameters: {
        type: 'object',
        properties: {
          start_line: { type: 'integer' },
          end_line: { type: 'integer' },
        },
        additionalProperties: false,
      },
    },
  },
];

// ---- 前端运行时：统一 Hono app + UnoCSS wind + 客户端 JSX ----

function definitionNameOf(value) {
  for (const item of __kernel.definitionsList()) {
    if (globalThis[item.name] === value) return item.name;
  }
  return null;
}

var CLIENT_PRELUDE =
  'import { jsx, Fragment, render as __liveMount, useState, useEffect, useRef, useMemo, useCallback, useReducer, useContext, useLayoutEffect, useId } from "/__live/vendor/hono/jsx/dom/index.js";\n';

function resolveAppFn(value) {
  if (typeof value !== 'function') return value;
  const name = value.name;
  if (!name) return value;
  const current = globalThis[name];
  if (current === value || typeof current !== 'function') return value;
  for (const item of __kernel.definitionsList()) {
    if (item.name === name) return current;
  }
  return value;
}

function clientScriptFor(component) {
  component = resolveAppFn(component);
  const name = definitionNameOf(component);
  if (!name) throw new Error('客户端组件必须是顶层具名定义');
  const source = __kernel.definitionSource(name);
  if (!source) throw new Error('找不到组件源码: ' + name);
  const js = __kernel.transform(source);
  return (
    CLIENT_PRELUDE +
    '\n' +
    js +
    '\n;__liveMount(jsx(' +
    name +
    ', {}), document.getElementById("app"));\n'
  );
}

async function unoCssText() {
  const source = __kernel.sourceView();
  const cache = globalThis.__liveUnoCache;
  if (cache && cache.source === source) return cache.css;
  const generated = await unoGenerator.generate(source);
  const css = generated.css;
  globalThis.__liveUnoCache = { source, css };
  return css;
}

function escapeHtmlText(value) {
  return String(value == null ? '' : value).replace(/[&<>"]/g, (ch) => {
    if (ch === '&') return '&amp;';
    if (ch === '<') return '&lt;';
    if (ch === '>') return '&gt;';
    return '&quot;';
  });
}

function htmlDocument(title, bodyHtml, bodyClass) {
  return (
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/>' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"/>' +
    '<title>' +
    escapeHtmlText(title) +
    '</title><link rel="stylesheet" href="/__live/uno.css"/></head>' +
    '<body class="' +
    escapeHtmlText(bodyClass || 'bg-neutral-50 text-slate-900') +
    '">' +
    bodyHtml +
    '</body></html>'
  );
}

function renderPage(title, body, options) {
  const content = typeof body === 'string' ? body : renderToString(body);
  const opts = options || {};
  return htmlDocument(
    title || 'live app',
    '<div id="app" class="' + escapeHtmlText(opts.appClass || '') + '">' + content + '</div>',
    opts.bodyClass || 'min-h-screen bg-neutral-50 text-slate-900 antialiased',
  );
}

function chatPageHtml() {
  return htmlDocument(
    'live runtime',
    '<div id="app"></div><script type="module" src="/__live/client/chat.js"></script>',
    'bg-neutral-50 text-slate-900 antialiased',
  );
}

function defineApp(options) {
  const opts = options || {};
  const name = String(opts.name || '').trim();
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(name)) {
    throw new Error('defineApp 需要合法的 name（字母、数字、连字符）');
  }
  const def = {
    ...opts,
    name,
    title: opts.title ? String(opts.title) : name,
    __liveApp: true,
  };
  const map = (globalThis.__liveApps ||= new Map());
  map.set(name, def);
  return def;
}

function liveAppMap() {
  return (globalThis.__liveApps ||= new Map());
}

function rebuildAppMap() {
  const map = new Map();
  for (const name of Object.getOwnPropertyNames(globalThis)) {
    if (name.startsWith('__') || name === 'state' || name === '__kernel') continue;
    const value = globalThis[name];
    if (value && typeof value === 'object' && value.__liveApp) map.set(value.name, value);
  }
  globalThis.__liveApps = map;
  return map;
}

function appPageHtml(def) {
  const name = encodeURIComponent(def.name);
  return htmlDocument(
    def.title || def.name,
    '<div id="app" class="min-h-screen"></div><script type="module" src="/__live/client/' +
      name +
      '.js"></script>',
    'min-h-screen bg-neutral-50 text-slate-900 antialiased',
  );
}

function ChatApp() {
  const [items, setItems] = useState([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [hasKey, setHasKey] = useState(null);
  const [keyInput, setKeyInput] = useState('');
  const [keyError, setKeyError] = useState('');
  const [savingKey, setSavingKey] = useState(false);

  const starters = [
    {
      icon: 'i-lucide-messages-square',
      title: '添加多对话功能',
      hint: '保存并切换多个对话',
      prompt:
        '请为当前对话界面添加多对话功能：每次打开应用先显示首页，首页列出历史对话；点击“新对话”清空当前内容并回到首页，在首页发送消息会开始一个新对话。每次对话都会自动保存，点击历史对话可以在不同对话之间切换并继续之前的话题。界面保持现在的浅色简洁风格。',
    },
    {
      icon: 'i-lucide-sparkles',
      title: '丰富 Agent 能力',
      hint: '联网搜索、文件和图片、语音输入',
      prompt:
        '请为 Agent 接入 DeepSeek 提供的联网搜索、文件和图片、语音输入能力，并完善对话框，让这些能力可以直接使用。',
    },
    {
      icon: 'i-lucide-list-todo',
      title: '做一个 TODO 应用',
      hint: '可实际使用的待办清单',
      prompt:
        '请做一个实际可用的 TODO 应用：可以添加待办、勾选完成和删除待办，刷新页面后数据仍然保留。界面使用浅色简洁风格，并在应用顶栏放一个返回 Agent 对话的入口。',
    },
    {
      icon: 'i-lucide-bomb',
      title: '做一个扫雷游戏',
      hint: '经典扫雷，可直接游玩',
      prompt:
        '请做一个可以直接在浏览器里玩的扫雷游戏：包含棋盘、地雷、旗子、剩余雷数和重新开始按钮，第一次点击不会踩雷，胜利或失败都有清楚提示。界面简洁美观，并在顶栏放一个返回 Agent 对话的入口。',
    },
  ];

  function rich(text) {
    const tokenRe = /(\*\*[^\n]+?\*\*|`[^`\n]+`|https?:\/\/[^\s<>"'`]+)/;
    const out = [];
    let rest = String(text == null ? '' : text);
    let key = 0;
    while (rest.length) {
      const m = tokenRe.exec(rest);
      if (!m) {
        out.push(rest);
        break;
      }
      if (m.index > 0) out.push(rest.slice(0, m.index));
      const raw = m[0];
      if (raw.startsWith('**') && raw.endsWith('**') && raw.length > 4) {
        out.push(
          <strong key={key++} class="font-semibold text-slate-900">
            {raw.slice(2, -2)}
          </strong>,
        );
      } else if (raw.startsWith('`') && raw.endsWith('`')) {
        out.push(
          <code key={key++} class="rounded bg-slate-100 px-1 py-0.5 font-mono text-[13px] text-slate-700">
            {raw.slice(1, -1)}
          </code>,
        );
      } else {
        const linkUrl = raw.replace(/[)\].,;!?*_`]+$/, '');
        const trailing = raw.slice(linkUrl.length);
        if (linkUrl) {
          out.push(
            <a key={key++} class="break-all text-blue-600 underline" href={linkUrl} target="_blank" rel="noreferrer">
              {linkUrl}
            </a>,
          );
        }
        if (trailing) out.push(trailing);
      }
      rest = rest.slice(m.index + raw.length);
    }
    return out;
  }

  useEffect(() => {
    let cancelled = false;
    fetch('/__live/api/history')
      .then((res) => res.json())
      .then((history) => {
        if (cancelled) return;
        if (Array.isArray(history)) {
          const list = [];
          for (const item of history) {
            if (!item || (item.role !== 'user' && item.role !== 'assistant') || !item.content) continue;
            list.push({ kind: item.role, text: String(item.content) });
          }
          setItems(list);
        }
        setLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch('/__live/api/config')
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled) setHasKey(!!(data && data.hasKey));
      })
      .catch(() => {
        if (!cancelled) setHasKey(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const el = document.getElementById('chat');
    if (el) el.scrollTop = el.scrollHeight;
  }, [items, busy]);

  useEffect(() => {
    const el = document.getElementById('input');
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(200, Math.max(24, el.scrollHeight)) + 'px';
  }, [input, items.length]);

  async function saveKey() {
    const value = keyInput.trim();
    if (!value || savingKey) return;
    setSavingKey(true);
    setKeyError('');
    try {
      const res = await fetch('/__live/api/config', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ apiKey: value }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data && data.error ? data.error : '保存失败');
      setHasKey(true);
      setKeyInput('');
    } catch (error) {
      setKeyError(String(error && error.message ? error.message : error));
    } finally {
      setSavingKey(false);
    }
  }

  async function sendMessage() {
    const text = input.trim();
    if (!text || busy || !loaded) return;
    const baseItems = items;
    const userItem = { kind: 'user', text };
    const turnItems = [];
    setItems([...baseItems, userItem]);
    setInput('');
    setBusy(true);
    const publish = () => setItems([...baseItems, userItem, ...turnItems.map((it) => ({ ...it }))]);
    let assistantSeen = false;
    let sawError = false;
    const handle = (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'event' && msg.event) {
        const ev = msg.event;
        if (ev.type === 'assistant') {
          const textValue = String(ev.text == null ? '' : ev.text);
          if (!textValue) return;
          assistantSeen = true;
          if (turnItems.length && turnItems[turnItems.length - 1].kind === 'assistant') {
            turnItems[turnItems.length - 1].text += '\n\n' + textValue;
          } else {
            turnItems.push({ kind: 'assistant', text: textValue });
          }
          publish();
        } else if (ev.type === 'error') {
          sawError = true;
          turnItems.push({ kind: 'error', text: String(ev.text == null ? '出错了' : ev.text) });
          publish();
        }
      } else if (msg.type === 'result') {
        const finalText = String(msg.text == null ? '' : msg.text);
        if (finalText) {
          if (finalText.startsWith('Error:')) {
            if (!sawError) {
              sawError = true;
              turnItems.push({ kind: 'error', text: finalText.replace(/^Error:\s*/, '') });
              publish();
            }
          } else if (!assistantSeen) {
            turnItems.push({ kind: 'assistant', text: finalText });
            publish();
          }
        }
      } else if (msg.type === 'error') {
        sawError = true;
        turnItems.push({ kind: 'error', text: String(msg.error || '请求失败') });
        publish();
      }
    };
    try {
      const res = await fetch('/__live/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ input: text }),
      });
      if (!res.ok || !res.body) throw new Error('请求失败: ' + res.status);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) handle(JSON.parse(line));
        }
      }
      if (buf.trim()) handle(JSON.parse(buf));
    } catch (error) {
      turnItems.push({ kind: 'error', text: String(error && error.message ? error.message : error) });
      publish();
    } finally {
      setBusy(false);
    }
  }

  function pickStarter(prompt) {
    setInput(prompt);
    setTimeout(() => {
      const el = document.getElementById('input');
      if (!el) return;
      el.focus();
      try {
        el.setSelectionRange(el.value.length, el.value.length);
      } catch {
        /* ignore */
      }
    }, 0);
  }

  const sendDisabled = busy || !loaded || !input.trim();

  const composer = (
    <div class="flex items-end gap-2 rounded-3xl border border-slate-200 bg-white px-4 py-3 shadow-[0_4px_20px_rgba(15,23,42,0.06)] focus-within:border-slate-300">
      <textarea
        id="input"
        rows={1}
        value={input}
        disabled={busy || !loaded}
        placeholder="例如：做一个番茄钟计时器"
        spellcheck={false}
        class="max-h-48 min-h-6 flex-1 resize-none border-0 bg-transparent p-0 text-[15px] leading-6 text-slate-900 outline-none placeholder:text-slate-400 disabled:opacity-50"
        onInput={(event) => setInput(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            sendMessage();
          }
        }}
      ></textarea>
      <button
        id="send"
        type="button"
        disabled={sendDisabled}
        class="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-slate-900 text-lg leading-none text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-20"
        onClick={() => sendMessage()}
      >
        ↑
      </button>
    </div>
  );

  if (items.length === 0) {
    return (
      <div class="flex min-h-screen flex-col items-center justify-center bg-neutral-50 px-4 py-10 text-slate-900">
        <div class="w-full max-w-2xl">
          <div class="mb-8 flex justify-center">
            <div class="grid h-12 w-12 place-items-center rounded-2xl bg-slate-900 text-2xl font-bold text-white">λ</div>
          </div>
          {composer}
          {hasKey === false ? (
            <div class="mt-4 rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-sm">
              <div class="text-sm font-medium text-slate-800">配置 DeepSeek API Key</div>
              <div class="mt-1 text-xs text-slate-400">填写后保存在本机，之后启动无需再填。</div>
              <div class="mt-3 flex gap-2">
                <input
                  id="api-key"
                  type="password"
                  value={keyInput}
                  placeholder="sk-..."
                  autocomplete="off"
                  class="min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none placeholder:text-slate-400 focus:border-slate-300"
                  onInput={(event) => setKeyInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      saveKey();
                    }
                  }}
                ></input>
                <button
                  id="save-key"
                  type="button"
                  disabled={savingKey || !keyInput.trim()}
                  class="rounded-xl bg-slate-900 px-4 py-2 text-sm text-white disabled:opacity-30"
                  onClick={() => saveKey()}
                >
                  {savingKey ? '保存中…' : '保存'}
                </button>
              </div>
              {keyError ? <div class="mt-2 text-xs text-red-600">{keyError}</div> : null}
            </div>
          ) : null}
          <div class="mt-8 flex flex-col gap-1">
            {starters.map((item, index) => (
              <button
                key={index}
                type="button"
                class="flex items-center gap-3 rounded-xl border-0 bg-transparent px-3 py-3 text-left transition hover:bg-slate-100"
                onClick={() => pickStarter(item.prompt)}
              >
                <span class={'h-4 w-4 shrink-0 text-slate-400 ' + item.icon}></span>
                <span class="min-w-0">
                  <span class="block text-sm font-medium text-slate-800">{item.title}</span>
                  <span class="block text-xs text-slate-400">{item.hint}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div class="flex h-screen flex-col bg-neutral-50 text-slate-900">
      <main id="chat" class="flex-1 overflow-y-auto px-4 py-8">
        <div class="mx-auto flex max-w-2xl flex-col gap-5">
          {items.map((item, index) => {
            if (item.kind === 'user') {
              return (
                <div
                  key={index}
                  class="msg user ml-auto max-w-[85%] whitespace-pre-wrap rounded-3xl bg-slate-100 px-4 py-2.5 text-[15px] leading-6 text-slate-900"
                >
                  {rich(item.text)}
                </div>
              );
            }
            if (item.kind === 'error') {
              return (
                <div
                  key={index}
                  class="msg error max-w-full whitespace-pre-wrap rounded-2xl border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700"
                >
                  {rich(item.text)}
                </div>
              );
            }
            return (
              <div
                key={index}
                class="msg assistant max-w-full whitespace-pre-wrap px-1 text-[15px] leading-7 text-slate-800"
              >
                {rich(item.text)}
              </div>
            );
          })}
          {busy ? <div class="px-1 text-sm text-slate-400">…</div> : null}
        </div>
      </main>
      <footer class="shrink-0 bg-neutral-50 px-4 pb-6 pt-2">
        <div class="mx-auto max-w-2xl">{composer}</div>
      </footer>
    </div>
  );
}

function sessionMessages() {
  const session = (globalThis.__liveSession ||= { messages: [] });
  if (!Array.isArray(session.messages)) session.messages = [];
  return session.messages;
}

function historyList() {
  const list = sessionMessages();
  const out = [];
  for (const m of list) {
    if (!m) continue;
    if (m.role === 'user') {
      out.push({ role: 'user', content: typeof m.content === 'string' ? m.content : serialize(m.content) });
    } else if (m.role === 'assistant' && m.content) {
      out.push({ role: 'assistant', content: String(m.content) });
    }
  }
  return out;
}

function JSON_HEADERS(extra) {
  return { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache', ...(extra || {}) };
}

function JS_HEADERS() {
  return { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' };
}

function chatResponse(c, body) {
  const sessionNow = globalThis.__liveSession;
  if (sessionNow && sessionNow.inAsk) {
    return new Response(
      JSON.stringify({ type: 'error', error: '当前正在处理一轮对话，请等待完成。' }) + '\n',
      {
        status: 409,
        headers: { 'content-type': 'application/x-ndjson; charset=utf-8' },
      },
    );
  }
  const encoder = new TextEncoder();
  const input = String(body && body.input != null ? body.input : '');
  const stream = new ReadableStream({
    async start(controller) {
      const send = (obj) => {
        try {
          controller.enqueue(encoder.encode(JSON.stringify(obj) + '\n'));
        } catch {
          /* client disconnected */
        }
      };
      const web = globalThis.__web;
      const prev = web && web.askChain ? web.askChain : Promise.resolve();
      const run = prev
        .catch(() => {})
        .then(async () => {
          try {
            const result = await ask(input, { onEvent: (event) => send({ type: 'event', event }) });
            send({ type: 'result', text: String(result) });
          } catch (error) {
            send({ type: 'error', error: String(error && error.message ? error.message : error) });
          }
        });
      if (web) web.askChain = run.catch(() => {});
      await run;
      try {
        controller.close();
      } catch {
        /* ignore */
      }
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-cache' },
  });
}

function serveHonoVendor(c) {
  const marker = '/__live/vendor/hono/';
  const reqPath = c.req.path;
  if (!reqPath.startsWith(marker)) return c.text('not found', 404);
  const rel = reqPath.slice(marker.length);
  if (!rel || rel.includes('..') || livePath.isAbsolute(rel)) return c.text('not found', 404);
  const entry = __kernel.resolveModulePath('hono/jsx/dom');
  const distDir = livePath.resolve(livePath.dirname(entry), '..', '..');
  const file = livePath.resolve(distDir, rel);
  if (!file.startsWith(distDir + livePath.sep)) return c.text('not found', 404);
  if (!liveFs.existsSync(file)) return c.text('not found', 404);
  return c.body(liveFs.readFileSync(file, 'utf8'), 200, JS_HEADERS());
}

async function dispatchApp(c, name) {
  const def = liveAppMap().get(name);
  if (!def) return c.text('app not found: ' + name, 404);
  let sub;
  try {
    sub = new Hono();
    const routes = resolveAppFn(def.routes);
    const component = resolveAppFn(def.component);
    if (typeof routes === 'function') await routes(sub);
    if (typeof component === 'function') {
      sub.get('/', (ctx) => ctx.html(appPageHtml(def)));
    }
  } catch (error) {
    return c.text('app setup error: ' + String(error && error.message ? error.message : error), 500);
  }
  const raw = c.req.raw;
  const url = new URL(raw.url);
  const prefix = '/apps/' + name;
  const pathname = c.req.path;
  const rest = pathname.startsWith(prefix + '/') ? pathname.slice(prefix.length + 1) : '';
  url.pathname = '/' + rest;
  const init = { method: raw.method, headers: raw.headers };
  if (raw.method !== 'GET' && raw.method !== 'HEAD') {
    init.body = raw.body;
    init.duplex = 'half';
  }
  const request = new Request(url.toString(), init);
  try {
    return await sub.fetch(request);
  } catch (error) {
    return c.text('app error: ' + String(error && error.message ? error.message : error), 500);
  }
}

function buildWebApp() {
  const app = new Hono();
  app.get('/', (c) => c.html(chatPageHtml()));
  app.get('/__live/uno.css', async (c) =>
    c.body(await unoCssText(), 200, {
      'content-type': 'text/css; charset=utf-8',
      'cache-control': 'no-cache',
    }),
  );
  app.get('/__live/api/history', (c) => c.json(historyList(), 200, JSON_HEADERS()));
  app.get('/__live/api/config', (c) => c.json({ hasKey: !!readApiKey() }, 200, JSON_HEADERS()));
  app.post('/__live/api/config', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      saveApiKey(body && body.apiKey);
      return c.json({ hasKey: true }, 200, JSON_HEADERS());
    } catch (error) {
      return c.json({ error: String(error && error.message ? error.message : error) }, 400, JSON_HEADERS());
    }
  });
  app.post('/__live/api/chat', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const session = globalThis.__liveSession;
    if (session && session.inAsk) {
      return c.body(
        JSON.stringify({ type: 'error', error: '当前正在处理一轮对话，请等待完成。' }) + '\n',
        409,
        { 'content-type': 'application/x-ndjson; charset=utf-8' },
      );
    }
    return chatResponse(c, body);
  });
  app.get('/__live/client/chat.js', (c) => {
    try {
      return c.body(clientScriptFor(ChatApp), 200, JS_HEADERS());
    } catch (error) {
      return c.text(String(error && error.message ? error.message : error), 500);
    }
  });
  app.get('/__live/client/:file', (c) => {
    const file = c.req.param('file');
    if (!file.endsWith('.js')) return c.text('not found', 404);
    const name = file.slice(0, -3);
    const def = liveAppMap().get(name);
    const component = def && resolveAppFn(def.component);
    if (!def || typeof component !== 'function') return c.text('not found', 404);
    try {
      return c.body(clientScriptFor(component), 200, JS_HEADERS());
    } catch (error) {
      return c.text(String(error && error.message ? error.message : error), 400);
    }
  });
  app.get('/__live/vendor/hono/*', (c) => serveHonoVendor(c));
  app.get('/apps/:name', (c) => {
    const name = c.req.param('name');
    const search = new URL(c.req.url).search || '';
    return c.redirect('/apps/' + encodeURIComponent(name) + '/' + search, 302);
  });
  app.all('/apps/:name/*', (c) => dispatchApp(c, c.req.param('name')));
  return app;
}

function liveBaseUrl() {
  const web = globalThis.__web;
  if (web && web.url) return web.url;
  const rawPort = process.env.LIVE_PORT;
  const port = rawPort != null && rawPort !== '' ? Number(rawPort) : LIVE_PORT_DEFAULT;
  return 'http://127.0.0.1:' + (port || LIVE_PORT_DEFAULT);
}

function appUrl(name) {
  return liveBaseUrl() + '/apps/' + encodeURIComponent(String(name || '')) + '/';
}

async function boot() {
  if (globalThis.__web && globalThis.__web.server) return globalThis.__web;
  const initialApp = buildWebApp();
  const initialSource = __kernel.definitionSource('buildWebApp') || '';
  const rawPort = process.env.LIVE_PORT;
  const port = rawPort != null && rawPort !== '' ? Number(rawPort) : LIVE_PORT_DEFAULT;
  const info = await new Promise((resolve, reject) => {
    const server = liveNodeServer.serve(
      {
        fetch: async (request, env, ctx) => {
          const web = globalThis.__web;
          const source = __kernel.definitionSource('buildWebApp') || '';
          if (web && web.appSource !== source) {
            try {
              web.app = buildWebApp();
              web.appSource = source;
            } catch (error) {
              return new Response(
                'web app build error: ' + String(error && error.message ? error.message : error),
                { status: 500 },
              );
            }
          }
          const active = web && web.app ? web.app : initialApp;
          return await active.fetch(request, env, ctx);
        },
        hostname: '127.0.0.1',
        port,
        overrideGlobalObjects: false,
      },
      () => {
        const address = server.address();
        const actualPort = typeof address === 'object' && address ? address.port : port;
        resolve({ server, port: actualPort });
      },
    );
    server.on('error', reject);
  });
  globalThis.__web = {
    app: initialApp,
    appSource: initialSource,
    server: info.server,
    port: info.port,
    url: 'http://127.0.0.1:' + info.port,
    askChain: Promise.resolve(),
  };
  console.log('[live] web app: ' + globalThis.__web.url);
  return globalThis.__web;
}

// ---- API Key 配置（保存在数据目录 api-key.txt，不需要环境变量） ----

function apiKeyPath() {
  return livePath.join(__kernel.dataDir, 'api-key.txt');
}

function readApiKey() {
  const envKey = process.env.DEEPSEEK_API_KEY;
  if (envKey && String(envKey).trim()) return String(envKey).trim();
  try {
    const key = liveFs.readFileSync(apiKeyPath(), 'utf8').replace(/^\uFEFF/, '').trim();
    if (key) return key;
  } catch {
    /* not configured yet */
  }
  return '';
}

function saveApiKey(value) {
  const key = String(value == null ? '' : value).trim();
  if (!key) throw new Error('API Key 不能为空');
  liveFs.mkdirSync(livePath.dirname(apiKeyPath()), { recursive: true });
  liveFs.writeFileSync(apiKeyPath(), key, { encoding: 'utf8', mode: 0o600 });
  process.env.DEEPSEEK_API_KEY = key;
  return true;
}

// ---- agent 循环 ----

function getSystemPrompt() {
  return `你是运行在 live runtime 中的编程 agent。整个系统只有一个持久全局作用域 globalThis；没有文件模块、没有 import/export、没有 define/save 工具。

运行时约定：
- 所有持久定义都是当前全局作用域里的顶层 var/function；用 eval 直接执行代码即可创建或更新定义，已有函数会立即看到新的全局绑定。每个定义会保留原始 TypeScript/TSX 源码（类型注解、注释、JSX），系统以完整源码快照保存应用。测试/验证代码里的临时变量尽量写在 async IIFE 或块作用域内，避免顶层 var 污染持久定义；也可以调用 removeDefs(["名字"]) 清理临时定义。
- eval 原生支持顶层 await 和 JSX/TSX。JSX 自动转换为对运行时全局工厂 jsx / Fragment 的调用；客户端组件可直接使用 hooks：useState、useEffect、useRef、useMemo、useCallback、useReducer、useContext、useLayoutEffect、useId。可以用 await 表达式或 await import("node:...")/import("npm:包名@版本")；Hono、@hono/node-server、UnoCSS 已在运行时可用，直接 import("hono") 等即可。没有顶层 return；最后一个表达式的值作为结果返回，Promise 会自动 await。需要 Node 内置模块也可同步用 process.getBuiltinModule("node:...")。
- 持久定义使用顶层 var / function；顶层 let/const 可在当前会话使用和重声明，但不进入 globalThis，也不会写入 image。不要写 import/export 声明。
- 不要把模块对象、native/bound 函数、闭包隐藏状态作为全局定义；可持久数据放 state，函数保持对外部全局名/state 的引用。
- 代码（全局函数源码）与 state 由系统自动捕获并保存，重启后自动恢复；不要尝试手动保存文件。默认没有对话记忆：对话消息只保存在当前进程内存里（sessionMessages() / globalThis.__liveSession），关闭或重启即丢失；如果用户要求保存对话或多对话功能，需要自行把对话保存到 state 或其他持久位置。
- state 是运行时状态，独立于应用快照保存；current 工作源码每次 eval 自动更新（崩溃恢复用），历史快照在每轮用户对话结束时自动生成（仅当定义源码有变化时），也可在 eval 中调用 snapshot(note?) 主动保存检查点。可以用 appVersions() 查看快照列表，用 await rollbackApp(revision?) 回滚应用源码（缺省回滚到上一版）；回滚不会改动 state。
- 不要覆盖保留名 state、__kernel、__kernel_stash、任何 Node/JS 标准全局。实现新功能时可以扩展或重定义运行时已有定义（例如 ChatApp、ask、complete、tools、historyList 等）：修改前先用 search/read 了解现有实现，保持统一 Web 运行约定并用 eval 验证；修改 ChatApp 时仍需保持它是顶层具名定义、组件体自包含（辅助函数写在组件内部，使用 hooks / 浏览器 API / 新增的 HTTP 接口）。

统一应用开发规范（必须遵守）：
- 所有应用都注册到运行时唯一的 Hono app 上，统一由单个端口提供；禁止创建 node:http 服务、禁止监听其他端口、禁止自己写聊天页面或文件型前端。前端由运行时提供：http://127.0.0.1:43123/ 是聊天界面（ChatApp），/apps/<name>/ 是应用，UnoCSS wind 原子类由 /__live/uno.css 自动生成并注入页面。
- 每个应用定义一个顶层 var，用 defineApp 注册：
  var myApp = defineApp({
    name: 'my-app',                 // 必填，字母/数字/连字符，决定路径 /apps/my-app/
    title: '我的应用',
    component: MyView,              // 可选：客户端交互组件，顶层具名函数定义
    routes: (app) => {              // 可选：在该应用前缀下注册 Hono 路由（API / 额外页面）
      app.get('/api/data', (c) => c.json({ ok: true }));
    }
  });
- component 必须是顶层具名定义，且组件体自包含：只能在内部定义辅助函数，不能引用其他运行时全局变量；可以用的外部名字只有 jsx、Fragment、hooks 和标准浏览器 API（fetch、document、window 等）。需要服务端数据时在组件内用 useEffect + fetch('/apps/<name>/api/...')；需要持久化数据时在 routes 的 API 里读写 state。
- 样式直接写 UnoCSS wind 原子类，默认界面使用浅色简洁风格，例如 class="flex items-center gap-2 rounded-xl border border-slate-200 bg-white p-4 text-slate-900"；不要写 CSS 文件或大段自定义样式。界面不要使用 emoji，图标用 Lucide 图标类（如 i-lucide-plus、i-lucide-flag、i-lucide-arrow-left）。
- 回复用户时用 appUrl('my-app') 得到完整地址（形如 http://127.0.0.1:43123/apps/my-app/），方便直接点击打开。应用内可以在顶栏放返回 Agent 对话的链接（href="/"）；纯服务端渲染页面可用 c.html(renderPage('标题', <Page />))，其中 Page 是使用 JSX 的普通函数。
- 创建或修改后用 fetch(appUrl('my-app'))、fetch(appUrl('my-app') + 'api/...') 等验证页面和接口，再回复 URL。
- 实现联网搜索、文件/图片、语音等能力时，直接调用 DeepSeek 提供的对应功能。API Key 可用 readApiKey() 读取，当前模型名在 process.env.DEEPSEEK_MODEL（默认 deepseek-chat），端点在 process.env.DEEPSEEK_ENDPOINT。
- 所有应用共享同一个端口和同一个 Hono app；不要为每个应用单独 listen 端口。如果修改 buildWebApp，保留 /__live/api/config 等基础路由（页面通过它读取/保存 API Key 配置）；修改 buildWebApp 后新路由会在下一次请求自动生效，不需要手动重启服务。不要在 eval 中调用 /__live/api/chat、chatResponse() 或 ask() 测试自己（会嵌套当前对话），也不要用桩函数覆盖 ask/chatResponse 做测试；用普通 GET/API 路由验证。

工具：
- eval(code)：在全局作用域执行脚本，返回最后一个表达式的结果（Promise 自动 await）；这是修改定义和测试的主要方式。
- search(pattern, context?)：在当前运行时源码视图中搜索。
- read(start_line?, end_line?)：读取源码视图的行片段。

只保留必要的定义；修改后直接调用测试，系统会自动持久化。`;
}

async function complete(messages, toolDefs) {
  const apiKey = readApiKey();
  if (!apiKey) throw new Error('尚未配置 DeepSeek API Key，请在首页填写。');
  const endpoint = process.env.DEEPSEEK_ENDPOINT || 'https://api.deepseek.com/chat/completions';
  const model = process.env.DEEPSEEK_MODEL || 'deepseek-chat';
  const body = { model, messages };
  if (toolDefs && toolDefs.length) {
    body.tools = toolDefs;
    body.tool_choice = 'auto';
  }
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + apiKey },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error('DeepSeek API ' + response.status + ': ' + text);
  const data = JSON.parse(text);
  const message = data && data.choices && data.choices[0] && data.choices[0].message;
  if (!message) throw new Error('unexpected DeepSeek response: ' + text.slice(0, 300));
  return message;
}

async function invoke(name, rawArgs) {
  let args = {};
  try {
    args = rawArgs ? JSON.parse(rawArgs) : {};
  } catch (error) {
    return `Error: invalid JSON arguments: ${error && error.message ? error.message : error}`;
  }
  switch (name) {
    case 'eval':
      return await evalTool(args);
    case 'search':
      return searchTool(args);
    case 'read':
      return readTool(args);
    default:
      return 'Error: unknown tool ' + name;
  }
}

async function ask(input, options) {
  const onEvent = options && typeof options.onEvent === 'function' ? options.onEvent : null;
  const emit = (event) => {
    if (!onEvent) return;
    try {
      onEvent(event);
    } catch {
      /* 监听者错误不影响对话 */
    }
  };
  const session = (globalThis.__liveSession ||= { messages: [] });
  if (session.inAsk) throw new Error('当前正在处理一轮对话，不能嵌套调用 ask');
  session.inAsk = true;
  const messages = sessionMessages();
  const system = { role: 'system', content: getSystemPrompt() };
  if (messages[0] && messages[0].role === 'system') messages[0] = system;
  else messages.unshift(system);
  messages.push({ role: 'user', content: String(input == null ? '' : input) });
  try {
    for (;;) {
      const message = await complete(messages, tools);
      const assistant = { role: 'assistant', content: message.content || '' };
      if (message.tool_calls && message.tool_calls.length) assistant.tool_calls = message.tool_calls;
      messages.push(assistant);
      if (message.content) {
        console.log('\nassistant> ' + message.content);
        emit({ type: 'assistant', text: String(message.content) });
      }
      if (!message.tool_calls || !message.tool_calls.length) return message.content || '';
      for (const call of message.tool_calls) {
        const name = call && call.function && call.function.name ? call.function.name : 'unknown';
        const args = String(call && call.function && call.function.arguments ? call.function.arguments : '{}');
        console.log(`  -> ${name} ${args.slice(0, 240)}`);
        emit({ type: 'tool_call', name, args });
        let result;
        try {
          result = String(await invoke(name, args));
        } catch (error) {
          result = 'tool error: ' + (error && error.message ? error.message : error);
        }
        emit({ type: 'tool_result', name, text: result });
        messages.push({ role: 'tool', tool_call_id: call.id, content: result });
      }
    }
  } catch (error) {
    const msg = error && error.message ? error.message : String(error);
    console.error('\nError: ' + msg);
    emit({ type: 'error', text: msg });
    return 'Error: ' + msg;
  } finally {
    session.inAsk = false;
    try {
      __kernel.snapshotIfChanged('turn: ' + String(input == null ? '' : input).slice(0, 80));
    } catch {
      /* ignore snapshot failure */
    }
  }
}

function snapshot(note) {
  return __kernel.snapshot(String(note || ''), false);
}

function appVersions() {
  return __kernel.appVersions();
}

async function rollbackApp(revision) {
  const result = await __kernel.rollbackApp(revision);
  rebuildAppMap();
  return result;
}

function removeDefs(names) {
  const removed = __kernel.deleteDefinitions(Array.isArray(names) ? names : [names]);
  rebuildAppMap();
  return removed;
}

async function main() {
  const readline = process.getBuiltinModule('node:readline/promises');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  let closed = false;
  rl.on('close', () => {
    closed = true;
  });
  console.log('live runtime ready（Ctrl+D 退出）');
  rl.setPrompt('you> ');
  rl.prompt();
  try {
    for await (const line of rl) {
      if (line.trim()) await ask(line.trim());
      if (!closed) rl.prompt();
    }
  } finally {
    rl.close();
  }
}

function bridgeMain() {
  const send = (payload) => {
    try {
      if (typeof process.send === 'function') process.send(payload);
    } catch {
      /* ignore */
    }
  };
  let chain = Promise.resolve();
  process.on('message', (msg) => {
    if (!msg || typeof msg !== 'object') return;
    const id = msg.id;
    if (msg.type === 'ask') {
      chain = chain
        .then(async () => {
          const result = await ask(String(msg.input == null ? '' : msg.input), {
            onEvent: (event) => send({ id, type: 'event', event }),
          });
          send({ id, type: 'result', text: String(result) });
        })
        .catch((error) => {
          send({ id, type: 'error', error: String(error && error.message ? error.message : error) });
        });
    } else if (msg.type === 'history') {
      send({ id, type: 'reply', data: historyList() });
    } else if (msg.type === 'versions') {
      send({ id, type: 'reply', data: appVersions() });
    } else if (msg.type === 'rollback') {
      rollbackApp(msg.revision)
        .then((data) => send({ id, type: 'reply', data }))
        .catch((error) => send({ id, type: 'error', error: String(error && error.message ? error.message : error) }));
    } else if (msg.type === 'ping') {
      send({ id, type: 'reply', data: 'pong' });
    }
  });
  send({
    type: 'ready',
    pid: process.pid,
    url: globalThis.__web && globalThis.__web.url ? globalThis.__web.url : '',
  });
}
