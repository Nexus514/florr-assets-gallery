#!/usr/bin/env node
'use strict';
// Rebuilds data/assets.json from a florr.io client.wasm build.
//
//   node tools/update.js <file.wasm> [--build label] [--out data/assets.json]
//   node tools/update.js --url https://florr.io/client.wasm [--build label]
//
// If --build is omitted the label comes from the filename (client_YYYY-MM-DD_HHMMSS.wasm
// -> YYYY-MM-DD_HHMMSS); otherwise the UTC date is used.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { extract } = require('./extract.js');

const ROOT = path.resolve(__dirname, '..');

function arg(name, dflt) {
    const i = process.argv.indexOf(name);
    return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : dflt;
}

async function main() {
    const url = arg('--url', null);
    let file = null;
    if (!url) {
        const args = process.argv.slice(2);
        for (let i = 0; i < args.length; i++) {
            const a = args[i];
            if (a === '--build' || a === '--out') { i++; continue; }
            if (a.startsWith('--')) continue;
            file = a;
            break;
        }
        if (!file) { console.error('usage: node tools/update.js <file.wasm> | --url <url> [--build label] [--out data/assets.json]'); process.exit(2); }
    }
    const out = path.resolve(ROOT, arg('--out', 'data/assets.json'));
    let buf, label = arg('--build', null);
    if (url) {
        try {
            const r = await fetch(url, {
                headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                    accept: '*/*', referer: 'https://florr.io/' }
            });
            if (!r.ok) throw new Error('fetch ' + url + ' -> HTTP ' + r.status);
            buf = Buffer.from(await r.arrayBuffer());
        } catch (e) {
            if (process.argv.includes('--try')) { console.log('skip wasm update: ' + e.message); return; }
            throw e;
        }
        if (!label) {
            const m = /(\d{4}-\d{2}-\d{2}_\d{6})/.exec(url);
            label = m ? m[1] : new Date().toISOString().slice(0, 10);
        }
    } else {
        buf = fs.readFileSync(file);
        if (!label) {
            const m = /(\d{4}-\d{2}-\d{2}_\d{6})/.exec(path.basename(file));
            label = m ? m[1] : new Date().toISOString().slice(0, 10);
        }
    }
    const sha1 = crypto.createHash('sha1').update(buf).digest('hex');
    const { counts, items } = extract(buf);
    const prev = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : null;
    if (prev && prev.sha1 === sha1 && JSON.stringify(prev.items) === JSON.stringify(items)) {
        console.log('assets unchanged (' + prev.build + ')');
        return;
    }
    const data = {
        build: label,
        sha1,
        generated: new Date().toISOString(),
        counts,
        items,
    };
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(data));
    console.log('build ' + label + ' sha1 ' + sha1.slice(0, 12) + ' -> ' + path.relative(ROOT, out));
    console.log(counts.files + ' files, ' + counts.inline + ' inline, ' + counts.shapes + ' shapes' +
        (prev ? ' (was ' + prev.build + ': ' + prev.counts.files + '/' + prev.counts.inline + '/' + prev.counts.shapes + ')' : ''));
}

main().catch(e => { console.error(e.message); process.exit(1); });
