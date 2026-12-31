/*
 * Final tidy-up for the Chinese-only models (run from the project root).
 *  1. Fixes model names the title-casing got wrong:  C-hr CN -> C-HR CN, Izoa CN -> IZOA CN,
 *     Ur-v / Xr-v / Zr-v CN -> UR-V / XR-V / ZR-V CN (all *_cn.json files).
 *  2. Merges data/gac_toyota_bz4x.json into data/toyota_bz4x_cn.json (both FAW and GAC made a bZ4X,
 *     so the rename script skipped one). Identical rows are not duplicated. The GAC file is renamed
 *     to gac_toyota_bz4x.json.bak so it stops showing up as its own model.
 *
 *   node scripts/finish-cn-models.js            dry run
 *   node scripts/finish-cn-models.js --write    apply
 * Then: node scripts/generate-presets.js
 */
const fs = require('fs');
const path = require('path');
const WRITE = process.argv.includes('--write');
const DIR = path.resolve('data');

const FIXES = [[/^C-hr\b/, 'C-HR'], [/^Izoa\b/, 'IZOA'], [/^Ur-v\b/, 'UR-V'], [/^Xr-v\b/, 'XR-V'], [/^Zr-v\b/, 'ZR-V']];
const read = (f) => { const p = JSON.parse(fs.readFileSync(f, 'utf-8').replace(/:\s*NaN\b/gi, ': null')); return Array.isArray(p) ? p : null; };
const save = (f, rows) => fs.writeFileSync(f, JSON.stringify(rows, null, 4));

// 1. case fixes
for (const f of fs.readdirSync(DIR).filter((n) => /_cn\.json$/i.test(n)).sort()) {
  const full = path.join(DIR, f);
  let rows; try { rows = read(full); } catch (e) { continue; }
  if (!rows) continue;
  let changed = 0, example = '';
  for (const r of rows) {
    const k = r && ('Model' in r ? 'Model' : 'model' in r ? 'model' : null);
    if (!k || typeof r[k] !== 'string') continue;
    for (const [re, to] of FIXES) {
      if (re.test(r[k])) { const n = r[k].replace(re, to); if (n !== r[k]) { example = `"${r[k]}" -> "${n}"`; r[k] = n; changed++; } }
    }
  }
  if (changed) { console.log(`${f}: ${changed} rows  ${example}`); if (WRITE) save(full, rows); }
}

// 2. merge gac bz4x
const src = path.join(DIR, 'gac_toyota_bz4x.json');
const dst = path.join(DIR, 'toyota_bz4x_cn.json');
if (fs.existsSync(src) && fs.existsSync(dst)) {
  const a = read(src), b = read(dst);
  if (!a || !b || !b.length) { console.log('bZ4X merge skipped: unexpected file layout'); }
  else {
    const strip = (r) => { const c = { ...r }; delete c.Make; delete c.Model; delete c.make; delete c.model; return JSON.stringify(c); };
    const seen = new Set(b.map(strip));
    const mk = 'Make' in b[0] ? 'Make' : 'make', md = 'Model' in b[0] ? 'Model' : 'model';
    let added = 0;
    for (const r of a) {
      if (!r || seen.has(strip(r))) continue;
      seen.add(strip(r));
      b.push({ ...r, [mk]: b[0][mk], [md]: b[0][md] });
      added++;
    }
    console.log(`bZ4X: ${a.length} GAC rows, ${added} new, ${a.length - added} identical to FAW rows -> ${b.length} rows in toyota_bz4x_cn.json`);
    if (WRITE) { save(dst, b); fs.renameSync(src, src + '.bak'); }
  }
}
console.log(WRITE ? '\nDone. Now run: node scripts/generate-presets.js' : '\nNothing changed. Run again with --write.');
