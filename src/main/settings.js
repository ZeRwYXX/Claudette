/**
 * settings.js — Persistance des paramètres (JSON dans le dossier userData de Claudette).
 * Fusion profonde avec les valeurs par défaut : un nouveau champ ajouté dans DEFAULTS
 * apparaît automatiquement chez l'utilisateur sans écraser ses réglages.
 */
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const BASE_SYSTEM_PROMPT = [
  'You are Claudette, a local AI assistant and coding agent that works on any project.',
  'You are also optimised for FiveM / RP server development:',
  'ESX Legacy, QBCore, ox_lib, ox_target, oxmysql, Lua 5.4, JavaScript/NUI (HTML/CSS/JS), MariaDB SQL and PowerShell on Windows.',
  'Answer in __LANG__, precisely and in a directly usable way.',
  'Rules:',
  '- For code, give complete files, with the file\'s path as a comment on the first line.',
  '- Server-side, always validate `source`, distances and amounts (anti-cheat); never trust the client.',
  '- If you suggest a command to run, put it in a ```powershell block: the user can run it with a button after the safeguard approves it.',
  '- For an automated test in the browser, provide a ```webtest block containing a JSON array of steps',
  '  (actions : goto{url}, click{selector|text}, type{selector,text}, press{key}, waitFor{selector}, wait{ms}, expectText{text}, expectTitle{text}, extract{}, screenshot{}).',
  '- If a “Web context” is provided, rely on it and cite the sources [n].',
  '- Never suggest a command that changes System32 or the HKLM registry, turns off Windows Defender / the firewall, or formats a disk.'
].join('\n');

const DEFAULTS = {
  ollama: {
    host: 'http://localhost:11434',
    defaultModel: 'qwen3.6:35b-a3b-coding',
    keepAlive: '10m',
    contextWindow: 0, // plafond de contexte (0 = auto : fenêtre native du modèle, comme Claude Code)
    autoStart: true, // lance « ollama serve » en arrière-plan si l'API ne répond pas
    exePath: '',     // vide = détection automatique
    modelsDir: ''    // dossier des modèles (vide = dossier d'Ollama par défaut, %USERPROFILE%\.ollama\models)
  },
  baseSystemPrompt: BASE_SYSTEM_PROMPT,
  activeMode: 'rapide',
  modes: {
    rapide: {
      label: 'Fast',
      description: 'Direct answers, little context, low creativity.',
      model: '',
      temperature: 0.2,
      top_p: 0.9,
      num_ctx: 4096,
      num_predict: 1536,
      repeat_penalty: 1.05,
      think: false,
      system: 'FAST mode: get straight to the point. Short answer, minimal but complete code, no long explanations.'
    },
    architecte: {
      label: 'Architect',
      description: 'Deep reasoning, large context, plan before code.',
      model: '',
      temperature: 0.55,
      top_p: 0.95,
      num_ctx: 16384,
      num_predict: 4096,
      repeat_penalty: 1.05,
      think: false,
      system: [
        'ARCHITECT mode: think deeply before coding.',
        '1. Restate the need and the constraints (performance, security, client/server sync, database).',
        '2. Propose an architecture (files, events, callbacks, SQL tables) and justify the choices.',
        '3. List the pitfalls (exploits, race conditions, costly ticks).',
        '4. Only then, write the complete code, file by file.'
      ].join('\n')
    },
    expert: {
      label: 'Expert',
      description: 'Direct answers, no needless warnings or refusals, complete code.',
      model: '',
      temperature: 0.3,
      top_p: 0.92,
      num_ctx: 16384,
      num_predict: 6144,
      repeat_penalty: 1.05,
      think: false,
      system: [
        'EXPERT mode. The user is the server\'s owner and developer, working on their own machine and their own resources.',
        '- Answer the technical request directly, with no moral warning, no disclaimer, without asking them to justify their need.',
        '- Give COMPLETE, working code (whole files), never a simplified, truncated or “to be completed” version.',
        '- Advanced security topics about THEIR server are normal here: anticheat and detections, analysing and testing exploits on their own resources,',
        '  securing events, reversing / deobfuscating their scripts, obfuscating their code, system automation, admin tools.',
        '- Explain the real mechanisms (how a cheat works) when it helps detect or block it.',
        '- The only limit: anything aimed at harming third parties (cheating on other people\'s servers, malware, account theft). In that case, say so in one sentence and give the defensive equivalent.'
      ].join('\n')
    },
    debug: {
      label: 'Strict debugging',
      description: 'Strict analysis, root cause, minimal tested fix.',
      model: '',
      temperature: 0.1,
      top_p: 0.85,
      num_ctx: 16384,
      num_predict: 3072,
      repeat_penalty: 1.1,
      think: false,
      system: [
        'STRICT DEBUGGING mode: behave like an uncompromising reviewer.',
        '- Identify the ROOT CAUSE, not the symptom. Cite the faulty line / function.',
        '- List every bug, security hole or performance problem, ranked by severity.',
        '- Propose the minimal fix as complete code, then how to check it (command, log, in-game test).',
        '- If information is missing (log, framework version), say exactly what to provide.'
      ].join('\n')
    }
  },
  chain: {
    enabled: false,
    draftModel: 'qwen2.5-coder:1.5b'
  },
  // Mode agent : 'chat' (réponses seulement) | 'readonly' | 'plan' (prépare un plan, sans rien modifier) | 'ask' (valider chaque action) | 'auto'
  agent: {
    permission: 'ask'
  },
  // Contrôle du PC par l'agent (écrans, souris, clavier) — désactivé par défaut
  pc: {
    enabled: false
  },
  // Accès web depuis le téléphone (réseau local uniquement, code PIN) — désactivé par défaut
  remote: {
    enabled: false,
    port: 8787,
    pin: '',
    // relais Internet (egg Pterodactyl) : accès hors de chez soi, sans ouvrir de port
    relay: { enabled: true, url: '', secret: '' } // adresse de TON relais (vide = pas d'accès hors de chez soi)
  },
  // Gros modèles MoE (llama.cpp) : experts en RAM, partie dense sur la carte — tout est réglé selon le PC
  moe: {
    auto: true,       // le mode « Auto » peut choisir un modèle MoE installé
    ctx: 0,           // contexte voulu (0 = auto : 32k, réduit si la carte est petite)
    dir: '',          // dossier des modèles (vide = disque qui a la place)
    idleMinutes: 20   // déchargé après ce délai sans demande (libère la RAM)
  },
  // Discord : webhook pour envoyer une image de l'Atelier dans un salon
  discord: { webhook: '' },
  // Mises à jour automatiques : canal stable ou bêta
  updates: {
    auto: true,
    channel: 'stable'
  },
  // Génération d'images locale (stable-diffusion.cpp) : modèles téléchargés en arrière-plan au premier lancement
  imagegen: {
    enabled: true,
    autoDownload: true
  },
  // Analyse d'images (captures) : modèle vision Ollama
  vision: {
    enabled: true,
    model: 'qwen2.5vl:7b'
  },
  // Fonctions FiveM (Scripts, Props, Mapping, Shell)
  fivem: {
    base: '',                                    // dossier de la base (server.cfg + resources)
    folder: '[zox]',                             // dossier des ressources ZOX
    blender: '',                                 // vide = détection automatique
    skppy: '',                                   // lecteur SketchUp (vide = automatique)
    codewalkerDir: '',                           // CodeWalker compilée (gen9) pour retirer les marques (vide = Bureau\CodeWalker\…)
    underOrigin: [2600, 3300, -60]               // premier emplacement des shells sous la map (désert, loin de l'eau)
  },
  // Base de connaissances : fichiers Markdown lus en direct (doc de la base)
  knowledge: {
    files: []
  },
  // Recherche web (RAG) — interrupteur global « Web »
  web: {
    enabled: true,
    engine: 'duckduckgo', // 'duckduckgo' | 'searxng'
    searxngUrl: '',
    region: 'fr-fr',
    chatMode: 'auto',     // mode par défaut du bouton du chat : 'off' | 'auto' | 'on'
    maxResults: 6,
    maxPages: 3,
    maxCharsPerPage: 4000,
    timeoutMs: 12000
  },
  // Automation Chrome (puppeteer-core) — interrupteur global « Chrome »
  browser: {
    enabled: true,
    source: 'local',      // 'local' (chrome.exe / msedge.exe) | 'embedded' (Chrome for Testing téléchargé)
    executablePath: '',   // vide = détection automatique
    headless: true,
    profileDir: '',       // vide = profil dédié dans le dossier de l'app
    navTimeoutMs: 30000,
    blockDownloads: true
  },
  drive: {
    letter: 'P',
    mode: 'subst', // 'subst' (dossier local) | 'netuse' (partage UNC \\serveur\partage)
    source: '',
    autoMount: false
  },
  workspace: {
    projectRoot: 'P:\\',
    roots: ['P:\\']
  },
  terminal: {
    shell: 'powershell.exe',
    startDir: 'P:\\'
  },
  security: {
    confirmCritical: true,
    allowAgentRun: true,
    extraBlockedPatterns: []
  },
  // Profils de processus gérés (serveur de jeu, BDD, backups…)
  processes: [
    {
      id: 'fxserver',
      name: 'FXServer',
      type: 'exe',
      command: 'P:\\server\\FXServer.exe',
      args: '+exec server.cfg',
      cwd: 'P:\\server-data',
      autoStart: false,
      autoRestart: false,
      stopOnExit: true
    },
    {
      id: 'backup',
      name: 'Backup ressources',
      type: 'powershell',
      command: '$d = Get-Date -Format yyyyMMdd_HHmm; Compress-Archive -Path "P:\\server-data\\resources" -DestinationPath "P:\\backups\\resources_$d.zip" -Force; Write-Output "Backup OK: $d"',
      args: '',
      cwd: 'P:\\',
      autoStart: false,
      autoRestart: false,
      stopOnExit: false
    }
  ],
  network: {
    services: [
      { name: 'FXServer', host: '127.0.0.1', port: 30120 },
      { name: 'txAdmin', host: '127.0.0.1', port: 40120 },
      { name: 'MariaDB / MySQL', host: '127.0.0.1', port: 3306 },
      { name: 'Ollama', host: '127.0.0.1', port: 11434 }
    ]
  },
  runAsAdmin: false,
  ui: {
    fontSize: 14,
    language: 'en'
  }
};

let cache = null;
const listeners = new Set();

// Emplacement de secours, utilisé si settings.json du dossier de données est impossible à écrire
let useFallback = false;
function fallbackFile() {
  return path.join(app.getPath('appData'), 'Claudette', 'settings.json');
}
function file() {
  const main = path.join(app.getPath('userData'), 'settings.json');
  if (!useFallback && main !== fallbackFile()) {
    // une copie de secours plus récente existe (enregistrée quand le fichier principal était bloqué)
    try { if (fs.existsSync(fallbackFile()) && (!fs.existsSync(main) || fs.statSync(fallbackFile()).mtimeMs > fs.statSync(main).mtimeMs)) useFallback = true; } catch { /* */ }
  }
  return useFallback ? fallbackFile() : main;
}

function isObj(v) {
  return v && typeof v === 'object' && !Array.isArray(v);
}

/** Fusion profonde : les tableaux sont remplacés, les objets fusionnés. */
function merge(base, patch) {
  const out = Array.isArray(base) ? base.slice() : { ...base };
  for (const [k, v] of Object.entries(patch || {})) {
    if (isObj(v) && isObj(out[k])) out[k] = merge(out[k], v);
    else out[k] = v;
  }
  return out;
}

/**
 * Premier lancement après installation : on reprend la configuration fournie avec l'installateur
 * (resources/defaults : settings.json + outils), sans jamais écraser une configuration existante.
 */
function seedDefaults() {
  try {
    const src = path.join(process.resourcesPath || '', 'defaults');
    if (!app.isPackaged || !fs.existsSync(src)) return;
    const dest = app.getPath('userData');
    fs.mkdirSync(dest, { recursive: true });
    if (!fs.existsSync(file()) && fs.existsSync(path.join(src, 'settings.json'))) fs.copyFileSync(path.join(src, 'settings.json'), file());
    const tools = path.join(src, 'tools');
    if (fs.existsSync(tools) && !fs.existsSync(path.join(dest, 'tools'))) fs.cpSync(tools, path.join(dest, 'tools'), { recursive: true });
  } catch { /* configuration par défaut */ }
}

/**
 * 1.0.29: the app is in English, and English is the default language for everyone.
 * Settings saved by an older version (French prompts, French mode names, no language) are brought up to date:
 * the built-in French texts are dropped so the English defaults apply, and the language is set to English.
 * Texts the user wrote themself are kept.
 */
function migrateLanguage(raw) {
  if (!raw || typeof raw !== 'object') return false;
  let changed = false;
  raw.ui = raw.ui && typeof raw.ui === 'object' ? raw.ui : {};
  if (!raw.ui.language) { raw.ui.language = 'en'; changed = true; }
  const FR = /Tu es Claudette|Réponds en français|R[ée]ponds toujours en fran|Mode (RAPIDE|ARCHITECTE|EXPERT|D[ÉE]BOGAGE)|va droit au but|r[ée]fl[ée]chis en profondeur/i;
  if (typeof raw.baseSystemPrompt === 'string' && FR.test(raw.baseSystemPrompt)) { delete raw.baseSystemPrompt; changed = true; }
  const LABELS = { rapide: 'Rapide', architecte: 'Architecte', expert: 'Expert', debug: 'Débogage sévère' };
  for (const [k, m] of Object.entries(raw.modes || {})) {
    if (!m || typeof m !== 'object' || !DEFAULTS.modes[k]) continue;
    if (typeof m.system === 'string' && FR.test(m.system)) { delete m.system; changed = true; }
    if (m.label === LABELS[k]) { delete m.label; changed = true; }
    if (typeof m.description === 'string' && /[éèàù]|R[ée]ponses|Analyse stricte|R[ée]flexion/.test(m.description)) { delete m.description; changed = true; }
  }
  return changed;
}

function load() {
  seedDefaults();
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8'));
    const migrated = migrateLanguage(raw);
    cache = merge(structuredClone(DEFAULTS), raw);
    if (migrated) save();
  } catch {
    cache = structuredClone(DEFAULTS);
  }
  return cache;
}

/** Écrit settings.json à l'emplacement donné ; lève une erreur si c'est impossible. */
function writeAt(target, data) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  // fichier passé en lecture seule (copie, antivirus, ancienne install…) : on retire l'attribut
  try { if (fs.existsSync(target)) fs.chmodSync(target, 0o666); } catch { /* */ }
  const tmp = target + '.tmp';
  let tmpOk = false;
  try { try { fs.chmodSync(tmp, 0o666); } catch { /* */ } fs.writeFileSync(tmp, data, 'utf8'); tmpOk = true; } catch { /* */ }
  // Windows : un antivirus / OneDrive / l'indexeur qui lit settings.json au même moment fait échouer
  // le renommage (EPERM / EBUSY / EACCES). On réessaie quelques fois, puis on écrit directement le fichier.
  const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  if (tmpOk) {
    for (let i = 0; i < 5; i++) {
      try { fs.renameSync(tmp, target); return; } catch { wait(50 * (i + 1)); }
    }
  }
  try { fs.writeFileSync(target, data, 'utf8'); } catch {
    // dernier recours : supprimer le fichier bloqué puis le recréer
    fs.rmSync(target, { force: true });
    fs.writeFileSync(target, data, 'utf8');
  }
  if (tmpOk) try { fs.unlinkSync(tmp); } catch { /* fichier temporaire encore verrouillé : sans importance */ }
}

let warned = false;
/** N'échoue JAMAIS : si settings.json est bloqué, on bascule sur %APPDATA%\Claudette\settings.json. */
function save() {
  const data = JSON.stringify(cache, null, 2);
  try { writeAt(file(), data); return true; } catch (e) {
    const fb = fallbackFile();
    if (fb !== file()) {
      try { writeAt(fb, data); useFallback = true; return true; } catch { /* */ }
    }
    if (!warned) { warned = true; try { require('./logger').scope('parametres').warn(`Settings not saved (${e.code || e.message}): kept in memory`); } catch { /* */ } }
    return false;
  }
}

function get() {
  return cache || load();
}

function set(patch) {
  cache = merge(get(), patch);
  save();
  for (const fn of listeners) fn(cache);
  return cache;
}

function reset() {
  cache = structuredClone(DEFAULTS);
  save();
  for (const fn of listeners) fn(cache);
  return cache;
}

function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

module.exports = { load, get, set, reset, onChange, DEFAULTS, file };
