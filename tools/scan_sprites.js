#!/usr/bin/env node
'use strict';
// Refreshes data/sprites.json: scans florr.io for the per-mob and per-petal svgs
//   mobs/<id>.svg
//   petals/<id>.svg              (common)
//   petals/<id>_<rarity>.svg     (rarity 1..9)
// and appends any that are not in the file yet. Existing entries are kept as is.
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const FILE = path.join(ROOT, 'data/sprites.json');
const BASE = 'https://florr.io';
const RARITY = ['Common', 'Unusual', 'Rare', 'Epic', 'Legendary', 'Mythic', 'Ultra', 'Super', 'Eternal', 'Unique'];
const MAX_ID = 200;

async function head(u) { try { const r = await fetch(u, { method: 'HEAD' }); return r.status; } catch (e) { return 0; } }
async function getText(u) { const r = await fetch(u); if (!r.ok) throw new Error(u + ' ' + r.status); return await r.text(); }
async function pool(items, worker, n) {
    let i = 0;
    await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await worker(items[k]); } }));
}

async function main() {
    const cur = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : { mobs: [], petals: [] };
    cur.mobs = cur.mobs || []; cur.petals = cur.petals || [];
    const haveM = new Set(cur.mobs.map(m => m.id));
    const haveP = new Set(cur.petals.map(p => p.path || ('petals/' + p.id + (p.rarity ? '_' + p.rarity : '') + '.svg')));
    const addM = [], addP = [];
    const ids = Array.from({ length: MAX_ID }, (_, i) => i + 1);

    await pool(ids, async id => {
        if (haveM.has(id)) return;
        if (await head(BASE + '/mobs/' + id + '.svg') === 200) addM.push(id);
    }, 12);

    await pool(ids, async id => {
        const pth = 'petals/' + id + '.svg';
        if (haveP.has(pth)) return;
        if (await head(BASE + '/' + pth) === 200) addP.push({ id: id, rarity: 0, path: pth });
    }, 12);

    const combos = [];
    for (const id of ids) for (let r = 1; r < 10; r++) combos.push([id, r]);
    await pool(combos, async c => {
        const pth = 'petals/' + c[0] + '_' + c[1] + '.svg';
        if (haveP.has(pth)) return;
        if (await head(BASE + '/' + pth) === 200) addP.push({ id: c[0], rarity: c[1], path: pth });
    }, 16);

    for (const id of addM.sort((a, b) => a - b)) cur.mobs.push({ id: id, svg: await getText(BASE + '/mobs/' + id + '.svg') });
    for (const it of addP.sort((a, b) => a.id - b.id || a.rarity - b.rarity)) {
        cur.petals.push({ id: it.id, rarity: it.rarity, rarityName: RARITY[it.rarity], svg: await getText(BASE + '/' + it.path), path: it.path });
    }
    cur.mobs.sort((a, b) => a.id - b.id);
    cur.petals.sort((a, b) => a.id - b.id || a.rarity - b.rarity);

    fs.writeFileSync(FILE, JSON.stringify(cur));
    console.log('sprites: mobs ' + cur.mobs.length + ' (+' + addM.length + '), petals ' + cur.petals.length + ' (+' + addP.length + ')');
}

main().catch(e => { console.error(e.message); process.exit(1); });
