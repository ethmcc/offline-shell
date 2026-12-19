'use strict';

const config = /* OFFLINE_SHELL_CONFIG */ null;
const scope = self.registration.scope;
const scopeUrl = new URL(scope);
const assets = config.entries.map(({ path, integrity }) => ({
  url: new URL(path, scope).href,
  integrity,
}));
const assetUrls = new Set(assets.map(({ url }) => url));
const shellUrl = config.navigation && new URL(config.navigation.shell, scope).href;
const namespace = 'offline-shell:v1:' + encodeURIComponent(scope) + ':';
const cacheName = namespace + config.version;

self.addEventListener('install', (event) => {
  event.waitUntil(precache());
});

async function precache() {
  const cache = await caches.open(cacheName);
  await cache.addAll(assets.map(({ url, integrity }) => new Request(url, {
    cache: 'reload',
    credentials: 'omit',
    mode: 'same-origin',
    redirect: 'error',
    integrity,
  })));
  if (config.activation === 'immediate') await self.skipWaiting();
}

self.addEventListener('activate', (event) => {
  event.waitUntil(activate());
});

async function activate() {
  try {
    const names = await caches.keys();
    for (const name of names) {
      if (name === cacheName || !name.startsWith(namespace)) continue;
      const version = name.slice(namespace.length);
      if (version.length !== 64 || /[^a-f0-9]/.test(version)) continue;
      try {
        await caches.delete(name);
      } catch (error) {
        console.warn('Offline Shell could not delete cache', name, error);
      }
    }
  } catch (error) {
    console.warn('Offline Shell could not list caches', error);
  }
  if (config.activation === 'immediate') await self.clients.claim();
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || request.headers.has('Range')) return;
  const url = new URL(request.url);
  if (url.origin !== scopeUrl.origin || !url.pathname.startsWith(scopeUrl.pathname)) return;

  if (shellUrl && request.mode === 'navigate' &&
      (config.navigation.ignoreSearch || !url.href.includes('?'))) {
    const canonicalUrl = url.origin + url.pathname;
    if (canonicalUrl === scope || canonicalUrl === shellUrl) {
      event.respondWith(cacheFirst(shellUrl, request));
      return;
    }
  }
  if (assetUrls.has(url.href)) event.respondWith(cacheFirst(url.href, request));
});

async function cacheFirst(key, request) {
  try {
    const response = await caches.match(key, { cacheName });
    if (response) return response;
  } catch (error) {
    console.warn('Offline Shell could not read cache', cacheName, error);
  }
  return fetch(request);
}

self.addEventListener('message', (event) => {
  const { data, ports } = event;
  if (data?.type !== 'offline-shell/verify' || data.protocol !== 1 || ports.length !== 1) return;
  event.waitUntil(verifyCache(ports[0]));
});

async function verifyCache(port) {
  let status = 'complete';
  try {
    for (const url of assetUrls) {
      if (await caches.match(url, { cacheName })) continue;
      status = 'missing';
      break;
    }
  } catch {
    status = 'storage-error';
  }
  try {
    port.postMessage({ type: 'offline-shell/verify', protocol: 1, version: config.version, status });
  } finally {
    port.close();
  }
}
