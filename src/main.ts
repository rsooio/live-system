import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Kernel } from './kernel.ts';

const seedFile = fileURLToPath(new URL('../seed/core.tsx', import.meta.url));
const runtimeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.LIVE_DATA_DIR || path.join(process.cwd(), 'workspace');

const kernel = new Kernel({ dir: dataDir, rootDir: runtimeRoot });

const restored = await kernel.restoreImage();
if (restored) {
  console.log(`[runtime] restored ${dataDir}`);
} else {
  await kernel.loadSeed(seedFile);
  console.log(`[runtime] seed loaded -> ${dataDir}`);
}

kernel.startAutoSave();
process.on('exit', () => {
  kernel.save();
  kernel.close();
});
process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));

if (typeof (globalThis as any).boot === 'function') {
  try {
    await kernel.run('await boot()', { capture: false, save: false });
    kernel.capture();
    kernel.save();
  } catch (error) {
    console.error('boot 失败:', (error as Error)?.message ?? error);
  }
}

if (typeof (globalThis as any).main === 'function') {
  await kernel.run('main()', { capture: false, save: false });
} else {
  console.log('runtime ready (no main() defined)');
}
kernel.capture();
kernel.save();
