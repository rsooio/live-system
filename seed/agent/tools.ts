import { inspect } from 'node:util';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as FunctionConstructor;
const MAX_TOOL_OUTPUT = 12000;

export const tools = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'List all files in the workspace as paths like /agent/main.ts.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a workspace file (path like /agent/main.ts).',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description:
        'Create or overwrite a workspace file. Does not reload loaded modules; call reload(path) from run afterwards. ' +
        'Agent source files live in /agent/ and can be rewritten this way.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          content: { type: 'string' },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_file',
      description: 'Delete a workspace file.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run',
      description:
        'Run an async JS function body in the live host runtime (same globalThis as loaded modules). ' +
        'In scope: loader, fs (workspace), state (persistent object), load(pathOrUrl), reload(pathOrUrl), log(...args). ' +
        'Use return to return a JSON-serializable value; console.log/info/warn/error and log() are captured and returned with it. ' +
        'Example: await reload("/app/routes.ts"); return (await load("/app/routes.ts")).handle ? "ok" : "bad";',
      parameters: {
        type: 'object',
        properties: { code: { type: 'string' } },
        required: ['code'],
        additionalProperties: false,
      },
    },
  },
];

const paint = (text: string, code: string) => (process.stdout.isTTY ? `\x1b[${code}m${text}\x1b[0m` : text);
const truncate = (text: string, max = MAX_TOOL_OUTPUT) =>
  text.length > max ? `${text.slice(0, max)}\n... (${text.length - max} chars truncated)` : text;

function serialize(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === 'function') return `[Function ${value.name || 'anonymous'}]`;
  if (typeof value === 'bigint') return `${value}n`;
  if (typeof value === 'symbol') return value.toString();
  try {
    return JSON.parse(
      JSON.stringify(value, (_, v) => {
        if (typeof v === 'function') return `[Function ${v.name || 'anonymous'}]`;
        if (typeof v === 'bigint') return `${v}n`;
        return v;
      }) ?? 'null',
    );
  } catch {
    return String(value);
  }
}

function summarizeCall(name: string, args: Record<string, any>): string {
  if (name === 'write_file') return `${args.path} (${String(args.content ?? '').length} chars)`;
  if (name === 'run') {
    return '\n' + String(args.code ?? '').split('\n').map((line) => '    ' + line).join('\n');
  }
  if (name === 'read_file' || name === 'delete_file') return String(args.path ?? '');
  return '';
}

async function runCode(code: string): Promise<string> {
  const { host, state } = globalThis as any;
  const loader = host.loader;
  const fs = host.workspace;
  const captured: string[] = [];
  const record = (...args: unknown[]) => {
    captured.push(
      args.map((arg) => (typeof arg === 'string' ? arg : inspect(arg, { depth: 4, breakLength: 120 }))).join(' '),
    );
  };
  const originals = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  console.log = record;
  console.info = record;
  console.warn = record;
  console.error = record;

  const toUrl = (p: string) =>
    p.startsWith('file:') || p.startsWith('node:') || p.startsWith('npm:') ? p : fs.url(p);
  const load = (p: string) => loader.import(toUrl(p));
  const reload = (p: string) => loader.reload(toUrl(p));

  try {
    const fn = new AsyncFunction('loader', 'fs', 'state', 'load', 'reload', 'log', code);
    const value = await fn(loader, fs, state, load, reload, record);
    const payload: Record<string, unknown> = { result: serialize(value) };
    if (captured.length) payload.logs = captured;
    return JSON.stringify(payload, null, 2);
  } catch (error) {
    const err = error as Error;
    return `Error: ${err.message}\n${err.stack ?? ''}${captured.length ? `\nlogs:\n${captured.join('\n')}` : ''}`;
  } finally {
    console.log = originals.log;
    console.info = originals.info;
    console.warn = originals.warn;
    console.error = originals.error;
  }
}

export async function invoke(name: string, rawArgs: string): Promise<string> {
  const { host } = globalThis as any;
  let args: Record<string, any>;
  try {
    args = rawArgs ? JSON.parse(rawArgs) : {};
  } catch {
    return `Error: invalid JSON arguments for ${name}: ${rawArgs}`;
  }
  console.log(paint(`  -> ${name} ${summarizeCall(name, args)}`, '2'));

  let output: string;
  try {
    switch (name) {
      case 'list_files':
        output = JSON.stringify(await host.workspace.list());
        break;
      case 'read_file':
        output = await host.workspace.read(args.path);
        break;
      case 'write_file':
        await host.workspace.write(args.path, args.content);
        output = `wrote ${args.path} (${String(args.content).length} chars)`;
        break;
      case 'delete_file':
        await host.workspace.delete(args.path);
        output = `deleted ${args.path}`;
        break;
      case 'run':
        output = await runCode(args.code);
        break;
      default:
        output = `Error: unknown tool ${name}`;
    }
  } catch (error) {
    const err = error as Error;
    output = `Error: ${err.message}\n${err.stack ?? ''}`;
  }

  output = truncate(output);
  const preview = output.replace(/\s+/g, ' ').trim();
  console.log(paint(`  <- ${preview.length > 160 ? preview.slice(0, 160) + '…' : preview}`, '2'));
  return output;
}
