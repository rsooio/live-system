'use strict';

const chatEl = document.getElementById('chat');
const emptyEl = document.getElementById('empty');
const inputEl = document.getElementById('input');
const sendEl = document.getElementById('send');
const statusTextEl = document.getElementById('status-text');
const statusDotEl = document.getElementById('status-dot');

let busy = false;
let ready = false;
let currentTurn = null;

function scrollToBottom() {
  chatEl.scrollTop = chatEl.scrollHeight;
}

function hideEmpty() {
  if (emptyEl && emptyEl.parentNode) emptyEl.remove();
}

function appendElement(el) {
  hideEmpty();
  chatEl.appendChild(el);
  scrollToBottom();
  return el;
}

function isLocalAppUrl(url) {
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(url);
}

function appendInline(parent, text) {
  const tokenRe = /(\*\*[^\n]+?\*\*|`[^`\n]+`|https?:\/\/[^\s<>"'`]+)/;
  let rest = String(text ?? '');
  while (rest.length) {
    const m = tokenRe.exec(rest);
    if (!m) {
      parent.appendChild(document.createTextNode(rest));
      break;
    }
    if (m.index > 0) parent.appendChild(document.createTextNode(rest.slice(0, m.index)));
    const raw = m[0];
    if (raw.startsWith('**') && raw.endsWith('**') && raw.length > 4) {
      const strong = document.createElement('strong');
      appendInline(strong, raw.slice(2, -2));
      parent.appendChild(strong);
    } else if (raw.startsWith('`') && raw.endsWith('`')) {
      const code = document.createElement('code');
      code.textContent = raw.slice(1, -1);
      parent.appendChild(code);
    } else {
      const linkUrl = raw.replace(/[)\].,;!?*_`]+$/, '');
      const trailing = raw.slice(linkUrl.length);
      if (linkUrl) {
        const a = document.createElement('a');
        a.href = '#';
        a.textContent = linkUrl;
        a.title = isLocalAppUrl(linkUrl) ? '在应用窗口中打开' : '在浏览器中打开';
        a.addEventListener('click', (event) => {
          event.preventDefault();
          if (isLocalAppUrl(linkUrl)) window.live.openApp(linkUrl);
          else window.live.openUrl(linkUrl);
        });
        parent.appendChild(a);
      }
      if (trailing) parent.appendChild(document.createTextNode(trailing));
    }
    rest = rest.slice(m.index + raw.length);
  }
}

function setRichText(el, text) {
  el.textContent = '';
  appendInline(el, text);
}

function addBubble(role, text) {
  const div = document.createElement('div');
  div.className = `msg ${role}`;
  setRichText(div, String(text ?? ''));
  return appendElement(div);
}

function prettyArgs(args) {
  try {
    return JSON.stringify(JSON.parse(args || '{}'), null, 2);
  } catch {
    return String(args ?? '');
  }
}

function addToolCard(name, args) {
  const details = document.createElement('details');
  details.className = 'tool running';
  const summary = document.createElement('summary');
  const chev = document.createElement('span');
  chev.className = 'chev';
  chev.textContent = '▶';
  const tname = document.createElement('span');
  tname.className = 'tname';
  tname.textContent = name;
  const tstate = document.createElement('span');
  tstate.className = 'tstate';
  tstate.textContent = '运行中…';
  summary.append(chev, tname, tstate);

  const body = document.createElement('div');
  body.className = 'tool-body';
  const argsLabel = document.createElement('div');
  argsLabel.className = 'tool-label';
  argsLabel.textContent = 'arguments';
  const argsPre = document.createElement('pre');
  argsPre.className = 'tool-pre';
  argsPre.textContent = prettyArgs(args);
  body.append(argsLabel, argsPre);

  const resultLabel = document.createElement('div');
  resultLabel.className = 'tool-label';
  resultLabel.textContent = 'result';
  const resultPre = document.createElement('pre');
  resultPre.className = 'tool-pre';
  resultPre.textContent = '';
  body.append(resultLabel, resultPre);

  details.append(summary, body);
  appendElement(details);
  return { name, details, tstate, resultPre };
}

function updateStatus(status, message) {
  statusDotEl.className = 'dot';
  if (status === 'ready') {
    ready = true;
    statusDotEl.classList.add('ready');
    statusTextEl.textContent = '已连接 · 自动持久化';
  } else if (status === 'starting') {
    ready = false;
    statusTextEl.textContent = '启动中…';
  } else if (status === 'exited') {
    ready = false;
    statusDotEl.classList.add('error');
    statusTextEl.textContent = 'runtime 退出，正在重启…';
  } else {
    ready = false;
    statusDotEl.classList.add('error');
    statusTextEl.textContent = message || 'runtime 不可用';
  }
  updateComposer();
}

function updateComposer() {
  const canSend = ready && !busy && inputEl.value.trim().length > 0;
  sendEl.disabled = !canSend;
  inputEl.disabled = !ready || busy;
}

function autoGrow() {
  inputEl.style.height = 'auto';
  inputEl.style.height = Math.min(190, Math.max(42, inputEl.scrollHeight)) + 'px';
}

function ensureTurn() {
  if (!currentTurn) {
    currentTurn = { assistantEl: null, tools: [], errorShown: false };
  }
  return currentTurn;
}

function appendAssistantText(text) {
  const turn = ensureTurn();
  if (!turn.assistantEl) {
    turn.assistantEl = addBubble('assistant', '');
  }
  const prev = turn.assistantEl.dataset.raw || '';
  const next = prev ? prev + '\n\n' + text : text;
  turn.assistantEl.dataset.raw = next;
  setRichText(turn.assistantEl, next);
  scrollToBottom();
}

function handleRuntimeEvent(msg) {
  if (!msg || msg.type !== 'event' || !msg.event) return;
  const ev = msg.event;
  const turn = ensureTurn();
  if (ev.type === 'assistant') {
    appendAssistantText(String(ev.text ?? ''));
  } else if (ev.type === 'tool_call') {
    const card = addToolCard(String(ev.name ?? ''), String(ev.args ?? ''));
    turn.tools.push(card);
  } else if (ev.type === 'tool_result') {
    const idx = turn.tools.findIndex((t) => t.name === ev.name && !t.done);
    const card = idx >= 0 ? turn.tools.splice(idx, 1)[0] : addToolCard(String(ev.name ?? ''), '');
    card.done = true;
    card.details.classList.remove('running');
    card.details.classList.add('done');
    card.tstate.textContent = '完成';
    card.resultPre.textContent = String(ev.text ?? '');
    scrollToBottom();
  } else if (ev.type === 'error') {
    turn.errorShown = true;
    addBubble('error', String(ev.text ?? ''));
  }
}

async function sendMessage() {
  const text = inputEl.value.trim();
  if (!text || busy || !ready) return;
  inputEl.value = '';
  autoGrow();
  addBubble('user', text);
  busy = true;
  currentTurn = null;
  updateComposer();
  try {
    const result = await window.live.chat(text);
    const turn = ensureTurn();
    const finalText = String(result ?? '');
    if (finalText) {
      if (finalText.startsWith('Error:')) {
        if (!turn.errorShown) addBubble('error', finalText.replace(/^Error:\s*/, ''));
      } else if (!turn.assistantEl) {
        appendAssistantText(finalText);
      } else {
        const raw = turn.assistantEl.dataset.raw || '';
        if (!raw.includes(finalText)) {
          turn.assistantEl.dataset.raw = finalText;
          setRichText(turn.assistantEl, finalText);
          scrollToBottom();
        }
      }
    }
  } catch (error) {
    addBubble('error', String(error && error.message ? error.message : error));
  } finally {
    busy = false;
    currentTurn = null;
    inputEl.focus();
    updateComposer();
  }
}

inputEl.addEventListener('input', () => {
  autoGrow();
  updateComposer();
});

inputEl.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    sendMessage();
  }
});

sendEl.addEventListener('click', () => sendMessage());

window.live.onEvent(handleRuntimeEvent);
window.live.onStatus((status) => updateStatus(status.status, status.message));

(async function init() {
  try {
    const status = await window.live.status();
    updateStatus(status.ready ? 'ready' : 'starting');
    const history = await window.live.history();
    if (Array.isArray(history)) {
      for (const item of history) {
        if (item && (item.role === 'user' || item.role === 'assistant') && item.content) {
          addBubble(item.role, String(item.content));
        }
      }
    }
  } catch (error) {
    updateStatus('error', String(error && error.message ? error.message : error));
  } finally {
    inputEl.focus();
    updateComposer();
  }
})();
