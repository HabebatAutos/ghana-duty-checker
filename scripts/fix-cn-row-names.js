/*
 * Fixes the Make / Model values inside the renamed Chinese-only files (honda_*_cn.json).
 *
 * The first version of the rename script wrote the model in capitals (ACCORD CN, CR V E PHEV CN).
 * This one keeps the model name the rows ALREADY had (from the .bak copy when there is one), cleans
 * it up (drops a leading GAC / DONGFENG / HONDA word, title-cases ALL-CAPS names) and adds " CN":
 *     ACCORD        -> Accord CN
 *     CR-V e:PHEV   -> CR-V e:PHEV CN
 * Make is copied exactly from your multi-country files of the same make (e.g. honda_civic.json),
 * so it groups with them in the presets list.
 *
 *   node scripts/fix-cn-row-names.js              dry run
 *   node scripts/fix-cn-row-names.js --write      apply (keeps/creates .bak copies)
 *   node scripts/fix-cn-row-names.js --make=toyota
 *   node scripts/fix-cn-row-names.js --dir=some\folder
 * Then run: node scripts/generate-presets.js
 */
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
const opt = (n, d) => { const h = args.find((a) => a.startsWith(`--${n}=`)); return h ? h.split('=').slice(1).join('=') : d; };
const WRITE = args.includes('--write');
const MAKE = opt('make', 'honda').toLowerCase();
const DIR = path.resolve(opt('dir', 'data'));
const STRIP = new Set(['gac', 'dongfeng', 'faw', 'saic', 'baic', 'changan', 'beijing', 'guangzhou', 'yueda', MAKE]);

const readRows = (f) => {
  const raw = fs.readFileSync(f, 'utf-8').replace(/:\s*NaN\b/gi, ': null');
  const p = JSON.parse(raw);
  return Array.isArray(p) ? p : null;
};
const isCode = (t) => /\d/.test(t) || t.length <= 2;
function cleanModel(m) {
  let toks = String(m || '').trim().split(/\s+/).filter(Boolean);
  while (toks.length > 1 && STRIP.has(toks[0].toLowerCase())) toks.shift();
  if (toks.length && toks[toks.length - 1].toLowerCase() === 'cn') toks.pop();
  const allCaps = toks.join(' ') === toks.join(' ').toUpperCase() && /[A-Z]/.test(toks.join(' '));
  if (allCaps) toks = toks.map((t) => (isCode(t) ? t : t.charAt(0) + t.slice(1).toLowerCase()));
  return toks.join(' ');
}

const files = fs.readdirSync(DIR);
const cnFiles = files.filter((f) => new RegExp(`^${MAKE}_.+_cn\\.json$`, 'i').test(f));
if (!cnFiles.length) { console.log(`No ${MAKE}_*_cn.json files in ${DIR}`); process.exit(0); }

// Make value, copied from a multi-country file of the same make
let makeValue = MAKE.toUpperCase();
for (const f of files) {
  if (!new RegExp(`^${MAKE}_`, 'i').test(f) || /_cn\.json$/i.test(f) || !f.endsWith('.json')) continue;
  try { const r = (readRows(path.join(DIR, f)) || []).find((x) => x && x.Make); if (r) { makeValue = r.Make; break; } } catch (e) {}
}
console.log(`${WRITE ? 'APPLYING' : 'DRY RUN'}  Make value used: "${makeValue}"\n`);

for (const f of cnFiles.sort()) {
  const full = path.join(DIR, f);
  const bak = `${full}.bak`;
  const srcPath = fs.existsSync(bak) ? bak : full;
  let rows;
  try { rows = readRows(srcPath); } catch (e) { console.log(`SKIP ${f}: ${e.message}`); continue; }
  if (!rows) { console.log(`SKIP ${f}: not a plain array`); continue; }
  let shown = false;
  for (const r of rows) {
    if (!r || (r.Model == null && r.model == null)) continue;
    const key = 'Model' in r ? 'Model' : 'model';
    const mk = 'Make' in r ? 'Make' : 'make';
    const base = cleanModel(r[key]);
    if (!base) continue;
    const next = `${base} CN`;
    if (!shown) { console.log(`${f}:  "${r[key]}"  ->  "${next}"`); shown = true; }
    r[key] = next;
    r[mk] = makeValue;
  }
  if (WRITE) {
    if (!fs.existsSync(bak)) fs.copyFileSync(full, bak);
    fs.writeFileSync(full, JSON.stringify(rows, null, 4));
  }
}
console.log(WRITE ? '\nDone. Now run: node scripts/generate-presets.js' : '\nNothing changed. Run again with --write.');
