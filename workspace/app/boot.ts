/**
 * /app/boot.ts — 启动 /app 服务（薄封装，真正的逻辑在 server.ts）。
 *
 *   const { server, url } = await start(3456)
 * 路由在 /app/routes.ts，server 通过 loader 的稳定句柄持有它：
 *   reload('/app/routes.ts')  ->  下一条请求即用新路由，不用重启 server。
 *
 * 端口被占用时 start() 会自动顺延到后续端口，url 里返回真实端口。
 */
import * as serverMod from './server.ts';

const g = globalThis as any;

export const PORT = 3456;

export function isRunning(): boolean {
  return serverMod.isRunning();
}

export function url(): string {
  return serverMod.url();
}

export async function ensure(port: number = PORT): Promise<{ server: any; url: string; port: number; restarted: boolean }> {
  const live = serverMod.isRunning();
  const { server, url: u } = await serverMod.start(port);
  return { server, url: u, port: g.appServer.port, restarted: !live };
}

export async function stop(): Promise<void> {
  await serverMod.stop();
}

export default serverMod;
