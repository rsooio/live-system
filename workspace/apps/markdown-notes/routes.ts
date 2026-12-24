/**
 * /apps/markdown-notes/routes.ts — notes 应用的路由处理（纯模块，不持有 server）。
 * 导出契约：handle(req, res) -> Promise<void>
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { marked } from 'npm:marked@12.0.2';
import * as store from './store.ts';
import { page } from './page.ts';

/** markdown -> html（marked 渲染；空输入返回空串）。 */
export function render(markdown: string): string {
  const src = String(markdown ?? '');
  if (!src.trim()) return '';
  return marked.parse(src, { async: false }) as string;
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
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
};

export async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = (req.method ?? 'GET').toUpperCase();
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (method === 'GET' && path === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(page());
    return;
  }

  if (method === 'GET' && (path === '/api/health' || path === '/health')) {
    json(res, 200, { ok: true, pid: process.pid, notes: (await store.list()).length });
    return;
  }

  // GET /api/notes —— 列表（附渲染后的 html，方便直接显示）
  if (method === 'GET' && path === '/api/notes') {
    const notes = await store.list();
    json(res, 200, { notes, html: Object.fromEntries(notes.map((n) => [n.id, render(n.markdown)])) });
    return;
  }

  // POST /api/notes —— 创建并返回渲染后 html
  if (method === 'POST' && path === '/api/notes') {
    const body = await readJson(req);
    const markdown = String(body?.markdown ?? '');
    if (!markdown.trim()) {
      json(res, 400, { error: 'markdown 不能为空' });
      return;
    }
    const note = await store.create({ title: body?.title, markdown });
    json(res, 201, { note, html: render(note.markdown) });
    return;
  }

  const m = /^\/api\/notes\/([^/]+)$/.exec(path);
  if (m) {
    const id = decodeURIComponent(m[1]);

    if (method === 'GET') {
      const note = await store.get(id);
      if (!note) {
        json(res, 404, { error: 'note not found', id });
        return;
      }
      json(res, 200, { note, html: render(note.markdown) });
      return;
    }

    if (method === 'DELETE') {
      const ok = await store.remove(id);
      if (!ok) {
        json(res, 404, { error: 'note not found', id });
        return;
      }
      json(res, 200, { ok: true, id });
      return;
    }

    json(res, 405, { error: 'method not allowed', method });
    return;
  }

  json(res, 404, { error: 'not found', path });
}

export const loadStamp = { at: Date.now(), pid: process.pid };
