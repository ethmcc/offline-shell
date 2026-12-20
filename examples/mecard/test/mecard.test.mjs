import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { extname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { webkit } from 'playwright';
import { createServer as createViteServer } from 'vite';

const appDirectory = fileURLToPath(new URL('../', import.meta.url));
const directory = join(appDirectory, 'dist');

function snapshot() {
  return Object.fromEntries(readdirSync(directory).sort().map(name => [name, readFileSync(join(directory, name))]));
}

test('production output is reproducible and contains the selected assets', () => {
  execFileSync(process.execPath, ['build.mjs'], { cwd: appDirectory });
  const first = snapshot();
  execFileSync(process.execPath, ['build.mjs'], { cwd: appDirectory });
  assert.deepEqual(snapshot(), first);
  const worker = first['sw.js'].toString();
  const config = JSON.parse(worker.match(/^const config = (.+);$/m)[1]);
  assert.equal(config.activation, 'immediate');
  assert.deepEqual(config.navigation, { shell: 'index.html', ignoreSearch: true });
  assert.equal(config.entries.length, 4);
  assert.deepEqual(config.entries.map(entry => entry.path).sort(),
    Object.keys(first).filter(name => name !== 'sw.js').sort());
  for (const { path, integrity } of config.entries) {
    assert.equal(integrity, 'sha256-' + createHash('sha256').update(first[path]).digest('base64'));
  }
  assert.equal((first['index.html'].toString().match(/<script defer src="card.min.js"><\/script>/g) || []).length, 1);
  assert.doesNotMatch(first['index.html'].toString(), /src="(?:qrcode|card)\.js"/);
  assert.match(first['card.min.js'].toString(), /Copyright \(c\) 2009 Kazuhiko Arase/);
  assert.equal(JSON.parse(first['manifest.webmanifest']).start_url, undefined);
});

async function assertQrRendered(page) {
  const qr = page.getByRole('img', { name: 'Contact QR code' });
  assert.ok(await qr.isVisible());
  const hasContrast = await qr.evaluate(canvas => {
    const { width, height } = canvas;
    const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
    const pixels = new Uint32Array(data.buffer);
    return pixels.some(pixel => pixel !== pixels[0]);
  });
  assert.ok(hasContrast, 'Expected a nonblank QR code');
}

test('WebKit serves both production mounts offline and leaves Vite unregistered', async () => {
  let disconnected = false;
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
    '.jpg': 'image/jpeg', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
  const files = snapshot();
  const server = createHttpServer((req, res) => {
    if (disconnected) return req.socket.destroy();
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const relative = pathname.replace(/^\/mecard\//, '').replace(/^\//, '') || 'index.html';
    if (!Object.hasOwn(files, relative)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': types[extname(relative)] || 'application/octet-stream',
      'Cache-Control': 'no-store' });
    res.end(files[relative]);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  let vite;
  try {
    browser = await webkit.launch();
    const origin = 'http://127.0.0.1:' + server.address().port;
    for (const mount of ['/', '/mecard/']) {
      disconnected = false;
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        await page.goto(origin + mount + '?TEL=2025550100&EMAIL=test%40example.com');
        await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
        const verification = await page.evaluate(async () => {
          const registration = await navigator.serviceWorker.ready;
          return await new Promise(resolve => {
            const channel = new MessageChannel();
            channel.port1.onmessage = event => { channel.port1.close(); resolve(event.data); };
            registration.active.postMessage({ type: 'offline-shell/verify', protocol: 1 }, [channel.port2]);
          });
        });
        assert.equal(verification.status, 'complete');
        const keys = await page.evaluate(async () => {
          const names = await caches.keys();
          return (await (await caches.open(names.find(name => name.startsWith('offline-shell:')))).keys()).map(r => r.url);
        });
        assert.equal(keys.length, 4);
        assert.ok(keys.every(url => !new URL(url).search));
        assert.equal(await page.locator('a[href^="mailto:"]').count(), 1);
        disconnected = true;
        await page.goto(origin + mount + '?tel=2025550101');
        assert.equal(await page.locator('a[href="tel:2025550101"]').count(), 1);
        assert.equal(await page.locator('a[href^="mailto:"]').count(), 0);
        await assertQrRendered(page);
      } finally { await context.close(); }
    }
    disconnected = false;
    for (const [failure, message] of [
      ['unsupported', 'Offline setup requires a supported browser and HTTPS.'],
      ['missing', 'Offline files are incomplete. Clear this site’s data while online, then reload.'],
      ['registration', 'Offline setup failed. Reconnect and reload to try again.']
    ]) {
      const context = await browser.newContext();
      try {
        await context.addInitScript(failure => {
          if (failure === 'unsupported') {
            Object.defineProperty(window, 'isSecureContext', { value: false });
            return;
          }
          const worker = {
            state: 'activated',
            addEventListener() {},
            postMessage(_message, ports) {
              ports[0].postMessage({ type: 'offline-shell/verify', protocol: 1,
                version: 'a'.repeat(64), status: 'missing' });
            }
          };
          Object.defineProperty(navigator, 'serviceWorker', { value: {
            async register() {
              if (failure === 'registration') throw new Error('Registration failed');
              return { scope: location.origin + '/', active: worker };
            }
          } });
        }, failure);
        const page = await context.newPage();
        await page.goto(origin + '/?tel=2025550100');
        await page.getByRole('status').filter({ hasText: message }).waitFor();
        assert.equal(await page.locator('a[href="tel:2025550100"]').count(), 1);
        await assertQrRendered(page);
      } finally { await context.close(); }
    }
    vite = await createViteServer({ configFile: false, root: appDirectory, server: { host: '127.0.0.1', port: 0 } });
    await vite.listen();
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.goto('http://127.0.0.1:' + vite.httpServer.address().port + '/?tel=2025550100');
      await page.locator('a[href="tel:2025550100"]').waitFor();
      assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), 0);
    } finally { await context.close(); }
  } finally {
    await vite?.close();
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
});
