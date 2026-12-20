# Offline Shell

Add offline access to a static site by generating a service worker from its finished files. Offline Shell precaches the selected files and can report whether the active worker has a complete cache.

## Getting started

Use Node.js 22 or newer. Install the alpha as a development dependency in your project.

```sh
npm install --save-dev offline-shell@alpha
```

Build your site first, then generate the worker in the directory you will deploy:

```sh
npx offline-shell build --dir dist
```

This writes `dist/sw.js` and prints the worker path, version, file count and total bytes. Deploy the entire `dist` directory. If your output directory is named differently, substitute it for `dist`.

## Register the worker

Serve the site over HTTPS, or use localhost for development. The worker URL must point to the generated file. Its default scope is the directory containing that file.

For plain HTML, add a script to your page:

```html
<script>
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(console.error);
  }
</script>
```

This example assumes the site is served at the origin root. If it is mounted at `/my-site/`, use `/my-site/sw.js` instead. You can also use `./sw.js` when the page's base URL is the worker's directory.

### Check readiness in a bundled app

Import the browser helper from your app's entry point and display its result. Make the package available to your bundler (for example, install it as a regular dependency if your build installs only production dependencies).

```js
import { registerOffline } from 'offline-shell/client';

const status = await registerOffline({ workerUrl: '/sw.js' });
const indicator = document.querySelector('#offline-status');
if (indicator) {
  indicator.textContent = status.ready
    ? 'Ready for offline use'
    : `Offline unavailable: ${status.reason}`;
}
```

Add an element such as `<p id="offline-status"></p>` to your page. For a site mounted at `/my-site/`, set `workerUrl` to `'/my-site/sw.js'`.

A successful result includes the verified `version`. Both success and failure results include `updateWaiting`. Readiness is a snapshot of the active worker's cache; the current page may need another navigation to be controlled. The default deadline is 10 seconds; pass `timeoutMs` to change it. Failure reasons are `unsupported`, `registration`, `installation`, `timeout`, `protocol`, `missing` and `storage`.

## Choose what to cache

By default, the generator recursively selects regular files in the output directory. It excludes hidden paths, `node_modules`, source maps and the root `sw.js`. Generate the worker after your site build so the manifest reflects the deployed files.

If selected, `index.html` is the default navigation shell. The worker can serve it for navigation to the scope root or its own URL. Query strings prevent that navigation alias from matching unless you enable `--ignore-search`. Other paths do not automatically fall back to the shell.

```sh
npx offline-shell build --dir dist --ignore-search
npx offline-shell build --dir dist --no-navigation
```

Use `--shell FILE` to select another HTML file, or `--no-navigation` to disable navigation aliases. Run `npx offline-shell --help` for all CLI options.

When a shell is served at the scope root, the address in the browser stays at the scope root. If your shell lives in a subdirectory, relative asset URLs can therefore resolve differently at the two addresses. Use asset URLs that include your deployment path (for example, `/my-site/assets/site.css`), set a suitable HTML base URL, or use a shell in the output directory root.

### Node API

For custom build pipelines, use the Node API to select files explicitly:

```js
import { generateWorker } from 'offline-shell';

const result = await generateWorker({
  directory: 'dist',
  files: ['index.html', 'assets/site.css'],
  navigation: { ignoreSearch: true },
});

console.log(result);
```

`files` contains raw paths relative to `directory`, including literal spaces or percent signs. Omit it to discover files automatically.

Omit `navigation` to enable aliases only when the selected files include `index.html`. If you pass a navigation object, `shell` defaults to `index.html` and the selected files must include the shell. Use `navigation: { shell: 'app.html' }` to choose another file or `navigation: false` to disable aliases.

The result contains `workerPath`, `version`, `fileCount` and `totalBytes`.

## Updates and deployment

By default, updates wait until pages controlled by the previous worker close or leave its scope. Refreshing can leave an update waiting. Use `--immediate` or `activation: 'immediate'` to activate after precaching succeeds and take control of open pages. Older pages may still request assets removed by the new deployment.

Serve the generated files as static responses independent of cookies. Precache requests omit credentials, reject redirects and verify file bytes against the manifest. If precaching fails, the previous active deployment remains available.

Serve `sw.js` at a stable URL with a JavaScript content type and revalidation enabled. Publish assets before the worker, or switch the complete directory atomically. Keep complete deployments for rollback.

Run one generation at a time per output directory and keep inputs stable during generation. An existing worker is replaced only if it has the Offline Shell ownership header. Move or remove an unrelated worker explicitly before generating.

### Troubleshooting

Check that the worker URL is correct, the page is in its scope, and deployed assets match the generated files. If browser storage was evicted, reconnecting allows network fetches but reloading may not repair the cache. To reinstall, clear the site's data in browser settings, reopen it online and wait for readiness. Clearing site data can also remove cookies, settings and offline data for other apps on the same origin.

## Repository development

The repository uses pnpm workspaces. From the repository root, with Node.js 22.12 or newer:

```sh
pnpm install
pnpm --filter offline-shell build
pnpm --filter offline-shell test
```

## License

MIT
