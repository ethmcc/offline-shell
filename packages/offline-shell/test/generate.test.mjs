import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readFile, rename, rm, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { runInNewContext } from 'node:vm';
import { generateWorker } from 'offline-shell';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const runCli = (...args) => promisify(execFile)(process.execPath, [cli, ...args]);

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'offline-shell-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'site');
  await mkdir(directory);
  return { root, directory };
}

function readConfig(source) {
  return runInNewContext(source + '\nconfig', {
    URL,
    self: {
      registration: { scope: 'https://example.test/' },
      addEventListener() {},
    },
  });
}

test('CLI and API agree on encoded URLs, integrity, byte counts and normalized policy', async t => {
  const { directory } = await fixture(t);
  await mkdir(join(directory, 'nested folder'));
  const special = process.platform === 'win32' ? 'literal%#é$&.js' : 'literal%#?é$&.js';
  const files = ['index.html', 'nested folder/' + special, 'z.js'];
  const contents = ['<h1>☃</h1>', 'console.log("ok")', Buffer.from([0, 255])];
  await Promise.all(files.map((file, index) => writeFile(join(directory, file), contents[index])));
  await mkdir(join(directory, 'node_modules'));
  await writeFile(join(directory, 'node_modules/dependency.js'), '');
  await writeFile(join(directory, '.offline-shell-abandoned.tmp'), '');
  await writeFile(join(directory, 'nested folder/.hidden'), '');
  await writeFile(join(directory, 'source.map'), '');
  if (process.platform !== 'win32') await symlink('index.html', join(directory, 'alias.html'));

  const result = await generateWorker({
    directory, files: files.toReversed(), activation: 'immediate',
    navigation: { ignoreSearch: true },
  });
  const source = await readFile(result.workerPath, 'utf8');
  const config = JSON.parse(JSON.stringify(readConfig(source)));
  assert.deepEqual(config, {
    version: result.version,
    navigation: { shell: 'index.html', ignoreSearch: true },
    activation: 'immediate',
    entries: files.map((file, index) => ({
      path: file.split('/').map(encodeURIComponent).join('/'),
      integrity: 'sha256-' + createHash('sha256').update(contents[index]).digest('base64'),
    })),
  });
  assert.match(result.version, /^[a-f0-9]{64}$/);
  assert.equal(result.fileCount, 3);
  assert.equal(result.totalBytes, contents.reduce((sum, bytes) => sum + Buffer.byteLength(bytes), 0));
  assert.equal(source.includes(directory), false);
  const { stdout } = await runCli('build', '--dir', directory, '--ignore-search', '--immediate');
  assert.deepEqual(JSON.parse(stdout), result);
  assert.equal(await readFile(result.workerPath, 'utf8'), source);
  const metadata = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal((await runCli('--version')).stdout.trim(), metadata.version);
});

test('generation ignores locations, mtimes and order, and versions each input change', async t => {
  const { root, directory } = await fixture(t);
  await writeFile(join(directory, 'index.html'), 'home');
  await writeFile(join(directory, 'a.js'), 'first');
  const first = await generateWorker({ directory });
  const original = await readFile(first.workerPath);
  const moved = join(root, 'moved');
  await rename(directory, moved);
  await utimes(join(moved, 'a.js'), 1234, 1234);
  const worker = join(moved, 'sw.js');
  await utimes(worker, 1234, 1234);
  const before = await lstat(worker);
  for (const files of [['a.js', 'index.html'], ['index.html', 'a.js']]) {
    assert.equal((await generateWorker({ directory: moved, files })).version, first.version);
    assert.deepEqual(await readFile(worker), original);
    assert.equal((await lstat(worker)).mtimeMs, before.mtimeMs);
    assert.equal((await lstat(worker)).ino, before.ino);
  }

  const options = { directory: moved };
  let previous = first.version;
  for (const change of [
    () => writeFile(join(moved, 'a.js'), 'other'),
    () => rename(join(moved, 'a.js'), join(moved, 'b.js')),
    () => writeFile(join(moved, 'c.js'), ''),
    () => unlink(join(moved, 'b.js')),
    () => { options.activation = 'immediate'; },
    () => { options.navigation = false; },
  ]) {
    await change();
    const { version } = await generateWorker(options);
    assert.notEqual(version, previous);
    previous = version;
  }

  const copy = join(root, 'package');
  await mkdir(copy);
  await cp(new URL('../dist/', import.meta.url), copy, { recursive: true });
  await writeFile(join(copy, 'package.json'), '{"type":"module"}');
  const { generateWorker: generateFromCopy } = await import(pathToFileURL(join(copy, 'generate.js')));
  const template = join(copy, 'worker.template.js');
  const source = await readFile(template, 'utf8');
  await writeFile(template, source + '\nself.testValue = 1;\n');
  assert.notEqual((await generateFromCopy(options)).version, previous);
  const lastGood = await readFile(worker);
  for (const malformed of ['', source + source]) {
    await writeFile(template, malformed);
    await assert.rejects(generateFromCopy(options), /exactly one configuration slot/);
    assert.deepEqual(await readFile(worker), lastGood);
  }
});

test('invalid selections, policy, and CLI arguments preserve the previous worker', async t => {
  const { directory } = await fixture(t);
  await assert.rejects(generateWorker({ directory }), /no files selected/);
  await writeFile(join(directory, 'index.html'), 'home');
  await writeFile(join(directory, 'app.js'), 'app');
  await mkdir(join(directory, 'nested'));
  const { workerPath } = await generateWorker({ directory });
  const original = await readFile(workerPath);

  for (const [files, message] of [
    [[], /no files selected/],
    [['index.html', 'index.html'], /duplicate manifest URL/],
    [['missing'], /ENOENT.*missing/],
    [['nested'], /regular file/],
    [['app.js/index.html'], /expected a directory/],
    [[null], /relative path strings/],
  ]) await assert.rejects(generateWorker({ directory, files }), message);
  for (const file of ['', '/index.html', 'C:foo', 'nested\\foo', 'nested//foo', 'nested/../index.html', './index.html', 'foo\0bar']) {
    await assert.rejects(generateWorker({ directory, files: [file] }), /expected a relative path/);
  }
  for (const file of ['sw.js', 'app.js.map', 'nested/.hidden', '.offline-shell-incomplete.tmp', 'nested/node_modules/file']) {
    await assert.rejects(generateWorker({ directory, files: [file] }), /excluded from the manifest/);
  }
  for (const navigation of [null, true, [], { shell: null }, { shell: 'no.html' }, { shell: 'app.js' }]) {
    await assert.rejects(generateWorker({ directory, navigation }), /navigation.shell/);
  }
  await assert.rejects(generateWorker({ directory, navigation: { shell: 'index.html', ignoreSearch: 1 } }), /ignoreSearch/);
  await assert.rejects(generateWorker({ directory, activation: 'soon' }), /activation/);
  await assert.rejects(generateWorker({ directory, files: 'index.html' }), /files must be an array/);
  await assert.rejects(generateWorker({ directory: '' }), /directory/);
  await assert.rejects(generateWorker({ directory: join(directory, 'absent') }), /ENOENT.*absent/);
  await assert.rejects(generateWorker({ directory: join(directory, 'app.js') }), /output directory/);

  for (const args of [
    ['--unknown'], ['--dir'], ['--dir', directory], ['bad'], ['build'], ['build', 'extra'],
    ['build', '--dir', directory, '--dir', directory],
    ['build', '--dir', directory, '--no-navigation', '--shell', 'index.html'],
    ['build', '--dir', directory, '--no-navigation', '--ignore-search'],
    ['--help', '--version'],
  ]) {
    await assert.rejects(runCli(...args), error => error.code === 1 && error.stderr.startsWith('offline-shell: '));
  }
  assert.deepEqual(await readFile(workerPath), original);
  await unlink(join(directory, 'index.html'));
  await assert.rejects(generateWorker({ directory, navigation: {} }), /navigation.shell.*index.html/);
  await assert.rejects(runCli('build', '--dir', directory, '--ignore-search'), /navigation.shell.*index.html/);
  const result = await generateWorker({ directory });
  const config = readConfig(await readFile(result.workerPath, 'utf8'));
  assert.equal(config.navigation, false);
  assert.equal(config.activation, 'waiting');
});

test('an unowned worker and symlinks cannot be overwritten or selected', async t => {
  const { directory } = await fixture(t);
  await writeFile(join(directory, 'index.html'), 'home');
  const worker = join(directory, 'sw.js');
  await writeFile(worker, '// unrelated worker');
  await assert.rejects(generateWorker({ directory }), /sw.js.*existing worker is not marked/);
  assert.equal(await readFile(worker, 'utf8'), '// unrelated worker');
  await unlink(worker);
  if (process.platform === 'win32') return;

  await mkdir(join(directory, 'nested'));
  await writeFile(join(directory, 'nested/a.js'), 'app');
  await symlink('nested', join(directory, 'alias'));
  await symlink('index.html', join(directory, 'page.html'));
  await assert.rejects(generateWorker({ directory, files: ['alias/a.js'] }), /alias.*symbolic links/);
  await assert.rejects(generateWorker({ directory, files: ['page.html'] }), /page.html.*symbolic links/);
  for (const target of ['index.html', 'missing.html']) {
    await symlink(target, worker);
    await assert.rejects(generateWorker({ directory }), /sw.js.*links are not allowed/);
    assert.equal((await lstat(worker)).isSymbolicLink(), true);
    await unlink(worker);
  }
  assert.equal(await readFile(join(directory, 'index.html'), 'utf8'), 'home');
});
