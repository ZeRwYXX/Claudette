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
    log.warn(`Duplicate of zox_vehicules (${dup}): vehicles merged into ${main}, the rest set aside in ${bk}`);
    merged.push(`(duplicate ${dup} → ${bk})`);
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
  [/chaise|chair|silla|sedia|tabouret|stool|fauteuil|armchair/i, 'seat', [0.4, 1.3, 0.9]],
  [/canap[eé]|sofa|couch/i, 'sofa', [0.5, 1.2, 0.85]],
  [/\b(lit|bed|cama)\b|_lit|_bed/i, 'lit', [0.3, 1.5, 0.6]],
  [/porte|door|puerta/i, 'porte', [1.8, 2.8, 2.1]],
  [/armoire|wardrobe|placard|closet/i, 'armoire', [1.4, 2.7, 2.0]],
  [/frigo|fridge|r[eé]frig[eé]rateur/i, 'frigo', [1.2, 2.2, 1.8]],
  [/[eé]tag[eè]re|shelf|shelves|biblioth[eè]que|bookcase/i, 'shelf', [0.6, 2.8, 1.8]],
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
    log.info(`SketchUp reader copied to ${dest}`);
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
    blog.info('Blender or Sollumz missing: reinstalling automatically…');
    await require('../prereq').ensureBlender(null);
    exe = findBlender();
  }
  if (!exe) throw new Error('Blender couldn\'t be installed automatically (see the console, prerequisites scope).');
  if (!sollumzInstalled(exe)) throw new Error('Sollumz couldn\'t be reinstalled automatically (see the console, prerequisites scope).');
  const pst = require('../prereq').sollumzState(exe);
  if (!pst.pymateria) throw new Error('Sollumz\'s PyMateria component (.ydr / .ybn export) is waiting for its Cfx.re licence to be accepted: Settings → FiveM → “Accept the PyMateria licence”. Claudette then installs it by itself.');
  const dir = pyDir();
  const cfgFile = path.join(conf.work || os.tmpdir(), `cfg-${Date.now()}.json`);
  fs.writeFileSync(cfgFile, JSON.stringify(conf, null, 2));
  blog.info(`Blender ${path.basename(script)} : ${conf.name || conf.ydr || ''}`);
  return new Promise((resolve, reject) => {
    const child = spawn(exe, ['-b', '--python', path.join(dir, script), '--', cfgFile], { windowsHide: true });
    let out = '';
    let res = null;
    const timer = setTimeout(() => { child.kill(); reject(new Error('Blender: timed out (15 min).')); }, timeoutMs);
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
      reject(new Error(res?.error || `Blender failed (code ${code}). See the system console (blender scope).`));
    });
  });
}

// ---------------------------------------------------------------------------
// Intégration dans la base
// ---------------------------------------------------------------------------
const safeName = (s, prefix) => {
  const n = String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  if (!n) throw new Error('Invalid name');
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
  const line = `ensure ${res}   # added by Claudette`;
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
      "description 'ZOX: custom props (generated by Claudette with Blender + Sollumz)'",
      "version '1.0.0'",
      "this_is_a_map 'yes'",
      '',
      '-- the .ydr files in stream/ are streamed automatically; each .ytyp declares a model (archetype)',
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
  throw new Error('no free slot left under the map (change underOrigin in the FiveM settings)');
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
      '-- zox_shells: interiors generated by Claudette (the agent\'s Shell feature)',
      '-- Each [zox-devstudio:<id>] is regenerated by the app: change it here or ask the agent again.',
      '-- ============================================================================',
      ''
    ].join('\n');
  }
  const block = [
    `-- [zox-devstudio:${s.id}] ${s.label} (generated on ${new Date().toLocaleString(require('../i18n').lang)})`,
    `Config.Shells['${s.id}'] = {`,
    `    label = '${s.label.replace(/'/g, "\\'")}',`,
    `    model = '${s.model}',`,
    `    category = '${s.type}',`,
    '    near = true,   -- loads only nearby / at the entrance',
    `    coords = vec3(${fmt(s.world[0])}, ${fmt(s.world[1])}, ${fmt(s.world[2])}),   -- under the map (.ybn collision fixed here)`,
    '    heading = 0.0,',
    `    size = vec3(${fmt(s.W)}, ${fmt(s.D)}, ${fmt(s.H)}),`,
    `    entry = vec4(${fmt(s.doorX)}, ${fmt(-s.D / 2 + 1.2)}, 0.05, 0.0),   -- arrival: behind the door, facing the room`,
    `    exit = { coords = vec3(${fmt(s.doorX)}, ${fmt(-s.D / 2 + 0.45)}, 0.0), radius = 1.2 },   -- exit door (ALT or E)`,
    // point d'entrée DANS LE MONDE seulement s'il a été demandé (sinon intérieur seul : /shell, logements)
    ...(s.entry ? [
      '    portal = {',
      `        label = '${s.label.replace(/'/g, "\\'")}',`,
      `        outside = vec4(${fmt(s.entry.x)}, ${fmt(s.entry.y)}, ${fmt(s.entry.z)}, ${fmt(s.entry.heading || 0)}),   -- entrance in the world (ALT or E -> teleport)`,
      '        radius = 1.6,',
      s.blip ? '        blip = { sprite = 40, color = 3, scale = 0.7 },' : '        -- blip = { sprite = 40, color = 3, scale = 0.7 },',
      '    },'
    ] : ['    -- no outside entrance point: interior only (access through /shell or housing)']),
    ...(s.doorsLua ? [
      `    doorModel = { ${shellplan.DOOR_MODELS.map((m) => `'${m}'`).join(', ')} },   -- real GTA doors (first one present, ~1 m)`,
      // portes AUTOMATIQUES (figées, s'ouvrent à l'approche, synchronisées) : les portes physiques (realDoors)
      // ne tiennent pas sous la map (z < 0) — elles disparaissent
      ...(s.world && s.world[2] >= 0 && s.physicalDoors ? ['    realDoors = true,   -- physical doors: you push them, they swing and close again'] : ['    -- automatic doors: open when you come near, close after you pass']),
      '    doors = {',
      s.doorsLua,
      '    },'
    ] : []),
    ...(s.propsLua ? [
      '    -- furniture: native GTA props { {model, fallback...}, x, y, z (surface), heading (0 south, 90 east, 180 north, 270 west) }',
      '    -- adjust in game: /shelldeco then ALT on the object',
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
  'ADVANCED TEXTURES (never dull flat colours):',
  '- generate_texture {prompt (English, precise material: "polished white marble with grey veins", "dark oak parquet herringbone"…), size: 1024} WITHOUT path (the app stores the texture itself) for EACH surface (floor, walls, ceiling, skirting, door),',
  '  then pass the PNGs to fivem_create_shell via textures: {floor, wall, ceiling, base, door, accent} (absolute paths). Check the result with analyze_image.',
  '- Server signs / posters / logos: generate_image (transparent: true if needed); vehicle / props textures: generate_texture or edit_image.',
  'FURNITURE AND DECOR — EXISTING PROPS FIRST:',
  '  1) props ALREADY in the server (resources/[zox]/zox_props/stream, other stream folders: search_files glob "*.ydr") and known native GTA props (prop_*, v_res_*, v_ilev_*, apa_mp_h_*);',
  '  2) models provided by the user (.skp, .obj, .fbx, .glb… on the Desktop, Downloads, a cited folder) → fivem_create_prop;',
  '  3) object not found and no file provided: AI 3D MODELLING with fivem_ai_prop {precise English prompt, name, height} (text → image → textured 3D model → props, several minutes).',
  '- “Use the props in the apartment / the .skp files…”: hand the furniture to a SUB-SESSION specialised in props: delegate {title: "Furniture …", specialist: "props", task: precise list of furniture, source files, dimensions, room, locations in the shell\'s local coordinates}.',
  '  Batches of textures can also go to a sub-session with specialist "images". You then put the result together (shell + props + config).',
  '- NEVER DELETE what has already been created in the server (shells, props, previous mappings): only add or replace what\'s requested.',
  '- Show the plan in the Atelier (atelier op "diagram" or "steps": rooms, partitions, furniture) before starting the build when the project is big.'
];
/** RÈGLES ABSOLUES de tous les intérieurs (shells, mappings, déco) — demandées par l'utilisateur. */
const INTERIOR_RULES = [
  'ABSOLUTE RULES FOR INTERIORS (always, no exceptions):',
  '1. CLEAN AND SPACIOUS: never a cramped room; >= 1 m of walking space between furniture; nothing overlaps or goes through a wall, a table or another piece of furniture.',
  '2. FURNITURE = NATIVE GTA PROPS (apa_mp_h_*, ex_prop_*, v_res_*, ba_prop_*…), NEVER furniture modelled as blocks. Not found natively: fivem_ai_prop (AI modelling).',
  '3. REAL DOORS: every inner opening gets a real swinging GTA door (realDoors), never an empty hole.',
  '4. COLLISIONS EVERYWHERE: walls, floors, stairs, railings, furniture; the camera must never go through a wall or show the void.',
  '5. LIVED-IN, NOT EMPTY: rugs under living areas and tables, frames / gallery on the walls, filled shelves, plants, lamps; one accent wall (wood, marble) per living room.',
  '6. LIGHT: recessed spots + pendants / lamps; never a single neon in the middle; the underside of a mezzanine is lit.',
  '7. REALISTIC STAIRS: thick treads on steel stringers, steel or glass railing; never a solid block or saw-tooth steps.',
  '8. INTERIOR ONLY by default: no entrance point / shopfront in the city unless explicitly asked.',
  '9. CHECK before saying “done”: copy out the tool\'s BUILT CONTENT and NOT BUILT line, without making up or promising what doesn\'t exist.'
];

const PROMPTS = {
  scripts: [
    '## FIVEM FEATURE: SCRIPTS (ZOX / ESX resources)',
    `Base: ${'{BASE}'} (ESX Legacy 1.16 + ZOX suite). First read the docs (read_docs) and the neighbouring resources (search_files) to follow the conventions.`,
    '- Utilise zox_lib (Zox.menu, Zox.notify, Zox.callback, Zox.progress, Zox.input, Zox.textui), zox_target (API ox_target), zox_core (HasPermission), zox_inventory.',
    '- Server: ALWAYS validate source, distance, permission, amounts, cooldown (Zox.rateLimit). Never trust the client.',
    '- Optimisation: no permanent Wait(0) loop, Zox.point for zones, events rather than polling.',
    '- BEFORE writing a job / a business: read ONE ZOX resource that already does the same thing (search_files) to copy its real APIs: e.g. zox_caissonbar (target, 3D texts, society account, economy), zox_caissonos (job + account). Make up no table or function.',
    '- The base\'s standards, for EVERY script: ALT (zox_target) instead of E keys, zox_3dtext 3D texts, Zox.menu menus, amounts in F9 (zox_economy), a SETUP.md guide in the resource.',
    '- For a new resource: ONE fivem_create_resource call {"name": "zox_xxx", "description": "what the resource does, in detail", "files": ["config.lua", "client/main.lua", "server/main.lua", ...]}',
    '  Give only the LIST of paths: the app writes each file\'s code itself, the fxmanifest, and adds it to server.cfg. Never put code in the call.',
    '- To change an existing resource: read_file then edit_file.',
    '- 100% AUTOMATIC DATABASE: all the SQL (tables, job + grades, society account, items…) goes in sql/install.sql (add it to files).',
    '  The app adds server/_auto_sql.lua, which runs it BY ITSELF on the script\'s first start (and whenever the .sql changes):',
    '  the customer imports NOTHING by hand. Never say “import the SQL file”. Re-runnable queries required: CREATE TABLE IF NOT EXISTS,',
    '  INSERT IGNORE (jobs, addon_account, items…), job_grades via INSERT … SELECT … WHERE NOT EXISTS (no duplicates), ALTER TABLE … ADD COLUMN IF NOT EXISTS.',
    '- If the user talks about an existing script (“the phone”, “the garage”…): find it in the LIST OF RESOURCES below, then list_dir / read_file BEFORE answering. Never say “I can see it” without having read it.',
    '- PHONE APP (zox_phone): create a NEW resource (e.g. zox_taxiapp) with fivem_create_resource, files ["config.lua", "client/main.lua", "server/main.lua", "web/app.html", "web/app.css", "web/app.js"]. Expected behaviour:',
    '  fxmanifest.lua (ui_page non requis ; files { \'web/app.html\', \'web/app.css\', \'web/app.js\' } ; dependency \'zox_phone\'),',
    '  client/main.lua : AddEventHandler(\'onClientResourceStart\') → exports.zox_phone:AddApp({ id = \'taxi\', label = \'Taxi\', icon = \'fa-taxi\', color = \'#f5c518\', ui = \'nui://zox_taxiapp/web/app.html\', resource = GetCurrentResourceName() }),',
    '  web/app.html + app.css + app.js: full-screen page (iframe in the phone, dark iOS style). Communication: window.parent.postMessage({ zoxPhone: \'ready\' }, \'*\') then receive { zoxPhone: \'context\', number, theme, accent };',
    '  banner: postMessage({ zoxPhone: \'notify\', title, body }); close: postMessage({ zoxPhone: \'close\' }); messages from the Lua client via exports.zox_phone:SendAppMessage(id, data) → { zoxPhone: \'message\', data };',
    '  calls to the Lua client: fetch(\'https://zox_taxiapp/<callback>\', { method: \'POST\', body: JSON.stringify(data) }) + RegisterNUICallback on the client side; server/main.lua for the logic (job, payment validated server-side).',
    '  Suivi en direct (ilot dynamique) : exports.zox_phone:SetLiveActivity(id, { icon, color, title, text, eta, progress, steps, step }).'
  ],
  props: [
    '## FIVEM FEATURE: PROPS',
    'You turn a 3D model (.skp SketchUp, .obj, .fbx, .stl, .glb/.gltf, .ply, .dae, .blend) into a streamed FiveM props.',
    '- ONE fivem_create_prop {source, name} call. Do NOT send scale on the first try (.skp files are already converted to metres).',
    '- The props is added to the zox_props resource (created if needed) and to server.cfg.',
    '- The size is fixed automatically for common objects (table, chair, door...). If the user gives a size ("1 m tall", "2 m wide"), pass height or size in metres.',
    '- Only if the reported size is absurd (over 60 m), make the call again with height (realistic height in metres).',
    '- Then explain: the model name to look for in the zox_mapping editor (F9 > Mapping), and that the server must be restarted.',
    '- If fivem_create_prop succeeded, do NOT talk about diagnosis: the props is fine.',
    '- If the USER reports that a props DOESN\'T SHOW UP in game (invisible, only the selection box): call fivem_check_prop {name} (exact model name),',
    '  explain the PROBLEMS FOUND, then fix by regenerating the props with fivem_create_prop (same source and same name, no scale).',
    '- Missing or dull textures on the model: generate_texture for the material, or edit_image on the existing texture.',
    '- Furnishing a room: FIRST look for existing props (zox_props/stream, native GTA props) before creating any.',
    '- NO 3D file provided (“create me a props of …”, “model …”): fivem_ai_prop {prompt, name, height?} — the AI generates the 3D model itself',
    '  (prompt IN ENGLISH, a single object, material + colour + style: "modern walnut wood desk with black metal legs"). No scale. Long (several minutes): warn the user.',
    '  Object facing the wrong way: redo it with turn (-90, 0 or 180). Lacking detail: quality "qualite".'
  ],
  mapping: [
    '## FIVEM FEATURE: MAPPING (open a GTA building and create its interior)',
    'Method:',
    '1. Ask the user for the building (address / coordinates / ymap or IPL name) if they haven\'t given it.',
    '2. The building\'s files must be extracted with CodeWalker (RPF Explorer > right-click > Extract) into a folder: the model\'s .ydr,',
    '   the collision .ybn files (name_0.ybn, hi@name_0.ybn, ma@name_0.ybn) and the entity\'s position (in the .ymap, position field). Check with list_dir.',
    '3. BEFORE opening: fivem_probe_building {source_dir, ydr, entity, facade: "ouest"|"est"|"nord"|"sud" (west|east|north|south), at:[x,y,z] (near the future door, z = ground level)}:',
    '   the tool finds the outer wall of that facade and returns a READY OPENING {min, max}: pass it as is to fivem_open_building (recalculate nothing, don\'t choose the axis yourself).',
    '   (the model\'s bounds are NOT the walls: a facade can be several metres inside). Then place the rectangle through the wall found.',
    '   fivem_open_building {source_dir, ydr, ybns, entity, openings} : chaque ouverture = rectangle en coordonnees MONDE {min:[x,y,z], max:[x,y,z]}',
    '   If the tool answers “0 faces removed”, the opening is in the wrong place: probe again and fix it, NEVER say it\'s done.',
    '   (standard door: 1.2 m wide, 2.3 m tall, wall thickness + 0.5 m).',
    '4. For the interior behind the opening: fivem_create_shell with placement "world" and coords just behind the door (walk-in entrance, no teleport).',
    ...INTERIOR_RULES,
    ...COMMON_3D
  ],
  '3d': [
    '## FEATURE: AI 3D MODELLING (text → 3D, image → 3D)',
    '- DIMENSIONED PLAN, technical drawing, front/side view with dimensions, furniture or cabinet drawing: do NOT use generate_3d (the image AI doesn\'t read dimensions). Read the dimensions (convert to metres), then blender_model {name, script} with a precise bpy script (panels at their thickness, Boolean cut-outs, chamfers), look at the preview with analyze_image and fix it until it matches the plan. Unreadable dimension: take a plausible value and say so.',
    '- The user describes an object (text) or attaches a PHOTO / a render of an object: make ONE generate_3d call, then answer (path of the .glb, number of faces, textured or not).',
    '- NEVER describe a file, a face count or a texture you didn\'t receive in a <tool_result> : if the tool didn\'t run, there\'s no result.',
    '  * text: generate_3d {prompt} — translate the request into precise ENGLISH (type of object, shape, materials, colours, style, era). A single object, never a scene.',
    '  * attached image or image path: generate_3d {image: "path"} — the image\'s main object is cut out, then modelled. Add prompt only if the user specifies something.',
    '  * “max quality / very detailed”: quality "qualite" (slower). Otherwise leave the default.',
    '- The .glb is saved in Documents/Claudette/3d (unless a path is given). It opens in Blender or the Windows 3D Viewer.',
    '- If the user then wants to put it in game: fivem_create_prop {source: the .glb, name: "zox_prop_xxx", height}.',
    '- Do NOT generate an image alone (generate_image) when you\'re asked for 3D: generate_3d takes care of the reference image.'
  ],
  vehicules: [
    '## FIVEM FEATURE: VEHICLES (vehicle import: add-on, single-player DLC, replace)',
    'You import vehicles into the zox_vehicules resource. EVERYTHING is done by the app, including for a single-player DLC (dlc.rpf): automatic conversion into a FiveM resource.',
    '1. fivem_vehicle_analyze {source} on the archive / folder / dlc.rpf given by the user (attachment or path, e.g. Downloads).',
    '2. Go straight on:',
    '   - Do NOT ask the questions yourself: the app asks the user with buttons during the import (replace → add-on? remove the real brands?).',
    '3. fivem_vehicle_import {source, names?: {"old": "new"}, remove_brands?: bool, as_replace?: bool}.',
    '4. Sum up in 3-4 lines: spawn names, restart the server (or ensure zox_vehicules), and add it to the dealership (F9 > Dealerships).',
    'An imported vehicle doesn\'t spawn / “list the vehicles”: fivem_vehicle_check {} (diagnosis + repair + spawn names). NEVER create a zox_vehicules resource yourself (fivem_create_resource): it already exists.',
    'Remove the real brands (logos, tyres, gauges, calipers…: ban risk) from a vehicle already installed or from all of them: fivem_vehicle_debadge {vehicle?: "name" | "tous" (all), appliquer?: false to only analyse}. Then flag the remaining RISKS (real displayed / spawn names, encrypted files, textures from other games) without fixing them yourself.',
    'Never tell the user to use OpenIV / CodeWalker: the app reads the .rpf files itself.'
  ],
  shell: [
    '## FIVEM FEATURE: SHELL (custom interior under the map, reached by teleport)',
    'Types: garage, maison (house), appartement (apartment), labo (lab), bureau (office), entrepot (warehouse) (or custom with colors).',
    '- ONE fivem_create_shell call {id, label, type, width, depth, height, program}.',
    '  program = the FULL description of the requested rooms and equipment (copy the request: kitchen, island, bedrooms, bathroom, mezzanine, windows, beams...).',
    '  The APP builds EVERYTHING ITSELF from the request: partitions and doors, mezzanine + stairs + glass railing, picture windows, beams,',
    '  fixed kitchen / island / shower / bathtub, and ALL the furniture as native GTA props (sofas, beds, tables, chairs, lamps, plants) with collisions.',
    '  Do NOT send partitions for a described house / apartment (the automatic plan works them out). No made-up flat-colour textures.',
    '  Then: copy out to the user the BUILT CONTENT list and the NOT BUILT line exactly as the tool gives them, adding nothing.',
    '  EMPTY shell explicitly requested: layout "vide". As the furniture is already placed, do NOT start a furniture / props sub-session after the shell.',
    '  Very specific object requested that doesn\'t exist as a native props (e.g. “golden lion statue”, “wave-shaped bar”): fivem_ai_prop to model it with AI, then give its name (to place with /shelldeco).',
    '  INTERIOR ONLY BY DEFAULT: NO entry, ask for NO coordinates (access through /shell or housing). entry {x,y,z,heading} ONLY if the user',
    '  explicitly asks for an outside entrance point / a shopfront in the city.',
    '  Shell frame of reference: origin at the centre of the floor, front door on the south wall (y = -depth/2), +Y = back.',
    '- Recommended sizes (SPACIOUS): apartment 14x11, house 18x14, house with mezzanine 22x16, loft 20x14, 4-car garage 14x12x3.6, lab 14x10x3.4, office 14x11.',
    '- The shell is placed under the map (collision fixed), added to zox_shells (config_custom.lua). The server must be restarted.',
    ...INTERIOR_RULES,
    ...COMMON_3D
  ]
};

function prompt(mode) {
  if (!PROMPTS[mode]) return '';
  return [
    PROMPTS[mode].join('\n').replace('{BASE}', base()),
    'Before any change, announce in one line “Heads up: I\'m going to change … (automatic backup)”.',
    `ZOX resources: ${zoxDir()} · server.cfg: ${serverCfg()}`,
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
      text: lines.length ? `LIST OF THE SERVER'S RESOURCES (server.cfg):\n${lines.join('\n')}` : (dirs.size || cfgText !== null ? '' : 'FiveM base unreachable for now (network drive): tell the user if the task depends on it.')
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
  'LUA RULES (FiveM, Lua 5.4):',
  '- NO JavaScript syntax in Lua: no fetch, =>, .then, JSON.stringify, const, let, {} for blocks. Use json.encode / json.decode.',
  '- config.lua is loaded by shared_scripts: Config is GLOBAL. Never require(\'config\').',
  '- A global table of the resource (e.g. Taxi) must be CREATED before use: “Taxi = Taxi or {}” at the top of every file that writes function Taxi.xxx().',
  '- ESX, Zox, Eco are GLOBALS (shared_scripts @es_extended/imports.lua, @zox_lib/import.lua, @zox_economy/import.lua): never exports.zox_core:getESX(), exports.zox_economy:getEco(), exports.zox_lib:Zox().',
  '- ESX (global via @es_extended/imports.lua) cote serveur : local xPlayer = ESX.GetPlayerFromId(source) ; xPlayer.getMoney() ; xPlayer.removeMoney(n) ; xPlayer.addMoney(n) ;',
  '  xPlayer.getAccount(\'bank\').money ; xPlayer.removeAccountMoney(\'bank\', n) ; xPlayer.getJob().name ; xPlayer.getName() ; ESX.GetExtendedPlayers(\'job\', \'taxi\').',
  '- Zox (global via @zox_lib/import.lua) : client Zox.notify(\'Titre\', \'Message\', \'success\', 4000) ; serveur Zox.notify(src, { title = \'Titre\', message = \'Texte\', type = \'success\' }) ;',
  '  Zox.callback.register(\'nom\', function(source, ...) return valeur end) cote serveur ; local r = Zox.callback.await(\'nom\', ...) cote client.',
  '- Events : RegisterNetEvent(\'res:event\', function(...) end) ; TriggerServerEvent(\'res:event\', ...) ; TriggerClientEvent(\'res:event\', src, ...). Cote serveur, verifie TOUJOURS source, montants, distance.',
  '- NUI : RegisterNUICallback(\'nom\', function(data, cb) ... cb({ ok = true }) end) cote client ; en JS : fetch(\'https://<ressource>/nom\', { method: \'POST\', body: JSON.stringify(data) }).then(r => r.json()).',
  '- Positions : GetEntityCoords(PlayerPedId()) ; SetNewWaypoint(x, y) ; blips AddBlipForCoord ; vector3(x, y, z).',
  'SQL RULES (sql/install.sql, MariaDB, run AUTOMATICALLY on first start by server/_auto_sql.lua): no CREATE TABLE in the Lua;',
  '  requetes re-executables : CREATE TABLE IF NOT EXISTS ; INSERT IGNORE INTO jobs (name, label, whitelisted) VALUES (...) ; INSERT IGNORE INTO addon_account (name, label, shared) ;',
  '  INSERT INTO job_grades (job_name, grade, name, label, salary, skin_male, skin_female) SELECT \'taxi\', 0, \'recrue\', \'Recrue\', 200, \'{}\', \'{}\' FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM job_grades WHERE job_name = \'taxi\' AND grade = 0) ;',
  '  ALTER TABLE x ADD COLUMN IF NOT EXISTS ...; every query ends with “;”. On the Lua side, queries use MySQL.query.await / MySQL.insert.await with “?”.',
  'VERIFIED FACTS ABOUT THE ZOX BASE (read in its code; make up NO other table or function):',
  '- A BUSINESS\'S MONEY: there is NO esx_society table and no ESX.GetSocietyAccount. The account = esx_addonaccount “society_<job> » :',
  '  creation : INSERT IGNORE INTO addon_account (name, label, shared) VALUES (\'society_taxi\', \'Taxi\', 1) + INSERT INTO addon_account_data (account_name, money, owner) VALUES (\'society_taxi\', 0, NULL) si absent ;',
  '  utilisation serveur : local acc ; TriggerEvent(\'esx_addonaccount:getSharedAccount\', \'society_taxi\', function(a) acc = a end) ; acc.money ; acc.addMoney(n) ; acc.removeMoney(n).',
  '- JOB: jobs (name, label, whitelisted) and job_grades (job_name, grade, name, label, salary, skin_male, skin_female) tables; after inserting: if ESX.RefreshJobs then ESX.RefreshJobs() end; xPlayer.setJob(\'taxi\', grade); xPlayer.job.name / xPlayer.job.grade.',
  '- F9 ECONOMY (REQUIRED for any amount): shared_scripts { \'@es_extended/imports.lua\', \'@zox_lib/import.lua\', \'@zox_economy/import.lua\', \'config.lua\' };',
  '  serveur : Eco.Register({ [\'taxi.fare.base\'] = { 35, \'Prise en charge\', cat = \'reward\', group = \'Taxi\' }, [\'taxi.driver_pct\'] = { 60, \'Part chauffeur\', cat = \'reward\', group = \'Taxi\', unit = \'pct\', fixed = true } }) ;',
  '  read AT PAYMENT TIME: Eco.Reward(key, default) / Eco.Price / Eco.Fee / Eco.Pct(key, amount, default); client (display): Eco.Get(key, default). Never hard-coded prices in config.lua.',
  '- INTERACTIONS = ALT (zox_target, API ox_target) : exports.zox_target:addSphereZone({ coords = vec3(...), radius = 1.5, options = { { name = \'x\', icon = \'fa-solid fa-taxi\', label = \'...\', groups = \'taxi\', distance = 2.0, canInteract = function() return true end, onSelect = function() end } } }) ;',
  '  on an entity: exports.zox_target:addEntity(netId, options) / addLocalEntity(ped, options). No marker + E key.',
  '- 3D TEXT: exports.zox_3dtext:Create(\'id\', { coords = vec3(...), title = \'...\', text = \'...\', icon = \'fa-solid fa-...\', color = \'#f5c518\', style = \'modern\', distance = 6.0, scale = 0.75, key = \'ALT\', keyLabel = \'Open\' }); Remove(\'id\').',
  '- MENUS : Zox.menu.register(\'id\', { title = \'...\', subtitle = \'...\', position = \'top-left\' }, { { id = \'a\', label = \'...\', icon = \'fa-...\', description = \'...\', rightLabel = \'...\', onSelect = function(item, value) end } }) puis Zox.menu.open(\'id\') ;',
  '  types d\'items : button (defaut), info, separator, list (values = {...}), checkbox, slider, input. Saisie : local v = Zox.prompt(\'Titre\', \'Libelle\', defaut, { type = \'number\' }) ; Zox.confirm(titre, message) renvoie true/false.',
  '- Zox.closestPlayer(coords, radius) returns the SERVER ID of the nearest player (or nil). Zox.rateLimit(src, key, max, interval_IN_MS) returns true if allowed.',
  '- VEHICULE DE SERVICE (serveur, OneSync) : local veh = CreateVehicleServerSetter(joaat(model), \'automobile\', x, y, z, h) ; exports.zox_keys:GiveTemp(src, plaque) (cles) ; exports.zox_fuel:SetFuel(veh, 100) ;',
  '  renvoyer NetworkGetNetworkIdFromEntity(veh) au client (NetToVeh). Marquer : Entity(veh).state:set(\'monjob\', true, true).',
  '- Mission NPC: created CLIENT-SIDE (CreatePed(4, model, x, y, z, h, false, true)); the SERVER validates the mission (player position with GetEntityCoords(GetPlayerPed(src)), minimum time, anti-spam) and pays.',
  '- Custom blip: exports.zox_customblips:Apply(blip, \'key\') in a pcall. Staff logs: Zox.log(\'channel\', \'Title\', \'description\').',
  'WEB RULES: HTML that loads app.css and app.js; JS with no framework; polished dark theme (background #0b0b0f, cards #17171c, accent in the app\'s colour), system-ui font, full screen 100%.'
].join('\n');

/** Vérifie la syntaxe d'un fichier généré ; renvoie un message d'erreur ou null. */
function checkFile(rel, code) {
  const ext = path.extname(rel).toLowerCase();
  if (ext === '.lua') {
    const js = code.match(/=>|\.then\s*\(|\bfetch\s*\(|JSON\.stringify|^\s*(const|let)\s|\brequire\s*\(\s*['"]config['"]\s*\)|console\.log/m);
    if (js) return `JavaScript syntax in a Lua file (“${js[0].trim()}”). In Lua: json.encode, function(...) end, local, global Config.`;
    try {
      // extensions CfxLua tolérées par FiveM : `hash`, a += b
      const src = code.replace(/`[^`\n]*`/g, '0').replace(/([\w.\][]+)\s*([+\-*/])=(?!=)/g, '$1 = $1 $2');
      require('luaparse').parse(src, { luaVersion: '5.3', comments: false });
    } catch (e) {
      return `Lua syntax error: ${e.message}`;
    }
  } else if (ext === '.js') {
    try { new (require('vm').Script)(code, { filename: rel }); } catch (e) { return `JavaScript syntax error: ${e.message}`; }
  } else if (ext === '.html') {
    if (!/<html|<body|<div/i.test(code)) return 'Incomplete HTML';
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
    'You are an expert FiveM developer (ESX Legacy 1.16 + ZOX suite). You write ONE SINGLE file, COMPLETE and working, with no placeholders, no “...”, no TODO.',
    `Answer ONLY with the file's content in a single \`\`\`${lang} block. No explanation before or after.`,
    'Code comments in English. In-game interface text in the user\'s language. Modern, dark, polished style (iOS-inspired) for web files.',
    API_FACTS,
    PROMPTS.scripts.slice(0, 5).join('\n').replace('{BASE}', base())
  ].join('\n');
  const done = Object.entries(written).filter(([, c]) => c).map(([r, c]) => `--- ${r} ---\n${c.length > 2500 ? c.slice(0, 2500) + '\n[…]' : c}`).join('\n\n');
  const ref = referenceFor(a.name, rel);
  const prompt = [
    `FiveM resource: ${a.name} (folder resources/[zox]/${a.name}).`,
    `The user's request: ${(a.description || '').trim() || '(see below)'}`,
    ctx.request ? `Original message: ${ctx.request.split('\n\n### ')[0].slice(0, 1200)}` : '',
    `Resource files: ${plan.join(', ')}.`,
    phone ? `This is an APP for the zox_phone PHONE: client/main.lua registers it with exports.zox_phone:AddApp({ id = '${a.name.replace(/^zox_/, '').replace(/app$/, '') || 'app'}', label = '…', icon = 'fa-…', color = '#…', ui = 'nui://${a.name}/web/app.html', resource = GetCurrentResourceName() }); web/app.* is the page shown in the phone's iframe (postMessage zoxPhone ready/notify/close); calls to Lua go through fetch('https://${a.name}/<nom>', { method: 'POST', body: JSON.stringify(data) }) + RegisterNUICallback. Logic (money, job, rides) validated server-side.` : '',
    ref ? `REAL EXAMPLE that WORKS in this base (${ref.from}): copy EXACTLY its API calls (ESX, Zox, Eco, zox_target, zox_3dtext, society account, MySQL), not its job:\n\`\`\`${lang}\n${ref.code}\n\`\`\`` : '',
    done ? `Files already written (stay consistent with them: same event, callback and HTML id names):\n${done}` : '',
    `Now write the file ${rel} in full.`
  ].filter(Boolean).join('\n\n');
  let code = '';
  let best = '';
  let problem = '';
  for (let attempt = 0; attempt < 4; attempt++) {
    const p = problem
      ? `${prompt}\n\nYour previous version of ${rel} is REFUSED: ${problem}\nRefused version:\n\`\`\`${lang}\n${code.slice(0, 3500)}\n\`\`\`\nRewrite ${rel} in full, fixed.`
      : prompt;
    const out = await ctx.generate(system, p, ctx.signal);
    const blocks = [...out.matchAll(/```[\w-]*\s*\n([\s\S]*?)```/g)].map((m) => m[1]);
    code = (blocks.sort((x, y) => y.length - x.length)[0] ?? out.replace(/^```[\w-]*\s*\n?/, '').replace(/```\s*$/, '')).trim() + '\n';
    if (!realContent(rel, code)) { problem = 'empty or incomplete file'; continue; }
    problem = checkFile(rel, code) || '';
    if (!problem) {
      // vérificateur complet (SQL dans le Lua, encodage, HTML/CSS/JSON…)
      code = require('../checker').fixMojibake(code);
      // chemin réel dans la ressource : les vérifications entre fichiers (tables, events, exports) voient les fichiers déjà écrits
      const errs = (await require('../checker').checkText(path.join(zoxDir(), a.name, rel), code)).filter((i) => i.level === 'error' && !/introuvable/.test(i.msg));
      if (errs.length) problem = errs.slice(0, 5).map((i) => `line ${i.line}: ${i.msg}`).join(' ; ');
    }
    if (!problem) return code;
    log.warn(`${rel} refused (try ${attempt + 1}): ${problem}`);
    ctx.emit({ type: 'stage', stage: 'gen', label: `Fixing ${rel} (${problem.slice(0, 60)})` });
    best = code;
  }
  throw new Error(`Couldn't write ${rel} without errors after 4 tries: ${problem}${best ? '' : ''}`);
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
  return `-- ${AUTO_SQL} — generated by Claudette: installs the resource's database AUTOMATICALLY
-- at startup (first start, then whenever an SQL file changes). No manual import.
-- The queries can be re-run (IF NOT EXISTS, INSERT IGNORE…); a query already applied is skipped.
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
                print(('^2[%s] Base de données installée automatiquement (%s : %d requête(s)%s)^0'):format(RES, file, ok, ko > 0 and (', ' .. ko .. ' error(s)') or ''))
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
  log.info(`Automatic SQL: ${path.basename(resDir)} (${sqls.join(', ')})`);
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
  if (!models.length) throw new Error(`No 3D model (.fbx, .obj, .glb, .skp…) in ${path.basename(src)}. It isn't a props.`);
  const rank = (f) => MODEL_RANK.indexOf(path.extname(f).slice(1).toLowerCase());
  models.sort((a, b) => rank(a) - rank(b) || fs.statSync(b).size - fs.statSync(a).size);
  return models[0];
}

const TOOLS = {
  fivem_create_resource: {
    kind: 'write', label: 'FiveM resource',
    describe: (a) => `${a.name} (${Object.keys(a.files || {}).length} files)`,
    preview: (a) => ({
      title: `Create the resource ${a.name}`,
      body: `${path.join(zoxDir(), String(a.name || ''))}\n${Object.keys(a.files || {}).map((f) => '  + ' + f).join('\n')}${a.ensure === false ? '' : `\nserver.cfg : ensure ${a.name}`}`
    }),
    validate: (a) => {
      { const TYPE_EN = { house: 'maison', home: 'maison', apartment: 'appartement', flat: 'appartement', lab: 'labo', laboratory: 'labo', office: 'bureau', warehouse: 'entrepot' }; if (a && typeof a.type === 'string' && TYPE_EN[a.type.toLowerCase()]) a.type = TYPE_EN[a.type.toLowerCase()]; if (a && a.layout === 'empty') a.layout = 'empty'; }
      if (!/^[a-z0-9_-]{3,40}$/i.test(String(a.name || ''))) throw new Error('name: 3 to 40 characters (letters, digits, _ -)');
      a.files = normalizeFiles(a);
      for (const rel of Object.keys(a.files)) if (rel.includes('..') || path.isAbsolute(rel) || !/^[\w./-]+$/.test(rel)) throw new Error(`Forbidden path: ${rel}`);
      return files.assertAllowed(path.join(zoxDir(), a.name));
    },
    async run(a, ctx) {
      const dir = path.join(zoxDir(), a.name);
      // une ressource du même nom ailleurs = FiveM n'en charge qu'une (l'autre devient invisible) : jamais de doublon
      const other = findResources(a.name).filter((d) => path.resolve(d).toLowerCase() !== path.resolve(dir).toLowerCase());
      if (other.length) {
        throw new Error(`The resource “${a.name}” already exists: ${other[0]}. Do NOT create a second one (FiveM would only load one, the other would stop working): change the existing one with read_file / edit_file${a.name === 'zox_vehicules' ? ', or use fivem_vehicle_check to diagnose the vehicles' : ''}.`);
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
        if (!ctx.generate) throw new Error(`Missing content for ${rel}`);
        ctx.emit({ type: 'stage', stage: 'gen', label: `Writing ${rel} (${generated.length + 1}/${toWrite})` });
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
      try { for (const f of await ensureAutoSql(dir, ctx)) if (!changed.includes(f)) changed.push(f); } catch (e) { log.warn(`Automatic SQL: ${e.message}`); }
      let added = false;
      if (a.ensure !== false) added = await ensureInCfg(ctx, a.name, a.after);
      if (added) changed.push(serverCfg());
      log.info(`Resource ${a.name} created (${changed.length} files)`);
      return { output: `Resource ${a.name} created in ${dir}: ${Object.keys(a.files).join(', ')}${added ? `. Added to server.cfg (ensure ${a.name})` : ''}. Restart the server or run “refresh” then “ensure ${a.name}”. Answer now WITHOUT code: in 3-5 lines, what the resource does (features) and how to use it in game.`, summary: `${Object.keys(a.files).length} files`, changed };
    }
  },

  fivem_create_prop: {
    kind: 'write', label: 'Props', readPaths: ['source'],
    describe: (a) => `${path.basename(String(a.source || ''))} → ${a.name}`,
    preview: (a) => ({ title: `Create the props ${a.name}`, body: `Model: ${a.source}\n→ ${path.join(zoxDir(), 'zox_props', 'stream')}\\${safeName(a.name, '')}.ydr + .ytyp\nCollision: ${a.collision || 'mesh'}${a.scale ? ` · scale ×${a.scale}` : ''}\nzox_props/fxmanifest.lua + server.cfg (ensure zox_props)` }),
    validate: (a) => {
      if (!MODEL_EXT.test(String(a.source || '')) && !PROP_ARCHIVE_EXT.test(String(a.source || ''))) throw new Error('source: a .skp, .obj, .fbx, .stl, .glb, .gltf, .ply, .dae, .blend file (or a .zip/.rar/.7z archive containing one)');
      if (!fs.existsSync(a.source)) throw new Error(`File not found: ${a.source}`);
      safeName(a.name, '');
      return true;
    },
    async run(a, ctx) {
      const name = safeName(a.name, 'zox_prop_');
      let src = a.source;
      if (PROP_ARCHIVE_EXT.test(src)) {
        ctx.emit?.({ type: 'stage', stage: 'x', label: `Extracting ${path.basename(src)}` });
        src = await modelFromArchive(src, name);
        log.info(`Props ${name}: model found in the archive → ${src}`);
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
      } catch (e) { log.warn(`Props preview: ${e.message}`); }
      const ignored = Number(a.scale) && Number(a.scale) !== 1 && r.scale === 1 && !r.auto;
      return {
        output: `EXACT SPAWN NAME (copy it as is, all lowercase, never the source file's name): ${name}\nProps “${name}” created: ${r.size.join(' x ')} m (L x W x H), ${r.faces} faces, ${r.materials} material(s) including ${r.textures || 0} image texture(s), collision ${r.collision}.${ignored ? ` (scale ×${a.scale} ignored: it made the props microscopic)` : ''}${r.auto ? ` Unrealistic source file size (${r.auto.from} m tall for a ${r.auto.kind}): brought down to ${r.auto.to} m tall. If the user wants another size: redo it with height (m).` : ''} Files: ${r.files.join(', ')} in zox_props/stream. Rendered preview shown to the user. To place it: restart the server then F9 > Mapping, search for “${name}”.${Math.max(...r.size) > 60 ? ' WARNING: over 60 m, the scale is surely wrong (redo it with scale 0.01).' : ' SUCCESS: the props is ready. Answer now in 2-3 lines (spawn name “${name}” written EXACTLY like this, restart the server, F9 > Mapping) without <tool>, without offering a diagnosis.'}`,
        summary: `${r.size.map((v) => v.toFixed(2)).join('×')} m`,
        changed,
        image
      };
    }
  },

  // MODÉLISATION 3D PAR IA : texte → image (IA locale) → maillage 3D (TripoSR) → texture cuite → props FiveM
  fivem_ai_prop: {
    kind: 'write', label: 'AI 3D model',
    describe: (a) => `${a.name} — ${String(a.prompt || '').slice(0, 60)}`,
    preview: (a) => ({
      title: `Model “${a.name}” with AI`,
      body: `${a.prompt}\nText → image (AI) → 3D model (TripoSR) → texture → FiveM props (zox_props)${a.height ? `\nHeight: ${a.height} m` : ''}\nFirst use: the 3D engine installs itself (≈ 6 GB, only once, several minutes).`
    }),
    validate: (a) => {
      if (!String(a.prompt || '').trim()) throw new Error('prompt: precise description of the object, in English (material, colour, style)');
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
          output: `3D MODEL GENERATED BY AI (Hunyuan3D-2: ${m.info}). Starting image: ${m.image}. Model: ${m.path}. Height: ${height} m.\n${r.output}`,
          summary: `${r.summary} (IA)`,
          model3d: m.path
        };
      }
      stage('3D engine: checking');
      const p = await prereq.ensure3d(stage);
      const name = safeName(a.name, 'zox_prop_');
      const work = workDir('ia3d', name);
      // 1. image de concept, détourée (le modèle 3D est reconstruit à partir d'elle)
      const img = await require('../imagegen').generate({
        prompt: `${a.prompt}, the whole object seen from the front at a three-quarter angle, slightly from above, realistic materials`,
        out: path.join(work, 'concept.png'), width: 1024, height: 1024, transparent: true,
        quality: a.quality === 'qualite' ? 'qualite' : 'rapide', seed: a.seed
      }, (s, n, what) => stage(s ? `Model image: step ${s}/${n}` : what === 'detourage' ? 'Cutting out the image' : 'Model image'), ctx.signal);
      // 2. reconstruction 3D (TripoSR, carte graphique si disponible)
      const ply = path.join(work, 'ia_brut.ply');
      const cfgFile = path.join(work, 'tsr.json');
      fs.writeFileSync(cfgFile, JSON.stringify({ src: p.src, weights: p.weights, image: img.path, out: ply, resolution: Number(a.resolution) || 256 }));
      let res = null;
      try {
        await prereq.runCmd(p.py, [path.join(pyDir(), 'triposr_run.py'), cfgFile], {
          env: { HF_HOME: p.hf }, timeoutMs: 45 * 60_000, signal: ctx.signal,
          onLine: (l) => {
            if (l.startsWith('STEP ')) stage(`3D model: ${l.slice(6)}`);
            else if (l.startsWith('RESULT ')) { try { res = JSON.parse(l.slice(7)); } catch { /* */ } }
          }
        });
      } catch (e) { throw new Error(res && res.error ? `TripoSR : ${res.error}` : `TripoSR : ${e.message.split('\n').slice(-3).join(' ')}`); }
      if (!res || !res.ok || !fs.existsSync(ply)) throw new Error(`TripoSR : ${res?.error || 'no mesh produced'}`);
      // 3. nettoyage + orientation + échelle + texture cuite (Blender)
      const exp = expectedHeight(`${a.name} ${a.prompt}`);
      const height = Number(a.height) > 0 ? Number(a.height) : exp ? exp.typical : 1.0;
      stage('Cleaning the model and baking the texture');
      const glb = path.join(work, `${name}_ia.glb`);
      await runBlender('ai3d_bake.py', { work, ply, out: glb, tex_size: 1024, faces: Number(a.faces) || 12000, height, turn: Number.isFinite(Number(a.turn)) ? Number(a.turn) : 90 }, { signal: ctx.signal, timeoutMs: 20 * 60_000 });
      // 4. props FiveM (même chaîne que les modèles fournis : .ydr + collision + .ytyp + zox_props)
      const r = await TOOLS.fivem_create_prop.run({ source: glb, name: a.name, height, collision: a.collision || 'mesh' }, ctx);
      return {
        ...r,
        output: `3D MODEL GENERATED BY AI (text → image → TripoSR in ${res.seconds} s on ${String(res.device).startsWith('cuda') ? 'the graphics card' : 'the processor'}, ${res.faces} faces before reduction). Starting image: ${img.path}. Height: ${height} m.\n${r.output}\nIf the object faces the wrong way, make the call again with turn (90 by default; try -90, 0 or 180). For more detail: quality "qualite".`,
        summary: `${r.summary} (IA)`
      };
    }
  },

  // ------------------------------------------------------------------ véhicules
  fivem_vehicle_analyze: {
    kind: 'read', label: 'Vehicle analysis', readPaths: ['source'],
    describe: (a) => path.basename(String(a.source || '')),
    async run(a) {
      const r = await require('./vehicles').analyze(a.source);
      const TYPE = {
        dlc: 'Single-player DLC (dlc.rpf): add-on, automatic FiveM conversion',
        addon: 'add-on (vehicles.meta fourni)',
        fivem: 'FiveM resource already ready',
        replace: 'REPLACES a game vehicle (no vehicles.meta): it would overwrite the original model for everyone',
        inconnu: 'no vehicle recognised'
      };
      const lines = [
        `Source : ${a.source} (${r.sizeMb} Mo)`,
        `Type : ${TYPE[r.type]}`,
        `Vehicles: ${r.vehicles.map((v) => `${v.model}${v.kind ? ` [${v.kind.toUpperCase()}]` : ''}${v.label ? ` « ${v.label} »` : ''}${v.make ? ` (brand ${v.make})` : ''}`).join(' ; ') || 'none'}`,
        `Streamed files: ${r.stream} (including ${r.mods} tuning parts) · engine sound: ${r.audio.length ? 'oui' : 'non'} · kits: ${r.kits.join(', ') || 'none'}`,
        r.brands.length
          ? `REAL BRANDS FOUND: ${r.brands.slice(0, 12).map((b) => `« ${b.text} » (${b.where}${b.gta ? ` → ${b.gta}` : ''})`).join(' ; ')}${r.logoTextures.length ? ` · logo textures: ${r.logoTextures.slice(0, 8).map((t) => `${t.texture} (${t.ytd})`).join(', ')}` : ''}`
          : 'Real brands: none found (names, brand, textures).',
        r.notes.length ? `Notes: ${r.notes.join(' ; ')}` : ''
      ].filter(Boolean);
      const ask = [];
      if (r.type === 'replace') ask.push(`It REPLACES “${r.replaced.join(', ')}”: ASK the user whether they want to convert it into an ADD-ON (new spawn name, e.g. ${r.replaced[0]}z — the original vehicle stays in the game) or install it as is, as a replacement.`);
      if (r.brands.length) ask.push('REAL BRANDS are present: ASK the user whether to remove them (brand and names replaced by the GTA equivalents, logos erased from the textures).');
      lines.push(ask.length
        ? 'Start fivem_vehicle_import {source} NOW: the APP itself asks the user these questions with buttons (don\'t ask them yourself, don\'t pass remove_brands / as_replace).'
        : 'Lance directement fivem_vehicle_import {source}.');
      return { output: lines.join('\n'), summary: `${r.type} · ${r.vehicles.length} vehicle(s)${r.brands.length ? ' · real brands' : ''}`, gallery: r.gallery || [] };
    }
  },

  fivem_vehicle_import: {
    kind: 'write', label: 'Vehicle import', readPaths: ['source'], final: true,
    describe: (a) => `${path.basename(String(a.source || ''))} → zox_vehicules`,
    preview: (a) => ({ title: 'Import a vehicle', body: `${a.source}\n→ ${path.join(zoxDir(), 'zox_vehicules')}\n${a.as_replace ? 'Installed as a REPLACEMENT (overwrites the game\'s model)' : 'Installed as an add-on'}${a.remove_brands ? ' · real brands removed' : ''}\nfxmanifest + server.cfg (ensure zox_vehicules)` }),
    validate: (a) => {
      if (!a.source || !fs.existsSync(String(a.source))) throw new Error(`Source not found: ${a.source}`);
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
        ctx.emit?.({ type: 'stage', stage: 'vehicle', label: 'Re-import: previous answers reused' });
      } else if (an.type !== 'replace') a.as_replace = false; // paramètre absurde du modèle : ignoré
      else {
        const suggested = Object.values(a.names || {})[0] || `${an.replaced[0]}z`.slice(0, 11);
        const convert = await ask(
          `“${an.replaced.join(', ')}” is a REPLACEMENT`,
          `This mod overwrites the game's “${an.replaced.join(', ')}” vehicle for everyone.\nConvert it into an add-on? It will have its own spawn name (${suggested}) and the original vehicle stays in the game.`,
          `Convert to add-on (${suggested})`, 'Keep as a replacement'
        );
        a.as_replace = !convert;
        if (convert) a.names = { [an.replaced[0]]: suggested };
      }
      if (prev) { /* déjà décidé lors du premier import */ } else if (an.brands.length) {
        const list = [...new Set(an.brands.map((b) => `${b.brand.toUpperCase()}${b.gta ? ` → ${b.gta}` : ''}`))].slice(0, 6).join(', ');
        const where = [...new Set(an.brands.map((b) => b.where.replace(/ \S+\.ytd$/, '')))].slice(0, 5).join(', ');
        a.remove_brands = await ask(
          'Real brands found',
          `${list}\nPresent in: ${where}${an.logoTextures.length ? ` (${an.logoTextures.length} logo texture(s))` : ''}.\nRemove them? Brand and names replaced by the GTA equivalents; logo textures (checked one by one) are replaced by neutral textures, the 3D model isn't touched. Originals and report saved.`,
          'Remove the brands', 'Keep the brands'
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
            title: `The name “${v.model}” contains the brand ${b.brand.toUpperCase()}`,
            body: 'New spawn name (letters and digits, 11 characters max):',
            yes: 'Rename', no: 'Keep this name'
          });
          const clean = typeof answer === 'string' ? answer.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 11) : '';
          if (clean && clean !== v.model && /^[a-z]/.test(clean)) a.names[v.model] = clean;
        }
      }
      memo.set({ as_replace: !!a.as_replace, remove_brands: !!a.remove_brands, names: a.names || {} });
      ctx.emit?.({ type: 'stage', stage: 'vehicle', label: 'Converting the vehicle' });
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
          const done = d.report.filter((x) => /replaced|area painted/.test(x.action));
          r.cleared = [...new Set(done.map((x) => `${x.file} → ${x.texture}`))];
          r.logoBackup = d.backupRoot;
          if (d.risks.length || d.encrypted.length) r.moved = [...(r.moved || []), `RISKS (to go over with the user, not fixed): ${[...d.risks, ...d.encrypted.map((x) => `${x} encrypted`)].join(' ; ')}`];
          const todo = d.report.filter((x) => /to check|to do|error|cancelled/.test(x.action));
          if (todo.length) r.moved = [...(r.moved || []), `brands to redo: ${todo.slice(0, 10).map((x) => `${x.texture} (${x.detail})`).join(' ; ')}`];
        } catch (e) { if (e.name === 'AbortError') throw e; log.warn(`Brand removal: ${e.message}`); }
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
      if (audit.fixed.length) r.moved = [...(r.moved || []), ...audit.fixed.map((f) => `names fixed: ${f}`)];
      if (where.merged.length) r.moved = [...(r.moved || []), `zox_vehicules duplicates merged: ${where.merged.join(', ')}`];
      const broken = audit.missing.length ? ` WARNING: model(s) with no 3D file, they won't spawn: ${audit.missing.join(', ')}.` : '';
      const spawn = r.vehicles.map((v) => v.model).join(', ');
      return {
        output: `Vehicle(s) imported into ${r.dir}: ${r.vehicles.map((v) => `${v.model} « ${v.label} »`).join(' ; ')}. ${r.written.length} files (stream, data, sound).${r.cleared.length ? ` Brand logos removed (textures replaced, 3D model intact): ${r.cleared.join(', ')}.` : ''}${r.logoBackup ? ` Originals + rapport.csv: ${r.logoBackup}. After the restart, clear the client's FiveM cache (FiveM Application Data\\data\\cache) to see the change.` : ''}${r.shrunk?.length ? ` Textures too heavy for FiveM lightened: ${r.shrunk.join(' ; ')}.` : ''}${r.moved?.length ? ` Old duplicate import set aside: ${r.moved.join(' ; ')}.` : ''}${a.remove_brands ? ' Real brands replaced by the GTA equivalents.' : ''}${added ? ' Added to server.cfg (ensure zox_vehicules).' : ''} To test: restart the server (or “refresh” then “ensure zox_vehicules”), then spawn in game: ${spawn}. To sell it: add it to the zox_vehicleshop catalogue (F9 > Dealerships).${broken} Answer in 3-4 simple lines (spawn names, restart, dealership), without <tool>.`,
        summary: `${r.vehicles.length} vehicle(s) · ${r.written.length} files`,
        done: `It's installed: ${r.vehicles.map((v) => `**${v.label || v.model}** (spawn : \`${v.model}\`)`).join(', ')} in **zox_vehicules**${r.cleared.length ? `, logos erased (${r.cleared.length})` : ''}.${r.moved?.length ? `\n\nOld duplicate import set aside: ${r.moved.join(' ; ')}.` : ''}${r.shrunk?.length ? `\n\nTextures too heavy for FiveM lightened: ${r.shrunk.join(' ; ')}.` : ''}\n\nRestart the server (or \`refresh\` then \`ensure zox_vehicules\`) to get it in game, then add it to the dealership in F9 > Dealerships.`,
        changed: changed.slice(0, 40)
      };
    }
  },

  fivem_vehicle_debadge: {
    kind: 'write', label: 'Brand removal',
    describe: (a) => `vehicles: ${a.vehicle || 'tous'}`,
    preview: (a) => ({ title: 'Remove real brands from vehicles', body: `Vehicle(s): ${a.vehicle || 'tous'}\nCodeWalker (gen9) + vision: logos, tyre sidewalls, gauges, calipers, rims…\nWorks on local copies; originals backed up in _backups; rapport.csv.\n${a.appliquer === false ? 'Analysis only (nothing is replaced).' : 'The changed files replace those in stream/.'}` }),
    async run(a, ctx) {
      const D = require('./debadge');
      const list = debadgeTargets();
      const want = String(a.vehicle || a.vehicule || 'tous').toLowerCase();
      const pick = /^(tous|all|\*|)$/.test(want) ? list : list.filter((v) => v.name.toLowerCase() === want || v.name.toLowerCase().includes(want));
      if (!pick.length) throw new Error(`No vehicle “${want}”. Vehicles found: ${list.map((v) => v.name).join(', ')}`);
      const see = (file, prompt) => require('../vision').askJson(file, prompt, { http: require('../ollama').http, signal: ctx.signal });
      const onProgress = (label) => ctx.emit?.({ type: 'stage', stage: 'vehicle', label });
      const r = await D.run(pick, { base: base(), see, apply: a.appliquer !== false && a.apply !== false, onProgress, signal: ctx.signal });
      const rows = r.report;
      const done = rows.filter((x) => /replaced|area painted/.test(x.action));
      const todo = rows.filter((x) => /to check|to do|error|cancelled/.test(x.action));
      const lines = [
        `${pick.length} vehicle(s) processed with CodeWalker (${r.codewalker})${r.python ? '' : ' — Python + Pillow missing: atlas areas aren\'t painted'}.`,
        `${done.length} texture(s) processed: ${[...new Set(done.map((x) => `${x.vehicle}/${x.texture}`))].slice(0, 40).join(', ') || 'none'}.`,
        todo.length ? `To redo: ${todo.slice(0, 15).map((x) => `${x.vehicle}/${x.file} ${x.texture} (${x.action} : ${x.detail})`).join(' ; ')}.` : '',
        r.encrypted.length ? `ENCRYPTED files (can't be changed, brands can't be checked): ${r.encrypted.join(', ')}.` : '',
        r.backupRoot ? `Originals + rapport.csv${r.risks.length ? ' + risques.txt' : ''}: ${r.backupRoot}.` : 'Analysis only: nothing was changed.',
        r.risks.length ? `RISKS TO FLAG (don't fix them without the user): ${r.risks.slice(0, 25).join(' ; ')}.` : '',
        'Then: restart the server, clear the client\'s FiveM cache, check in game (outside, wheels, inside, gauges, engine). Removing logos doesn\'t make a licensed vehicle risk-free: the safest is still GTA-style vehicles.'
      ].filter(Boolean);
      return { output: `${lines.join('\n')}\nSum up in a few lines for the user, clearly flagging the remaining risks.`, summary: `${done.length} texture(s) · ${pick.length} vehicle(s)`, changed: r.changed.slice(0, 40) };
    }
  },

  fivem_vehicle_check: {
    kind: 'write', label: 'Vehicle diagnosis',
    describe: () => 'zox_vehicules',
    preview: () => ({ title: 'Diagnose the vehicles', body: 'Checks zox_vehicules: duplicate resources (merged), models with no 3D file (renamed if possible), server.cfg. Nothing is deleted: duplicates go to _sauvegardes.' }),
    async run(a, ctx) {
      const V = require('./vehicles');
      const where = vehicleResDir();
      if (!fs.existsSync(where.dir)) throw new Error('No zox_vehicules resource: import a vehicle first (fivem_vehicle_import).');
      const rows = V.auditAll(where.dir);
      let cfgOk = false;
      try { cfgOk = /^\s*(ensure|start)\s+zox_vehicules\b/m.test(fs.readFileSync(path.join(base(), 'server.cfg'), 'utf8')); } catch { /* */ }
      if (!cfgOk) { try { cfgOk = await ensureInCfg(ctx, 'zox_vehicules', 'zox_vehicleshop'); } catch (e) { log.warn(`server.cfg : ${e.message}`); } }
      const ok = rows.filter((r) => r.models.length && !r.missing.length && !r.note);
      const spawn = ok.flatMap((r) => r.models);
      const problems = rows.filter((r) => r.missing.length || r.note);
      const lines = [
        `Resource: ${where.dir}`,
        where.merged.length ? `zox_vehicules duplicates found and merged (FiveM only loaded one, hence the vehicles that didn't spawn): ${where.merged.join(', ')}` : 'No duplicate resource.',
        `server.cfg : ${cfgOk ? 'ensure zox_vehicules present' : 'ensure zox_vehicules MISSING'}`,
        ...rows.filter((r) => r.fixed.length).map((r) => `Repaired ${r.pack}: ${r.fixed.join(' ; ')}`),
        `Working spawn names (${spawn.length}): ${spawn.join(', ') || 'none'}`,
        ...problems.map((r) => `Problem ${r.pack}: ${r.note || `model(s) with no 3D file: ${r.missing.join(', ')}${r.orphans.length ? ` (files present: ${r.orphans.join(', ')})` : ''}`}`),
        'Then: restart the server (or “refresh” then “restart zox_vehicules”) and reconnect to reload the vehicles.'
      ];
      const changed = where.merged.length || rows.some((r) => r.fixed.length);
      return { output: `${lines.join('\n')}\nAnswer in a few lines: what was repaired, the list of spawn names, and the restart.`, summary: `${spawn.length} vehicle(s) OK${problems.length ? ` · ${problems.length} problem(s)` : ''}${changed ? ' · repaired' : ''}`, changed: changed ? [where.dir] : [] };
    }
  },

  fivem_check_prop: {
    kind: 'read', label: 'Diagnostic props',
    describe: (a) => a.name,
    async run(a, ctx) {
      const name = String(a.name || '').trim().replace(/\.(ydr|ytyp)$/i, '');
      if (!name) throw new Error('name: model name (e.g. zox_prop_untitledprop)');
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
      if (!dir) throw new Error(`${name}.ydr not found in ${zoxDir()} (check the exact name in the editor).`);
      const work = workDir('check', name);
      const png = path.join(work, 'diagnostic.png');
      const r = await runBlender('prop_check.py', { work, dir, name, out_png: png }, { signal: ctx.signal, timeoutMs: 4 * 60_000 });
      // vérifications côté ressource
      const issues = [...r.issues];
      const ytyp = path.join(dir, `${name}.ytyp`);
      if (!fs.existsSync(ytyp)) issues.push(`${name}.ytyp missing: the game doesn't know the model.`);
      const res = path.dirname(dir).endsWith('stream') ? path.dirname(path.dirname(dir)) : path.dirname(dir);
      const manifest = path.join(res, 'fxmanifest.lua');
      if (fs.existsSync(manifest) && !fs.readFileSync(manifest, 'utf8').includes(`${name}.ytyp`)) issues.push(`${path.basename(res)}'s fxmanifest.lua doesn't declare data_file 'DLC_ITYP_REQUEST' 'stream/${name}.ytyp'.`);
      try {
        if (!new RegExp(`^\\s*ensure\\s+${path.basename(res)}\\b`, 'm').test(fs.readFileSync(serverCfg(), 'utf8'))) issues.push(`server.cfg doesn't start ${path.basename(res)} (ensure missing).`);
      } catch { /* pas de server.cfg */ }
      let image = null;
      try { image = 'data:image/png;base64,' + fs.readFileSync(png).toString('base64'); } catch { /* pas d'aperçu */ }
      return {
        output: [
          `Diagnosis of ${name} (${dir}):`,
          `real mesh size ${r.size.join(' x ')} m, ${r.verts} vertices, ${r.faces} faces, ${Math.round(r.inward * 100)} % of faces pointing inwards, collision: ${r.bounds ? 'oui' : 'non'}.`,
          `Materials: ${r.materials.join(' ; ') || 'none'}.`,
          issues.length ? `PROBLEMS FOUND:\n- ${issues.join('\n- ')}` : 'No problem found in the file: check the server restart and the errors in the F8 console.',
          'A render of the model is shown to the user.'
        ].join('\n'),
        summary: issues.length ? `${issues.length} problem(s)` : 'no problems',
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
      title: `Create the shell ${a.label || a.id}`,
      body: `Type: ${a.type || 'appartement'} · ${a.width} x ${a.depth} x ${a.height || 3.2} m · ${(a.partitions || []).length} partition(s)\nPlacement: ${a.placement === 'world' ? 'in the world (walk-in entrance)' : 'under the map, reached by teleport'}\nEntrance (world): ${a.entry ? `${a.entry.x}, ${a.entry.y}, ${a.entry.z} (cap ${a.entry.heading || 0})` : '?'}\n→ zox_shells/stream/zox_shell_${safeName(a.id, '')}.ydr/.ytyp/_col.ybn + config_custom.lua + fxmanifest`
    }),
    validate: (a) => {
      for (const k of Object.keys(a)) if (k !== k.trim() && a[k.trim()] === undefined) { a[k.trim()] = a[k]; delete a[k]; }   // " depth" → depth
      safeName(a.id, '');
      for (const k of ['width', 'depth']) if (!(Number(a[k]) >= 3 && Number(a[k]) <= 80)) throw new Error(`${k}: between 3 and 80 m`);
      if (a.height && !(Number(a.height) >= 2.4 && Number(a.height) <= 20)) throw new Error('height: between 2.4 and 20 m');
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
      const plan = a.layout === 'empty' ? null : shellplan.plan(want, { W, D, H, doorX: a.door_x });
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
        `\nBUILT CONTENT (structure + fixed elements in the model, furniture = ${plan.props.length} native GTA props with collisions, placed by zox_shells):`,
        ...rep.lines,
        plan.notes.length ? `Automatic adjustments: ${plan.notes.join(' ; ')}.` : '',
        `Request → shell check: ${rep.check.join(' · ')}`,
        rep.missing.length ? `NOT BUILT (tell the user clearly, don't pretend it's done): ${rep.missing.join(', ')}.` : 'Everything requested is built.',
        'The furniture can be adjusted in game: /shelldeco then ALT on the object. A preview of the model is shown to the user.'
      ].filter(Boolean).join('\n') : '';
      return {
        output: `Shell “${a.label || id}” created (${r.type}, ${W}x${D}x${H} m, ${r.partitions} partition(s), ${r.lights} lights, ${r.collisions || '?'} collisions). Placed ${a.placement === 'world' ? 'in the world' : 'under the map'} at ${world.map((v) => v.toFixed(1)).join(', ')}. ${entry ? `Entrance: ALT/E at ${entry.x}, ${entry.y}, ${entry.z} → teleport inside; exit through the door.` : 'INTERIOR ONLY: no entrance point in the world (access through /shell or housing) — don\'t talk about an outside entrance point.'} Config: zox_shells/config_custom.lua (Config.Shells.${id}). Restart the server (no hot ensure of zox_shells). EXACT COMMAND to visit it in game (staff): /shell ${id} — give it to the user as is, with this exact name (“${id}”), never another name.${contenu}`,
        summary: plan ? `${W}x${D}x${H} m, ${plan.props.length} pieces of furniture` : `${W}x${D} m`,
        changed,
        image
      };
    }
  },

  // sonde : OÙ sont les murs du bâtiment (avant de placer une ouverture)
  fivem_probe_building: {
    kind: 'read', label: 'Building probe', readPaths: ['source_dir'],
    describe: (a) => `${a.ydr || ''} along ${a.axis || 'x'} at [${a.at}]`,
    async run(a, ctx) {
      if (/\.(skp|obj|fbx|stl|glb|gltf|ply|dae|blend)$/i.test(String(a.source_dir || a.ydr || ''))) throw new Error('This isn\'t a GTA building: for a 3D model (.skp, .obj, .fbx…) call fivem_create_prop {source} DIRECTLY.');
      if (!a.source_dir || !fs.existsSync(path.join(a.source_dir, String(a.ydr || '')))) throw new Error('source_dir + ydr: model extracted with CodeWalker required');
      if (!Array.isArray(a.entity) || a.entity.length !== 3) throw new Error('entity: the entity\'s [x, y, z] position (.ymap file)');
      if (!Array.isArray(a.at) || a.at.length !== 3) throw new Error('at: [x, y, z] point (world) the probe line goes through, at the height of the future opening');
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
      const list = walls.map(([s, e, n]) => `${axis} ${s}${e !== s ? ` → ${e}` : ''} (${n} vertices)`).join(' ; ');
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
        ready = `\nREADY OPENING (facade ${a.facade}, wall ${axis} ${w[0]} → ${w[1]}): {"min": [${min.join(', ')}], "max": [${max.join(', ')}]} — pass it AS IS in fivem_open_building's openings.`;
      } else if (fac) ready = `\nNo wall found on this line: move “at” closer to the ${a.facade} facade (within the model's bounds) and probe again.`;
      return {
        output: `Model bounds (world): x ${r.bounds[0][0]} → ${r.bounds[1][0]}, y ${r.bounds[0][1]} → ${r.bounds[1][1]}, z ${r.bounds[0][2]} → ${r.bounds[1][2]}. GTA frame: +x = east, +y = north.\n`
          + `Surfaces (walls, facades) along ${axis}, at ${other} = ${a.at[axis === 'x' ? 1 : 0]} ± ${Number(a.half) || 2}: ${list || 'none'}.`
          + (ready || `\nFor a door in one of these walls: rectangle ${axis} from (wall start − 1) to (wall end + 1), ${other} = centre ± 0.6 (1.2 m door), z = floor + 0.05 → floor + 2.3. Then fivem_open_building.`),
        summary: `${walls.length} wall(s)`
      };
    }
  },

  fivem_open_building: {
    kind: 'write', label: 'Mapping', readPaths: ['source_dir'],
    // ouverture faite = demande faite (pas de shell / props non demandés ensuite), sauf si la demande les inclut
    final: (a, ctx) => !/shell|int[ée]rieur|meuble|mobilier|props?\b|d[ée]co/i.test(ctx?.request || ''),
    describe: (a) => `${a.ydr || ''} (${(a.openings || []).length} opening(s))`,
    preview: (a) => ({
      title: `Open the building ${a.ydr}`,
      body: `Source: ${a.source_dir}\nModel: ${a.ydr}\nCollisions: ${(a.ybns || []).join(', ') || 'none'}\nOpenings (world):\n${(a.openings || []).map((o) => `  [${o.min}] → [${o.max}]`).join('\n')}\n→ zox_shells/stream/mapping_${safeName(a.name || a.ydr.replace(/\.ydr$/i, ''), '')}/ (replaces the game's files)`
    }),
    validate: (a) => {
      if (!a.source_dir || !fs.existsSync(a.source_dir)) throw new Error('source_dir: folder of the files extracted with CodeWalker not found');
      if (a.ydr && !fs.existsSync(path.join(a.source_dir, a.ydr))) throw new Error(`${a.ydr} missing from ${a.source_dir}`);
      if (!Array.isArray(a.openings) || !a.openings.length) throw new Error('openings: at least one {min:[x,y,z], max:[x,y,z]} rectangle (world coordinates)');
      if (!Array.isArray(a.entity) || a.entity.length !== 3) throw new Error('entity: the entity\'s [x, y, z] position (.ymap file)');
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
        throw new Error(`the opening does NOT touch the building (0 faces removed): nothing was changed. Real bounds (world coordinates): ${lim || 'unknown'}. Requested opening: ${openings.map((o) => `[${o.min}] → [${o.max}]`).join(' ; ')}. Check the entity's position (.ymap) and place the rectangle INSIDE these bounds, through the wall, then make the call again.`);
      }
      const dest = path.join(zoxDir(), 'zox_shells', 'stream', `mapping_${name}`);
      const changed = [];
      for (const f of r.files) {
        const dst = path.join(dest, f);
        await copyInto(ctx, path.join(work, 'out', f), dst);
        changed.push(dst);
      }
      return {
        output: `Building opened: ${Object.entries(r.report).map(([k, v]) => `${k} (${v} pieces removed)`).join(', ')}. Files streamed in ${dest} (they replace the game's ones; delete this folder to undo).${r.warning ? ` WARNING: ${r.warning} — model and collision must BOTH be opened (otherwise an invisible wall or a hole with no collision): fix it and make the call again. Bounds: ${lim}` : ''} Restart the server.`,
        summary: `${Object.values(r.report).reduce((x, y) => x + y, 0)} pieces`,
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
