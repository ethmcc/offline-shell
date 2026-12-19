import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, writeFile, mkdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const requireFromExample = createRequire(new URL('../examples/mecard/package.json', import.meta.url));
const { build } = await import(pathToFileURL(requireFromExample.resolve('vite')).href);
const { webkit } = requireFromExample('playwright');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = await mkdtemp(path.join(tmpdir(), 'offline-shell-consumer-'));
const run = (cmd, args, cwd = temp) => execFileSync(cmd, args, { cwd, encoding: 'utf8' });
let server, browser, disconnected = false;
try {
  const packed = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', temp], path.join(root, 'packages/offline-shell')))[0];
  const files = packed.files.map(f => f.path);
  for (const required of ['dist/cli.js', 'dist/index.d.ts', 'dist/client.d.ts', 'dist/worker.template.js', 'LICENSE', 'README.md'])
    assert(files.includes(required), required);
  assert(files.every(f => f === 'package.json' || f === 'LICENSE' || f === 'README.md' || f.startsWith('dist/')));
  await writeFile(path.join(temp, 'package.json'), '{"private":true,"type":"module"}');
  run('npm', ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', path.join(temp, packed.filename)]);
  const installed = path.join(temp, 'node_modules/offline-shell');
  assert((await stat(path.join(installed, 'dist/cli.js'))).mode & 0o111);
  assert.equal(run(path.join(temp, 'node_modules/.bin/offline-shell'), ['--version'], '/').trim(), packed.version);
  const site = path.join(temp, 'site');
  await mkdir(site);
  await writeFile(path.join(site, 'index.html'), '<!doctype html><title>Consumer</title><script type="module" src="./entry.js"></script>');
  await writeFile(path.join(temp, 'entry.js'), "import { registerOffline } from 'offline-shell/client'; registerOffline({workerUrl:'./sw.js'}).then(r => window.result = r);");
  await build({ configFile: false, root: temp, logLevel: 'error', build: { outDir: site, emptyOutDir: false,
    lib: { entry: path.join(temp, 'entry.js'), formats: ['es'], fileName: () => 'entry.js' } } });
  const result = JSON.parse(run(path.join(temp, 'node_modules/.bin/offline-shell'), ['build', '--dir', site], '/'));
  const api = JSON.parse(run(process.execPath, ['--input-type=module', '-e', "import {generateWorker} from 'offline-shell'; console.log(JSON.stringify(await generateWorker({directory:'site'})))"]));
  assert.equal(result.version, api.version);
  server = createServer(async (req, res) => {
    if (disconnected) { req.socket.destroy(); return; }
    try {
      const name = new URL(req.url, 'http://localhost').pathname;
      const file = name === '/' ? 'index.html' : name.slice(1);
      if (!['index.html', 'entry.js', 'sw.js'].includes(file)) throw Error();
      res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : 'text/html');
      res.setHeader('Cache-Control', 'no-store');
      res.end(await readFile(path.join(site, file)));
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  browser = await webkit.launch();
  const context = await browser.newContext();
  const page = await context.newPage();
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  await page.goto(url);
  await page.waitForFunction(() => window.result?.ready === true);
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  disconnected = true;
  const response = await page.goto(url);
  assert.equal(response.fromServiceWorker(), true);
  await page.waitForFunction(() => window.result?.ready === true);
  console.log(JSON.stringify({ tarball: packed.filename, files: files.length, version: result.version, webkit: browser.version(), offline: true }));
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
  await rm(temp, { recursive: true, force: true });
}
