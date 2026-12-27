'use strict';

const { app, BrowserWindow, Menu, shell } = require('electron');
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

let mainWindow = null;
let runtime = null;
let runtimeReady = false;
let runtimeUrl = '';
let quitting = false;
let restartCount = 0;
let hookRan = false;
const appWindows = new Map();

const defaultDataDir = app.isPackaged
  ? path.join(app.getPath('userData'), 'workspace')
  : path.join(__dirname, '..', 'workspace');
const dataDir = path.resolve(process.env.LIVE_DATA_DIR || defaultDataDir);
const workspaceDir = dataDir;
const runtimeEntry = app.isPackaged
  ? path.join(process.resourcesPath, 'runtime', 'dist', 'main.mjs')
  : path.join(__dirname, '..', 'dist', 'main.mjs');

function debug(...args) {
  if (process.env.LIVE_DEBUG === '1') console.error('[electron-main]', ...args);
}

function loadApiKey() {
  if (process.env.DEEPSEEK_API_KEY) return;
  const candidates = [
    path.join(path.dirname(app.getPath('exe')), 'api-key.txt'),
    path.join(app.getPath('userData'), 'api-key.txt'),
  ];
  for (const file of candidates) {
    try {
      const key = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim();
      if (key) {
        process.env.DEEPSEEK_API_KEY = key;
        return;
      }
    } catch {
      /* try next */
    }
  }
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
    backgroundColor: '#020617',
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
    if (isLocalAppUrl(nextUrl)) openAppWindow(nextUrl);
    else if (/^https?:\/\//i.test(nextUrl)) shell.openExternal(nextUrl);
    return { action: 'deny' };
  });
  win.loadURL(target).catch((error) => {
    console.error('[electron] 加载应用失败:', error.message);
  });
  win.show();
  return true;
}

function loadRuntimeUrl(win, url) {
  if (!win || win.isDestroyed() || !url) return;
  win.loadURL(url).catch((error) => {
    console.error('[electron] 加载界面失败:', error.message);
  });
  win.webContents.once('did-finish-load', () => {
    if (win !== mainWindow || hookRan) return;
    hookRan = true;
    if (process.env.LIVE_ELECTRON_TEST_HOOK) {
      const hook = require(path.resolve(process.env.LIVE_ELECTRON_TEST_HOOK));
      Promise.resolve(hook({ app, win, dataDir, runtimeEntry })).catch((error) => {
        console.error('[electron] test hook failed:', error);
        app.exit(1);
      });
    }
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1060,
    height: 780,
    minWidth: 720,
    minHeight: 520,
    show: false,
    backgroundColor: '#020617',
    title: 'live runtime',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow = win;
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isLocalAppUrl(url)) openAppWindow(url);
    else if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!runtimeUrl || !url.startsWith(runtimeUrl)) event.preventDefault();
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });
  if (runtimeUrl) loadRuntimeUrl(win, runtimeUrl);
}

function startRuntime() {
  fs.mkdirSync(workspaceDir, { recursive: true });
  const child = fork(runtimeEntry, [], {
    cwd: workspaceDir,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      LIVE_IPC: '1',
      LIVE_DATA_DIR: dataDir,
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
    if (msg.type !== 'ready') return;
    runtimeReady = true;
    restartCount = 0;
    runtimeUrl = String(msg.url || '');
    if (mainWindow && !mainWindow.isDestroyed() && runtimeUrl) {
      loadRuntimeUrl(mainWindow, runtimeUrl);
    }
  });

  child.on('error', (error) => {
    console.error('[electron] runtime error:', error.message);
  });

  child.on('exit', (code, signal) => {
    if (runtime === child) runtime = null;
    runtimeReady = false;
    if (quitting) return;
    console.error(`[electron] runtime exited code=${code} signal=${signal || ''}`);
    if (restartCount < 5) {
      restartCount++;
      setTimeout(() => {
        if (!quitting) startRuntime();
      }, 600 * restartCount);
    } else {
      console.error('[electron] runtime 多次异常退出，已停止重启');
    }
  });
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  loadApiKey();
  createWindow();
  startRuntime();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      hookRan = false;
      createWindow();
    }
  });
});

app.on('before-quit', () => {
  quitting = true;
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
