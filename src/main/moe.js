/**
 * moe.js — GROS modèles « MoE » (Mixture of Experts) au-delà de la VRAM, via llama.cpp (llama-server).
 *
 * Principe (comme sur le schéma « usine ») : la partie DENSE du modèle (embedding, attention, routeur, sortie)
 * et le cache KV restent sur la carte graphique (VRAM rapide, ~500 Go/s) ; les EXPERTS — énormes, mais seuls
 * quelques-uns servent à chaque token — vont en RAM et sont calculés par le CPU (~90 Go/s). Résultat : un modèle
 * de 60 Go tourne à une vitesse correcte avec une carte de 12 Go.
 *
 * Tout s'adapte AUTOMATIQUEMENT au PC : carte NVIDIA (CUDA) / AMD / Intel (Vulkan) / aucune (CPU), VRAM libre,
 * RAM, cœurs, disque qui a la place. Le partage GPU/RAM est calculé couche par couche à partir de l'en-tête
 * GGUF (taille exacte des experts) ; si la carte manque quand même de mémoire au chargement, on recommence
 * avec plus d'experts en RAM, puis un contexte plus petit, et le réglage qui marche est retenu pour ce PC.
 *
 * Les modèles s'appellent « moe:<id> » et passent par la même API qu'Ollama (traduite ici) :
 * le reste de l'application ne voit pas la différence.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const { spawn, execFile } = require('child_process');
const settings = require('./settings');
const log = require('./logger').scope('moe');

const GB = 1024 ** 3;
const UA = { 'User-Agent': 'Claudette' };

// ---------------------------------------------------------------------------
// Dossiers
// ---------------------------------------------------------------------------
const ROOT = () => path.join(process.env.LOCALAPPDATA || os.homedir(), 'Claudette', 'moe');
const BIN_DIR = () => path.join(ROOT(), 'llama.cpp');
const REG_FILE = () => path.join(ROOT(), 'modeles.json');
const TUNE_FILE = () => path.join(ROOT(), 'reglages-auto.json');

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2)); };
const cfg = () => ({ auto: true, ctx: 0, dir: '', idleMinutes: 20, ...(settings.get().moe || {}) });

const run = (cmd, args, ms = 10_000) => new Promise((r) => execFile(cmd, args, { windowsHide: true, timeout: ms, maxBuffer: 16 << 20 }, (e, out) => r(e && !out ? '' : String(out || ''))));
const psRun = (script, ms) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], ms);
const psq = (s) => `'${String(s).replace(/'/g, "''")}'`;

// ---------------------------------------------------------------------------
// Matériel (détecté à chaque fois : la config peut changer)
// ---------------------------------------------------------------------------
let hwCache = null;
async function hardware(fresh = false) {
  if (hwCache && !fresh && Date.now() - hwCache.at < 30_000) return hwCache;
  const hw = { vendor: 'none', gpu: '', vramGB: 0, vramFreeGB: 0, cuda: 0, ramGB: os.totalmem() / GB, ramFreeGB: os.freemem() / GB, cores: 0, threads: os.cpus().length, at: Date.now() };
  const smi = await run('nvidia-smi', ['--query-gpu=name,memory.total,memory.free', '--format=csv,noheader,nounits']);
  if (smi.trim()) {
    // plusieurs cartes NVIDIA : llama.cpp répartit sur toutes → on additionne
    for (const l of smi.trim().split(/\r?\n/)) {
      const [n, t, f] = l.split(',').map((x) => x.trim());
      if (!n) continue;
      hw.gpu = hw.gpu ? `${hw.gpu} + ${n}` : n;
      hw.vramGB += (Number(t) || 0) / 1024;
      hw.vramFreeGB += (Number(f) || 0) / 1024;
    }
    hw.vendor = 'nvidia';
    const m = /CUDA(?:\s+UMD)?\s+Version:\s*([\d.]+)/i.exec(await run('nvidia-smi', []));
    hw.cuda = m ? parseFloat(m[1]) : 12;
  } else {
    // AMD / Intel : la vraie taille de VRAM est dans le registre (AdapterRAM plafonne à 4 Go)
    const w = await psRun("Get-ItemProperty 'HKLM:\\SYSTEM\\ControlSet001\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue | Where-Object { $_.'HardwareInformation.qwMemorySize' } | ForEach-Object { $_.DriverDesc + '|' + $_.'HardwareInformation.qwMemorySize' }");
    let best = null;
    for (const l of w.trim().split(/\r?\n/).filter(Boolean)) {
      const [n, b] = l.split('|');
      const g = Number(b) / GB;
      if (!best || g > best.g) best = { n: String(n || '').trim(), g };
    }
    // en dessous de 2 Go : puce intégrée qui partage la RAM → mode CPU, plus sûr
    if (best && best.g >= 2) {
      hw.gpu = best.n; hw.vramGB = best.g; hw.vramFreeGB = best.g * 0.9;
      hw.vendor = /amd|radeon/i.test(best.n) ? 'amd' : /intel|arc/i.test(best.n) ? 'intel' : 'other';
    }
  }
  hw.cores = Number((await psRun('(Get-CimInstance Win32_Processor | Measure-Object NumberOfCores -Sum).Sum')).trim()) || Math.max(1, Math.round(hw.threads / 2));
  for (const k of ['vramGB', 'vramFreeGB', 'ramGB', 'ramFreeGB']) hw[k] = +hw[k].toFixed(1);
  hwCache = hw;
  return hw;
}

/** Disques locaux (sans les lecteurs « subst » ni réseau) avec leur place libre. */
async function disks() {
  const out = await psRun("$s = (subst) -join ';'; Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { if (-not $s.Contains($_.DeviceID)) { $_.DeviceID + '|' + $_.FreeSpace } }");
  return out.trim().split(/\r?\n/).filter(Boolean).map((l) => { const [d, f] = l.split('|'); return { drive: d.trim(), freeGB: Number(f) / GB }; });
}

/** Dossier des modèles : réglage, sinon le disque système s'il a la place, sinon le disque le plus libre. */
async function modelsDir(needGB) {
  const ds = await disks();
  if (cfg().dir) {
    // disque choisi par l'utilisateur : on vérifie qu'il a la place
    const d = ds.find((x) => x.drive.toUpperCase() === cfg().dir.slice(0, 2).toUpperCase());
    if (d && d.freeGB < needGB + 5) throw new Error(`Pas assez de place sur ${d.drive} : ${Math.floor(d.freeGB)} Go libres, il en faut ${Math.ceil(needGB + 5)}. Choisis un autre disque dans Modèles d'IA.`);
    return cfg().dir;
  }
  const sys = (process.env.SystemDrive || 'C:').toUpperCase();
  const sysD = ds.find((d) => d.drive.toUpperCase() === sys);
  if (sysD && sysD.freeGB > needGB + 25) return path.join(ROOT(), 'modeles');
  const best = ds.sort((a, b) => b.freeGB - a.freeGB)[0];
  if (!best || best.freeGB < needGB + 5) throw new Error(`Pas assez de place : il faut ${Math.ceil(needGB + 5)} Go libres sur un disque (le plus libre : ${best ? `${best.drive} ${Math.floor(best.freeGB)} Go` : 'aucun'}).`);
  return best.drive.toUpperCase() === sys ? path.join(ROOT(), 'modeles') : path.join(`${best.drive}\\`, 'Claudette-modeles');
}

// ---------------------------------------------------------------------------
// Lecture de l'en-tête GGUF : architecture, couches, taille EXACTE des experts par couche
// ---------------------------------------------------------------------------
const SCALAR = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };
function readGguf(file) {
  const fd = fs.openSync(file, 'r');
  const size = fs.fstatSync(fd).size;
  let buf = Buffer.alloc(0);
  let bufPos = 0;
  let pos = 0;
  const need = (n) => {
    if (pos >= bufPos && pos + n <= bufPos + buf.length) return;
    const len = Math.max(n, 8 << 20);
    const b = Buffer.alloc(len);
    const got = fs.readSync(fd, b, 0, len, pos);
    if (got < n) throw new Error('fichier GGUF tronqué');
    buf = b.subarray(0, got); bufPos = pos;
  };
  const at = () => pos - bufPos;
  const u32 = () => { need(4); const v = buf.readUInt32LE(at()); pos += 4; return v; };
  const u64 = () => { need(8); const v = Number(buf.readBigUInt64LE(at())); pos += 8; return v; };
  const str = () => { const n = u64(); if (n > 1 << 26) throw new Error('GGUF : chaîne invalide'); need(n); const v = buf.toString('utf8', at(), at() + n); pos += n; return v; };
  const scalar = (t) => {
    const s = SCALAR[t];
    if (!s) throw new Error(`GGUF : type ${t} inconnu`);
    need(s);
    const o = at();
    const v = [() => buf.readUInt8(o), () => buf.readInt8(o), () => buf.readUInt16LE(o), () => buf.readInt16LE(o), () => buf.readUInt32LE(o), () => buf.readInt32LE(o), () => buf.readFloatLE(o), () => !!buf.readUInt8(o), null, null,
      () => Number(buf.readBigUInt64LE(o)), () => Number(buf.readBigInt64LE(o)), () => buf.readDoubleLE(o)][t]();
    pos += s;
    return v;
  };
  const value = (t) => {
    if (t === 8) return str();
    if (t !== 9) return scalar(t);
    const it = u32();
    const n = u64();
    if (it === 8) { for (let i = 0; i < n; i++) str(); return { array: n }; } // vocabulaire : ignoré
    if (it === 9 || !SCALAR[it]) throw new Error('GGUF : tableau imbriqué');
    if (n <= 512) { const a = []; for (let i = 0; i < n; i++) a.push(scalar(it)); return a; }
    pos += n * SCALAR[it];
    return { array: n };
  };
  try {
    need(4);
    if (buf.toString('ascii', 0, 4) !== 'GGUF') throw new Error(`${path.basename(file)} n'est pas un fichier GGUF`);
    pos = 4;
    const version = u32();
    if (version < 2) throw new Error('GGUF v1 non géré');
    const nT = u64();
    const nKV = u64();
    const kv = {};
    for (let i = 0; i < nKV; i++) { const k = str(); kv[k] = value(u32()); }
    const tensors = [];
    for (let i = 0; i < nT; i++) {
      const name = str();
      const nd = u32();
      for (let d = 0; d < nd; d++) u64();
      u32(); // type
      tensors.push({ name, off: u64() });
    }
    const align = Number(kv['general.alignment']) || 32;
    const dataStart = Math.ceil(pos / align) * align;
    const sorted = [...tensors].sort((a, b) => a.off - b.off);
    sorted.forEach((t, i) => { t.bytes = Math.max(0, (i + 1 < sorted.length ? sorted[i + 1].off : size - dataStart) - t.off); });
    return { kv, tensors, size };
  } finally { fs.closeSync(fd); }
}

/** Analyse d'un modèle (un ou plusieurs fichiers « -0000x-of-0000n ») : ce qu'il faut pour le répartir. */
function analyze(files) {
  let kv = {};
  const tensors = [];
  let total = 0;
  for (const f of files) {
    const g = readGguf(f);
    if (!Object.keys(kv).length || g.kv['general.architecture']) kv = { ...g.kv, ...kv };
    tensors.push(...g.tensors);
    total += g.size;
  }
  const arch = String(kv['general.architecture'] || '');
  const num = (k) => { const v = kv[`${arch}.${k}`]; return Array.isArray(v) ? Math.max(...v) : Number(v) || 0; };
  const layers = num('block_count') || 1 + Math.max(0, ...tensors.map((t) => Number((/^blk\.(\d+)\./.exec(t.name) || [])[1]) || 0));
  const expertsPerLayer = new Array(layers).fill(0);
  let experts = 0;
  const attn = new Set();
  for (const t of tensors) {
    const m = /^blk\.(\d+)\.(.+)$/.exec(t.name);
    if (!m) continue;
    const l = Number(m[1]);
    if (/_exps\b/.test(m[2]) && l < layers) { expertsPerLayer[l] += t.bytes; experts += t.bytes; }
    if (/^attn_(k|qkv|kv_a_mqa|k_b)\b/.test(m[2])) attn.add(l);
  }
  const embd = num('embedding_length');
  const heads = num('attention.head_count') || 1;
  const headsKV = num('attention.head_count_kv') || heads;
  const kLen = num('attention.key_length') || Math.round(embd / heads) || 128;
  const vLen = num('attention.value_length') || kLen;
  return {
    arch,
    name: String(kv['general.name'] || ''),
    layers,
    attnLayers: attn.size || layers,
    expertCount: num('expert_count'),
    expertUsed: num('expert_used_count'),
    ctxNative: num('context_length') || 32768,
    totalBytes: total,
    expertBytes: experts,
    denseBytes: Math.max(0, total - experts),
    expertsPerLayer,
    // cache KV en f16 : couches d'attention × têtes KV × (K + V) × 2 octets
    kvPerToken: (attn.size || layers) * headsKV * (kLen + vLen) * 2,
    hasThinking: /think|reason/i.test(String(kv['tokenizer.chat_template'] || '')) || /gpt-oss|glm4/i.test(arch)
  };
}

// ---------------------------------------------------------------------------
// Répartition automatique GPU / RAM
// ---------------------------------------------------------------------------
/**
 * @param info  résultat d'analyze (ou estimation du catalogue)
 * @param hw    matériel
 * @param o.extraCpu   couches d'experts supplémentaires à laisser en RAM (après un échec de chargement)
 * @param o.ctx        contexte voulu
 */
function plan(info, hw, { extraCpu = 0, ctx: want = 0, gpuCut = 0 } = {}) {
  const L = info.layers;
  const gpuOn = hw.vendor !== 'none';
  // ce que la carte peut vraiment recevoir : VRAM libre moins les tampons de calcul (~1,2 Go) et le bureau Windows
  const vram = gpuOn ? Math.max(0, (hw.vramFreeGB || hw.vramGB * 0.92) * GB - 1.8 * GB - (hw.vramGB > 16 ? 0.6 * GB : 0.3 * GB)) : 0;
  const kv = (c) => info.kvPerToken * c;
  let ctx = Math.min(want || cfg().ctx || 32768, info.ctxNative || 32768);
  ctx = Math.max(2048, ctx);
  // contexte réduit si même la partie dense + cache KV ne tient pas sur la carte
  while (gpuOn && ctx > 8192 && info.denseBytes + kv(ctx) > vram) ctx = Math.floor(ctx / 2);

  let ngl = gpuOn ? L + 1 : 0;      // couches envoyées à la carte (+1 = couche de sortie)
  let gpuExpertLayers = 0;          // couches dont les EXPERTS sont aussi sur la carte (les dernières)
  if (gpuOn) {
    if (info.denseBytes + kv(ctx) > vram) {
      // très petite carte : seule une partie des couches y va (tout le reste en RAM)
      const perLayer = (info.denseBytes + kv(ctx)) / L;
      ngl = Math.max(0, Math.floor(vram / perLayer) - 1);
    } else {
      let left = vram - info.denseBytes - kv(ctx);
      for (let i = L - 1; i >= 0; i--) {
        const b = info.expertsPerLayer[i] || 0;
        if (b > left) break;
        left -= b;
        gpuExpertLayers++;
      }
    }
    gpuExpertLayers = Math.max(0, gpuExpertLayers - extraCpu);
    ngl = Math.max(0, ngl - gpuCut);
  }
  const nCpuMoe = Math.min(L, L - gpuExpertLayers);
  let cpuExperts = 0;
  for (let i = 0; i < nCpuMoe; i++) cpuExperts += info.expertsPerLayer[i] || 0;
  const denseOnCpu = ngl >= L + 1 ? 0 : info.denseBytes * (1 - ngl / (L + 1));
  const inRam = ngl === 0 ? info.totalBytes : cpuExperts + denseOnCpu;
  const onGpu = Math.max(0, info.totalBytes - inRam) + (ngl ? kv(ctx) : 0);
  // RAM : Windows + Claudette ≈ 4 Go ; au-delà de ce qui reste, le modèle est lu depuis le disque (très lent)
  const ramOk = hw.ramGB * GB * 0.9 - 4 * GB;
  const fit = inRam <= ramOk ? 'ok' : inRam <= hw.ramGB * GB * 0.97 ? 'limite' : 'trop';
  // vitesse estimée : octets d'experts actifs lus en RAM par token (bande passante RAM ≈ 60 Go/s utiles)
  const share = info.expertCount && info.expertUsed ? info.expertUsed / info.expertCount : 0.08;
  const perTok = cpuExperts * share + denseOnCpu;
  const tokS = perTok > 0 ? Math.min(80, (60 * GB) / perTok) : 80;
  return { ngl, nCpuMoe, gpuExpertLayers, ctx, onGpuGB: +(onGpu / GB).toFixed(1), inRamGB: +(inRam / GB).toFixed(1), fit, tokS: Math.round(tokS) };
}

// ---------------------------------------------------------------------------
// Catalogue (les quantifications réelles sont lues sur Hugging Face au moment de choisir)
// ---------------------------------------------------------------------------
const CATALOG = [
  { id: 'qwen3-235b', title: 'Qwen3 235B-A22B', repo: 'unsloth/Qwen3-235B-A22B-Instruct-2507-GGUF', params: '235B', active: '22B', quants: ['UD-Q4_K_XL', 'Q4_K_M', 'UD-Q3_K_XL', 'Q3_K_M', 'UD-Q2_K_XL'], layers: 94, dense: 0.07, kvTok: 196608, eu: [8, 128], rank: 100, think: false, desc: 'Le plus gros : niveau proche des modèles cloud. Demande beaucoup de RAM (≈ 96 Go et plus).' },
  { id: 'glm-4.5-air', title: 'GLM 4.5 Air 106B', repo: 'unsloth/GLM-4.5-Air-GGUF', params: '106B', active: '12B', quants: ['UD-Q4_K_XL', 'Q4_K_M', 'UD-Q3_K_XL', 'Q3_K_M', 'UD-Q2_K_XL'], layers: 47, dense: 0.08, kvTok: 192512, eu: [8, 128], rank: 92, think: true, desc: 'Très bon en code et en agent (outils, plusieurs étapes).' },
  { id: 'gpt-oss-120b', title: 'gpt-oss 120B', repo: 'ggml-org/gpt-oss-120b-GGUF', params: '117B', active: '5,1B', quants: ['MXFP4'], layers: 36, dense: 0.05, kvTok: 73728, eu: [4, 128], rank: 90, think: true, desc: 'Raisonnement solide, rapide pour sa taille (5 milliards de paramètres actifs par token).' },
  { id: 'qwen3-coder-next', title: 'Qwen3 Coder Next 80B', repo: 'unsloth/Qwen3-Coder-Next-GGUF', params: '80B', active: '3B', quants: ['UD-Q4_K_XL', 'Q4_K_M', 'MXFP4_MOE', 'UD-Q3_K_XL', 'Q3_K_M', 'UD-Q2_K_XL'], layers: 48, dense: 0.05, kvTok: 24576, eu: [10, 512], rank: 88, think: false, desc: 'Spécialiste du code (agent, sites, scripts). Très rapide : 3 milliards actifs.' },
  { id: 'qwen3-next-80b', title: 'Qwen3 Next 80B', repo: 'unsloth/Qwen3-Next-80B-A3B-Instruct-GGUF', params: '80B', active: '3B', quants: ['UD-Q4_K_XL', 'Q4_K_M', 'UD-Q3_K_XL', 'Q3_K_M'], layers: 48, dense: 0.05, kvTok: 24576, eu: [10, 512], rank: 80, think: false, desc: 'Généraliste 80B très rapide (3 milliards actifs).' },
  { id: 'qwen3-coder-30b', title: 'Qwen3 Coder 30B', repo: 'unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF', params: '30B', active: '3B', quants: ['Q8_0', 'UD-Q6_K_XL', 'Q6_K', 'UD-Q4_K_XL', 'Q4_K_M', 'Q3_K_M'], layers: 48, dense: 0.06, kvTok: 98304, eu: [8, 128], rank: 62, think: false, desc: 'L\'exemple du schéma : 3 milliards en VRAM, les experts en RAM. Pour les PC modestes.' },
  { id: 'gpt-oss-20b', title: 'gpt-oss 20B', repo: 'ggml-org/gpt-oss-20b-GGUF', params: '21B', active: '3,6B', quants: ['MXFP4'], layers: 24, dense: 0.08, kvTok: 49152, eu: [4, 32], rank: 50, think: true, desc: 'Petites configurations (16 Go de RAM).' }
];

/** Étiquette de quantification d'un nom de fichier (« …-UD-Q4_K_XL-00001-of-00002.gguf » → UD-Q4_K_XL). */
function quantOf(file) {
  const b = path.basename(file).replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/i, '');
  return (/(?:UD-)?(?:I?Q\d\w*|MXFP4(?:_MOE)?|BF16|F16|F32|TQ\d_\d)$/i.exec(b) || [''])[0].toUpperCase();
}

const repoCache = new Map();
/** Fichiers .gguf d'un dépôt Hugging Face, groupés par quantification. */
async function repoQuants(repo) {
  const c = repoCache.get(repo);
  if (c && Date.now() - c.at < 6 * 3600_000) return c.groups;
  const res = await fetch(`https://huggingface.co/api/models/${repo}/tree/main?recursive=true`, { headers: UA, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`Hugging Face ${repo} : HTTP ${res.status}`);
  const groups = {};
  for (const f of await res.json()) {
    // fichiers ANNEXES du dépôt (jamais le modèle lui-même) : têtes EAGLE / draft / MTP (accélération), projecteurs vision…
    if (f.type !== 'file' || !/\.gguf$/i.test(f.path) || AUX.test(f.path)) continue;
    const q = quantOf(f.path);
    if (!q) continue;
    (groups[q] ||= { quant: q, files: [], bytes: 0 }).files.push(f.path);
    groups[q].bytes += f.lfs?.size || f.size || 0;
  }
  for (const g of Object.values(groups)) g.files.sort();
  repoCache.set(repo, { at: Date.now(), groups });
  return groups;
}

/** Estimation (avant téléchargement) de la répartition d'un modèle du catalogue. */
function estimate(entry, bytes) {
  const dense = bytes * entry.dense;
  return {
    layers: entry.layers, totalBytes: bytes, denseBytes: dense, expertBytes: bytes - dense,
    expertsPerLayer: new Array(entry.layers).fill((bytes - dense) / entry.layers),
    kvPerToken: entry.kvTok, ctxNative: 131072, expertCount: entry.eu?.[1] || 0, expertUsed: entry.eu?.[0] || 0
  };
}

/** Meilleure quantification qui tient sur CE PC (la plus fine d'abord). */
async function chooseQuant(entry, hw) {
  const groups = await repoQuants(entry.repo);
  const prefs = entry.quants?.length ? entry.quants : Object.keys(groups).sort((a, b) => groups[b].bytes - groups[a].bytes);
  let fallback = null;
  for (const q of prefs) {
    const g = groups[q.toUpperCase()];
    if (!g) continue;
    const p = plan(estimate(entry, g.bytes), hw);
    if (p.fit === 'ok') return { ...g, plan: p };
    if (p.fit === 'limite' && !fallback) fallback = { ...g, plan: p };
  }
  if (fallback) return fallback;
  // rien ne tient : on indique la plus petite des quantifications PRÉVUES, marquée « trop gros »
  // (jamais un autre fichier du dépôt : c'est ainsi qu'une tête EAGLE de 1 Go passait pour gpt-oss 120B)
  const allowed = entry.quants?.length ? entry.quants.map((q) => groups[q.toUpperCase()]).filter(Boolean) : Object.values(groups);
  const smallest = allowed.sort((a, b) => a.bytes - b.bytes)[0];
  return smallest ? { ...smallest, plan: plan(estimate(entry, smallest.bytes), hw) } : null;
}

const AUX = /mmproj|imatrix|eagle|draft|(^|[-_/])mtp([-_.]|$)|speculat|lora|adapter|projector/i;

/** Le fichier analysé est-il bien le modèle attendu (et pas une tête EAGLE / draft de 1 Go) ? */
function badModel(entry, info, files) {
  if (files.some((f) => AUX.test(path.basename(f)))) return 'fichier annexe (tête EAGLE / draft), pas le modèle';
  if (/eagle|draft|mtp/i.test(info.arch || '')) return `architecture « ${info.arch} » : fichier annexe, pas le modèle`;
  if (info.layers < 8) return `seulement ${info.layers} couche(s) : pas le modèle complet`;
  if (entry?.eu && !info.expertCount) return 'aucun expert dans le fichier : ce n\'est pas le modèle MoE attendu';
  return '';
}

/** Modèles installés ; une installation cassée (mauvais fichier téléchargé) est retirée, son fichier supprimé. */
function registry() {
  const reg = readJson(REG_FILE(), {});
  let dirty = false;
  for (const [id, r] of Object.entries(reg)) {
    const why = badModel(CATALOG.find((e) => e.id === id), r.info || {}, r.files || []);
    if (!why) continue;
    log.warn(`Installation de ${r.title || id} invalide (${why}) : retirée — à réinstaller depuis Modèles d'IA > Gros modèles MoE`);
    for (const f of r.files || []) { try { if (AUX.test(path.basename(f))) fs.rmSync(f, { force: true }); } catch { /* */ } }
    delete reg[id];
    dirty = true;
  }
  if (dirty) writeJson(REG_FILE(), reg);
  return reg;
}
const tagOf = (id) => `moe:${id}`;
const isMoe = (name) => /^moe:/i.test(String(name || ''));

/** Catalogue annoté pour CE PC : quantification choisie, taille, partage GPU/RAM, recommandation. */
async function catalog() {
  // VRAM du PC entier (un modèle Ollama chargé en ce moment sera déchargé avant le MoE)
  const hw = { ...(await hardware(true)) };
  hw.vramFreeGB = Math.max(hw.vramFreeGB, +(hw.vramGB * 0.9).toFixed(1));
  const reg = registry();
  const out = [];
  await Promise.all(CATALOG.map(async (e, i) => {
    const row = { id: e.id, tag: tagOf(e.id), title: e.title, desc: e.desc, params: e.params, active: e.active, rank: e.rank, installed: !!reg[e.id] };
    try {
      if (reg[e.id]) {
        const r = reg[e.id];
        Object.assign(row, { quant: r.quant, sizeGB: +(r.bytes / GB).toFixed(1), plan: plan(r.info, hw) });
      } else {
        const c = await chooseQuant(e, hw);
        if (!c) throw new Error('aucun fichier GGUF trouvé');
        Object.assign(row, { quant: c.quant, sizeGB: +(c.bytes / GB).toFixed(1), plan: c.plan });
      }
    } catch (err) { row.error = err.message; }
    out[i] = row;
  }));
  // recommandés : les 2 meilleurs qui tiennent confortablement
  out.filter((r) => r.plan?.fit === 'ok' && !r.error).sort((a, b) => b.rank - a.rank).slice(0, 2).forEach((r) => { r.recommended = true; });
  const engine = readJson(path.join(BIN_DIR(), 'version.json'), null);
  return { hw, engine: engine && { flavor: engine.flavor, build: engine.build }, models: out };
}

// ---------------------------------------------------------------------------
// Téléchargements (reprise automatique après coupure)
// ---------------------------------------------------------------------------
async function download(url, dest, onBytes, signal) {
  const part = `${dest}.part`;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  let have = 0;
  try { have = fs.statSync(part).size; } catch { /* neuf */ }
  const res = await fetch(url, { headers: { ...UA, ...(have ? { Range: `bytes=${have}-` } : {}) }, signal, redirect: 'follow' });
  if (res.status === 416 && have) { fs.renameSync(part, dest); return; }
  if (!res.ok) throw new Error(`téléchargement ${path.basename(dest)} : HTTP ${res.status}`);
  if (have && res.status !== 206) have = 0; // pas de reprise possible : on repart de zéro
  const out = fs.createWriteStream(part, { flags: have ? 'a' : 'w' });
  let done = have;
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done: end, value } = await reader.read();
      if (end) break;
      if (!out.write(value)) await new Promise((r) => out.once('drain', r));
      done += value.length;
      onBytes?.(done);
    }
  } finally { await new Promise((r) => out.end(r)); }
  fs.renameSync(part, dest);
}

// ---------------------------------------------------------------------------
// Moteur llama.cpp : la bonne version pour la carte (CUDA, Vulkan, CPU)
// ---------------------------------------------------------------------------
const serverExe = () => readJson(path.join(BIN_DIR(), 'version.json'), {}).exe || path.join(BIN_DIR(), 'llama-server.exe');

function pickFlavor(names, hw) {
  const has = (re) => names.find((n) => re.test(n));
  if (hw.vendor === 'nvidia') {
    const vers = [...new Set(names.map((n) => (/^llama-.*-bin-win-cuda-(\d+(?:\.\d+)?)-x64\.zip$/.exec(n) || [])[1]).filter(Boolean))]
      .map(Number).filter((v) => v <= (hw.cuda || 12)).sort((a, b) => b - a);
    if (vers.length) {
      const v = String(vers[0]);
      const main = names.find((n) => new RegExp(`^llama-.*-bin-win-cuda-${v.replace('.', '\\.')}-x64\\.zip$`).test(n));
      const rt = names.find((n) => new RegExp(`^cudart-llama-bin-win-cuda-${v.replace('.', '\\.')}-x64\\.zip$`).test(n));
      return { key: `cuda-${v}`, assets: [main, rt].filter(Boolean) };
    }
  }
  if (hw.vendor !== 'none') { const v = has(/^llama-.*-bin-win-vulkan-x64\.zip$/); if (v) return { key: 'vulkan', assets: [v] }; }
  const c = has(/^llama-.*-bin-win-cpu-x64\.zip$/) || has(/^llama-.*-bin-win-avx2-x64\.zip$/);
  if (c) return { key: 'cpu', assets: [c] };
  return null;
}

let engineJob = null;
async function ensureEngine(hw, onProgress, { force = false, signal } = {}) {
  const cur = readJson(path.join(BIN_DIR(), 'version.json'), null);
  if (!force && cur && fs.existsSync(cur.exe || '')) {
    // la carte a changé (nouvelle carte, autre marque) : on reprend la bonne version
    const wantNv = hw.vendor === 'nvidia';
    const ok = wantNv ? /^cuda/.test(cur.flavor) : hw.vendor === 'none' ? cur.flavor === 'cpu' : cur.flavor === 'vulkan';
    if (ok) return cur;
  }
  if (engineJob) return engineJob;
  engineJob = (async () => {
    const res = await fetch('https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=15', { headers: UA, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`GitHub llama.cpp : HTTP ${res.status}`);
    let rel = null; let fl = null;
    for (const r of await res.json()) {
      fl = pickFlavor((r.assets || []).map((a) => a.name), hw);
      if (fl?.assets.length) { rel = r; break; }
    }
    if (!rel) throw new Error('aucune version Windows de llama.cpp trouvée');
    const assets = fl.assets.map((n) => rel.assets.find((a) => a.name === n));
    const total = assets.reduce((n, a) => n + a.size, 0);
    log.info(`Moteur llama.cpp ${rel.tag_name} (${fl.key}) : ${(total / 1e6).toFixed(0)} Mo`);
    const tmp = path.join(ROOT(), 'tmp');
    let base = 0;
    for (const a of assets) {
      const zip = path.join(tmp, a.name);
      if (!fs.existsSync(zip)) await download(a.browser_download_url, zip, (b) => onProgress?.({ status: `moteur llama.cpp (${fl.key})`, completed: base + b, total }), signal);
      base += a.size;
    }
    const dir = BIN_DIR();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    for (const a of assets) {
      onProgress?.({ status: `extraction ${a.name}`, completed: total, total });
      const r = await psRun(`$ErrorActionPreference='Stop'; Expand-Archive -LiteralPath ${psq(path.join(tmp, a.name))} -DestinationPath ${psq(dir)} -Force; 'ok'`, 10 * 60_000);
      if (!/ok/.test(r)) throw new Error(`extraction de ${a.name} impossible`);
    }
    const exe = findFile(dir, 'llama-server.exe');
    if (!exe) throw new Error('llama-server.exe absent de l\'archive');
    // les DLL CUDA (cudart) doivent être à côté de l'exécutable
    for (const f of fs.readdirSync(dir)) if (/\.dll$/i.test(f) && path.dirname(exe) !== dir) fs.copyFileSync(path.join(dir, f), path.join(path.dirname(exe), f));
    const v = { flavor: fl.key, build: rel.tag_name, exe, at: new Date().toISOString() };
    writeJson(path.join(dir, 'version.json'), v);
    fs.rmSync(tmp, { recursive: true, force: true });
    helpCache = null;
    return v;
  })().finally(() => { engineJob = null; });
  return engineJob;
}
function findFile(dir, name, depth = 3) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isFile() && e.name.toLowerCase() === name) return p;
    if (e.isDirectory() && depth > 0) { const r = findFile(p, name, depth - 1); if (r) return r; }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Installation d'un modèle
// ---------------------------------------------------------------------------
const installs = new Map(); // id → AbortController
async function install(id, onProgress) {
  const entry = CATALOG.find((e) => e.id === id);
  if (!entry) throw new Error(`modèle MoE inconnu : ${id}`);
  if (installs.has(id)) throw new Error('installation déjà en cours');
  const ctrl = new AbortController();
  installs.set(id, ctrl);
  const emit = (p) => onProgress?.({ id, tag: tagOf(id), ...p });
  try {
    const hw = { ...(await hardware(true)) };
    hw.vramFreeGB = Math.max(hw.vramFreeGB, +(hw.vramGB * 0.9).toFixed(1));
    emit({ status: 'analyse du PC' });
    const c = await chooseQuant(entry, hw);
    if (!c) throw new Error('aucun fichier GGUF trouvé sur Hugging Face');
    if (c.plan.fit === 'trop') throw new Error(`trop gros pour ce PC (${(c.bytes / GB).toFixed(0)} Go, ${hw.ramGB} Go de RAM) — choisis un modèle plus petit`);
    await ensureEngine(hw, (p) => emit(p), { signal: ctrl.signal });
    const dir = path.join(await modelsDir(c.bytes / GB), entry.id);
    const sizes = await Promise.all(c.files.map(async (f) => {
      const r = await fetch(`https://huggingface.co/${entry.repo}/resolve/main/${f}`, { method: 'HEAD', headers: UA, redirect: 'follow', signal: AbortSignal.timeout(20_000) }).catch(() => null);
      return Number(r?.headers.get('content-length')) || c.bytes / c.files.length;
    }));
    const total = sizes.reduce((n, v) => n + v, 0);
    const local = [];
    let base = 0;
    log.info(`Téléchargement ${entry.title} ${c.quant} (${(total / GB).toFixed(1)} Go) → ${dir}`);
    for (let i = 0; i < c.files.length; i++) {
      const f = c.files[i];
      const dest = path.join(dir, path.basename(f));
      if (!(fs.existsSync(dest) && fs.statSync(dest).size >= sizes[i] * 0.99)) {
        await download(`https://huggingface.co/${entry.repo}/resolve/main/${f}`, dest, (b) => emit({ status: `${entry.title} ${c.quant}${c.files.length > 1 ? ` (${i + 1}/${c.files.length})` : ''}`, completed: base + b, total }), ctrl.signal);
      }
      base += sizes[i];
      local.push(dest);
    }
    emit({ status: 'analyse du modèle', completed: total, total });
    const info = analyze(local);
    const bad = badModel(entry, info, local);
    if (bad) throw new Error(`Le fichier téléchargé n'est pas ${entry.title} (${bad}) : installation annulée`);
    const reg = registry();
    reg[id] = { id, title: entry.title, repo: entry.repo, quant: c.quant, files: local, bytes: info.totalBytes, params: entry.params, active: entry.active, rank: entry.rank, think: entry.think || info.hasThinking, info, at: new Date().toISOString() };
    writeJson(REG_FILE(), reg);
    const p = plan(info, hw);
    log.info(`${entry.title} prêt : ${p.onGpuGB} Go sur la carte, ${p.inRamGB} Go en RAM, contexte ${p.ctx}, ~${p.tokS} tok/s estimés`);
    emit({ status: 'prêt', done: true, completed: total, total, plan: p });
    return { ok: true, tag: tagOf(id), plan: p };
  } finally { installs.delete(id); }
}
function cancel(id) { const c = installs.get(id); if (c) c.abort(); return !!c; }

/** État du composant « moteur MoE » (vérifié à chaque ouverture par components.js). */
async function componentStatus() {
  const reg = registry(); // (retire au passage une installation cassée)
  const models = Object.values(reg);
  const v = readJson(path.join(BIN_DIR(), 'version.json'), null);
  const engineOk = v && fs.existsSync(v.exe || '');
  if (!models.length) return { status: 'ok', text: engineOk ? `llama.cpp ${v.build} (${v.flavor}) · aucun gros modèle installé` : 'non requis : aucun gros modèle installé' };
  if (!engineOk) return { status: 'erreur', text: 'moteur llama.cpp absent alors que des gros modèles sont installés' };
  const hw = await hardware();
  const want = hw.vendor === 'nvidia' ? /^cuda/ : hw.vendor === 'none' ? /^cpu$/ : /^vulkan$/;
  if (!want.test(v.flavor)) return { status: 'erreur', text: `moteur ${v.flavor} ne correspond plus à la carte graphique (${hw.gpu || 'aucune'})` };
  const lost = models.filter((r) => !(r.files || []).every((f) => fs.existsSync(f)));
  if (lost.length) return { status: 'absent', text: `fichiers introuvables (disque débranché ?) : ${lost.map((r) => r.title).join(', ')}` };
  return { status: 'ok', text: `llama.cpp ${v.build} (${v.flavor}) · ${models.map((r) => `${r.title} ${r.quant}`).join(', ')}` };
}
/** Réinstalle le moteur llama.cpp adapté à la carte actuelle. */
async function repairEngine() { return ensureEngine(await hardware(true), null, {}); }

/** Modèles MoE installés, au format de /api/tags d'Ollama. */
function installedTags() {
  return Object.values(registry()).filter((r) => (r.files || []).every((f) => fs.existsSync(f))).map((r) => ({
    name: tagOf(r.id), model: tagOf(r.id), size: r.bytes,
    details: { family: r.info?.arch || 'moe', parameter_size: r.params, quantization_level: r.quant },
    moeRank: r.rank
  }));
}

// ---------------------------------------------------------------------------
// Serveur llama-server (un modèle à la fois), réglages auto + reprise après manque de mémoire
// ---------------------------------------------------------------------------
let server = null; // { id, proc, port, ctx, ready, log, plan }
let lastUse = 0;
let busy = 0;
let hooks = { beforeLoad: async () => {} };
let helpCache = null;

async function helpText() {
  if (helpCache) return helpCache;
  helpCache = await run(serverExe(), ['--help'], 20_000);
  return helpCache;
}
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.unref();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const hwKey = (hw, id) => `${id}|${hw.gpu || 'cpu'}|${Math.round(hw.vramGB)}|${Math.round(hw.ramGB)}`;

function buildArgs(r, p, port, help, hw) {
  const has = (f) => help.includes(f);
  const a = ['-m', r.files[0], '--host', '127.0.0.1', '--port', String(port), '-c', String(p.ctx), '-ngl', String(p.ngl)];
  if (has('--parallel')) a.push('-np', '1');
  if (p.ngl && p.nCpuMoe > 0) {
    if (has('--n-cpu-moe')) a.push('--n-cpu-moe', String(p.nCpuMoe));
    else if (has('--override-tensor')) a.push('-ot', `blk\\.(${Array.from({ length: p.nCpuMoe }, (_, i) => i).join('|')})\\.ffn_.*_exps.*=CPU`);
  }
  // gros lots pour lire le prompt : les experts en RAM passent par la carte une fois par lot (bien plus rapide)
  if (has('--ubatch-size') && p.ngl) a.push('-b', '2048', '-ub', '2048');
  if (has('--jinja')) a.push('--jinja');
  if (r.raw && has('--skip-chat-parsing')) a.push('--skip-chat-parsing'); // mode compatible (voir markRaw)
  if (has('--no-webui')) a.push('--no-webui');
  if (has('--threads') && hw.cores) a.push('-t', String(hw.cores));
  return a;
}

const OOM = /out of memory|cudaMalloc failed|failed to allocate|ErrorOutOfDeviceMemory|unable to allocate|vk::.*allocate|not enough memory|CUDA error: out of memory/i;

async function startOnce(r, p, hw) {
  const port = await freePort();
  const args = buildArgs(r, p, port, await helpText(), hw);
  log.info(`llama-server ${r.title} : ${p.ngl ? `${p.ngl} couches sur la carte, experts de ${p.nCpuMoe}/${r.info.layers} couches en RAM` : 'tout en RAM (CPU)'}, contexte ${p.ctx}`);
  const proc = spawn(serverExe(), args, { cwd: path.dirname(serverExe()), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  loadingProc = proc; // fermé aussi si l'app quitte pendant le chargement
  proc.on('exit', () => { if (loadingProc === proc) loadingProc = null; });
  const st = { log: '', exit: null };
  const keep = (d) => { st.log = (st.log + d.toString()).slice(-20_000); };
  proc.stdout.on('data', keep);
  proc.stderr.on('data', keep);
  proc.on('exit', (code) => { st.exit = code; if (server?.proc === proc) { log.warn(`llama-server arrêté (code ${code})`); server = null; } });
  proc.on('error', (e) => { st.exit = -1; keep(e.message); });
  const end = Date.now() + 20 * 60_000; // gros modèle sur disque lent : jusqu'à 20 min
  while (Date.now() < end) {
    if (st.exit !== null) return { ok: false, ...st };
    try {
      const h = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) });
      if (h.ok) return { ok: true, proc, port, ...st };
    } catch { /* pas encore prêt */ }
    await new Promise((res) => setTimeout(res, 1000));
  }
  killTree(proc.pid);
  return { ok: false, ...st, log: `${st.log}\n(délai de chargement dépassé)` };
}

function killTree(pid) { if (pid) execFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {}); }

// UN SEUL modèle à la fois : deux gros MoE ensemble saturent la RAM (Windows écrit alors sur le disque : 10× plus lent).
// Les chargements passent l'un après l'autre ; un nouveau modèle demandé attend la fin du chargement en cours, puis le remplace.
let loading = null;
let queue = Promise.resolve();
function ensureServer(id) {
  lastUse = Date.now();
  if (server?.id === id && !loading) return Promise.resolve(server);
  if (loading?.id === id) return loading.p;
  const p = queue.then(() => (server?.id === id ? server : loadServer(id)));
  queue = p.catch(() => {});
  loading = { id, p };
  p.finally(() => { if (loading?.p === p) loading = null; }).catch(() => {});
  return p;
}
async function loadServer(id) {
  const r = registry()[id];
  if (!r) throw new Error(`Modèle MoE « ${id} » non installé (Modèles d'IA > Gros modèles MoE).`);
  if (!(r.files || []).every((f) => fs.existsSync(f))) throw new Error(`Fichiers du modèle « ${r.title} » introuvables (disque débranché ?) : ${r.files[0]}`);
  {
    stop();
    await hooks.beforeLoad().catch(() => {}); // Ollama libère la carte et la RAM
    await new Promise((res) => setTimeout(res, 1500));
    let hw = await hardware(true);
    let engine = await ensureEngine(hw);
    const tunes = readJson(TUNE_FILE(), {});
    const key = hwKey(hw, id);
    let t = { extraCpu: 0, ctx: 0, gpuCut: 0, ...(tunes[key] || {}) };
    let upgraded = false;
    for (let attempt = 0; attempt < 8; attempt++) {
      const pl = plan(r.info, hw, t);
      const res = await startOnce(r, pl, hw);
      if (res.ok) {
        tunes[key] = t; writeJson(TUNE_FILE(), tunes);
        server = { id, proc: res.proc, port: res.port, ctx: pl.ctx, plan: pl, title: r.title };
        log.info(`${r.title} chargé (port ${res.port}, ${pl.onGpuGB} Go carte / ${pl.inRamGB} Go RAM)`);
        return server;
      }
      const tail = res.log.split('\n').filter(Boolean).slice(-6).join('\n');
      if (/unknown model architecture|unknown architecture|unsupported model/i.test(res.log) && !upgraded) {
        log.warn('Architecture inconnue de ce llama.cpp : mise à jour du moteur');
        upgraded = true;
        engine = await ensureEngine(hw, null, { force: true });
        continue;
      }
      if (!OOM.test(res.log)) throw new Error(`llama-server n'a pas pu charger ${r.title} :\n${tail}`);
      // manque de mémoire : plus d'experts en RAM, puis contexte plus petit, puis moins de couches sur la carte
      if (pl.gpuExpertLayers > 0) t.extraCpu += Math.max(2, Math.ceil(r.info.layers / 10));
      else if (pl.ctx > 8192) t.ctx = Math.floor(pl.ctx / 2);
      else if (pl.ngl > 0) t.gpuCut += Math.max(2, Math.ceil(r.info.layers / 8));
      else throw new Error(`Pas assez de mémoire pour ${r.title} sur ce PC :\n${tail}`);
      log.warn(`Mémoire insuffisante au chargement : nouvel essai (${JSON.stringify(t)})`);
      hw = await hardware(true);
    }
    void engine;
    throw new Error(`Impossible de charger ${r.title} après plusieurs réglages.`);
  }
}

let loadingProc = null;
function stop({ all = false } = {}) {
  if (all && loadingProc && loadingProc !== server?.proc) { killTree(loadingProc.pid); loadingProc = null; }
  if (!server) return false;
  const s = server;
  server = null;
  killTree(s.proc.pid);
  log.info(`${s.title} déchargé`);
  return true;
}
const running = () => !!server;
function ps() {
  if (!server) return [];
  return [{ name: tagOf(server.id), model: tagOf(server.id), context_length: server.ctx, size: registry()[server.id]?.bytes || 0, size_vram: Math.round((server.plan?.onGpuGB || 0) * GB) }];
}
// déchargement après inactivité (libère la RAM pour le reste du PC)
setInterval(() => {
  if (server && !busy && Date.now() - lastUse > cfg().idleMinutes * 60_000) stop();
}, 60_000).unref();

/** Contexte prévu pour un modèle (sans le charger). */
async function plannedCtx(id) {
  if (server?.id === id) return server.ctx;
  const r = registry()[id];
  if (!r) return 32768;
  const hw = await hardware();
  const t = readJson(TUNE_FILE(), {})[hwKey(hw, id)] || {};
  return plan(r.info, { ...hw, vramFreeGB: hw.vramGB * 0.92 }, t).ctx;
}

// ---------------------------------------------------------------------------
// Traduction API Ollama ⇄ llama-server (OpenAI)
// ---------------------------------------------------------------------------
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });

/** Requête Ollama visant un modèle moe:… ? (chat, generate, show) */
function wants(pathname, opts) {
  if (!/^\/api\/(chat|generate|show)$/.test(pathname) || !opts?.body) return false;
  try { return isMoe(JSON.parse(opts.body).model); } catch { return false; }
}

async function handle(pathname, opts) {
  const body = JSON.parse(opts.body);
  const id = String(body.model).slice(4);
  const r = registry()[id];
  if (pathname === '/api/show') {
    if (!r) throw new Error(`HTTP 404 — model '${body.model}' not found`);
    return json({ capabilities: ['completion', ...(r.think ? ['thinking'] : [])], model_info: { 'general.architecture': r.info.arch, [`${r.info.arch || 'moe'}.context_length`]: await plannedCtx(id) }, details: { family: r.info.arch, parameter_size: r.params, quantization_level: r.quant } });
  }
  if (pathname === '/api/generate') {
    if (body.keep_alive === 0 || body.keep_alive === '0' || body.keep_alive === '0s') { if (server?.id === id) stop(); return json({ done: true, response: '' }); }
    if (!body.prompt) { await ensureServer(id); return json({ done: true, response: '' }); }
    const res = await chat({ ...body, messages: [{ role: 'user', content: body.prompt }], stream: false }, opts.signal);
    const j = await res.json();
    return json({ done: true, response: j.message?.content || '' });
  }
  return chat(body, opts.signal);
}

// ---------------------------------------------------------------------------
// « Mode compatible » : certains modèles (gpt-oss et son format « harmony ») écrivent parfois une réponse que
// l'analyseur de llama-server refuse (« does not match the expected peg-native format »). Le modèle passe alors
// en mode compatible (retenu) : llama-server rend le texte brut (--skip-chat-parsing) et on sépare ICI la
// réflexion interne (canal « analysis ») de la vraie réponse (canal « final »).
// ---------------------------------------------------------------------------
const PARSE_ERR = /peg|does not match the expected|failed to parse|unable to parse|parse error/i;
function markRaw(id) {
  const reg = registry();
  if (reg[id] && !reg[id].raw) {
    reg[id].raw = true;
    writeJson(REG_FILE(), reg);
    log.warn(`${reg[id].title} : format de réponse refusé par llama-server → mode compatible (retenu pour la suite)`);
  }
  if (server?.id === id) stop(); // redémarré avec --skip-chat-parsing à la prochaine demande
}
/** Découpe un texte brut « harmony » en réflexion / réponse (flux : morceaux successifs). */
function harmonySplitter() {
  let buf = '';
  let mode = null; // null = début, 'think' = réflexion, 'say' = réponse
  let started = false;
  const MARK = /<\|channel\|>\s*(\w+)[\s\S]*?<\|message\|>|<\|start\|>\s*assistant|<\|(?:end|return|call|endoftext)\|>|assistantfinal|assistantcommentary/;
  const emit = (out, text) => {
    if (!text) return;
    if (mode === 'think') out.thinking += text; else out.content += text;
  };
  return (text, flush = false) => {
    const out = { thinking: '', content: '' };
    buf += text || '';
    if (!started && buf.length >= 8) {
      // sortie sans balises spéciales : « analysis…assistantfinal… »
      if (/^analysis/.test(buf)) { mode = 'think'; buf = buf.slice(8); }
      started = true;
    }
    for (;;) {
      const m = MARK.exec(buf);
      if (!m) break;
      emit(out, buf.slice(0, m.index));
      const tag = m[0];
      if (m[1]) mode = /analysis/i.test(m[1]) ? 'think' : 'say';
      else if (/assistantfinal|assistantcommentary/.test(tag)) mode = 'say';
      buf = buf.slice(m.index + tag.length);
    }
    // garde un début de balise possible pour le morceau suivant
    // une balise pas encore complète (tout « <| » restant en fait partie) : on la garde ; sinon 18 caractères (« assistantfinal » coupé)
    const open = buf.indexOf('<|');
    const cut = flush ? buf.length : open >= 0 && open > buf.length - 240 ? open : Math.max(0, buf.length - 18);
    if (!started && !flush) return out;
    emit(out, buf.slice(0, cut));
    buf = buf.slice(cut);
    return out;
  };
}

async function chat(body, signal, retried = false) {
  const id = String(body.model).slice(4);
  busy++;
  let released = false;
  const release = () => { if (!released) { released = true; busy--; lastUse = Date.now(); } };
  try {
    const srv = await ensureServer(id);
    const o = body.options || {};
    const req = {
      messages: (body.messages || []).map((m) => ({ role: m.role === 'tool' ? 'user' : m.role, content: String(m.content ?? '') })),
      stream: body.stream !== false
    };
    if (Number.isFinite(o.temperature)) req.temperature = o.temperature;
    if (Number.isFinite(o.top_p)) req.top_p = o.top_p;
    if (Number.isFinite(o.repeat_penalty)) req.repeat_penalty = o.repeat_penalty;
    if (Number(o.num_predict) > 0) req.max_tokens = Number(o.num_predict);
    if (body.format === 'json') req.response_format = { type: 'json_object' };
    if (body.think === true) req.chat_template_kwargs = { enable_thinking: true, reasoning_effort: 'medium' };
    else if (body.think === false) req.chat_template_kwargs = { enable_thinking: false, reasoning_effort: 'low' };
    if (req.stream) req.stream_options = { include_usage: true };
    const raw = !!registry()[id]?.raw;
    const split = raw ? harmonySplitter() : null;
    const res = await fetch(`http://127.0.0.1:${srv.port}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(req), signal });
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      if (PARSE_ERR.test(t) && !retried) { markRaw(id); release(); return chat(body, signal, true); }
      // contexte dépassé : même message qu'Ollama (l'app réduit alors l'historique)
      throw new Error(`HTTP ${res.status} — ${/context|n_ctx|exceed/i.test(t) ? 'the prompt is longer than the context length' : t.slice(0, 300)}`);
    }
    if (!req.stream) {
      const j = await res.json();
      release();
      const m = j.choices?.[0]?.message || {};
      let content = m.content || '';
      let thinking = m.reasoning_content || '';
      if (split) { const o2 = split(content, true); content = o2.content; thinking = thinking || o2.thinking; }
      return json({ model: body.model, message: { role: 'assistant', content, thinking: thinking || undefined }, done: true, eval_count: j.usage?.completion_tokens || 0, prompt_eval_count: j.usage?.prompt_tokens || 0 });
    }
    // flux SSE (data: {...}) → lignes NDJSON au format d'Ollama
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    const enc = new TextEncoder();
    let buf = '';
    let timings = null;
    let usage = null;
    let finished = false;
    const final = () => ({
      model: body.model, done: true, message: { role: 'assistant', content: '' },
      eval_count: timings?.predicted_n || usage?.completion_tokens || 0,
      eval_duration: timings?.predicted_ms ? Math.round(timings.predicted_ms * 1e6) : 0,
      prompt_eval_count: timings?.prompt_n || usage?.prompt_tokens || 0
    });
    let sent = false;   // déjà envoyé quelque chose à l'app ?
    let inner = null;   // nouvel essai transparent (mode compatible) : on relaie son flux
    const send = (ctl, out) => {
      if (!out.thinking && !out.content) return false;
      const msg = { role: 'assistant' };
      if (out.thinking) msg.thinking = out.thinking;
      if (out.content) msg.content = out.content;
      ctl.enqueue(enc.encode(`${JSON.stringify({ model: body.model, message: msg, done: false })}\n`));
      sent = true;
      return true;
    };
    const stream = new ReadableStream({
      async pull(ctl) {
        try {
          if (inner) {
            const { done, value } = await inner.read();
            if (done) ctl.close(); else ctl.enqueue(value);
            return;
          }
          for (;;) {
            const nl = buf.indexOf('\n');
            if (nl >= 0) {
              const line = buf.slice(0, nl).trim();
              buf = buf.slice(nl + 1);
              if (!line.startsWith('data:')) continue;
              const data = line.slice(5).trim();
              if (data === '[DONE]') {
                if (split) send(ctl, split('', true));
                if (!finished) { finished = true; ctl.enqueue(enc.encode(`${JSON.stringify(final())}\n`)); }
                continue;
              }
              let j;
              try { j = JSON.parse(data); } catch { continue; }
              if (j.error) {
                const msg = j.error.message || JSON.stringify(j.error);
                if (PARSE_ERR.test(msg)) {
                  markRaw(id);
                  if (!sent && !retried) {
                    // rien n'est encore parti : nouvel essai transparent en mode compatible
                    reader.cancel().catch(() => {});
                    release();
                    inner = (await chat(body, signal, true)).body.getReader();
                    return this.pull(ctl);
                  }
                  throw new Error('Le modèle a répondu dans un format que llama-server refusait : mode compatible activé pour ce modèle — clique sur « Reprendre » pour continuer.');
                }
                throw new Error(msg);
              }
              if (j.timings) timings = j.timings;
              if (j.usage) usage = j.usage;
              const d = j.choices?.[0]?.delta || {};
              const out = { thinking: d.reasoning_content || '', content: '' };
              if (d.content) {
                if (split) { const o2 = split(d.content); out.thinking += o2.thinking; out.content = o2.content; } else out.content = d.content;
              }
              if (send(ctl, out)) return;
              continue;
            }
            const { done, value } = await reader.read();
            if (done) {
              if (split) send(ctl, split('', true));
              if (!finished) { finished = true; ctl.enqueue(enc.encode(`${JSON.stringify(final())}\n`)); }
              release();
              ctl.close();
              return;
            }
            buf += dec.decode(value, { stream: true });
          }
        } catch (e) { release(); ctl.error(e); }
      },
      cancel(reason) { release(); return reader.cancel(reason).catch(() => {}); }
    });
    return new Response(stream, { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } });
  } catch (e) { release(); throw e; }
}

/** Préchargement (au choix du modèle) : en arrière-plan, sans bloquer. */
function warm(model) {
  if (!isMoe(model)) return Promise.resolve();
  return ensureServer(String(model).slice(4)).then(() => {}, (e) => log.warn(`Préchargement ${model} : ${e.message}`));
}
function setHooks(h) { hooks = { ...hooks, ...h }; }

module.exports = {
  CATALOG, hardware, disks, catalog, componentStatus, repairEngine, install, cancel, installedTags, isMoe, wants, handle, warm, stop, running, ps, setHooks,
  // exposés pour les tests
  readGguf, analyze, plan, quantOf, pickFlavor, estimate, chooseQuant, badModel,
  _testSetServer: (s) => { server = s; },
  harmonySplitter
};
