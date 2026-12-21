#!/usr/bin/env node
'use strict';
// Refreshes data/sprites.json from florr.io:
//   mobs/<id>.svg
//   petals/<id>.svg              (common)
//   petals/<id>_<rarity>.svg     (rarity 1..9)
// New files are added, changed files are re-fetched, and files that no longer
// exist on florr.io are removed. Uses GET (not HEAD - HEAD is rejected by the
// florr.io edge from some networks) and refuses to write if the scan looks
// blocked (too few files reachable).
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const FILE = path.join(ROOT, 'data/sprites.json');
const BASE = 'https://florr.io';
const RARITY = ['Common', 'Unusual', 'Rare', 'Epic', 'Legendary', 'Mythic', 'Ultra', 'Super', 'Eternal', 'Unique'];
const MAX_ID = 200;

const stats = new Map();
function bump(k) { stats.set(k, (stats.get(k) || 0) + 1); }

async function getText(u) {
    try {
        const r = await fetch(u);
        bump(String(r.status));
        if (r.status !== 200) return null;
        const t = await r.text();
        return /^\s*<svg/i.test(t) ? t : null;
    } catch (e) { bump('err'); return null; }
}
async function pool(items, worker, n) {
    let i = 0;
    await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await worker(items[k]); } }));
}

async function main() {
    const cur = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : { mobs: [], petals: [] };
    cur.mobs = cur.mobs || []; cur.petals = cur.petals || [];

    const ids = Array.from({ length: MAX_ID }, (_, i) => i + 1);
    const mPaths = ids.map(id => 'mobs/' + id + '.svg');
    const pPaths = [];
    for (const id of ids) { pPaths.push('petals/' + id + '.svg'); for (let r = 1; r < 10; r++) pPaths.push('petals/' + id + '_' + r + '.svg'); }

    const mText = new Map(), pText = new Map();
    await pool(mPaths, async pth => { const t = await getText(BASE + '/' + pth); if (t !== null) mText.set(pth, t); }, 12);
    await pool(pPaths, async pth => { const t = await getText(BASE + '/' + pth); if (t !== null) pText.set(pth, t); }, 16);

    const exM = cur.mobs.length, exP = cur.petals.length;
    const tot = exM + exP, got = mText.size + pText.size;
    if (tot > 0 && got < tot / 2) {
        const summary = Array.from(stats.entries()).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + ':' + v).join(', ');
        console.log('scan looks blocked: only ' + got + ' of ' + tot + ' known files reachable [' + summary + '] - leaving sprites.json unchanged');
        return;
    }

    let mAdded = 0, mChanged = 0, mRemoved = 0, pAdded = 0, pChanged = 0, pRemoved = 0;
    const mCur = new Map(cur.mobs.map(m => [m.id, m]));
    const newMobs = [];
    for (const id of ids) {
        const t = mText.get('mobs/' + id + '.svg');
        const old = mCur.get(id);
        if (t === undefined) { if (old) mRemoved++; continue; }
        if (!old) { newMobs.push({ id: id, svg: t }); mAdded++; }
        else if (old.svg !== t) { old.svg = t; mChanged++; newMobs.push(old); }
        else newMobs.push(old);
    }
    const pCur = new Map(cur.petals.map(p => [p.path || ('petals/' + p.id + (p.rarity ? '_' + p.rarity : '') + '.svg'), p]));
    const newPetals = [];
    for (const pth of pPaths) {
        const t = pText.get(pth);
        const old = pCur.get(pth);
        if (t === undefined) { if (old) pRemoved++; continue; }
        const mm = /^petals\/(\d+)(?:_(\d+))?\.svg$/.exec(pth);
        const id = Number(mm[1]), rarity = mm[2] ? Number(mm[2]) : 0;
        if (!old) { newPetals.push({ id: id, rarity: rarity, rarityName: RARITY[rarity], svg: t, path: pth }); pAdded++; }
        else if (old.svg !== t) { old.svg = t; old.rarityName = RARITY[rarity]; old.path = pth; old.id = id; old.rarity = rarity; pChanged++; newPetals.push(old); }
        else { old.path = pth; newPetals.push(old); }
    }

    cur.mobs = newMobs.sort((a, b) => a.id - b.id);
    cur.petals = newPetals.sort((a, b) => a.id - b.id || a.rarity - b.rarity);
    const changed = mAdded + mChanged + mRemoved + pAdded + pChanged + pRemoved;
    if (changed) fs.writeFileSync(FILE, JSON.stringify(cur));
    console.log('sprites: mobs ' + cur.mobs.length + ' (+' + mAdded + ' ~' + mChanged + ' -' + mRemoved + ')' +
        ', petals ' + cur.petals.length + ' (+' + pAdded + ' ~' + pChanged + ' -' + pRemoved + ')' +
        (changed ? '' : ' (no change)'));
}

main().catch(e => { console.error(e.message); process.exit(1); });
