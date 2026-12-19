# Benchmark

From the repository root, use Node.js 26.0.0 and pnpm 12.29.0 to reproduce the recorded sizes. Install the locked dependencies, build MeCard, and run the benchmark.

```sh
pnpm install --frozen-lockfile
pnpm build
npm ci --prefix scripts/benchmark
node scripts/benchmark/run.mjs --write-results
```

The last command prints the report and saves it to `results.json`. Omit
`--write-results` to print without replacing the saved report. The
[repository README](../../README.md#worker-size-benchmark) summarizes the
recorded run. The script measures the public MeCard assets and reports worker and runtime overhead
separate from the shared assets. Each file is
compressed independently with gzip level 9 and Brotli quality 11. Add the
shared asset totals to each worker row for deployment totals. The optional
client is reported separately and is already bundled into MeCard's script.

Workbox 7.3.0 and Vite PWA 0.21.2 with Vite 6.1.0 use immediate activation,
separate runtimes and the same asset list. Development and production modes
provide readable and minified variants. The standalone Workbox total includes
source maps. The worker map's temporary source path is normalized to `sw.js`
before measuring so random paths do not change the compressed size. Vite PWA
rows include only JavaScript worker and runtime files. Compression results may
vary with the Node.js version. Offline Shell and the client are minified with Terser. Dependency counts describe lockfile entries, with direct
and remaining transitive entries counted separately. The comparison tool
lockfile includes the combined toolchain.

Policies differ materially. Offline Shell verifies fetched bytes against
SHA-256 and reports structured readiness. Workbox and Vite PWA use their own
revision and activation machinery with the options above. Their generated
workers do not implement Offline Shell's integrity or verification protocol.
Size measurements carry no behavioral ranking.
