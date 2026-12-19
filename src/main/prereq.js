/**
 * prereq.js — Prérequis installés et réparés AUTOMATIQUEMENT au démarrage de Claudette (affichés sur l'écran de chargement) :
 *   - Blender (portable, dans %LOCALAPPDATA%\Claudette\Blender) s'il n'est pas installé ;
 *   - Sollumz (extension Blender) s'il a disparu du profil ; ses dépendances (szio ; PyMateria si sa licence a été acceptée) ;
 *   - moteur d'images local (stable-diffusion.cpp Vulkan) + modèles Z-Image Turbo (textures, images rapides),
 *     FLUX.2 klein 4B (images de qualité, retouche d'images), IS-Net (détourage) — téléchargés EN ARRIÈRE-PLAN.
 * Sources officielles uniquement : download.blender.org, GitHub (Sollumz, stable-diffusion.cpp, rembg), Hugging Face.
 */
const { app, net, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const settings = require('./settings');
const log = require('./logger').scope('prerequis');

const LOCAL = () => path.join(process.env.LOCALAPPDATA || app.getPath('userData'), 'Claudette');
const BLENDER_DIR = () => path.join(LOCAL(), 'Blender');
const IMG_DIR = () => path.join(LOCAL(), 'imagegen');
const MODELS_DIR = () => path.join(LOCAL(), 'models');
const DL_DIR = () => path.join(LOCAL(), 'telechargements');

const HF = (repo, file) => `https://huggingface.co/${repo}/resolve/main/${file}`;
/** Modèles d'images (licences Apache 2.0 / MIT, sans compte). */
const MODELS = {
  zimage: { file: 'z_image_turbo-Q4_K.gguf', url: HF('leejet/Z-Image-Turbo-GGUF', 'z_image_turbo-Q4_K.gguf'), size: 3864e6, label: 'Z-Image Turbo (textures, images rapides)' },
  zvae: { file: 'zimage_ae.safetensors', url: HF('Comfy-Org/z_image_turbo', 'split_files/vae/ae.safetensors'), size: 335e6, label: 'décodeur Z-Image' },
  qwen: { file: 'Qwen3-4B-Q4_K_M.gguf', url: HF('unsloth/Qwen3-4B-GGUF', 'Qwen3-4B-Q4_K_M.gguf'), size: 2497e6, label: 'encodeur de texte Qwen3 4B' },
  klein: { file: 'flux-2-klein-4b-Q4_K_M.gguf', url: HF('unsloth/FLUX.2-klein-4B-GGUF', 'flux-2-klein-4b-Q4_K_M.gguf'), size: 2604e6, label: 'FLUX.2 klein 4B (qualité, retouche)' },
  kvae: { file: 'flux2_vae.safetensors', url: HF('Comfy-Org/Flux-2-Klein-4B', 'split_files/vae/flux2-vae.safetensors'), size: 336e6, label: 'décodeur FLUX.2' },
  cutout: { file: 'isnet-general-use.onnx', url: 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/isnet-general-use.onnx', size: 178e6, label: 'IS-Net (détourage)' }
};

// ---------------------------------------------------------------------------
// État (affiché sur l'écran de chargement, dans l'app et en Paramètres)
// ---------------------------------------------------------------------------
const state = {
  blender: { status: 'inconnu', text: '' },
  sollumz: { status: 'inconnu', text: '' },
  images: { status: 'inconnu', text: '', pct: null }
};
let listener = null;
function set(key, patch) {
  // composants découverts au fil des versions (components.js) : entrée créée à la volée
  if (!state[key]) state[key] = { status: 'inconnu', text: '' };
  Object.assign(state[key], patch);
  try { listener?.(key, state[key]); } catch { /* */ }
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('prereq:status', { key, ...state[key] });
}
function status() { return JSON.parse(JSON.stringify(state)); }

// ---------------------------------------------------------------------------
// Téléchargement (reprise, progression)
// ---------------------------------------------------------------------------
async function download(url, dest, onProgress, expectedSize = 0) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const part = dest + '.part';
  let got = fs.existsSync(part) ? fs.statSync(part).size : 0;
  let total = expectedSize;
  let last = 0;
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await net.fetch(url, { headers: got ? { Range: `bytes=${got}-` } : {}, redirect: 'follow' });
      if (got && r.status === 200) got = 0; // reprise non gérée par le serveur : on recommence
      else if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { fatal: r.status === 404 || r.status === 401 || r.status === 403 });
      const len = Number(r.headers.get('content-length')) || 0;
      if (len) total = got + len;
      const out = fs.createWriteStream(part, { flags: got ? 'a' : 'w' });
      const reader = r.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          got += value.length;
          if (!out.write(Buffer.from(value))) await new Promise((res) => out.once('drain', res));
          if (Date.now() - last > 250) { last = Date.now(); onProgress?.(got, total); }
        }
      } finally { await new Promise((res) => out.end(res)); }
      if (total && got < total) throw new Error('connexion interrompue');
      fs.renameSync(part, dest);
      onProgress?.(got, total);
      return dest;
    } catch (e) {
      if (e.fatal || attempt >= 30) throw e;
      log.warn(`Téléchargement ${path.basename(dest)} interrompu à ${(got / 1048576).toFixed(0)} Mo (${e.message}) : reprise…`);
      await new Promise((res) => setTimeout(res, Math.min(10_000, 1000 * (attempt + 1))));
      got = fs.existsSync(part) ? fs.statSync(part).size : 0;
    }
  }
}
const mo = (n) => `${(n / 1048576).toFixed(0)} Mo`;
const go = (n) => `${(n / 1073741824).toFixed(1).replace('.', ',')} Go`;
function freeBytes(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); const s = fs.statfsSync(dir); return s.bavail * s.bsize; } catch { return Infinity; }
}
function extract(zip, dest) {
  fs.mkdirSync(dest, { recursive: true });
  return new Promise((resolve, reject) => {
    // tar.exe (Windows 10+) lit les .zip, bien plus vite qu'Expand-Archive
    execFile(require('path').join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', dest], { windowsHide: true, timeout: 20 * 60_000 }, (err, _o, se) => (err ? reject(new Error(`extraction : ${se || err.message}`)) : resolve()));
  });
}
async function githubLatest(repo, assetRe) {
  const r = await net.fetch(`https://api.github.com/repos/${repo}/releases?per_page=5`, { headers: { 'User-Agent': 'Claudette', Accept: 'application/vnd.github+json' } });
  if (!r.ok) throw new Error(`GitHub ${repo} : HTTP ${r.status}`);
  for (const rel of await r.json()) {
    if (rel.draft || rel.prerelease) continue;
    const a = (rel.assets || []).find((x) => assetRe.test(x.name));
    if (a) return { tag: rel.tag_name, name: a.name, url: a.browser_download_url, size: a.size };
  }
  throw new Error(`aucune version téléchargeable pour ${repo}`);
}

// ---------------------------------------------------------------------------
// Blender
// ---------------------------------------------------------------------------
function findBlender() {
  const c = settings.get().fivem || {};
  if (c.blender && fs.existsSync(c.blender)) return c.blender;
  const roots = [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Blender Foundation'), BLENDER_DIR()];
  for (const root of roots) {
    try {
      const dirs = fs.readdirSync(root).filter((d) => /blender/i.test(d)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const d of dirs) { const exe = path.join(root, d, 'blender.exe'); if (fs.existsSync(exe)) return exe; }
    } catch { /* */ }
  }
  return null;
}
function blenderVersion(exe) {
  const m = path.dirname(exe).match(/blender[\s-]*(\d+\.\d+)/i);
  if (m) return m[1];
  try { const v = fs.readdirSync(path.dirname(exe)).find((d) => /^\d+\.\d+$/.test(d)); if (v) return v; } catch { /* */ }
  return null;
}
async function installBlender(progress) {
  set('blender', { status: 'install', text: 'Recherche de la dernière version de Blender…' });
  const idx = await (await net.fetch('https://download.blender.org/release/')).text();
  const vers = [...idx.matchAll(/href="Blender(\d+)\.(\d+)\/"/g)].map((m) => [+m[1], +m[2]]).filter(([a, b]) => a > 4 || (a === 4 && b >= 2)).sort((x, y) => y[0] - x[0] || y[1] - x[1]);
  let pick = null;
  for (const [a, b] of vers.slice(0, 3)) {
    const page = await (await net.fetch(`https://download.blender.org/release/Blender${a}.${b}/`)).text();
    const zips = [...page.matchAll(/href="(blender-(\d+)\.(\d+)\.(\d+)-windows-x64\.zip)"/g)].sort((x, y) => +y[4] - +x[4]);
    if (zips.length) { pick = { file: zips[0][1], url: `https://download.blender.org/release/Blender${a}.${b}/${zips[0][1]}`, ver: `${a}.${b}` }; break; }
  }
  if (!pick) throw new Error('version Windows de Blender introuvable sur download.blender.org');
  if (freeBytes(LOCAL()) < 1.5e9) throw new Error('espace disque insuffisant pour Blender (1,5 Go)');
  const zip = path.join(DL_DIR(), pick.file);
  await download(pick.url, zip, (g, t) => { const p = t ? (g / t) * 100 : null; set('blender', { status: 'install', text: `Téléchargement de Blender ${pick.ver}… ${t ? `${mo(g)} / ${mo(t)}` : mo(g)}`, pct: p }); progress?.(p, state.blender.text); });
  set('blender', { status: 'install', text: `Installation de Blender ${pick.ver}…`, pct: null });
  progress?.(null, state.blender.text);
  await extract(zip, BLENDER_DIR());
  try { fs.unlinkSync(zip); } catch { /* */ }
  const exe = findBlender();
  if (!exe) throw new Error('Blender extrait mais blender.exe introuvable');
  settings.set({ fivem: { blender: exe } });
  log.info(`Blender ${pick.ver} installé : ${exe}`);
  return exe;
}

function runBlender(exe, args, timeoutMs = 10 * 60_000) {
  return new Promise((resolve) => {
    let out = '';
    const p = spawn(exe, args, { windowsHide: true });
    const t = setTimeout(() => p.kill(), timeoutMs);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('error', (e) => { clearTimeout(t); resolve({ code: -1, out: e.message }); });
    p.on('close', (code) => { clearTimeout(t); resolve({ code, out }); });
  });
}

// ---------------------------------------------------------------------------
// Sollumz + dépendances
// ---------------------------------------------------------------------------
function profileDir(exe) {
  const v = blenderVersion(exe);
  return v ? path.join(process.env.APPDATA || '', 'Blender Foundation', 'Blender', v) : null;
}
function sollumzState(exe) {
  const prof = profileDir(exe);
  if (!prof) return { installed: true, deps: true, pymateria: true, unknown: true };
  const ext = path.join(prof, 'extensions', 'user_default', 'sollumz');
  const installed = fs.existsSync(path.join(ext, '__init__.py'));
  if (!installed) return { installed: false, deps: false, pymateria: false };
  // versions exigées par CETTE version de Sollumz (dependencies.py) : szio puis pymateria
  let need = [];
  try { need = [...fs.readFileSync(path.join(ext, 'dependencies.py'), 'utf8').matchAll(/"(\d+\.\d+\.\d+(?:\.?(?:dev|a|b|rc)\d+)?)",\s*\n?\s*\(/g)].map((m) => m[1]); } catch { /* */ }
  const lib = path.join(prof, 'extensions', '.user', 'user_default', 'sollumz', 'lib');
  let site = null;
  try { const py = fs.readdirSync(lib).filter((d) => /^python\d/.test(d)).sort().pop(); if (py) site = path.join(lib, py, 'site-packages'); } catch { /* */ }
  const dist = (name) => { try { const d = fs.readdirSync(site).find((x) => x.toLowerCase().startsWith(`${name}-`) && x.endsWith('.dist-info')); return d ? d.slice(name.length + 1, -'.dist-info'.length) : null; } catch { return null; } };
  const szio = site && fs.existsSync(path.join(site, 'szio')) ? dist('szio') : null;
  const pym = site && fs.existsSync(path.join(site, 'pymateria')) ? dist('pymateria') : null;
  return {
    installed: true,
    deps: !!szio && (!need[0] || szio === need[0]),
    pymateria: !!pym && (!need[1] || pym === need[1]),
    pymateriaPresent: !!pym,
    szio, pym, need
  };
}
async function installSollumz(exe, progress) {
  set('sollumz', { status: 'install', text: 'Téléchargement de Sollumz…' });
  progress?.(null, state.sollumz.text);
  const rel = await githubLatest('Sollumz/Sollumz', /^Sollumz\.zip$/i);
  const zip = path.join(DL_DIR(), `Sollumz-${rel.tag}.zip`);
  if (!fs.existsSync(zip)) await download(rel.url, zip, null, rel.size);
  set('sollumz', { status: 'install', text: `Installation de Sollumz ${rel.tag} dans Blender…` });
  progress?.(null, state.sollumz.text);
  const r = await runBlender(exe, ['-b', '--command', 'extension', 'install-file', '-r', 'user_default', '-e', zip], 5 * 60_000);
  if (!sollumzState(exe).installed) throw new Error(`installation de Sollumz échouée : ${r.out.split('\n').filter((l) => /error|erreur/i.test(l)).slice(-2).join(' ') || `code ${r.code}`}`);
  log.info(`Sollumz ${rel.tag} installé`);
}
async function installSollumzDeps(exe, withPymateria, progress) {
  set('sollumz', { status: 'install', text: withPymateria ? 'Installation des composants de Sollumz (szio, PyMateria)…' : 'Installation des composants de Sollumz (szio)…' });
  progress?.(null, state.sollumz.text);
  const py = [
    'import sys, importlib, json',
    'try:',
    '    d = importlib.import_module("bl_ext.user_default.sollumz.dependencies")',
    `    ok = d.install_dependencies(online_access_override=True, optional_dependencies_to_install=${withPymateria ? '{"pymateria"}' : 'set()'})`,
    '    print("RESULT " + json.dumps({"ok": bool(ok)}))',
    'except Exception as e:',
    '    print("RESULT " + json.dumps({"ok": False, "error": str(e)}))',
    'sys.stdout.flush()'
  ].join('\n');
  const r = await runBlender(exe, ['-b', '--online-mode', '--python-expr', py], 10 * 60_000);
  const m = r.out.match(/RESULT (\{.*\})/);
  const res = m ? JSON.parse(m[1]) : { ok: false, error: `code ${r.code}` };
  if (!res.ok) throw new Error(`dépendances de Sollumz : ${res.error || 'échec de pip'}`);
}

/** Blender + Sollumz : vérifiés à chaque lancement, réparés si besoin. progress(pct|null, texte) → écran de chargement. */
async function ensureBlender(progress) {
  let exe = findBlender();
  try {
    if (!exe) exe = await installBlender(progress);
    set('blender', { status: 'ok', text: `Blender ${blenderVersion(exe) || ''} prêt`, pct: null });
  } catch (e) {
    set('blender', { status: 'erreur', text: `Blender : ${e.message}` });
    log.warn(`Blender : ${e.message}`);
    return;
  }
  try {
    progress?.(null, 'Vérification de Sollumz…');
    let st = sollumzState(exe);
    if (!st.installed) { await installSollumz(exe, progress); st = sollumzState(exe); }
    // PyMateria (export binaire .ydr / .ybn) : licence Cfx.re acceptée une fois par l'utilisateur ;
    // déjà présent = déjà acceptée dans Blender
    const fc = settings.get().fivem || {};
    if (st.pymateriaPresent && !fc.pymateriaAccepted) settings.set({ fivem: { pymateriaAccepted: true } });
    const wantPym = !!(settings.get().fivem || {}).pymateriaAccepted;
    if (!st.deps || (wantPym && !st.pymateria)) { await installSollumzDeps(exe, wantPym, progress); st = sollumzState(exe); }
    if (!st.deps) throw new Error('composant szio absent après installation');
    set('sollumz', {
      status: wantPym && st.pymateria ? 'ok' : 'licence',
      text: wantPym && st.pymateria ? 'Sollumz prêt' : 'Sollumz prêt — accepte la licence PyMateria pour exporter les modèles (.ydr / .ybn)'
    });
  } catch (e) {
    set('sollumz', { status: 'erreur', text: `Sollumz : ${e.message}` });
    log.warn(`Sollumz : ${e.message}`);
  }
}
/** Licence PyMateria acceptée depuis l'app : installation en arrière-plan. */
async function acceptPymateria() {
  settings.set({ fivem: { pymateriaAccepted: true } });
  await ensureBlender(null);
  return status();
}

// ---------------------------------------------------------------------------
// Moteur d'images
// ---------------------------------------------------------------------------
function sdExe() {
  const d = IMG_DIR();
  try {
    const walk = (dir, depth) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isFile() && /^sd(-cli)?\.exe$/i.test(e.name)) return p;
        if (e.isDirectory() && depth < 3) { const r = walk(p, depth + 1); if (r) return r; }
      }
      return null;
    };
    return walk(d, 0);
  } catch { return null; }
}
const modelPath = (k) => path.join(MODELS_DIR(), MODELS[k].file);
const haveModel = (k) => fs.existsSync(modelPath(k));
function imagesReady() {
  return {
    engine: !!sdExe(),
    fast: !!sdExe() && haveModel('zimage') && haveModel('zvae') && haveModel('qwen'),
    quality: !!sdExe() && haveModel('klein') && haveModel('kvae') && haveModel('qwen'),
    cutout: haveModel('cutout')
  };
}
let imagesJob = null;
/** Téléchargement en arrière-plan (jamais bloquant). */
function ensureImages() {
  if (imagesJob) return imagesJob;
  const ig = settings.get().imagegen || {};
  if (ig.enabled === false || ig.autoDownload === false) { set('images', { status: 'off', text: 'Génération d\'images désactivée' }); return Promise.resolve(); }
  imagesJob = (async () => {
    try {
      if (!sdExe()) {
        set('images', { status: 'install', text: 'Moteur d\'images : téléchargement…' });
        const rel = await githubLatest('leejet/stable-diffusion.cpp', /bin-win-vulkan-x64\.zip$/i);
        const zip = path.join(DL_DIR(), rel.name);
        await download(rel.url, zip, (g, t) => set('images', { status: 'install', text: `Moteur d'images… ${mo(g)} / ${mo(t || rel.size)}`, pct: t ? (g / t) * 100 : null }), rel.size);
        await extract(zip, IMG_DIR());
        try { fs.unlinkSync(zip); } catch { /* */ }
        fs.writeFileSync(path.join(IMG_DIR(), 'version.txt'), rel.tag);
        log.info(`Moteur d'images installé (${rel.tag})`);
      }
      const order = ['cutout', 'qwen', 'zvae', 'zimage', 'kvae', 'klein'];
      const todo = order.filter((k) => !haveModel(k));
      const need = todo.reduce((s, k) => s + MODELS[k].size, 0);
      if (need && freeBytes(MODELS_DIR()) < need + 2e9) throw new Error(`espace disque insuffisant (${go(need)} nécessaires sur ${MODELS_DIR().slice(0, 2)})`);
      let doneBytes = 0;
      for (const k of todo) {
        const m = MODELS[k];
        await download(m.url, modelPath(k), (g) => {
          const pct = need ? ((doneBytes + g) / need) * 100 : null;
          set('images', { status: 'install', text: `Modèles d'images : ${m.label}… ${go(doneBytes + g)} / ${go(need)}`, pct });
        }, m.size);
        doneBytes += m.size;
        log.info(`Modèle téléchargé : ${m.file}`);
      }
      set('images', { status: 'ok', text: 'Génération d\'images prête (Z-Image Turbo, FLUX.2 klein, détourage)', pct: null });
    } catch (e) {
      set('images', { status: 'erreur', text: `Images : ${e.message}`, pct: null });
      log.warn(`Moteur d'images : ${e.message}`);
    } finally { imagesJob = null; }
  })();
  return imagesJob;
}

// ---------------------------------------------------------------------------
// Moteur 3D par IA (image → maillage 3D) : TripoSR (MIT, Stability AI / Tripo), installé À LA PREMIÈRE UTILISATION
//   Python 3.11 officiel (paquet NuGet python.org, portable) + venv (PyTorch CUDA 12.1, sinon CPU) + code TripoSR (GitHub)
//   + poids (Hugging Face, sans compte). ≈ 6 Go dans %LOCALAPPDATA%\Claudette\ai3d.
// ---------------------------------------------------------------------------
const AI3D_DIR = () => path.join(LOCAL(), 'ai3d');
const ai3dPaths = () => {
  const d = AI3D_DIR();
  return {
    dir: d, py: path.join(d, 'venv', 'Scripts', 'python.exe'), base: path.join(d, 'python', 'tools', 'python.exe'),
    src: path.join(d, 'TripoSR-main'), weights: path.join(d, 'weights'), hf: path.join(d, 'hf'), ok: path.join(d, 'installe.txt')
  };
};
const ai3dReady = () => fs.existsSync(ai3dPaths().ok);
state.ai3d = { status: ai3dReady() ? 'ok' : 'absent', text: ai3dReady() ? 'Moteur 3D par IA prêt (TripoSR)' : 'Moteur 3D par IA : installé à la première utilisation' };

function runCmd(exe, args, { cwd, timeoutMs = 60 * 60_000, onLine, env, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { cwd, windowsHide: true, env: { ...process.env, PYTHONUTF8: '1', PIP_DISABLE_PIP_VERSION_CHECK: '1', ...(env || {}) } });
    signal?.addEventListener('abort', () => { child.kill(); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, { once: true });
    let tail = '';
    const mk = () => {
      let buf = '';
      return (d) => {
        const s = d.toString();
        tail = (tail + s).slice(-4000);
        buf += s;
        const lines = buf.split(/\r?\n/);
        buf = lines.pop();
        for (const l of lines) if (l.trim()) onLine?.(l.trim());
      };
    };
    child.stdout.on('data', mk());
    child.stderr.on('data', mk());
    const t = setTimeout(() => { child.kill(); reject(new Error(`${path.basename(exe)} : délai dépassé`)); }, timeoutMs);
    child.on('error', (e) => { clearTimeout(t); reject(e); });
    child.on('close', (code) => { clearTimeout(t); code === 0 ? resolve(tail) : reject(new Error(`${path.basename(exe)} ${args.slice(0, 3).join(' ')} : code ${code}\n${tail.slice(-1500)}`)); });
  });
}

let ai3dJob = null;
/** Installe (ou répare) le moteur 3D. progress(texte) facultatif. */
function ensure3d(progress) {
  if (ai3dReady()) return Promise.resolve(ai3dPaths());
  if (ai3dJob) return ai3dJob;
  const say = (text, pct = null) => { set('ai3d', { status: 'install', text, pct }); progress?.(text); };
  ai3dJob = (async () => {
    const p = ai3dPaths();
    try {
      if (freeBytes(p.dir) < 9e9) throw new Error(`espace disque insuffisant : 9 Go libres nécessaires sur ${p.dir.slice(0, 2)}`);
      if (!fs.existsSync(p.base)) {
        say('Moteur 3D : téléchargement de Python 3.11 (python.org)…');
        const zip = path.join(DL_DIR(), 'python-3.11.9.nupkg.zip');
        await download('https://www.nuget.org/api/v2/package/python/3.11.9', zip, (g, t) => say(`Moteur 3D : Python… ${mo(g)}`, t ? (g / t) * 100 : null));
        await extract(zip, path.join(p.dir, 'python'));
        try { fs.unlinkSync(zip); } catch { /* */ }
      }
      if (!fs.existsSync(p.py)) {
        say('Moteur 3D : création de l\'environnement Python…');
        await runCmd(p.base, ['-m', 'venv', path.join(p.dir, 'venv')]);
      }
      const pip = (args, label) => runCmd(p.py, ['-m', 'pip', 'install', '--no-input', ...args], { onLine: (l) => { if (/^(Collecting|Downloading|Installing|Successfully)/.test(l)) say(`Moteur 3D : ${label} — ${l.slice(0, 90)}`); } });
      if (!fs.existsSync(path.join(p.dir, 'venv', 'Lib', 'site-packages', 'torch'))) {
        say('Moteur 3D : PyTorch (≈ 2,5 Go, plusieurs minutes)…');
        await pip(['torch==2.5.1', '--index-url', 'https://download.pytorch.org/whl/cu121'], 'PyTorch');
      }
      say('Moteur 3D : dépendances…');
      await pip(['numpy<2', 'omegaconf==2.3.0', 'einops', 'transformers==4.35.0', 'trimesh', 'huggingface-hub<0.26', 'imageio', 'scikit-image', 'Pillow'], 'dépendances');
      if (!fs.existsSync(path.join(p.src, 'tsr'))) {
        say('Moteur 3D : code TripoSR (GitHub)…');
        const zip = path.join(DL_DIR(), 'TripoSR-main.zip');
        await download('https://github.com/VAST-AI-Research/TripoSR/archive/refs/heads/main.zip', zip);
        await extract(zip, p.dir);
        try { fs.unlinkSync(zip); } catch { /* */ }
      }
      const W = (f) => path.join(p.weights, f);
      if (!fs.existsSync(W('config.yaml'))) await download(HF('stabilityai/TripoSR', 'config.yaml'), W('config.yaml'));
      if (!fs.existsSync(W('model.ckpt'))) {
        await download(HF('stabilityai/TripoSR', 'model.ckpt'), W('model.ckpt'), (g, t) => say(`Moteur 3D : poids TripoSR… ${mo(g)} / ${mo(t || 1680e6)}`, t ? (g / t) * 100 : null), 1680e6);
      }
      // l'encodeur d'image (DINO) est téléchargé au premier lancement dans p.hf
      fs.writeFileSync(p.ok, new Date().toISOString());
      set('ai3d', { status: 'ok', text: 'Moteur 3D par IA prêt (TripoSR)', pct: null });
      log.info('Moteur 3D par IA installé');
      return p;
    } catch (e) {
      set('ai3d', { status: 'erreur', text: `Moteur 3D : ${e.message.split('\n')[0]}`, pct: null });
      log.warn(`Moteur 3D : ${e.message}`);
      throw e;
    } finally { ai3dJob = null; }
  })();
  return ai3dJob;
}

/** Au démarrage : Blender + Sollumz (bloquant, avec progression), images en arrière-plan. */
async function startup(progress) {
  // composants externes (Ollama, moteur MoE, CodeWalker, Python…) : revérifiés à CHAQUE ouverture, en arrière-plan
  checkComponents();
  try { await ensureBlender(progress); } catch (e) { log.warn(e.message); }
  const r = imagesReady();
  if (r.fast && r.quality && r.cutout) set('images', { status: 'ok', text: 'Génération d\'images prête', pct: null });
  else {
    const missing = Object.keys(MODELS).filter((k) => !haveModel(k)).reduce((s, k) => s + MODELS[k].size, 0);
    progress?.(null, `Modèles d'images : téléchargement en arrière-plan (${go(missing)})…`);
    ensureImages();
  }
}

/** Vérifie (et répare si besoin) tous les composants déclarés dans components.js. */
function checkComponents() {
  return require('./components').checkAll(set).catch((e) => log.warn(`Composants : ${e.message}`));
}

module.exports = { checkComponents, startup, status, ensureBlender, ensureImages, ensure3d, ai3dPaths, ai3dReady, runCmd, acceptPymateria, findBlender, blenderVersion, sollumzState, sdExe, modelPath, imagesReady, MODELS, onStatus: (fn) => { listener = fn; } };
