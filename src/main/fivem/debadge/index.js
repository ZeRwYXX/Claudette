/**
 * debadge/index.js — Retrait de TOUTES les marques réelles des véhicules add-on (risque de ban Rockstar / Cfx),
 * selon la méthode validée par l'utilisateur :
 *  1. copie LOCALE des .ytd / .yft / .ydr (jamais de travail direct sur le serveur) ;
 *  2. CodeWalker (compilé depuis les sources officielles : gère le gen9 « Enhanced ») liste TOUTES les textures, y compris
 *     celles intégrées aux .yft / .ydr et aux modèles _hi ; fichiers chiffrés (« RS7… ») signalés, jamais touchés ;
 *  3. la vision REGARDE chaque planche, puis chaque texture suspecte : logo entier, atlas (zone), flan de pneu, ou rien.
 *     Marques fictives GTA, étiquettes airbag génériques, pictogrammes, plaques d'immatriculation : jamais touchés ;
 *  4. texture entièrement consacrée au logo → remplacée (même nom / NameHash) par une 32×32 A8R8G8B8 + mips :
 *     normale (128,128,255) · AO blanc · spec/gloss/ref noir · diffuse/opacité transparente ;
 *     atlas → seule la zone est peinte (couleur voisine ; anneau complet pour un pneu), mips régénérés, DXT1/DXT5 ;
 *     toutes les versions du logo (diffuse, normale, AO, spec, opacité) sont traitées ensemble ;
 *  5. sauvegarde dans le MÊME format (gen9 / classique), relecture, nouvelle planche regardée par la vision ;
 *  6. originaux dans _backups, rapport.csv, fichiers modifiés copiés dans stream/ ;
 *  7. risques signalés SANS les régler : noms affichés / de spawn avec marques réelles, textures venant d'autres jeux,
 *     signatures de moddeurs.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFile } = require('child_process');
const { app } = require('electron');
const settings = require('../../settings');
const log = require('../../logger').scope('marques');

// ---------------------------------------------------------------------------
// Outils externes : CodeWalker (PowerShell 5.1) et Python + Pillow
// ---------------------------------------------------------------------------
/** Scripts (dans l'asar) recopiés sur disque : PowerShell et Python ne lisent pas l'asar. */
function toolsDir() {
  const dest = path.join(app.getPath('userData'), 'fivem-debadge');
  fs.mkdirSync(dest, { recursive: true });
  // cwtool.ps1 avec BOM : Windows PowerShell 5.1 lit sinon les accents de travers
  fs.writeFileSync(path.join(dest, 'cwtool.ps1'), '\uFEFF' + fs.readFileSync(path.join(__dirname, 'cwtool.ps1'), 'utf8').replace(/^\uFEFF/, ''));
  fs.writeFileSync(path.join(dest, 'paint.py'), fs.readFileSync(path.join(__dirname, 'paint.py')));
  return dest;
}
const PS = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

function runCw(cwDir, cmd, args = {}, { timeoutMs = 10 * 60_000, signal } = {}) {
  const dir = toolsDir();
  const result = path.join(os.tmpdir(), `claudette-cw-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}.json`);
  const argv = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(dir, 'cwtool.ps1'), '-Cmd', cmd, '-CwDir', cwDir, '-Result', result];
  for (const [k, v] of Object.entries(args)) if (v !== undefined && v !== null && v !== '') argv.push(`-${k}`, String(v));
  return new Promise((resolve, reject) => {
    const child = spawn(PS(), argv, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    const kill = () => { try { child.kill(); } catch { /* */ } };
    const t = setTimeout(kill, timeoutMs);
    signal?.addEventListener('abort', kill, { once: true });
    child.on('close', () => {
      clearTimeout(t);
      if (signal?.aborted) return reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      let j = null;
      try { j = JSON.parse(fs.readFileSync(result, 'utf8').replace(/^\uFEFF/, '')); } catch { /* pas de résultat */ }
      try { fs.rmSync(result, { force: true }); } catch { /* */ }
      if (!j) return reject(new Error(`CodeWalker (${cmd}) sans résultat${err ? ` : ${err.trim().split('\n').slice(-3).join(' ')}` : ''}`));
      resolve(j);
    });
    child.on('error', reject);
  });
}

let cwCache = null;
/** CodeWalker compilée qui gère le gen9 : réglage, sinon recherche (Bureau\CodeWalker\*, Documents, C:\). */
async function findCodeWalker() {
  if (cwCache && fs.existsSync(path.join(cwCache.dir, 'CodeWalker.Core.dll'))) return cwCache;
  const set = settings.get().fivem?.codewalkerDir;
  const roots = [path.join(os.homedir(), 'Desktop'), path.join(os.homedir(), 'Documents'), path.join(os.homedir(), 'Downloads'), 'C:\\', 'D:\\'];
  const cands = [];
  if (set) cands.push(set);
  for (const r of roots) {
    let ents = [];
    try { ents = fs.readdirSync(r, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (!e.isDirectory() || !/codewalker/i.test(e.name)) continue;
      const p = path.join(r, e.name);
      cands.push(p);
      try { for (const s of fs.readdirSync(p, { withFileTypes: true })) if (s.isDirectory()) cands.push(path.join(p, s.name)); } catch { /* */ }
    }
  }
  const ok = cands.filter((d) => fs.existsSync(path.join(d, 'CodeWalker.Core.dll')))
    .sort((a, b) => fs.statSync(path.join(b, 'CodeWalker.Core.dll')).mtimeMs - fs.statSync(path.join(a, 'CodeWalker.Core.dll')).mtimeMs);
  for (const d of ok) {
    try {
      const j = await runCw(d, 'check', {}, { timeoutMs: 60_000 });
      if (j.ok && j.gen9) { cwCache = { dir: d }; log.info(`CodeWalker (gen9) : ${d}`); return cwCache; }
      log.warn(`CodeWalker sans gestion du gen9 ignorée : ${d}`);
    } catch (e) { log.warn(`CodeWalker ${d} : ${e.message}`); }
  }
  return null;
}

let pyCache;
/** Python avec Pillow (≥ 11 : écriture DDS DXT1 / DXT5). */
async function findPython() {
  if (pyCache !== undefined) return pyCache;
  const tries = [['python', []], ['py', ['-3']], [path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python312', 'python.exe'), []]];
  for (const [exe, pre] of tries) {
    const v = await new Promise((r) => execFile(exe, [...pre, '-c', 'import PIL;print(PIL.__version__)'], { windowsHide: true, timeout: 20_000 }, (e, out) => r(e ? '' : String(out).trim())));
    if (v && parseInt(v, 10) >= 11) { pyCache = { exe, pre, pillow: v }; return pyCache; }
  }
  pyCache = null;
  return null;
}
function runPaint(py, job, workDir) {
  const jf = path.join(workDir, `paint-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}.json`);
  fs.writeFileSync(jf, JSON.stringify(job));
  return new Promise((resolve) => execFile(py.exe, [...py.pre, path.join(toolsDir(), 'paint.py'), jf], { windowsHide: true, timeout: 10 * 60_000, maxBuffer: 4 << 20 }, (e, out) => {
    let j = null;
    try { j = JSON.parse(String(out).trim().split('\n').pop()); } catch { j = { ok: false, error: e ? e.message : 'sortie illisible' }; }
    resolve(j);
  }));
}

async function available() {
  const cw = await findCodeWalker();
  const py = await findPython();
  return { cw, py };
}

// ---------------------------------------------------------------------------
// Règles
// ---------------------------------------------------------------------------
const kindOf = (name) => {
  const n = String(name).toLowerCase();
  if (/(_n|_nm|_nrm|_nrml|_norm|_normal)(\d*|_.*)$|normal|nrml/.test(n)) return 'normal';
  if (/_ao(\d*|_.*)$/.test(n)) return 'ao';
  if (/(_s|_sp|_spec|_gloss|_glos|_ref)\d*$|spec|gloss/.test(n)) return 'spec';
  return 'diffuse';
};
const baseOf = (name) => String(name).toLowerCase().replace(/(_n|_nm|_nrm|_nrml|_norm|_normal|_ao|_s|_sp|_spec|_gloss|_glos|_ref|_d|_df|_diff|_diffuse|_a|_alpha|_op|_opacity|_mask)\d*$/i, '');
const LOGO_WORD = /logo|badge|bdg|emblem|decal|sticker|calliper|caliper|manufacturer|(^|[_\-.])signs?([_\-.\d]|$)/i;
const TIRE = /tyre|tire|pneu|sidewall|(^|_)wall(_|$)/i;
// pièces où se cachent souvent des marques (à montrer en priorité à la vision)
const HOTSPOT = /tyre|tire|dial|gauge|speedo|tacho|cluster|screen|display|engine|motor|cover|plate|caliper|calliper|brake|rim|wheel|speaker|shock|damper|exhaust|muffler|seat|steer|livery|decal|sticker|sign|badge|logo|emblem/i;
const GTA_BRANDS = /annis|dinka|obey|smc|cosmos|pfister|benefactor|bravado|declasse|grotti|karin|ubermacht|vapid|ocelot|dewbauchee|albany|imponte|lampadati|maibatsu|pegassi|truffade|vulcar|weeny|zirconium|overflod|progen|coil|enus|emperor|canis|cheval|bollokan|vysser|mammoth|nagasaki|principe|shitzu|maxwell|jobuilt|invetero|schyster|willard|buckingham|dundreary|hijak|elegy|blista|sultan|banshee|comet|infernus|zentorno/i;
// noms de modèles réels fréquents (pour signaler les noms affichés / de spawn)
const REAL_MODELS = /chiron|veyron|jesko|agera|regera|supra|skyline|gt-?r|nismo|golf|scirocco|tenere|yamaha|yzf|ninja|kawasaki|hayabusa|suzuki|ducati|panigale|ktm|harley|m3|m4|m5|amg|rs3|rs4|rs6|rs7|r8|tributo|huracan|aventador|urus|carrera|cayenne|mustang|camaro|charger|challenger|corvette|civic|nsx|impreza|evo|lancer|rx-?7|miata|f40|f50|enzo|laferrari|sf90|p1|senna|720s|koenigsegg|pagani|zonda|huayra|bugatti|lamborghini|ferrari|porsche|mclaren|nissan|toyota|honda|bmw|mercedes|audi|renault|peugeot|citroen|volvo|scania|ford|chevrolet|dodge|jeep|tesla/i;

const PROMPT_SHEET = 'Planche de textures numérotées (#n en jaune) d\'un véhicule de jeu. Donne les numéros des textures où l\'on voit une MARQUE ou un NOM RÉEL : '
  + 'logo, badge, emblème, nom de marque ou de modèle réel, équipementier ou préparateur (Michelin, Pirelli, Toyo, Kumho, Brembo, RAYS, JBL, Öhlins, Akrapovic, ABT, D1 Spec…), '
  + 'plaque moteur, compteur ou écran avec logo réel (AMG, M, Bugatti, Lamborghini, Ferrari, Koenigsegg, RS…), signature ou nom de personne réel. '
  + 'Ignore les marques fictives du jeu GTA (Annis, Dinka, Obey, SMC, Cosmos, Elegy, Pfister, Grotti…), les étiquettes airbag génériques, les pictogrammes et les plaques d\'immatriculation. '
  + 'Réponds UNIQUEMENT en JSON : {"numeros": [ ... ]}';
const PROMPT_TEX = 'Texture d\'un véhicule de jeu (vue en entier). Y a-t-il une MARQUE ou un NOM RÉEL (logo, texte de marque / modèle / équipementier / préparateur, signature, nom de personne) ? '
  + 'Ne compte PAS : marques fictives de GTA (Annis, Dinka, Obey, SMC, Cosmos, Elegy…), étiquettes airbag génériques, pictogrammes, plaques d\'immatriculation. '
  + 'type : "entier" si toute la texture est le logo / l\'autocollant de marque ; "zone" si la marque n\'occupe qu\'une partie (atlas mélangé à d\'autres pièces) ; '
  + '"pneu" si c\'est le texte d\'un flanc de pneu ; "aucun" sinon. zones : rectangles autour de CHAQUE marque, coordonnées 0 à 1000 (0,0 = haut gauche), avec un peu de marge. '
  + 'autre_jeu : true si un texte indique que la texture vient d\'un autre jeu (CSR2, Forza…). signature : texte d\'une signature ou d\'un nom de moddeur / de personne réel, sinon "". '
  + 'Réponds UNIQUEMENT en JSON : {"type": "entier"|"zone"|"pneu"|"aucun", "marques": ["..."], "zones": [[x1,y1,x2,y2]], "autre_jeu": false, "signature": ""}';
const PROMPT_CHECK = 'Texture d\'un véhicule de jeu après retrait des marques. Voit-on ENCORE une marque ou un nom réel (logo, texte de marque, équipementier, signature) ? '
  + 'Les marques fictives de GTA ne comptent pas. Réponds UNIQUEMENT en JSON : {"reste": true|false, "quoi": "..."}';
const parseJson = (t) => { try { return JSON.parse(String(t).replace(/^[^{]*/, '').replace(/[^}]*$/, '')); } catch { return null; } };

// ---------------------------------------------------------------------------
// Un véhicule
// ---------------------------------------------------------------------------
/**
 * @param {object} v   { name, streamDir, resDir? (ressource : pour les noms affichés), metaFiles?: [] }
 * @param {object} o   { cw, py, see(png, prompt) → texte JSON, apply (copier dans stream/), backupRoot, work, onProgress, signal, deadline }
 * @returns {{ name, report: [], risks: [], changed: [], encrypted: [], backup }}
 */
async function processVehicle(v, o) {
  const report = []; const risks = []; const encrypted = []; const changed = [];
  const say = (m) => o.onProgress?.(`${v.name} : ${m}`);
  const work = path.join(o.work, v.name);
  fs.mkdirSync(path.join(work, 'src'), { recursive: true });
  // 1) copie locale
  const files = [];
  const walk = (d, rel = '') => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name); const r = path.join(rel, e.name);
      if (e.isDirectory()) walk(p, r);
      else if (/\.(ytd|yft|ydr)$/i.test(e.name)) files.push({ abs: p, rel: r });
    }
  };
  walk(v.streamDir);
  if (!files.length) return { name: v.name, report, risks, encrypted, changed, backup: '' };
  say(`copie locale (${files.length} fichiers)`);
  for (const f of files) { f.local = path.join(work, 'src', f.rel); fs.mkdirSync(path.dirname(f.local), { recursive: true }); fs.copyFileSync(f.abs, f.local); }

  // 2) inventaire CodeWalker (aperçus PNG)
  const tex = []; let n = 0;
  for (const f of files) {
    if (o.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    say(`lecture ${f.rel}`);
    const j = await runCw(o.cw.dir, 'scan', { File: f.local, Out: path.join(work, 'scan', f.rel.replace(/[\\/.]/g, '_')), Start: n }, { signal: o.signal }).catch((e) => ({ ok: false, error: e.message }));
    if (!j.ok) {
      if (j.encrypted) { encrypted.push(f.rel); report.push({ vehicle: v.name, file: f.rel, texture: '*', action: 'ignoré', detail: 'fichier chiffré (en-tête non RSC7) : impossible à modifier' }); }
      else report.push({ vehicle: v.name, file: f.rel, texture: '*', action: 'erreur', detail: j.error });
      continue;
    }
    f.gen9 = j.gen9;
    for (const t of j.textures || []) tex.push({ ...t, file: f });
    n = j.next || n + (j.textures || []).length;
  }
  // un exemplaire par texture (même nom + même taille : modèle normal et _hi, plusieurs fichiers)
  const uniq = new Map();
  for (const t of tex) { const k = `${t.name.toLowerCase()}|${t.w}x${t.h}`; if (!uniq.has(k)) uniq.set(k, t); }
  const shown = [...uniq.values()].filter((t) => t.png && t.w >= 16 && t.h >= 16);

  // 3) la vision regarde chaque planche, puis chaque texture suspecte
  const suspects = new Set();
  for (const t of shown) if (LOGO_WORD.test(t.name) || (require('../vehicles').brandOf(t.name) && !GTA_BRANDS.test(t.name))) suspects.add(t);
  if (o.see) {
    const order = [...shown].sort((a, b) => Number(HOTSPOT.test(b.name)) - Number(HOTSPOT.test(a.name)));
    for (let s = 0; s < order.length; s += 12) {
      if (o.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      if (Date.now() > o.deadline) { report.push({ vehicle: v.name, file: '*', texture: '*', action: 'à vérifier', detail: `temps dépassé : planches ${Math.floor(s / 12) + 1}+ non regardées` }); break; }
      const page = order.slice(s, s + 12);
      say(`planche ${Math.floor(s / 12) + 1}/${Math.ceil(order.length / 12)}`);
      const pf = path.join(work, `planche-${s / 12}.json`);
      fs.writeFileSync(pf, JSON.stringify(page.map((t) => ({ n: t.n, png: t.png, name: t.name }))));
      const png = path.join(work, `planche-${s / 12}.png`);
      const r = await runCw(o.cw.dir, 'sheet', { Plan: pf, Out: png }, { signal: o.signal }).catch(() => null);
      if (!r?.ok) continue;
      const j = parseJson(await o.see(png, PROMPT_SHEET).catch(() => ''));
      for (const num of j?.numeros || []) { const t = page.find((x) => x.n === Number(num)); if (t) suspects.add(t); }
    }
  }
  // décision par texture suspecte
  const decisions = new Map(); // base → { type, zones (0-1000), why }
  let k = 0;
  for (const t of suspects) {
    k++;
    if (o.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    const base = baseOf(t.name);
    if (decisions.has(base)) continue;
    let d = null;
    if (o.see && Date.now() < o.deadline) {
      say(`examen ${t.name} (${k}/${suspects.size})`);
      const j = parseJson(await o.see(t.png, PROMPT_TEX).catch(() => ''));
      if (j && typeof j.type === 'string') {
        if (j.autre_jeu) risks.push(`${v.name} : la texture « ${t.name} » indique un modèle venant d'un autre jeu`);
        if (j.signature) risks.push(`${v.name} : signature / nom réel dans « ${t.name} » : ${j.signature}`);
        let type = /entier|pneu|zone/.test(j.type) ? j.type : 'aucun';
        if (type === 'zone' && TIRE.test(t.name)) type = 'pneu';
        // l'anneau entier ne se peint QUE sur une vraie texture de pneu (sinon il effacerait tout un atlas)
        if (type === 'pneu' && !TIRE.test(t.name)) type = 'zone';
        const zones = (j.zones || []).filter((z) => Array.isArray(z) && z.length === 4).map((z) => z.map(Number));
        if ((type === 'zone' || type === 'pneu') && !zones.length) type = 'aucun';
        d = { type, zones, why: type === 'aucun' ? 'pas de marque réelle (vérifié à l\'image)' : `${(j.marques || []).join(', ') || 'marque'} (vérifié à l'image)` };
      }
    }
    if (!d) {
      // sans vision : seulement un logo évident (mot logo/badge… + vraie marque) et petit
      const strong = LOGO_WORD.test(t.name) && require('../vehicles').brandOf(t.name) && !GTA_BRANDS.test(t.name) && Math.max(t.w, t.h) <= 512;
      d = strong ? { type: 'entier', zones: [], why: 'nom sans ambiguïté, image non vérifiée' } : { type: 'aucun', zones: [], why: 'non vérifiable à l\'image : gardé' };
    }
    decisions.set(base, d);
  }

  // 4) plan par fichier (toutes les versions du logo : diffuse, normale, AO, spec, opacité)
  const plans = new Map(); // fichier → items
  for (const t of tex) {
    const d = decisions.get(baseOf(t.name));
    if (!d || d.type === 'aucun') { if (d) report.push({ vehicle: v.name, file: t.file.rel, texture: t.name, action: 'gardé', detail: d.why }); continue; }
    const kind = kindOf(t.name);
    const items = plans.get(t.file) || plans.set(t.file, []).get(t.file);
    if (d.type === 'entier') {
      items.push({ d: t.d, i: t.i, name: t.name, mode: 'flat', kind, why: d.why });
      continue;
    }
    if (!o.py) { report.push({ vehicle: v.name, file: t.file.rel, texture: t.name, action: 'à faire', detail: `${d.type} : Python + Pillow requis pour peindre la zone (${d.why})` }); continue; }
    // atlas / pneu : export DDS → peinture de la zone → DDS (mips, DXT1/DXT5)
    const dds = path.join(work, 'dds', `${t.file.rel.replace(/[\\/.]/g, '_')}-${t.d}-${t.i}.dds`);
    fs.mkdirSync(path.dirname(dds), { recursive: true });
    const ex = await runCw(o.cw.dir, 'export', { File: t.file.local, D: t.d, I: t.i, Out: dds }, { signal: o.signal }).catch((e) => ({ ok: false, error: e.message }));
    if (!ex.ok) { report.push({ vehicle: v.name, file: t.file.rel, texture: t.name, action: 'erreur', detail: `export : ${ex.error}` }); continue; }
    const out = dds.replace(/\.dds$/, '-peint.dds');
    const zones = d.zones.map(([a, b, c, e]) => [Math.min(a, c) * t.w / 1000, Math.min(b, e) * t.h / 1000, Math.max(a, c) * t.w / 1000, Math.max(b, e) * t.h / 1000]);
    const p = await runPaint(o.py, { in: dds, out, zones, ring: d.type === 'pneu', kind }, work);
    if (!p.ok) { report.push({ vehicle: v.name, file: t.file.rel, texture: t.name, action: 'erreur', detail: `peinture : ${p.error}` }); continue; }
    items.push({ d: t.d, i: t.i, name: t.name, mode: 'dds', dds: out, kind, why: `${d.why} — ${d.type === 'pneu' ? 'anneau du flanc peint' : `${zones.length} zone(s) peinte(s)`}, ${p.format}${/BC7/i.test(t.format) ? ' (BC7 réécrit en DXT5)' : ''}` });
  }

  // 5) application, sauvegarde dans le même format, relecture
  const outs = [];
  for (const [f, items] of plans) {
    if (!items.length) continue;
    say(`écriture ${f.rel}`);
    const pf = path.join(work, `plan-${f.rel.replace(/[\\/.]/g, '_')}.json`);
    fs.writeFileSync(pf, JSON.stringify(items.map(({ why, ...x }) => x)));
    const out = path.join(work, 'out', f.rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const r = await runCw(o.cw.dir, 'apply', { File: f.local, Plan: pf, Out: out }, { signal: o.signal }).catch((e) => ({ ok: false, error: e.message }));
    if (!r.ok) { report.push({ vehicle: v.name, file: f.rel, texture: '*', action: 'annulé', detail: `sauvegarde / relecture : ${r.error}` }); continue; }
    for (const x of r.replaced || []) {
      const it = items.find((y) => y.d === x.d && y.i === x.i);
      report.push({ vehicle: v.name, file: f.rel, texture: x.name, action: x.mode === 'flat' ? 'remplacé' : 'zone peinte', detail: `${x.before} → ${x.after}${x.mode === 'flat' ? ` (${x.kind})` : ''} — ${it?.why || ''}` });
    }
    outs.push({ f, out, items });
  }

  // 6) nouvelle planche des textures modifiées, regardée par la vision
  if (o.see && outs.length) {
    for (const { f, out, items } of outs) {
      const j = await runCw(o.cw.dir, 'scan', { File: out, Out: path.join(work, 'verif', f.rel.replace(/[\\/.]/g, '_')) }, { signal: o.signal }).catch(() => null);
      for (const t of (j?.textures || []).filter((x) => x.png && items.some((y) => y.d === x.d && y.i === x.i && y.mode === 'dds'))) {
        const c = parseJson(await o.see(t.png, PROMPT_CHECK).catch(() => ''));
        if (c?.reste) report.push({ vehicle: v.name, file: f.rel, texture: t.name, action: 'à vérifier', detail: `marque encore visible après peinture : ${c.quoi || '?'}` });
      }
    }
  }

  // 7) originaux dans _backups, fichiers modifiés dans stream/
  let backup = '';
  if (o.apply && outs.length) {
    backup = path.join(o.backupRoot, v.name);
    for (const { f, out } of outs) {
      const bk = path.join(backup, f.rel);
      fs.mkdirSync(path.dirname(bk), { recursive: true });
      fs.copyFileSync(f.abs, bk);
      fs.copyFileSync(out, f.abs);
      changed.push(f.abs);
    }
  }

  // 8) risques à signaler (jamais réglés sans l'utilisateur) : noms affichés / de spawn
  const scanText = (dir, depth = 0) => {
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth < 4 && !/^stream$/i.test(e.name)) scanText(p, depth + 1); continue; }
      if (!/\.(meta|lua)$/i.test(e.name)) continue;
      let txt = '';
      try { txt = fs.readFileSync(p, 'utf8'); } catch { continue; }
      for (const m of txt.matchAll(/<(gameName|vehicleMakeName)>\s*([^<]+?)\s*<\/\1>/gi)) if (REAL_MODELS.test(m[2]) || require('../vehicles').brandOf(m[2])) risks.push(`${v.name} : ${m[1]} « ${m[2]} » (${e.name})`);
      for (const m of txt.matchAll(/AddTextEntry\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]/g)) if (REAL_MODELS.test(m[2]) || require('../vehicles').brandOf(m[2])) risks.push(`${v.name} : nom affiché « ${m[2]} » (${m[1]}, ${e.name})`);
    }
  };
  if (v.resDir) scanText(v.resDir);
  if (REAL_MODELS.test(v.name)) risks.push(`${v.name} : le nom de spawn contient un nom de marque / modèle réel`);
  return { name: v.name, report, risks: [...new Set(risks)], encrypted, changed, backup };
}

/** Rapport CSV (séparateur ;). */
function reportCsv(rows) {
  const q = (x) => `"${String(x ?? '').replace(/"/g, '""')}"`;
  return '\uFEFF' + ['vehicule;fichier;texture;action;detail', ...rows.map((r) => [r.vehicle, r.file, r.texture, r.action, r.detail].map(q).join(';'))].join('\r\n');
}

/**
 * Retire les marques de plusieurs véhicules.
 * @param {object[]} vehicles  [{ name, streamDir, resDir }]
 * @param {object} o  { base (dossier du serveur), see, apply = true, onProgress, signal, minutes }
 */
async function run(vehicles, o) {
  const { cw, py } = await available();
  if (!cw) throw new Error('CodeWalker introuvable (ou trop ancienne, sans gestion du gen9). Compile CodeWalker depuis github.com/dexyfex/CodeWalker et indique son dossier dans Paramètres > FiveM (codewalkerDir), ou range-le dans Bureau\\CodeWalker\\.');
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  const backupRoot = path.join(o.base, '_backups', `debadge_${stamp}`);
  const work = path.join(app.getPath('userData'), 'fivem-work', `debadge-${stamp}`);
  fs.mkdirSync(work, { recursive: true });
  const deadline = Date.now() + (o.minutes || 25) * 60_000 * Math.max(1, vehicles.length);
  const all = []; const risks = []; const encrypted = []; const changed = [];
  for (const v of vehicles) {
    try {
      const r = await processVehicle(v, { cw, py, see: o.see, apply: o.apply !== false, backupRoot, work, onProgress: o.onProgress, signal: o.signal, deadline });
      all.push(...r.report); risks.push(...r.risks); encrypted.push(...r.encrypted.map((f) => `${v.name}/${f}`)); changed.push(...r.changed);
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      all.push({ vehicle: v.name, file: '*', texture: '*', action: 'erreur', detail: e.message });
    }
  }
  if (o.apply !== false && all.length) {
    fs.mkdirSync(backupRoot, { recursive: true });
    fs.writeFileSync(path.join(backupRoot, 'rapport.csv'), reportCsv(all));
    if (risks.length || encrypted.length) fs.writeFileSync(path.join(backupRoot, 'risques.txt'), [...risks, ...encrypted.map((f) => `${f} : fichier chiffré, marques impossibles à vérifier / retirer`)].join('\r\n'));
  }
  return { report: all, risks, encrypted, changed, backupRoot: o.apply !== false && all.length ? backupRoot : '', work, python: !!py, codewalker: cw.dir };
}

/** Oublie les outils trouvés : une CodeWalker / un Python installé entre-temps sera retrouvé. */
function reset() { cwCache = null; pyCache = undefined; }

module.exports = { reset, run, available, findCodeWalker, findPython, processVehicle, kindOf, baseOf, reportCsv };
