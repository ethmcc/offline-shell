import test from 'node:test';
import assert from 'node:assert/strict';
import { webkit } from 'playwright';
import { createHarness } from './harness.mjs';

const browser = await webkit.launch();
const h = await createHarness();
console.log('Playwright WebKit:', browser.version());
test.after(async () => { await browser.close(); await h.close(); });

async function status(page, mount) {
  return page.evaluate(async mount => {
    const { registerOffline } = await import(mount + 'client.js');
    return registerOffline({ workerUrl: mount + 'sw.js', timeoutMs: 8000 });
  }, mount);
}
async function open(context, mount) {
  const page = await context.newPage();
  await page.goto(h.origin + mount);
  const result = await status(page, mount);
  assert.equal(result.ready, true, JSON.stringify(result));
  await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  return page;
}
async function update(page) {
  return page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('update timeout')), 12000);
      reg.addEventListener('updatefound', () => {
        const worker = reg.installing;
        const check = () => {
          if (['installed', 'activated', 'redundant'].includes(worker.state)) {
            clearTimeout(timer); resolve(worker.state);
          }
        };
        worker.addEventListener('statechange', check); check();
      }, { once: true });
      reg.update().catch(() => {});
    });
  });
}
async function offline(page, mount, name) {
  h.disconnect(true);
  try {
    const response = await page.goto(h.origin + mount + '?synthetic=1');
    assert.equal(response.fromServiceWorker(), true);
    assert.equal(await page.title(), name);
    assert.equal(await page.evaluate(() => window.deployment), name);
    assert.equal(await page.locator('img').evaluate(i => i.complete && i.naturalWidth > 0), true);
    assert.equal(await page.locator('body').evaluate(e => getComputedStyle(e).getPropertyValue('--deployment').includes(window.deployment)), true);
    await assert.rejects(page.request.get(h.origin + mount + 'uncached-control', { timeout: 3000 }));
  } finally { h.disconnect(false); }
}
for (const mount of ['/', '/mecard/']) {
  test('first install and routing ' + mount, async () => {
    h.mounts.set(mount, 'A');
    const context = await browser.newContext();
    try {
      const page = await open(context, mount);
      for (const path of ['index.html', 'other.html']) {
        const response = await page.goto(h.origin + mount + path);
        assert.equal(response.fromServiceWorker(), true);
      }
      await page.goto(h.origin + mount);
      const start = h.requests.length;
      await page.evaluate(url => fetch(url, { mode: 'no-cors' }), h.origin.replace('127.0.0.1', 'localhost') + '/style.css');
      const results = await page.evaluate(async () => {
        const paths = ['style.css?q=1', 'unknown/nested', 'app.js'];
        return Promise.all([
          ...paths.map(p => fetch(p).then(r => r.status)),
          fetch('style.css', { method: 'POST' }).then(r => r.status),
          fetch('style.css', { headers: { Range: 'bytes=0-2' } }).then(r => r.status)
        ]);
      });
      assert.equal(results[1], 404);
      assert.ok(h.requests.slice(start).some(r => r.search === '?q=1'));
      assert.ok(h.requests.slice(start).some(r => r.method === 'POST'));
      assert.ok(h.requests.slice(start).some(r => r.range));
      await offline(page, mount, 'A');
      h.disconnect(true);
      try {
        for (const path of ['style.css?q=1', 'unknown/nested']) {
          assert.equal(await page.evaluate(p => fetch(p).then(() => true, () => false), path), false);
        }
      } finally { h.disconnect(false); }
    } catch (e) { console.error(h.requests.slice(-30)); throw e; }
    finally { await context.close(); }
  });
}
test('waiting update, close clients, rollback and scope isolation', async () => {
  const mount = '/mecard/';
  h.mounts.set(mount, 'A'); h.mounts.set('/sibling/', 'A');
  const context = await browser.newContext();
  try {
    const page = await open(context, mount);
    const second = await open(context, mount);
    const sibling = await open(context, '/sibling/');
    await page.evaluate(() => caches.open('unrelated'));
    h.mounts.set(mount, 'B');
    assert.equal(await update(page), 'installed');
    const s = await status(page, mount);
    assert.equal(s.version, h.deployments.A.version); assert.equal(s.updateWaiting, true);
    await page.close(); await second.close();
    const probe = await context.newPage();
    await probe.goto(h.origin + mount);
    await probe.waitForFunction(async () => {
      const r = await navigator.serviceWorker.getRegistration();
      return r?.active?.state === 'activated' && !r.waiting;
    });
    assert.equal((await status(probe, mount)).version, h.deployments.B.version);
    await offline(probe, mount, 'B');
    assert.equal((await status(sibling, '/sibling/')).version, h.deployments.A.version);
    await probe.goto(h.origin + mount);
    h.mounts.set(mount, 'A');
    await update(probe);
    await probe.close();
    const restored = await context.newPage();
    await restored.goto(h.origin + mount);
    assert.equal((await status(restored, mount)).version, h.deployments.A.version);
    const keys = await restored.evaluate(() => caches.keys());
    assert.ok(keys.includes('unrelated'));
    assert.ok(keys.some(k => k.includes(encodeURIComponent(h.origin + '/sibling/'))));
    assert.ok(!keys.some(k => k.endsWith(h.deployments.B.version)));
  } finally { await context.close(); }
});
test('immediate update and storage loss', async () => {
  const mount = '/mecard/'; h.mounts.set(mount, 'A');
  const context = await browser.newContext();
  try {
    const page = await open(context, mount);
    h.mounts.set(mount, 'I');
    await update(page);
    await page.waitForFunction(async () => {
      const r = await navigator.serviceWorker.getRegistration();
      return r?.active?.state === 'activated' && !r.waiting && !r.installing;
    });
    assert.equal((await status(page, mount)).version, h.deployments.I.version);
    assert.equal(await page.evaluate(() => fetch('old.js').then(r => r.status)), 404);
    await offline(page, mount, 'I');
    await page.evaluate(async () => {
      const names = await caches.keys();
      for (const n of names) {
        const c = await caches.open(n);
        await c.delete(new URL('app.js', location.href).href);
      }
    });
    assert.equal((await status(page, mount)).reason, 'missing');
    const start = h.requests.length;
    await page.evaluate(() => fetch('app.js').then(r => r.text()));
    assert.ok(h.requests.slice(start).some(r => r.path.endsWith('/app.js')));
    assert.equal((await status(page, mount)).reason, 'missing');
  } finally { await context.close(); }
});
for (const fault of ['404', 'redirect', 'wrong', 'interrupt']) {
  test('broken deployment ' + fault, async () => {
    const mount = '/mecard/'; h.mounts.set(mount, 'A'); h.faults.clear();
    const context = await browser.newContext();
    try {
      const page = await open(context, mount);
      h.mounts.set(mount, 'B'); h.faults.set('app.js', fault);
      assert.equal(await update(page), 'redundant');
      assert.equal((await status(page, mount)).version, h.deployments.A.version);
      await offline(page, mount, 'A');
      h.faults.clear();
      await page.goto(h.origin + mount);
      assert.equal(await update(page), 'installed');
    } finally { h.faults.clear(); await context.close(); }
  });
}

test('broken first installation returns a bounded negative status', async () => {
  const mount = '/mecard/'; h.mounts.set(mount, 'A'); h.faults.set('app.js', 'wrong');
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(h.origin + mount);
    const result = await status(page, mount);
    assert.equal(result.ready, false);
    assert.ok(['installation', 'timeout'].includes(result.reason));
  } finally { h.faults.clear(); await context.close(); }
});
