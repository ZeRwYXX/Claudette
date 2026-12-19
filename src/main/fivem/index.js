/**
 * fivem/index.js — Fonctions FiveM de l'agent : Scripts, Props, Mapping, Shell.
 *
 * Chaque fonction a son prompt spécialisé et des outils « tout-en-un » (fiables même avec
 * un modèle 16B) qui pilotent Blender + Sollumz en arrière-plan et intègrent le résultat
 * dans la base (zox_props, zox_shells, server.cfg, fxmanifest). Chaque fichier touché est
 * sauvegardé avant modification (checkpoints) : restauration en un clic.
 */
const { app } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const shellplan = require('./shellplan');
const os = require('os');
const settings = require('../settings');
const files = require('../files');
const logger = require('../logger');

const log = logger.scope('fivem');
const blog = logger.scope('blender');

// ---------------------------------------------------------------------------
// Chemins
// ---------------------------------------------------------------------------
function cfg() {
  return settings.get().fivem;
}
const base = () => cfg().base;
const resourcesDir = () => path.join(base(), 'resources');
const zoxDir = () => path.join(resourcesDir(), cfg().folder || '[zox]');

/**
 * Toutes les ressources qui portent ce nom, dans resources/ et ses catégories [xxx] (même imbriquées).
 * Deux ressources du même nom = FiveM n'en charge QU'UNE (la première dans l'ordre alphabétique des dossiers).
 */
function findResources(name) {
  const out = [];
  const want = String(name || '').toLowerCase();
  const scan = (dir, depth) => {
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      const p = path.join(dir, e.name);
      const isRes = fs.existsSync(path.join(p, 'fxmanifest.lua')) || fs.existsSync(path.join(p, '__resource.lua'));
      if (e.name.toLowerCase() === want && isRes) out.push(p);
      else if (!isRes && depth < 4 && /^\[.*\]$/.test(e.name)) scan(p, depth + 1);
    }
  };
  scan(resourcesDir(), 0);
  return out.sort();
}

/**
 * Véhicules du serveur pour le retrait des marques : chaque pack de zox_vehicules (stream/<pack>) et chaque ressource
 * qui streame des .yft avec un vehicles.meta (ex. resources\[vehicles]\<nom>\stream\).
 */
function debadgeTargets() {
  const out = [];
  try {
    const z = vehicleResDir().dir;
    for (const e of fs.readdirSync(path.join(z, 'stream'), { withFileTypes: true })) {
      if (e.isDirectory()) out.push({ name: e.name, streamDir: path.join(z, 'stream', e.name), resDir: path.join(z, 'vehicules', e.name) });
    }
  } catch { /* pas de zox_vehicules */ }
  const hasMeta = (d, depth = 0) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return false; }
    for (const e of ents) {
      if (e.isFile() && /^vehicles\.meta$/i.test(e.name)) return true;
      if (e.isDirectory() && depth < 3 && !/^stream$/i.test(e.name) && hasMeta(path.join(d, e.name), depth + 1)) return true;
    }
    return false;
  };
  const hasYft = (d, depth = 0) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return false; }
    return ents.some((e) => (e.isFile() && /\.yft$/i.test(e.name)) || (e.isDirectory() && depth < 3 && hasYft(path.join(d, e.name), depth + 1)));
  };
  const scan = (dir, depth) => {
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      const p = path.join(dir, e.name);
      const isRes = fs.existsSync(path.join(p, 'fxmanifest.lua')) || fs.existsSync(path.join(p, '__resource.lua'));
      if (isRes) {
        if (e.name.toLowerCase() === 'zox_vehicules') continue;
        if (fs.existsSync(path.join(p, 'stream')) && hasYft(path.join(p, 'stream')) && hasMeta(p)) out.push({ name: e.name, streamDir: path.join(p, 'stream'), resDir: p });
      } else if (depth < 4 && /^\[.*\]$/.test(e.name)) scan(p, depth + 1);
    }
  };
  scan(resourcesDir(), 0);
  return out;
}

const backupDir = (label) => path.join(base(), '_sauvegardes', `${label}-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}`);
/** Déplace un dossier (sauvegarde) : copie puis suppression, marche aussi entre deux disques. */
function moveDir(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try { fs.renameSync(from, to); } catch { fs.cpSync(from, to, { recursive: true }); fs.rmSync(from, { recursive: true, force: true }); }
}

/**
 * Dossier de la ressource zox_vehicules : celle qui existe DÉJÀ (où qu'elle soit), sinon [zox]/zox_vehicules.
 * S'il y en a plusieurs (import fait au mauvais endroit, ressource recréée par erreur) : les véhicules sont
 * regroupés dans la principale et les doublons mis de côté dans _sauvegardes — sinon aucun ne spawn.
 */
function vehicleResDir() {
  const found = findResources('zox_vehicules');
  if (!found.length) return { dir: path.join(zoxDir(), 'zox_vehicules'), merged: [] };
  const packs = (d) => { try { return fs.readdirSync(path.join(d, 'vehicules')).length; } catch { return 0; } };
  const main = [...found].sort((a, b) => packs(b) - packs(a))[0];
  const merged = [];
  for (const dup of found.filter((d) => d !== main)) {
    for (const sub of ['vehicules', 'stream']) {
      let ents = [];
      try { ents = fs.readdirSync(path.join(dup, sub), { withFileTypes: true }); } catch { continue; }
      for (const e of ents) {
        if (!e.isDirectory()) continue;
        const to = path.join(main, sub, e.name);
        if (fs.existsSync(to)) continue; // déjà présent dans la principale : on garde celle-ci
        moveDir(path.join(dup, sub, e.name), to);
        if (sub === 'vehicules') merged.push(e.name);
      }
    }
    const bk = backupDir(`zox_vehicules-doublon-${path.basename(path.dirname(dup)).replace(/[[\]]/g, '')}`);
    moveDir(dup, bk);
    log.warn(`Doublon de zox_vehicules (${dup}) : véhicules regroupés dans ${main}, reste mis de côté dans ${bk}`);
    merged.push(`(doublon ${dup} → ${bk})`);
  }
  return { dir: main, merged };
}
const serverCfg = () => path.join(base(), 'server.cfg');

// Blender (installé ou portable de Claudette) et Sollumz : détectés / réparés par prereq.js
const findBlender = () => require('../prereq').findBlender();
const blenderVersion = (exe) => require('../prereq').blenderVersion(exe);
function sollumzInstalled(exe) {
  const st = require('../prereq').sollumzState(exe);
  return st.installed && st.deps;
}

/**
 * Hauteur réaliste attendue d'après le nom du modèle (table, chaise, porte…) : [min, max, typique] en mètres.
 * Beaucoup de modèles SketchUp / 3D Warehouse sont à une échelle fantaisiste ; hors plage → ramené à la hauteur typique.
 */
const HEIGHTS = [
  [/table.?(basse|de.?salon)|coffee.?table|mesa.?(de.?)?centro|tavolino/i, 'table basse', [0.25, 0.65, 0.45]],
  [/\b(table|mesa|tavolo|tisch)|_table|table_/i, 'table', [0.35, 1.15, 0.75]],
  [/bureau|desk|escritorio/i, 'bureau', [0.6, 1.1, 0.75]],
  [/chaise|chair|silla|sedia|tabouret|stool|fauteuil|armchair/i, 'siège', [0.4, 1.3, 0.9]],
  [/canap[eé]|sofa|couch/i, 'canapé', [0.5, 1.2, 0.85]],
  [/\b(lit|bed|cama)\b|_lit|_bed/i, 'lit', [0.3, 1.5, 0.6]],
  [/porte|door|puerta/i, 'porte', [1.8, 2.8, 2.1]],
  [/armoire|wardrobe|placard|closet/i, 'armoire', [1.4, 2.7, 2.0]],
  [/frigo|fridge|r[eé]frig[eé]rateur/i, 'frigo', [1.2, 2.2, 1.8]],
  [/[eé]tag[eè]re|shelf|shelves|biblioth[eè]que|bookcase/i, 'étagère', [0.6, 2.8, 1.8]],
  [/lampadaire|floor.?lamp/i, 'lampadaire', [1.2, 2.3, 1.7]],
  [/bouteille|bottle|verre|glass|tasse|mug|cup/i, 'petit objet', [0.05, 0.45, 0.25]],
  [/poubelle|trash|bin\b/i, 'poubelle', [0.4, 1.4, 0.9]],
  [/plante|plant|pot.?de.?fleur/i, 'plante', [0.2, 2.5, 1.0]]
];
function expectedHeight(text) {
  for (const [re, kind, [min, max, typical]] of HEIGHTS) if (re.test(text)) return { kind, min, max, typical };
  return null;
}

/** Lecteur SketchUp (skppy) : copié dans le dossier de l'app (le dossier temporaire peut être vidé). */
function skppyDir() {
  if (cfg().skppy && fs.existsSync(cfg().skppy)) return cfg().skppy;
  const dest = path.join(app.getPath('userData'), 'tools', 'skppy');
  if (fs.existsSync(path.join(dest, 'skppy'))) return dest;
  const src = path.join(os.tmpdir(), 'zoxblend', 'skppy');
  if (fs.existsSync(path.join(src, 'skppy'))) {
    fs.cpSync(src, dest, { recursive: true });
    log.info(`Lecteur SketchUp copié dans ${dest}`);
    return dest;
  }
  return null;
}

/** Scripts Python (dans l'asar) recopiés sur disque pour Blender. */
function pyDir() {
  const src = path.join(__dirname, 'py');
  const dest = path.join(app.getPath('userData'), 'fivem-py');
  fs.mkdirSync(dest, { recursive: true });
  for (const f of fs.readdirSync(src)) if (f.endsWith('.py')) fs.writeFileSync(path.join(dest, f), fs.readFileSync(path.join(src, f)));
  return dest;
}

function workDir(kind, name) {
  const d = path.join(app.getPath('userData'), 'fivem-work', `${kind}-${name}-${Date.now().toString(36)}`);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

// ---------------------------------------------------------------------------
// Blender en arrière-plan
// ---------------------------------------------------------------------------
async function runBlender(script, conf, { timeoutMs = 15 * 60_000, signal } = {}) {
  let exe = findBlender();
  // Blender / Sollumz absents (profil effacé, nouveau PC…) : réparation automatique avant de continuer
  if (!exe || !sollumzInstalled(exe)) {
    blog.info('Blender ou Sollumz absent : réinstallation automatique…');
    await require('../prereq').ensureBlender(null);
    exe = findBlender();
  }
  if (!exe) throw new Error('Blender n\'a pas pu être installé automatiquement (voir la console, scope prerequis).');
  if (!sollumzInstalled(exe)) throw new Error('Sollumz n\'a pas pu être réinstallé automatiquement (voir la console, scope prerequis).');
  const pst = require('../prereq').sollumzState(exe);
  if (!pst.pymateria) throw new Error('Le composant PyMateria de Sollumz (export .ydr / .ybn) attend l\'acceptation de sa licence Cfx.re : Paramètres → FiveM → « Accepter la licence PyMateria ». Claudette l\'installe ensuite toute seule.');
  const dir = pyDir();
  const cfgFile = path.join(conf.work || os.tmpdir(), `cfg-${Date.now()}.json`);
  fs.writeFileSync(cfgFile, JSON.stringify(conf, null, 2));
  blog.info(`Blender ${path.basename(script)} : ${conf.name || conf.ydr || ''}`);
  return new Promise((resolve, reject) => {
    const child = spawn(exe, ['-b', '--python', path.join(dir, script), '--', cfgFile], { windowsHide: true });
    let out = '';
    let res = null;
    const timer = setTimeout(() => { child.kill(); reject(new Error('Blender : délai dépassé (15 min).')); }, timeoutMs);
    const onAbort = () => { child.kill(); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); };
    signal?.addEventListener('abort', onAbort, { once: true });
    const feed = (d) => {
      out += d.toString();
      let i;
      while ((i = out.indexOf('\n')) >= 0) {
        const line = out.slice(0, i).trim();
        out = out.slice(i + 1);
        if (line.startsWith('RESULT ')) { try { res = JSON.parse(line.slice(7)); } catch { /* ignore */ } }
        else if (/^(SKP|TAILLE|ATTENTION|EXPORT|MODELE|COLLISION|DDS)\b/.test(line)) blog.info(line.slice(0, 220));
        else if (/Error|Traceback/.test(line)) blog.warn(line.slice(0, 220));
      }
    };
    child.stdout.on('data', feed);
    child.stderr.on('data', feed);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (res?.ok) return resolve(res);
      reject(new Error(res?.error || `Blender a échoué (code ${code}). Voir la console système (scope blender).`));
    });
  });
}

// ---------------------------------------------------------------------------
// Intégration dans la base
// ---------------------------------------------------------------------------
const safeName = (s, prefix) => {
  const n = String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  if (!n) throw new Error('Nom invalide');
  // un nom d\u00e9j\u00e0 pr\u00e9fix\u00e9 \u00ab zox_ \u00bb est gard\u00e9 tel quel (pas de zox_prop_zox_\u2026)
  return !prefix || n.startsWith(prefix) || n.startsWith('zox_') ? n : prefix + n;
};

async function writeText(ctx, file, content) {
  ctx.snap(file);
  await files.write(files.assertAllowed(file), content);
}

async function copyInto(ctx, src, dst) {
  ctx.snap(dst);
  await fsp.mkdir(path.dirname(dst), { recursive: true });
  await fsp.copyFile(src, dst);
}

/** Ajoute « ensure <res> » au server.cfg (après `after` si présent, sinon après le dernier ensure zox_). */
async function ensureInCfg(ctx, res, after) {
  const file = serverCfg();
  const txt = await fsp.readFile(file, 'utf8');
  if (new RegExp(`^\\s*ensure\\s+${res}\\b`, 'm').test(txt)) return false;
  const lines = txt.split(/\r?\n/);
  let idx = -1;
  if (after) idx = lines.findIndex((l) => new RegExp(`^\\s*ensure\\s+${after}\\b`).test(l));
  if (idx < 0) lines.forEach((l, i) => { if (/^\s*ensure\s+zox_/.test(l)) idx = i; });
  const line = `ensure ${res}   # ajouté par Claudette`;
  if (idx < 0) lines.push(line); else lines.splice(idx + 1, 0, line);
  await writeText(ctx, file, lines.join(txt.includes('\r\n') ? '\r\n' : '\n'));
  return true;
}

async function addDataFile(ctx, manifest, ytypRel) {
  const txt = await fsp.readFile(manifest, 'utf8');
  if (txt.includes(`'${ytypRel}'`)) return;
  await writeText(ctx, manifest, txt.replace(/\s*$/, '') + `\ndata_file 'DLC_ITYP_REQUEST' '${ytypRel}'   -- Claudette\n`);
}

async function ensurePropsResource(ctx) {
  const dir = path.join(zoxDir(), 'zox_props');
  const manifest = path.join(dir, 'fxmanifest.lua');
  if (!fs.existsSync(manifest)) {
    await writeText(ctx, manifest, [
      "fx_version 'cerulean'",
      "game 'gta5'",
      "lua54 'yes'",
      '',
      "name 'zox_props'",
      "author 'ZOX'",
      "description 'ZOX : props personnalises (generes par Claudette avec Blender + Sollumz)'",
      "version '1.0.0'",
      "this_is_a_map 'yes'",
      '',
      '-- les .ydr de stream/ sont streames automatiquement ; chaque .ytyp declare un modele (archetype)',
      ''
    ].join('\n'));
    await ensureInCfg(ctx, 'zox_props', 'zox_mapping');
  }
  return { dir, manifest };
}

// ---------------------------------------------------------------------------
// Emplacements des shells sous la map (désert est de Sandy Shores, ~100 m sous le sol, loin de l'eau)
// ---------------------------------------------------------------------------
const CUSTOM_CFG = () => path.join(zoxDir(), 'zox_shells', 'config_custom.lua');

/**
 * Emplacement libre sous la map. On lit les positions RÉELLEMENT occupées (tous les config*.lua de zox_shells) :
 * compter les blocs donnait deux fois la même place après une régénération (deux shells superposés).
 * Un shell régénéré garde sa place.
 */
async function nextUnderSlot(id) {
  const [ox, oy, oz] = cfg().underOrigin || [2600, 3300, -60];
  const dir = path.join(zoxDir(), 'zox_shells');
  const taken = [];
  let own = null;
  try {
    for (const f of (await fsp.readdir(dir)).filter((x) => /^config.*\.lua$/i.test(x))) {
      const txt = await fsp.readFile(path.join(dir, f), 'utf8');
      for (const m of txt.matchAll(/Config\.Shells\[['"]([\w-]+)['"]\][\s\S]*?coords\s*=\s*vec3\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)/g)) {
        const p = [Number(m[2]), Number(m[3]), Number(m[4])];
        if (id && m[1] === id) own = p; else taken.push(p);
      }
    }
  } catch { /* aucun */ }
  if (own && own[2] < 0 && !taken.some((t) => Math.hypot(t[0] - own[0], t[1] - own[1]) < 60 && Math.abs(t[2] - own[2]) < 30)) return own;
  for (let i = 0; i < 60; i++) {
    const p = [ox + (i % 6) * 80, oy + Math.floor(i / 6) * 80, oz];
    if (!taken.some((t) => Math.hypot(t[0] - p[0], t[1] - p[1]) < 60 && Math.abs(t[2] - p[2]) < 30)) return p;
  }
  throw new Error('plus d\'emplacement libre sous la map (change underOrigin dans les paramètres FiveM)');
}

const fmt = (n) => Number(n).toFixed(2);

async function registerShell(ctx, s) {
  const shells = path.join(zoxDir(), 'zox_shells');
  const manifest = path.join(shells, 'fxmanifest.lua');
  const file = CUSTOM_CFG();
  let txt = '';
  try { txt = await fsp.readFile(file, 'utf8'); } catch {
    txt = [
      '-- ============================================================================',
      '-- zox_shells : interieurs generes par Claudette (fonction Shell de l\'agent)',
      '-- Chaque bloc [zox-devstudio:<id>] est regenere par l\'app : modifie-le ici ou redemande-le a l\'agent.',
      '-- ============================================================================',
      ''
    ].join('\n');
  }
  const block = [
    `-- [zox-devstudio:${s.id}] ${s.label} (genere le ${new Date().toLocaleString('fr-FR')})`,
    `Config.Shells['${s.id}'] = {`,
    `    label = '${s.label.replace(/'/g, "\\'")}',`,
    `    model = '${s.model}',`,
    `    category = '${s.type}',`,
    '    near = true,   -- charge seulement a proximite / a l\'entree',
    `    coords = vec3(${fmt(s.world[0])}, ${fmt(s.world[1])}, ${fmt(s.world[2])}),   -- sous la map (collision .ybn figee ici)`,
    '    heading = 0.0,',
    `    size = vec3(${fmt(s.W)}, ${fmt(s.D)}, ${fmt(s.H)}),`,
    `    entry = vec4(${fmt(s.doorX)}, ${fmt(-s.D / 2 + 1.2)}, 0.05, 0.0),   -- arrivee : derriere la porte, face a la piece`,
    `    exit = { coords = vec3(${fmt(s.doorX)}, ${fmt(-s.D / 2 + 0.45)}, 0.0), radius = 1.2 },   -- porte de sortie (ALT ou E)`,
    // point d'entrée DANS LE MONDE seulement s'il a été demandé (sinon intérieur seul : /shell, logements)
    ...(s.entry ? [
      '    portal = {',
      `        label = '${s.label.replace(/'/g, "\\'")}',`,
      `        outside = vec4(${fmt(s.entry.x)}, ${fmt(s.entry.y)}, ${fmt(s.entry.z)}, ${fmt(s.entry.heading || 0)}),   -- entree dans le monde (ALT ou E -> TP)`,
      '        radius = 1.6,',
      s.blip ? '        blip = { sprite = 40, color = 3, scale = 0.7 },' : '        -- blip = { sprite = 40, color = 3, scale = 0.7 },',
      '    },'
    ] : ['    -- pas de point d\'entree exterieur : interieur seul (acces /shell ou logement)']),
    ...(s.doorsLua ? [
      `    doorModel = { ${shellplan.DOOR_MODELS.map((m) => `'${m}'`).join(', ')} },   -- vraies portes GTA (1re presente de ~1 m)`,
      // portes AUTOMATIQUES (figées, s'ouvrent à l'approche, synchronisées) : les portes physiques (realDoors)
      // ne tiennent pas sous la map (z < 0) — elles disparaissent
      ...(s.world && s.world[2] >= 0 && s.physicalDoors ? ['    realDoors = true,   -- portes physiques : on les pousse, elles battent et se referment'] : ['    -- portes automatiques : s\'ouvrent quand on approche, se referment apres le passage']),
      '    doors = {',
      s.doorsLua,
      '    },'
    ] : []),
    ...(s.propsLua ? [
      '    -- mobilier : props GTA natifs { {modele, secours...}, x, y, z (surface), heading (0 sud, 90 est, 180 nord, 270 ouest) }',
      '    -- retouche en jeu : /shelldeco puis ALT sur l\'objet',
      '    props = {',
      s.propsLua,
      '    },'
    ] : []),
    '}',
    `-- [/zox-devstudio:${s.id}]`
  ].join('\n');
  const re = new RegExp(`-- \\[zox-devstudio:${s.id}\\][\\s\\S]*?-- \\[/zox-devstudio:${s.id}\\]`);
  txt = re.test(txt) ? txt.replace(re, block) : txt.replace(/\s*$/, '\n\n') + block + '\n';
  await writeText(ctx, file, txt);

  let man = await fsp.readFile(manifest, 'utf8');
  if (!man.includes("'config_custom.lua'")) {
    man = man.replace(/(['"]config\.lua['"],?)/, "$1\n    'config_custom.lua',       -- shells generes par Claudette");
    await writeText(ctx, manifest, man);
  }
  await addDataFile(ctx, manifest, `stream/${s.model}.ytyp`);
}

/** Réponses données à l'import d'un véhicule (par fichier source) : reprises telles quelles au réimport. */
function vehicleMemo(source) {
  const file = path.join(app.getPath('userData'), 'vehicle-decisions.json');
  let key = String(source || '').toLowerCase();
  try { const st = fs.statSync(source); key = `${path.resolve(source).toLowerCase()}|${st.size}`; } catch { /* */ }
  const all = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
  return {
    get: () => all()[key] || null,
    set: (v) => {
      const a = all();
      a[key] = { ...v, at: Date.now() };
      // on garde les 200 derniers imports
      const keep = Object.entries(a).sort((x, y) => (y[1].at || 0) - (x[1].at || 0)).slice(0, 200);
      try { fs.writeFileSync(file, JSON.stringify(Object.fromEntries(keep))); } catch { /* */ }
    }
  };
}

// ---------------------------------------------------------------------------
// Prompts des 4 fonctions
// ---------------------------------------------------------------------------
/** Règles communes Shell / Mapping / Props : textures avancées, props existants d'abord, sous-sessions spécialisées. */
const COMMON_3D = [
  'TEXTURES AVANCÉES (jamais de couleurs unies fades) :',
  '- generate_texture {prompt (anglais, matière précise : "polished white marble with grey veins", "dark oak parquet herringbone"…), size: 1024} SANS path (l\'application range la texture elle-même) pour CHAQUE surface (sol, murs, plafond, plinthes, porte),',
  '  puis passe les PNG à fivem_create_shell via textures: {floor, wall, ceiling, base, door, accent} (chemins absolus). Vérifie le rendu avec analyze_image.',
  '- Enseignes / affiches / logos du serveur : generate_image (transparent: true si besoin) ; textures véhicules / props : generate_texture ou edit_image.',
  'MOBILIER ET DÉCOR — PRIORITÉ AUX PROPS EXISTANTS :',
  '  1) props DÉJÀ dans le serveur (resources/[zox]/zox_props/stream, autres dossiers stream : search_files glob "*.ydr") et props natifs GTA connus (prop_*, v_res_*, v_ilev_*, apa_mp_h_*) ;',
  '  2) modèles fournis par l\'utilisateur (.skp, .obj, .fbx, .glb… sur le Bureau, Téléchargements, dossier cité) → fivem_create_prop ;',
  '  3) objet introuvable et aucun fichier fourni : MODÉLISATION 3D PAR IA avec fivem_ai_prop {prompt en anglais précis, name, height} (texte → image → modèle 3D texturé → props, plusieurs minutes).',
  '- « Utilise les props dans l\'appartement / les .skp… » : confie le mobilier à une SOUS-SESSION spécialisée props : delegate {title: "Mobilier …", specialist: "props", task: liste précise des meubles, fichiers sources, dimensions, pièce, emplacements en coordonnées locales du shell}.',
  '  Les textures en lot peuvent aussi partir dans une sous-session specialist "images". Tu assembles ensuite le résultat (shell + props + config).',
  '- Ne SUPPRIME jamais ce qui a déjà été créé dans le serveur (shells, props, mappings précédents) : ajoute ou remplace seulement ce qui est demandé.',
  '- Montre le plan dans l\'Atelier (atelier op "diagram" ou "steps" : pièces, cloisons, mobilier) avant de lancer la construction quand le projet est gros.'
];
/** RÈGLES ABSOLUES de tous les intérieurs (shells, mappings, déco) — demandées par l'utilisateur. */
const INTERIOR_RULES = [
  'REGLES ABSOLUES INTERIEURS (toujours, sans exception) :',
  '1. PROPRE ET SPACIEUX : jamais de piece etriquee ; circulation >= 1 m entre les meubles ; rien ne se chevauche ni ne traverse un mur, une table ou un autre meuble.',
  '2. MOBILIER = PROPS GTA NATIFS (apa_mp_h_*, ex_prop_*, v_res_*, ba_prop_*…), JAMAIS de meubles en blocs modelises. Introuvable en natif : fivem_ai_prop (modelisation IA).',
  '3. VRAIES PORTES : chaque ouverture interieure recoit une vraie porte GTA battante (realDoors), jamais un trou vide.',
  '4. COLLISIONS PARTOUT : murs, sols, escaliers, garde-corps, meubles ; la camera ne doit jamais traverser un mur ni montrer le vide.',
  '5. HABITE, PAS VIDE : tapis sous les salons et tables, cadres / galerie aux murs, etageres garnies, plantes, lampes ; un mur d\'accent (bois, marbre) par piece de vie.',
  '6. LUMIERE : spots encastres + suspensions / lampes ; jamais un simple neon au milieu ; dessous de mezzanine eclaire.',
  '7. ESCALIERS realistes : marches epaisses sur limons acier, rampe acier ou verre ; jamais un bloc plein ni des marches en dents de scie.',
  '8. INTERIEUR SEUL par defaut : aucun point d\'entree / devanture dans la ville sauf demande explicite.',
  '9. VERIFIE avant de dire « fini » : recopie le CONTENU CONSTRUIT et la ligne NON CONSTRUIT de l\'outil, sans inventer ni promettre ce qui n\'existe pas.'
];

const PROMPTS = {
  scripts: [
    '## FONCTION FIVEM : SCRIPTS (ressources ZOX / ESX)',
    `Base : ${'{BASE}'} (ESX Legacy 1.16 + suite ZOX). Lis d'abord la doc (read_docs) et les ressources voisines (search_files) pour suivre les conventions.`,
    '- Utilise zox_lib (Zox.menu, Zox.notify, Zox.callback, Zox.progress, Zox.input, Zox.textui), zox_target (API ox_target), zox_core (HasPermission), zox_inventory.',
    '- Serveur : valide TOUJOURS source, distance, permission, montants, cooldown (Zox.rateLimit). Jamais confiance au client.',
    '- Optimisation : pas de boucle Wait(0) permanente, Zox.point pour les zones, events plutot que polling.',
    '- AVANT d\'ecrire un job / une entreprise : lis UNE ressource ZOX qui fait deja la meme chose (search_files) pour copier ses vraies API : par ex. zox_caissonbar (target, textes 3D, compte society, economie), zox_caissonos (metier + compte). N\'invente aucune table ni fonction.',
    '- Standards de la base, pour CHAQUE script : ALT (zox_target) au lieu de touches E, textes 3D zox_3dtext, menus Zox.menu, montants dans F9 (zox_economy), guide SETUP.md dans la ressource.',
    '- Pour une nouvelle ressource : UN appel fivem_create_resource {"name": "zox_xxx", "description": "ce que fait la ressource, en detail", "files": ["config.lua", "client/main.lua", "server/main.lua", ...]}',
    '  Donne seulement la LISTE des chemins : l\'application ecrit elle-meme le code de chaque fichier, le fxmanifest et l\'ajoute au server.cfg. Ne mets jamais de code dans l\'appel.',
    '- Pour modifier une ressource existante : read_file puis edit_file.',
    '- BASE DE DONNÉES 100 % AUTOMATIQUE : tout le SQL (tables, job + grades, compte société, items…) va dans sql/install.sql (ajoute-le à files).',
    '  L\'application ajoute server/_auto_sql.lua qui l\'exécute TOUT SEUL au premier lancement du script (et à chaque modification du .sql) :',
    '  le client n\'importe RIEN à la main. Ne dis jamais « importe le fichier SQL ». Requêtes ré-exécutables obligatoires : CREATE TABLE IF NOT EXISTS,',
    '  INSERT IGNORE (jobs, addon_account, items…), job_grades via INSERT … SELECT … WHERE NOT EXISTS (pas de doublons), ALTER TABLE … ADD COLUMN IF NOT EXISTS.',
    '- Si l\'utilisateur parle d\'un script existant (« le telephone », « le garage »…) : trouve-le dans la LISTE DES RESSOURCES ci-dessous, puis list_dir / read_file AVANT de repondre. Ne dis jamais « je le vois » sans l\'avoir lu.',
    '- APPLI TELEPHONE (zox_phone) : cree une NOUVELLE ressource (ex. zox_taxiapp) avec fivem_create_resource, files ["config.lua", "client/main.lua", "server/main.lua", "web/app.html", "web/app.css", "web/app.js"]. Fonctionnement attendu :',
    '  fxmanifest.lua (ui_page non requis ; files { \'web/app.html\', \'web/app.css\', \'web/app.js\' } ; dependency \'zox_phone\'),',
    '  client/main.lua : AddEventHandler(\'onClientResourceStart\') → exports.zox_phone:AddApp({ id = \'taxi\', label = \'Taxi\', icon = \'fa-taxi\', color = \'#f5c518\', ui = \'nui://zox_taxiapp/web/app.html\', resource = GetCurrentResourceName() }),',
    '  web/app.html + app.css + app.js : page plein ecran (iframe dans le telephone, style iOS sombre). Communication : window.parent.postMessage({ zoxPhone: \'ready\' }, \'*\') puis reception { zoxPhone: \'context\', number, theme, accent } ;',
    '  banniere : postMessage({ zoxPhone: \'notify\', title, body }) ; fermer : postMessage({ zoxPhone: \'close\' }) ; messages du client Lua via exports.zox_phone:SendAppMessage(id, data) → { zoxPhone: \'message\', data } ;',
    '  appels au client Lua : fetch(\'https://zox_taxiapp/<callback>\', { method: \'POST\', body: JSON.stringify(data) }) + RegisterNUICallback cote client ; server/main.lua pour la logique (job, paiement valide cote serveur).',
    '  Suivi en direct (ilot dynamique) : exports.zox_phone:SetLiveActivity(id, { icon, color, title, text, eta, progress, steps, step }).'
  ],
  props: [
    '## FONCTION FIVEM : PROPS',
    'Tu transformes un modele 3D (.skp SketchUp, .obj, .fbx, .stl, .glb/.gltf, .ply, .dae, .blend) en props FiveM streame.',
    '- UN appel fivem_create_prop {source, name}. N\'ENVOIE PAS scale au premier essai (les .skp sont deja convertis en metres).',
    '- Le props est ajoute a la ressource zox_props (creee si besoin) et au server.cfg.',
    '- La taille est corrigee automatiquement pour les objets courants (table, chaise, porte...). Si l\'utilisateur donne une taille ("1 m de haut", "2 m de large"), passe height ou size en metres.',
    '- Seulement si la taille rapportee est absurde (plus de 60 m), refais l\'appel avec height (hauteur realiste en metres).',
    '- Ensuite explique : nom du modele a chercher dans l\'editeur zox_mapping (F9 > Mapping), et qu\'il faut redemarrer le serveur.',
    '- Si fivem_create_prop a reussi, ne parle PAS de diagnostic : le props est bon.',
    '- Si l\'UTILISATEUR signale qu\'un props N\'APPARAIT PAS en jeu (invisible, seulement la boite de selection) : appelle fivem_check_prop {name} (nom exact du modele),',
    '  explique les PROBLÈMES TROUVÉS, puis corrige en regenerant le props avec fivem_create_prop (meme source et meme nom, sans scale).',
    '- Textures absentes ou fades sur le modèle : generate_texture pour la matière, ou edit_image sur la texture existante.',
    '- Meubler une pièce : cherche D\'ABORD les props existants (zox_props/stream, props GTA natifs) avant d\'en créer.',
    '- AUCUN fichier 3D fourni (« crée-moi un props de … », « modélise … ») : fivem_ai_prop {prompt, name, height?} — l\'IA génère le modèle 3D elle-même',
    '  (prompt EN ANGLAIS, un seul objet, matière + couleur + style : "modern walnut wood desk with black metal legs"). Pas de scale. Long (plusieurs minutes) : préviens l\'utilisateur.',
    '  Objet tourné du mauvais côté : refais avec turn (-90, 0 ou 180). Manque de détails : quality "qualite".'
  ],
  mapping: [
    '## FONCTION FIVEM : MAPPING (ouvrir un batiment GTA et creer son interieur)',
    'Methode :',
    '1. Demande a l\'utilisateur le batiment (adresse / coordonnees / nom du ymap ou de l\'IPL) s\'il ne l\'a pas donne.',
    '2. Les fichiers du batiment doivent etre extraits avec CodeWalker (RPF Explorer > clic droit > Extract) dans un dossier : le .ydr du modele,',
    '   les .ybn de collision (nom_0.ybn, hi@nom_0.ybn, ma@nom_0.ybn) et la position de l\'entite (dans le .ymap, champ position). Verifie avec list_dir.',
    '3. AVANT d\'ouvrir : fivem_probe_building {source_dir, ydr, entity, facade: \"ouest\"|\"est\"|\"nord\"|\"sud\", at:[x,y,z] (pres de la future porte, z = niveau du sol)} :',
    '   l\'outil trouve le mur exterieur de cette facade et renvoie une OUVERTURE PRETE {min, max} : passe-la telle quelle a fivem_open_building (ne recalcule rien, ne choisis pas l\'axe toi-meme).',
    '   (les limites du modele ne sont PAS les murs : une facade peut etre plusieurs metres a l\'interieur). Place ensuite le rectangle a travers le mur trouve.',
    '   fivem_open_building {source_dir, ydr, ybns, entity, openings} : chaque ouverture = rectangle en coordonnees MONDE {min:[x,y,z], max:[x,y,z]}',
    '   Si l\'outil repond « 0 face retiree », l\'ouverture est mal placee : sonde a nouveau et corrige, ne dis JAMAIS que c\'est fait.',
    '   (porte standard : 1.2 m de large, 2.3 m de haut, epaisseur du mur + 0.5 m).',
    '4. Pour l\'interieur derriere l\'ouverture : fivem_create_shell avec placement "world" et coords juste derriere la porte (entree a pied, sans TP).',
    ...INTERIOR_RULES,
    ...COMMON_3D
  ],
  '3d': [
    '## FONCTION : MODÉLISATION 3D PAR IA (texte → 3D, image → 3D)',
    '- PLAN COTÉ, dessin technique, vue de face/côté avec des dimensions, schéma de meuble ou de caisson : n\'utilise PAS generate_3d (l\'IA d\'image ne lit pas les cotes). Lis les cotes (convertis en mètres), puis blender_model {name, script} avec un script bpy précis (panneaux à leur épaisseur, découpes par Boolean, chanfreins), regarde l\'aperçu avec analyze_image et corrige jusqu\'à ce qu\'il corresponde au plan. Cote illisible : prends une valeur plausible et dis-le.',
    '- L\'utilisateur décrit un objet (texte) ou joint une PHOTO / un rendu d\'objet : fais UN appel generate_3d, puis réponds (chemin du .glb, nombre de faces, texturé ou non).',
    '- Ne décris JAMAIS un fichier, un nombre de faces ou une texture que tu n\'as pas reçus dans un <tool_result> : si l\'outil n\'a pas tourné, il n\'y a pas de résultat.',
    '  * texte : generate_3d {prompt} — traduis la demande en ANGLAIS précis (type d\'objet, forme, matières, couleurs, style, époque). Un seul objet, jamais une scène.',
    '  * image jointe ou chemin d\'image : generate_3d {image: "chemin"} — l\'objet principal de l\'image est détouré puis modélisé. Ajoute prompt seulement si l\'utilisateur précise quelque chose.',
    '  * « qualité max / très détaillé » : quality "qualite" (plus lent). Sinon laisse par défaut.',
    '- Le .glb est enregistré dans Documents/Claudette/3d (sauf path donné). Il s\'ouvre dans Blender ou la Visionneuse 3D de Windows.',
    '- Si l\'utilisateur veut ensuite le mettre en jeu : fivem_create_prop {source: le .glb, name: "zox_prop_xxx", height}.',
    '- Ne génère PAS d\'image seule (generate_image) quand on te demande de la 3D : generate_3d s\'occupe de l\'image de référence.'
  ],
  vehicules: [
    '## FONCTION FIVEM : VEHICULES (import de vehicules : add-on, DLC solo, remplacement)',
    'Tu importes des vehicules dans la ressource zox_vehicules. TOUT est fait par l\'application, y compris pour un DLC solo (dlc.rpf) : conversion automatique en ressource FiveM.',
    '1. fivem_vehicle_analyze {source} sur l\'archive / le dossier / le dlc.rpf donne par l\'utilisateur (piece jointe ou chemin, ex. Telechargements).',
    '2. Enchaine directement :',
    '   - Ne pose PAS les questions toi-meme : l\'application les pose a l\'utilisateur avec des boutons pendant l\'import (remplacement → add-on ? retirer les vraies marques ?).',
    '3. fivem_vehicle_import {source, names?: {"ancien": "nouveau"}, remove_brands?: bool, as_replace?: bool}.',
    '4. Resume en 3-4 lignes : noms de spawn, redemarrer le serveur (ou ensure zox_vehicules), et l\'ajouter a la concession (F9 > Concessions).',
    'Un vehicule importe ne spawn pas / « liste les vehicules » : fivem_vehicle_check {} (diagnostic + reparation + noms de spawn). Ne cree JAMAIS une ressource zox_vehicules toi-meme (fivem_create_resource) : elle existe deja.',
    'Retirer les marques reelles (logos, pneus, compteurs, etriers… : risque de ban) d\'un vehicule deja installe ou de tous : fivem_vehicle_debadge {vehicle?: "nom" | "tous", appliquer?: false pour analyser seulement}. Signale ensuite les RISQUES restants (noms affiches / de spawn reels, fichiers chiffres, textures d\'autres jeux) sans les regler toi-meme.',
    'Ne dis jamais a l\'utilisateur d\'utiliser OpenIV / CodeWalker : l\'application lit elle-meme les .rpf.'
  ],
  shell: [
    '## FONCTION FIVEM : SHELL (interieur sur mesure sous la map, acces par TP)',
    'Types : garage, maison, appartement, labo, bureau, entrepot (ou custom avec colors).',
    '- UN appel fivem_create_shell {id, label, type, width, depth, height, program}.',
    '  program = la description COMPLETE des pieces et equipements demandes (copie la demande : cuisine, ilot, chambres, salle de bain, mezzanine, baies, poutres...).',
    '  L\'APPLICATION construit TOUT ELLE-MEME a partir de la demande : cloisons et portes, mezzanine + escalier + garde-corps verre, baies vitrees, poutres,',
    '  cuisine / ilot / douche / baignoire fixes, et TOUT le mobilier en props GTA natifs (canapes, lits, tables, chaises, lampes, plantes) avec collisions.',
    '  N\'envoie PAS partitions pour une maison / un appartement decrit (le plan automatique les calcule). Pas de textures en couleurs unies inventees.',
    '  Ensuite : recopie a l\'utilisateur la liste CONTENU CONSTRUIT et la ligne NON CONSTRUIT telles que l\'outil les donne, sans rien ajouter.',
    '  Shell VIDE explicitement demande : layout "vide". Le mobilier etant deja pose, ne lance PAS de sous-session mobilier / props apres le shell.',
    '  Objet tres particulier demande qui n\'existe pas en props natif (ex. « statue de lion en or », « bar en forme de vague ») : fivem_ai_prop pour le modeliser par IA, puis indique son nom (a poser avec /shelldeco).',
    '  INTERIEUR SEUL PAR DEFAUT : PAS d\'entry, ne demande AUCUNE coordonnee (acces /shell ou logement). entry {x,y,z,heading} UNIQUEMENT si l\'utilisateur',
    '  demande explicitement un point d\'entree exterieur / une devanture dans la ville.',
    '  Repere du shell : origine au centre du sol, porte d\'entree sur le mur sud (y = -depth/2), +Y = fond.',
    '- Dimensions conseillees (SPACIEUX) : appartement 14x11, maison 18x14, maison avec mezzanine 22x16, loft 20x14, garage 4 places 14x12x3.6, labo 14x10x3.4, bureau 14x11.',
    '- Le shell est pose sous la map (collision figee), ajoute a zox_shells (config_custom.lua). Il faut redemarrer le serveur.',
    ...INTERIOR_RULES,
    ...COMMON_3D
  ]
};

function prompt(mode) {
  if (!PROMPTS[mode]) return '';
  return [
    PROMPTS[mode].join('\n').replace('{BASE}', base()),
    'Avant toute modification, annonce en une ligne « Attention : je vais modifier … (sauvegarde automatique) ».',
    `Ressources ZOX : ${zoxDir()} · server.cfg : ${serverCfg()}`,
    mode === 'scripts' ? resourceIndex() : ''
  ].filter(Boolean).join('\n');
}

/**
 * Inventaire des ressources (dossiers + lignes « ensure » du server.cfg), calculé EN ARRIÈRE-PLAN
 * avec garde-fou réseau : le prompt utilise la dernière version connue et ne bloque jamais sur P:\.
 */
let inv = { at: 0, text: '', names: new Set(), busy: false };
async function refreshInventory() {
  if (inv.busy) return;
  inv.busy = true;
  try {
    const netfs = require('../netfs');
    const dirs = new Map();
    const scan = async (dir, depth) => {
      for (const e of await netfs.readDir(dir)) {
        if (!e.isDirectory()) continue;
        const full = path.join(dir, e.name);
        if (e.name.startsWith('[') && depth < 3) await scan(full, depth + 1);
        else if (!dirs.has(e.name)) dirs.set(e.name, full);
      }
    };
    await scan(path.join(base(), 'resources'), 0);
    const cfgText = await netfs.readText(serverCfg());
    const lines = String(cfgText || '').split(/\r?\n/)
      .map((l) => l.match(/^\s*ensure\s+(\S+)\s*(?:#\s*(.*))?$/)).filter(Boolean)
      .map(([, name, comment]) => {
        const dir = dirs.get(name) || (name.startsWith('[') ? path.join(base(), 'resources', name) : '');
        return `- ${name}${comment ? ` : ${comment.slice(0, 90)}` : ''}${dir ? ` → ${dir.replace(/\\/g, '/')}` : ''}`;
      });
    inv = {
      at: Date.now(), busy: false,
      names: new Set([...dirs.keys()].map((n) => n.toLowerCase())),
      text: lines.length ? `LISTE DES RESSOURCES DU SERVEUR (server.cfg) :\n${lines.join('\n')}` : (dirs.size || cfgText !== null ? '' : 'Base FiveM injoignable pour le moment (lecteur réseau) : dis-le à l\'utilisateur si la tâche en dépend.')
    };
  } catch {
    inv.busy = false;
  }
}
function resourceIndex() {
  if (Date.now() - inv.at > 60_000) refreshInventory();
  return inv.text;
}
// ---------------------------------------------------------------------------
// Création de ressource : chaque fichier est écrit séparément par le modèle
// ---------------------------------------------------------------------------
const isPhoneApp = (t) => /t[ée]l[ée]phone|phone|appli|application|\bapp\b/i.test(t);

/** files peut être un objet {chemin: contenu}, une liste de chemins, ou absent (plan par défaut). */
function normalizeFiles(a) {
  let f = a.files;
  if (typeof f === 'string') f = f.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
  if (Array.isArray(f)) f = Object.fromEntries(f.filter((x) => typeof x === 'string').map((x) => [x.replace(/^\.?\//, ''), '']));
  if (!f || typeof f !== 'object' || !Object.keys(f).length) {
    const phone = isPhoneApp(`${a.description || ''} ${a.name}`);
    const db = /\b(job|m[ée]tier|soci[ée]t[ée]|entreprise|table|base de donn[ée]es|sql|sauvegard|stock|inventaire|boutique|garage|achat|propri[ée]t|banque|facture|casier|historique|mission)\w*/i.test(`${a.description || ''} ${a.name}`);
    f = Object.fromEntries(['fxmanifest.lua', 'config.lua', 'client/main.lua', 'server/main.lua',
      ...(db ? ['sql/install.sql'] : []),
      ...(phone ? ['web/app.html', 'web/app.css', 'web/app.js'] : [])].map((x) => [x, '']));
  }
  if (!('fxmanifest.lua' in f)) f = { 'fxmanifest.lua': '', ...f };
  return f;
}

/** Vrai contenu de fichier (pas vide, pas le nom du fichier, pas un « ... » de remplissage). */
function realContent(rel, c) {
  if (typeof c !== 'string') return false;
  const t = c.trim();
  if (t.length < 40) return false;
  if (t === rel || t === path.basename(rel)) return false;
  if (/^(\.\.\.|…|todo|code ici|contenu)/i.test(t)) return false;
  return true;
}

const LANG = { lua: 'lua', js: 'javascript', html: 'html', css: 'css', json: 'json', sql: 'sql', md: 'markdown' };
// le .sql n'est jamais déclaré dans le manifest (lu côté serveur par _auto_sql.lua)

/** Faits d'API de la base (évite les fonctions inventées par le modèle). */
const API_FACTS = [
  'REGLES LUA (FiveM, Lua 5.4) :',
  '- AUCUNE syntaxe JavaScript en Lua : pas de fetch, =>, .then, JSON.stringify, const, let, {} pour les blocs. Utilise json.encode / json.decode.',
  '- config.lua est charge par shared_scripts : Config est GLOBAL. Jamais de require(\'config\').',
  '- Une table globale de la ressource (ex. Taxi) doit etre CREEE avant usage : « Taxi = Taxi or {} » en haut de chaque fichier qui ecrit function Taxi.xxx().',
  '- ESX, Zox, Eco sont des GLOBALES (shared_scripts @es_extended/imports.lua, @zox_lib/import.lua, @zox_economy/import.lua) : jamais exports.zox_core:getESX(), exports.zox_economy:getEco(), exports.zox_lib:Zox().',
  '- ESX (global via @es_extended/imports.lua) cote serveur : local xPlayer = ESX.GetPlayerFromId(source) ; xPlayer.getMoney() ; xPlayer.removeMoney(n) ; xPlayer.addMoney(n) ;',
  '  xPlayer.getAccount(\'bank\').money ; xPlayer.removeAccountMoney(\'bank\', n) ; xPlayer.getJob().name ; xPlayer.getName() ; ESX.GetExtendedPlayers(\'job\', \'taxi\').',
  '- Zox (global via @zox_lib/import.lua) : client Zox.notify(\'Titre\', \'Message\', \'success\', 4000) ; serveur Zox.notify(src, { title = \'Titre\', message = \'Texte\', type = \'success\' }) ;',
  '  Zox.callback.register(\'nom\', function(source, ...) return valeur end) cote serveur ; local r = Zox.callback.await(\'nom\', ...) cote client.',
  '- Events : RegisterNetEvent(\'res:event\', function(...) end) ; TriggerServerEvent(\'res:event\', ...) ; TriggerClientEvent(\'res:event\', src, ...). Cote serveur, verifie TOUJOURS source, montants, distance.',
  '- NUI : RegisterNUICallback(\'nom\', function(data, cb) ... cb({ ok = true }) end) cote client ; en JS : fetch(\'https://<ressource>/nom\', { method: \'POST\', body: JSON.stringify(data) }).then(r => r.json()).',
  '- Positions : GetEntityCoords(PlayerPedId()) ; SetNewWaypoint(x, y) ; blips AddBlipForCoord ; vector3(x, y, z).',
  'REGLES SQL (sql/install.sql, MariaDB, execute AUTOMATIQUEMENT au premier lancement par server/_auto_sql.lua) : pas de CREATE TABLE dans le Lua ;',
  '  requetes re-executables : CREATE TABLE IF NOT EXISTS ; INSERT IGNORE INTO jobs (name, label, whitelisted) VALUES (...) ; INSERT IGNORE INTO addon_account (name, label, shared) ;',
  '  INSERT INTO job_grades (job_name, grade, name, label, salary, skin_male, skin_female) SELECT \'taxi\', 0, \'recrue\', \'Recrue\', 200, \'{}\', \'{}\' FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM job_grades WHERE job_name = \'taxi\' AND grade = 0) ;',
  '  ALTER TABLE x ADD COLUMN IF NOT EXISTS ... ; chaque requete se termine par « ; ». Cote Lua, les requetes utilisent MySQL.query.await / MySQL.insert.await avec des « ? ».',
  'FAITS VERIFIES DE LA BASE ZOX (lus dans son code ; N\'INVENTE AUCUNE autre table ni fonction) :',
  '- ARGENT D\'UNE ENTREPRISE : il n\'existe PAS de table esx_society ni de ESX.GetSocietyAccount. Le compte = esx_addonaccount « society_<job> » :',
  '  creation : INSERT IGNORE INTO addon_account (name, label, shared) VALUES (\'society_taxi\', \'Taxi\', 1) + INSERT INTO addon_account_data (account_name, money, owner) VALUES (\'society_taxi\', 0, NULL) si absent ;',
  '  utilisation serveur : local acc ; TriggerEvent(\'esx_addonaccount:getSharedAccount\', \'society_taxi\', function(a) acc = a end) ; acc.money ; acc.addMoney(n) ; acc.removeMoney(n).',
  '- METIER : tables jobs (name, label, whitelisted) et job_grades (job_name, grade, name, label, salary, skin_male, skin_female) ; apres insertion : if ESX.RefreshJobs then ESX.RefreshJobs() end ; xPlayer.setJob(\'taxi\', grade) ; xPlayer.job.name / xPlayer.job.grade.',
  '- ECONOMIE F9 (OBLIGATOIRE pour tout montant) : shared_scripts { \'@es_extended/imports.lua\', \'@zox_lib/import.lua\', \'@zox_economy/import.lua\', \'config.lua\' } ;',
  '  serveur : Eco.Register({ [\'taxi.fare.base\'] = { 35, \'Prise en charge\', cat = \'reward\', group = \'Taxi\' }, [\'taxi.driver_pct\'] = { 60, \'Part chauffeur\', cat = \'reward\', group = \'Taxi\', unit = \'pct\', fixed = true } }) ;',
  '  lecture AU MOMENT DU PAIEMENT : Eco.Reward(cle, defaut) / Eco.Price / Eco.Fee / Eco.Pct(cle, montant, defaut) ; client (affichage) : Eco.Get(cle, defaut). Jamais de prix en dur dans config.lua.',
  '- INTERACTIONS = ALT (zox_target, API ox_target) : exports.zox_target:addSphereZone({ coords = vec3(...), radius = 1.5, options = { { name = \'x\', icon = \'fa-solid fa-taxi\', label = \'...\', groups = \'taxi\', distance = 2.0, canInteract = function() return true end, onSelect = function() end } } }) ;',
  '  sur une entite : exports.zox_target:addEntity(netId, options) / addLocalEntity(ped, options). Pas de marker + touche E.',
  '- TEXTE 3D : exports.zox_3dtext:Create(\'id\', { coords = vec3(...), title = \'...\', text = \'...\', icon = \'fa-solid fa-...\', color = \'#f5c518\', style = \'modern\', distance = 6.0, scale = 0.75, key = \'ALT\', keyLabel = \'Ouvrir\' }) ; Remove(\'id\').',
  '- MENUS : Zox.menu.register(\'id\', { title = \'...\', subtitle = \'...\', position = \'top-left\' }, { { id = \'a\', label = \'...\', icon = \'fa-...\', description = \'...\', rightLabel = \'...\', onSelect = function(item, value) end } }) puis Zox.menu.open(\'id\') ;',
  '  types d\'items : button (defaut), info, separator, list (values = {...}), checkbox, slider, input. Saisie : local v = Zox.prompt(\'Titre\', \'Libelle\', defaut, { type = \'number\' }) ; Zox.confirm(titre, message) renvoie true/false.',
  '- Zox.closestPlayer(coords, rayon) renvoie l\'ID SERVEUR du joueur le plus proche (ou nil). Zox.rateLimit(src, cle, max, intervalle_EN_MS) renvoie true si autorise.',
  '- VEHICULE DE SERVICE (serveur, OneSync) : local veh = CreateVehicleServerSetter(joaat(model), \'automobile\', x, y, z, h) ; exports.zox_keys:GiveTemp(src, plaque) (cles) ; exports.zox_fuel:SetFuel(veh, 100) ;',
  '  renvoyer NetworkGetNetworkIdFromEntity(veh) au client (NetToVeh). Marquer : Entity(veh).state:set(\'monjob\', true, true).',
  '- PNJ d\'une mission : cree COTE CLIENT (CreatePed(4, model, x, y, z, h, false, true)) ; le SERVEUR valide la mission (position du joueur avec GetEntityCoords(GetPlayerPed(src)), temps minimum, anti-spam) et paie.',
  '- Blip personnalise : exports.zox_customblips:Apply(blip, \'cle\') dans un pcall. Logs staff : Zox.log(\'canal\', \'Titre\', \'description\').',
  'REGLES WEB : HTML qui charge app.css et app.js ; JS sans framework ; theme sombre soigne (fond #0b0b0f, cartes #17171c, accent couleur de l\'appli), police system-ui, plein ecran 100%.'
].join('\n');

/** Vérifie la syntaxe d'un fichier généré ; renvoie un message d'erreur ou null. */
function checkFile(rel, code) {
  const ext = path.extname(rel).toLowerCase();
  if (ext === '.lua') {
    const js = code.match(/=>|\.then\s*\(|\bfetch\s*\(|JSON\.stringify|^\s*(const|let)\s|\brequire\s*\(\s*['"]config['"]\s*\)|console\.log/m);
    if (js) return `syntaxe JavaScript dans un fichier Lua (« ${js[0].trim()} »). En Lua : json.encode, function(...) end, local, Config global.`;
    try {
      // extensions CfxLua tolérées par FiveM : `hash`, a += b
      const src = code.replace(/`[^`\n]*`/g, '0').replace(/([\w.\][]+)\s*([+\-*/])=(?!=)/g, '$1 = $1 $2');
      require('luaparse').parse(src, { luaVersion: '5.3', comments: false });
    } catch (e) {
      return `erreur de syntaxe Lua : ${e.message}`;
    }
  } else if (ext === '.js') {
    try { new (require('vm').Script)(code, { filename: rel }); } catch (e) { return `erreur de syntaxe JavaScript : ${e.message}`; }
  } else if (ext === '.html') {
    if (!/<html|<body|<div/i.test(code)) return 'HTML incomplet';
  }
  return null;
}

/**
 * Extrait d'une ressource ZOX qui marche déjà (même rôle de fichier) : le modèle copie ses vraies API au lieu d'en inventer.
 * Ordre : jobs complets connus de la base, puis toute ressource zox_* ayant ce fichier.
 */
function referenceFor(name, rel) {
  if (!/\.lua$/i.test(rel)) return null;
  const side = /server/i.test(rel) ? 'server' : /client/i.test(rel) ? 'client' : /config/i.test(rel) ? 'config' : null;
  if (!side) return null;
  let dirs = [];
  try { dirs = fs.readdirSync(zoxDir()).filter((d) => d !== name && /^zox_/i.test(d)); } catch { return null; }
  const prefer = ['zox_taxi', 'zox_caissonbar', 'zox_caissonos'];
  dirs.sort((x, y) => (prefer.indexOf(x) + 1 || 99) - (prefer.indexOf(y) + 1 || 99));
  for (const d of dirs) {
    const cands = side === 'config' ? ['config.lua'] : [rel, `${side}/main.lua`, `${side}.lua`, `${side}/${side}.lua`];
    for (const c of cands) {
      try {
        const code = fs.readFileSync(path.join(zoxDir(), d, c), 'utf8');
        // une vraie ressource de métier (économie F9, interactions ALT…), pas un utilitaire
        if (side !== 'config' && !/Eco\.|zox_target|getSharedAccount|Zox\.menu/.test(code)) continue;
        return { from: `${d}/${c}`, code: code.length > 4500 ? code.slice(0, 4500) + '\n-- […]' : code };
      } catch { /* fichier absent */ }
    }
  }
  return null;
}

async function generateFile(ctx, a, rel, plan, written) {
  const ext = path.extname(rel).slice(1).toLowerCase();
  const lang = LANG[ext] || '';
  const phone = isPhoneApp(`${a.description || ''} ${ctx.request || ''}`);
  const system = [
    'Tu es un développeur FiveM expert (ESX Legacy 1.16 + suite ZOX). Tu écris UN SEUL fichier, COMPLET et fonctionnel, sans placeholder, sans « ... », sans TODO.',
    `Réponds UNIQUEMENT avec le contenu du fichier dans un seul bloc \`\`\`${lang}. Aucune explication avant ou après.`,
    'Commentaires dans le code en français. Interface en français. Style moderne, sombre, soigné (inspiré iOS) pour les fichiers web.',
    API_FACTS,
    PROMPTS.scripts.slice(0, 5).join('\n').replace('{BASE}', base())
  ].join('\n');
  const done = Object.entries(written).filter(([, c]) => c).map(([r, c]) => `--- ${r} ---\n${c.length > 2500 ? c.slice(0, 2500) + '\n[…]' : c}`).join('\n\n');
  const ref = referenceFor(a.name, rel);
  const prompt = [
    `Ressource FiveM : ${a.name} (dossier resources/[zox]/${a.name}).`,
    `Demande de l'utilisateur : ${(a.description || '').trim() || '(voir ci-dessous)'}`,
    ctx.request ? `Message d'origine : ${ctx.request.split('\n\n### ')[0].slice(0, 1200)}` : '',
    `Fichiers de la ressource : ${plan.join(', ')}.`,
    phone ? `C'est une APPLI DU TELEPHONE zox_phone : client/main.lua l'enregistre avec exports.zox_phone:AddApp({ id = '${a.name.replace(/^zox_/, '').replace(/app$/, '') || 'app'}', label = '…', icon = 'fa-…', color = '#…', ui = 'nui://${a.name}/web/app.html', resource = GetCurrentResourceName() }) ; web/app.* est la page affichée dans l'iframe du téléphone (postMessage zoxPhone ready/notify/close) ; les appels au Lua passent par fetch('https://${a.name}/<nom>', { method: 'POST', body: JSON.stringify(data) }) + RegisterNUICallback. Logique (argent, job, courses) validée côté serveur.` : '',
    ref ? `EXEMPLE RÉEL qui FONCTIONNE dans cette base (${ref.from}) : reprends EXACTEMENT ses appels d'API (ESX, Zox, Eco, zox_target, zox_3dtext, compte société, MySQL), pas son métier :\n\`\`\`${lang}\n${ref.code}\n\`\`\`` : '',
    done ? `Fichiers déjà écrits (reste cohérent avec eux : mêmes noms d'events, de callbacks, d'ids HTML) :\n${done}` : '',
    `Écris maintenant le fichier ${rel} en entier.`
  ].filter(Boolean).join('\n\n');
  let code = '';
  let best = '';
  let problem = '';
  for (let attempt = 0; attempt < 4; attempt++) {
    const p = problem
      ? `${prompt}\n\nTa version précédente de ${rel} est REFUSÉE : ${problem}\nVersion refusée :\n\`\`\`${lang}\n${code.slice(0, 3500)}\n\`\`\`\nRéécris ${rel} en entier, corrigé.`
      : prompt;
    const out = await ctx.generate(system, p, ctx.signal);
    const blocks = [...out.matchAll(/```[\w-]*\s*\n([\s\S]*?)```/g)].map((m) => m[1]);
    code = (blocks.sort((x, y) => y.length - x.length)[0] ?? out.replace(/^```[\w-]*\s*\n?/, '').replace(/```\s*$/, '')).trim() + '\n';
    if (!realContent(rel, code)) { problem = 'fichier vide ou incomplet'; continue; }
    problem = checkFile(rel, code) || '';
    if (!problem) {
      // vérificateur complet (SQL dans le Lua, encodage, HTML/CSS/JSON…)
      code = require('../checker').fixMojibake(code);
      // chemin réel dans la ressource : les vérifications entre fichiers (tables, events, exports) voient les fichiers déjà écrits
      const errs = (await require('../checker').checkText(path.join(zoxDir(), a.name, rel), code)).filter((i) => i.level === 'error' && !/introuvable/.test(i.msg));
      if (errs.length) problem = errs.slice(0, 5).map((i) => `ligne ${i.line} : ${i.msg}`).join(' ; ');
    }
    if (!problem) return code;
    log.warn(`${rel} refusé (essai ${attempt + 1}) : ${problem}`);
    ctx.emit({ type: 'stage', stage: 'gen', label: `Correction de ${rel} (${problem.slice(0, 60)})` });
    best = code;
  }
  throw new Error(`Impossible d'écrire ${rel} sans erreur après 4 essais : ${problem}${best ? '' : ''}`);
}

/** Noms des ressources existantes (inventaire en arrière-plan, jamais bloquant). */
function existingResources() {
  if (Date.now() - inv.at > 60_000) refreshInventory();
  return inv.names;
}
/**
 * Le modèle a COLLÉ le code d'une nouvelle ressource dans sa réponse au lieu d'appeler l'outil :
 * on récupère le nom et la liste des fichiers pour créer la ressource quand même (code réécrit fichier par fichier).
 */
function salvageResource(text, request, started) {
  const t = String(text || '');
  const req = String(request || '').split('\n\n### ')[0];
  // seulement pour une demande de CRÉATION (pas pour corriger / modifier un script existant)
  if (!/(cr[ée]+r?|cr[ée]e|nouve|fais|faire|d[ée]velopp|g[ée]n[ée]r|construi|ajoute une? (appli|ressource|script|job))/i.test(req)) return null;
  if (/(corrige|modifie|r[ée]pare|bug|erreur|change)\b/i.test(req) && !/(cr[ée]e|nouve)/i.test(req)) return null;
  const blocks = [...t.matchAll(/```([\w-]*)\s*\n([\s\S]*?)```/g)];
  if (!blocks.length) return null;
  const files = {};
  const FILE_RE = /((?:[\w-]+\/)*[\w-]+\.(?:lua|js|html|css|json|sql))\b/g;
  for (const b of blocks) {
    const before = t.slice(Math.max(0, b.index - 260), b.index);
    const names = [...before.matchAll(FILE_RE)].map((m) => m[1]);
    // bloc JSON du type {"name": "...", "files": {...}} : on prend ses fichiers
    if (/^json$/i.test(b[1]) || /^\s*\{/.test(b[2])) {
      try {
        const j = JSON.parse(b[2]);
        const f = j.args?.files || j.files;
        if (f && typeof f === 'object') for (const k of Array.isArray(f) ? f : Object.keys(f)) if (typeof k === 'string') files[k] = '';
        continue;
      } catch { /* pas du JSON valide : traité comme du code */ }
    }
    const rel = names.pop();
    if (rel && !/^json$/i.test(b[1])) files[rel] = b[2].split('\n').length > 25 ? b[2] : '';
  }
  const all = `${t}\n${request || ''}`;
  if (!Object.keys(files).length && !/fxmanifest/i.test(t)) return null;
  const existing = existingResources();
  // nom cité par le modèle (s'il n'existe pas déjà, ou s'il vient d'être commencé dans ce tour), sinon déduit de la demande
  let name = [...t.matchAll(/\b(zox_[a-z0-9_]{2,36})\b/gi)].map((m) => m[1].toLowerCase()).find((n) => !existing.has(n) || (started || []).includes(n));
  if (!name) {
    const STOP = /^(complete?|compl[eè]te|nouvelle?|futur|petite?|grande?|super|simple|belle?|moderne|pour|avec)$/i;
    const pats = [
      /\b(?:job|m[ée]tier)\s+(?:de\s+|du\s+|d')?([a-z]{3,15})/i,
      /\bpour\s+(?:le|la|les|un|une)\s+(?:futur\s+|futur\s+job\s+|job\s+)?([a-z]{3,15})/i,
      /\b(?:appli(?:cation)?|script|ressource|syst[eè]me)\s+(?:de\s+|du\s+|d')?([a-z]{3,15})/i
    ];
    let word = null;
    for (const re of pats) { const m = req.match(re); if (m && !STOP.test(m[1])) { word = m[1]; break; } }
    name = `zox_${(word || 'ressource').toLowerCase()}${isPhoneApp(all) ? 'app' : ''}`;
    if (existing.has(name) && !(started || []).includes(name)) name += '_2';
  }
  const plan = normalizeFiles({ name, description: request || '', files: null });
  for (const k of Object.keys(files)) if (!/^\.?\//.test(k) && !k.includes('..')) plan[k.replace(/^\.?\//, '')] = files[k];
  delete plan['fxmanifest.lua'];
  return { name, description: String(request || '').split('\n\n### ')[0].slice(0, 1200), files: { 'fxmanifest.lua': '', ...plan } };
}

/** fxmanifest.lua déduit des fichiers (fiable, pas laissé au modèle). */
function buildManifest(a, plan, written) {
  const cl = plan.filter((r) => /^client\/.*\.lua$/.test(r));
  const sv = plan.filter((r) => /^server\/.*\.lua$/.test(r));
  const sh = plan.filter((r) => /^(config|shared\/.*)\.lua$/.test(r) || r === 'config.lua');
  const web = plan.filter((r) => /^(web|html|nui|ui)\//.test(r));
  const phone = web.length && Object.values(written).some((c) => /zox_phone/.test(c || ''));
  const html = web.find((r) => /\.html$/.test(r));
  const q = (l) => l.map((x) => `    '${x}'`).join(',\n');
  return [
    `fx_version 'cerulean'`,
    `game 'gta5'`,
    `lua54 'yes'`,
    '',
    `name '${a.name}'`,
    `description '${String(a.description || a.name).replace(/'/g, ' ').slice(0, 120)}'`,
    `author 'Claudette'`,
    `version '1.0.0'`,
    '',
    `shared_scripts {\n${q(['@es_extended/imports.lua', '@zox_lib/import.lua', '@zox_economy/import.lua', ...sh])}\n}\n`,
    cl.length ? `client_scripts {\n${q(cl)}\n}\n` : '',
    sv.length ? `server_scripts {\n    '@oxmysql/lib/MySQL.lua',\n${q(sv)}\n}\n` : '',
    html && !phone ? `ui_page '${html}'\n` : '',
    web.length ? `files {\n${q(web)}\n}\n` : '',
    `dependencies { 'es_extended', 'oxmysql', 'zox_lib', 'zox_economy'${phone ? ", 'zox_phone'" : ''} }`
  ].filter((l) => l !== '').join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// SQL automatique : la base de données d'une ressource s'installe toute seule au premier lancement
// ---------------------------------------------------------------------------
const AUTO_SQL = 'server/_auto_sql.lua';
function autoSqlLua(files) {
  return `-- ${AUTO_SQL} — généré par Claudette : installe AUTOMATIQUEMENT la base de données de la ressource
-- au démarrage (premier lancement, puis à chaque modification d'un fichier SQL). Aucune importation manuelle.
-- Les requêtes sont ré-exécutables (IF NOT EXISTS, INSERT IGNORE…) ; une requête déjà appliquée est ignorée.
local RES = GetCurrentResourceName()
local FILES = { ${files.map((f) => `'${f}'`).join(', ')} }

local function splitSql(sql)
    local out, cur, quote = {}, {}, nil
    local i, n = 1, #sql
    while i <= n do
        local c = sql:sub(i, i)
        if quote then
            cur[#cur + 1] = c
            if c == '\\\\' then
                cur[#cur + 1] = sql:sub(i + 1, i + 1)
                i = i + 1
            elseif c == quote then
                quote = nil
            end
        elseif c == '-' and sql:sub(i + 1, i + 1) == '-' then
            i = (sql:find('\\n', i, true) or n)
        elseif c == '#' then
            i = (sql:find('\\n', i, true) or n)
        elseif c == '/' and sql:sub(i + 1, i + 1) == '*' then
            i = (sql:find('*/', i + 2, true) or n) + 1
        elseif c == "'" or c == '"' or c == '\`' then
            quote = c
            cur[#cur + 1] = c
        elseif c == ';' then
            local s = table.concat(cur):match('^%s*(.-)%s*$')
            if s ~= '' then out[#out + 1] = s end
            cur = {}
        else
            cur[#cur + 1] = c
        end
        i = i + 1
    end
    local s = table.concat(cur):match('^%s*(.-)%s*$')
    if s ~= '' then out[#out + 1] = s end
    return out
end

local function checksum(s)
    local h = 0
    for i = 1, #s do h = (h * 31 + s:byte(i)) % 2147483647 end
    return tostring(h)
end

-- attend la bibliothèque MySQL (oxmysql) même si elle est déclarée après ce fichier dans le fxmanifest
CreateThread(function()
local tries = 0
while not (MySQL and MySQL.ready) and tries < 100 do Wait(100) tries = tries + 1 end
if not (MySQL and MySQL.ready) then print(('^1[%s] SQL automatique : oxmysql introuvable (ajoute @oxmysql/lib/MySQL.lua dans server_scripts)^0'):format(RES)) return end
MySQL.ready(function()
    for _, file in ipairs(FILES) do
        local sql = LoadResourceFile(RES, file)
        if sql and sql ~= '' then
            local key = ('autosql:%s'):format(file)
            local sum = checksum(sql)
            if GetResourceKvpString(key) ~= sum then
                local ok, ko = 0, 0
                for _, q in ipairs(splitSql(sql)) do
                    local success, err = pcall(MySQL.query.await, q)
                    if success then
                        ok = ok + 1
                    else
                        local msg = tostring(err)
                        if msg:find('Duplicate') or msg:find('already exists') then
                            ok = ok + 1
                        else
                            ko = ko + 1
                            print(('^1[%s] SQL (%s) : %s^0'):format(RES, file, msg))
                        end
                    end
                end
                if ko == 0 then SetResourceKvp(key, sum) end
                print(('^2[%s] Base de données installée automatiquement (%s : %d requête(s)%s)^0'):format(RES, file, ok, ko > 0 and (', ' .. ko .. ' erreur(s)') or ''))
            end
        end
    end
end)
end)
`;
}
/**
 * Ressource qui contient des .sql : ajoute (ou met à jour) server/_auto_sql.lua et le déclare dans le fxmanifest.
 * Renvoie la liste des fichiers modifiés.
 */
async function ensureAutoSql(resDir, ctx) {
  const sqls = [];
  const walk = (d, rel, depth) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.isDirectory()) { if (depth < 3 && !/^(node_modules|stream|\.git|web|html|ui|nui)$/i.test(e.name)) walk(path.join(d, e.name), `${rel}${e.name}/`, depth + 1); }
      else if (/\.sql$/i.test(e.name)) sqls.push(`${rel}${e.name}`);
    }
  };
  walk(resDir, '', 0);
  if (!sqls.length) return [];
  // install / création d'abord, puis le reste (mises à jour) dans l'ordre alphabétique
  sqls.sort((a, b) => (/install|init|setup|create|schema/i.test(b) - /install|init|setup|create|schema/i.test(a)) || a.localeCompare(b));
  const changed = [];
  const runner = path.join(resDir, AUTO_SQL);
  const code = autoSqlLua(sqls);
  if (!fs.existsSync(runner) || fs.readFileSync(runner, 'utf8') !== code) { await writeText(ctx, runner, code); changed.push(runner); }
  const manifest = path.join(resDir, 'fxmanifest.lua');
  if (fs.existsSync(manifest)) {
    let man = fs.readFileSync(manifest, 'utf8');
    const before = man;
    // ORDRE OBLIGATOIRE : la bibliothèque MySQL d'abord, puis _auto_sql.lua (qui appelle MySQL.ready dès son chargement)
    man = man.replace(/^[ \t]*['"]@oxmysql\/lib\/MySQL\.lua['"],?[ \t]*\r?\n/gm, '').replace(new RegExp(`^[ \\t]*['"]${AUTO_SQL.replace(/[/.]/g, '\\$&')}['"],?[ \\t]*\\r?\\n`, 'gm'), '');
    if (/server_scripts\s*\{/.test(man)) man = man.replace(/server_scripts\s*\{/, (m) => `${m}\n    '@oxmysql/lib/MySQL.lua',\n    '${AUTO_SQL}',`);
    else man = man.replace(/\s*$/, '') + `\n\nserver_scripts {\n    '@oxmysql/lib/MySQL.lua',\n    '${AUTO_SQL}'\n}\n`;
    man = man.replace(/,(\s*\})/g, '$1');
    if (!/oxmysql/.test(man.replace(/@oxmysql\/lib\/MySQL\.lua/g, ''))) {
      if (/dependenc(y|ies)\s*\{/.test(man)) man = man.replace(/dependenc(?:y|ies)\s*\{/, (m) => `${m} 'oxmysql',`);
      else man = man.replace(/\s*$/, '') + `\ndependency 'oxmysql'\n`;
    }
    if (man !== before) { await writeText(ctx, manifest, man); changed.push(manifest); }
  }
  log.info(`SQL automatique : ${path.basename(resDir)} (${sqls.join(', ')})`);
  return changed;
}

// ---------------------------------------------------------------------------
// Outils
// ---------------------------------------------------------------------------
const MODEL_EXT = /\.(skp|obj|fbx|stl|glb|gltf|ply|dae|blend)$/i;
const PROP_ARCHIVE_EXT = /\.(zip|rar|7z)$/i;
// ordre de préférence quand une archive contient plusieurs formats du même modèle
const MODEL_RANK = ['fbx', 'glb', 'gltf', 'obj', 'dae', 'blend', 'skp', 'stl', 'ply'];

/** Archive de props (.zip/.rar/.7z) : extrait et renvoie le meilleur modèle 3D trouvé dedans. */
async function modelFromArchive(src, name) {
  const { extractArchive, walk } = require('./vehicles');
  const dest = workDir('prop-zip', name);
  await extractArchive(src, dest);
  const models = walk(dest).filter((f) => MODEL_EXT.test(f) && !/__MACOSX/i.test(f));
  if (!models.length) throw new Error(`Aucun modèle 3D (.fbx, .obj, .glb, .skp…) dans ${path.basename(src)}. Ce n'est pas un props.`);
  const rank = (f) => MODEL_RANK.indexOf(path.extname(f).slice(1).toLowerCase());
  models.sort((a, b) => rank(a) - rank(b) || fs.statSync(b).size - fs.statSync(a).size);
  return models[0];
}

const TOOLS = {
  fivem_create_resource: {
    kind: 'write', label: 'Ressource FiveM',
    describe: (a) => `${a.name} (${Object.keys(a.files || {}).length} fichiers)`,
    preview: (a) => ({
      title: `Créer la ressource ${a.name}`,
      body: `${path.join(zoxDir(), String(a.name || ''))}\n${Object.keys(a.files || {}).map((f) => '  + ' + f).join('\n')}${a.ensure === false ? '' : `\nserver.cfg : ensure ${a.name}`}`
    }),
    validate: (a) => {
      if (!/^[a-z0-9_-]{3,40}$/i.test(String(a.name || ''))) throw new Error('name : 3 à 40 caractères (lettres, chiffres, _ -)');
      a.files = normalizeFiles(a);
      for (const rel of Object.keys(a.files)) if (rel.includes('..') || path.isAbsolute(rel) || !/^[\w./-]+$/.test(rel)) throw new Error(`Chemin interdit : ${rel}`);
      return files.assertAllowed(path.join(zoxDir(), a.name));
    },
    async run(a, ctx) {
      const dir = path.join(zoxDir(), a.name);
      // une ressource du même nom ailleurs = FiveM n'en charge qu'une (l'autre devient invisible) : jamais de doublon
      const other = findResources(a.name).filter((d) => path.resolve(d).toLowerCase() !== path.resolve(dir).toLowerCase());
      if (other.length) {
        throw new Error(`La ressource « ${a.name} » existe déjà : ${other[0]}. N'en crée PAS une deuxième (FiveM n'en chargerait qu'une, l'autre cesserait de marcher) : modifie l'existante avec read_file / edit_file${a.name === 'zox_vehicules' ? ', ou utilise fivem_vehicle_check pour diagnostiquer les véhicules' : ''}.`);
      }
      const changed = [];
      const plan = Object.keys(a.files);
      const written = {};
      const generated = [];
      // 1) fichiers fournis avec un vrai contenu ; 2) les autres sont écrits un par un par le modèle (texte brut)
      for (const rel of plan) {
        if (realContent(rel, a.files[rel])) written[rel] = String(a.files[rel]);
      }
      const toWrite = plan.filter((r) => written[r] === undefined && r !== 'fxmanifest.lua').length;
      for (const rel of plan) {
        if (written[rel] !== undefined || rel === 'fxmanifest.lua') continue;
        if (!ctx.generate) throw new Error(`Contenu manquant pour ${rel}`);
        ctx.emit({ type: 'stage', stage: 'gen', label: `Écriture de ${rel} (${generated.length + 1}/${toWrite})` });
        written[rel] = await generateFile(ctx, a, rel, plan, written);
        generated.push(rel);
        // enregistré tout de suite : une coupure (arrêt, fermeture) ne fait pas perdre les fichiers déjà écrits
        await writeText(ctx, path.join(dir, rel), written[rel]);
      }
      if (!realContent('fxmanifest.lua', written['fxmanifest.lua'] ?? a.files['fxmanifest.lua']) || !/fx_version/.test(String(a.files['fxmanifest.lua'] || ''))) {
        written['fxmanifest.lua'] = buildManifest(a, plan, written);
        if (!generated.includes('fxmanifest.lua')) generated.push('fxmanifest.lua');
      } else written['fxmanifest.lua'] = String(a.files['fxmanifest.lua']);
      for (const rel of ['fxmanifest.lua', ...plan.filter((r) => r !== 'fxmanifest.lua')]) {
        const f = path.join(dir, rel);
        // déjà enregistré au fil de l'écriture avec ce contenu : pas de seconde écriture (ni de .bak en double)
        let same = false;
        try { same = fs.readFileSync(f, 'utf8') === written[rel]; } catch { /* absent */ }
        if (!same) await writeText(ctx, f, written[rel]);
        changed.push(f);
      }
      a.files = written;
      // base de données : installée toute seule au premier lancement (aucun import manuel pour le client)
      try { for (const f of await ensureAutoSql(dir, ctx)) if (!changed.includes(f)) changed.push(f); } catch (e) { log.warn(`SQL automatique : ${e.message}`); }
      let added = false;
      if (a.ensure !== false) added = await ensureInCfg(ctx, a.name, a.after);
      if (added) changed.push(serverCfg());
      log.info(`Ressource ${a.name} créée (${changed.length} fichiers)`);
      return { output: `Ressource ${a.name} créée dans ${dir} : ${Object.keys(a.files).join(', ')}${added ? `. Ajoutée au server.cfg (ensure ${a.name})` : ''}. Redémarre le serveur ou fais « refresh » puis « ensure ${a.name} ». Réponds maintenant SANS code : en 3-5 lignes, ce que fait la ressource (fonctionnalités) et comment l'utiliser en jeu.`, summary: `${Object.keys(a.files).length} fichiers`, changed };
    }
  },

  fivem_create_prop: {
    kind: 'write', label: 'Props', readPaths: ['source'],
    describe: (a) => `${path.basename(String(a.source || ''))} → ${a.name}`,
    preview: (a) => ({ title: `Créer le props ${a.name}`, body: `Modèle : ${a.source}\n→ ${path.join(zoxDir(), 'zox_props', 'stream')}\\${safeName(a.name, '')}.ydr + .ytyp\nCollision : ${a.collision || 'mesh'}${a.scale ? ` · échelle ×${a.scale}` : ''}\nzox_props/fxmanifest.lua + server.cfg (ensure zox_props)` }),
    validate: (a) => {
      if (!MODEL_EXT.test(String(a.source || '')) && !PROP_ARCHIVE_EXT.test(String(a.source || ''))) throw new Error('source : fichier .skp, .obj, .fbx, .stl, .glb, .gltf, .ply, .dae, .blend (ou une archive .zip/.rar/.7z qui en contient un)');
      if (!fs.existsSync(a.source)) throw new Error(`Fichier introuvable : ${a.source}`);
      safeName(a.name, '');
      return true;
    },
    async run(a, ctx) {
      const name = safeName(a.name, 'zox_prop_');
      let src = a.source;
      if (PROP_ARCHIVE_EXT.test(src)) {
        ctx.emit?.({ type: 'stage', stage: 'x', label: `Extraction de ${path.basename(src)}` });
        src = await modelFromArchive(src, name);
        log.info(`Props ${name} : modèle trouvé dans l'archive → ${src}`);
      }
      const work = workDir('prop', name);
      const r = await runBlender('prop_build.py', {
        work, src, name, out: path.join(work, 'out'), tex: path.join(work, 'tex'),
        scale: Number(a.scale) || 1, collision: ['mesh', 'box', 'none'].includes(a.collision) ? a.collision : 'mesh',
        height: Number(a.height) > 0 ? Number(a.height) : 0, size: Number(a.size) > 0 ? Number(a.size) : 0,
        expect: Number(a.height) > 0 || Number(a.size) > 0 || (Number(a.scale) && Number(a.scale) !== 1) ? null : expectedHeight(`${path.basename(src)} ${a.name}`),
        skppy: skppyDir(), max_tex: 1024
      }, { signal: ctx.signal });
      const { dir, manifest } = await ensurePropsResource(ctx);
      const changed = [];
      for (const f of r.files) {
        const dst = path.join(dir, 'stream', f);
        await copyInto(ctx, path.join(work, 'out', f), dst);
        changed.push(dst);
      }
      await addDataFile(ctx, manifest, `stream/${name}.ytyp`);
      changed.push(manifest);
      // aperçu : le .ydr exporté est réimporté et rendu (vérifie ce que le jeu affichera)
      let image = null;
      try {
        const png = path.join(work, 'apercu.png');
        await runBlender('render_preview.py', { work, dir: path.join(work, 'out'), name, out_png: png, size: 480 }, { signal: ctx.signal, timeoutMs: 3 * 60_000 });
        image = 'data:image/png;base64,' + fs.readFileSync(png).toString('base64');
      } catch (e) { log.warn(`Aperçu du props : ${e.message}`); }
      const ignored = Number(a.scale) && Number(a.scale) !== 1 && r.scale === 1 && !r.auto;
      return {
        output: `NOM DE SPAWN EXACT (à recopier tel quel, tout en minuscules, jamais le nom du fichier source) : ${name}\nProps « ${name} » créé : ${r.size.join(' x ')} m (L x l x H), ${r.faces} faces, ${r.materials} matériau(x) dont ${r.textures || 0} texture(s) image, collision ${r.collision}.${ignored ? ` (échelle ×${a.scale} ignorée : elle rendait le props microscopique)` : ''}${r.auto ? ` Taille du fichier source irréaliste (${r.auto.from} m de haut pour un(e) ${r.auto.kind}) : ramené à ${r.auto.to} m de haut. Si l'utilisateur veut une autre taille : refais avec height (m).` : ''} Fichiers : ${r.files.join(', ')} dans zox_props/stream. Aperçu rendu affiché à l'utilisateur. Pour le poser : redémarre le serveur puis F9 > Mapping, cherche « ${name} ».${Math.max(...r.size) > 60 ? ' ATTENTION : plus de 60 m, l\'échelle est sûrement fausse (refais avec scale 0.01).' : ' SUCCÈS : le props est prêt. Réponds maintenant en 2-3 lignes (nom de spawn « ${name} » écrit EXACTEMENT ainsi, redémarrer le serveur, F9 > Mapping) sans <tool>, sans proposer de diagnostic.'}`,
        summary: `${r.size.map((v) => v.toFixed(2)).join('×')} m`,
        changed,
        image
      };
    }
  },

  // MODÉLISATION 3D PAR IA : texte → image (IA locale) → maillage 3D (TripoSR) → texture cuite → props FiveM
  fivem_ai_prop: {
    kind: 'write', label: 'Modèle 3D IA',
    describe: (a) => `${a.name} — ${String(a.prompt || '').slice(0, 60)}`,
    preview: (a) => ({
      title: `Modéliser « ${a.name} » par IA`,
      body: `${a.prompt}\nTexte → image (IA) → modèle 3D (TripoSR) → texture → props FiveM (zox_props)${a.height ? `\nHauteur : ${a.height} m` : ''}\nPremière utilisation : installation automatique du moteur 3D (≈ 6 Go, une seule fois, plusieurs minutes).`
    }),
    validate: (a) => {
      if (!String(a.prompt || '').trim()) throw new Error('prompt : description précise de l\'objet, en anglais (matière, couleur, style)');
      safeName(a.name, '');
      return true;
    },
    async run(a, ctx) {
      const prereq = require('../prereq');
      const stage = (label) => ctx.emit?.({ type: 'stage', stage: 'image', label });
      // moteur HAUTE QUALITÉ (Hunyuan3D-2 : forme fine + texture peinte) quand il est installé ; TripoSR sinon
      const g3 = require('../gen3d');
      if (g3.ready()) {
        const exp = expectedHeight(`${a.name} ${a.prompt}`);
        const height = Number(a.height) > 0 ? Number(a.height) : exp ? exp.typical : 1.0;
        const name = safeName(a.name, 'zox_prop_');
        const m = await g3.generate({ prompt: a.prompt, out: path.join(workDir('ia3d', name), `${name}_ia.glb`), quality: a.quality, seed: a.seed, faces: Number(a.faces) || 30000 }, stage, ctx.signal);
        const r = await TOOLS.fivem_create_prop.run({ source: m.path, name: a.name, height, collision: a.collision || 'mesh' }, ctx);
        return {
          ...r,
          output: `MODÈLE 3D GÉNÉRÉ PAR IA (Hunyuan3D-2 : ${m.info}). Image de départ : ${m.image}. Modèle : ${m.path}. Hauteur : ${height} m.\n${r.output}`,
          summary: `${r.summary} (IA)`,
          model3d: m.path
        };
      }
      stage('Moteur 3D : vérification');
      const p = await prereq.ensure3d(stage);
      const name = safeName(a.name, 'zox_prop_');
      const work = workDir('ia3d', name);
      // 1. image de concept, détourée (le modèle 3D est reconstruit à partir d'elle)
      const img = await require('../imagegen').generate({
        prompt: `${a.prompt}, the whole object seen from the front at a three-quarter angle, slightly from above, realistic materials`,
        out: path.join(work, 'concept.png'), width: 1024, height: 1024, transparent: true,
        quality: a.quality === 'qualite' ? 'qualite' : 'rapide', seed: a.seed
      }, (s, n, what) => stage(s ? `Image du modèle : étape ${s}/${n}` : what === 'detourage' ? 'Détourage de l\'image' : 'Image du modèle'), ctx.signal);
      // 2. reconstruction 3D (TripoSR, carte graphique si disponible)
      const ply = path.join(work, 'ia_brut.ply');
      const cfgFile = path.join(work, 'tsr.json');
      fs.writeFileSync(cfgFile, JSON.stringify({ src: p.src, weights: p.weights, image: img.path, out: ply, resolution: Number(a.resolution) || 256 }));
      let res = null;
      try {
        await prereq.runCmd(p.py, [path.join(pyDir(), 'triposr_run.py'), cfgFile], {
          env: { HF_HOME: p.hf }, timeoutMs: 45 * 60_000, signal: ctx.signal,
          onLine: (l) => {
            if (l.startsWith('ETAPE ')) stage(`Modèle 3D : ${l.slice(6)}`);
            else if (l.startsWith('RESULT ')) { try { res = JSON.parse(l.slice(7)); } catch { /* */ } }
          }
        });
      } catch (e) { throw new Error(res && res.error ? `TripoSR : ${res.error}` : `TripoSR : ${e.message.split('\n').slice(-3).join(' ')}`); }
      if (!res || !res.ok || !fs.existsSync(ply)) throw new Error(`TripoSR : ${res?.error || 'aucun maillage produit'}`);
      // 3. nettoyage + orientation + échelle + texture cuite (Blender)
      const exp = expectedHeight(`${a.name} ${a.prompt}`);
      const height = Number(a.height) > 0 ? Number(a.height) : exp ? exp.typical : 1.0;
      stage('Nettoyage du modèle et cuisson de la texture');
      const glb = path.join(work, `${name}_ia.glb`);
      await runBlender('ai3d_bake.py', { work, ply, out: glb, tex_size: 1024, faces: Number(a.faces) || 12000, height, turn: Number.isFinite(Number(a.turn)) ? Number(a.turn) : 90 }, { signal: ctx.signal, timeoutMs: 20 * 60_000 });
      // 4. props FiveM (même chaîne que les modèles fournis : .ydr + collision + .ytyp + zox_props)
      const r = await TOOLS.fivem_create_prop.run({ source: glb, name: a.name, height, collision: a.collision || 'mesh' }, ctx);
      return {
        ...r,
        output: `MODÈLE 3D GÉNÉRÉ PAR IA (texte → image → TripoSR en ${res.seconds} s sur ${String(res.device).startsWith('cuda') ? 'la carte graphique' : 'le processeur'}, ${res.faces} faces avant réduction). Image de départ : ${img.path}. Hauteur : ${height} m.\n${r.output}\nSi l'objet est tourné du mauvais côté, refais l'appel avec turn (90 par défaut ; essaie -90, 0 ou 180). Pour plus de détails : quality "qualite".`,
        summary: `${r.summary} (IA)`
      };
    }
  },

  // ------------------------------------------------------------------ véhicules
  fivem_vehicle_analyze: {
    kind: 'read', label: 'Analyse véhicule', readPaths: ['source'],
    describe: (a) => path.basename(String(a.source || '')),
    async run(a) {
      const r = await require('./vehicles').analyze(a.source);
      const TYPE = {
        dlc: 'DLC solo (dlc.rpf) : add-on, conversion FiveM automatique',
        addon: 'add-on (vehicles.meta fourni)',
        fivem: 'ressource FiveM déjà prête',
        replace: 'REMPLACEMENT d\'un véhicule du jeu (pas de vehicles.meta) : il écraserait le modèle d\'origine pour tout le monde',
        inconnu: 'aucun véhicule reconnu'
      };
      const lines = [
        `Source : ${a.source} (${r.sizeMb} Mo)`,
        `Type : ${TYPE[r.type]}`,
        `Véhicules : ${r.vehicles.map((v) => `${v.model}${v.kind ? ` [${v.kind.toUpperCase()}]` : ''}${v.label ? ` « ${v.label} »` : ''}${v.make ? ` (marque ${v.make})` : ''}`).join(' ; ') || 'aucun'}`,
        `Fichiers streamés : ${r.stream} (dont ${r.mods} pièces de tuning) · son moteur : ${r.audio.length ? 'oui' : 'non'} · kits : ${r.kits.join(', ') || 'aucun'}`,
        r.brands.length
          ? `VRAIES MARQUES TROUVÉES : ${r.brands.slice(0, 12).map((b) => `« ${b.text} » (${b.where}${b.gta ? ` → ${b.gta}` : ''})`).join(' ; ')}${r.logoTextures.length ? ` · textures de logos : ${r.logoTextures.slice(0, 8).map((t) => `${t.texture} (${t.ytd})`).join(', ')}` : ''}`
          : 'Marques réelles : aucune trouvée (noms, marque, textures).',
        r.notes.length ? `Remarques : ${r.notes.join(' ; ')}` : ''
      ].filter(Boolean);
      const ask = [];
      if (r.type === 'replace') ask.push(`C'est un REMPLACEMENT de « ${r.replaced.join(', ')} » : DEMANDE à l'utilisateur s'il veut le convertir en ADD-ON (nouveau nom de spawn, ex. ${r.replaced[0]}z — le véhicule d'origine reste dans le jeu) ou l'installer tel quel en remplacement.`);
      if (r.brands.length) ask.push('Des VRAIES MARQUES sont présentes : DEMANDE à l\'utilisateur s\'il faut les retirer (marque et noms remplacés par les équivalents GTA, logos effacés des textures).');
      lines.push(ask.length
        ? 'Lance MAINTENANT fivem_vehicle_import {source} : l\'APPLICATION pose elle-même ces questions à l\'utilisateur avec des boutons (ne les pose pas toi-même, ne passe pas remove_brands / as_replace).'
        : 'Lance directement fivem_vehicle_import {source}.');
      return { output: lines.join('\n'), summary: `${r.type} · ${r.vehicles.length} véhicule(s)${r.brands.length ? ' · marques réelles' : ''}`, gallery: r.gallery || [] };
    }
  },

  fivem_vehicle_import: {
    kind: 'write', label: 'Import véhicule', readPaths: ['source'], final: true,
    describe: (a) => `${path.basename(String(a.source || ''))} → zox_vehicules`,
    preview: (a) => ({ title: 'Importer un véhicule', body: `${a.source}\n→ ${path.join(zoxDir(), 'zox_vehicules')}\n${a.as_replace ? 'Installé en REMPLACEMENT (écrase le modèle du jeu)' : 'Installé en add-on'}${a.remove_brands ? ' · marques réelles retirées' : ''}\nfxmanifest + server.cfg (ensure zox_vehicules)` }),
    validate: (a) => {
      if (!a.source || !fs.existsSync(String(a.source))) throw new Error(`Source introuvable : ${a.source}`);
      return true;
    },
    async run(a, ctx) {
      const V = require('./vehicles');
      // la ressource EXISTANTE (où qu'elle soit), doublons regroupés : sinon le véhicule part dans une copie que FiveM ignore
      const where = vehicleResDir();
      const resDir = where.dir;
      const changed = [];
      const write = async (file, data) => {
        const abs = files.assertAllowed(file);
        ctx.snap(abs);
        await fsp.mkdir(path.dirname(abs), { recursive: true });
        await fsp.writeFile(abs, data);
        changed.push(abs);
      };
      // Les décisions (remplacement, marques) sont demandées par l'APPLICATION à l'utilisateur (boutons dans le chat) :
      // elles ne dépendent pas du modèle, qui peut se tromper ou oublier de demander.
      const an = await V.analyze(a.source);
      const ask = (title, body, yes, no) => ctx.confirm({ kind: 'question', tool: 'fivem_vehicle_import', title, body, yes, no, level: 'question' });
      // RÉIMPORT du même fichier (le véhicule ne spawnait pas, correction…) : on reprend les réponses déjà données,
      // l'utilisateur ne doit pas répondre deux fois aux mêmes questions
      const memo = vehicleMemo(a.source);
      const prev = memo.get();
      if (prev) {
        a.as_replace = an.type === 'replace' ? !!prev.as_replace : false;
        a.remove_brands = an.brands.length ? !!prev.remove_brands : false;
        a.names = { ...(prev.names || {}), ...(a.names || {}) };
        ctx.emit?.({ type: 'stage', stage: 'vehicle', label: 'Réimport : réponses précédentes reprises' });
      } else if (an.type !== 'replace') a.as_replace = false; // paramètre absurde du modèle : ignoré
      else {
        const suggested = Object.values(a.names || {})[0] || `${an.replaced[0]}z`.slice(0, 11);
        const convert = await ask(
          `« ${an.replaced.join(', ')} » est un REMPLACEMENT`,
          `Ce mod écrase le véhicule « ${an.replaced.join(', ')} » du jeu pour tout le monde.\nLe convertir en add-on ? Il aura son propre nom de spawn (${suggested}) et le véhicule d'origine reste dans le jeu.`,
          `Convertir en add-on (${suggested})`, 'Garder en remplacement'
        );
        a.as_replace = !convert;
        if (convert) a.names = { [an.replaced[0]]: suggested };
      }
      if (prev) { /* déjà décidé lors du premier import */ } else if (an.brands.length) {
        const list = [...new Set(an.brands.map((b) => `${b.brand.toUpperCase()}${b.gta ? ` → ${b.gta}` : ''}`))].slice(0, 6).join(', ');
        const where = [...new Set(an.brands.map((b) => b.where.replace(/ \S+\.ytd$/, '')))].slice(0, 5).join(', ');
        a.remove_brands = await ask(
          'Vraies marques trouvées',
          `${list}\nPrésentes dans : ${where}${an.logoTextures.length ? ` (${an.logoTextures.length} texture(s) de logo)` : ''}.\nLes retirer ? Marque et noms remplacés par les équivalents GTA ; les textures de logos (vérifiées une à une) sont remplacées par des textures neutres, le modèle 3D n'est pas touché. Originaux et rapport sauvegardés.`,
          'Retirer les marques', 'Garder les marques'
        );
      } else a.remove_brands = false;
      // nom de spawn qui contient une marque (bmw4mw, audirs6…) : l'utilisateur choisit le nouveau nom (proposition : bm4mw)
      if (a.remove_brands && !prev) {
        a.names = a.names || {};
        for (const v of an.vehicles) {
          const b = V.brandInModel(a.names[v.model] || v.model);
          if (!b) continue;
          const answer = await ctx.confirm({
            kind: 'question', tool: 'fivem_vehicle_import', level: 'question', input: b.suggest,
            title: `Le nom « ${v.model} » contient la marque ${b.brand.toUpperCase()}`,
            body: 'Nouveau nom de spawn (lettres et chiffres, 11 caractères max) :',
            yes: 'Renommer', no: 'Garder ce nom'
          });
          const clean = typeof answer === 'string' ? answer.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 11) : '';
          if (clean && clean !== v.model && /^[a-z]/.test(clean)) a.names[v.model] = clean;
        }
      }
      memo.set({ as_replace: !!a.as_replace, remove_brands: !!a.remove_brands, names: a.names || {} });
      ctx.emit?.({ type: 'stage', stage: 'vehicle', label: 'Conversion du véhicule' });
      // vision : les logos sont cherchés dans chaque texture (même au nom générique) et effacés
      const see = (file, prompt) => require('../vision').askJson(file, prompt, { http: require('../ollama').http, signal: ctx.signal });
      const onProgress = (label) => ctx.emit?.({ type: 'stage', stage: 'vehicle', label });
      // retrait des marques : méthode CodeWalker (gen9, .yft, atlas, pneus) si disponible ; sinon ancien chemin JS (.ytd classiques)
      const debadge = a.remove_brands ? await require('./debadge').available().catch(() => ({})) : {};
      const logoTextures = !debadge.cw;
      let r;
      if (a.as_replace) {
        // remplacement voulu : seuls les modèles / textures sont streamés sous leur nom d'origine
        r = await V.importVehicles({ source: a.source, resDir, names: Object.fromEntries(an.replaced.map((m) => [m, m])), removeBrands: !!a.remove_brands, logoTextures, write, see, onProgress, signal: ctx.signal });
        for (const f of changed.filter((x) => /[\\/](data|names\.lua)/i.test(x))) { try { await fsp.unlink(f); } catch { /* */ } }
      } else {
        r = await V.importVehicles({ source: a.source, resDir, names: a.names || {}, removeBrands: !!a.remove_brands, logoTextures, write, see, onProgress, signal: ctx.signal });
      }
      if (debadge.cw) {
        // marques réelles : textures du .ytd, des .yft / _hi.yft (textures intégrées), flancs de pneus, compteurs, atlas…
        try {
          const d = await require('./debadge').run([{ name: r.pack, streamDir: path.join(resDir, 'stream', r.pack), resDir: path.join(resDir, 'vehicules', r.pack) }], { base: base(), see, apply: true, onProgress, signal: ctx.signal });
          const done = d.report.filter((x) => /remplacé|zone peinte/.test(x.action));
          r.cleared = [...new Set(done.map((x) => `${x.file} → ${x.texture}`))];
          r.logoBackup = d.backupRoot;
          if (d.risks.length || d.encrypted.length) r.moved = [...(r.moved || []), `RISQUES (à voir avec l'utilisateur, non réglés) : ${[...d.risks, ...d.encrypted.map((x) => `${x} chiffré`)].join(' ; ')}`];
          const todo = d.report.filter((x) => /à vérifier|à faire|erreur|annulé/.test(x.action));
          if (todo.length) r.moved = [...(r.moved || []), `marques à reprendre : ${todo.slice(0, 10).map((x) => `${x.texture} (${x.detail})`).join(' ; ')}`];
        } catch (e) { if (e.name === 'AbortError') throw e; log.warn(`Retrait des marques : ${e.message}`); }
      }
      // manifest du pack (globs) + lignes audio de ce véhicule
      const manifest = path.join(resDir, 'fxmanifest.lua');
      let man = fs.existsSync(manifest) ? await fsp.readFile(manifest, 'utf8') : V.packManifest([]);
      for (const l of r.audioLines) if (!man.includes(l)) man = man.replace(/\s*$/, '') + `\n${l}\n`;
      await writeText(ctx, manifest, man);
      changed.push(manifest);
      let added = false;
      try { added = await ensureInCfg(ctx, 'zox_vehicules', 'zox_vehicleshop'); } catch (e) { log.warn(`server.cfg : ${e.message}`); }
      // contrôle final : chaque modèle déclaré a son .yft (réparé automatiquement si le mod est livré incohérent)
      const audit = V.auditPack(resDir, r.pack);
      if (audit.fixed.length) r.moved = [...(r.moved || []), ...audit.fixed.map((f) => `noms corrigés : ${f}`)];
      if (where.merged.length) r.moved = [...(r.moved || []), `doublons de zox_vehicules regroupés : ${where.merged.join(', ')}`];
      const broken = audit.missing.length ? ` ATTENTION : modèle(s) sans fichier 3D, ne spawneront pas : ${audit.missing.join(', ')}.` : '';
      const spawn = r.vehicles.map((v) => v.model).join(', ');
      return {
        output: `Véhicule(s) importé(s) dans ${r.dir} : ${r.vehicles.map((v) => `${v.model} « ${v.label} »`).join(' ; ')}. ${r.written.length} fichiers (stream, data, son).${r.cleared.length ? ` Logos de marques retirés (textures remplacées, modèle 3D intact) : ${r.cleared.join(', ')}.` : ''}${r.logoBackup ? ` Originaux + rapport.csv : ${r.logoBackup}. Après le redémarrage, vider le cache FiveM du client (FiveM Application Data\\data\\cache) pour voir le changement.` : ''}${r.shrunk?.length ? ` Textures trop lourdes allégées pour FiveM : ${r.shrunk.join(' ; ')}.` : ''}${r.moved?.length ? ` Ancien import en doublon mis de côté : ${r.moved.join(' ; ')}.` : ''}${a.remove_brands ? ' Marques réelles remplacées par les équivalents GTA.' : ''}${added ? ' Ajouté au server.cfg (ensure zox_vehicules).' : ''} Pour tester : redémarre le serveur (ou « refresh » puis « ensure zox_vehicules »), puis en jeu fais apparaître : ${spawn}. Pour le vendre : ajoute-le au catalogue de zox_vehicleshop (F9 > Concessions).${broken} Réponds en 3-4 lignes simples (noms de spawn, redémarrage, concession), sans <tool>.`,
        summary: `${r.vehicles.length} véhicule(s) · ${r.written.length} fichiers`,
        done: `C'est installé : ${r.vehicles.map((v) => `**${v.label || v.model}** (spawn : \`${v.model}\`)`).join(', ')} dans **zox_vehicules**${r.cleared.length ? `, logos effacés (${r.cleared.length})` : ''}.${r.moved?.length ? `\n\nAncien import en doublon mis de côté : ${r.moved.join(' ; ')}.` : ''}${r.shrunk?.length ? `\n\nTextures trop lourdes pour FiveM allégées : ${r.shrunk.join(' ; ')}.` : ''}\n\nRedémarre le serveur (ou \`refresh\` puis \`ensure zox_vehicules\`) pour l'avoir en jeu, puis ajoute-le à la concession dans F9 > Concessions.`,
        changed: changed.slice(0, 40)
      };
    }
  },

  fivem_vehicle_debadge: {
    kind: 'write', label: 'Retrait des marques',
    describe: (a) => `véhicules : ${a.vehicle || 'tous'}`,
    preview: (a) => ({ title: 'Retirer les marques réelles des véhicules', body: `Véhicule(s) : ${a.vehicle || 'tous'}\nCodeWalker (gen9) + vision : logos, flancs de pneus, compteurs, étriers, jantes…\nTravail sur des copies locales ; originaux sauvegardés dans _backups ; rapport.csv.\n${a.appliquer === false ? 'Analyse seulement (rien n\'est remplacé).' : 'Les fichiers modifiés remplacent ceux de stream/.'}` }),
    async run(a, ctx) {
      const D = require('./debadge');
      const list = debadgeTargets();
      const want = String(a.vehicle || a.vehicule || 'tous').toLowerCase();
      const pick = /^(tous|all|\*|)$/.test(want) ? list : list.filter((v) => v.name.toLowerCase() === want || v.name.toLowerCase().includes(want));
      if (!pick.length) throw new Error(`Aucun véhicule « ${want} ». Véhicules trouvés : ${list.map((v) => v.name).join(', ')}`);
      const see = (file, prompt) => require('../vision').askJson(file, prompt, { http: require('../ollama').http, signal: ctx.signal });
      const onProgress = (label) => ctx.emit?.({ type: 'stage', stage: 'vehicle', label });
      const r = await D.run(pick, { base: base(), see, apply: a.appliquer !== false && a.apply !== false, onProgress, signal: ctx.signal });
      const rows = r.report;
      const done = rows.filter((x) => /remplacé|zone peinte/.test(x.action));
      const todo = rows.filter((x) => /à vérifier|à faire|erreur|annulé/.test(x.action));
      const lines = [
        `${pick.length} véhicule(s) traité(s) avec CodeWalker (${r.codewalker})${r.python ? '' : ' — Python + Pillow absent : les zones d\'atlas ne sont pas peintes'}.`,
        `${done.length} texture(s) traitée(s) : ${[...new Set(done.map((x) => `${x.vehicle}/${x.texture}`))].slice(0, 40).join(', ') || 'aucune'}.`,
        todo.length ? `À reprendre : ${todo.slice(0, 15).map((x) => `${x.vehicle}/${x.file} ${x.texture} (${x.action} : ${x.detail})`).join(' ; ')}.` : '',
        r.encrypted.length ? `Fichiers CHIFFRÉS (impossibles à modifier, marques non vérifiables) : ${r.encrypted.join(', ')}.` : '',
        r.backupRoot ? `Originaux + rapport.csv${r.risks.length ? ' + risques.txt' : ''} : ${r.backupRoot}.` : 'Analyse seulement : rien n\'a été modifié.',
        r.risks.length ? `RISQUES À SIGNALER (ne pas les régler sans l'utilisateur) : ${r.risks.slice(0, 25).join(' ; ')}.` : '',
        'Ensuite : redémarrer le serveur, vider le cache FiveM du client, vérifier en jeu (extérieur, roues, intérieur, compteur, moteur). Retirer les logos ne rend pas un véhicule sous licence sans risque : le plus sûr reste des véhicules façon GTA.'
      ].filter(Boolean);
      return { output: `${lines.join('\n')}\nRésume en quelques lignes pour l'utilisateur, en signalant clairement les risques restants.`, summary: `${done.length} texture(s) · ${pick.length} véhicule(s)`, changed: r.changed.slice(0, 40) };
    }
  },

  fivem_vehicle_check: {
    kind: 'write', label: 'Diagnostic véhicules',
    describe: () => 'zox_vehicules',
    preview: () => ({ title: 'Diagnostiquer les véhicules', body: 'Vérifie zox_vehicules : doublons de la ressource (regroupés), modèles sans fichier 3D (renommés si possible), server.cfg. Rien n\'est supprimé : les doublons vont dans _sauvegardes.' }),
    async run(a, ctx) {
      const V = require('./vehicles');
      const where = vehicleResDir();
      if (!fs.existsSync(where.dir)) throw new Error('Aucune ressource zox_vehicules : importe d\'abord un véhicule (fivem_vehicle_import).');
      const rows = V.auditAll(where.dir);
      let cfgOk = false;
      try { cfgOk = /^\s*(ensure|start)\s+zox_vehicules\b/m.test(fs.readFileSync(path.join(base(), 'server.cfg'), 'utf8')); } catch { /* */ }
      if (!cfgOk) { try { cfgOk = await ensureInCfg(ctx, 'zox_vehicules', 'zox_vehicleshop'); } catch (e) { log.warn(`server.cfg : ${e.message}`); } }
      const ok = rows.filter((r) => r.models.length && !r.missing.length && !r.note);
      const spawn = ok.flatMap((r) => r.models);
      const problems = rows.filter((r) => r.missing.length || r.note);
      const lines = [
        `Ressource : ${where.dir}`,
        where.merged.length ? `Doublons de zox_vehicules trouvés et regroupés (FiveM n'en chargeait qu'un, d'où les véhicules qui ne spawnaient pas) : ${where.merged.join(', ')}` : 'Pas de doublon de la ressource.',
        `server.cfg : ${cfgOk ? 'ensure zox_vehicules présent' : 'ensure zox_vehicules ABSENT'}`,
        ...rows.filter((r) => r.fixed.length).map((r) => `Réparé ${r.pack} : ${r.fixed.join(' ; ')}`),
        `Noms de spawn qui marchent (${spawn.length}) : ${spawn.join(', ') || 'aucun'}`,
        ...problems.map((r) => `Problème ${r.pack} : ${r.note || `modèle(s) sans fichier 3D : ${r.missing.join(', ')}${r.orphans.length ? ` (fichiers présents : ${r.orphans.join(', ')})` : ''}`}`),
        'Ensuite : redémarre le serveur (ou « refresh » puis « restart zox_vehicules ») et reconnecte-toi pour recharger les véhicules.'
      ];
      const changed = where.merged.length || rows.some((r) => r.fixed.length);
      return { output: `${lines.join('\n')}\nRéponds en quelques lignes : ce qui a été réparé, la liste des noms de spawn, et le redémarrage.`, summary: `${spawn.length} véhicule(s) OK${problems.length ? ` · ${problems.length} problème(s)` : ''}${changed ? ' · réparé' : ''}`, changed: changed ? [where.dir] : [] };
    }
  },

  fivem_check_prop: {
    kind: 'read', label: 'Diagnostic props',
    describe: (a) => a.name,
    async run(a, ctx) {
      const name = String(a.name || '').trim().replace(/\.(ydr|ytyp)$/i, '');
      if (!name) throw new Error('name : nom du modèle (ex. zox_prop_untitledprop)');
      // cherche le .ydr dans les ressources ZOX
      let dir = null;
      const stack = [zoxDir()];
      while (stack.length && !dir) {
        const d = stack.pop();
        let entries = [];
        try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
        for (const e of entries) {
          if (e.isDirectory() && !/^(_source|backup|node_modules|\.git)$/i.test(e.name)) stack.push(path.join(d, e.name));
          else if (e.isFile() && e.name.toLowerCase() === `${name.toLowerCase()}.ydr`) { dir = d; break; }
        }
      }
      if (!dir) throw new Error(`${name}.ydr introuvable dans ${zoxDir()} (vérifie le nom exact dans l'éditeur).`);
      const work = workDir('check', name);
      const png = path.join(work, 'diagnostic.png');
      const r = await runBlender('prop_check.py', { work, dir, name, out_png: png }, { signal: ctx.signal, timeoutMs: 4 * 60_000 });
      // vérifications côté ressource
      const issues = [...r.issues];
      const ytyp = path.join(dir, `${name}.ytyp`);
      if (!fs.existsSync(ytyp)) issues.push(`${name}.ytyp absent : le jeu ne connaît pas le modèle.`);
      const res = path.dirname(dir).endsWith('stream') ? path.dirname(path.dirname(dir)) : path.dirname(dir);
      const manifest = path.join(res, 'fxmanifest.lua');
      if (fs.existsSync(manifest) && !fs.readFileSync(manifest, 'utf8').includes(`${name}.ytyp`)) issues.push(`fxmanifest.lua de ${path.basename(res)} ne déclare pas data_file 'DLC_ITYP_REQUEST' 'stream/${name}.ytyp'.`);
      try {
        if (!new RegExp(`^\\s*ensure\\s+${path.basename(res)}\\b`, 'm').test(fs.readFileSync(serverCfg(), 'utf8'))) issues.push(`server.cfg ne démarre pas ${path.basename(res)} (ensure manquant).`);
      } catch { /* pas de server.cfg */ }
      let image = null;
      try { image = 'data:image/png;base64,' + fs.readFileSync(png).toString('base64'); } catch { /* pas d'aperçu */ }
      return {
        output: [
          `Diagnostic de ${name} (${dir}) :`,
          `taille réelle du maillage ${r.size.join(' x ')} m, ${r.verts} sommets, ${r.faces} faces, ${Math.round(r.inward * 100)} % de faces orientées vers l'intérieur, collision : ${r.bounds ? 'oui' : 'non'}.`,
          `Matériaux : ${r.materials.join(' ; ') || 'aucun'}.`,
          issues.length ? `PROBLÈMES TROUVÉS :\n- ${issues.join('\n- ')}` : 'Aucun problème détecté dans le fichier : vérifier le redémarrage du serveur et les erreurs de la console F8.',
          'Un rendu du modèle est affiché à l\'utilisateur.'
        ].join('\n'),
        summary: issues.length ? `${issues.length} problème(s)` : 'aucun problème',
        image
      };
    }
  },

  fivem_create_shell: {
    kind: 'write', label: 'Shell',
    // tâche finie une fois le shell construit (pièces + mobilier natif inclus), sauf modèles 3D fournis / mapping à faire
    // (« style ouvert », « cuisine ouverte » ne sont PAS des ouvertures de bâtiment)
    final: (a, ctx) => !/\.(skp|obj|fbx|glb|gltf)\b|mes (props|mod[eè]les)|mapping|\bouvr(ir|e le|e la|e un|e une)\b|ouverture dans/i.test(ctx?.request || ''),
    describe: (a) => `${a.label || a.id} (${a.type || 'appartement'} ${a.width}x${a.depth})`,
    preview: (a) => ({
      title: `Créer le shell ${a.label || a.id}`,
      body: `Type : ${a.type || 'appartement'} · ${a.width} x ${a.depth} x ${a.height || 3.2} m · ${(a.partitions || []).length} cloison(s)\nPlacement : ${a.placement === 'world' ? 'dans le monde (entrée à pied)' : 'sous la map, accès par TP'}\nEntrée (monde) : ${a.entry ? `${a.entry.x}, ${a.entry.y}, ${a.entry.z} (cap ${a.entry.heading || 0})` : '?'}\n→ zox_shells/stream/zox_shell_${safeName(a.id, '')}.ydr/.ytyp/_col.ybn + config_custom.lua + fxmanifest`
    }),
    validate: (a) => {
      for (const k of Object.keys(a)) if (k !== k.trim() && a[k.trim()] === undefined) { a[k.trim()] = a[k]; delete a[k]; }   // " depth" → depth
      safeName(a.id, '');
      for (const k of ['width', 'depth']) if (!(Number(a[k]) >= 3 && Number(a[k]) <= 80)) throw new Error(`${k} : entre 3 et 80 m`);
      if (a.height && !(Number(a.height) >= 2.4 && Number(a.height) <= 20)) throw new Error('height : entre 2.4 et 20 m');
      // INTÉRIEUR SEUL par défaut (accès /shell, logements) : un point d'entrée dans le monde n'est créé que si
      // l'utilisateur le demande explicitement (sinon une devanture apparaît n'importe où dans la ville)
      const e = a.entry;
      if (e && ![e.x, e.y, e.z].every((v) => Number.isFinite(Number(v)))) delete a.entry;
      else if (e && Math.abs(Number(e.x)) < 40 && Math.abs(Number(e.y)) < 40) delete a.entry;   // coordonnées locales : ignorées
      return true;
    },
    async run(a, ctx) {
      const id = safeName(a.id, '');
      const model = safeName(id, 'zox_shell_');
      let W = Number(a.width); let D = Number(a.depth); let H = Number(a.height) || 3.2;
      const wantsOutside = /entr[ée]e\s+(ext[ée]rieure|dans (le monde|la ville|la rue))|point d'entr[ée]e|portail|devanture|depuis la rue|porte dans le monde/i.test(`${ctx?.request || ''}`);
      const entry = a.entry && wantsOutside ? { x: Number(a.entry.x), y: Number(a.entry.y), z: Number(a.entry.z), heading: Number(a.entry.heading) || 0 } : null;
      const world = a.placement === 'world' && Array.isArray(a.coords) ? a.coords.map(Number) : await nextUnderSlot(id);
      let doorX = Number.isFinite(Number(a.door_x)) ? Number(a.door_x) : -W / 2 + 1.5;
      // PLAN AUTOMATIQUE : pièces, mezzanine, escalier, baies, éléments fixes + mobilier en props natifs,
      // déduits de la demande (le modèle n'invente aucune coordonnée)
      const want = shellplan.detect(`${ctx?.request || ''}\n${a.program || ''}\n${a.label || ''}`, a.type);
      const plan = a.layout === 'vide' ? null : shellplan.plan(want, { W, D, H, doorX: a.door_x });
      if (plan) { W = plan.W; D = plan.D; H = plan.H; doorX = plan.doorX; }
      const work = workDir('shell', id);
      const preview = path.join(work, 'apercu.png');
      const r = await runBlender('shell_build.py', {
        work, name: model, out: path.join(work, 'out'), tex: path.join(work, 'tex'),
        type: a.type || 'appartement', W, D, H, door: { x: doorX }, partitions: plan ? plan.geom.partitions : a.partitions || [], world, colors: a.colors || {},
        plan: plan ? plan.geom : null, preview,
        // textures (PNG générés par generate_texture ou photos) : sol, murs, plafond, plinthes, porte…
        textures: Object.fromEntries(Object.entries(a.textures && typeof a.textures === 'object' ? a.textures : {}).map(([k, v]) => [k, typeof v === 'string' && fs.existsSync(v) ? path.resolve(v) : null]).filter(([, v]) => v))
      }, { signal: ctx.signal });
      const stream = path.join(zoxDir(), 'zox_shells', 'stream');
      const changed = [];
      for (const f of r.files) {
        const dst = path.join(stream, f);
        await copyInto(ctx, path.join(work, 'out', f), dst);
        changed.push(dst);
      }
      await registerShell(ctx, { id, model, label: a.label || id, type: a.type || 'appartement', W, D, H, doorX: r.door[0], world, entry, blip: !!a.blip, propsLua: plan && plan.props.length ? shellplan.propsLua(plan.props) : '', doorsLua: plan && plan.doors.length ? shellplan.doorsLua(plan.doors) : '' });
      changed.push(CUSTOM_CFG(), path.join(zoxDir(), 'zox_shells', 'fxmanifest.lua'));
      let image = null;
      try { if (r.preview) image = 'data:image/png;base64,' + fs.readFileSync(r.preview).toString('base64'); } catch { /* pas d'aperçu */ }
      const rep = plan ? shellplan.report(want, plan) : null;
      const contenu = rep ? [
        `\nCONTENU CONSTRUIT (structure + éléments fixes dans le modèle, mobilier = ${plan.props.length} props GTA natifs avec collisions, posés par zox_shells) :`,
        ...rep.lines,
        plan.notes.length ? `Ajustements automatiques : ${plan.notes.join(' ; ')}.` : '',
        `Vérification demande → shell : ${rep.check.join(' · ')}`,
        rep.missing.length ? `NON CONSTRUIT (dis-le clairement à l'utilisateur, ne prétends pas que c'est fait) : ${rep.missing.join(', ')}.` : 'Tout ce qui est demandé est construit.',
        'Les meubles se retouchent en jeu : /shelldeco puis ALT sur l\'objet. Un aperçu du modèle est affiché à l\'utilisateur.'
      ].filter(Boolean).join('\n') : '';
      return {
        output: `Shell « ${a.label || id} » créé (${r.type}, ${W}x${D}x${H} m, ${r.partitions} cloison(s), ${r.lights} lumières, ${r.collisions || '?'} collisions). Posé ${a.placement === 'world' ? 'dans le monde' : 'sous la map'} en ${world.map((v) => v.toFixed(1)).join(', ')}. ${entry ? `Entrée : ALT/E en ${entry.x}, ${entry.y}, ${entry.z} → TP à l'intérieur ; sortie par la porte.` : 'INTÉRIEUR SEUL : aucun point d\'entrée dans le monde (accès par /shell ou par un logement) — ne parle pas de point d\'entrée extérieur.'} Config : zox_shells/config_custom.lua (Config.Shells.${id}). Redémarre le serveur (pas de ensure à chaud de zox_shells). COMMANDE EXACTE pour le visiter en jeu (staff) : /shell ${id} — donne-la telle quelle à l'utilisateur, avec ce nom exact (« ${id} »), jamais un autre nom.${contenu}`,
        summary: plan ? `${W}x${D}x${H} m, ${plan.props.length} meubles` : `${W}x${D} m`,
        changed,
        image
      };
    }
  },

  // sonde : OÙ sont les murs du bâtiment (avant de placer une ouverture)
  fivem_probe_building: {
    kind: 'read', label: 'Sonde bâtiment', readPaths: ['source_dir'],
    describe: (a) => `${a.ydr || ''} le long de ${a.axis || 'x'} à [${a.at}]`,
    async run(a, ctx) {
      if (/\.(skp|obj|fbx|stl|glb|gltf|ply|dae|blend)$/i.test(String(a.source_dir || a.ydr || ''))) throw new Error('Ce n\'est pas un bâtiment GTA : pour un modèle 3D (.skp, .obj, .fbx…) appelle DIRECTEMENT fivem_create_prop {source}.');
      if (!a.source_dir || !fs.existsSync(path.join(a.source_dir, String(a.ydr || '')))) throw new Error('source_dir + ydr : modèle extrait avec CodeWalker requis');
      if (!Array.isArray(a.entity) || a.entity.length !== 3) throw new Error('entity : position [x, y, z] de l\'entité (fichier .ymap)');
      if (!Array.isArray(a.at) || a.at.length !== 3) throw new Error('at : point [x, y, z] (monde) par lequel passe la ligne de sonde, à hauteur de la future ouverture');
      // façade demandée → axe et mur choisis ICI (GTA : +x = est, +y = nord) : le modèle n'a pas à raisonner l'orientation
      const FAC = { ouest: ['x', 'min'], west: ['x', 'min'], est: ['x', 'max'], east: ['x', 'max'], sud: ['y', 'min'], south: ['y', 'min'], nord: ['y', 'max'], north: ['y', 'max'] };
      const fac = FAC[String(a.facade || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')] || null;
      const axis = fac ? fac[0] : a.axis === 'y' ? 'y' : 'x';
      const r = await runBlender('mapping_probe.py', {
        work: workDir('probe', 'b'), src_dir: a.source_dir, ydr: a.ydr, entity: a.entity.map(Number), rotation: a.rotation || null,
        at: a.at.map(Number), axis, half: Number(a.half) || 2.0, zmin: a.zmin, zmax: a.zmax
      }, { signal: ctx.signal, timeoutMs: 4 * 60_000 });
      const other = axis === 'x' ? 'y' : 'x';
      const walls = r.walls || [];
      const list = walls.map(([s, e, n]) => `${axis} ${s}${e !== s ? ` → ${e}` : ''} (${n} sommets)`).join(' ; ');
      // façade donnée : mur extérieur de ce côté (le premier / dernier rencontré) et ouverture prête à l'emploi
      let ready = '';
      if (fac && walls.length) {
        const w = fac[1] === 'min' ? walls[0] : walls[walls.length - 1];
        const ai = axis === 'x' ? 0 : 1; const oi = 1 - ai;
        const width = Number(a.width) || 1.2; const height = Number(a.height) || 2.3;
        const min = [0, 0, Math.round((Number(a.at[2]) + 0.05) * 100) / 100];
        const max = [0, 0, Math.round((Number(a.at[2]) + height) * 100) / 100];
        min[ai] = Math.round((w[0] - 1) * 100) / 100; max[ai] = Math.round((w[1] + 1) * 100) / 100;
        min[oi] = Math.round((Number(a.at[oi]) - width / 2) * 100) / 100; max[oi] = Math.round((Number(a.at[oi]) + width / 2) * 100) / 100;
        ready = `\nOUVERTURE PRÊTE (façade ${a.facade}, mur ${axis} ${w[0]} → ${w[1]}) : {"min": [${min.join(', ')}], "max": [${max.join(', ')}]} — passe-la TELLE QUELLE dans openings de fivem_open_building.`;
      } else if (fac) ready = `\nAucun mur trouvé sur cette ligne : rapproche « at » de la façade ${a.facade} (dans les limites du modèle) et sonde à nouveau.`;
      return {
        output: `Limites du modèle (monde) : x ${r.bounds[0][0]} → ${r.bounds[1][0]}, y ${r.bounds[0][1]} → ${r.bounds[1][1]}, z ${r.bounds[0][2]} → ${r.bounds[1][2]}. Repère GTA : +x = est, +y = nord.\n`
          + `Surfaces (murs, façades) le long de ${axis}, à ${other} = ${a.at[axis === 'x' ? 1 : 0]} ± ${Number(a.half) || 2} : ${list || 'aucune'}.`
          + (ready || `\nPour une porte dans un de ces murs : rectangle ${axis} de (début du mur − 1) à (fin du mur + 1), ${other} = centre ± 0,6 (porte de 1,2 m), z = sol + 0,05 → sol + 2,3. Puis fivem_open_building.`),
        summary: `${walls.length} mur(s)`
      };
    }
  },

  fivem_open_building: {
    kind: 'write', label: 'Mapping', readPaths: ['source_dir'],
    // ouverture faite = demande faite (pas de shell / props non demandés ensuite), sauf si la demande les inclut
    final: (a, ctx) => !/shell|int[ée]rieur|meuble|mobilier|props?\b|d[ée]co/i.test(ctx?.request || ''),
    describe: (a) => `${a.ydr || ''} (${(a.openings || []).length} ouverture(s))`,
    preview: (a) => ({
      title: `Ouvrir le bâtiment ${a.ydr}`,
      body: `Source : ${a.source_dir}\nModèle : ${a.ydr}\nCollisions : ${(a.ybns || []).join(', ') || 'aucune'}\nOuvertures (monde) :\n${(a.openings || []).map((o) => `  [${o.min}] → [${o.max}]`).join('\n')}\n→ zox_shells/stream/mapping_${safeName(a.name || a.ydr.replace(/\.ydr$/i, ''), '')}/ (remplace les fichiers du jeu)`
    }),
    validate: (a) => {
      if (!a.source_dir || !fs.existsSync(a.source_dir)) throw new Error('source_dir : dossier des fichiers extraits avec CodeWalker introuvable');
      if (a.ydr && !fs.existsSync(path.join(a.source_dir, a.ydr))) throw new Error(`${a.ydr} absent de ${a.source_dir}`);
      if (!Array.isArray(a.openings) || !a.openings.length) throw new Error('openings : au moins un rectangle {min:[x,y,z], max:[x,y,z]} (coordonnées monde)');
      if (!Array.isArray(a.entity) || a.entity.length !== 3) throw new Error('entity : position [x, y, z] de l\'entité (fichier .ymap)');
      return true;
    },
    async run(a, ctx) {
      const name = safeName(a.name || String(a.ydr || 'batiment').replace(/\.ydr$/i, ''), '');
      const work = workDir('mapping', name);
      const openings = a.openings.map((o) => ({ min: o.min.map(Number).map((v, i) => Math.min(v, Number(o.max[i]))), max: o.max.map(Number).map((v, i) => Math.max(v, Number(o.min[i]))) }));
      const r = await runBlender('mapping_open.py', {
        work, name, src_dir: a.source_dir, ydr: a.ydr, ybns: a.ybns || [], entity: a.entity.map(Number), rotation: a.rotation || null, openings, out: path.join(work, 'out')
      }, { signal: ctx.signal });
      const total = Object.values(r.report).reduce((x, y) => x + y, 0);
      const fmtB = (b) => `x ${b[0][0]} → ${b[1][0]}, y ${b[0][1]} → ${b[1][1]}, z ${b[0][2]} → ${b[1][2]}`;
      const lim = Object.entries(r.bounds || {}).map(([k, b]) => `${k} : ${fmtB(b)}`).join(' ; ');
      // RIEN n'a été ouvert : surtout ne pas annoncer un succès (ni remplacer les fichiers du jeu par des copies identiques)
      if (!total) {
        throw new Error(`l'ouverture ne touche PAS le bâtiment (0 face retirée) : rien n'a été modifié. Limites réelles (coordonnées monde) : ${lim || 'inconnues'}. Ouverture demandée : ${openings.map((o) => `[${o.min}] → [${o.max}]`).join(' ; ')}. Vérifie la position de l'entité (.ymap) et place le rectangle DANS ces limites, à travers le mur, puis refais l'appel.`);
      }
      const dest = path.join(zoxDir(), 'zox_shells', 'stream', `mapping_${name}`);
      const changed = [];
      for (const f of r.files) {
        const dst = path.join(dest, f);
        await copyInto(ctx, path.join(work, 'out', f), dst);
        changed.push(dst);
      }
      return {
        output: `Bâtiment ouvert : ${Object.entries(r.report).map(([k, v]) => `${k} (${v} morceaux retirés)`).join(', ')}. Fichiers streamés dans ${dest} (ils remplacent ceux du jeu ; supprime ce dossier pour annuler).${r.warning ? ` ATTENTION : ${r.warning} — modèle et collision doivent être ouverts TOUS LES DEUX (sinon mur invisible ou trou sans collision) : corrige et refais l'appel. Limites : ${lim}` : ''} Redémarre le serveur.`,
        summary: `${Object.values(r.report).reduce((x, y) => x + y, 0)} morceaux`,
        changed
      };
    }
  }
};

async function status() {
  const exe = findBlender();
  refreshInventory();
  return {
    base: base(), baseOk: await require('../netfs').exists(serverCfg()), blender: exe, sollumz: exe ? sollumzInstalled(exe) : false,
    skppy: !!skppyDir(), zox: zoxDir()
  };
}

module.exports = { TOOLS, prompt, status, MODEL_EXT, salvageResource, findBlender, ensureAutoSql, findResources, vehicleResDir, debadgeTargets };
