import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build, minifySync } from 'vite';
import { generateWorker } from 'offline-shell';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const outputDirectory = fileURLToPath(new URL('./dist/', import.meta.url));

const files = ['card.css', 'manifest.webmanifest'];
const scripts = ['qrcode.js', 'card.js'];
const bundle = 'card.min.js';

function minifyScript(file, source) {
  const { code, errors } = minifySync(file, source, {
    module: false,
    compress: { target: 'es2020' },
    codegen: { legalComments: 'inline' }
  });
  if (errors.length) throw new Error(`Could not minify ${file}: ${errors.map(error => error.message).join('\n')}`);
  return code;
}

const html = readFileSync('index.html', 'utf8');
const scriptTags = scripts.map(file => `<script defer src="${file}"></script>`).join('\n  ');
if (!html.includes(scriptTags)) throw new Error('Could not find the page scripts in index.html');

const offlineBuild = await build({
  configFile: false,
  logLevel: 'error',
  build: {
    write: false,
    minify: false,
    lib: { entry: 'offline-entry.js', name: 'MeCardOffline', formats: ['iife'] }
  }
});
const outputs = Array.isArray(offlineBuild) ? offlineBuild : [offlineBuild];
const chunks = outputs.flatMap(output => output.output.filter(item => item.type === 'chunk'));
if (chunks.length !== 1) throw new Error('Expected one classic offline helper bundle');

const assets = new Map(files.map(file => [file, readFileSync(file)]));
assets.set('index.html', html.replace(scriptTags, `<script defer src="${bundle}"></script>`));
const source = [...scripts.map(file => readFileSync(file, 'utf8')), chunks[0].code].join('\n;\n');
assets.set(bundle, minifyScript(bundle, source));

mkdirSync(outputDirectory, { recursive: true });
for (const [file, data] of assets) writeFileSync(outputDirectory + file, data);
for (const file of [...scripts, 'offline-entry.js']) rmSync(outputDirectory + file, { force: true });

await generateWorker({
  directory: outputDirectory,
  files: [...assets.keys()],
  navigation: { shell: 'index.html', ignoreSearch: true },
  activation: 'immediate'
});
