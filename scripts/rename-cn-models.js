/*
 * Gives Chinese joint-venture models their own entries under the real make.
 *
 *   gac_honda_accord.json       ->  honda_accord_cn.json
 *   dongfeng_honda_civic.json   ->  honda_civic_cn.json
 *
 * The "_cn" ending keeps them apart from the multi-country files (honda_accord.json) and is what
 * the model picker uses to show the red CN tag. The calculator route finds files by make and model
 * text, so make "Honda" + model "Accord CN" finds honda_accord_cn.json and nothing else.
 *
 * Run from the project root (C:\Project\ghanadutychecker):
 *   node scripts/rename-cn-models.js                    dry run: shows the plan, changes nothing
 *   node scripts/rename-cn-models.js --write            renames files and updates data/models_list.json
 *   node scripts/rename-cn-models.js --write --fix-rows also rewrites Make/Model inside each file
 *   node scripts/rename-cn-models.js --make=toyota      same thing for another make (faw_toyota_...)
 *   node scripts/rename-cn-models.js --dir=some\folder  use another data folder
 *
 * Backups: models_list.json.bak, and <file>.bak for every file whose rows are rewritten.
 */
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const opt = (name, def) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split('=').slice(1).join('=') : def;
};
const WRITE = args.includes('--write');
const FIX_ROWS = args.includes('--fix-rows');
const MAKE = opt('make', 'honda').toLowerCase();
const DIR = path.resolve(opt('dir', 'data'));
const PREFIXES = ['gac', 'dongfeng', 'faw', 'saic', 'baic', 'changan', 'beijing', 'guangzhou', 'dongfeng_yueda'];

const re = new RegExp(`^(?:${PREFIXES.join('|')})_${MAKE}_(.+)\\.json$`, 'i');
const titleUpper = (s) => s.replace(/_/g, ' ').toUpperCase();

if (!fs.existsSync(DIR)) { console.error(`Folder not found: ${DIR}`); process.exit(1); }
const files = fs.readdirSync(DIR);
const existing = new Set(files.map((f) => f.toLowerCase()));

const plan = [];
const claimed = new Set();
for (const f of files.sort()) {
  const m = f.match(re);
  if (!m) continue;
  let model = m[1].toLowerCase();
  model = model.replace(/_cn$/, '');
  const target = `${MAKE}_${model}_cn.json`;
  let status = 'ok';
  if (existing.has(target.toLowerCase())) status = 'target already exists';
  else if (claimed.has(target.toLowerCase())) status = 'another file already maps to this name';
  else claimed.add(target.toLowerCase());
  plan.push({ from: f, to: target, model, status });
}

if (!plan.length) {
  console.log(`No files like <prefix>_${MAKE}_<model>.json found in ${DIR}`);
  process.exit(0);
}

console.log(`${WRITE ? 'APPLYING' : 'DRY RUN'}: ${plan.length} file(s) in ${DIR}\n`);

function readRows(file) {
  const raw = fs.readFileSync(path.join(DIR, file), 'utf-8').replace(/:\s*NaN\b/gi, ': null');
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : null;
}

const list = path.join(DIR, 'models_list.json');
let listData = fs.existsSync(list) ? JSON.parse(fs.readFileSync(list, 'utf-8')) : null;
const objectStyle = !listData || typeof listData[0] !== 'string';
let listChanged = false;
const hasEntry = (key) => listData.some((it) => (typeof it === 'string' ? it : it.make_model) === key);

for (const p of plan) {
  let sample = '';
  try {
    const rows = readRows(p.from);
    const row = rows && rows.find((r) => r && (r.Make || r.make));
    if (row) sample = `rows say Make="${row.Make ?? row.make}" Model="${row.Model ?? row.model}"`;
  } catch (e) { sample = `(could not read: ${e.message})`; }
  console.log(`${p.status === 'ok' ? 'OK  ' : 'SKIP'} ${p.from}  ->  ${p.to}${p.status === 'ok' ? '' : `   [${p.status}]`}`);
  if (sample) console.log(`       ${sample}`);
  if (p.status !== 'ok' || !WRITE) continue;

  fs.renameSync(path.join(DIR, p.from), path.join(DIR, p.to));

  if (FIX_ROWS) {
    try {
      const rows = readRows(p.to);
      if (rows) {
        fs.copyFileSync(path.join(DIR, p.to), path.join(DIR, `${p.to}.bak`));
        const newModel = `${titleUpper(p.model)} CN`;
        for (const r of rows) {
          if (!r || (r.Make == null && r.Model == null && r.make == null && r.model == null)) continue;
          if ('Make' in r || !('make' in r)) { r.Make = MAKE.toUpperCase(); r.Model = newModel; }
          else { r.make = MAKE.toUpperCase(); r.model = newModel; }
        }
        fs.writeFileSync(path.join(DIR, p.to), JSON.stringify(rows, null, 4));
      } else console.log('       rows not rewritten (file is not a plain array)');
    } catch (e) { console.log(`       rows not rewritten: ${e.message}`); }
  }

  if (listData) {
    const oldKey = p.from.replace(/\.json$/i, '').toLowerCase();
    const newKey = p.to.replace(/\.json$/i, '');
    listData = listData.filter((it) => (typeof it === 'string' ? it : it.make_model) !== oldKey);
    if (!hasEntry(newKey)) listData.push(objectStyle ? { make_model: newKey } : newKey);
    listChanged = true;
  }
}

if (WRITE && listChanged) {
  fs.copyFileSync(list, `${list}.bak`);
  fs.writeFileSync(list, JSON.stringify(listData, null, 2));
  console.log('\nUpdated models_list.json (backup: models_list.json.bak)');
}

console.log(WRITE
  ? '\nDone. Next: node scripts/generate-presets.js, then commit data/ and app/page.js.'
  : '\nNothing changed. Run again with --write (add --fix-rows to also rewrite Make/Model inside the files).');
