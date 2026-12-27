// live runtime 的核心定义。整份文件在 globalThis 中作为普通脚本执行一次，
// 之后所有修改都由 eval 直接对同一个全局作用域完成，系统自动保存代码与 state。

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
        '在当前全局运行时作用域执行 JS/TS 脚本。支持顶层 await；顶层 var/function 声明会直接创建或更新全局定义；最后一个表达式的值作为结果返回，Promise 会自动 await。没有顶层 return。代码与 state 由系统自动保存。',
      parameters: {
        type: 'object',
        properties: {
          code: { type: 'string', description: '要执行的顶层脚本/表达式' },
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

function getSystemPrompt() {
  return `你是运行在 live runtime 中的编程 agent。整个系统只有一个持久全局作用域 globalThis；没有文件模块、没有 import/export、没有 define/save 工具。

运行时约定：
- 所有持久定义都是当前全局作用域里的顶层 var/function；用 eval 直接执行代码即可创建或更新定义，已有函数会立即看到新的全局绑定。每个定义会保留原始 TypeScript 源码（类型注解、注释），系统以完整 TS 源代码快照保存应用。测试/验证代码里的临时变量尽量写在 async IIFE 或块作用域内，避免顶层 var 污染持久定义；也可以调用 removeDefs(["名字"]) 清理临时定义。
- eval 原生支持顶层 await；可以用 await 表达式或 await import("node:...")/import("npm:包名@版本")（运行时会处理动态 import；npm: 会按版本自动安装并缓存）。没有顶层 return；最后一个表达式的值作为结果返回，Promise 会自动 await。需要 Node 内置模块也可同步用 process.getBuiltinModule("node:...")。
- 持久定义使用顶层 var / function；顶层 let/const 可在当前会话使用和重声明，但不进入 globalThis，也不会写入 image。不要写 import/export 声明。
- 不要把模块对象、native/bound 函数、闭包隐藏状态作为全局定义；可持久数据放 state，函数保持对外部全局名/state 的引用。
- 代码（全局函数源码和可序列化全局数据）与 state 由系统自动捕获并保存到 image，重启后自动恢复；不要尝试手动保存文件。
- state 是运行时状态，独立于应用快照保存；current 工作源码每次 eval 自动更新（崩溃恢复用），历史快照在每轮用户对话结束时自动生成（仅当定义源码有变化时），也可在 eval 中调用 snapshot(note?) 主动保存检查点。可以用 appVersions() 查看快照列表，用 await rollbackApp(revision?) 回滚应用源码（缺省回滚到上一版）；回滚不会改动 state。
- 如果需要长期资源（例如 node:http 本地服务），定义 async function boot()，运行时每次启动/恢复后会自动调用它重建服务。服务对象、timer、stream 等句柄本身不会持久化：请把运行时临时句柄放在 globalThis.__xxx 字段里做进程内复用（双下划线开头的全局字段不会进入定义和 image，例如 if (globalThis.__appServer?.listening) return ...），重启后该字段为 undefined，boot 会重新创建。不要把这些句柄当作需要恢复的顶层全局变量。
- Node 内置模块可以用 await import("node:...") 或 process.getBuiltinModule("node:...")，两者返回的模块引用都会作为 import 定义自动持久化。
- 不要覆盖保留名 state、__kernel、__kernel_stash 或任何 Node/JS 标准全局（如 process、fetch、console、Object、Promise 等）。

工具：
- eval(code)：在全局作用域执行脚本，返回最后一个表达式的结果（Promise 自动 await）；这是修改定义和测试的主要方式。
- search(pattern, context?)：在当前运行时源码视图中搜索。
- read(start_line?, end_line?)：读取源码视图的行片段。

只保留必要的定义；修改后直接调用测试，系统会自动持久化。`;
}

async function complete(messages, toolDefs) {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) throw new Error('DEEPSEEK_API_KEY is not set');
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
  if (!state.messages) state.messages = [];
  const messages = state.messages;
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
  return await __kernel.rollbackApp(revision);
}

function removeDefs(names) {
  return __kernel.deleteDefinitions(Array.isArray(names) ? names : [names]);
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
  const history = () => {
    const list = Array.isArray(state.messages) ? state.messages : [];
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
      send({ id, type: 'reply', data: history() });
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
  send({ type: 'ready', pid: process.pid });
}
