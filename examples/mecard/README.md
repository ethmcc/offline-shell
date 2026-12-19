# MeCard

A generic contact card and QR code generated from URL parameters. To run this example from a repository clone, use Node.js 22.12 or newer and the pnpm version declared in the [root package.json](../../package.json). Run these commands from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm dev
pnpm dev:host
pnpm build
pnpm test:mecard
```

Alternatively, use `pnpm --dir examples/mecard <command>` for the example’s `dev`, `dev:host`, `build` and `test` commands.

The build writes `examples/mecard/dist/` and supports offline use on HTTPS or localhost.

Example URL:

```text
/?name=Alex%20Morgan&title=Designer&tel=%2B15551234567&email=alex%40example.com&url=https%3A%2F%2Fexample.com&notes=Available%20weekdays
```

Parameter names are case insensitive. Use `name` for a display name or `N` for a family,given name. Other fields are `title`, `note` / `notes`, `tel` / `phone`, `email`, `url` / `website`, `adr` / `address`, `bday` / `birthday`, and `sound`. Repeat a field to include multiple values. Title is included as a `NOTE` in the MECARD, alongside any notes. Without a name the card uses “Example Person”.

The vendored `qrcode.js` retains Kazuhiko Arase’s MIT license notice.
