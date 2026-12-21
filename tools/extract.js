'use strict';
// Extracts the art manifest from a florr.io client.wasm build:
//   - named SVG assets from the 16-byte manifest records (tiles + embedded svgs)
//   - the anonymous inline <svg> documents (inline 1..N, in data order)
//   - the anonymous path-data shapes (shape 1..N, in data order)
// The scan rules mirror the fixed florr.io asset swap userscript.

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
    do {
        x = d[i++];
        r |= (x & 0x7f) << s;
        s += 7;
    } while (x & 0x80);
    if (s < 32 && (x & 0x40)) r |= (-1 << s);
    return [r >>> 0, i];
}

function sectionRange(d, want) {
    let p = 8;
    while (p < d.length) {
        const id = d[p++];
        let sz, q;
        [sz, q] = uleb(d, p);
        p = q;
        if (id === want) return [p, p + sz];
        p += sz;
    }
    return null;
}

// Active data segments, as [memory address, length, file offset].
function segments(d) {
    const r = sectionRange(d, 11);
    if (!r) return null;
    let p = r[0];
    let n; [n, p] = uleb(d, p);
    const segs = [];
    for (let k = 0; k < n; k++) {
        let flags; [flags, p] = uleb(d, p);
        let base = 0, inMem = true;
        if (flags === 1) {
            inMem = false;
        } else if (flags === 0 || flags === 2) {
            if (flags === 2) p = uleb(d, p)[1];
            if (d[p] !== 0x41) return null;
            [base, p] = sleb(d, p + 1);
            if (d[p++] !== 0x0b) return null;
        } else return null;
        let len; [len, p] = uleb(d, p);
        if (inMem) segs.push([base, len, p]);
        p += len;
    }
    segs.sort((a, b) => a[0] - b[0]);
    return segs;
}

function makeLookup(segs) {                        // address -> file offset
    return function (addr) {
        let lo = 0, hi = segs.length - 1, k = -1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (segs[mid][0] <= addr) { k = mid; lo = mid + 1; } else hi = mid - 1;
        }
        if (k < 0) return -1;
        const base = segs[k][0], len = segs[k][1], off = segs[k][2];
        if (addr >= base + len) return -1;
        return off + (addr - base);
    };
}

function makeAddrLookup(segs) {                    // file offset -> address
    return function (fo) {
        let lo = 0, hi = segs.length - 1, k = -1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (segs[mid][2] <= fo) { k = mid; lo = mid + 1; } else hi = mid - 1;
        }
        if (k < 0) return -1;
        const base = segs[k][0], len = segs[k][1], off = segs[k][2];
        if (fo >= off + len) return -1;
        return base + (fo - off);
    };
}

// Every *named* SVG asset, as a 16-byte manifest record.
function buildAssets(b, toFile, from, to, segEnds) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const found = [];
    for (let o = from; o + 16 <= to; o++) {
        if (b[o + 3] > 0x0f) continue;
        const namep = dv.getUint32(o, true);
        const nl = dv.getUint32(o + 4, true);
        if (nl < 5 || nl > 80) continue;
        const datap = dv.getUint32(o + 8, true);
        const dl = dv.getUint32(o + 12, true);
        if (dl < 16 || dl > 500000) continue;

        const nf = toFile(namep);
        if (nf < 0 || b[nf] < 0x20 || b[nf] > 0x7e) continue;
        const ne = b.indexOf(0, nf);
        if (ne < 0 || ne - nf !== nl) continue;

        let s = '';
        for (let k = nf; k < ne; k++) s += String.fromCharCode(b[k]);
        if (!/^[A-Za-z0-9_\/]+\.svg$/.test(s)) continue;

        const df = toFile(datap);
        if (df < 0) continue;
        let isSvg = false;
        for (let k = df; k < df + dl && k + 3 < b.length; k++) {
            if (b[k] === 0x3c && b[k + 1] === 0x73 && b[k + 2] === 0x76 && b[k + 3] === 0x67) { isSvg = true; break; }
        }
        if (!isSvg) continue;

        const de = b.indexOf(0, df);
        if ((de < 0 || de - df !== dl) && !(segEnds && segEnds.has(df + dl))) continue;
        found.push({ rec: o, at: df, len: dl, name: s });
    }
    // Real records share one offset mod 16; keep the largest class.
    const groups = new Map();
    for (const r of found) {
        const k = r.rec & 15;
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(r);
    }
    let best = null;
    for (const v of groups.values()) if (!best || v.length > best.length) best = v;
    return best || [];
}

// The anonymous inline <svg> documents, in file order, matched to the lengths
// the userscript knows (only used to keep tiles/names out; names are positional).
function buildInline(b, from, to, assets) {
    const ranges = assets.map(a => [a.at, a.at + a.len]).sort((x, y) => x[0] - y[0]);
    function inAsset(o) {
        let lo = 0, hi = ranges.length - 1;
        while (lo <= hi) {
            const m = (lo + hi) >> 1;
            if (ranges[m][0] <= o) { if (o < ranges[m][1]) return true; lo = m + 1; }
            else hi = m - 1;
        }
        return false;
    }
    const found = [];
    let i = from;
    for (;;) {
        const k = b.indexOf(0x3c, i);                 // "<"
        if (k < 0 || k + 4 > to) break;
        i = k + 1;
        if (b[k + 1] !== 0x73 || b[k + 2] !== 0x76 || b[k + 3] !== 0x67) continue;
        if (inAsset(k)) continue;

        let s = k;
        while (s > from && (b[s - 1] === 0x20 || b[s - 1] === 0x09 || b[s - 1] === 0x0a || b[s - 1] === 0x0d)) s--;
        const e = b.indexOf(0, k);
        if (e < 0) break;
        let whole = false;
        for (let j = k; j + 6 <= e; j++) {
            if (b[j] === 0x3c && b[j + 1] === 0x2f && b[j + 2] === 0x73 && b[j + 3] === 0x76 &&
                b[j + 4] === 0x67 && b[j + 5] === 0x3e) { whole = true; break; }
        }
        if (!whole) continue;
        found.push({ at: s, len: e - s });
    }
    return found.map((f, idx) => ({ name: 'inline ' + (idx + 1), at: f.at, len: f.len }));
}

const PATH_CHARS = 'MmLlHhVvCcSsQqTtAaZz0123456789.,-+eE \t\r\n';
function isPathText(b, at, len) {
    let digits = 0;
    for (let k = 0; k < len; k++) {
        const c = String.fromCharCode(b[at + k]);
        if (PATH_CHARS.indexOf(c) < 0) return false;
        if (c >= '0' && c <= '9') digits++;
    }
    return digits >= 3;
}

function buildShapes(b, from, to, assets, inline) {
    const ranges = [];
    for (const a of assets) ranges.push([a.at, a.at + a.len]);
    for (const k of inline) ranges.push([k.at, k.at + k.len]);
    ranges.sort((x, y) => x[0] - y[0]);
    const covered = (o) => {
        let lo = 0, hi = ranges.length - 1;
        while (lo <= hi) {
            const m = (lo + hi) >> 1;
            if (ranges[m][0] <= o) { if (o < ranges[m][1]) return true; lo = m + 1; }
            else hi = m - 1;
        }
        return false;
    };
    const out = [];
    let i = from;
    while (i < to) {
        const e = b.indexOf(0, i);
        if (e < 0 || e > to) break;
        const len = e - i;
        if (len >= 9 && len <= 20000 && (b[i] === 0x4d || b[i] === 0x6d) &&
            !covered(i) && '-0123456789. ,'.indexOf(String.fromCharCode(b[i + 1])) >= 0 &&
            isPathText(b, i, len)) {
            out.push({ name: 'shape ' + (out.length + 1), at: i, len: len });
        }
        i = e + 1;
    }
    return out;
}

function str(b, at, len) {
    let s = '';
    for (let k = 0; k < len; k++) s += String.fromCharCode(b[at + k]);
    return s;
}

// returns { counts, items }  — items: { k:'f'|'i'|'s', n:name, s?:svg, d?:path }
function extract(buf) {
    const b = buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    const segs = segments(b);
    const code = sectionRange(b, 10);
    if (!segs || !code) throw new Error('no data or code section');
    const toFile = makeLookup(segs);
    const toAddr = makeAddrLookup(segs.slice().sort((x, y) => x[2] - y[2]));
    let from = Infinity, to = 0;
    for (const s of segs) { if (s[2] < from) from = s[2]; if (s[2] + s[1] > to) to = s[2] + s[1]; }
    const segEnds = new Set(segs.map(s => s[2] + s[1]));

    const assets = buildAssets(b, toFile, from, to, segEnds);
    if (!assets.length) throw new Error('no assets found');
    const inline = buildInline(b, from, to, assets);
    const shapes = buildShapes(b, from, to, assets, inline);

    const items = [];
    for (const a of assets) items.push({ k: 'f', n: a.name, s: str(b, a.at, a.len) });
    for (const a of inline) items.push({ k: 'i', n: a.name, s: str(b, a.at, a.len) });
    for (const a of shapes) items.push({ k: 's', n: a.name, d: str(b, a.at, a.len) });
    return { counts: { files: assets.length, inline: inline.length, shapes: shapes.length }, items };
}

module.exports = { extract };
