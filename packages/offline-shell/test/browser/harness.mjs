import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { generateWorker } from '../../dist/index.js';

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

export async function createHarness() {
  const root = await mkdtemp(join(tmpdir(), 'offline-shell-browser-'));
  const deployments = {};
  const client = await readFile(new URL('../../dist/client.js', import.meta.url));
  for (const [name, activation] of [['A', 'waiting'], ['B', 'waiting'], ['I', 'immediate']]) {
    const directory = join(root, name);
    await mkdir(directory);
    const files = {
      'index.html': `<!doctype html><title>${name}</title><link rel="stylesheet" href="style.css"><script src="app.js"></script><img src="image.svg"><p>${name}</p>`,
      'other.html': `<!doctype html><p>other ${name}</p>`,
      'style.css': `body { --deployment: "${name}"; }`,
      'app.js': `window.deployment = "${name}";`,
      'image.svg': `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><text y="8">${name}</text></svg>`,
      'client.js': client,
      ...(name === 'A' ? { 'old.js': 'old asset' } : {}),
    };
    for (const [file, bytes] of Object.entries(files)) await writeFile(join(directory, file), bytes);
    const result = await generateWorker({ directory, navigation: { shell: 'index.html', ignoreSearch: true }, activation });
    const assets = new Map();
    for (const file of [...Object.keys(files), 'sw.js']) assets.set(file, await readFile(join(directory, file)));
    deployments[name] = { assets, version: result.version };
  }
  const mounts = new Map([['/', 'A'], ['/mecard/', 'A'], ['/sibling/', 'A']]);
  const faults = new Map();
  const requests = [];
  let disconnected = false;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    requests.push({ method: req.method, path: url.pathname, search: url.search, range: !!req.headers.range });
    res.setHeader('Cache-Control', 'no-store');
    if (disconnected) { req.socket.destroy(); return; }
    const mount = [...mounts.keys()].sort((a,b) => b.length-a.length).find(p => url.pathname.startsWith(p));
    const file = url.pathname.slice(mount.length) || 'index.html';
    const fault = faults.get(file);
    const bytes = deployments[mounts.get(mount)]?.assets.get(file);
    if (fault === '404' || !bytes) { res.writeHead(404).end(); return; }
    if (fault === 'redirect') { res.writeHead(302, { Location: mount + 'other.html' }).end(); return; }
    if (fault === 'interrupt') { res.writeHead(200, { 'Content-Length': bytes.length + 100 }); res.write(bytes.subarray(0, 2)); res.destroy(); return; }
    if (typeof fault === 'number') await new Promise(resolve => setTimeout(resolve, fault));
    res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream' });
    res.end(fault === 'wrong' ? '<html>deployment error</html>' : bytes);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, mounts, faults, requests, deployments, disconnect(value) { disconnected = value; },
    async close() { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true }); } };
}
