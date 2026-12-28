// 最小 CDP 客户端：通过 NW.js / Chromium 的 remote-debugging-port 操作页面和背景页。
// 仅用于本地测试与调试。
export async function listTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  if (!res.ok) throw new Error(`CDP /json/list failed: ${res.status}`);
  return await res.json();
}

export async function connectTarget(port, selector) {
  const targets = await listTargets(port);
  const picked =
    typeof selector === 'function'
      ? targets.find(selector)
      : targets.find((t) => t.id === selector || (t.type || 'page') === selector);
  if (!picked || !picked.webSocketDebuggerUrl) throw new Error('CDP target not found');
  const ws = new WebSocket(picked.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', () => reject(new Error('CDP websocket error')), { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  ws.addEventListener('message', (event) => {
    let msg;
    try {
      msg = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (typeof msg.id !== 'number') return;
    const item = pending.get(msg.id);
    if (!item) return;
    pending.delete(msg.id);
    if (msg.error) item.reject(new Error(msg.error.message || 'CDP error'));
    else item.resolve(msg.result);
  });
  ws.addEventListener('close', () => {
    for (const item of pending.values()) item.reject(new Error('CDP closed'));
    pending.clear();
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', {
      expression,
      replMode: true,
      awaitPromise: true,
      returnByValue: true,
      includeCommandLineAPI: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      const description =
        result.exceptionDetails.exception?.description ||
        result.exceptionDetails.text ||
        'evaluation failed';
      throw new Error(String(description).split('\n')[0]);
    }
    return result.result?.value;
  };
  return { target: picked, evaluate, close: () => ws.close() };
}
