'use strict';

const fs = require('node:fs');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, timeoutMs, label) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    try {
      last = await fn();
      if (last) return last;
    } catch {
      /* retry */
    }
    await sleep(150);
  }
  throw new Error(`timeout waiting for ${label}`);
}

module.exports = async function hook({ app, win }) {
  const phase = process.env.LIVE_SMOKE_PHASE || '1';
  const resultPath = process.env.LIVE_SMOKE_RESULT;
  const shotPath = process.env.LIVE_SMOKE_SHOT;
  const js = (code) => win.webContents.executeJavaScript(code, true);

  try {
    await waitFor(
      () => js('document.querySelector("#status-text")?.textContent?.includes("已连接") === true'),
      20_000,
      'runtime ready',
    );

    if (phase === '1') {
      await js(`
        (() => {
          const el = document.querySelector('#input');
          el.value = '测试 Electron 会话';
          el.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        })()
      `);
      await waitFor(() => js('document.querySelector("#send")?.disabled === false'), 5000, 'send enabled');
      await js('document.querySelector("#send").click(); true');

      await waitFor(
        () => js(`document.querySelector('#chat')?.textContent?.includes('electron done: 42') === true`),
        30_000,
        'assistant response',
      );

      await waitFor(
        () => js('document.querySelector("#input")?.disabled === false'),
        10_000,
        'composer idle',
      );

      const data = await js(`
        ({
          status: document.querySelector('#status-text')?.textContent || '',
          messages: [...document.querySelectorAll('.msg')].map((el) => ({ cls: el.className, text: el.textContent })),
          tools: [...document.querySelectorAll('.tool')].map((el) => ({
            cls: el.className,
            text: el.textContent,
            result: el.querySelector('.tool-pre:last-child')?.textContent || ''
          })),
          inputDisabled: document.querySelector('#input').disabled,
          sendDisabled: document.querySelector('#send').disabled
        })
      `);

      const ok =
        Array.isArray(data.messages) &&
        data.messages.some((m) => m.cls.includes('user') && m.text === '测试 Electron 会话') &&
        data.messages.some((m) => m.cls.includes('assistant') && m.text.includes('electron done: 42')) &&
        Array.isArray(data.tools) &&
        data.tools.length >= 1 &&
        data.tools[0].text.includes('eval') &&
        data.tools[0].result.includes('42') &&
        data.inputDisabled === false &&
        data.sendDisabled === true;

      if (shotPath) {
        const image = await win.webContents.capturePage();
        fs.writeFileSync(shotPath, image.toPNG());
      }
      if (resultPath) fs.writeFileSync(resultPath, JSON.stringify({ ok, data }, null, 2));
      if (!ok) {
        console.error('[hook] phase1 assertion failed:', JSON.stringify(data, null, 2));
        app.exit(2);
        return;
      }
      app.quit();
      return;
    }

    // phase 2: verify history restored in UI
    await waitFor(
      () => js(`document.querySelectorAll('.msg').length >= 2`),
      15_000,
      'restored history',
    );
    const data = await js(`
      ({
        status: document.querySelector('#status-text')?.textContent || '',
        messages: [...document.querySelectorAll('.msg')].map((el) => ({ cls: el.className, text: el.textContent }))
      })
    `);
    const ok =
      Array.isArray(data.messages) &&
      data.messages.some((m) => m.cls.includes('user') && m.text === '测试 Electron 会话') &&
      data.messages.some((m) => m.cls.includes('assistant') && m.text.includes('electron done: 42'));
    if (shotPath) {
      const image = await win.webContents.capturePage();
      fs.writeFileSync(shotPath, image.toPNG());
    }
    if (resultPath) fs.writeFileSync(resultPath, JSON.stringify({ ok, data }, null, 2));
    if (!ok) {
      console.error('[hook] phase2 assertion failed:', JSON.stringify(data, null, 2));
      app.exit(3);
      return;
    }
    app.quit();
  } catch (error) {
    try {
      const snap = await js(`({
        chat: document.querySelector('#chat')?.textContent || '',
        status: document.querySelector('#status-text')?.textContent || '',
        statusCls: document.querySelector('#status-dot')?.className || '',
        inputDisabled: document.querySelector('#input')?.disabled,
        sendDisabled: document.querySelector('#send')?.disabled,
        inputValue: document.querySelector('#input')?.value || ''
      })`);
      console.error('[hook] snapshot:', JSON.stringify(snap, null, 2));
    } catch {}
    console.error('[hook] failed:', error);
    app.exit(4);
  }
};
