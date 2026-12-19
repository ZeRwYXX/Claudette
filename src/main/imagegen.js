/**
 * imagegen.js — Génération d'images LOCALE (stable-diffusion.cpp, carte graphique via Vulkan).
 *   - 'rapide'  : Z-Image Turbo (8 étapes) — textures, croquis, itérations ;
 *   - 'qualite' : FLUX.2 klein 4B — images finales, et RETOUCHE d'une image existante (images de référence) ;
 *   - fond transparent : génération sur fond blanc pur, détourage IS-Net, puis « décontamination » des bords
 *     (la couleur exacte du fond étant connue, les liserés blancs disparaissent) ;
 *   - textures sans raccord : mode circulaire du moteur + carte de normales calculée (relief).
 */
const { app, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const prereq = require('./prereq');
const log = require('./logger').scope('images');

let busy = Promise.resolve();
/** Une génération à la fois (la carte graphique est partagée). */
function queue(fn) {
  const p = busy.then(fn, fn);
  busy = p.catch(() => {});
  return p;
}

const pow2 = (n) => 2 ** Math.round(Math.log2(Math.max(256, Math.min(2048, n))));
const snap16 = (n) => Math.max(256, Math.min(2048, Math.round(n / 16) * 16));

function assertReady(kind) {
  const r = prereq.imagesReady();
  if (!r.engine || !(kind === 'qualite' ? r.quality : r.fast)) {
    const st = prereq.status().images;
    prereq.ensureImages();
    throw new Error(`le moteur d'images n'est pas encore prêt (${st.text || 'téléchargement des modèles en arrière-plan'}). Réessaie quand le téléchargement est terminé (voir la barre d'état / Paramètres).`);
  }
}

// ---------------------------------------------------------------------------
// Serveur d'images gardé chargé (Z-Image Turbo) : plus de rechargement des modèles à chaque image (≈ 20-40 s au
// lieu de 2-3 min). Démarré au premier besoin, arrêté après 10 min sans image. Poids en mémoire du PC
// (--offload-to-cpu) : la carte graphique reste disponible pour le modèle de chat d'Ollama, jamais déchargé.
// ---------------------------------------------------------------------------
const srv = { proc: null, port: 0, ready: null, idle: null };
function serverExe() {
  const cli = prereq.sdExe();
  if (!cli) return null;
  const s = path.join(path.dirname(cli), 'sd-server.exe');
  return fs.existsSync(s) ? s : null;
}
function stopServer() {
  clearTimeout(srv.idle);
  if (srv.proc) { try { srv.proc.kill(); } catch { /* */ } log.info('Serveur d\'images arrêté (inactif)'); }
  srv.proc = null; srv.ready = null;
}
function touchServer() {
  clearTimeout(srv.idle);
  srv.idle = setTimeout(stopServer, 10 * 60_000);
}
function ensureServer() {
  if (srv.ready) return srv.ready;
  const exe = serverExe();
  if (!exe) return Promise.reject(new Error('sd-server absent'));
  srv.port = 18000 + Math.floor(Math.random() * 1000);
  const M = (k) => prereq.modelPath(k);
  const args = ['--diffusion-model', M('zimage'), '--vae', M('zvae'), '--llm', M('qwen'), '--offload-to-cpu', '--listen-ip', '127.0.0.1', '--listen-port', String(srv.port)];
  log.info('Démarrage du serveur d\'images (Z-Image Turbo gardé en mémoire)…');
  const p = spawn(exe, args, { windowsHide: true, cwd: path.dirname(exe) });
  srv.proc = p;
  let tail = '';
  const feed = (d) => { tail = (tail + d.toString()).slice(-3000); };
  p.stdout.on('data', feed); p.stderr.on('data', feed);
  p.on('close', (code) => { if (srv.proc === p) { srv.proc = null; srv.ready = null; } log.warn(`Serveur d'images fermé (code ${code})`); });
  srv.ready = (async () => {
    const t0 = Date.now();
    while (Date.now() - t0 < 180_000) {
      if (!srv.proc) throw new Error(`serveur d'images arrêté : ${tail.split('\n').filter((l) => /error|fail/i.test(l)).slice(-1)[0] || 'erreur au démarrage'}`);
      try {
        const r = await fetch(`http://127.0.0.1:${srv.port}/sdapi/v1/sd-models`, { signal: AbortSignal.timeout(2000) });
        if (r.ok) { log.info(`Serveur d'images prêt en ${((Date.now() - t0) / 1000).toFixed(0)} s`); touchServer(); return true; }
      } catch { /* pas encore prêt */ }
      await new Promise((r) => setTimeout(r, 1000));
    }
    stopServer();
    throw new Error('serveur d\'images trop long à démarrer');
  })();
  srv.ready.catch(() => { srv.ready = null; });
  return srv.ready;
}
/** Image rapide via le serveur (null si indisponible → ligne de commande). */
async function viaServer(o, onProgress, signal) {
  if (o.model === 'qualite' || o.circular || (o.refs || []).length || !serverExe()) return null;
  try { await ensureServer(); } catch (e) { log.warn(`Serveur d'images indisponible (${e.message}) : ligne de commande`); return null; }
  touchServer();
  // progression (le serveur l'expose comme l'API WebUI)
  let done = false;
  (async () => {
    while (!done) {
      await new Promise((r) => setTimeout(r, 800));
      try { const pr = await (await fetch(`http://127.0.0.1:${srv.port}/sdapi/v1/progress`)).json(); const st = pr.state || {}; if (st.sampling_steps) onProgress?.(st.sampling_step || 0, st.sampling_steps); } catch { /* */ }
    }
  })();
  try {
    const r = await fetch(`http://127.0.0.1:${srv.port}/sdapi/v1/txt2img`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
      body: JSON.stringify({ prompt: o.prompt, negative_prompt: o.negative || '', width: o.width, height: o.height, steps: o.steps || 8, cfg_scale: 1, seed: o.seed ?? -1, batch_size: 1 })
    });
    if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
    const j = await r.json();
    const b64 = String(j.images?.[0] || '').replace(/^data:image\/\w+;base64,/, '');
    if (!b64) throw new Error('aucune image renvoyée');
    fs.writeFileSync(o.out, Buffer.from(b64, 'base64'));
    touchServer();
    return o.out;
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    log.warn(`Serveur d'images : ${e.message} → ligne de commande`);
    return null;
  } finally { done = true; }
}

/**
 * Lance stable-diffusion.cpp. o = { prompt, negative?, width, height, model, steps?, seed?, circular?, refs?: [png], out }
 * onProgress(étape, total)
 */
function runSd(o, onProgress, signal) {
  const exe = prereq.sdExe();
  const M = (k) => prereq.modelPath(k);
  const quality = o.model === 'qualite';
  const args = quality
    ? ['--diffusion-model', M('klein'), '--vae', M('kvae'), '--llm', M('qwen'), '--cfg-scale', '1.0', '--steps', String(o.steps || 4), '--sampling-method', 'euler']
    : ['--diffusion-model', M('zimage'), '--vae', M('zvae'), '--llm', M('qwen'), '--cfg-scale', '1.0', '--steps', String(o.steps || 8)];
  args.push('-p', o.prompt, '-W', String(o.width), '-H', String(o.height), '-s', String(o.seed ?? Math.floor(Math.random() * 2 ** 31)), '-o', o.out, '--offload-to-cpu');
  if (o.negative) args.push('--negative-prompt', o.negative);
  if (o.circular) args.push('--circular');
  if (o.extra) args.push(...o.extra);
  for (const r of o.refs || []) args.push('-r', r);
  return new Promise((resolve, reject) => {
    const p = spawn(exe, args, { windowsHide: true, cwd: path.dirname(exe) });
    let tail = '';
    const onAbort = () => { p.kill(); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); };
    signal?.addEventListener('abort', onAbort, { once: true });
    const feed = (d) => {
      const s = d.toString();
      tail = (tail + s).slice(-4000);
      const m = [...s.matchAll(/(\d+)\/(\d+)\s*-\s*[\d.]+\s*(?:s\/it|it\/s)/g)].pop();
      if (m) onProgress?.(+m[1], +m[2]);
    };
    p.stdout.on('data', feed);
    p.stderr.on('data', feed);
    p.on('error', (e) => { signal?.removeEventListener('abort', onAbort); reject(e); });
    p.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (code === 0 && fs.existsSync(o.out)) return resolve(o.out);
      const oom = /out of (device )?memory|ErrorOutOfDeviceMemory|failed to allocate|vk::|VK_ERROR/i.test(tail);
      reject(Object.assign(new Error(oom ? 'mémoire de la carte graphique insuffisante' : `moteur d'images : ${tail.split('\n').filter((l) => /error|fail/i.test(l)).slice(-2).join(' ').slice(0, 300) || `code ${code}`}`), { oom }));
    });
  });
}

async function generateRaw(o, onProgress, signal) {
  const fast = await viaServer(o, onProgress, signal);
  if (fast) return fast;
  try { return await runSd(o, onProgress, signal); } catch (e) {
    if (!e.oom) throw e;
    // carte graphique pleine : on NE décharge PAS le modèle de chat ; on refait l'image en mode économe
    // (décodage par tuiles, taille réduite), le résultat est agrandi ensuite si besoin
    log.warn('Mémoire de la carte graphique pleine : nouvel essai en mode économe');
    stopServer();
    const k = Math.min(1, 768 / Math.max(o.width, o.height));
    return runSd({ ...o, width: snap16(o.width * k), height: snap16(o.height * k), extra: ['--vae-tiling'] }, onProgress, signal);
  }
}

// ---------------------------------------------------------------------------
// Pixels (BGRA via nativeImage, sans dépendance native)
// ---------------------------------------------------------------------------
function load(file) {
  const img = nativeImage.createFromPath(file);
  if (img.isEmpty()) throw new Error(`image illisible : ${file}`);
  const { width, height } = img.getSize();
  return { width, height, data: Buffer.from(img.toBitmap()) };
}
function save(file, { width, height, data }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const img = nativeImage.createFromBitmap(data, { width, height });
  fs.writeFileSync(file, /\.jpe?g$/i.test(file) ? img.toJPEG(92) : img.toPNG());
  return file;
}
function resizeBitmap(bmp, w, h) {
  const img = nativeImage.createFromBitmap(bmp.data, { width: bmp.width, height: bmp.height }).resize({ width: w, height: h, quality: 'best' });
  return { width: w, height: h, data: Buffer.from(img.toBitmap()) };
}

// ---------------------------------------------------------------------------
// Détourage (IS-Net « general use », ONNX en WebAssembly : ~4 s par image, sans carte graphique)
// ---------------------------------------------------------------------------
let session = null;
async function cutoutSession() {
  if (session) return session;
  const ort = require('onnxruntime-web');
  const dist = path.dirname(require.resolve('onnxruntime-web')).replace('app.asar', 'app.asar.unpacked');
  ort.env.wasm.wasmPaths = require('url').pathToFileURL(dist).href + '/';
  ort.env.wasm.numThreads = Math.max(1, Math.min(4, os.cpus().length - 1));
  const model = fs.readFileSync(prereq.modelPath('cutout'));
  session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  return session;
}
/** Masque alpha (0..1, taille d'origine) du sujet principal. */
async function subjectMask(bmp) {
  const ort = require('onnxruntime-web');
  const S = 1024;
  const small = resizeBitmap(bmp, S, S);
  const input = new Float32Array(3 * S * S);
  // normalisation d'IS-Net (comme rembg) : moyenne ImageNet, écart-type 1
  const mean = [0.485, 0.456, 0.406];
  const std = [1, 1, 1];
  for (let i = 0; i < S * S; i++) {
    const b = small.data[i * 4]; const g = small.data[i * 4 + 1]; const r = small.data[i * 4 + 2];
    input[i] = (r / 255 - mean[0]) / std[0];
    input[S * S + i] = (g / 255 - mean[1]) / std[1];
    input[2 * S * S + i] = (b / 255 - mean[2]) / std[2];
  }
  const s = await cutoutSession();
  const out = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, S, S]) });
  const pred = out[s.outputNames[0]].data;
  // sortie remise à l'échelle 0..1 (min / max), puis masque → image grise → taille d'origine (lissage de qualité)
  let lo = Infinity; let hi = -Infinity;
  for (let i = 0; i < S * S; i++) { if (pred[i] < lo) lo = pred[i]; if (pred[i] > hi) hi = pred[i]; }
  const span = hi - lo || 1;
  const m = Buffer.alloc(S * S * 4);
  for (let i = 0; i < S * S; i++) {
    const v = Math.round(((pred[i] - lo) / span) * 255);
    m[i * 4] = v; m[i * 4 + 1] = v; m[i * 4 + 2] = v; m[i * 4 + 3] = 255;
  }
  const big = resizeBitmap({ width: S, height: S, data: m }, bmp.width, bmp.height);
  const alpha = new Float32Array(bmp.width * bmp.height);
  for (let i = 0; i < alpha.length; i++) alpha[i] = big.data[i * 4] / 255;
  return alpha;
}
/** Applique le masque ; bg = couleur du fond d'origine (connue) pour retirer les liserés. Rogne aux bords du sujet. */
function applyMask(bmp, alpha, bg = null, pad = 0.04) {
  const { width: W, height: H, data } = bmp;
  const out = Buffer.alloc(W * H * 4);
  let x0 = W; let y0 = H; let x1 = -1; let y1 = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      let a = alpha[i];
      a = a < 0.04 ? 0 : a > 0.96 ? 1 : a; // fond franc / sujet franc
      let b = data[i * 4]; let g = data[i * 4 + 1]; let r = data[i * 4 + 2];
      if (bg && a > 0 && a < 1) {
        // C = a·F + (1−a)·B  →  F = (C − (1−a)·B) / a
        b = Math.max(0, Math.min(255, (b - (1 - a) * bg[2]) / a));
        g = Math.max(0, Math.min(255, (g - (1 - a) * bg[1]) / a));
        r = Math.max(0, Math.min(255, (r - (1 - a) * bg[0]) / a));
      }
      out[i * 4] = b; out[i * 4 + 1] = g; out[i * 4 + 2] = r; out[i * 4 + 3] = Math.round(a * 255);
      if (a > 0.1) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
  }
  if (x1 < 0) return { width: W, height: H, data: out, empty: true };
  // recadrage serré + petite marge
  const m = Math.round(Math.max(x1 - x0, y1 - y0) * pad);
  x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m); x1 = Math.min(W - 1, x1 + m); y1 = Math.min(H - 1, y1 + m);
  const w = x1 - x0 + 1; const h = y1 - y0 + 1;
  const crop = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) out.copy(crop, y * w * 4, ((y + y0) * W + x0) * 4, ((y + y0) * W + x0 + w) * 4);
  // nativeImage attend du BGRA prémultiplié
  for (let i = 0; i < w * h; i++) { const a = crop[i * 4 + 3] / 255; crop[i * 4] *= a; crop[i * 4 + 1] *= a; crop[i * 4 + 2] *= a; }
  return { width: w, height: h, data: crop };
}

// ---------------------------------------------------------------------------
// Textures : carte de normales (relief) depuis la luminance, sans raccord
// ---------------------------------------------------------------------------
function normalMap(bmp, strength = 2.2) {
  const { width: W, height: H, data } = bmp;
  const lum = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) lum[i] = (0.299 * data[i * 4 + 2] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4]) / 255;
  const at = (x, y) => lum[((y + H) % H) * W + ((x + W) % W)]; // bords bouclés : la normale aussi est sans raccord
  const out = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dx = (at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1)) - (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1));
      const dy = (at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1)) - (at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1));
      let nx = -dx * strength; let ny = -dy * strength; let nz = 1;
      const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
      const i = (y * W + x) * 4;
      out[i] = Math.round((nz * 0.5 + 0.5) * 255); out[i + 1] = Math.round((ny * 0.5 + 0.5) * 255); out[i + 2] = Math.round((nx * 0.5 + 0.5) * 255); out[i + 3] = 255;
    }
  }
  return { width: W, height: H, data: out };
}
/** Vérifie qu'une texture se répète sans couture visible (écart moyen entre bords opposés). */
function seamScore(bmp) {
  const { width: W, height: H, data } = bmp;
  let d = 0;
  for (let y = 0; y < H; y++) for (let c = 0; c < 3; c++) d += Math.abs(data[(y * W) * 4 + c] - data[(y * W + W - 1) * 4 + c]);
  for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) d += Math.abs(data[x * 4 + c] - data[((H - 1) * W + x) * 4 + c]);
  return d / ((W + H) * 3);
}

/** Miniature (data URL) pour l'Atelier et le chat. */
function thumb(file, max = 384) {
  try {
    let img = nativeImage.createFromPath(file);
    if (img.isEmpty()) return null;
    const { width, height } = img.getSize();
    if (Math.max(width, height) > max) img = img.resize(width >= height ? { width: max, quality: 'good' } : { height: max, quality: 'good' });
    return img.toDataURL();
  } catch { return null; }
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------
const tmp = (ext = 'png') => path.join(os.tmpdir(), `claudette-img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}.${ext}`);

/** Image sur demande. o = { prompt, out, width?, height?, quality?, transparent?, refs?, seed? } */
function generate(o, onProgress, signal) {
  return queue(async () => {
    const model = o.quality === 'qualite' || (o.refs && o.refs.length) ? 'qualite' : 'rapide';
    assertReady(model);
    const W = snap16(o.width || 1024); const H = snap16(o.height || 1024);
    let prompt = String(o.prompt || '').trim();
    if (o.transparent) prompt += '. Single isolated object, centered, entire object visible with margin, product shot on a pure plain white background (#FFFFFF), soft even studio lighting, no shadow on the ground, no other objects.';
    const raw = tmp();
    const t0 = Date.now();
    await generateRaw({ prompt, width: W, height: H, model, refs: o.refs, seed: o.seed, out: raw }, (s, n) => onProgress?.(s, n, model), signal);
    let bmp = load(raw);
    let info = `${W}x${H}, ${model === 'qualite' ? 'FLUX.2 klein' : 'Z-Image Turbo'}, ${((Date.now() - t0) / 1000).toFixed(0)} s`;
    if (o.transparent) {
      onProgress?.(null, null, 'detourage');
      const alpha = await subjectMask(bmp);
      bmp = applyMask(bmp, alpha, [255, 255, 255]);
      if (bmp.empty) throw new Error('détourage : aucun sujet trouvé dans l\'image générée');
      info += `, fond transparent (${bmp.width}x${bmp.height})`;
    }
    const out = o.out.replace(/\.(jpe?g|webp|bmp)$/i, '.png');
    save(out, bmp);
    try { fs.unlinkSync(raw); } catch { /* */ }
    log.info(`Image générée : ${out} (${info})`);
    return { path: out, info, width: bmp.width, height: bmp.height };
  });
}

/** Texture sans raccord (+ normales). o = { prompt, out, size?, normal? } */
function texture(o, onProgress, signal) {
  return queue(async () => {
    assertReady('rapide');
    const S = pow2(o.size || 1024);
    const prompt = `Seamless tileable texture: ${String(o.prompt || '').trim()}. Flat orthographic top-down view filling the whole frame, uniform even diffuse lighting, no shadows, no highlights, no perspective, no objects, no text, no border, highly detailed realistic PBR albedo material.`;
    const raw = tmp();
    const t0 = Date.now();
    // génération en 512 px puis agrandissement (≈ 4× plus rapide quand le modèle de chat occupe la carte graphique) ;
    // pleine résolution seulement si la qualité est demandée
    const G = o.quality ? S : Math.min(S, 512);
    await generateRaw({ prompt, width: G, height: G, model: 'rapide', circular: true, seed: o.seed, out: raw }, (s, n) => onProgress?.(s, n, 'texture'), signal);
    let bmp = load(raw);
    if (bmp.width !== S || bmp.height !== S) bmp = resizeBitmap(bmp, S, S);
    const out = o.out.replace(/\.\w+$/, '') + '.png';
    save(out, bmp);
    const files = [out];
    if (o.normal !== false) {
      const n = out.replace(/\.png$/, '_n.png');
      save(n, normalMap(bmp));
      files.push(n);
    }
    try { fs.unlinkSync(raw); } catch { /* */ }
    const seam = seamScore(bmp);
    log.info(`Texture générée : ${out} (${S}x${S}, raccord ${seam.toFixed(1)})`);
    return { path: out, files, size: S, seam, info: `${S}x${S} sans raccord${o.normal !== false ? ' + carte de normales' : ''}, ${((Date.now() - t0) / 1000).toFixed(0)} s` };
  });
}

/** Retouche d'une image (FLUX.2 klein + image de référence). */
function edit(o, onProgress, signal) {
  return queue(async () => {
    assertReady('qualite');
    const src = load(o.src);
    // taille proche de l'original, multiple de 16, ≤ 1536
    const k = Math.min(1, 1536 / Math.max(src.width, src.height));
    const W = snap16(src.width * k); const H = snap16(src.height * k);
    const raw = tmp();
    await generateRaw({ prompt: o.prompt, width: W, height: H, model: 'qualite', refs: [o.src], seed: o.seed, out: raw }, (s, n) => onProgress?.(s, n, 'retouche'), signal);
    let bmp = load(raw);
    if (bmp.width !== src.width || bmp.height !== src.height) bmp = resizeBitmap(bmp, src.width, src.height);
    const out = (o.out || o.src).replace(/\.(jpe?g|webp|bmp)$/i, '.png');
    save(out, bmp);
    try { fs.unlinkSync(raw); } catch { /* */ }
    return { path: out, info: `${src.width}x${src.height}, FLUX.2 klein` };
  });
}

/** Détourage d'une image existante. */
function cutout(o) {
  return queue(async () => {
    if (!prereq.imagesReady().cutout) { prereq.ensureImages(); throw new Error('le modèle de détourage est encore en téléchargement'); }
    const bmp = load(o.src);
    const alpha = await subjectMask(bmp);
    // fond d'origine estimé sur les bords (pour retirer les liserés)
    const { width: W, height: H, data } = bmp;
    const acc = [0, 0, 0]; let n = 0;
    for (let x = 0; x < W; x += 4) for (const y of [0, H - 1]) { const i = (y * W + x) * 4; acc[0] += data[i + 2]; acc[1] += data[i + 1]; acc[2] += data[i]; n++; }
    const res = applyMask(bmp, alpha, acc.map((v) => v / n), o.trim === false ? 0 : 0.04);
    const out = (o.out || o.src.replace(/(\.\w+)$/, '_detoure.png')).replace(/\.(jpe?g|webp|bmp)$/i, '.png');
    save(out, res);
    return { path: out, info: `${res.width}x${res.height}, fond transparent` };
  });
}

module.exports = { generate, texture, edit, cutout, thumb, normalMap, seamScore, stopServer };
