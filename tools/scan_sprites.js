#!/usr/bin/env node
'use strict';
// Refreshes data/sprites.json from florr.io:
//   mobs/<id>.svg
//   petals/<id>.svg              (common)
//   petals/<id>_<rarity>.svg     (rarity 1..9)
// New files are added, changed files are re-fetched, and files that no longer
// exist on florr.io are removed. All candidates are checked every run.
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const FILE = path.join(ROOT, 'data/sprites.json');
const BASE = 'https://florr.io';
const RARITY = ['Common', 'Unusual', 'Rare', 'Epic', 'Legendary', 'Mythic', 'Ultra', 'Super', 'Eternal', 'Unique'];
const MAX_ID = 200;

async function head(u) { try { const r = await fetch(u, { method: 'HEAD' }); return r.status; } catch (e) { return 0; } }
async function getText(u) { const r = await fetch(u); if (!r.ok) return null; return await r.text(); }
async function pool(items, worker, n) {
    let i = 0;
    await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await worker(items[k]); } }));
}

async function main() {
    const cur = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : { mobs: [], petals: [] };
    cur.mobs = cur.mobs || []; cur.petals = cur.petals || [];

    // ---- mobs: ids 1..MAX_ID -> path mobs/<id>.svg
    const mCur = new Map(cur.mobs.map(m => [m.id, m]));
    const mIds = Array.from({ length: MAX_ID }, (_, i) => i + 1);
    const mStatus = new Map();
    await pool(mIds, async id => { mStatus.set(id, await head(BASE + '/mobs/' + id + '.svg') === 200); }, 12);
    let mAdded = 0, mChanged = 0, mRemoved = 0;
    const newMobs = [];
    for (const id of mIds) {
        const exists = mStatus.get(id);
        const old = mCur.get(id);
        if (!exists) { if (old) mRemoved++; continue; }
        const svg = await getText(BASE + '/mobs/' + id + '.svg');
        if (svg === null) { if (old) mRemoved++; continue; }
        if (!old) { newMobs.push({ id: id, svg: svg }); mAdded++; }
        else if (old.svg !== svg) { old.svg = svg; mChanged++; newMobs.push(old); }
        else newMobs.push(old);
    }

    // ---- petals: candidate paths -> petals/<id>.svg and petals/<id>_<r>.svg
    const cand = [];
    for (const id of mIds) { cand.push('petals/' + id + '.svg'); for (let r = 1; r < 10; r++) cand.push('petals/' + id + '_' + r + '.svg'); }
    const pCur = new Map(cur.petals.map(p => [p.path || ('petals/' + p.id + (p.rarity ? '_' + p.rarity : '') + '.svg'), p]));
    const pStatus = new Map();
    await pool(cand, async pth => { pStatus.set(pth, await head(BASE + '/' + pth) === 200); }, 16);
    let pAdded = 0, pChanged = 0, pRemoved = 0;
    const newPetals = [];
    for (const pth of cand) {
        const exists = pStatus.get(pth);
        const old = pCur.get(pth);
        if (!exists) { if (old) pRemoved++; continue; }
        const m = /^petals\/(\d+)(?:_(\d+))?\.svg$/.exec(pth);
        const id = Number(m[1]), rarity = m[2] ? Number(m[2]) : 0;
        const svg = await getText(BASE + '/' + pth);
        if (svg === null) { if (old) pRemoved++; continue; }
        if (!old) {
            newPetals.push({ id: id, rarity: rarity, rarityName: RARITY[rarity], svg: svg, path: pth });
            pAdded++;
        } else if (old.svg !== svg) {
            old.svg = svg; old.rarityName = RARITY[rarity]; old.path = pth; old.id = id; old.rarity = rarity;
            pChanged++; newPetals.push(old);
        } else { old.path = pth; newPetals.push(old); }
    }

    cur.mobs = newMobs.sort((a, b) => a.id - b.id);
    cur.petals = newPetals.sort((a, b) => a.id - b.id || a.rarity - b.rarity);
    fs.writeFileSync(FILE, JSON.stringify(cur));
    console.log('sprites: mobs ' + cur.mobs.length + ' (+' + mAdded + ' ~' + mChanged + ' -' + mRemoved + ')' +
        ', petals ' + cur.petals.length + ' (+' + pAdded + ' ~' + pChanged + ' -' + pRemoved + ')');
}

main().catch(e => { console.error(e.message); process.exit(1); });
