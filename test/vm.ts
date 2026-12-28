import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Kernel } from '../src/kernel.ts';

const rootDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const phase = process.env.VM_PHASE;

if (!phase) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'live-vm-'));
  try {
    for (const p of ['1', '2']) {
      const res = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(import.meta.url)], {
        cwd: rootDir,
        env: { ...process.env, VM_PHASE: p, VM_DIR: dir },
        stdio: 'inherit',
      });
      if (res.status !== 0) process.exit(res.status ?? 1);
    }
    console.log('vm ok');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
} else if (phase === '1') {
  const k = new Kernel({ dir: process.env.VM_DIR!, evaluator: 'vm', rootDir });
  assert.equal(await k.run('1 + 2'), 3);
  assert.equal(await k.run('var x = 10; x'), 10);
  assert.equal(await k.run('function add(a, b) { return a + b + x; } add(1, 2)'), 13);
  assert.equal(await k.run('var x = 20; add(1, 2)'), 23);
  assert.equal(await k.run('var ax = await Promise.resolve(5); ax * 2'), 10);
  assert.equal(await k.run('let temp = await Promise.resolve(3); temp'), 3);
  assert.equal(await k.run('(await import("node:path")).join("a", "b")'), 'a/b');
  assert.ok(k.sourceView().includes('function add(a, b)'));
  await assert.rejects(() => k.run('var = ;'));
  await assert.rejects(() => k.run('return 1'), /Illegal return/);
  await assert.rejects(() => k.run('var fetch = 1;'), /保留的全局名/);
  assert.equal(typeof globalThis.fetch, 'function');

  await k.run('var jsx = (tag, props, ...children) => ({ tag, props, children }); var Fragment = "frag";');
  const jsxOut = await k.run('var Card = (p: { label: string }) => <div class="p-2">{p.label}</div>; Card({ label: "vm" })');
  assert.equal(jsxOut.tag, 'div');
  assert.equal(jsxOut.props.class, 'p-2');
  assert.ok(k.sourceView().includes('<div class="p-2">{p.label}</div>'));
  k.snapshot('vm', true);
  k.save();
  k.close();
  console.log('vm phase1 ok');
} else {
  const k2 = new Kernel({ dir: process.env.VM_DIR!, evaluator: 'vm', rootDir });
  assert.equal(await k2.restoreImage(), true);
  assert.equal(await k2.run('add(3, 4)'), 27);
  assert.ok(k2.sourceView().includes('<div class="p-2">{p.label}</div>'));
  k2.close();
  console.log('vm phase2 ok');
}
