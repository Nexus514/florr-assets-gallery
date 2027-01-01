#!/usr/bin/env node
'use strict';
// Builds the Tiled game folder for the newest florr.io client.wasm build:
//   game/static/tiles/<name>.svg     tile images (live CDN copy; wasm-embedded as fallback)
//   game/static/tiles/<biome>.tsj    tilesets (live CDN copy; wasm-embedded as fallback)
//   game/static/maps/**/<name>.tmj   live maps (static.florr.io CDN, same version as the build)
//   game.zip                         zip of game/
//   data/maps.json                   manifest for the gallery site's Maps tab
// game/florrio.tiled-project and game/florrio.tiled-session are static files kept in the repo.
//
// usage: node tools/gamefolder.js <build.wasm> [--no-net]
// The CDN is content-addressed by the build's version hash, found by probing 40-hex
// candidates from the wasm. The map download is guarded: when the CDN cannot be
// reached the existing maps are left untouched (the folder is still rebuilt from the
// wasm tiles).
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { extract } = require('./extract.js');

const ROOT = path.resolve(__dirname, '..');
const GAME = path.join(ROOT, 'game');
const TILES = path.join(GAME, 'static', 'tiles');
const MAPS = path.join(GAME, 'static', 'maps');
const ZIP = path.join(ROOT, 'game.zip');
const MANIFEST = path.join(ROOT, 'data', 'maps.json');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function uleb(d, i) {
    let r = 0, s = 0, w = 0;
    for (;;) {
        const x = d[i + w]; w++;
        r |= (x & 0x7f) << s;
        if (x < 0x80) return [r >>> 0, i + w];
        s += 7;
    }
}
function sleb(d, i) {
    let r = 0, s = 0, x;
    do { x = d[i++]; r |= (x & 0x7f) << s; s += 7; } while (x & 0x80);
    if (s < 32 && (x & 0x40)) r |= (-1 << s);
    return [r >>> 0, i];
}
function sectionRange(d, want) {
    let p = 8;
    while (p < d.length) {
        const id = d[p++];
        let sz, q; [sz, q] = uleb(d, p); p = q;
        if (id === want) return [p, p + sz];
        p += sz;
    }
    return null;
}
// active data segments as [memory address, length, file offset]
function segments(d) {
    const r = sectionRange(d, 11);
    if (!r) return [];
    let p = r[0], n; [n, p] = uleb(d, p);
    const segs = [];
    for (let k = 0; k < n; k++) {
        let flags; [flags, p] = uleb(d, p);
        let base = 0;
        if (flags === 1) { let len; [len, p] = uleb(d, p); p += len; continue; }
        if (flags === 2) p = uleb(d, p)[1];
        if (flags !== 0 && flags !== 2) return [];
        if (d[p] !== 0x41) return [];
        [base, p] = sleb(d, p + 1);
        if (d[p++] !== 0x0b) return [];
        let len; [len, p] = uleb(d, p);
        segs.push([base, len, p]);
        p += len;
    }
    segs.sort((a, b) => a[0] - b[0]);
    return segs;
}
function memoryImage(d, segs) {
    let max = 0;
    for (const s of segs) if (s[0] + s[1] > max) max = s[0] + s[1];
    const mem = Buffer.alloc(max);
    for (const [base, len, off] of segs) d.copy(mem, base, off, off + len);
    return mem;
}

// The per-biome tilesets are compact JSON blobs in the data image. Their image
// paths carry a "tiles/" prefix the live copies do not have (images sit next to
// the tsj in static/tiles/), so strip it.
function tilesetsFromWasm(mem) {
    const out = [];
    const head = Buffer.from('{"columns":0,');
    let i = mem.indexOf(head);
    while (i >= 0) {
        let depth = 0, instr = false, esc = false, j = i;
        for (; j < mem.length; j++) {
            const c = mem[j];
            if (instr) { if (esc) esc = false; else if (c === 0x5c) esc = true; else if (c === 0x22) instr = false; continue; }
            if (c === 0x22) instr = true;
            else if (c === 0x7b) depth++;
            else if (c === 0x7d) { depth--; if (depth === 0) break; }
        }
        const text = mem.toString('utf8', i, j + 1);
        i = mem.indexOf(head, j + 1);
        let tj;
        try { tj = JSON.parse(text); } catch (e) { continue; }
        if (!tj || tj.type !== 'tileset' || typeof tj.name !== 'string' || !Array.isArray(tj.tiles)) continue;
        for (const t of tj.tiles) if (typeof t.image === 'string' && t.image.startsWith('tiles/')) t.image = t.image.slice(6);
        out.push(tj);
    }
    return out;
}

function mapNamesFromWasm(d) {
    const s = d.toString('latin1');
    const names = new Set();
    const re = /maps\/([A-Za-z0-9_\/]+)\.bin/g;
    let m;
    while ((m = re.exec(s))) names.add(m[1]);
    return Array.from(names).sort();
}

// The build embeds its static-file version id as a 40-hex string; several other
// 40-hex strings exist, so probe the CDN to pick the right one.
async function findVersionHash(d) {
    const s = d.toString('latin1');
    const cands = new Set();
    const re = /(?<![0-9a-f])[0-9a-f]{40}(?![0-9a-f])/g;
    let m;
    while ((m = re.exec(s))) cands.add(m[0]);
    for (const h of cands) {
        try {
            const r = await fetch('https://static.florr.io/' + h + '/static/maps/a.tmj', { headers: { 'user-agent': UA } });
            if (r.ok) { await r.arrayBuffer(); return h; }
        } catch (e) { /* try next */ }
    }
    return null;
}

async function fetchBuf(url, tries) {
    for (let k = 0; k < (tries || 1); k++) {
        try {
            const r = await fetch(url, { headers: { 'user-agent': UA, referer: 'https://florr.io/' } });
            if (r.ok) return Buffer.from(await r.arrayBuffer());
        } catch (e) { /* retry */ }
    }
    return null;
}
async function pool(items, worker, n) {
    let i = 0;
    await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await worker(items[k]); } }));
}

// ---- zip (deflate, fixed timestamps => deterministic bytes) ------------------
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

function zipDir(dir) {
    const files = [];
    (function walk(p, rel) {
        for (const e of fs.readdirSync(p, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
            const fp = path.join(p, e.name), rp = rel ? rel + '/' + e.name : e.name;
            if (e.isDirectory()) walk(fp, rp); else files.push([rp, fp]);
        }
    })(dir, '');
    const chunks = [], central = [];
    let offset = 0;
    const DOS_DATE = 0x0021, DOS_TIME = 0;
    for (const [rel, fp] of files) {
        const name = Buffer.from(rel.replace(/\\/g, '/'), 'utf8');
        const raw = fs.readFileSync(fp);
        const comp = zlib.deflateRawSync(raw, { level: 9 });
        const useDeflate = comp.length < raw.length;
        const data = useDeflate ? comp : raw;
        const method = useDeflate ? 8 : 0;
        const crc = crc32(raw);
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6);
        lh.writeUInt16LE(method, 8); lh.writeUInt16LE(DOS_TIME, 10); lh.writeUInt16LE(DOS_DATE, 12);
        lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22);
        lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
        chunks.push(lh, name, data);
        const cd = Buffer.alloc(46);
        cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0x0800, 8);
        cd.writeUInt16LE(method, 10); cd.writeUInt16LE(DOS_TIME, 12); cd.writeUInt16LE(DOS_DATE, 14);
        cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(raw.length, 24);
        cd.writeUInt16LE(name.length, 28); cd.writeUInt16LE(0, 30); cd.writeUInt16LE(0, 32); cd.writeUInt16LE(0, 34);
        cd.writeUInt16LE(0, 36); cd.writeUInt32LE(0, 38); cd.writeUInt32LE(offset, 42);
        central.push(cd, name);
        offset += 30 + name.length + data.length;
    }
    let cdSize = 0; for (const c of central) cdSize += c.length;
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(0, 4); eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(files.length, 8); eocd.writeUInt16LE(files.length, 10);
    eocd.writeUInt32LE(cdSize, 12); eocd.writeUInt32LE(offset, 16); eocd.writeUInt16LE(0, 20);
    return Buffer.concat(chunks.concat(central, [eocd]));
}

function main() {
    const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
    const wasmPath = args[0];
    if (!wasmPath) { console.error('usage: node tools/gamefolder.js <build.wasm>'); process.exit(2); }
    const base = path.basename(wasmPath);
    const m = /(\d{4}-\d{2}-\d{2}_\d{6})/.exec(base);
    const label = m ? m[1] : base;
    const buf = fs.readFileSync(wasmPath);
    const sha1 = crypto.createHash('sha1').update(buf).digest('hex');
    const d = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);

    // tile names + tilesets from the wasm
    const { items } = extract(buf);
    const svgs = new Map();
    for (const it of items) if (it.k === 'f' && /^tiles\/[^/]+\.svg$/.test(it.n)) svgs.set(it.n.slice(6), it.s);
    const segs = segments(d);
    const mem = memoryImage(d, segs);
    const tsjs = tilesetsFromWasm(mem);
    const refImgs = new Set();
    for (const tj of tsjs) for (const t of tj.tiles) if (t.image) refImgs.add(t.image);

    return (async () => {
        // the build's static-file CDN (content-addressed by this build's version hash)
        const hash = process.argv.includes('--no-net') ? null : await findVersionHash(d);
        if (!hash) {
            console.log('game folder: static.florr.io version hash not found for this build - game/ left unchanged');
            return;
        }
        const baseUrl = 'https://static.florr.io/' + hash + '/';

        // tiles: prefer the live CDN copies (pretty tsj, svgs with xmlns); fall back to the wasm-embedded ones
        const tsjText = new Map(), svgBuf = new Map();
        await pool(tsjs.map(tj => tj.name), async (nm) => {
            const b = await fetchBuf(baseUrl + 'static/tiles/' + nm + '.tsj', 2);
            if (!b) return;
            try { const j = JSON.parse(b.toString('utf8')); if (j && j.type === 'tileset' && Array.isArray(j.tiles)) tsjText.set(nm, b); } catch (e) { }
        }, 8);
        await pool([...svgs.keys()], async (nm) => {
            const b = await fetchBuf(baseUrl + 'static/tiles/' + nm, 2);
            if (b && b.length > 16 && b.toString('latin1', 0, 200).trimStart().startsWith('<')) svgBuf.set(nm, b);
        }, 12);
        const useCdnSvg = svgBuf.size >= svgs.size * 0.8;

        fs.mkdirSync(TILES, { recursive: true });
        fs.mkdirSync(MAPS, { recursive: true });
        // drop stale tile files
        for (const f of fs.readdirSync(TILES)) {
            const full = path.join(TILES, f);
            if (f.endsWith('.svg') && !svgs.has(f)) fs.unlinkSync(full);
            else if (f.endsWith('.tsj') && !tsjs.some(t => t.name + '.tsj' === f)) fs.unlinkSync(full);
        }
        let nCdnSvg = 0;
        for (const [n, s] of svgs) {
            if (useCdnSvg && svgBuf.has(n)) { fs.writeFileSync(path.join(TILES, n), svgBuf.get(n)); nCdnSvg++; }
            else fs.writeFileSync(path.join(TILES, n), s);
        }
        let nCdnTsj = 0;
        for (const tj of tsjs) {
            if (tsjText.has(tj.name)) { fs.writeFileSync(path.join(TILES, tj.name + '.tsj'), tsjText.get(tj.name)); nCdnTsj++; }
            else fs.writeFileSync(path.join(TILES, tj.name + '.tsj'), JSON.stringify(tj));
        }
        const missing = [...refImgs].filter(x => !svgs.has(x));
        console.log('tiles: ' + svgs.size + ' svg (' + nCdnSvg + ' cdn, ' + (svgs.size - nCdnSvg) + ' wasm), ' + tsjs.length + ' tsj (' + tsjs.map(t => t.name).join(', ') + '; ' + nCdnTsj + ' cdn)' +
            (missing.length ? ' - MISSING images referenced by tsj: ' + missing.slice(0, 5).join(', ') : ''));

        // maps: live from the CDN of this build
        const names = mapNamesFromWasm(d);
        let updated = 0;
        {
            const got = new Map();
            await pool(names, async (nm) => {
                const b = await fetchBuf(baseUrl + 'static/maps/' + nm + '.tmj', 3);
                if (!b) return;
                try { const j = JSON.parse(b.toString('utf8')); if (j && j.type === 'map') got.set(nm, b); } catch (e) { }
            }, 8);
            if (got.size === 0 || got.size < names.length * 0.8) {
                console.log('maps: only ' + got.size + '/' + names.length + ' fetched from the CDN - existing maps left unchanged');
            } else {
                // remove stale maps
                const want = new Set([...got.keys()].map(n => n + '.tmj'));
                (function walk(p, rel) {
                    if (!fs.existsSync(p)) return;
                    for (const e of fs.readdirSync(p, { withFileTypes: true })) {
                        const fp = path.join(p, e.name), rp = rel ? rel + '/' + e.name : e.name;
                        if (e.isDirectory()) { walk(fp, rp); if (!fs.readdirSync(fp).length) fs.rmdirSync(fp); }
                        else if (e.name.endsWith('.tmj') && !want.has(rp)) fs.unlinkSync(fp);
                    }
                })(MAPS, '');
                for (const [nm, b] of got) {
                    const out = path.join(MAPS, nm + '.tmj');
                    fs.mkdirSync(path.dirname(out), { recursive: true });
                    fs.writeFileSync(out, b);
                    updated++;
                }
                console.log('maps: ' + updated + ' .tmj from ' + hash.slice(0, 12) + ' (' + names.length + ' in wasm' +
                    (got.size < names.length ? ', missing: ' + names.filter(n => !got.has(n)).join(', ') : '') + ')');
            }
        }

        // manifest for the site
        const maps = [];
        (function walk(p, rel) {
            if (!fs.existsSync(p)) return;
            for (const e of fs.readdirSync(p, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
                const fp = path.join(p, e.name), rp = rel ? rel + '/' + e.name : e.name;
                if (e.isDirectory()) { walk(fp, rp); continue; }
                if (!e.name.endsWith('.tmj')) continue;
                const raw = fs.readFileSync(fp);
                let j = null; try { j = JSON.parse(raw.toString('utf8')); } catch (err) { }
                const tss = j && Array.isArray(j.tilesets) ? j.tilesets.map(t => String(t.source || '').split('/').pop().replace(/\.tsj$/, '')) : [];
                maps.push({ n: rp.replace(/\.tmj$/, ''), file: 'game/static/maps/' + rp, bytes: raw.length,
                    width: j && j.width || 0, height: j && j.height || 0, tilewidth: j && j.tilewidth || 0, tileheight: j && j.tileheight || 0,
                    tilesets: tss });
            }
        })(MAPS, '');
        const manifest = { build: label, sha1, generated: new Date().toISOString(), maps };
        fs.writeFileSync(MANIFEST, JSON.stringify(manifest));
        console.log('maps.json: ' + maps.length + ' maps');

        const zip = zipDir(GAME);
        fs.writeFileSync(ZIP, zip);
        console.log('game.zip: ' + zip.length + ' B');
    })();
}

main().catch(e => { console.error(e && e.stack || e); process.exit(1); });
