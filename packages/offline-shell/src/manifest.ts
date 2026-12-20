import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { join } from 'node:path';

export const workerName = 'sw.js';
export const temporaryPrefix = '.offline-shell-';
export const formatRevision = 1;

export type Options = {
  directory: string;
  files?: readonly string[];
  navigation?: false | { shell?: string; ignoreSearch?: boolean };
  activation?: 'waiting' | 'immediate';
};

function excluded(segments: string[]): boolean {
  return segments.some(segment => segment.startsWith('.') || segment === 'node_modules' || segment.endsWith('.map'))
    || (segments.length === 1 && segments[0] === workerName);
}

function encodePath(path: string): string {
  return path.split('/').map(segment => encodeURIComponent(segment)).join('/');
}

async function enumerate(directory: string, prefix = ''): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = prefix + entry.name;
    if (excluded(path.split('/'))) continue;
    if (entry.isDirectory()) {
      files.push(...await enumerate(join(directory, entry.name), path + '/'));
    } else if (entry.isFile()) {
      files.push(path);
    }
  }
  return files;
}

export async function readRegularFile(path: string): Promise<Buffer> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await handle.stat()).isFile()) throw new Error(`${path}: expected a regular file`);
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

async function checkPath(directory: string, path: string): Promise<void> {
  if (typeof path !== 'string') throw new Error('files must contain only relative path strings');
  const segments = path.split('/');
  if (/^[a-z]:/i.test(path) || path.includes('\\') || path.includes('\0')
      || segments.some(segment => segment === '' || segment === '.' || segment === '..')) {
    throw new Error(`${JSON.stringify(path)}: expected a relative path without traversal or backslashes`);
  }
  if (excluded(segments)) throw new Error(`${JSON.stringify(path)}: excluded from the manifest`);

  let target = directory;
  for (const [index, segment] of segments.entries()) {
    target = join(target, segment);
    const stat = await lstat(target);
    if (stat.isSymbolicLink()) throw new Error(`${target}: symbolic links are not allowed`);
    const last = index === segments.length - 1;
    if (last ? !stat.isFile() : !stat.isDirectory()) {
      throw new Error(`${target}: expected ${last ? 'a regular file' : 'a directory'}`);
    }
  }
}

export async function buildManifest(directory: string, options: Options) {
  if (options.files !== undefined && !Array.isArray(options.files)) {
    throw new Error('files must be an array of relative paths');
  }
  const files = options.files ?? await enumerate(directory);
  if (files.length === 0) throw new Error(`${directory}: no files selected for the manifest`);

  const activation = options.activation === undefined ? 'waiting' : options.activation;
  if (activation !== 'waiting' && activation !== 'immediate') {
    throw new Error('activation must be waiting or immediate');
  }
  const selected = new Map<string, string>();
  for (const file of files) {
    await checkPath(directory, file);
    let path: string;
    try {
      path = encodePath(file);
    } catch {
      throw new Error(`${JSON.stringify(file)}: filename cannot be encoded as UTF-8`);
    }
    if (selected.has(path)) throw new Error(`${JSON.stringify(file)}: duplicate manifest URL ${path}`);
    selected.set(path, file);
  }

  const navigationOption = options.navigation === undefined
    ? selected.has('index.html') && { shell: 'index.html' }
    : options.navigation;
  let navigation: false | { shell: string; ignoreSearch: boolean } = false;
  if (navigationOption !== false) {
    if (!navigationOption || typeof navigationOption !== 'object' || Array.isArray(navigationOption)) {
      throw new Error('navigation.shell must name a selected HTML file');
    }
    const { shell: shellPath = 'index.html', ignoreSearch = false } = navigationOption;
    if (typeof shellPath !== 'string') throw new Error('navigation.shell must name a selected HTML file');
    const shell = [...selected].find(([, file]) => file === shellPath);
    if (!shell || !/\.html?$/i.test(shell[1])) {
      throw new Error(`navigation.shell ${JSON.stringify(shellPath)} must name a selected HTML file`);
    }
    if (typeof ignoreSearch !== 'boolean') throw new Error('navigation.ignoreSearch must be a boolean');
    navigation = { shell: shell[0], ignoreSearch };
  }

  let totalBytes = 0;
  const entries = [];
  for (const path of [...selected.keys()].sort()) {
    const bytes = await readRegularFile(join(directory, selected.get(path)!));
    totalBytes += bytes.length;
    const integrity = 'sha256-' + createHash('sha256').update(bytes).digest('base64');
    entries.push({ path, integrity });
  }
  return { policy: { navigation, activation }, entries, totalBytes };
}
