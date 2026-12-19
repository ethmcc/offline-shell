import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { mkdtemp, mkdir, readdir, readFile, writeFile, copyFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { gzipSync, brotliCompressSync, constants } from 'node:zlib';
import { generateWorker } from '../../packages/offline-shell/dist/index.js';
const require = createRequire(import.meta.url);
const { generateSW } = require('workbox-build');
const { build } = await import(pathToFileURL(require.resolve('vite')).href);
const { VitePWA } = await import(pathToFileURL(require.resolve('vite-plugin-pwa')).href);
const { minify } = require('terser');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const mecardDist = path.join(root, 'examples/mecard/dist');
const tmp = await mkdtemp(path.join(tmpdir(), 'offline-benchmark-'));
const assets = (await readdir(mecardDist)).filter(x => x !== 'sw.js' && !x.startsWith('.')).sort();
if (!assets.includes('index.html')) throw Error('Build MeCard before benchmarking');
const rows = [];
const measure = async (name, variant, files) => {
  let raw = 0, gzip = 0, brotli = 0;
  for (const file of files) {
    const b = Buffer.from(file);
    raw += b.length;
    gzip += gzipSync(b, { level: 9 }).length;
    brotli += brotliCompressSync(b, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
  }
  rows.push({ name, variant, raw, gzip, brotli });
};
const setup = async name => {
  const dir = path.join(tmp, name);
  await mkdir(dir);
  for (const f of assets) await copyFile(path.join(mecardDist, f), path.join(dir, f));
  return dir;
};
try {
  const data = await Promise.all(assets.map(f => readFile(path.join(mecardDist, f))));
  await measure(assets.length + ' shared assets', 'original', data);
  const shell = await setup('shell');
  await generateWorker({ directory: shell, files: assets, navigation: { shell: 'index.html', ignoreSearch: true }, activation: 'immediate' });
  const source = await readFile(path.join(shell, 'sw.js'), 'utf8');
  await measure('Offline Shell worker', 'readable', [source]);
  await measure('Offline Shell worker', 'minified', [(await minify(source)).code]);
  const client = await readFile(path.join(root, 'packages/offline-shell/dist/client.js'), 'utf8');
  await measure('Optional client module', 'readable ESM', [client]);
  await measure('Optional client module', 'minified ESM', [(await minify(client, { module: true })).code]);
  for (const mode of ['development', 'production']) {
    const dir = await setup('workbox-' + mode);
    await generateSW({ globDirectory: dir, globPatterns: assets, swDest: path.join(dir, 'sw.js'), mode,
      skipWaiting: true, clientsClaim: true, inlineWorkboxRuntime: false });
    const generated = (await readdir(dir)).filter(f => !assets.includes(f));
    const files = await Promise.all(generated.map(async f => {
      const contents = await readFile(path.join(dir, f));
      if (f !== 'sw.js.map') return contents;
      // Workbox embeds a random temporary path in this map. Normalize it for measurement.
      const map = JSON.parse(contents.toString());
      map.sources = map.sources.map(() => 'sw.js');
      return JSON.stringify(map);
    }));
    await measure('Workbox', mode, files);
    const project = path.join(tmp, 'vite-' + mode);
    await mkdir(project);
    const pub = path.join(project, 'public');
    await mkdir(pub);
    for (const f of assets) await copyFile(path.join(mecardDist, f), path.join(pub, f));
    await writeFile(path.join(project, 'entry.js'), 'console.log("benchmark");');
    const out = path.join(project, 'out');
    await build({ configFile: false, root: project, logLevel: 'error', plugins: [VitePWA({
      manifest: false, injectRegister: false,
      workbox: { globPatterns: assets, mode, skipWaiting: true, clientsClaim: true, inlineWorkboxRuntime: false }
    })], build: { outDir: out, rollupOptions: { input: path.join(project, 'entry.js') } } });
    const generatedPwa = (await readdir(out)).filter(f => f === 'sw.js' || /^workbox-.*\.js$/.test(f));
    if (generatedPwa.length < 2) throw Error('Missing PWA runtime');
    await measure('Vite PWA', mode, await Promise.all(generatedPwa.map(f => readFile(path.join(out, f)))));
  }
  const lock = JSON.parse(await readFile(new URL('./package-lock.json', import.meta.url)));
  const shellLock = JSON.parse(await readFile(path.join(root, 'packages/offline-shell/package-lock.json')));
  const counts = l => ({ direct: Object.keys(l.packages[''].dependencies ?? {}).length + Object.keys(l.packages[''].devDependencies ?? {}).length,
    transitive: Object.keys(l.packages).filter(Boolean).length - Object.keys(l.packages[''].dependencies ?? {}).length - Object.keys(l.packages[''].devDependencies ?? {}).length });
  const report = { node: process.version, options: assets.length + ' MeCard assets; immediate activation; Workbox 7.3.0, Vite PWA 0.21.2, Vite 6.1.0; separate runtime included; gzip 9, Brotli 11 per file', dependencies: { offlineShellBuild: counts(shellLock), comparisonTools: counts(lock) }, rows };
  if (process.argv.includes('--write-results')) {
    await writeFile(new URL('./results.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');
  }
  console.log(JSON.stringify(report, null, 2));
} finally { await rm(tmp, { recursive: true, force: true }); }
