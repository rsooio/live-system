/**
 * /app/server.ts — 只负责监听和分发，路由全在 /app/routes.ts。
 *
 * 关键点：server 不 import routes，而是通过 loader 的**稳定命名空间句柄**持有它：
 *   host.loader.import(host.workspace.url('/app/routes.ts'))
 * 于是 reload('/app/routes.ts') 之后，下一条请求就用新导出，server 不重启、端口不掉。
 *
 * 导出：start(port = 3456) -> { server, url }，另有 stop() / isRunning() / url()。
 */
import http from 'node:http';

const g = globalThis as any;
g.appServer ??= {};

export const DEFAULT_PORT = 3456;

/** loader 的稳定命名空间句柄：reload('/app/routes.ts') 后同一对象的导出指向新实现。 */
function routesHandle(): Promise<any> {
  g.appServer.routes ??= g.host.loader.import(g.host.workspace.url('/app/routes.ts'));
  return g.appServer.routes;
}

export function isRunning(): boolean {
  return !!g.appServer.server?.listening;
}

export function url(): string {
  return g.appServer.url ?? `http://127.0.0.1:${g.appServer.port ?? DEFAULT_PORT}`;
}

export async function start(port: number = DEFAULT_PORT): Promise<{ server: http.Server; url: string }> {
  const live = g.appServer.server as http.Server | undefined;
  if (live?.listening) {
    // 已经在监听：直接复用（requestedPort 才是"要过什么"，实际端口可能因占用而顺延）
    const bound = (live.address() as any)?.port;
    const asked = g.appServer.requestedPort ?? bound;
    if (bound === port || asked === port) return { server: live, url: g.appServer.url };
    // 真的换了端口要求才让出
    g.appServer.server = undefined;
    await new Promise<void>((resolve) => live.close(() => resolve()));
  }

  const routes = await routesHandle();

  const server = http.createServer((req, res) => {
    // 每次请求都从稳定句柄上读当下导出 -> reload 后立刻生效
    Promise.resolve()
      .then(() => {
        if (typeof routes.handle !== 'function') throw new Error('routes.ts 必须导出 handle(req, res)');
        return routes.handle(req, res);
      })
      .catch((error: Error) => {
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: error.message }));
      });
  });

  const bind = (p: number) =>
    new Promise<void>((resolve, reject) => {
      const onError = (e: NodeJS.ErrnoException) => {
        server.removeListener('listening', onListening);
        reject(e);
      };
      const onListening = () => {
        server.removeListener('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(p, '127.0.0.1');
    });

  let bound = port;
  try {
    await bind(port);
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err.code !== 'EADDRINUSE') throw error;
    // 端口被别人占着：依次试后续端口，直到绑上为止（并明确记录实际端口）
    console.warn(`[app] 端口 ${port} 被占用，尝试后续端口…`);
    for (let i = 1; i <= 20; i++) {
      try {
        await bind(port + i);
        bound = port + i;
        break;
      } catch (e2) {
        if ((e2 as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e2;
      }
      if (i === 20) throw new Error(`端口 ${port}..${port + 20} 都被占用`);
    }
  }

  const addr = server.address() as any;
  g.appServer.server = server;
  g.appServer.requestedPort = port;
  g.appServer.port = addr?.port ?? bound;
  g.appServer.url = `http://127.0.0.1:${g.appServer.port}`;
  g.appServer.startedAt = Date.now();
  // 记录当前绑定的 routes 模块，便于诊断
  g.appServer.routesStamp = () => (routes as any).loadStamp;

  console.log(`[app] listening on ${g.appServer.url}`);
  return { server, url: g.appServer.url };
}

export async function stop(): Promise<void> {
  const server = g.appServer.server as http.Server | undefined;
  if (!server) return;
  g.appServer.server = undefined;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  console.log('[app] stopped');
}
