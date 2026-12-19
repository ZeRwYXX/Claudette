/**
 * ollama.js — Client de l'API locale Ollama (http://localhost:11434 par défaut).
 *  - statut / version / modèles installés
 *  - téléchargement de modèle (pull) avec progression
 *  - chat en streaming, annulable, avec profils de réflexion et chaînage de modèles
 */
const settings = require('./settings');
const log = require('./logger').scope('ollama');
const moe = require('./moe');

// taille des modèles Ollama (pour savoir si un chargement va manquer de RAM à côté d'un MoE)
const sizeCache = new Map();
const withMoe = (models) => {
  for (const m of models) if (m.name && m.size) sizeCache.set(normalize(m.name), m.size);
  return [...models.filter((m) => !moe.isMoe(m.name)), ...moe.installedTags()];
};
// avant de charger un MoE : Ollama décharge ses modèles (carte et RAM libres pour les experts)
moe.setHooks({
  beforeLoad: async () => {
    const ps = await (await rawHttp('/api/ps', {}, 3000)).json().catch(() => ({ models: [] }));
    for (const m of ps.models || []) {
      await rawHttp('/api/generate', { method: 'POST', body: JSON.stringify({ model: m.name, keep_alive: 0 }) }, 30_000).catch(() => {});
      log.info(`${m.name} déchargé pour laisser la place au modèle MoE`);
    }
  }
});

const active = new Map(); // id requête -> AbortController

const DRAFT_PROMPT = [
  'Tu es un pré-analyseur rapide. Tu ne réponds PAS à la demande.',
  'Produis en 10 lignes maximum, en français :',
  '- l\'objectif réel de la demande',
  '- les fichiers / ressources / frameworks concernés',
  '- les contraintes et pièges probables (sécurité, sync client/serveur, SQL, perf)',
  '- un plan d\'action en étapes numérotées.'
].join('\n');

function base() {
  let h = String(settings.get().ollama.host || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  // réglage par défaut + variable OLLAMA_HOST de l'utilisateur (autre port) : on suit celle d'Ollama
  const env = String(process.env.OLLAMA_HOST || '').trim();
  if (/^https?:\/\/localhost:11434$/i.test(h) && env) {
    const m = env.replace(/^https?:\/\//i, '').match(/^([^:/]*)(?::(\d+))?/);
    if (m) h = `http://127.0.0.1:${m[2] || 11434}`;
  }
  // « localhost » peut se résoudre en ::1 (IPv6) alors qu'Ollama n'écoute que 127.0.0.1 → « hors ligne / timeout »
  return h.replace(/^(https?:\/\/)localhost(?=[:/]|$)/i, (m, p) => `${p}127.0.0.1`);
}

async function http(pathname, opts = {}, timeoutMs = 4000) {
  // gros modèles MoE (moe:…) : servis par llama.cpp, même API vue d'ici
  if (moe.wants(pathname, opts)) return moe.handle(pathname, opts);
  if (pathname === '/api/ps') {
    // modèles chargés = ceux d'Ollama + le modèle MoE éventuel
    let j = { models: [] };
    try { j = await (await rawHttp(pathname, opts, timeoutMs)).json(); } catch (e) { if (!moe.running()) throw e; }
    j.models = [...(j.models || []), ...moe.ps()];
    return new Response(JSON.stringify(j), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  // un gros modèle Ollama va être chargé alors qu'un MoE occupe la RAM : on libère le MoE d'abord
  if (moe.running() && /^\/api\/(chat|generate)$/.test(pathname) && opts.body) {
    try {
      const b = JSON.parse(opts.body);
      if (b.model && b.keep_alive !== 0 && (sizeCache.get(normalize(b.model)) || 0) > 8e9) moe.stop();
    } catch { /* corps illisible : on laisse faire */ }
  }
  return rawHttp(pathname, opts, timeoutMs);
}

async function rawHttp(pathname, opts = {}, timeoutMs = 4000) {
  const signal = opts.signal || AbortSignal.timeout(timeoutMs);
  // net.fetch (pile réseau Chromium) : pas de délai d'en-têtes de 5 min comme le fetch de Node,
  // indispensable quand Ollama recharge un gros modèle avant de répondre.
  let doFetch = fetch;
  try { const { net, app } = require('electron'); if (app.isReady()) doFetch = net.fetch.bind(net); } catch { /* hors Electron */ }
  const res = await doFetch(base() + pathname, {
    ...opts,
    signal,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }
  });
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json()).error || ''; } catch { /* corps non JSON */ }
    throw new Error(`HTTP ${res.status}${detail ? ' — ' + detail : ''}`);
  }
  return res;
}

/** Lit un flux NDJSON (une ligne JSON par événement), format de streaming d'Ollama. */
async function* ndjson(body) {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) yield JSON.parse(line);
    }
  }
  if (buf.trim()) yield JSON.parse(buf);
}

async function listModels() {
  const res = await http('/api/tags');
  const j = await res.json();
  return withMoe(j.models || []).map((m) => ({
    name: m.name,
    size: m.size,
    family: m.details?.family || '',
    params: m.details?.parameter_size || '',
    quant: m.details?.quantization_level || '',
    moeRank: m.moeRank || 0
  }));
}

function normalize(name) {
  const n = String(name || '').trim().toLowerCase();
  return n.includes(':') ? n : n + ':latest';
}

function hasModel(models, name) {
  const n = normalize(name);
  return models.some((m) => normalize(m.name) === n);
}

/** Modèles requis par la configuration actuelle (défaut, modes, chaînage). */
function requiredModels() {
  const s = settings.get();
  const set = new Set([s.ollama.defaultModel]);
  for (const m of Object.values(s.modes)) if (m.model) set.add(m.model);
  if (s.chain.enabled && s.chain.draftModel) set.add(s.chain.draftModel);
  if (s.vision?.enabled !== false && s.vision?.model) set.add(s.vision.model);
  return [...set].filter(Boolean);
}

// Ollama occupé (chargement d'un gros modèle, PC qui swappe) répond lentement : ce n'est PAS « hors ligne ».
// On garde le dernier état connu tant que le port répond, et on ne déclare la panne qu'après 3 échecs d'affilée.
let lastGood = null;
let fails = 0;
function portOpen(ms = 1500) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(base()); } catch { resolve(false); return; }
    const s = require('net').connect({ host: u.hostname, port: Number(u.port) || 11434 });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(ms, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}
async function status() {
  try {
    const v = await (await http('/api/version', {}, 8000)).json();
    const models = await (async () => { const res = await http('/api/tags', {}, 15000); return withMoe((await res.json()).models || []); })()
      .then((ms) => ms.map((m) => ({ name: m.name, size: m.size, family: m.details?.family || '', params: m.details?.parameter_size || '', quant: m.details?.quantization_level || '' })));
    const missing = requiredModels().filter((r) => !hasModel(models, r));
    fails = 0;
    lastGood = { online: true, host: base(), version: v.version, models, missing };
    return lastGood;
  } catch (e) {
    fails++;
    if (lastGood && (fails < 3 || await portOpen())) return { ...lastGood, busy: true };
    return { online: false, host: base(), error: e.message, models: [], missing: requiredModels(), installed: !!findOllama(), starting: !!starting };
  }
}

async function pull(name, onProgress) {
  log.info(`Téléchargement du modèle ${name}…`);
  const res = await http('/api/pull', { method: 'POST', body: JSON.stringify({ model: name, stream: true }) }, 6 * 3600 * 1000);
  let lastLogged = '';
  for await (const j of ndjson(res.body)) {
    if (j.error) throw new Error(j.error);
    onProgress({ name, status: j.status, total: j.total || 0, completed: j.completed || 0 });
    if (j.status !== lastLogged && !j.total) { log.info(`[pull ${name}] ${j.status}`); lastLogged = j.status; }
  }
  log.info(`Modèle ${name} prêt.`);
  return { ok: true };
}

/**
 * Gestion du contexte : estime les tokens (≈ 3,2 caractères / token), agrandit num_ctx
 * si besoin (jusqu'à ollama.maxCtx) et retire les plus vieux messages si ça déborde encore.
 * Évite l'erreur « the prompt is longer than the context length ».
 */
const ctxCache = new Map();

/** Fenêtre de contexte native du modèle (ex. 163 840 pour deepseek-coder-v2), lue via /api/show. */
async function modelContextLength(model) {
  if (ctxCache.has(model)) return ctxCache.get(model);
  let len = 0;
  try {
    const j = await (await http('/api/show', { method: 'POST', body: JSON.stringify({ model }) }, 5000)).json();
    for (const [k, v] of Object.entries(j.model_info || {})) {
      if (/\.context_length$/.test(k) && !/original/.test(k)) len = Number(v) || len;
    }
  } catch { /* modèle absent : valeur par défaut */ }
  ctxCache.set(model, len || 32768);
  return ctxCache.get(model);
}

/** Plafond effectif : réglage « contextWindow » (0 = auto → fenêtre native du modèle). */
async function contextWindow(model) {
  const forced = Number(settings.get().ollama.contextWindow) || 0;
  const native = await modelContextLength(model);
  return forced > 0 ? Math.min(forced, native) : native;
}

// ---------------------------------------------------------------------------
// Vitesse : un gros modèle (22 Go) met 20 à 60 s à se charger. Ollama le RECHARGE à chaque changement
// de num_ctx → on utilise toujours la même taille de contexte, et on le garde chargé longtemps.
// ---------------------------------------------------------------------------
const BASE_CTX = 32768;
const baseCtx = (maxCtx) => Math.min(maxCtx || BASE_CTX, BASE_CTX);
const KEEP = '60m';

/** Charge le modèle à l'avance (au démarrage / changement de modèle) : le premier message répond tout de suite. */
const warming = new Set();
async function warm(model) {
  if (moe.isMoe(model)) return moe.warm(model);
  if (!model || /:cloud$/.test(model) || warming.has(model)) return;
  warming.add(model);
  try {
    const ps = await (await http('/api/ps', {}, 3000)).json();
    const cur = (ps.models || []).find((m) => m.name === model);
    const want = baseCtx(await contextWindow(model));
    if (cur && (!cur.context_length || cur.context_length === want)) return;
    log.info(`Préchargement de ${model} (contexte ${want})…`);
    const t0 = Date.now();
    await http('/api/generate', { method: 'POST', body: JSON.stringify({ model, keep_alive: KEEP, options: { num_ctx: want } }) }, 180_000);
    log.info(`${model} prêt en ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  } catch (e) { log.warn(`Préchargement ${model} : ${e.message}`); } finally { warming.delete(model); }
}

// ---------------------------------------------------------------------------
// Choix automatique du modèle (option « Auto » : par défaut)
// ---------------------------------------------------------------------------
const capsCache = new Map();
async function capsOf(model) {
  if (capsCache.has(model)) return capsCache.get(model);
  let caps = [];
  try { caps = (await (await http('/api/show', { method: 'POST', body: JSON.stringify({ model }) }, 6000)).json()).capabilities || []; } catch { /* inconnu */ }
  capsCache.set(model, caps);
  return caps;
}
/** Note de qualité d'un modèle local pour le travail de l'app (agent, code, assistants). */
function scoreOf(m) {
  const n = m.name.toLowerCase();
  // gros modèles MoE installés : les plus puissants du PC (sauf si « auto » MoE est coupé dans les réglages)
  if (moe.isMoe(n)) return settings.get().moe?.auto === false ? 0 : 70 + (m.moeRank || 60) / 2;
  const b = parseFloat(String(m.params || '').replace(',', '.')) || (m.size ? m.size / 6e8 : 0);
  let s = Math.min(b, 40); // la taille compte
  if (/qwen3\.[5-9]|qwen3\.6/.test(n)) s += 60;
  else if (/qwen3/.test(n)) s += 35;
  else if (/gpt-oss|devstral|gemma4|glm/.test(n)) s += 40;
  else if (/deepseek-coder|qwen2\.5/.test(n)) s += 10;
  if (/coding|coder/.test(n)) s += 5;
  if (/vl|vision|llava|moondream/.test(n) && !/qwen3\.6/.test(n)) s -= 50; // modèles vision dédiés : pas pour le chat
  if (/embed|bge|nomic/.test(n)) s -= 100;
  return s;
}
/**
 * @returns {{ model, reason, suggest? }} suggest = meilleur modèle si l'utilisateur en a forcé un moins adapté
 */
async function autoModel(req, assistant, forced) {
  const s = settings.get();
  let models = [];
  try { models = (await listModels()).filter((m) => !/:cloud$/.test(m.name) && m.size > 0); } catch { /* hors ligne */ }
  const ranked = models.map((m) => ({ ...m, score: scoreOf(m) })).filter((m) => m.score > 0).sort((a, b) => b.score - a.score);
  const best = ranked[0]?.name || s.ollama.defaultModel;
  const needsVision = Array.isArray(req.images) && req.images.length;
  // les mots de l'utilisateur seulement : sans fichiers joints (### …) ni note de l'application sur les actions passées
  const last = String([...(req.messages || [])].reverse().find((m) => m.role === 'user')?.content || '')
    .split('\n\n### ')[0].split('\n\n(Note de l\'application')[0];
  const light = !needsVision && last.length < 400 && !/```|\b(cr[ée]e|code|script|site|ressource|corrige|d[ée]veloppe|installe)\w*/i.test(last);
  let pick = best;
  let reason = 'le plus puissant installé';
  // Gros MoE (GLM Air, GPT-OSS 120B) : 35 s à 4 min par réponse sur un PC 12 Go de carte. Mesuré sur de vraies
  // demandes, qwen3.6 35B-A3B répond 5 à 10 fois plus vite pour une qualité proche : le MoE est gardé pour le
  // travail lourd (niveau Architecte / Débogage, audit, refonte, très longue demande).
  const heavy = ['architecte', 'debug'].includes(String(req.mode || '')) || last.length > 1500
    || /\b(audit|s[ée]curis|refactor|refonte|refais tout|architecture|optimis\w* (tout|le serveur|la base)|analyse (toute|tous|l'ensemble)|cause racine|tout le serveur|toute la base)/i.test(last);
  const fastest = ranked.find((m) => !moe.isMoe(m.name) && !/vl|vision|llava|moondream/i.test(m.name));
  if (moe.isMoe(best) && !heavy && !needsVision && fastest && fastest.score >= 80) {
    pick = fastest.name;
    reason = 'rapide et solide (le gros modèle est gardé pour les demandes lourdes)';
  } else if (moe.isMoe(best) && heavy) reason = 'demande lourde : le plus puissant installé';
  if (needsVision) {
    for (const m of ranked) if ((await capsOf(m.name)).includes('vision')) { pick = m.name; reason = 'voit les images lui-même'; break; }
  } else if (light) {
    // petite question : le modèle déjà chargé répond tout de suite (pas de rechargement de 30 s)
    try {
      const ps = await (await http('/api/ps', {}, 2000)).json();
      const loaded = (ps.models || []).map((m) => ranked.find((r) => r.name === m.name)).filter(Boolean)[0];
      if (loaded && loaded.score >= (ranked[0]?.score || 0) - 30) { pick = loaded.name; reason = 'déjà chargé : réponse immédiate'; }
    } catch { /* */ }
  }
  if (forced) {
    const f = ranked.find((m) => m.name === forced);
    const b = ranked.find((m) => m.name === pick);
    const suggest = f && b && b.score > f.score + 15 ? { model: pick, reason } : null;
    return { model: forced, reason: 'choisi par toi', suggest };
  }
  return { model: pick, reason };
}

function fitContext(system, messages, mode, maxCtx) {
  const est = (t) => Math.ceil(String(t || '').length / 3.2) + 4;
  const reserve = Math.min(Number(mode.num_predict) || 2048, 4096);
  const msgs = messages.map((m) => ({ role: m.role, content: m.content }));
  // Un message isolé énorme (fichier collé, page web) est tronqué à 40 % du contexte max
  const cap = Math.floor(maxCtx * 0.4 * 3.2);
  for (const m of msgs) if (m.content.length > cap) m.content = m.content.slice(0, cap) + '\n… (tronqué pour tenir dans le contexte)';
  let dropped = 0;
  const total = () => est(system) + msgs.reduce((n, m) => n + est(m.content), 0) + reserve;
  while (msgs.length > 1 && total() > maxCtx) { msgs.shift(); dropped++; }
  while (msgs.length && msgs[0].role !== 'user') { msgs.shift(); dropped++; }
  const used = total();
  // Paliers fixes : chaque changement de num_ctx force Ollama à recharger le modèle (lent).
  // jamais moins que le contexte de base : sinon chaque petite question rechargerait le modèle
  const want = Math.max(Number(mode.num_ctx) || 4096, used, baseCtx(maxCtx));
  const STEPS = [8192, 16384, 32768, 65536, 131072, 262144];
  const numCtx = Math.min(maxCtx, STEPS.find((v) => v >= want) || maxCtx);
  if (dropped) log.warn(`Contexte : ${dropped} ancien(s) message(s) retiré(s) pour tenir dans ${maxCtx} tokens.`);
  return { messages: msgs, numCtx, used, dropped };
}

/** Modèle utilisé pour planifier la recherche : le modèle léger s'il est installé, sinon le principal. */
async function pickPlanner(mainModel) {
  const light = settings.get().chain.draftModel;
  if (!light) return mainModel;
  try { return hasModel(await listModels(), light) ? light : mainModel; } catch { return mainModel; }
}

function buildOptions(m) {
  const o = {};
  for (const k of ['temperature', 'top_p', 'num_ctx', 'num_predict', 'repeat_penalty']) {
    const v = Number(m[k]);
    if (Number.isFinite(v) && m[k] !== '' && m[k] !== null) o[k] = v;
  }
  return o;
}

/** Appel non streamé côté UI mais streamé en interne (pour le modèle léger de chaînage). */
async function runStream(model, messages, options, signal, onText) {
  const res = await http('/api/chat', {
    method: 'POST',
    signal,
    body: JSON.stringify({ model, messages, stream: true, options, keep_alive: settings.get().ollama.keepAlive })
  });
  let text = '';
  for await (const j of ndjson(res.body)) {
    if (j.error) throw new Error(j.error);
    const t = j.message?.content || '';
    if (t) { text += t; onText?.(t); }
  }
  return text;
}

// ---------------------------------------------------------------------------
// Résumé automatique du contexte (comme « compact » de Claude Code) : au lieu d'oublier les messages qui ne
// tiennent plus dans le contexte, un petit modèle les résume et le résumé reste dans le prompt système.
// ---------------------------------------------------------------------------
const compactCache = new Map(); // id de conversation → { upTo, summary }
async function pickLightModel() {
  let models = [];
  try { models = await listModels(); } catch { return ''; }
  const usable = models.filter((m) => !moe.isMoe(m.name) && !/:cloud$|embed|bge|nomic|vl:|vision|llava/i.test(m.name) && m.size > 0);
  const draft = settings.get().chain?.draftModel;
  if (draft && hasModel(usable, draft)) return draft;
  return usable.sort((a, b) => a.size - b.size)[0]?.name || '';
}
async function compactSummary(convId, dropped, signal) {
  if (!convId || !dropped.length) return '';
  const c = compactCache.get(convId);
  if (c && c.upTo >= dropped.length - 3) return c.summary; // résumé encore frais : pas de nouvel appel
  const light = await pickLightModel();
  if (!light) return '';
  const text = dropped.map((m) => `${m.role === 'user' ? 'UTILISATEUR' : 'ASSISTANT'} : ${String(m.content || '').slice(0, 2500)}`).join('\n\n').slice(-24000);
  const t0 = Date.now();
  const res = await http('/api/chat', {
    method: 'POST', signal,
    body: JSON.stringify({
      model: light, stream: false, think: false, keep_alive: '5m',
      options: { temperature: 0.1, num_ctx: 8192, num_predict: 600 },
      messages: [
        { role: 'system', content: 'Tu résumes le début d\'une conversation de travail pour qu\'un autre assistant puisse continuer sans la relire. En français, 12 lignes maximum, en puces : demandes de l\'utilisateur, décisions prises, fichiers créés ou modifiés (chemins exacts), problèmes rencontrés, ce qui reste à faire. Aucun préambule.' },
        { role: 'user', content: text }
      ]
    })
  }, 120000);
  const j = await res.json();
  const summary = String(j.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim().slice(0, 3000);
  if (summary) {
    compactCache.set(convId, { upTo: dropped.length, summary });
    log.info(`Contexte résumé : ${dropped.length} ancien(s) message(s) → ${summary.length} caractères (${light}, ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  }
  return summary;
}

/**
 * Chat principal.
 * @param {{id:string, messages:{role:string,content:string}[], mode?:string, model?:string}} req
 * @param {(ev:object)=>void} onEvent  événements : stage | draft | thinking | token
 */
async function chat(req, onEvent) {
  const s = settings.get();
  const modeKey = s.modes[req.mode] ? req.mode : s.activeMode;
  const mode = s.modes[modeKey] || Object.values(s.modes)[0];
  let model = req.model || mode.model || s.ollama.defaultModel;
  const ctrl = new AbortController();
  // pilotage en direct : indications ajoutées pendant le travail (lues entre deux actions) et pause
  ctrl.inbox = [];
  ctrl.paused = false;
  ctrl.resume = null;
  ctrl.gate = () => (ctrl.paused ? new Promise((r) => { ctrl.resume = r; }) : Promise.resolve());
  active.set(req.id, ctrl);
  const t0 = Date.now();
  // arrêt d'urgence du contrôle du PC (Ctrl+Alt+Échap) : interrompt cette réponse
  const offStop = require('./pc').onStop(() => ctrl.abort());
  let acquired = false;

  try {
    // Ollama à la demande : lancé maintenant, fermé à la fin s'il ne sert plus
    acquired = true;
    await acquire();
    // espace « Chat » : assistant personnalisé (Traduction, Annonces Discord…) au lieu de l'agent de développement
    const assistant = req.assistant ? require('./assistants').get(req.assistant) : null;
    // modèle : AUTO par défaut (le meilleur adapté à la demande), sinon celui choisi — avec suggestion s'il y a mieux
    const auto = await autoModel(req, assistant, req.model || mode.model || '');
    model = auto.model;
    onEvent({ type: 'model', model, reason: auto.reason, auto: !(req.model || mode.model), suggest: auto.suggest || null });
    if (!(req.model || mode.model)) log.info(`Modèle auto : ${model} (${auto.reason})`);
    let system = assistant
      ? require('./assistants').systemFor(assistant, { useProfile: req.useProfile !== false, webOn: !!s.web?.enabled })
      : [s.baseSystemPrompt, mode.system].filter(Boolean).join('\n\n');

    // Chaînage : un modèle léger pré-analyse la demande, le modèle lourd répond.
    if (!assistant && s.chain.enabled && s.chain.draftModel && normalize(s.chain.draftModel) !== normalize(model)) {
      onEvent({ type: 'stage', stage: 'draft', model: s.chain.draftModel });
      log.info(`Chaînage : pré-analyse avec ${s.chain.draftModel}`);
      const lastUser = [...req.messages].reverse().find((m) => m.role === 'user');
      const plan = await runStream(
        s.chain.draftModel,
        [{ role: 'system', content: DRAFT_PROMPT }, { role: 'user', content: lastUser?.content || '' }],
        { temperature: 0.2, num_ctx: 8192, num_predict: 512 },
        ctrl.signal,
        (t) => onEvent({ type: 'draft', text: t })
      );
      system += '\n\n## Pré-analyse fournie par un modèle léger (à vérifier, pas à recopier)\n' + plan.trim();
    }

    // RAG web : recherche en arrière-plan + injection des sources dans le contexte.
    // En mode agent, « auto » est géré par le modèle lui-même (outil web_search).
    const isAgent = !assistant && req.permission && req.permission !== 'chat';
    const webMode = req.webQuery ? 'on' : req.web || 'off';
    // assistants : ils ont leur propre outil web_search (ils cherchent quand c'est utile) → pas de planificateur avant chaque message
    if ((webMode === 'on' || (webMode === 'auto' && !isAgent && !assistant)) && s.web.enabled) {
      onEvent({ type: 'stage', stage: 'web' });
      const lastUser = [...req.messages].reverse().find((m) => m.role === 'user');
      const plannerModel = await pickPlanner(model);
      const planner = async (prompt, text) => {
        const res = await http('/api/chat', {
          method: 'POST',
          signal: ctrl.signal,
          body: JSON.stringify({
            model: plannerModel, stream: false, format: 'json', keep_alive: KEEP,
            options: { temperature: 0, num_predict: 160, num_ctx: baseCtx(await contextWindow(plannerModel)) }, think: false,
            messages: [{ role: 'system', content: prompt }, { role: 'user', content: text }]
          })
        }, 60_000);
        const j = await res.json();
        try { return JSON.parse(j.message?.content || 'null'); } catch { return null; }
      };
      try {
        const ctx = await require('./web/rag').gather(lastUser?.content || '', { mode: webMode, planner, signal: ctrl.signal, forcedQuery: req.webQuery }, onEvent);
        if (ctx) system += ctx;
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        log.warn(`Contexte web indisponible : ${e.message}`);
        onEvent({ type: 'web', status: '', error: e.message, sources: [] });
      }
    }

    // Analyse des images jointes (le modèle de code ne voit pas les images)
    if (Array.isArray(req.images) && req.images.length && s.vision?.enabled !== false) {
      const vision = require('./vision');
      onEvent({ type: 'stage', stage: 'vision', model: vision.model() });
      const msgs = req.messages.slice();
      const li = msgs.map((m) => m.role).lastIndexOf('user');
      const question = li >= 0 ? msgs[li].content.slice(0, 600) : '';
      let added = '';
      for (const img of req.images.slice(0, 4)) {
        try {
          onEvent({ type: 'vision', name: img.name, status: 'run' });
          const text = await vision.describe(img.path, question, { http, signal: ctrl.signal });
          onEvent({ type: 'vision', name: img.name, status: 'ok', text });
          added += `\n\n### Analyse de l'image « ${img.name} » (faite par un modèle vision : c'est ce que montre l'image)\n${text}`;
        } catch (e) {
          if (e.name === 'AbortError') throw e;
          const msg = /not found/i.test(e.message) ? `modèle vision ${vision.model()} absent (télécharge-le : pastille Ollama)` : e.message;
          log.warn(`Analyse d'image : ${msg}`);
          onEvent({ type: 'vision', name: img.name, status: 'err', text: msg });
        }
      }
      if (li >= 0 && added) msgs[li] = { ...msgs[li], content: msgs[li].content + added };
      req = { ...req, messages: msgs };
    }

    // Connaissances du projet (doc de la base, lue en direct)
    try {
      const kb = assistant ? '' : await require('./knowledge').summary();
      if (kb) system += '\n\n' + kb;
    } catch (e) { log.warn(`Connaissances : ${e.message}`); }

    const agentMode = !assistant && req.permission && req.permission !== 'chat';
    const toolLoop = agentMode || !!assistant;
    const agent = require('./agent');
    const askNow = String([...req.messages].reverse().find((m) => m.role === 'user')?.content || '').split('\n\n### ')[0];
    // demande de SCHÉMA : on dessine dans l'Atelier, même en mode FiveM (pas de ressource ni de fichier,
    // et pas de consignes FiveM : prompt plus court = réponse plus rapide, surtout avec un gros MoE)
    const drawOnly = !!agentMode && !/^Exécute maintenant le plan/i.test(askNow) && /\b(sch[ée]ma|atelier|infographie|diagramme|dessine|organigramme)/i.test(askNow)
      && !/\b(cr[ée]e|cr[ée]er|g[ée]n[èe]re|fais|code)\w*\s+(moi\s+)?(une?|le|la|les|des)?\s*(ressource|script|fichier|page|site|mod)/i.test(askNow);
    const fivem = drawOnly ? '' : ['scripts', 'props', 'mapping', 'shell', 'vehicules', '3d'].includes(req.fivem) ? req.fivem : '';
    const baseSystem = system;
    if (agentMode) system = baseSystem + '\n\n' + agent.toolPrompt({ fivem, atelierTheme: String(req.atelierTheme || '').slice(0, 60) });
    if (drawOnly) {
      system += [
        '',
        '',
        'CETTE DEMANDE EST UN SCHÉMA À DESSINER DANS L\'ATELIER (panneau de droite). N\'écris AUCUN fichier, ne crée AUCUNE ressource.',
        `1) ${req.atelierTheme ? `Design actuel « ${req.atelierTheme} » : garde-le s'il colle au sujet, sinon change-le (atelier op "design")` : 'Choisis ton design : atelier op "design" {use: un design de ta bibliothèque} ou crée le tien {name, css}'} — sans en parler.`,
        '2) Dessine. Le plus fiable : la STRUCTURE en zones JSON (pas de HTML) + TON propre CSS (style ORIGINAL, que tu inventes pour ce sujet : couleurs, formes, typographie, animations — ne copie aucun exemple) :',
        '<tool>{"name": "atelier", "args": {"op": "visual", "title": "…", "zones": [{"title": "…", "sub": "…", "variant": "…", "items": [{"title": "…", "text": "…", "tag": "…"}], "bar": 60, "foot": "…"}, {"link": "…", "sub": "…"}, {"title": "…", "grid": 64, "chip": "…"}], "css": "…ton style…", "save_kit": "nom-de-ton-kit"}}</tool>',
        '   zone : title, sub?, variant? (nom libre → classe .v-<nom>), items? (cartes : texte ou {title, text, tag}), grid? (nombre de cases), bar? (% rempli), chip?, foot? · lien entre deux zones : {link, sub?, variant?}.',
        '   Classes à styler : body, .z-row, .z-zone, .z-title, .z-sub, .z-items, .z-item (b, span), .z-tag, .z-grid i / i.on, .z-bar > i, .z-chip, .z-foot, .z-link (span, .z-line, small), .v-<nom> ; --i = ordre (animations décalées).',
        '   save_kit range ton style pour le réutiliser (kit: son nom, la prochaine fois). Rendu entièrement libre possible : op "visual" {title, html, css, js}.',
        '3) Puis réponds en 2-3 phrases en français, sans recopier le schéma.'
      ].join('\n');
    }
    if (agentMode && req.permission === 'plan') {
      system += [
        '',
        '',
        'MODE PLAN (choisi par l\'utilisateur) : tu prépares le travail, tu ne le fais PAS encore.',
        '1) Explore en LECTURE seulement (list_dir, read_file, search_files, read_docs, web) pour comprendre l\'existant : aucune écriture, aucune commande.',
        '2) Affiche ton plan avec update_plan (une étape par action concrète, toutes « pending »).',
        '3) Réponds ensuite avec : le but en une phrase, les fichiers que tu vas créer ou modifier (chemins), les risques ou questions éventuelles.',
        'Termine par la ligne exacte « Plan prêt. » L\'utilisateur cliquera sur « Exécuter ce plan » pour que tu le réalises.'
      ].join('\n');
    }
    if (agentMode) system += '\n\nLANGUE : tout ce que tu écris à l\'utilisateur, y compris la courte phrase entre deux outils, est en FRANÇAIS (jamais d\'anglais).';
    if (/atelier|sch[ée]ma|panneau de droite/i.test(askNow) && /moche|pas (tr[eè]s )?beau|laid|horrible|nul|bof|illisible|me pla[iî]t pas|aime pas|d[ée]gueu|vilain|pas ouf/i.test(askNow)) {
      system += '\n\nL\'utilisateur n\'aime pas le look actuel de l\'Atelier. Demande-lui s\'il veut que tu refasses le design ; s\'il l\'a déjà demandé clairement, crée un NOUVEAU design (atelier op "design", différent du design actuel), applique-le, puis demande-lui s\'il lui convient.';
    }
    else if (assistant) { /* outils déjà décrits dans systemFor */ }
    else if (fivem) system = baseSystem + '\n\n' + require('./fivem').prompt(fivem);

    onEvent({ type: 'stage', stage: 'main', model, mode: modeKey });
    log.info(`Chat → ${model} [mode ${modeKey}${agentMode ? `, agent ${req.permission}` : ''}${fivem ? `, FiveM ${fivem}` : ''}] (${req.messages.length} messages)`);

    /** Une génération streamée ; s'arrête dès qu'un appel d'outil est complet. */
    const maxCtx = await contextWindow(model);
    // mode agent : un seul appel d'outil peut contenir un fichier entier (page web, script) → jamais de réponse coupée à 1 500 jetons
    const lastAsk = String([...req.messages].reverse().find((m) => m.role === 'user')?.content || '').split('\n\n### ')[0];
    const deepWork = /\b(cr[ée]e|cr[ée]er|fais|fait|faire|g[ée]n[èe]re|d[ée]veloppe|code|refais|am[ée]liore|construis|con[çc]ois|design|site|page|script|ressource|interface|ui)\w*/i.test(lastAsk);
    // question longue / à plusieurs volets : la réflexion vaut le coup ; question courte : réponse directe (secondes)
    const heavyAsk = lastAsk.length > 220 || (lastAsk.match(/\?/g) || []).length > 1 || /\b(compare|optimis|con[çc]ois|plan|strat[ée]gie|tout le syst[èe]me|d[ée]taill)\w*/i.test(lastAsk);
    let canThink = false;
    try {
      const show = await (await http('/api/show', { method: 'POST', body: JSON.stringify({ model }) }, 8000)).json();
      canThink = (show.capabilities || []).includes('thinking');
    } catch { /* inconnu : pas de réflexion forcée */ }
    const stepMode = assistant ? { ...mode, num_predict: Math.max(Number(mode.num_predict) || 0, assistant.think ? 12288 : 4096) } : agentMode ? { ...mode, num_predict: Math.max(Number(mode.num_predict) || 0, deepWork && canThink ? 16384 : 8192) } : mode;
    const THINK_BUDGET = 10000; // ~3 500 jetons de réflexion par étape, largement assez pour planifier un fichier
    const makeStep = (sys, emit, minCtx = 0, opt = {}) => async (history, signal, onToken) => {
      let fit = fitContext(sys, history, stepMode, maxCtx);
      let sysUsed = sys;
      // messages trop anciens pour tenir : résumés plutôt qu'oubliés
      if (fit.dropped > 0) {
        const summary = await compactSummary(req.id, history.slice(0, fit.dropped), signal).catch((e) => { log.warn(`Résumé du contexte : ${e.message}`); return ''; });
        if (summary) {
          sysUsed = `${sys}\n\n## Résumé des échanges plus anciens (retirés du contexte pour faire de la place)\n${summary}`;
          fit = fitContext(sysUsed, history, stepMode, maxCtx);
        }
      }
      // même taille de contexte que la conversation : sinon Ollama recharge le modèle (20 s et plus)
      if (minCtx > fit.numCtx) fit.numCtx = Math.min(minCtx, maxCtx || minCtx);
      emit({ type: 'context', used: fit.used, size: fit.numCtx, max: maxCtx, dropped: fit.dropped });
      const stepCtrl = new AbortController();
      const relay = () => stepCtrl.abort();
      signal.addEventListener('abort', relay, { once: true });
      const body = {
        model,
        messages: [{ role: 'system', content: sysUsed }, ...fit.messages],
        stream: true,
        options: { ...buildOptions(stepMode), num_ctx: fit.numCtx },
        keep_alive: KEEP
      };
      // modèles « à réflexion » (qwen3, deepseek-r1…) : réflexion coupée sauf si le mode la demande,
      // sinon chaque réponse commence par un long bloc <think> (lent, et le texte d'outil arrive tard)
      // Travail de création en mode agent (site, script, ressource…) : on laisse le modèle RÉFLÉCHIR avant d'écrire.
      // Plus lent, mais bien meilleur — la qualité passe avant la vitesse.
      // réflexion pour ÉCRIRE (création) : pas pour explorer. En mode Plan l'agent ne fait que lire → réponse directe,
      // et après une simple lecture (dernier message = résultat d'outil de lecture) on enchaîne sans réfléchir.
      const lastTool = String(history[history.length - 1]?.content || '');
      const afterRead = /^<tool_result name="(list_dir|search_files|read_docs|web_search|check_url)" ok="true">/.test(lastTool); // navigation : pas besoin de réfléchir (read_file précède souvent une écriture : réflexion gardée)
      const planOnly = req.permission === 'plan';
      if (!opt.noThink && (mode.think || (agentMode && deepWork && canThink && !planOnly && !afterRead) || (assistant?.think && canThink && heavyAsk))) body.think = true;
      else if (canThink || /qwen3|deepseek-r1|gpt-oss|magistral|phi4-reasoning/i.test(model)) body.think = false;
      let text = '';
      let stats = null;
      let stoppedOnTool = false;
      let thinkChars = 0;
      let thinkCut = false;
      const tStep = Date.now();
      try {
        const res = await http('/api/chat', { method: 'POST', body: JSON.stringify(body), signal: stepCtrl.signal });
        for await (const j of ndjson(res.body)) {
          if (j.error) throw new Error(j.error);
          if (j.message?.thinking) {
            emit({ type: 'thinking', text: j.message.thinking });
            thinkChars += j.message.thinking.length;
            // réflexion qui tourne en rond (des milliers de jetons sans rien écrire) : on coupe et on enchaîne sans réflexion
            if (thinkChars > THINK_BUDGET && !text) { thinkCut = true; stepCtrl.abort(); break; }
          }
          if (j.message?.content) {
            text += j.message.content;
            onToken(j.message.content);
            if (toolLoop && agent.closesTool(text)) {
              // balise fermante oubliée par le modèle : on la remet pour que l'appel soit lu et EXÉCUTÉ
              if (/<tool>/i.test(text) && !/<\/tool>/i.test(text)) {
                const i = text.search(/<tool>/i);
                let depth = 0; let str = false; let k = text.indexOf('{', i);
                for (; k < text.length; k++) {
                  const c = text[k];
                  if (str) { if (c === '\\') k++; else if (c === '"') str = false; continue; }
                  if (c === '"') str = true; else if (c === '{') depth++; else if (c === '}' && --depth === 0) break;
                }
                text = `${text.slice(0, k + 1)}</tool>`;
              }
              stoppedOnTool = true; stepCtrl.abort(); break;
            }
          }
          if (j.done) {
            stats = {
              promptTokens: j.prompt_eval_count || 0,
              evalTokens: j.eval_count || 0,
              tokPerSec: j.eval_duration ? +(j.eval_count / (j.eval_duration / 1e9)).toFixed(1) : 0,
              totalMs: Date.now() - tStep,
              numCtx: fit.numCtx
            };
          }
        }
      } catch (e) {
        if (!(e.name === 'AbortError' && (stoppedOnTool || thinkCut))) throw e;
      } finally {
        signal.removeEventListener('abort', relay);
      }
      if (thinkCut && !signal.aborted) {
        log.warn(`Réflexion trop longue (${thinkChars} caractères) : reprise directe sans réflexion`);
        return makeStep(sys, emit, minCtx, { noThink: true })(history, signal, onToken);
      }
      return { text, stats, stoppedOnTool };
    };

    const step = makeStep(system, onEvent);

    // Génération d'UN fichier (texte brut, hors JSON) : bien plus fiable pour un petit modèle que du code dans un appel d'outil
    const mainCtx = fitContext(system, req.messages, mode, maxCtx).numCtx;
    const generate = async (sysText, prompt, signal) => {
      const r = await makeStep(sysText, () => {}, mainCtx, { noThink: true })([{ role: 'user', content: prompt }], signal || ctrl.signal, () => {});
      return r.text;
    };

    // Sous-session : un agent enfant (même modèle, historique neuf) traite une sous-tâche ;
    // ses événements sont marqués « sub » pour être rangés dans une session enfant de l'interface.
    let subCount = 0;
    // Spécialistes : chaque sous-session reçoit le savoir-faire de son domaine (autre « IA » entraînée par ses consignes)
    const SPECIALISTS = {
      props: 'Tu es l\'IA SPÉCIALISTE PROPS / MOBILIER : tu meubles et décores. Cherche d\'abord les props EXISTANTS (zox_props/stream et autres dossiers stream, search_files glob "*.ydr" ; props natifs GTA), puis les modèles fournis (.skp, .obj…) que tu convertis avec fivem_create_prop ; si rien n\'existe, modélise l\'objet par IA avec fivem_ai_prop {prompt en anglais, name, height}. Donne pour chaque meuble : nom du modèle, position locale, rotation. Ne supprime rien d\'existant.',
      images: 'Tu es l\'IA SPÉCIALISTE IMAGES / TEXTURES : tu crées des textures sans raccord (generate_texture), des images et icônes (generate_image, transparent pour les objets), tu retouches (edit_image). Prompts en anglais très précis. Vérifie chaque résultat avec analyze_image et refais ce qui n\'est pas parfait. Renvoie la liste des fichiers créés.',
      scripts: 'Tu es l\'IA SPÉCIALISTE SCRIPTS FiveM (Lua ESX/ZOX, NUI). Code complet, vérifié (check_files) avant de rendre la main.',
      mapping: 'Tu es l\'IA SPÉCIALISTE MAPPING (bâtiments GTA, ouvertures, collisions).',
      shell: 'Tu es l\'IA SPÉCIALISTE SHELLS (intérieurs sur mesure, cloisons, textures).',
      vehicules: 'Tu es l\'IA SPÉCIALISTE VÉHICULES (import, textures, marques).',
      '3d': 'Tu es l\'IA SPÉCIALISTE MODÉLISATION 3D : plan coté → blender_model (script bpy précis) ; texte ou photo → generate_3d (.glb texturé).'
    };
    const delegate = async (title, task, specialist = '') => {
      const sub = `s${++subCount}`;
      const emit = (ev) => onEvent({ ...ev, sub });
      onEvent({ type: 'sub_start', sub, title: specialist ? `${title} · IA ${specialist}` : title, task });
      log.info(`Sous-session « ${title} »${specialist ? ` (spécialiste ${specialist})` : ''}`);
      let text = '';
      const subFivem = ['props', 'scripts', 'mapping', 'shell', 'vehicules', '3d'].includes(specialist) ? specialist : fivem;
      const subSystem = baseSystem + '\n\n' + agent.toolPrompt({ fivem: subFivem, sub: true }) + `\n\n${SPECIALISTS[specialist] ? SPECIALISTS[specialist] + '\n' : ''}Tu es une SOUS-SESSION : fais uniquement la sous-tâche demandée, puis résume en 3 lignes ce que tu as fait.`;
      try {
        const r = await agent.run({
          step: makeStep(subSystem, emit),
          messages: [{ role: 'user', content: task }],
          signal: ctrl.signal,
          onEvent: (ev) => { if (ev.type === 'token') text += ev.text; emit(ev); },
          permission: req.permission,
          confirm: (payload) => req.confirm({ ...payload, sub: title }),
          checkpointId: req.id,
          maxSteps: specialist ? 60 : 30,
          sub: true
        });
        const summary = text.replace(/<tool>[\s\S]*?<\/tool>/g, '').trim().slice(-2000);
        onEvent({ type: 'sub_end', sub, ok: true, summary, actions: r.actions, stats: r.stats });
        return { ok: true, summary, changed: r.changed };
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        onEvent({ type: 'sub_end', sub, ok: false, summary: e.message });
        return { ok: false, summary: e.message };
      }
    };

    let result;
    if (assistant) {
      result = await require('./assistants').run({ step, messages: req.messages, signal: ctrl.signal, onEvent, assistant, images: Array.isArray(req.images) ? req.images : [], http });
    } else if (agentMode) {
      ctrl.agentic = true;
      result = await agent.run({
        drawOnly,
        atelierTheme: String(req.atelierTheme || ''),
        inbox: () => ctrl.inbox.splice(0),
        gate: async () => {
          if (!ctrl.paused) return;
          onEvent({ type: 'stage', stage: 'pause', label: 'En pause — clique sur Reprendre' });
          await ctrl.gate();
          onEvent({ type: 'stage', stage: 'main', label: 'Reprise du travail' });
        },
        step,
        messages: req.messages,
        signal: ctrl.signal,
        onEvent,
        permission: req.permission,
        confirm: (payload) => req.confirm(payload),
        checkpointId: req.id,
        delegate,
        generate,
        fivem,
        models: Array.isArray(req.models) ? req.models.filter((m) => m && typeof m.path === 'string').slice(0, 8) : [],
        pcEnabled: !!s.pc?.enabled
      });
    } else {
      const r = await step(req.messages, ctrl.signal, (t) => onEvent({ type: 'token', text: t }));
      result = { stats: r.stats, actions: [], changed: [] };
    }
    const stats = result.stats ? { ...result.stats, totalMs: Date.now() - t0 } : null;
    if (stats) log.info(`Réponse ${model} : ${stats.evalTokens} tokens, ${stats.tokPerSec} tok/s, ${(stats.totalMs / 1000).toFixed(1)} s${result.actions.length ? `, ${result.actions.length} action(s)` : ''}`);
    try { require('./usage').record({ stats, actions: result.actions, changed: result.changed || [] }); } catch (e) { log.warn(`Activité : ${e.message}`); }
    return { ok: true, model, mode: modeKey, stats, actions: result.actions, changed: result.changed || [], checkpoint: (result.changed || []).length ? req.id : null };
  } catch (e) {
    if (e.name === 'AbortError') {
      log.warn('Génération interrompue par l\'utilisateur.');
      return { ok: false, aborted: true, model };
    }
    let msg = e.message;
    if (/fetch failed|ECONNREFUSED/i.test(msg)) {
      msg = findOllama()
        ? `Ollama injoignable sur ${base()} — il sera relancé à ta prochaine demande, réessaie.`
        : `Ollama n'est pas installé — clique sur la pastille « Ollama » en haut à droite pour l'installer.`;
    }
    else if (/402|payment required|insufficient|credit/i.test(msg) && /:cloud|cloud/i.test(model + msg)) msg = `Le modèle cloud « ${model} » demande des crédits Ollama (compte à 0 $). Ajoute des crédits ou prends l'offre Pro sur ollama.com, ou choisis qwen3.6:35b-a3b-coding (local, gratuit).`;
    else if (/401|unauthorized/i.test(msg) && /cloud/i.test(model)) msg = `Le modèle cloud « ${model} » demande d'être connecté à Ollama : lance « ollama signin » dans un terminal.`;
    else if (/not found/i.test(msg) && moe.isMoe(model)) msg = `Modèle MoE « ${model} » absent — installe-le dans Modèles d'IA > Gros modèles MoE.`;
    else if (/not found/i.test(msg)) msg =`Modèle « ${model} » absent — télécharge-le (ollama pull ${model}).`;
    else if (/does not support thinking/i.test(msg)) msg = `Le modèle « ${model} » ne supporte pas le mode thinking natif — décoche « think » dans ce mode.`;
    log.error(msg);
    return { ok: false, error: msg, model };
  } finally {
    active.delete(req.id);
    offStop();
    require('./pc').hideOverlay(1500);
    if (acquired) release();
  }
}

// ---------------------------------------------------------------------------
// Démarrage automatique et discret de « ollama serve »
// ---------------------------------------------------------------------------
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

let lastStartAttempt = 0;
const diagState = { lastStart: null, startedAt: null, serveLog: '', serveExit: null };
let starting = null;

function isLocalHost() {
  try {
    const h = new URL(base()).hostname;
    return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(h);
  } catch { return false; }
}

/** Cherche ollama.exe : chemin configuré, emplacements d'install standard, puis PATH. */
function findOllama() {
  const env = process.env;
  const candidates = [
    settings.get().ollama.exePath,
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama.exe'),
    env.ProgramFiles && path.join(env.ProgramFiles, 'Ollama', 'ollama.exe'),
    ...(env.PATH || '').split(';').filter(Boolean).map((d) => path.join(d, 'ollama.exe'))
  ].filter(Boolean);
  return candidates.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
}

async function waitOnline(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { await http('/api/version', {}, 1500); return true; } catch { await new Promise((r) => setTimeout(r, 700)); }
  }
  return false;
}

/**
 * Lance « ollama serve » en arrière-plan (fenêtre cachée, détaché) si l'API locale
 * ne répond pas. Le serveur continue de tourner après fermeture de l'app, comme
 * l'application officielle Ollama ; les modèles se déchargent seuls (keep_alive).
 */
function ensureRunning({ force = false, onDemand = false } = {}) {
  if (starting) return starting;
  starting = (async () => {
    const s = settings.get();
    diagState.startedAt = new Date().toISOString();
    if (!force && !onDemand && !s.ollama.autoStart) return { started: false, reason: 'disabled' };
    if (!isLocalHost()) return { started: false, reason: 'remote' };
    try { await http('/api/version', {}, 1500); return { started: false, reason: 'already-running' }; } catch { /* hors ligne */ }
    // le port répond mais pas l'API : un Ollama est là mais occupé → surtout ne pas en lancer un second (conflit de port)
    if (!force && await portOpen()) {
      if (await waitOnline(60_000)) return { started: false, reason: 'already-running' };
      return { started: false, reason: 'busy', why: 'Ollama tourne mais ne répond pas (occupé ou bloqué) : quitte-le depuis la barre des tâches puis relance Claudette' };
    }

    const exe = findOllama();
    if (!exe) {
      log.warn('Ollama n\'est pas installé (ollama.exe introuvable) — clique sur la pastille « Ollama » pour l\'installer.');
      return { started: false, reason: 'not-installed' };
    }
    lastStartAttempt = Date.now();
    const u = new URL(base());
    // Dossier de secours quand %USERPROFILE%\.ollama est INTERDIT en écriture (accès contrôlé aux dossiers de
    // Windows Defender, antivirus, droits cassés) : « mkdir C:\Users\x\.ollama: Access is denied » → serve s'arrête.
    // Ollama prend son dossier dans le profil (USERPROFILE) : on lui donne un profil + dossier de modèles à nous.
    const altHome = path.join(process.env.LOCALAPPDATA || require('os').tmpdir(), 'Claudette', 'ollama');
    const altFlag = path.join(altHome, 'utiliser-ce-dossier.txt');
    const launch = async (useAlt) => {
      const env = { ...process.env, OLLAMA_HOST: `${u.hostname}:${u.port || 11434}` };
      // disque choisi par l'utilisateur pour les modèles (fenêtre « Modèles d'IA »)
      const chosen = settings.get().ollama.modelsDir;
      if (chosen) { fs.mkdirSync(chosen, { recursive: true }); env.OLLAMA_MODELS = chosen; }
      if (useAlt) {
        fs.mkdirSync(path.join(altHome, 'models'), { recursive: true });
        Object.assign(env, { USERPROFILE: altHome, HOME: altHome, OLLAMA_MODELS: chosen || process.env.OLLAMA_MODELS || path.join(altHome, 'models') });
      }
      log.info(`Démarrage d'Ollama en arrière-plan : ${exe} serve${useAlt ? ` (dossier de secours ${altHome})` : ''}`);
      // PAS de detached : un processus détaché n'a pas de console, et chaque « ollama runner » lancé
      // au chargement d'un modèle (premier chat) ouvrirait alors sa propre fenêtre cmd visible.
      // Avec windowsHide seul, ollama reçoit une console cachée héritée par tous ses sous-processus.
      const child = spawn(exe, ['serve'], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, env });
      const st = { errText: '', exited: null };
      // journal d'ollama serve gardé en continu (diagnostic : il peut aussi s'arrêter PLUS TARD, ex. plantage GPU)
      child.stderr?.on('data', (d) => { st.errText = (st.errText + d.toString()).slice(-4000); diagState.serveLog = (diagState.serveLog + d.toString()).slice(-12000); });
      child.on('exit', (code) => {
        st.exited = code; diagState.serveExit = { code, at: new Date().toISOString() };
        if (stoppedByUs) log.info('Ollama arrêté (aucune demande en cours).');
        else log.error(`ollama serve s'est arrêté (code ${code})`);
      });
      child.on('error', (e) => log.error(`Lancement d'Ollama impossible : ${e.message}`));
      child.unref();
      // premier lancement sur un PC lent (antivirus, détection GPU) : jusqu'à 90 s — mais on arrête d'attendre s'il est déjà mort
      const end = Date.now() + 90_000;
      let ok = false;
      while (Date.now() < end && st.exited === null) {
        try { await http('/api/version', {}, 1500); ok = true; break; } catch { await new Promise((r) => setTimeout(r, 700)); }
      }
      return { ok, ...st };
    };
    let useAlt = fs.existsSync(altFlag);
    let res = await launch(useAlt);
    if (!res.ok && !useAlt && /could not create directory|access is denied|permission denied|acc[eè]s refus[ée]/i.test(res.errText)) {
      log.warn(`Ollama ne peut pas écrire dans le profil Windows (${(res.errText.match(/mkdir ([^:]+)/) || [])[1] || '.ollama'} refusé : accès contrôlé aux dossiers / antivirus) → relance avec le dossier de secours ${altHome}`);
      useAlt = true;
      res = await launch(true);
      if (res.ok) { try { fs.writeFileSync(altFlag, `Ollama utilise ce dossier car ${process.env.USERPROFILE}\\.ollama est interdit en écriture (${new Date().toISOString()}).`); } catch { /* */ } }
    }
    const ok = res.ok; const errText = res.errText; const exited = res.exited;
    if (ok) log.info(`Ollama démarré${useAlt ? ' (dossier de secours)' : ''}`);
    else {
      const why = /only one usage|address already in use|bind/i.test(errText)
        ? `le port ${u.port || 11434} est déjà pris par un autre programme (ou un Ollama bloqué : quitte-le depuis la barre des tâches et relance)`
        : /could not create directory|access is denied/i.test(errText)
          ? `Windows interdit à Ollama d'écrire ses fichiers (accès contrôlé aux dossiers de Windows Defender ou antivirus) : autorise ollama.exe dans Sécurité Windows > Protection contre les ransomwares > Autoriser une application`
          : exited !== null ? `ollama serve s'est arrêté (code ${exited})` : 'pas de réponse après 90 s';
      log.error(`Ollama lancé mais l'API ne répond pas : ${why}${errText ? `\n${errText.split('\n').filter(Boolean).slice(-8).join('\n')}` : ''}`);
      return { started: false, reason: 'timeout', why, exe };
    }
    return { started: ok, reason: ok ? 'started' : 'timeout', exe };
  })().then((r) => { diagState.lastStart = r; return r; }).finally(() => { starting = null; });
  return starting;
}

// ---------------------------------------------------------------------------
// Ollama À LA DEMANDE : lancé au début d'une demande, fermé à la fin
// (après un court délai) s'il n'y a plus de demande Claudette ni d'autre programme connecté.
// ---------------------------------------------------------------------------
const IDLE_STOP_MS = 15_000;
let users = 0;
let idleTimer = null;
let stoppedByUs = false;

/** Une demande a besoin d'Ollama : on le lance s'il ne tourne pas. */
async function acquire() {
  users++;
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  stoppedByUs = false;
  let r;
  try { r = await ensureRunning({ onDemand: true }); } catch (e) { r = { started: false, reason: 'timeout', why: e.message }; }
  if (r && /timeout|not-installed|busy/.test(r.reason)) log.warn(`Ollama à la demande : ${r.why || r.reason}`);
  return r;
}

/** Fin d'une demande : s'il n'en reste aucune, arrêt d'Ollama après IDLE_STOP_MS. */
function release() {
  users = Math.max(0, users - 1);
  if (users || idleTimer) return;
  idleTimer = setTimeout(() => { idleTimer = null; stopIfIdle().catch((e) => log.warn(`Arrêt d'Ollama : ${e.message}`)); }, IDLE_STOP_MS);
}

/** Autres programmes (que Claudette) connectés à l'API Ollama en ce moment. */
function otherClients() {
  let port = 11434;
  try { port = Number(new URL(base()).port) || 11434; } catch { /* défaut */ }
  const ps = `$ErrorActionPreference='SilentlyContinue'; Get-NetTCPConnection -RemotePort ${port} -State Established | ForEach-Object { $p = Get-Process -Id $_.OwningProcess; "$($_.OwningProcess)|$($p.ProcessName)" } | Sort-Object -Unique`;
  return new Promise((resolve) => execFile('powershell.exe', ['-NoProfile', '-Command', ps], { windowsHide: true, timeout: 15_000 }, (_e, out) => {
    const mine = new Set([process.pid, process.ppid]);
    resolve(String(out || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      .map((l) => { const [pid, name] = l.split('|'); return { pid: Number(pid), name: name || '?' }; })
      // une AUTRE fenêtre Claudette (ou un autre programme Electron) compte comme client : on ne lui coupe pas Ollama
      .filter((c) => !mine.has(c.pid) && !/^(ollama|ollama app)$/i.test(c.name)));
  }));
}

const killImage = (img) => new Promise((r) => execFile('taskkill.exe', ['/IM', img, '/T', '/F'], { windowsHide: true }, () => r()));

/** Ferme Ollama si personne ne s'en sert (ni Claudette, ni un autre programme). */
async function stopIfIdle({ quitting = false } = {}) {
  if (users || !isLocalHost() || starting) return false;
  if (!(await portOpen().catch(() => false))) return false; // déjà fermé
  const others = await otherClients();
  if (others.length) {
    log.info(`Ollama laissé ouvert : utilisé par ${others.map((c) => `${c.name} (${c.pid})`).join(', ')}`);
    if (!quitting && !idleTimer) idleTimer = setTimeout(() => { idleTimer = null; stopIfIdle().catch(() => {}); }, 60_000);
    return false;
  }
  if (users) return false; // une demande est arrivée pendant la vérification
  stoppedByUs = true;
  // l'appli de la barre des tâches relancerait le serveur : fermée aussi ; /T emporte les « ollama runner »
  await killImage('ollama app.exe');
  await killImage('ollama.exe');
  log.info('Ollama fermé : aucune demande en cours.');
  return true;
}

const idleStopped = () => stoppedByUs;

// ---------------------------------------------------------------------------
// Dossier des modèles Ollama (disque choisi par l'utilisateur)
// ---------------------------------------------------------------------------
const defaultModelsDir = () => path.join(require('os').homedir(), '.ollama', 'models');
function modelsDir() { return settings.get().ollama.modelsDir || process.env.OLLAMA_MODELS || defaultModelsDir(); }
function dirSize(d) {
  let n = 0;
  try {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      n += e.isDirectory() ? dirSize(p) : (() => { try { return fs.statSync(p).size; } catch { return 0; } })();
    }
  } catch { /* absent */ }
  return n;
}
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
/**
 * Change le dossier des modèles : Ollama est arrêté, les modèles déjà installés sont DÉPLACÉS vers le nouveau
 * dossier (sinon Ollama ne les verrait plus), puis Ollama redémarre dessus. Vaut aussi pour l'appli Ollama officielle.
 */
async function setModelsDir(target) {
  const cur = modelsDir();
  if (samePath(cur, target)) return { changed: false };
  if (users) throw new Error('une réponse est en cours : réessaie quand elle est terminée');
  stoppedByUs = true;
  await killImage('ollama app.exe');
  await killImage('ollama.exe');
  await new Promise((r) => setTimeout(r, 1500));
  const moved = fs.existsSync(path.join(cur, 'blobs')) ? dirSize(cur) : 0;
  fs.mkdirSync(target, { recursive: true });
  if (moved) {
    log.info(`Déplacement des modèles Ollama (${(moved / 1e9).toFixed(1)} Go) : ${cur} → ${target}`);
    const code = await new Promise((r) => execFile('robocopy', [cur, target, '/E', '/MOVE', '/R:1', '/W:1', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'], { windowsHide: true, timeout: 6 * 3600_000 }, (e) => r(e ? (typeof e.code === 'number' ? e.code : 16) : 0)));
    if (code >= 8) throw new Error(`déplacement des modèles impossible (robocopy code ${code}) — rien n'a été changé`);
  }
  const store = samePath(target, defaultModelsDir()) ? '' : target;
  settings.set({ ollama: { modelsDir: store } });
  if (store) process.env.OLLAMA_MODELS = store; else delete process.env.OLLAMA_MODELS;
  // variable utilisateur : l'appli Ollama de la barre des tâches utilisera le même dossier
  const v = store ? `'${store.replace(/'/g, "''")}'` : '$null';
  await new Promise((r) => execFile('powershell.exe', ['-NoProfile', '-Command', `[Environment]::SetEnvironmentVariable('OLLAMA_MODELS', ${v}, 'User')`], { windowsHide: true, timeout: 20_000 }, () => r()));
  log.info(`Modèles Ollama désormais dans ${target}`);
  await ensureRunning({ force: true });
  return { changed: true, movedGB: +(moved / 1e9).toFixed(1), dir: target };
}

/** Relance auto si Ollama tombe (au plus une tentative par minute). */
function maybeRestart() {
  if (Date.now() - lastStartAttempt < 60_000) return;
  lastStartAttempt = Date.now();
  ensureRunning();
}

/** Installation via winget (déclenchée par l'utilisateur depuis l'interface). */
function install() {
  log.info('Installation d\'Ollama via winget… (peut prendre quelques minutes)');
  return new Promise((resolve, reject) => {
    execFile('winget', ['install', '--id', 'Ollama.Ollama', '-e', '--silent', '--accept-package-agreements', '--accept-source-agreements'],
      { windowsHide: true, timeout: 15 * 60_000 }, async (err, stdout) => {
        if (err && !findOllama()) {
          log.error(`winget : ${err.message}`);
          return reject(new Error('Installation échouée — installe Ollama manuellement depuis ollama.com/download.'));
        }
        log.info('Ollama installé ');
        resolve(await ensureRunning({ force: true }));
      });
  });
}

function abort(id) {
  const c = active.get(id);
  if (c) { if (c.resume) c.resume(); c.abort(); }
  return !!c;
}
/** Indication de l'utilisateur pendant le travail : transmise à l'agent avant sa prochaine action. */
function steer(id, text) {
  const c = active.get(id);
  if (!c || !c.agentic) return false;
  c.inbox.push(String(text || '').slice(0, 8000));
  if (c.paused) pause(id, false); // une indication relance le travail
  return true;
}
/** Pause / reprise : l'action en cours se termine, puis l'agent attend. */
function pause(id, on) {
  const c = active.get(id);
  if (!c) return false;
  c.paused = !!on;
  if (!on && c.resume) { const r = c.resume; c.resume = null; r(); }
  return true;
}

module.exports = { modelsDir, setModelsDir, dirSize, diagState, portOpen, warm, autoModel, status, listModels, pull, chat, abort, steer, pause, requiredModels, ensureRunning, maybeRestart, install, findOllama, http, acquire, release, stopIfIdle, idleStopped };
