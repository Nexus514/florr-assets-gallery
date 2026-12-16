# florr.io assets gallery

A static gallery of the art embedded in the florr.io client: the named SVG assets
(tiles + `mobs/*.svg`, `petals/*.svg`), the anonymous inline SVGs and the anonymous
path-data shapes. Live at GitHub Pages once enabled.

```
index.html          the page (loads data/assets.json)
data/assets.json    { build, sha1, generated, counts, items[] }
tools/extract.js    extracts the manifest from a client.wasm (no dependencies)
tools/update.js     client.wasm -> data/assets.json
.github/workflows/update.yml   runs update.js from GitHub
```

## Updating for a new build

**From GitHub (no local tools needed):** Actions → *Update assets* → *Run workflow*,
leave `wasm_url` as `https://florr.io/client.wasm` (or paste another URL) → the action
downloads the wasm, rebuilds `data/assets.json` and commits it. The Pages site then
shows the new build.

Alternatively commit a wasm as `builds/client_YYYY-MM-DD_HHMMSS.wasm` and push — the
same workflow picks up the newest `builds/*.wasm`.

**Locally:**

```sh
node tools/update.js client_2026-12-15_215318.wasm     # from a local wasm file
node tools/update.js --url https://florr.io/client.wasm # from a URL
```

If florr.io challenges the automated download (Cloudflare), download `client.wasm` in
the browser and use the local form.

## GitHub Pages

Settings → Pages → Source: *Deploy from a branch* → branch `main`, folder `/ (root)`.
The page is plain static files (`.nojekyll` is present).
