'use strict';

const { app, BrowserWindow, ipcMain, Menu, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { fork } = require('node:child_process');

app.setName('live-runtime');
app.disableHardwareAcceleration();

if (process.env.LIVE_NO_SANDBOX === '1') {
  app.commandLine.appendSwitch('no-sandbox');
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

const isDev = !app.isPackaged;
let mainWindow = null;
let runtime = null;
let runtimeReady = false;
let quitting = false;
let restartCount = 0;
let nextId = 1;
const pending = new Map();
const readyWaiters = [];
const appWindows = new Map();

const defaultImagePath = app.isPackaged
  ? path.join(app.getPath('userData'), 'workspace', 'image.json')
  : path.join(__dirname, '..', 'workspace', 'image.json');
const imagePath = path.resolve(process.env.LIVE_IMAGE || defaultImagePath);
const workspaceDir = path.dirname(imagePath);
const runtimeEntry = app.isPackaged
  ? path.join(process.resourcesPath, 'runtime', 'dist', 'main.mjs')
  : path.join(__dirname, '..', 'dist', 'main.mjs');

function sendToWindow(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function sendStatus(status, message) {
  sendToWindow('runtime:status', { status, message: message || '' });
}

function flushReadyWaiters() {
  while (readyWaiters.length) {
    const item = readyWaiters.shift();
    clearTimeout(item.timer);
    item.resolve();
  }
}

function waitReady(timeoutMs = 60_000) {
  if (runtimeReady) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const item = {
      resolve,
      timer: setTimeout(() => {
        const idx = readyWaiters.indexOf(item);
        if (idx >= 0) readyWaiters.splice(idx, 1);
        reject(new Error('runtime 启动超时'));
      }, timeoutMs),
    };
    readyWaiters.push(item);
  });
}

function rejectPending(error) {
  for (const item of pending.values()) item.reject(error);
  pending.clear();
}

function debug(...args) {
  if (process.env.LIVE_DEBUG === '1') console.error('[electron-main]', ...args);
}

function request(payload, timeoutMs = 10 * 60_000) {
  return new Promise((resolve, reject) => {
    debug('request', payload.type, 'runtime?', !!runtime, 'connected?', runtime && runtime.connected);
    if (!runtime || !runtime.connected) {
      return reject(new Error('runtime 不可用'));
    }
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('runtime 请求超时'));
    }, timeoutMs);
    pending.set(id, {
      resolve: (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    });
    debug('send', id, payload.type);
    runtime.send({ ...payload, id });
  });
}

function startRuntime() {
  fs.mkdirSync(workspaceDir, { recursive: true });
  sendStatus('starting');
  const child = fork(runtimeEntry, [], {
    cwd: workspaceDir,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      LIVE_IPC: '1',
      LIVE_IMAGE: imagePath,
      NODE_NO_WARNINGS: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  runtime = child;
  runtimeReady = false;

  if (child.stdout) {
    child.stdout.on('data', (chunk) => process.stderr.write(`[runtime] ${chunk}`));
  }
  if (child.stderr) {
    child.stderr.on('data', (chunk) => process.stderr.write(`[runtime] ${chunk}`));
  }

  child.on('message', (msg) => {
    if (!msg || typeof msg !== 'object') return;
    debug('message', msg.type, msg.id || '');
    if (msg.type === 'ready') {
      runtimeReady = true;
      restartCount = 0;
      flushReadyWaiters();
      sendStatus('ready', String(msg.pid || ''));
      return;
    }
    if (msg.type === 'event') {
      sendToWindow('runtime:event', msg);
      return;
    }
    if (msg.id != null && pending.has(msg.id)) {
      const item = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.type === 'error') item.reject(new Error(msg.error || 'runtime error'));
      else if (msg.type === 'reply') item.resolve(msg.data);
      else item.resolve(msg.text != null ? msg.text : msg);
    }
  });

  child.on('error', (error) => {
    sendStatus('error', error.message);
  });

  child.on('exit', (code, signal) => {
    if (runtime === child) runtime = null;
    runtimeReady = false;
    rejectPending(new Error('runtime exited'));
    if (quitting) return;
    sendStatus('exited', `code=${code} signal=${signal || ''}`);
    if (restartCount < 5) {
      restartCount++;
      setTimeout(() => {
        if (!quitting) startRuntime();
      }, 600 * restartCount);
    } else {
      sendStatus('error', 'runtime 多次异常退出，已停止重启');
    }
  });
}

function isLocalAppUrl(url) {
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(String(url || ''));
}

function openAppWindow(url) {
  const target = String(url || '');
  if (!isLocalAppUrl(target)) return false;
  const existing = appWindows.get(target);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return true;
  }
  const win = new BrowserWindow({
    width: 960,
    height: 720,
    minWidth: 480,
    minHeight: 360,
    title: 'live app',
    backgroundColor: '#0f1115',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  appWindows.set(target, win);
  win.on('closed', () => {
    if (appWindows.get(target) === win) appWindows.delete(target);
  });
  win.webContents.setWindowOpenHandler(({ url: nextUrl }) => {
    if (/^https?:\/\//i.test(nextUrl)) shell.openExternal(nextUrl);
    return { action: 'deny' };
  });
  win.loadURL(target).catch((error) => {
    console.error('[electron] 加载应用失败:', error.message);
  });
  win.show();
  return true;
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1060,
    height: 780,
    minWidth: 720,
    minHeight: 520,
    show: false,
    backgroundColor: '#0f1115',
    title: 'live runtime',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow = win;
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });
  win.webContents.once('did-finish-load', () => {
    if (process.env.LIVE_ELECTRON_TEST_HOOK) {
      const hook = require(path.resolve(process.env.LIVE_ELECTRON_TEST_HOOK));
      Promise.resolve(hook({ app, win, imagePath, runtimeEntry })).catch((error) => {
        console.error('[electron] test hook failed:', error);
        app.exit(1);
      });
    }
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });
  win.loadFile(path.join(__dirname, 'index.html'));
}

ipcMain.handle('chat:send', async (_event, input) => {
  debug('chat:send', input);
  await waitReady();
  debug('chat:send ready');
  return await request({ type: 'ask', input: String(input == null ? '' : input) });
});

ipcMain.handle('chat:history', async () => {
  await waitReady();
  return await request({ type: 'history' });
});

ipcMain.handle('app:versions', async () => {
  await waitReady();
  return await request({ type: 'versions' });
});

ipcMain.handle('app:rollback', async (_event, revision) => {
  await waitReady();
  return await request({ type: 'rollback', revision });
});

ipcMain.handle('app:open', (_event, url) => openAppWindow(url));
ipcMain.handle('app:openExternal', (_event, url) => {
  const target = String(url || '');
  if (/^https?:\/\//i.test(target)) shell.openExternal(target);
  return true;
});

ipcMain.handle('runtime:status', () => ({
  ready: runtimeReady,
  imagePath,
}));

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  startRuntime();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  quitting = true;
  rejectPending(new Error('app quitting'));
  if (runtime && runtime.connected) {
    try {
      runtime.kill('SIGTERM');
    } catch {
      /* ignore */
    }
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
