import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { registerOffline } from 'offline-shell/client';

const version = 'a'.repeat(64);
const complete = { type: 'offline-shell/verify', protocol: 1, version, status: 'complete' };

class Worker extends EventTarget {
  constructor(state = 'activated', reply = complete) {
    super();
    this.state = state;
    this.postMessage = (data, [port]) => {
      this.request = data;
      if (reply) port.postMessage(reply);
    };
  }

  change(state) {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
}

function setup(t, active = new Worker()) {
  const registration = { scope: 'https://site.test/app/', active, installing: null, waiting: null };
  const register = t.mock.fn(async () => registration);
  const globals = {
    isSecureContext: true,
    navigator: { serviceWorker: { register } },
    document: { baseURI: 'https://site.test/app/base.html', URL: 'https://site.test/app/index.html' },
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }
  const request = () => registerOffline({ workerUrl: './sw.js', timeoutMs: 1000 });
  return { registration, register, request };
}

test('verifies the active worker even with a waiting update', async t => {
  const { registration, register, request } = setup(t);
  registration.waiting = new Worker('installed');
  assert.deepEqual(await request(), { ready: true, version, updateWaiting: true });
  assert.deepEqual(register.mock.calls[0].arguments, ['https://site.test/app/sw.js']);
  assert.deepEqual(registration.active.request, { type: 'offline-shell/verify', protocol: 1 });
  assert.equal(registration.waiting.request, undefined);
});

test('waits for activation on first install', async t => {
  const worker = new Worker('activating');
  const { request } = setup(t, worker);
  const result = request();
  await setImmediate();
  assert.equal(worker.request, undefined);
  worker.change('activated');
  assert.equal((await result).ready, true);
});

test('retries when a silent worker is replaced', async t => {
  const original = new Worker('activated', null);
  const { registration, request } = setup(t, original);
  const result = request();
  await setImmediate();
  assert.ok(original.request);
  registration.active = new Worker();
  original.change('redundant');
  assert.equal((await result).ready, true);
  assert.equal(getEventListeners(original, 'statechange').length, 0);
});

test('reports a failed first install', async t => {
  const { registration, request } = setup(t, null);
  registration.installing = new Worker('installing');
  const result = request();
  await setImmediate();
  registration.installing.change('redundant');
  assert.equal((await result).reason, 'installation');
});

for (const [status, reason] of [['missing', 'missing'], ['storage-error', 'storage'], ['invalid', 'protocol']]) {
  test('handles verification reply ' + status, async t => {
    const { request } = setup(t, new Worker('activated', { ...complete, status }));
    const expected = { ready: false, reason, updateWaiting: false };
    if (reason !== 'protocol') expected.version = version;
    assert.deepEqual(await request(), expected);
  });
}

test('rejects an out-of-scope document even when its base resolves inside the worker scope', async t => {
  const { request, registration } = setup(t);
  document.URL = 'https://site.test/application/';
  assert.deepEqual(await request(), { ready: false, reason: 'registration', updateWaiting: false });
  assert.equal(registration.active.request, undefined);
});

test('reports unsupported when the browser denies access to the service worker API', async t => {
  const { request, register } = setup(t);
  Object.defineProperty(navigator, 'serviceWorker', {
    get() { throw new DOMException('Access denied', 'SecurityError'); },
  });
  assert.deepEqual(await request(), { ready: false, reason: 'unsupported', updateWaiting: false });
  assert.equal(register.mock.callCount(), 0);
});

test('registration and a silent worker share one timeout', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const active = new Worker('activated', null);
  const { request } = setup(t, active);
  const result = request();
  t.mock.timers.tick(700);
  await setImmediate();
  assert.ok(active.request);
  t.mock.timers.tick(300);
  assert.equal((await result).reason, 'timeout');
  assert.equal(getEventListeners(active, 'statechange').length, 0);
});

test('a late registration never starts verification', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { register, registration, request } = setup(t);
  const late = Promise.withResolvers();
  register.mock.mockImplementation(() => late.promise);
  const result = request();
  t.mock.timers.tick(1000);
  assert.equal((await result).reason, 'timeout');
  late.resolve(registration);
  await setImmediate();
  assert.equal(registration.active.request, undefined);
});
