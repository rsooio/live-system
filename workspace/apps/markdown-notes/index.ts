/**
 * /apps/markdown-notes/index.ts — 应用入口：在本运行时内起 HTTP server（不另起子进程）。
 * 导出 ensure(port) -> { server, url, port, restarted }
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const g = globalThis as any;

const HANDLE = g.notesAppHandle ??= { routes: null, promise: null as Promise<any> | null };

/** loader 稳定句柄：reload('/apps/markdown-notes/routes.ts') 后下一条请求即用新路由表。 */
function routesHandle(): Promise<any> {
  HANDLE.promise ??= g.host.loader.import(g.host.workspace.url('/apps/markdown-notes/routes.ts'));
  return HANDLE.promise;
}

export async function ensure(port = 3457): Promise<{ server: http.Server; url: string; port: number; restarted: boolean }> {
  const existing: http.Server | undefined = g.notesApp?.server;
  if (existing && existing.listening) {
    const addr = existing.address() as AddressInfo | null;
    const p = addr?.port ?? port;
    return { server: existing, url: `http://127.0.0.1:${p}`, port: p, restarted: false };
  }

  const routes = await routesHandle();
  HANDLE.routes = routes;

  const server = http.createServer((req, res) => {
    // 每次请求都取最新句柄，routes.ts reload 后无需重启 server
    Promise.resolve()
      .then(() => HANDLE.routes.handle(req, res))
      .catch((err: any) => {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
        }
        if (!res.writableEnded) {
          res.end(JSON.stringify({ error: String(err?.message ?? err) }));
        }
      });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const p = (server.address() as AddressInfo).port;
  g.notesApp = { server, port: p, startedAt: Date.now() };
  console.log(`[notes] listening on http://127.0.0.1:${p}`);
  return { server, url: `http://127.0.0.1:${p}`, port: p, restarted: true };
}
