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

**From GitHub (no local tools needed):** download `client.wasm` in the browser (the
live florr.io is behind Cloudflare and refuses the runner's automated request), then
repo → *Add file* → *Upload files* → drop it as `builds/client_YYYY-MM-DD_HHMMSS.wasm`
→ *Commit changes*. The push triggers *Update assets*, which rebuilds
`data/assets.json` from the newest `builds/*.wasm` and commits it.

*Actions → Update assets → Run workflow* still works too: give `wasm_url` (any URL the
runner can download without a challenge, e.g. a link you host) or leave it empty to
use the newest `builds/*.wasm` already in the repo.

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
