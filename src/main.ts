import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Kernel } from './kernel.ts';

const seedFile = fileURLToPath(new URL('../seed/core.js', import.meta.url));
const imagePath = process.env.LIVE_IMAGE || path.join(process.cwd(), 'workspace', 'image.json');

const kernel = new Kernel({ imagePath });

if (existsSync(imagePath)) {
  await kernel.restoreImage();
  console.log(`[runtime] restored ${imagePath}`);
} else {
  await kernel.loadSeed(seedFile);
  console.log(`[runtime] seed loaded -> ${imagePath}`);
}

kernel.startAutoSave();
process.on('exit', () => kernel.save());
process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));

const entry = process.env.LIVE_IPC === '1' ? 'bridgeMain' : 'main';
if (typeof (globalThis as any)[entry] === 'function') {
  try {
    await kernel.run(`${entry}()`, { capture: false, save: false });
  } catch (error) {
    console.error('Error:', (error as Error)?.message ?? error);
  }
} else {
  console.log(`runtime ready (no ${entry}() defined)`);
}
kernel.capture();
kernel.save();
