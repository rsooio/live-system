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
      () => js('document.querySelector("#input") !== null && document.querySelector("#input").disabled === false'),
      20_000,
      'runtime ready',
    );

    if (phase === '1') {
      await waitFor(() => js('document.querySelector("#api-key") !== null'), 10_000, 'api key panel');
      await js(`
        (() => {
          const el = document.querySelector('#api-key');
          el.value = 'sk-test-ui-key';
          el.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        })()
      `);
      await waitFor(() => js('document.querySelector("#save-key")?.disabled === false'), 5000, 'save key enabled');
      await js('document.querySelector("#save-key").click(); true');
      await waitFor(() => js('document.querySelector("#api-key") === null'), 8000, 'api key saved');

      await waitFor(
        () => js('document.body.innerText.includes("添加多对话功能") && document.body.innerText.includes("做一个扫雷游戏")'),
        10_000,
        'starter prompts',
      );

      const home = await js(`({
        bg: getComputedStyle(document.body).backgroundColor,
        starters: [...document.querySelectorAll('button')].map((b) => b.innerText),
        inputDisabled: document.querySelector('#input').disabled,
        placeholder: document.querySelector('#input').placeholder
      })`);

      // 点击预设 prompt 应填入输入框
      await js(`(() => {
        const b = [...document.querySelectorAll('button')].find((x) => x.innerText.includes('添加多对话功能'));
        if (!b) return false;
        b.click();
        return true;
      })()`);
      await waitFor(
        () => js('document.querySelector("#input")?.value?.includes("多对话功能") === true'),
        5000,
        'prompt filled',
      );
      const pickedValue = await js('document.querySelector("#input").value');

      // 清空后发送测试消息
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
          messages: [...document.querySelectorAll('.msg')].map((el) => ({ cls: el.className, text: el.textContent })),
          tools: document.querySelectorAll('.tool').length,
          inputDisabled: document.querySelector('#input').disabled,
          sendDisabled: document.querySelector('#send').disabled,
          inputValue: document.querySelector('#input').value
        })
      `);
      data.home = home;
      data.pickedValue = pickedValue;

      const ok =
        home.starters.some((t) => t.includes('添加多对话功能')) &&
        home.starters.some((t) => t.includes('做一个扫雷游戏')) &&
        pickedValue.includes('多对话功能') &&
        Array.isArray(data.messages) &&
        data.messages.some((m) => m.cls.includes('user') && m.text === '测试 Electron 会话') &&
        data.messages.some((m) => m.cls.includes('assistant') && m.text.includes('electron done: 42')) &&
        data.tools === 0 &&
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

    // phase 2: 默认无记忆，重启后回到首页，不恢复历史消息
    await waitFor(
      () => js('document.body.innerText.includes("添加多对话功能")'),
      15_000,
      'home screen after restart',
    );
    await sleep(400);
    const data = await js(`
      ({
        messages: [...document.querySelectorAll('.msg')].map((el) => ({ cls: el.className, text: el.textContent })),
        starters: [...document.querySelectorAll('button')].map((b) => b.innerText),
        apiKeyPanel: document.querySelector('#api-key') !== null,
        inputDisabled: document.querySelector('#input')?.disabled,
        sendDisabled: document.querySelector('#send')?.disabled
      })
    `);
    const ok =
      Array.isArray(data.messages) &&
      data.messages.length === 0 &&
      data.starters.some((t) => t.includes('添加多对话功能')) &&
      data.starters.some((t) => t.includes('做一个扫雷游戏')) &&
      data.apiKeyPanel === false &&
      data.inputDisabled === false &&
      data.sendDisabled === true;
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
