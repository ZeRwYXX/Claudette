/**
 * files.js — Explorateur de fichiers restreint à l'espace de travail
 * (lecteur P:\ + racines configurées). Les dossiers système sont toujours refusés.
 */
const fs = require('fs/promises');
const fss = require('fs');
const path = require('path');
const settings = require('./settings');
const guard = require('./guard');
const log = require('./logger').scope('files');

const MAX_READ = 2 * 1024 * 1024;
const HIDDEN = new Set(['node_modules', '.git', 'cache', '$RECYCLE.BIN', 'System Volume Information']);

const LANG = {
  '.lua': 'lua', '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.ts': 'typescript',
  '.json': 'json', '.html': 'xml', '.htm': 'xml', '.xml': 'xml', '.meta': 'xml', '.css': 'css', '.scss': 'scss',
  '.sql': 'sql', '.cfg': 'ini', '.ini': 'ini', '.toml': 'ini', '.yml': 'yaml', '.yaml': 'yaml',
  '.ps1': 'powershell', '.psm1': 'powershell', '.bat': 'dos', '.cmd': 'dos', '.md': 'markdown',
  '.py': 'python', '.cs': 'csharp', '.txt': 'plaintext', '.log': 'plaintext', '.env': 'ini'
};

/** Dossier des projets créés par l'agent (sites, pages, UI, 3D) : Documents\Claudette
 *  (Documents\ZOX DevStudio s'il existe déjà : les projets des anciennes versions restent au même endroit). */
function projectsDir() {
  const docs = require('electron').app.getPath('documents');
  const legacy = path.join(docs, 'ZOX DevStudio');
  const d = fss.existsSync(legacy) ? legacy : path.join(docs, 'Claudette');
  try { fss.mkdirSync(d, { recursive: true }); } catch { /* ignore */ }
  return d;
}

// état des racines vérifié EN ARRIÈRE-PLAN (avec délai) : roots() reste synchrone mais ne touche jamais le disque
const rootState = new Map(); // racine -> true / false
let rootCheck = 0;
function refreshRoots(list) {
  if (Date.now() - rootCheck < 20_000) return;
  rootCheck = Date.now();
  const netfs = require('./netfs');
  for (const r of list) {
    netfs.guard(r, () => require('fs/promises').stat(r).then((st) => st.isDirectory()), false, 3000)
      .then((ok) => rootState.set(r, ok));
  }
}

function roots() {
  const s = settings.get();
  const list = [...new Set([...(s.workspace.roots || []), s.workspace.projectRoot, `${s.drive.letter}:\\`, projectsDir()].filter(Boolean))];
  refreshRoots(list);
  const netfs = require('./netfs');
  return list.filter((r) => !netfs.isDown(r) && rootState.get(r) !== false);
}

function assertAllowed(p) {
  const abs = path.resolve(String(p || ''));
  if (guard.isProtectedPath(abs)) throw new Error(`Chemin système protégé : ${abs}`);
  if (!roots().some((r) => guard.isInside(abs, r))) throw new Error(`Hors de l'espace de travail : ${abs}`);
  return abs;
}

async function list(dir) {
  const abs = assertAllowed(dir);
  const entries = await fs.readdir(abs, { withFileTypes: true });
  const out = [];
  for (const e of entries) {
    if (HIDDEN.has(e.name)) continue;
    const full = path.join(abs, e.name);
    const isDir = e.isDirectory();
    let size = 0;
    if (!isDir) { try { size = (await fs.stat(full)).size; } catch { /* verrouillé */ } }
    out.push({ name: e.name, path: full, dir: isDir, size });
  }
  out.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }) : a.dir ? -1 : 1));
  return out;
}

async function read(p) {
  const abs = assertAllowed(p);
  const st = await fs.stat(abs);
  if (st.size > MAX_READ) throw new Error(`Fichier trop volumineux (${(st.size / 1048576).toFixed(1)} Mo, max 2 Mo).`);
  const buf = await fs.readFile(abs);
  if (buf.subarray(0, 8000).includes(0)) throw new Error('Fichier binaire — aperçu impossible.');
  return { path: abs, name: path.basename(abs), size: st.size, lang: LANG[path.extname(abs).toLowerCase()] || 'plaintext', content: buf.toString('utf8') };
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.svg']);

/**
 * Lecture d'un fichier choisi EXPLICITEMENT par l'utilisateur dans la boîte de dialogue
 * (pièce jointe) : autorisé hors de l'espace de travail, mais jamais dans les dossiers système.
 * Les images ne sont pas lues (le modèle de code ne les voit pas) : on renvoie chemin + dimensions.
 */
async function readPicked(p) {
  const { nativeImage } = require('electron');
  const abs = path.resolve(String(p || ''));
  if (guard.isProtectedPath(abs)) throw new Error(`Chemin système protégé : ${abs}`);
  const st = await fs.stat(abs);
  const ext = path.extname(abs).toLowerCase();
  if (IMAGE_EXT.has(ext)) {
    let width = 0;
    let height = 0;
    if (ext !== '.svg') {
      const size = nativeImage.createFromPath(abs).getSize();
      width = size.width;
      height = size.height;
    }
    log.info(`Image jointe : ${abs} (${width}×${height})`);
    let thumb = null;
    try {
      const img = nativeImage.createFromPath(abs);
      if (!img.isEmpty()) thumb = img.resize(width >= height ? { width: Math.min(360, width) } : { height: Math.min(240, height) }).toDataURL();
    } catch { /* pas de miniature */ }
    return { kind: 'image', path: abs, name: path.basename(abs), size: st.size, ext: ext.slice(1), width, height, thumb };
  }
  // archive / pack de véhicule GTA (mod solo, add-on, remplacement) : passé par son chemin, jamais lu comme du texte
  if (/\.(zip|rar|7z|oiv|rpf|yft)$/i.test(abs)) {
    log.info(`Archive / véhicule joint : ${abs}`);
    return { kind: 'vehicle', path: abs, name: path.basename(abs), size: st.size, ext: ext.slice(1) };
  }
  if (/\.(skp|obj|fbx|stl|glb|gltf|ply|dae|blend|ydr|ybn|ytyp|ymap|ytd)$/i.test(abs)) {
    log.info(`Modèle 3D joint : ${abs}`);
    return { kind: 'model', path: abs, name: path.basename(abs), size: st.size, ext: ext.slice(1) };
  }
  if (st.size > MAX_READ) throw new Error(`Fichier trop volumineux (${(st.size / 1048576).toFixed(1)} Mo, max 2 Mo).`);
  const buf = await fs.readFile(abs);
  if (buf.subarray(0, 8000).includes(0)) throw new Error('Fichier binaire — impossible de le joindre en texte.');
  return { kind: 'text', path: abs, name: path.basename(abs), size: st.size, lang: LANG[ext] || 'plaintext', content: buf.toString('utf8') };
}

/** Image collée (Ctrl+V) ou fichier glissé sans chemin : enregistrée dans userData/uploads puis jointe. */
async function saveUpload(name, bytes) {
  const dir = path.join(require('electron').app.getPath('userData'), 'uploads');
  await fs.mkdir(dir, { recursive: true });
  const safe = String(name || 'capture.png').replace(/[^\w.-]/g, '_').slice(-60) || 'capture.png';
  const file = path.join(dir, `${Date.now().toString(36)}-${safe}`);
  await fs.writeFile(file, Buffer.from(bytes));
  return readPicked(file);
}

async function write(p, content) {
  const abs = assertAllowed(p);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  // Sauvegarde .bak de la version précédente (filet de sécurité)
  try { await fs.copyFile(abs, abs + '.bak'); } catch { /* nouveau fichier */ }
  await fs.writeFile(abs, String(content), 'utf8');
  log.info(`Fichier enregistré : ${abs}`);
  return { ok: true, path: abs };
}

// ---------------------------------------------------------------------------
// Mentions « @fichier » du composer : index des fichiers de la base FiveM et des racines autorisées,
// construit en arrière-plan (budget de temps, dossiers lourds ignorés) et gardé 60 s.
// ---------------------------------------------------------------------------
const SKIP_DIRS = new Set(['node_modules', '.git', 'cache', 'logs', '.vs', 'dist', 'build', '__pycache__', 'crashes', 'citizen']);
let fileIndex = { at: 0, key: '', items: [], building: null };
async function buildIndex() {
  const s = settings.get();
  const bases = [...new Set([s.fivem?.base, ...roots()].filter(Boolean))];
  const key = bases.join('|');
  if (fileIndex.key === key && Date.now() - fileIndex.at < 60_000) return fileIndex.items;
  if (fileIndex.building) return fileIndex.building;
  fileIndex.building = (async () => {
    const items = [];
    const t0 = Date.now();
    for (const base of bases) {
      const queue = [base];
      while (queue.length && items.length < 25_000 && Date.now() - t0 < 2500) {
        const dir = queue.shift();
        let entries;
        try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { continue; }
        for (const e of entries) {
          if (HIDDEN.has(e.name) || e.name.startsWith('.')) continue;
          const full = path.join(dir, e.name);
          if (e.isDirectory()) {
            if (SKIP_DIRS.has(e.name.toLowerCase())) continue;
            queue.push(full);
            items.push({ name: e.name, path: full, rel: path.relative(base, full), dir: true });
          } else items.push({ name: e.name, path: full, rel: path.relative(base, full), dir: false });
        }
      }
    }
    fileIndex = { at: Date.now(), key, items, building: null };
    return items;
  })();
  try { return await fileIndex.building; } finally { fileIndex.building = null; }
}

/** Fichiers dont le nom (ou le chemin, si la requête contient / ou \) correspond : meilleurs d'abord. */
async function find(query, limit = 30) {
  const q = String(query || '').toLowerCase().replace(/\\/g, '/').trim();
  const items = await buildIndex();
  const byPath = /[\/]/.test(q);
  const scored = [];
  for (const it of items) {
    const name = it.name.toLowerCase();
    const rel = it.rel.replace(/\\/g, '/').toLowerCase();
    const hay = byPath ? rel : name;
    // le nom d'abord ; sinon un fichier DANS un dossier qui correspond (@garage → zox_garage/client/main.lua)
    const inPath = !byPath && q && !hay.includes(q) && rel.includes(q);
    if (q && !hay.includes(q) && !inPath) continue;
    let score = !q ? 0 : inPath ? 30 : hay === q ? 100 : hay.startsWith(q) ? 80 : 50;
    score -= it.rel.split(/[\\/]/).length;     // les fichiers proches de la racine d'abord
    if (/\.(lua|js|json|cfg|sql|html|css|md|yml|yaml|xml|meta)$/i.test(it.name)) score += 5;
    scored.push({ ...it, score });
  }
  return scored.sort((a, b) => b.score - a.score || a.rel.length - b.rel.length).slice(0, limit);
}

module.exports = { roots, list, read, readPicked, saveUpload, write, assertAllowed, projectsDir, find };
