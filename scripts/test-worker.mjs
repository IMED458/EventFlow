// Runs the end-to-end tests against a local copy of the Worker + D1 (wrangler dev).
// A fresh, empty database is used every time.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createServer } from 'node:net';
// a port nothing else is using
const port = await new Promise((resolve) => {
  const srv = createServer().listen(0, '127.0.0.1', () => {
    const p = srv.address().port;
    srv.close(() => resolve(p));
  });
});
const state = mkdtempSync(join(tmpdir(), 'eventflow-d1-'));
const dev = spawn('npx', ['wrangler', 'dev', '--local', '--port', String(port), '--persist-to', state, '--log-level', 'warn'], { stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
dev.stdout.on('data', (d) => (log += d));
dev.stderr.on('data', (d) => (log += d));

const api = `http://127.0.0.1:${port}`;
const stop = (code) => {
  dev.kill('SIGTERM');
  rmSync(state, { recursive: true, force: true });
  process.exit(code);
};
for (let i = 0; ; i++) {
  try {
    if ((await fetch(`${api}/health`)).ok) break;
  } catch {}
  if (i > 120) {
    console.error('wrangler dev did not start\n' + log);
    stop(1);
  }
  await new Promise((r) => setTimeout(r, 500));
}
const files = process.argv.slice(2).length ? process.argv.slice(2) : ['tests/firebase.test.ts', 'tests/domain.test.ts'];
const t = spawn('npx', ['tsx', '--test', '--test-force-exit', '--test-concurrency=1', ...files], { stdio: 'inherit', env: { ...process.env, EVENTFLOW_API: api } });
t.on('exit', (code) => {
  if (code) console.error(log.split('\n').slice(-40).join('\n'));
  stop(code ?? 1);
});
