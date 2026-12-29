'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { format } = require('node:util');
const debugFile = process.env.LIVE_DEBUG_FILE || '';
function dbg(...args) {
  if (!debugFile) return;
  try {
    fs.appendFileSync(debugFile, args.map((a) => (typeof a === 'string' ? a : format(a))).join(' ') + '\n');
  } catch {
    /* ignore */
  }
}

const startPath = nw.App.startPath;
const packaged = !fs.existsSync(path.join(startPath, 'seed', 'core.tsx'));
const appRoot = packaged ? process.cwd() : startPath;
const dataDir = path.resolve(
  process.env.LIVE_DATA_DIR || path.join(packaged ? nw.App.dataPath : appRoot, 'workspace'),
);

console.log = (...args) => {
  process.stdout.write(format(...args) + '\n');
};

// 预打包的运行时 ESM 依赖（NW.js 主进程的 require(esm) 对 import.meta.url 有兼容问题）
dbg('start', appRoot, dataDir);
const runtimeDeps = require(path.join(appRoot, 'dist', 'runtime-deps.cjs'));
// React Refresh 必须在 react-dom 加载前注入全局 hook。
runtimeDeps.reactRefresh.injectIntoGlobalHook(globalThis);
dbg('deps loaded');
const { Kernel } = require(path.join(appRoot, 'dist', 'kernel.mjs'));
dbg('kernel loaded');

const kernel = new Kernel({
  dir: dataDir,
  rootDir: appRoot,
  evaluator: 'vm',
  modules: {
    '@unocss/core': runtimeDeps.unoCore,
    '@unocss/preset-wind3': runtimeDeps.unoWind,
    '@unocss/preset-icons': runtimeDeps.unoIcons,
    '@iconify-json/lucide/icons.json': { default: runtimeDeps.lucideIcons },
    'react-refresh/runtime': runtimeDeps.reactRefresh,
  },
});

(async () => {
  try {
    dbg('constructing kernel');
    const restored = await kernel.restoreImage();
    dbg('restored', restored);
    if (!restored) {
      await kernel.loadSeed(path.join(appRoot, 'seed', 'core.tsx'));
      dbg('seed loaded');
      console.log('[runtime] seed loaded -> ' + dataDir);
    } else {
      console.log('[runtime] restored ' + dataDir);
    }
    // 在后台页隐藏 DOM 中挂载唯一的 React root，所有可见窗口都是 portal。
    const host = require(path.join(appRoot, 'dist', 'host.cjs'));
    host.mountHost();
    dbg('host mounted');
    kernel.startAutoSave();
    process.on('exit', () => {
      try {
        kernel.save();
        kernel.close();
      } catch {
        /* ignore */
      }
    });
    dbg('booting');
    if (typeof globalThis.boot === 'function') {
      await kernel.run('await boot()', { capture: false, save: false });
    }
    dbg('booted');
    kernel.capture();
    kernel.save();
  } catch (error) {
    dbg('startup failed', error && error.stack ? error.stack : error);
    console.error('[nw] startup failed:', error && error.stack ? error.stack : error);
    try {
      nw.App.quit();
    } catch {
      /* ignore */
    }
  }
})();
