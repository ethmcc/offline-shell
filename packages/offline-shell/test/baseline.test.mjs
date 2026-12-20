import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { generateWorker } from 'offline-shell';
import { registerOffline } from 'offline-shell/client';

test('package entries load and the worker template parses as a classic script', async () => {
  assert.equal(typeof generateWorker, 'function');
  assert.deepEqual(await registerOffline({ workerUrl: './sw.js' }), {
    ready: false, reason: 'unsupported', updateWaiting: false,
  });
  const client = await readFile(new URL('../dist/client.js', import.meta.url));
  const browserModule = await import('data:text/javascript;base64,' + client.toString('base64'));
  assert.equal(typeof browserModule.registerOffline, 'function');
  assert.equal('supportsOffline' in browserModule, false);

  const template = await readFile(new URL('../dist/worker.template.js', import.meta.url), 'utf8');
  assert.equal(template, await readFile(new URL('../src/worker.template.js', import.meta.url), 'utf8'));
  new Script(template);

  const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
  assert.match(execFileSync(process.execPath, [cli, '--help'], { encoding: 'utf8' }), /^Usage: offline-shell build/);
});
