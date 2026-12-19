/**
 * gen3d.js — Modélisation 3D par IA, haute qualité, en local (Hunyuan3D-2 de Tencent, carte graphique NVIDIA).
 *   - IMAGE → 3D : l'objet principal de l'image est détouré puis modélisé (forme + texture peinte) → .glb ;
 *   - TEXTE → 3D : une image de l'objet est d'abord générée (IA d'images locale), puis même chaîne.
 * Le moteur vit dans un dossier à part (settings.model3d.dir, par défaut D:\Claudette-modeles\3d) :
 *   env\ (Python + PyTorch CUDA), Hunyuan3D-2\ (code), hf\ (poids Hugging Face).
 * Une génération à la fois ; la carte graphique est libérée avant (modèles Ollama / serveur d'images déchargés).
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const settings = require('./settings');
const log = require('./logger').scope('3d');

function paths() {
  const dir = (settings.get().model3d || {}).dir || 'D:\\Claudette-modeles\\3d';
  return { dir, py: path.join(dir, 'env', 'Scripts', 'python.exe'), repo: path.join(dir, 'Hunyuan3D-2'), hf: path.join(dir, 'hf') };
}
function ready() {
  const p = paths();
  return fs.existsSync(p.py) && fs.existsSync(path.join(p.repo, 'hy3dgen'));
}

let busy = Promise.resolve();
const queue = (fn) => { const r = busy.then(fn, fn); busy = r.catch(() => {}); return r; };

/** Libère la carte graphique : modèles Ollama déchargés, serveur d'images arrêté. */
async function freeGpu() {
  try { require('./imagegen').stopServer(); } catch { /* */ }
  try {
    const base = String(settings.get().ollama?.host || 'http://localhost:11434').replace(/\/+$/, '');
    const ps = await (await fetch(`${base}/api/ps`, { signal: AbortSignal.timeout(3000) })).json();
    for (const m of ps.models || []) {
      await fetch(`${base}/api/generate`, { method: 'POST', body: JSON.stringify({ model: m.name, keep_alive: 0 }), signal: AbortSignal.timeout(10000) }).catch(() => {});
    }
    if ((ps.models || []).length) log.info(`Carte graphique libérée (${ps.models.length} modèle(s) Ollama déchargé(s))`);
  } catch { /* Ollama absent */ }
  // serveur MoE (llama.cpp) : arrêté pendant la 3D, relancé tout seul au prochain message
  try { const moe = require('./moe'); if (moe.running()) { moe.stop(); log.info('Serveur MoE arrêté le temps de la 3D'); } } catch { /* */ }
}

function slug(s) {
  return String(s || 'modele').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'modele';
}
function defaultOut(label) {
  const d = path.join(os.homedir(), 'Documents', 'ZOX DevStudio', '3d');
  fs.mkdirSync(d, { recursive: true });
  let f = path.join(d, `${slug(label)}.glb`);
  for (let i = 2; fs.existsSync(f); i++) f = path.join(d, `${slug(label)}_${i}.glb`);
  return f;
}

/**
 * generate({ prompt?, image?, out?, texture?, quality?, seed? }, onStage, signal)
 *   → { path, image, faces, textured, seconds, info }
 */
function generate(o, onStage = () => {}, signal) {
  return queue(async () => {
    if (!ready()) throw new Error(`le moteur 3D (Hunyuan3D-2) n'est pas installé dans ${paths().dir}`);
    if (!o.prompt && !o.image) throw new Error('donne une description (prompt) ou une image');
    const p = paths();
    const out = o.out || defaultOut(o.prompt || path.basename(o.image, path.extname(o.image)));
    const work = path.join(path.dirname(out), '.travail', path.basename(out, '.glb'));
    fs.mkdirSync(work, { recursive: true });
    let image = o.image;
    // TEXTE → image de référence : objet seul, entier, centré, fond blanc (détouré ensuite)
    if (!image) {
      onStage('Image de référence de l\'objet');
      const r = await require('./imagegen').generate({
        prompt: `${o.prompt}, single object, the whole object fully visible and centered, three-quarter front view, slightly from above, studio lighting, realistic materials, plain white background`,
        out: path.join(work, 'reference.png'), width: 1024, height: 1024, transparent: true,
        quality: o.quality === 'qualite' ? 'qualite' : 'rapide', seed: o.seed
      }, (s, n, what) => onStage(s ? `Image de référence : étape ${s}/${n}` : what === 'detourage' ? 'Détourage de l\'image' : 'Image de référence'), signal);
      image = r.path;
    }
    await freeGpu();
    const cfgFile = path.join(work, 'hy3d.json');
    const quality = o.quality === 'qualite';
    fs.writeFileSync(cfgFile, JSON.stringify({
      repo: p.repo, image, out, texture: o.texture !== false, seed: o.seed || Math.floor(Math.random() * 1e6),
      steps: quality ? 30 : 5, octree: quality ? 512 : 380, faces: Number(o.faces) || (quality ? 80000 : 40000),
      shape: quality ? 'hunyuan3d-dit-v2-0' : 'hunyuan3d-dit-v2-0-turbo'
    }));
    // script copié hors de l'archive de l'app (Python ne lit pas dans app.asar)
    const script = path.join(require('electron').app.getPath('userData'), 'fivem-py', 'hunyuan3d_run.py');
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, fs.readFileSync(path.join(__dirname, 'fivem', 'py', 'hunyuan3d_run.py')));
    let res = null;
    const t0 = Date.now();
    onStage('Moteur 3D : démarrage');
    try {
      await require('./prereq').runCmd(p.py, [script, cfgFile], {
        cwd: p.repo, env: { HF_HOME: p.hf, PYTORCH_CUDA_ALLOC_CONF: 'expandable_segments:True' }, timeoutMs: 40 * 60_000, signal,
        onLine: (l) => {
          if (l.startsWith('ETAPE ')) onStage(`3D : ${l.slice(6)}`);
          else if (l.startsWith('RESULT ')) { try { res = JSON.parse(l.slice(7)); } catch { /* */ } }
        }
      });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      throw new Error(`Hunyuan3D : ${res?.error || e.message.split('\n').slice(-3).join(' ')}`);
    }
    if (!res?.ok || !fs.existsSync(out)) throw new Error(`Hunyuan3D : ${res?.error || 'aucun modèle produit'}`);
    if (res.tex_error) log.warn(`Texture non appliquée : ${res.tex_error}`);
    log.info(`Modèle 3D créé : ${out} (${res.faces} faces, ${res.textured ? 'texturé' : 'sans texture'}, ${Math.round((Date.now() - t0) / 1000)} s)`);
    return {
      path: out, image, faces: res.faces, textured: res.textured, seconds: res.seconds, texError: res.tex_error || '',
      info: `${res.faces} faces, ${res.textured ? 'texturé' : 'sans texture'}, ${res.seconds} s`
    };
  });
}

module.exports = { generate, ready, paths, freeGpu };
