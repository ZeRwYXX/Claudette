/**
 * vision.js — Analyse d'images (captures d'écran, photos, UI) avec un modèle vision Ollama.
 *
 * Le modèle de code (deepseek-coder) ne voit pas les images : un modèle vision (qwen2.5vl
 * par défaut) décrit précisément l'image (texte lu, interface, erreurs, objets), puis la
 * description est injectée dans la conversation. Le modèle vision est déchargé juste après
 * (keep_alive 0) pour libérer la mémoire vidéo du modèle principal.
 */
const fs = require('fs');
const path = require('path');
const { nativeImage } = require('electron');
const settings = require('./settings');
const log = require('./logger').scope('vision');

const PROMPT = [
  'Tu analyses une image envoyée par un développeur de serveur FiveM (GTA V roleplay).',
  'Décris-la précisément en français, de façon factuelle :',
  '1. Type d\'image (capture du jeu, éditeur, console, code, site web, photo…).',
  '2. TOUT le texte lisible (titres, noms de modèles, valeurs, coordonnées, messages d\'erreur) recopié exactement.',
  '3. Les éléments d\'interface et leur état (boutons actifs, interrupteurs, sélection).',
  '4. Ce qui est visible ou anormal dans la scène (objet manquant, invisible, mal placé, erreur affichée…).',
  'Ne devine pas ce qui n\'est pas visible. Sois exhaustif sur le texte.'
].join('\n');

function model() {
  return settings.get().vision?.model || 'qwen2.5vl:7b';
}

/** Image -> base64, réduite à 1280 px max (les modèles vision n'en ont pas besoin de plus). */
function encode(file) {
  let img = nativeImage.createFromPath(file);
  if (img.isEmpty()) {
    // formats non gérés par nativeImage (webp…) : envoyés tels quels
    return fs.readFileSync(file).toString('base64');
  }
  const { width, height } = img.getSize();
  const max = 1400;   // les captures d'écran arrivent déjà en 1288 px (multiple de 28) : pas de redimensionnement
  if (Math.max(width, height) > max) {
    img = img.resize(width >= height ? { width: max, quality: 'best' } : { height: max, quality: 'best' });
  }
  return img.toJPEG(88).toString('base64');
}

/**
 * Décrit une image.
 * @param {string} file chemin de l'image
 * @param {string} question demande de l'utilisateur (oriente l'analyse)
 */
/** Décharge les autres modèles de la mémoire vidéo (ex. deepseek 10 Go sur une carte de 12 Go). */
async function freeVram(http, keep) {
  try {
    const ps = await (await http('/api/ps', {}, 3000)).json();
    for (const m of ps.models || []) {
      if (m.name === keep || m.model === keep) continue;
      await http('/api/generate', { method: 'POST', body: JSON.stringify({ model: m.name, keep_alive: 0 }) }, 30_000);
      log.info(`Mémoire vidéo libérée : ${m.name} déchargé le temps de l'analyse d'image`);
    }
  } catch (e) { log.warn(`Libération mémoire vidéo : ${e.message}`); }
}

/**
 * Modèle principal déjà chargé ET capable de voir (qwen3.6, gemma4…) : il analyse lui-même l'image,
 * sans décharger / recharger quoi que ce soit (gros gain de temps). Renvoie { name, ctx } ou null.
 */
const visionCaps = new Map();
async function loadedVisionModel(http) {
  try {
    const ps = await (await http('/api/ps', {}, 3000)).json();
    for (const m of ps.models || []) {
      if (!visionCaps.has(m.name)) {
        const show = await (await http('/api/show', { method: 'POST', body: JSON.stringify({ model: m.name }) }, 8000)).json();
        visionCaps.set(m.name, (show.capabilities || []).includes('vision'));
      }
      if (visionCaps.get(m.name)) return { name: m.name, ctx: m.context_length || 0 };
    }
  } catch { /* modèle vision dédié */ }
  return null;
}

async function describe(file, question, { http, signal } = {}) {
  const t0 = Date.now();
  const main = await loadedVisionModel(http);
  if (!main) await freeVram(http, model());
  const use = main ? main.name : model();
  const res = await http('/api/chat', {
    method: 'POST',
    signal,
    body: JSON.stringify({
      model: use,
      stream: false,
      think: false,
      keep_alive: main ? '60m' : 0,
      // même taille de contexte que la conversation en cours : sinon Ollama recharge le modèle
      options: { temperature: 0.1, num_ctx: main && main.ctx ? main.ctx : 8192, num_predict: 900 },
      messages: [{
        role: 'user',
        content: `${PROMPT}\n\nContexte : l'utilisateur demande « ${String(question || '').slice(0, 600)} ».`,
        images: [encode(file)]
      }]
    })
  }, 5 * 60_000);
  const j = await res.json();
  const text = (j.message?.content || '').trim();
  log.info(`Image analysée (${path.basename(file)}) par ${use} en ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  return text;
}

/** Question libre sur une image (ex. localiser un élément, réponse JSON). Le modèle reste chargé 2 min. */
async function ask(file, prompt, { http, signal, json = false } = {}) {
  await freeVram(http, model());
  const res = await http('/api/chat', {
    method: 'POST',
    signal,
    body: JSON.stringify({
      model: model(),
      stream: false,
      keep_alive: '2m',
      ...(json ? { format: 'json' } : {}),
      options: { temperature: 0, num_ctx: 8192, num_predict: 300 },
      messages: [{ role: 'user', content: prompt, images: [encode(file)] }]
    })
  }, 5 * 60_000);
  const j = await res.json();
  return (j.message?.content || '').trim();
}

/**
 * Question sur une image avec réponse JSON (ex. zones de logos), par le meilleur modèle qui VOIT :
 * celui déjà chargé s'il voit les images (aucun rechargement), sinon le choix automatique (modèle vision installé).
 */
async function askJson(file, prompt, { http, signal } = {}) {
  let use = null;
  let ctx = 8192;
  const main = await loadedVisionModel(http);
  if (main) { use = main.name; ctx = main.ctx || 8192; } else {
    try { use = (await require('./ollama').autoModel({ messages: [{ role: 'user', content: 'image' }], images: [{}] }, null, '')).model; } catch { use = null; }
    if (!use || !(visionCaps.get(use) ?? true)) use = model();
    await freeVram(http, use);
  }
  const res = await http('/api/chat', {
    method: 'POST',
    signal,
    body: JSON.stringify({
      model: use, stream: false, think: false, format: 'json', keep_alive: '60m',
      options: { temperature: 0, num_ctx: ctx, num_predict: 500 },
      messages: [{ role: 'user', content: prompt, images: [encode(file)] }]
    })
  }, 5 * 60_000);
  const j = await res.json();
  return (j.message?.content || '').trim();
}

module.exports = { describe, ask, askJson, model };
