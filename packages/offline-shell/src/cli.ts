#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { generateWorker } from './generate.js';

const help = `Usage: offline-shell build --dir DIR [options]

  --shell FILE     Select an HTML navigation shell (defaults to index.html when present)
  --no-navigation  Disable navigation aliases
  --ignore-search  Match navigation aliases regardless of the query string
  --immediate      Activate updates immediately
  -h, --help       Show this help
  --version        Show the package version`;

async function main() {
  const { values, positionals, tokens } = parseArgs({
    allowPositionals: true,
    tokens: true,
    options: {
      dir: { type: 'string' },
      shell: { type: 'string' },
      'no-navigation': { type: 'boolean' },
      'ignore-search': { type: 'boolean' },
      immediate: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean' },
    },
  });

  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== 'option') continue;
    if (seen.has(token.name)) throw new Error(`--${token.name} may only be specified once`);
    seen.add(token.name);
  }

  const [command, extra] = positionals;
  if (command !== undefined && command !== 'build') throw new Error(`Unknown command ${JSON.stringify(command)}`);
  if (extra !== undefined) throw new Error(`Unexpected argument ${JSON.stringify(extra)}`);
  if (values.help || values.version) {
    if (seen.size > 1 || (values.version && command !== undefined)) {
      throw new Error('Use --version by itself or --help by itself or after build');
    }
    if (values.help) console.log(help);
    else {
      const metadata = await readFile(new URL('../package.json', import.meta.url), 'utf8');
      console.log(JSON.parse(metadata).version);
    }
    return;
  }

  if (command !== 'build') throw new Error('Expected the build command. Run offline-shell --help for usage.');
  if (!values.dir) throw new Error('build requires --dir DIR');
  if (values['no-navigation'] && (values.shell !== undefined || values['ignore-search'])) {
    throw new Error('--no-navigation conflicts with --shell and --ignore-search');
  }
  const navigation = values['no-navigation'] ? false
    : values.shell !== undefined || values['ignore-search']
      ? { shell: values.shell ?? 'index.html', ignoreSearch: values['ignore-search'] }
      : undefined;
  const result = await generateWorker({
    directory: values.dir,
    navigation,
    activation: values.immediate ? 'immediate' : undefined,
  });
  console.log(JSON.stringify(result));
}

try {
  await main();
} catch (error) {
  console.error(`offline-shell: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
