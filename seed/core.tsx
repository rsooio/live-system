// live runtime 的核心定义。整份文件在 globalThis 中作为普通脚本执行一次，
// 之后所有修改都由 eval 直接对同一个全局作用域完成，系统自动保存代码与 state。
// 运行时宿主是 NW.js：主进程(Node 上下文)拥有全部状态与 React 组件，后台页唯一 React root 用 portal 渲染所有窗口。

// ---- 运行时依赖 ----

var liveReact = await import('react');
var liveRefresh = await import('react-refresh/runtime');
var liveRefreshApi = liveRefresh.default && typeof liveRefresh.default.register === 'function' ? liveRefresh.default : liveRefresh;
var liveMarkedModule = await import('marked');
var liveMarked = liveMarkedModule.marked || liveMarkedModule.default || liveMarkedModule;
liveMarked.use({
  extensions: [
    {
      name: 'liveLink',
      level: 'inline',
      start(src) {
        return src.indexOf('live://');
      },
      tokenizer(src) {
        const match = /^live:\/\/[^\s<>"'`)]+/.exec(src);
        if (match) return { type: 'liveLink', raw: match[0], href: match[0], text: match[0] };
      },
      renderer(token) {
        return `<a href="${token.href}">${token.text}</a>`;
      },
    },
  ],
});
var liveUnoCore = await import('@unocss/core');
var liveUnoWind = await import('@unocss/preset-wind3');
var liveUnoIcons = await import('@unocss/preset-icons');
var liveFs = await import('node:fs');
var livePath = await import('node:path');
var lucideIconsPath = __kernel.resolveModulePath('@iconify-json/lucide/icons.json');
var lucideIcons = (await import('@iconify-json/lucide/icons.json', { with: { type: 'json' } })).default;
var iconResolveRoot = livePath.resolve(livePath.dirname(lucideIconsPath), '..', '..', '..');

var React = liveReact.default || liveReact;

// ---- JSX / React hooks（内核 TSX 转换输出对 jsx / Fragment 的调用） ----

function jsx(tag, props, ...children) {
  let p = props ? { ...props } : null;
  if (p) {
    if ('class' in p) {
      if (p.className === undefined) p.className = p.class;
      delete p.class;
    }
    if ('for' in p) {
      if (p.htmlFor === undefined) p.htmlFor = p.for;
      delete p.for;
    }
    if ('spellcheck' in p) {
      p.spellCheck = p.spellcheck;
      delete p.spellcheck;
    }
    if ('autocomplete' in p) {
      p.autoComplete = p.autocomplete;
      delete p.autocomplete;
    }
    if ('readonly' in p) {
      p.readOnly = p.readonly;
      delete p.readonly;
    }
    if ('maxlength' in p) {
      p.maxLength = p.maxlength;
      delete p.maxlength;
    }
    if ('tabindex' in p) {
      p.tabIndex = p.tabindex;
      delete p.tabindex;
    }
    if ('onDblClick' in p) {
      p.onDoubleClick = p.onDblClick;
      delete p.onDblClick;
    }
  }
  if (children.length === 0) return React.createElement(tag, p);
  return React.createElement(tag, p, ...children);
}

var Fragment = React.Fragment;
var useState = React.useState;
var useEffect = React.useEffect;
var useRef = React.useRef;
var useMemo = React.useMemo;
var useCallback = React.useCallback;
var useReducer = React.useReducer;
var useContext = React.useContext;
var useLayoutEffect = React.useLayoutEffect;
var useId = React.useId;
var useSyncExternalStore = React.useSyncExternalStore;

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
    if (typeof nw !== 'undefined') {
      try {
        await refreshRuntimeUI();
      } catch {
        /* 样式/窗口刷新失败不影响 eval 结果 */
      }
    }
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

// ---- 集中式状态管理（runtime 持有，React 只订阅和渲染） ----

function sessionState() {
  const s = (globalThis.__liveSession ||= { messages: [] });
  if (!Array.isArray(s.messages)) s.messages = [];
  if (!Array.isArray(s.items)) {
    s.items = [];
    for (const m of s.messages) {
      if (!m) continue;
      if (m.role === 'user' && m.content) s.items.push({ kind: 'user', text: String(m.content) });
      else if (m.role === 'assistant' && m.content) s.items.push({ kind: 'assistant', text: String(m.content) });
    }
  }
  if (typeof s.input !== 'string') s.input = '';
  if (typeof s.busy !== 'boolean') s.busy = false;
  if (s.hasKey === undefined) s.hasKey = !!readApiKey();
  if (typeof s.keyInput !== 'string') s.keyInput = '';
  if (typeof s.keyError !== 'string') s.keyError = '';
  if (typeof s.savingKey !== 'boolean') s.savingKey = false;
  if (typeof s.status !== 'string') s.status = '';
  return s;
}

var liveStore = (() => {
  const listeners = new Set();
  let version = 0;
  function getSession() {
    return sessionState();
  }
  function flush() {
    version++;
    for (const fn of [...listeners]) {
      try {
        fn();
      } catch {
        /* ignore subscriber errors */
      }
    }
  }
  function dispatch(name, updater, payload) {
    const session = getSession();
    const result = typeof updater === 'function' ? updater({ state, session }, payload) : undefined;
    flush();
    return result;
  }
  return {
    get state() {
      return state;
    },
    get session() {
      return getSession();
    },
    getSnapshot: () => version,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispatch,
    update(mutator) {
      return dispatch('state/update', () => (typeof mutator === 'function' ? mutator(state) : undefined));
    },
    updateSession(mutator) {
      return dispatch('session/update', () => (typeof mutator === 'function' ? mutator(getSession()) : undefined));
    },
  };
})();

function useStore(selector) {
  useSyncExternalStore(liveStore.subscribe, liveStore.getSnapshot, liveStore.getSnapshot);
  const snapshot = { state, session: liveStore.session };
  return typeof selector === 'function' ? selector(snapshot) : snapshot;
}

function useLive() {
  useStore();
  return state;
}

function useSession() {
  useStore();
  return liveStore.session;
}

function updateLive(mutator, name) {
  return liveStore.update(mutator, name);
}

function updateSession(mutator, name) {
  return liveStore.updateSession(mutator, name);
}

// ---- UnoCSS（wind + Lucide 图标） ----

var LIVE_BASE_CSS =
  '*,::before,::after{box-sizing:border-box}' +
  'html,body,#root{margin:0;padding:0;height:100%}' +
  'body{font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}' +
  'h1,h2,h3,h4,h5,h6{font-size:inherit;font-weight:inherit;margin:0}' +
  'p,figure,blockquote,pre,hr{margin:0}' +
  'ul,ol{margin:0;padding:0;list-style:none}' +
  'a{color:inherit;text-decoration:inherit}' +
  'button,input,textarea{font:inherit;color:inherit;background:transparent;border:0;padding:0;margin:0}' +
  'button{cursor:pointer}button:disabled{cursor:default}' +
  '.chat-md h1{font-size:20px;font-weight:600;margin:0}' +
  '.chat-md h2{font-size:17px;font-weight:600;margin:0}' +
  '.chat-md h3,.chat-md h4{font-size:15px;font-weight:600;margin:0}' +
  '.chat-md p{margin:0}' +
  '.chat-md ul,.chat-md ol{margin:0;padding-left:20px}' +
  '.chat-md ul{list-style:disc}.chat-md ol{list-style:decimal}' +
  '.chat-md li{margin:2px 0}' +
  '.chat-md a{color:#2563eb;text-decoration:underline}' +
  '.chat-md code{background:#f1f5f9;border-radius:4px;padding:1px 4px;font-size:13px;font-family:ui-monospace,monospace}' +
  '.chat-md pre{background:#0f172a;color:#f8fafc;border-radius:12px;padding:16px;overflow-x:auto;font-size:12px;line-height:1.6}' +
  '.chat-md pre code{background:transparent;padding:0;color:inherit}' +
  '.chat-md blockquote{border-left:2px solid #cbd5e1;padding-left:12px;color:#475569}' +
  '.chat-md table{border-collapse:collapse;width:100%;font-size:14px}' +
  '.chat-md th,.chat-md td{border:1px solid #e2e8f0;padding:6px 10px;text-align:left}' +
  '.chat-md th{background:#f8fafc;font-weight:500}' +
  '.chat-md hr{border:0;border-top:1px solid #e2e8f0}';

var unoGenerator = await liveUnoCore.createGenerator({
  presets: [
    liveUnoWind.presetWind3(),
    liveUnoIcons.presetIcons({ collections: { lucide: lucideIcons }, collectionsNodeResolvePath: iconResolveRoot }),
  ],
  preflights: [{ getCSS: () => LIVE_BASE_CSS }],
});

async function unoCssText() {
  const source = __kernel.sourceView();
  const cache = globalThis.__liveUnoCache;
  if (cache && cache.source === source) return cache.css;
  const generated = await unoGenerator.generate(source);
  const css = generated.css;
  globalThis.__liveUnoCache = { source, css };
  return css;
}

// ---- 应用注册与 NW.js 窗口 ----

var WINDOW_HTML = 'src/window.html';
var liveWindows = new Map();

function findLiveWindow(name) {
  for (const [win, info] of liveWindows) if (info.name === name) return win;
  return null;
}

function liveAppMap() {
  const map = new Map();
  for (const name of Object.getOwnPropertyNames(globalThis)) {
    if (name.startsWith('__') || name === 'state' || name === '__kernel') continue;
    const value = globalThis[name];
    if (value && typeof value === 'object' && value.__liveApp) map.set(value.name, value);
  }
  return map;
}

function defineApp(options) {
  const opts = options || {};
  const name = String(opts.name || '').trim();
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(name)) {
    throw new Error('defineApp 需要合法的 name（字母、数字、连字符）');
  }
  return { ...opts, name, title: opts.title ? String(opts.title) : name, __liveApp: true };
}

function appUrl(name) {
  return 'live://apps/' + encodeURIComponent(String(name || ''));
}

function applyLiveStyles(win, css) {
  try {
    const doc = win.window.document;
    let style = doc.getElementById('live-uno');
    if (!style) {
      style = doc.createElement('style');
      style.id = 'live-uno';
      doc.head.appendChild(style);
    }
    style.textContent = css;
  } catch {
    /* 窗口已关闭 */
  }
}

var refreshSignedTypes = new WeakSet();

function hookSignature(name) {
  const source = __kernel.definitionSource(name);
  if (!source) return '';
  const hooks = [];
  const re = /\b(use[A-Z][A-Za-z0-9_]*)\s*\(/g;
  let match;
  while ((match = re.exec(source))) hooks.push(match[1]);
  return hooks.join(',');
}

function syncRefreshComponents() {
  const runtime = liveRefreshApi;
  if (!runtime || typeof runtime.register !== 'function') return;
  for (const item of __kernel.definitionsList()) {
    const value = globalThis[item.name];
    if (value == null) continue;
    const likely = typeof runtime.isLikelyComponentType === 'function' && runtime.isLikelyComponentType(value);
    const named = typeof value === 'function' && /^[A-Z]/.test(item.name);
    if (!likely && !named) continue;
    if (!refreshSignedTypes.has(value)) {
      try {
        if (typeof runtime.setSignature === 'function') runtime.setSignature(value, hookSignature(item.name), false);
      } catch {
        /* ignore */
      }
      refreshSignedTypes.add(value);
    }
    runtime.register(value, 'live:' + item.name);
  }
}

async function refreshRuntimeUI() {
  if (typeof nw === 'undefined') return;
  syncRefreshComponents();
  try {
    if (liveRefreshApi && typeof liveRefreshApi.performReactRefresh === 'function') liveRefreshApi.performReactRefresh();
  } catch (error) {
    console.error('[live] React Refresh 失败:', error && error.message ? error.message : error);
  }
  const css = await unoCssText();
  liveStore.dispatch('ui/refresh');
  for (const win of liveWindows.keys()) applyLiveStyles(win, css);
}

function LiveAppRoot(props) {
  useLive();
  const name = props && props.name;
  if (name === 'chat') return jsx(ChatApp, null);
  const def = liveAppMap().get(name);
  if (!def) return jsx('div', { class: 'p-6 text-sm text-slate-500' }, '应用不存在');
  if (typeof def.component !== 'function') {
    return jsx('div', { class: 'p-6 text-sm text-slate-500' }, '应用缺少 component');
  }
  return jsx(def.component, null);
}

async function openLiveWindow(rootName, options) {
  const opts = options || {};
  if (typeof nw === 'undefined' || !nw.Window) throw new Error('窗口功能需要在 NW.js 中运行');
  const win = await new Promise((resolve) => {
    nw.Window.open(
      WINDOW_HTML,
      {
        width: opts.width || 960,
        height: opts.height || 720,
        min_width: opts.minWidth || 480,
        min_height: opts.minHeight || 360,
        title: opts.title || 'live runtime',
        show: process.env.NW_HIDE !== '1',
      },
      resolve,
    );
  });
  await new Promise((resolve) => win.on('loaded', resolve));
  const pageWindow = win.window.window;
  const container = pageWindow.document.getElementById('root') || pageWindow.document.body;
  if (!container) throw new Error('页面缺少 #root');
  if (!globalThis.__liveHost) throw new Error('React host 尚未挂载');
  try {
    pageWindow.document.title = opts.title || 'live runtime';
  } catch {
    /* ignore */
  }
  applyLiveStyles(win, await unoCssText());
  const portalId = __liveHost.addPortal(rootName, container, () => jsx(LiveAppRoot, { name: rootName }));
  liveWindows.set(win, { portalId, name: rootName });
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    liveWindows.delete(win);
    try {
      __liveHost.removePortal(portalId);
    } catch {
      /* ignore */
    }
  };
  win.on('close', cleanup);
  win.on('closed', cleanup);
  return win;
}

async function openAgentWindow(options) {
  const existing = findLiveWindow('chat');
  if (existing) {
    try {
      existing.show();
      existing.focus();
      return existing;
    } catch {
      /* 窗口已关闭 */
    }
  }
  return openLiveWindow('chat', {
    title: 'live runtime',
    width: 1060,
    height: 780,
    minWidth: 720,
    minHeight: 520,
    ...(options || {}),
  });
}

async function openApp(name, options) {
  const appName = String(name || '');
  const def = liveAppMap().get(appName);
  if (!def) throw new Error('找不到应用: ' + appName);
  if (!(options && options.newWindow)) {
    const existing = findLiveWindow(appName);
    if (existing) {
      try {
        existing.show();
        existing.focus();
        return existing;
      } catch {
        /* 窗口已关闭 */
      }
    }
  }
  return openLiveWindow(appName, {
    title: def.title || appName,
    width: 920,
    height: 720,
    minWidth: 420,
    minHeight: 320,
    ...(options || {}),
  });
}

async function boot() {
  if (typeof nw === 'undefined' || !nw || !nw.Window) return;
  syncRefreshComponents();
  await openAgentWindow();
}

// ---- API Key 配置（保存在数据目录 api-key.txt，不需要环境变量） ----

function apiKeyPath() {
  return livePath.join(__kernel.dataDir, 'api-key.txt');
}

function readApiKey() {
  const envKey = process.env.DEEPSEEK_API_KEY;
  if (envKey && String(envKey).trim()) return String(envKey).trim();
  const candidates = [apiKeyPath()];
  try {
    candidates.push(livePath.join(livePath.dirname(process.execPath), 'api-key.txt'));
  } catch {
    /* ignore */
  }
  for (const file of candidates) {
    try {
      const key = liveFs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim();
      if (key) return key;
    } catch {
      /* try next */
    }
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

// ---- 聊天界面（运行时 action + 纯渲染组件） ----

function chatSetInput(value) {
  liveStore.updateSession((s) => {
    s.input = String(value == null ? '' : value);
  }, 'chat/input');
}

function chatPickStarter(prompt) {
  liveStore.updateSession((s) => {
    s.input = String(prompt == null ? '' : prompt);
  }, 'chat/pick-starter');
}

function chatSetKeyInput(value) {
  liveStore.updateSession((s) => {
    s.keyInput = String(value == null ? '' : value);
  }, 'chat/key-input');
}

function chatSaveKey() {
  const s = liveStore.session;
  const value = String(s.keyInput || '').trim();
  if (!value || s.savingKey) return;
  liveStore.updateSession((ss) => {
    ss.savingKey = true;
    ss.keyError = '';
  }, 'chat/key-save-start');
  try {
    saveApiKey(value);
    liveStore.updateSession((ss) => {
      ss.hasKey = true;
      ss.keyInput = '';
      ss.savingKey = false;
      ss.keyError = '';
    }, 'chat/key-saved');
  } catch (error) {
    liveStore.updateSession((ss) => {
      ss.keyError = String(error && error.message ? error.message : error);
      ss.savingKey = false;
    }, 'chat/key-save-error');
  }
}

async function chatSend() {
  const s = liveStore.session;
  const text = String(s.input || '').trim();
  if (!text || s.busy) return;
  const baseItems = Array.isArray(s.items) ? s.items.slice() : [];
  const userItem = { kind: 'user', text };
  const turnItems = [];
  const publish = () => {
    liveStore.updateSession((ss) => {
      ss.items = [...baseItems, userItem, ...turnItems.map((it) => ({ ...it }))];
    }, 'chat/stream');
  };
  liveStore.updateSession((ss) => {
    ss.items = [...baseItems, userItem];
    ss.input = '';
    ss.busy = true;
    ss.status = '正在思考…';
  }, 'chat/send');
  let assistantSeen = false;
  let sawError = false;
  try {
    const result = await ask(text, {
      onEvent: (ev) => {
        if (!ev) return;
        if (ev.type === 'assistant') {
          const value = String(ev.text == null ? '' : ev.text);
          if (!value) return;
          assistantSeen = true;
          if (turnItems.length && turnItems[turnItems.length - 1].kind === 'assistant') {
            turnItems[turnItems.length - 1].text += '\n\n' + value;
          } else {
            turnItems.push({ kind: 'assistant', text: value });
          }
          publish();
        } else if (ev.type === 'tool_call') {
          liveStore.updateSession((ss) => {
            ss.status = '正在执行 ' + String(ev.name || '工具') + '…';
          }, 'chat/tool');
        } else if (ev.type === 'tool_result') {
          liveStore.updateSession((ss) => {
            ss.status = '正在思考…';
          }, 'chat/tool');
        } else if (ev.type === 'error') {
          sawError = true;
          turnItems.push({ kind: 'error', text: String(ev.text == null ? '出错了' : ev.text) });
          publish();
        }
      },
    });
    const finalText = String(result == null ? '' : result);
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
  } catch (error) {
    turnItems.push({ kind: 'error', text: String(error && error.message ? error.message : error) });
    publish();
  } finally {
    liveStore.updateSession((ss) => {
      ss.busy = false;
      ss.status = '';
    }, 'chat/idle');
  }
}

// ---- 对话 Markdown 渲染（marked） ----

function renderChatHtml(text) {
  const html = liveMarked.parse(String(text == null ? '' : text), { gfm: true, breaks: true });
  return { __html: typeof html === 'string' ? html : '' };
}

function onChatMarkdownClick(event) {
  const target = event.target && event.target.closest ? event.target.closest('a') : null;
  if (!target) return;
  const url = target.getAttribute('href') || '';
  if (!url) return;
  event.preventDefault();
  if (url.startsWith('live://')) {
    const matched = /^live:\/\/apps\/([^/?#]+)/.exec(url);
    if (matched) Promise.resolve(openApp(decodeURIComponent(matched[1]))).catch(() => {});
  } else if (/^https?:\/\//.test(url)) {
    try {
      if (typeof nw !== 'undefined' && nw.Shell && nw.Shell.openExternal) nw.Shell.openExternal(url);
    } catch {
      /* ignore */
    }
  }
}

function ChatApp() {
  const session = useSession();
  const items = Array.isArray(session.items) ? session.items : [];
  const input = session.input;
  const busy = session.busy;
  const status = session.status || '';
  const hasKey = session.hasKey;
  const keyInput = session.keyInput;
  const keyError = session.keyError;
  const savingKey = session.savingKey;
  const inputRef = useRef(null);
  const chatRef = useRef(null);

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
        '请做一个实际可用的 TODO 应用：可以添加待办、勾选完成和删除待办，关闭再打开后数据仍然保留。界面使用浅色简洁风格，并在应用顶栏放一个返回 Agent 对话的入口。',
    },
    {
      icon: 'i-lucide-bomb',
      title: '做一个扫雷游戏',
      hint: '经典扫雷，可直接游玩',
      prompt:
        '请做一个可以直接玩的扫雷游戏：包含棋盘、地雷、旗子、剩余雷数和重新开始按钮，第一次点击不会踩雷，胜利或失败都有清楚提示。界面简洁美观，并在顶栏放一个返回 Agent 对话的入口。',
    },
  ];

  useEffect(() => {
    const el = chatRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [items, busy]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(200, Math.max(24, el.scrollHeight)) + 'px';
  }, [input, items.length]);

  function onPickStarter(prompt) {
    chatPickStarter(prompt);
    setTimeout(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        try {
          el.setSelectionRange(el.value.length, el.value.length);
        } catch {
          /* ignore */
        }
      }
    }, 0);
  }

  const sendDisabled = busy || !String(input || '').trim();

  const composer = jsx(
    'div',
    { class: 'flex items-end gap-2 rounded-3xl border border-slate-200 bg-white px-4 py-3 shadow-[0_4px_20px_rgba(15,23,42,0.06)] focus-within:border-slate-300' },
    jsx('textarea', {
      id: 'input',
      ref: inputRef,
      rows: 1,
      value: input,
      disabled: busy,
      placeholder: '例如：做一个番茄钟计时器',
      spellcheck: false,
      class: 'max-h-48 min-h-6 flex-1 resize-none border-0 bg-transparent p-0 text-[15px] leading-6 text-slate-900 outline-none placeholder:text-slate-400 disabled:opacity-50',
      onChange: (event) => chatSetInput(event.target.value),
      onKeyDown: (event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
          event.preventDefault();
          chatSend();
        }
      },
    }),
    jsx(
      'button',
      {
        id: 'send',
        type: 'button',
        disabled: sendDisabled,
        class: 'grid h-9 w-9 shrink-0 place-items-center rounded-full bg-slate-900 text-lg leading-none text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-20',
        onClick: () => chatSend(),
      },
      '↑',
    ),
  );

  const keyPanel =
    hasKey === false
      ? jsx(
          'div',
          { class: 'mt-4 rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-sm' },
          jsx('div', { class: 'text-sm font-medium text-slate-800' }, '配置 DeepSeek API Key'),
          jsx('div', { class: 'mt-1 text-xs text-slate-400' }, '填写后保存在本机，之后启动无需再填。'),
          jsx(
            'div',
            { class: 'mt-3 flex gap-2' },
            jsx('input', {
              id: 'api-key',
              type: 'password',
              value: keyInput,
              placeholder: 'sk-...',
              autocomplete: 'off',
              class: 'min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none placeholder:text-slate-400 focus:border-slate-300',
              onChange: (event) => chatSetKeyInput(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  chatSaveKey();
                }
              },
            }),
            jsx(
              'button',
              {
                id: 'save-key',
                type: 'button',
                disabled: savingKey || !String(keyInput || '').trim(),
                class: 'rounded-xl bg-slate-900 px-4 py-2 text-sm text-white disabled:opacity-30',
                onClick: () => chatSaveKey(),
              },
              savingKey ? '保存中…' : '保存',
            ),
          ),
          keyError ? jsx('div', { class: 'mt-2 text-xs text-red-600' }, keyError) : null,
        )
      : null;

  if (items.length === 0) {
    return jsx(
      'div',
      { class: 'flex min-h-screen flex-col items-center justify-center bg-neutral-50 px-4 py-10 text-slate-900' },
      jsx(
        'div',
        { class: 'w-full max-w-2xl' },
        jsx(
          'div',
          { class: 'mb-8 flex justify-center' },
          jsx(
            'div',
            { class: 'grid h-12 w-12 place-items-center rounded-2xl bg-slate-900 text-2xl font-bold text-white' },
            'λ',
          ),
        ),
        composer,
        keyPanel,
        jsx(
          'div',
          { class: 'mt-8 flex flex-col gap-1' },
          ...starters.map((item, index) =>
            jsx(
              'button',
              {
                key: index,
                type: 'button',
                class: 'flex items-center gap-3 rounded-xl border-0 bg-transparent px-3 py-3 text-left transition hover:bg-slate-100',
                onClick: () => onPickStarter(item.prompt),
              },
              jsx('span', { class: 'h-4 w-4 shrink-0 text-slate-400 ' + item.icon }),
              jsx(
                'span',
                { class: 'min-w-0' },
                jsx('span', { class: 'block text-sm font-medium text-slate-800' }, item.title),
                jsx('span', { class: 'block text-xs text-slate-400' }, item.hint),
              ),
            ),
          ),
        ),
      ),
    );
  }

  return jsx(
    'div',
    { class: 'flex h-screen flex-col bg-neutral-50 text-slate-900' },
    jsx(
      'main',
      { id: 'chat', ref: chatRef, class: 'flex-1 overflow-y-auto px-4 py-8' },
      jsx(
        'div',
        { class: 'mx-auto flex max-w-2xl flex-col gap-5' },
        ...items.map((item, index) => {
          if (item.kind === 'user') {
            return jsx(
              'div',
              {
                key: index,
                class: 'msg user ml-auto max-w-[85%] whitespace-pre-wrap rounded-3xl bg-slate-100 px-4 py-2.5 text-[15px] leading-6 text-slate-900',
              },
              String(item.text == null ? '' : item.text),
            );
          }
          if (item.kind === 'error') {
            return jsx(
              'div',
              {
                key: index,
                class: 'msg error max-w-full whitespace-pre-wrap rounded-2xl border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700',
              },
              String(item.text == null ? '' : item.text),
            );
          }
          return jsx(
            'div',
            {
              key: index,
              class: 'msg assistant max-w-full break-words px-1 text-[15px] leading-7 text-slate-800',
            },
            jsx('div', {
              class: 'chat-md flex flex-col gap-3',
              dangerouslySetInnerHTML: renderChatHtml(item.text),
              onClick: onChatMarkdownClick,
            }),
          );
        }),
        busy
          ? jsx(
              'div',
              { class: 'flex items-center gap-2 px-1 text-sm text-slate-400' },
              jsx('span', { class: 'i-lucide-loader-circle h-4 w-4 animate-spin' }),
              status || '正在处理…',
            )
          : null,
      ),
    ),
    jsx(
      'footer',
      { class: 'shrink-0 bg-neutral-50 px-4 pb-6 pt-2' },
      jsx('div', { class: 'mx-auto max-w-2xl' }, composer),
    ),
  );
}

// ---- 对话与 agent 循环 ----

function sessionMessages() {
  return sessionState().messages;
}

function getSystemPrompt() {
  return `你是 live runtime 中的编程 agent。系统只有一个持久全局作用域 globalThis；没有文件模块、import/export、define/save 工具。宿主是 NW.js 桌面应用：后台页唯一的 React root 用 portal 渲染所有窗口，窗口只是静态 DOM 容器。

核心约定：
- 持久定义用顶层 var / function，直接写入 globalThis；用 eval 执行代码即可创建或更新定义，已有函数会看到新的全局绑定。每个定义保留原始 TS/TSX 源码并随完整源码快照保存。测试临时变量放在 async IIFE 或块作用域，或调用 removeDefs(["名字"]) 清理。
- eval 支持顶层 await 和 JSX/TSX；JSX 编译为全局 jsx / Fragment 调用，组件可用 React hooks（useState、useEffect、useRef、useMemo、useCallback、useReducer、useContext、useLayoutEffect、useId、useSyncExternalStore）。可用 await import("node:...") 或 process.getBuiltinModule。没有顶层 return；最后一个表达式作为结果返回。
- 不要覆盖保留名 state、__kernel 或 Node/JS 标准全局。不要写顶层 import/export。不要覆盖 ask/complete 做测试，也不要启动 HTTP 服务。
- state 是唯一持久数据根；current 工作源码每次 eval 自动更新，每轮对话结束时自动生成快照，也可用 snapshot(note?)、appVersions()、await rollbackApp(revision?)。对话默认只存在内存 session（关闭即清空）；需要持久对话时保存进 state。API Key 用 readApiKey()/saveApiKey(value)，不要在界面回显。

状态与界面：
- 所有重要状态和业务逻辑集中在 liveStore，组件只订阅和渲染，useState 只放临时 DOM 状态。
- liveStore.state（持久）；liveStore.session（进程内临时：对话 items、输入、busy、status、API Key 面板）；liveStore.dispatch('模块/动作', ({ state, session }, payload) => {...})；liveStore.update(mutator) / updateSession(mutator)；useLive() / useSession() / useStore(selector?)。
- 应用注册：var myApp = defineApp({ name: 'my-app', title: '我的应用', component: MyView }); component 必须是顶层具名函数（大写名字），不要嵌套或匿名，确保 React Refresh 能热替换。openApp('my-app') 打开应用窗口，openAgentWindow() 打开或聚焦对话窗口，appUrl('my-app') 返回 live://apps/my-app 链接。
- 重定义同名组件时 React Refresh 自动热替换：hooks 结构不变保留组件内部 state，hook 结构变化自动重新挂载；不需要重新执行 defineApp。业务逻辑写成具名 action 函数，组件只调用它。
- 样式用 UnoCSS wind 原子类，浅色简洁；基础样式已重置：标题/段落无默认 margin，ul/ol 无默认缩进和符号，需要列表时显式用 list-disc / list-decimal + pl-5。图标用 Lucide 类（如 i-lucide-plus），不要用 emoji。应用顶栏可放「返回 Agent 对话」按钮：onClick={() => openAgentWindow()}。
- 组件在 Node 主上下文执行，不要在组件/事件处理器直接用 window/document；需要 DOM 时用 React ref。输入控件用 value + onChange，按钮用 onClick。
- 修改对话界面时保持 action + liveStore 模式：ChatApp 只通过 useSession() 渲染，逻辑放在 chatSend/chatSetInput/chatPickStarter/chatSaveKey 等函数。

工具与验证：
- eval(code)：执行脚本，返回最后一个表达式结果；search(pattern, context?)；read(start_line?, end_line?)。
- 验证 UI 时用 eval/openApp 检查真实 DOM；涉及棋盘、列表、表格、弹窗等布局时用 getBoundingClientRect / getComputedStyle 检查关键元素宽高、位置和可见性；验证后清理测试数据，交付干净初始状态。
- 对用户回复使用中文，简洁说明实现结果和实际验证结果。`;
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
    if (typeof nw !== 'undefined') {
      try {
        await refreshRuntimeUI();
      } catch {
        /* ignore refresh failure */
      }
    }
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
  await refreshRuntimeUI();
  return result;
}

function removeDefs(names) {
  const removed = __kernel.deleteDefinitions(Array.isArray(names) ? names : [names]);
  if (typeof nw !== 'undefined') {
    refreshRuntimeUI().catch(() => {});
  }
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
