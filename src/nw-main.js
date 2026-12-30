'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { format } = require('node:util');

const startPath = nw.App.startPath;
const packaged = !fs.existsSync(path.join(startPath, 'seed', 'core.tsx'));
const appRoot = packaged ? process.cwd() : startPath;
const dataDir = path.resolve(
  process.env.LIVE_DATA_DIR || path.join(packaged ? nw.App.dataPath : appRoot, 'workspace'),
);

console.log = (...args) => process.stdout.write(format(...args) + '\n');

const deps = require(path.join(appRoot, 'dist', 'runtime-deps.cjs'));
deps.reactRefresh.injectIntoGlobalHook(globalThis);
const { Kernel } = require(path.join(appRoot, 'dist', 'kernel.cjs'));
const kernel = new Kernel({
  dir: dataDir,
  rootDir: appRoot,
  modules: {
    '@unocss/core': deps.unoCore,
    '@unocss/preset-wind3': deps.unoWind,
    '@unocss/preset-icons': deps.unoIcons,
    '@iconify-json/lucide/icons.json': { default: deps.lucideIcons },
    'react-refresh/runtime': deps.reactRefresh,
    marked: { marked: deps.marked },
  },
});

(async () => {
  try {
    const restored = await kernel.restoreImage();
    if (!restored) {
      await kernel.loadSeed(path.join(appRoot, 'seed', 'core.tsx'));
      console.log('[runtime] seed loaded -> ' + dataDir);
    } else {
      console.log('[runtime] restored ' + dataDir);
    }
    require(path.join(appRoot, 'dist', 'host.cjs')).mountHost();
    kernel.startAutoSave();
    process.on('exit', () => {
      try {
        kernel.save();
        kernel.close();
      } catch {
        /* ignore */
      }
    });
    if (typeof globalThis.boot === 'function') {
      await kernel.run('await boot()', { capture: false, save: false });
    }
    kernel.capture();
    kernel.save();
  } catch (error) {
    console.error('[nw] startup failed:', error && error.stack ? error.stack : error);
    try {
      nw.App.quit();
    } catch {
      /* ignore */
    }
  }
})();
