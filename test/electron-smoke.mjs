import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { decodeValue } from '../src/kernel.ts';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tempDir = mkdtempSync(path.join(os.tmpdir(), 'live-electron-'));
const dataDir = tempDir;
const hookPath = path.join(root, 'test', 'electron-hook.cjs');

let llmCalls = 0;
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    try {
      const payload = JSON.parse(body);
      const messages = Array.isArray(payload.messages) ? payload.messages : [];
      llmCalls++;
      const hasToolResult = messages.some((m) => m && m.role === 'tool');
      const message = hasToolResult
        ? { role: 'assistant', content: 'electron done: 42' }
        : {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'call_electron_1',
                type: 'function',
                function: {
                  name: 'eval',
                  arguments: JSON.stringify({
                    code: 'var electronAnswer = 6 * 7; state.electron = electronAnswer; electronAnswer',
                  }),
                },
              },
            ],
          };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message }] }));
    } catch (error) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: String(error) } }));
    }
  });
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
const address = server.address();
const endpoint = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/chat/completions`;

async function hasXvfb() {
  return await new Promise((resolve) => {
    const p = spawn('which', ['xvfb-run']);
    p.on('exit', (code) => resolve(code === 0));
    p.on('error', () => resolve(false));
  });
}

async function runElectron(phase) {
  const resultPath = path.join(tempDir, `result-${phase}.json`);
  const shotPath = path.join(tempDir, `shot-${phase}.png`);
  const electronBin = path.join(root, 'node_modules', '.bin', 'electron');
  const useXvfb = process.platform === 'linux' && (await hasXvfb());
  const cmd = useXvfb ? 'xvfb-run' : electronBin;
  const cmdArgs = useXvfb ? ['-a', electronBin, '.', '--no-sandbox'] : ['.', '--no-sandbox'];
  const status = await new Promise((resolve, reject) => {
    const child = spawn(cmd, cmdArgs, {
      cwd: root,
      env: {
        ...process.env,
        LIVE_DATA_DIR: dataDir,
        LIVE_PORT: '0',
        LIVE_ELECTRON_TEST_HOOK: hookPath,
        LIVE_SMOKE_PHASE: phase,
        LIVE_SMOKE_RESULT: resultPath,
        LIVE_SMOKE_SHOT: shotPath,
        LIVE_NO_SANDBOX: '1',
        DEEPSEEK_ENDPOINT: endpoint,
        DEEPSEEK_API_KEY: 'test-key',
        DEEPSEEK_MODEL: 'mock-model',
      },
      stdio: 'inherit',
      timeout: 60_000,
    });
    child.on('error', reject);
    child.on('exit', (code) => resolve(code));
  });
  assert.equal(status, 0, `electron phase ${phase} exit code ${status}`);
  assert.ok(existsSync(resultPath), `result file missing for phase ${phase}`);
  const result = JSON.parse(readFileSync(resultPath, 'utf8'));
  assert.equal(result.ok, true, `phase ${phase} failed: ${JSON.stringify(result.data)}`);
  assert.ok(existsSync(shotPath), `screenshot missing for phase ${phase}`);
  return { result, shotPath };
}

try {
  const p1 = await runElectron('1');
  assert.equal(llmCalls, 2);

  const dir = dataDir;
  const dbPath = path.join(dir, 'runtime.db');
  assert.ok(existsSync(dbPath));
  const db = new DatabaseSync(dbPath);
  const snapshots = db.prepare('SELECT revision, source FROM snapshots ORDER BY revision ASC').all();
  assert.ok(snapshots.length >= 2);
  assert.ok(String(snapshots.at(-1).source).includes('var electronAnswer = 6 * 7;'));
  const stateRow = db.prepare('SELECT data FROM runtime_state WHERE id = 1').get();
  const state = decodeValue(String(stateRow.data));
  assert.equal(state.electron, 42);
  db.close();
  assert.ok(Array.isArray(state.messages) && state.messages.length >= 4);

  const p2 = await runElectron('2');
  assert.equal(llmCalls, 2, 'phase2 should not call LLM');
  console.log('electron smoke ok');
  console.log('screenshots:', p1.shotPath, p2.shotPath);
} finally {
  server.close();
  rmSync(tempDir, { recursive: true, force: true });
}
