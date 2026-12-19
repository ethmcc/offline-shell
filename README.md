# Offline Shell

Keep a small static site available when visitors go offline. Offline Shell turns your finished HTML, CSS, JavaScript, and other public assets into a precache and writes a readable, self-contained service worker. Once a visitor completes setup online, they can reopen the cached site when their connection drops.

It’s built for sites small enough to download in one go, such as a portfolio, a small documentation site, or a contact card. The generator runs after your normal build and only needs the directory you deploy. You can use the same workflow for hand-written HTML and for a bundled app. An optional browser helper reports whether the site is ready for offline use.

## Get started

Use Node.js 22 or newer. In your site project, install the alpha as a development dependency. [Offline Shell on npm](https://www.npmjs.com/package/offline-shell)

```sh
npm install --save-dev offline-shell@alpha
```

Add registration to your page before generating the worker so the cached HTML includes it. This snippet assumes the site is served at the origin root.

```html
<script>
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(console.error);
  }
</script>
```

For a site served under `/my-site/`, register `/my-site/sw.js`. Build your site, then generate the worker in your site's output directory. Replace `dist` with the directory you deploy if it has a different name.

```sh
npx offline-shell build --dir dist
```

Deploy the output directory, including `sw.js`, over HTTPS or serve it on localhost. Open the site online and wait for the worker to activate, then disconnect and reopen the site. See the [package guide](packages/offline-shell/README.md) for CLI flags, the Node API, and the readiness helper.

The [MeCard example](examples/mecard/README.md) displays contact details and a QR code from URL parameters, so you can change the contact while offline and see the same cached page render new details.

## How it works

- **Build.** The generator scans the output directory or takes an explicit file list through the Node API. Automatic discovery skips hidden paths, dependency directories, source maps, and the generated worker. The version derives from the selected paths, file digests, effective policy, and worker source. The same input produces the same worker.
- **Install.** The worker resolves manifest paths against its registration scope, so the same files can be deployed at the origin root or under a project path. It downloads the selection into a scope-specific, versioned cache. Requests omit credentials and reject redirects. The browser verifies each response against its build-time SHA-256 digest, so a missing file, an HTML rewrite, or a mix of files from different releases can fail installation and leave the active version in place.
- **Serve.** In-scope GET requests for manifest URLs are cache-first, with the original request sent to the network on a cache miss. Range requests pass through. If selected, `index.html` also serves navigations to the scope root and its own URL. Opt in to `--ignore-search` to apply those two aliases with a query string while preserving the page URL. Other routes need their own matching files.
- **Update.** A changed version downloads the full selection again. Storage must accommodate both versions during installation. By default, the new worker waits for pages controlled by the previous worker to close or leave its scope. Immediate activation is available for apps that can tolerate a worker swap while open. On activation, the worker attempts to remove obsolete Offline Shell caches for its own scope.
- **Verify.** The optional client asks the active worker to check that every manifest URL has a cache entry. It returns the verified version on success and reports whether an update is waiting. Readiness describes the cache at the time of the check. The current tab may need another navigation to come under worker control, and browser storage can be evicted later.

Publish assets before the worker, or switch the entire deployment atomically. Keep the worker URL stable and serve it with revalidation enabled. Offline Shell’s cache covers public, same-origin static assets. Applications that need runtime API caching, offline writes, or general navigation fallbacks need a broader service worker policy. [Workbox build options](https://developer.chrome.com/docs/workbox/the-ways-of-workbox/) · [Vite PWA strategies](https://vite-pwa-org.netlify.app/guide/service-worker-strategies-and-behaviors)

## Worker size benchmark

In the recorded MeCard run, the readable Offline Shell worker was **96.2% smaller with gzip and 96.2% smaller with Brotli** than Workbox 7.3.0 production. Compared with Vite PWA production, including its Workbox runtime, Offline Shell was **74.2% smaller with gzip and 75.3% smaller with Brotli**. Offline Shell ships its readable worker as generated. The minified row shows the effect of an extra Terser pass.

Tested with a business card PWA using the same site assets and immediate activation across all three configurations. The table shows worker artifacts in bytes and excludes site assets. Gzip level 9 and Brotli quality 11 were applied to each file individually before summing.

Percentages show each output’s size relative to Workbox production, set to 100% for each compression format. They use `output / Workbox production × 100`.

| Tool and output | Raw | Gzip | Gzip % of Workbox production | Brotli | Brotli % of Workbox production |
| --- | ---: | ---: | ---: | ---: | ---: |
| Offline Shell, readable | 3,739 | 1,511 | 3.8% | 1,291 | 3.8% |
| Offline Shell, minified | 2,785 | 1,318 | 3.3% | 1,138 | 3.3% |
| Workbox 7.3.0, development | 338,306 | 74,204 | 185.3% | 62,931 | 183.1% |
| Workbox 7.3.0, production | 156,023 | 40,046 | 100.0% | 34,370 | 100.0% |
| Vite PWA 0.21.2, development | 132,259 | 29,593 | 73.9% | 24,624 | 71.6% |
| Vite PWA 0.21.2, production | 16,088 | 5,867 | 14.7% | 5,223 | 15.2% |

Both Workbox-based configurations used `generateSW` and include the separate Workbox runtime. The standalone Workbox rows also include generated source maps, which inflates their totals for a comparison of browser downloads. The benchmark normalizes the temporary path in the worker source map before measuring. Vite PWA ran with Vite 6.1.0 and manifest generation and registration injection disabled. The routing and integrity policies differ across tools. These measurements describe artifact size.

The optional Offline Shell readiness helper measured 3,637 bytes raw, 1,158 bytes gzip, and 995 bytes Brotli as readable ESM. Minified, it measured 1,965 bytes raw, 887 bytes gzip, and 742 bytes Brotli. The helper is separate from the worker.

See the [benchmark instructions](scripts/benchmark/README.md) to measure the current public MeCard example.

## License

[MIT](packages/offline-shell/LICENSE)
