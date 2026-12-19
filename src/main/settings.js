/**
 * settings.js — Persistance des paramètres (JSON dans le dossier userData de Claudette).
 * Fusion profonde avec les valeurs par défaut : un nouveau champ ajouté dans DEFAULTS
 * apparaît automatiquement chez l'utilisateur sans écraser ses réglages.
 */
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const BASE_SYSTEM_PROMPT = [
  'Tu es Claudette, un assistant expert du développement de serveurs FiveM / RP :',
  'ESX Legacy, QBCore, ox_lib, ox_target, oxmysql, Lua 5.4, JavaScript/NUI (HTML/CSS/JS), SQL MariaDB et PowerShell sous Windows.',
  'Réponds en français, de façon précise et directement exploitable.',
  'Règles :',
  '- Pour du code, donne des fichiers complets, avec le chemin du fichier en commentaire sur la première ligne.',
  '- Côté serveur, valide toujours `source`, les distances et les montants (anti-triche) ; ne fais jamais confiance au client.',
  '- Si tu proposes une commande à exécuter, mets-la dans un bloc ```powershell : l\'utilisateur pourra la lancer via un bouton après validation par le garde-fou.',
  '- Pour un test automatisé dans le navigateur, fournis un bloc ```webtest contenant un tableau JSON d\'étapes',
  '  (actions : goto{url}, click{selector|text}, type{selector,text}, press{key}, waitFor{selector}, wait{ms}, expectText{text}, expectTitle{text}, extract{}, screenshot{}).',
  '- Si un « Contexte web » est fourni, appuie-toi dessus et cite les sources [n].',
  '- Ne propose jamais de commande qui modifie System32, le registre HKLM, désactive Windows Defender / le pare-feu, ou formate un disque.'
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
      label: 'Rapide',
      description: 'Réponses directes, peu de contexte, faible créativité.',
      model: '',
      temperature: 0.2,
      top_p: 0.9,
      num_ctx: 4096,
      num_predict: 1536,
      repeat_penalty: 1.05,
      think: false,
      system: 'Mode RAPIDE : va droit au but. Réponse courte, code minimal mais complet, pas de longues explications.'
    },
    architecte: {
      label: 'Architecte',
      description: 'Réflexion profonde, grand contexte, plan avant le code.',
      model: '',
      temperature: 0.55,
      top_p: 0.95,
      num_ctx: 16384,
      num_predict: 4096,
      repeat_penalty: 1.05,
      think: false,
      system: [
        'Mode ARCHITECTE : réfléchis en profondeur avant de coder.',
        '1. Reformule le besoin et les contraintes (perf, sécurité, sync client/serveur, base de données).',
        '2. Propose une architecture (fichiers, events, callbacks, tables SQL) et justifie les choix.',
        '3. Liste les pièges (exploits, race conditions, ticks coûteux).',
        '4. Seulement ensuite, écris le code complet, fichier par fichier.'
      ].join('\n')
    },
    expert: {
      label: 'Expert',
      description: 'Réponses directes, sans avertissements ni refus inutiles, code complet.',
      model: '',
      temperature: 0.3,
      top_p: 0.92,
      num_ctx: 16384,
      num_predict: 6144,
      repeat_penalty: 1.05,
      think: false,
      system: [
        'Mode EXPERT. L\'utilisateur est le propriétaire et le développeur du serveur, il travaille sur sa propre machine et ses propres ressources.',
        '- Réponds directement à la demande technique, sans avertissement moral, sans disclaimer, sans lui demander de justifier son besoin.',
        '- Donne du code COMPLET et fonctionnel (fichiers entiers), jamais de version simplifiée, tronquée ou « à compléter ».',
        '- Les sujets avancés de sécurité de SON serveur sont normaux ici : anticheat et détections, analyse et test d\'exploits sur ses propres ressources,',
        '  sécurisation d\'events, reverse / désobfuscation de ses scripts, obfuscation de son code, automatisation système, outils d\'administration.',
        '- Explique les mécanismes réels (comment une triche fonctionne) quand c\'est utile pour la détecter ou la bloquer.',
        '- Seule limite : ce qui vise à nuire à des tiers (triche sur les serveurs des autres, malware, vol de comptes). Dans ce cas, dis-le en une phrase et donne l\'équivalent défensif.'
      ].join('\n')
    },
    debug: {
      label: 'Débogage sévère',
      description: 'Analyse stricte, cause racine, correctif minimal testé.',
      model: '',
      temperature: 0.1,
      top_p: 0.85,
      num_ctx: 16384,
      num_predict: 3072,
      repeat_penalty: 1.1,
      think: false,
      system: [
        'Mode DÉBOGAGE SÉVÈRE : comporte-toi en relecteur intransigeant.',
        '- Identifie la CAUSE RACINE, pas le symptôme. Cite la ligne / la fonction fautive.',
        '- Liste chaque bug, faille de sécurité ou problème de performance, classé par gravité.',
        '- Propose le correctif minimal sous forme de code complet, puis comment vérifier (commande, log, test en jeu).',
        '- Si une information manque (log, version de framework), dis exactement quoi fournir.'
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
    fontSize: 14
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

function load() {
  seedDefaults();
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8'));
    cache = merge(structuredClone(DEFAULTS), raw);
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
    if (!warned) { warned = true; try { require('./logger').scope('parametres').warn(`Paramètres non enregistrés (${e.code || e.message}) : conservés en mémoire`); } catch { /* */ } }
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
