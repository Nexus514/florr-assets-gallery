# florr.io assets gallery

A static gallery of the art embedded in the florr.io client: the named SVG assets
(tiles + `mobs/*.svg`, `petals/*.svg`), the anonymous inline SVGs and the anonymous
path-data shapes. Live at GitHub Pages once enabled.

```
index.html          the page (loads data/assets.json, data/sprites.json, data/audio.json, data/maps.json)
data/assets.json    { build, sha1, generated, counts, items[] }
data/maps.json      { build, sha1, generated, maps[] }   (manifest for the Maps tab)
game/               the Tiled project (static/tiles/*.svg + *.tsj, static/maps/**/*.tmj)
game.zip            zip of game/ — the "Download game.zip" button on the site
tools/extract.js    extracts the manifest from a client.wasm (no dependencies)
tools/update.js     client.wasm -> data/assets.json
tools/gamefolder.js client.wasm -> game/, game.zip, data/maps.json
.github/workflows/update.yml   runs update.js + scan_sprites.js + gamefolder.js from GitHub
```

## Game folder (game.zip)

`tools/gamefolder.js <client.wasm>` rebuilds the Tiled folder for a build: tile images and
tilesets are taken from the build's `static.florr.io/<versionHash>/static/tiles/` copies
(wasm-embedded as fallback) and the maps from `…/static/maps/` (the version hash is found
by probing the 40-hex candidates in the wasm). If the CDN cannot be reached the folder is
left unchanged. `game/florrio.tiled-project` and `game/florrio.tiled-session` are static
files kept in the repo; everything under `game/static/` is generated.

## Updating for a new build

**From GitHub (no local tools needed):** download `client.wasm` in the browser (the
live florr.io is behind Cloudflare and refuses the runner's automated request), then
repo → *Add file* → *Upload files* → drop it as `builds/client_YYYY-MM-DD_HHMMSS.wasm`
→ *Commit changes*. The push triggers *Update assets*, which rebuilds
`data/assets.json` from the newest `builds/*.wasm` and commits it. The same run also
rebuilds `game/`, `game.zip` and `data/maps.json` from the build's `static.florr.io` CDN.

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
