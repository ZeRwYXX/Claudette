/**
 * agent.js — Mode agent (façon Claude Code) : le modèle AGIT au lieu d'expliquer.
 *
 * Protocole texte universel (fonctionne avec tout modèle Ollama, y compris ceux sans
 * support natif des « tools ») : le modèle écrit
 *     <tool>{"name":"read_file","args":{"path":"P:/server.cfg"}}</tool>
 * l'app exécute l'outil, renvoie <tool_result> et relance le modèle, jusqu'à la réponse finale.
 *
 * Permissions :
 *   - readonly : lecture / recherche / web uniquement
 *   - plan     : comme readonly, l'agent prépare un plan que l'utilisateur fait ensuite exécuter
 *   - ask      : chaque écriture et chaque commande demande une validation dans l'UI
 *   - auto     : écritures dans l'espace de travail et commandes « sûres » sans demander ;
 *                commandes critiques toujours confirmées ; commandes bloquées jamais exécutées.
 */
const { app, nativeImage } = require('electron');
const fs = require('fs/promises');
const fss = require('fs');
const path = require('path');
const os = require('os');
const settings = require('./settings');
const guard = require('./guard');
const files = require('./files');
const ps = require('./powershell');
const knowledge = require('./knowledge');
const log = require('./logger').scope('agent');

const MAX_OUT = 12000;
const MAX_STEPS = 60;
const PATH_KEYS = new Set(['path', 'src', 'dst', 'dir']);

// ---------------------------------------------------------------------------
// Chemins
// ---------------------------------------------------------------------------
const ALIASES = [
  [/^(t[ée]l[ée]chargements?|downloads?)(?=[\\/]|$)/i, 'downloads'],
  [/^(bureau|desktop)(?=[\\/]|$)/i, 'desktop'],
  [/^(documents?)(?=[\\/]|$)/i, 'documents'],
  [/^(images?|pictures?)(?=[\\/]|$)/i, 'pictures']
];

function resolvePath(p) {
  let x = String(p ?? '').trim().replace(/^["']|["']$/g, '');
  if (!x) x = '.';
  x = x.replace(/^~(?=[\\/]|$)/, os.homedir());
  for (const [re, key] of ALIASES) {
    if (re.test(x)) { try { x = x.replace(re, app.getPath(key)); } catch { /* ignore */ } break; }
  }
  // « P:/Users/<moi>/Documents/... » : le modèle a collé la mauvaise lettre de lecteur devant le profil utilisateur
  const home = os.homedir();
  const hm = x.match(/^([A-Za-z]):[\\/]Users[\\/]([^\\/]+)([\\/].*)?$/i);
  if (hm && hm[1].toUpperCase() !== home[0].toUpperCase() && hm[2].toLowerCase() === path.basename(home).toLowerCase()) {
    x = path.join(home, hm[3] || '');
  }
  if (!path.isAbsolute(x)) {
    // chemin relatif : racine du projet, ou Documents\Claudette si elle est sur un lecteur absent / figé
    let rootDir = settings.get().workspace.projectRoot || home;
    if (require('./netfs').isDown(rootDir) || !files.roots().some((r) => require('./guard').isInside(path.resolve(rootDir), r))) rootDir = files.projectsDir();
    x = path.join(rootDir, x);
  }
  return path.resolve(x);
}

function readableRoots() {
  const extra = ['downloads', 'desktop', 'documents', 'pictures'].map((k) => { try { return app.getPath(k); } catch { return null; } });
  return [...files.roots(), ...extra].filter(Boolean);
}

function assertRead(p) {
  const abs = resolvePath(p);
  if (guard.isProtectedPath(abs)) throw new Error(`Chemin système protégé : ${abs}`);
  if (!readableRoots().some((r) => guard.isInside(abs, r))) {
    throw new Error(`Lecture hors zone autorisée : ${abs} (espace de travail, Téléchargements, Bureau, Documents, Images)`);
  }
  return abs;
}

function assertWrite(p) {
  return files.assertAllowed(resolvePath(p));
}

const clip = (s, n = MAX_OUT) => (s.length > n ? s.slice(0, n) + `\n… (tronqué, ${s.length - n} caractères de plus)` : s);

// ---------------------------------------------------------------------------
// Outils
// ---------------------------------------------------------------------------
const SKIP_DIRS = new Set(['node_modules', '.git', 'cache', 'backup', '_zox_removed', '$RECYCLE.BIN', 'System Volume Information']);

async function walk(dir, out, max, depth = 0) {
  if (out.length >= max || depth > 12) return;
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (out.length >= max) return;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) await walk(full, out, max, depth + 1); } else out.push(full);
  }
}

function globToRe(glob) {
  return new RegExp('^' + glob.split(/[,;]/).map((g) => g.trim().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')).join('$|^') + '$', 'i');
}

/** Cherche un dossier / fichier par son nom (ex. « Moon RP - Graphismes ») dans les dossiers de l'utilisateur. */
function findByName(name, maxDepth = 3) {
  const norm = (x) => String(x).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const want = norm(path.basename(String(name).replace(/[\\/]+$/, '')));
  if (!want) return null;
  const roots = [...new Set([...['desktop', 'documents', 'downloads', 'pictures'].map((k) => { try { return app.getPath(k); } catch { return null; } }),
    os.homedir(), ...files.roots(), settings.get().workspace.projectRoot].filter(Boolean))];
  let partial = null;
  const queue = roots.map((r) => [r, 0]);
  let visited = 0;
  while (queue.length && visited < 6000) {
    const [dir, d] = queue.shift();
    let items = [];
    try { items = fss.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of items) {
      visited++;
      if (e.name.startsWith('.') || /^(node_modules|AppData|\$Recycle\.Bin|cache)$/i.test(e.name)) continue;
      const full = path.join(dir, e.name);
      const n = norm(e.name);
      if (n === want) return full;
      if (!partial && n.includes(want)) partial = full;
      if (e.isDirectory() && d < maxDepth) queue.push([full, d + 1]);
    }
  }
  return partial;
}

// ---------------------------------------------------------------------------
// Outils génériques (l'agent compose lui-même la méthode : chercher → télécharger → extraire → lancer → vérifier)
// ---------------------------------------------------------------------------
const EXEC_EXT = /\.(exe|bat|cmd|ps1|com)$/i;

/** dest = dossier existant / se terminant par / → nom du fichier tiré de l'URL. */
function downloadTarget(url, dest) {
  const d = resolvePath(dest);
  const looksDir = /[\\/]$/.test(String(dest)) || (fss.existsSync(d) && fss.statSync(d).isDirectory()) || !path.extname(d);
  if (!looksDir) return d;
  let name = 'telechargement';
  try { name = decodeURIComponent(path.basename(new URL(url).pathname)) || name; } catch { /* nom par défaut */ }
  return path.join(d, name.replace(/[<>:"|?*]/g, '_'));
}

const TOOLS_GENERIC = {
  download_file: {
    kind: 'write', label: 'Téléchargement',
    describe: (a) => `${a.url} → ${a.dest}`,
    preview: (a) => ({ title: 'Télécharger un fichier', body: `${a.url}\n→ ${a.dest}` }),
    validate: (a) => {
      if (!/^https?:\/\//i.test(String(a.url || ''))) throw new Error('url : adresse http(s) requise');
      if (!a.dest) throw new Error('dest : dossier ou chemin de destination requis');
      assertWrite(path.dirname(downloadTarget(a.url, a.dest)));
      return true;
    },
    async run(a, ctx) {
      // lien inventé interdit : il doit venir d'une recherche, d'une page lue ou du message de l'utilisateur
      const norm = (u) => String(u).replace(/&amp;/g, '&').replace(/\/+$/, '');
      // site consulté (page lue / résultat de recherche du même domaine) : le lien est déduit, pas inventé de toutes pièces
      const site = (u) => { try { return new URL(u).hostname.split('.').slice(-2).join('.'); } catch { return ''; } };
      const knownSite = ctx.seenUrls && [...ctx.seenUrls].some((u) => site(u) && site(u) === site(a.url));
      if (ctx.seenUrls && !ctx.seenUrls.has(norm(a.url)) && !knownSite) {
        // pages utiles d'abord : même site que le lien tenté, mots « download / release / install »
        let host = '';
        try { host = new URL(a.url).hostname.split('.').slice(-2).join('.'); } catch { /* lien illisible */ }
        const score = (u) => (/download|release|install|artifact|setup|getting-started|server/i.test(u) ? 2 : 0) + (host && u.includes(host) ? 1 : 0)
          - (/\/(features|security|pricing|login|signup|about|blog|topics|sponsors|marketplace|enterprise)\b/i.test(u) ? 3 : 0);
        const cands = [...ctx.seenUrls].filter((u) => !/\.(png|jpe?g|svg|css|js|ico|woff2?)(\?|$)/i.test(u))
          .map((u, i) => ({ u, s: score(u) + i / 1e4 })).sort((x, y) => y.s - x.s).slice(0, 6).map((x) => x.u);
        throw new Error(cands.length
          ? `Ce lien est inventé (il n'apparaît dans aucune page lue). Ne le réessaie pas. Lis d'abord la page officielle avec fetch_url, par exemple :\n${cands.map((u) => `- ${u}`).join('\n')}\npuis copie EXACTEMENT un lien de sa liste « LIENS DE LA PAGE » (cherche « download », « recommended », « latest »…).`
          : 'Ce lien est inventé. Fais d\'abord web_search pour trouver la page officielle de téléchargement, puis fetch_url sur cette page, et copie EXACTEMENT un lien de sa liste « LIENS DE LA PAGE ».');
      }
      const { net } = require('electron');
      const { Readable } = require('stream');
      const { pipeline } = require('stream/promises');
      const file = downloadTarget(a.url, a.dest);
      fss.mkdirSync(path.dirname(file), { recursive: true });
      const res = await net.fetch(a.url, { signal: ctx.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status} pour ${a.url} : ce lien n'existe pas. Relis la page officielle (fetch_url) pour trouver le nom exact du fichier ou de la version.`);
      // une page web n'est pas un fichier à télécharger : il faut la LIRE pour trouver le vrai lien
      if (/text\/html/i.test(res.headers.get('content-type') || '')) {
        try { await res.body?.cancel(); } catch { /* ignore */ }
        throw new Error(`${a.url} est une PAGE WEB, pas un fichier. Lis-la avec fetch_url {"url": "${a.url}"} puis télécharge EXACTEMENT un lien de sa liste « LIENS DE LA PAGE » (fichier .zip / .7z / .exe…).`);
      }
      const total = Number(res.headers.get('content-length')) || 0;
      let got = 0;
      let last = 0;
      const src = Readable.fromWeb(res.body);
      src.on('data', (c) => {
        got += c.length;
        if (Date.now() - last > 800) { last = Date.now(); ctx.emit({ type: 'stage', stage: 'dl', label: `Téléchargement ${Math.round(got / 1048576)}${total ? ` / ${Math.round(total / 1048576)}` : ''} Mo` }); }
      });
      await pipeline(src, fss.createWriteStream(file));
      return { summary: `${(got / 1048576).toFixed(1)} Mo`, changed: [file], output: `Téléchargé : ${file} (${(got / 1048576).toFixed(1)} Mo).` };
    }
  },

  extract_archive: {
    kind: 'write', label: 'Extraction',
    describe: (a) => `${a.src} → ${a.dest}`,
    preview: (a) => ({ title: 'Extraire une archive', body: `${a.src}\n→ ${a.dest}` }),
    validate: (a) => {
      if (!a.src || !a.dest) throw new Error('src (archive) et dest (dossier) requis');
      assertRead(a.src);
      assertWrite(a.dest);
      return true;
    },
    async run(a, ctx) {
      const src = resolvePath(a.src);
      const dest = resolvePath(a.dest);
      if (!fss.existsSync(src)) throw new Error(`Archive introuvable : ${src}`);
      fss.mkdirSync(dest, { recursive: true });
      const { execFile } = require('child_process');
      const sh = (exe, args) => new Promise((res) => execFile(exe, args, { windowsHide: true, maxBuffer: 1 << 24 }, (e, out, err) => res({ ok: !e, msg: String(err || (e && e.message) || '').slice(0, 300) })));
      ctx.emit({ type: 'stage', stage: 'x', label: `Extraction de ${path.basename(src)}` });
      // tar de Windows (libarchive : zip, 7z, tar, gz, rar), sinon 7-Zip s'il est installé
      let r = await sh(require('path').join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', src, '-C', dest]);
      if (!r.ok) {
        for (const z of ['C:\\Program Files\\7-Zip\\7z.exe', 'C:\\Program Files (x86)\\7-Zip\\7z.exe']) {
          if (fss.existsSync(z)) { r = await sh(z, ['x', '-y', `-o${dest}`, src]); if (r.ok) break; }
        }
      }
      if (!r.ok) throw new Error(`Extraction impossible : ${r.msg}`);
      const items = fss.readdirSync(dest).slice(0, 30);
      // programmes et notices trouvés : souvent la suite logique (lancer l'exe, lire le README)
      const found = [];
      const walk = (d, depth) => {
        for (const e of fss.readdirSync(d, { withFileTypes: true })) {
          const f = path.join(d, e.name);
          if (e.isDirectory() && depth < 2) walk(f, depth + 1);
          else if (/\.(exe|bat|cmd)$|^readme/i.test(e.name) && !/^(crashpad|unins|vc_?redist)/i.test(e.name)) found.push(f);
        }
      };
      try { walk(dest, 0); } catch { /* lecture partielle */ }
      return {
        summary: `${items.length} élément(s)`, changed: [dest],
        output: `Extrait dans ${dest}. Contenu : ${items.join(', ')}${found.length ? `\nProgrammes / notices trouvés : ${found.slice(0, 12).join(' ; ')}\nAvant de télécharger autre chose, vérifie si ce qu'il te faut est déjà là (lance le programme principal avec start_program, lis sa sortie).` : ''}`
      };
    }
  },

  start_program: {
    kind: 'exec', label: 'Programme',
    describe: (a) => `${a.path} ${a.args || ''}`.trim(),
    preview: (a) => ({ title: 'Lancer un programme', body: `${a.path} ${Array.isArray(a.args) ? a.args.join(' ') : a.args || ''}\nDossier : ${a.cwd || path.dirname(String(a.path || ''))}` }),
    validate: (a) => {
      const p = resolvePath(a.path);
      if (!fss.existsSync(p)) throw new Error(`Programme introuvable : ${p}`);
      if (guard.isProtectedPath(p)) throw new Error(`Programme système protégé : ${p}`);
      if (!EXEC_EXT.test(p)) throw new Error('path : un .exe, .bat, .cmd ou .ps1');
      return { level: 'safe', reasons: [] };
    },
    async run(a) {
      const exe = resolvePath(a.path);
      const cwd = a.cwd ? resolvePath(a.cwd) : path.dirname(exe);
      const args = Array.isArray(a.args) ? a.args.map(String) : String(a.args || '').match(/"[^"]*"|\S+/g)?.map((x) => x.replace(/^"|"$/g, '')) || [];
      const logFile = path.join(cwd, `${path.basename(exe, path.extname(exe))}-console.log`);
      const out = fss.openSync(logFile, 'w');
      const { spawn } = require('child_process');
      const isPs = /\.ps1$/i.test(exe);
      const isBat = /\.(bat|cmd)$/i.test(exe);
      const child = isPs ? spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', exe, ...args], { cwd, detached: true, windowsHide: true, stdio: ['ignore', out, out] })
        : isBat ? spawn('cmd.exe', ['/c', exe, ...args], { cwd, detached: true, windowsHide: true, stdio: ['ignore', out, out] })
          : spawn(exe, args, { cwd, detached: true, windowsHide: true, stdio: ['ignore', out, out] });
      child.unref();
      let early = null;
      child.on('exit', (code) => { early = code; });
      await new Promise((r) => setTimeout(r, Math.min(Number(a.wait) || 12, 60) * 1000));
      let log = '';
      try { log = fss.readFileSync(logFile, 'utf8'); } catch { /* vide */ }
      const tail = log.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').split(/\r?\n/).filter((l) => l.trim()).slice(-40).join('\n');
      return {
        summary: early === null ? 'en cours' : `terminé (code ${early})`,
        output: `${early === null ? 'Programme lancé en arrière-plan' : `Programme terminé (code ${early})`} : ${exe}\nJournal : ${logFile}\nDernières lignes :\n${tail || '(rien pour l\'instant)'}`
      };
    }
  },

  // Capture d'une page / UI (fichier local ou URL) dans une fenêtre cachée, puis analyse par le modèle vision.
  // Ne touche pas à l'écran de l'utilisateur : sert à VÉRIFIER visuellement son propre travail.
  page_screenshot: {
    kind: 'read', label: 'Capture',
    describe: (a) => String(a.path || a.url || ''),
    async run(a, ctx) {
      const { BrowserWindow } = require('electron');
      const target = String(a.url || a.path || '').trim();
      if (!target) throw new Error('path (fichier .html) ou url requis');
      const url = /^(https?|file):/i.test(target) ? target : require('url').pathToFileURL(assertRead(target)).toString();
      const w = Number(a.width) || 1280;
      const h = Number(a.height) || 800;
      const win = new BrowserWindow({ show: false, width: w, height: h, backgroundColor: '#ffffff', webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
      let png;
      let layout = '';
      try {
        await Promise.race([win.loadURL(url), new Promise((_, rej) => setTimeout(() => rej(new Error('la page ne se charge pas (20 s)')), 20000))]);
        await new Promise((r) => setTimeout(r, Number(a.wait_ms) || 1200)); // animations / scripts
        png = (await win.webContents.capturePage()).toPNG();
        // mesures que l'œil rate : débordement horizontal, images cassées, éléments coupés au bord
        try {
          layout = await win.webContents.executeJavaScript(`(() => {
            const W = document.documentElement.clientWidth, out = [];
            if (document.documentElement.scrollWidth > W + 2) out.push('la page déborde horizontalement (' + document.documentElement.scrollWidth + 'px pour ' + W + 'px) : un élément est trop large (menu, grille, image)');
            const cut = [...document.querySelectorAll('nav a, header a, button, h1, h2')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.right > W + 1 || r.left < -1); }).map((e) => '« ' + (e.innerText || e.tagName).trim().slice(0, 20) + ' »');
            if (cut.length) out.push('éléments coupés au bord de l\\'écran : ' + cut.slice(0, 5).join(', ') + ' (header en flex avec gap / flex-wrap, padding latéral)');
            const broken = [...document.images].filter((i) => i.complete && !i.naturalWidth).map((i) => i.getAttribute('src'));
            if (broken.length) out.push('images qui ne s\\'affichent pas : ' + broken.slice(0, 5).join(', '));
            return out.join('\\n');
          })()`);
        } catch { layout = ''; }
      } finally {
        win.destroy();
      }
      const dir = path.join(app.getPath('userData'), 'screens');
      fss.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `page-${Date.now()}.png`);
      fss.writeFileSync(file, png);
      ctx.emit({ type: 'stage', stage: 'vision', label: 'Analyse de la capture' });
      const q = a.question || 'Décris précisément ce que montre cette page : textes visibles, couleurs, mise en page, éléments cassés ou mal alignés, erreurs affichées.';
      const text = await require('./vision').describe(file, q, { http: require('./ollama').http, signal: ctx.signal });
      return {
        summary: 'capturée et analysée',
        image: 'data:image/png;base64,' + png.toString('base64'),
        output: `Capture de ${url} (${w}x${h}) : ${file}\nCe que montre la page :\n${text}\n${layout ? `PROBLÈMES MESURÉS (à corriger) :\n${layout}\n` : ''}Compare avec ce qui était demandé ; corrige les fichiers si quelque chose ne va pas, puis recapture.`
      };
    }
  },

  check_url: {
    kind: 'read', label: 'Vérification',
    describe: (a) => a.url,
    async run(a) {
      const { net } = require('electron');
      try {
        const res = await Promise.race([net.fetch(a.url), new Promise((_, rej) => setTimeout(() => rej(new Error('pas de réponse en 8 s')), 8000))]);
        const html = (await res.text()).slice(0, 20000);
        const title = (html.match(/<title[^>]*>([^<]*)/i) || [])[1] || '';
        return { summary: `HTTP ${res.status}`, output: `${a.url} répond : HTTP ${res.status}${title ? ` — « ${title.trim()} »` : ''}` };
      } catch (e) {
        return { summary: 'injoignable', output: `${a.url} ne répond pas : ${e.message}` };
      }
    }
  }
};

const TOOLS = {
  ...TOOLS_GENERIC,
  open_path: {
    kind: 'read', label: 'Ouverture',
    describe: (a) => String(a.path || a.name || ''),
    async run(a, ctx) {
      const want = String(a.path || a.name || a.folder || '').trim();
      if (!want) throw new Error('Indique path (chemin ou nom du dossier / fichier).');
      let abs = resolvePath(want);
      if (!fss.existsSync(abs)) abs = findByName(want);
      if (!abs) throw new Error(`Introuvable : « ${want} » (cherché dans Bureau, Documents, Téléchargements, Images, espace de travail).`);
      if (guard.isProtectedPath(abs)) throw new Error(`Chemin système protégé : ${abs}`);
      if (/\.(exe|bat|cmd|com|ps1|vbs|vbe|js|jse|wsf|msi|scr|reg|hta)$/i.test(abs)) throw new Error('open_path n\'exécute pas de programme ni de script : utilise run_powershell (avec validation).');
      // l'utilisateur n'a pas demandé d'ouvrir quoi que ce soit : pas de fenêtre sur son écran, on explore en silence
      if (!/\b(ouvr|ouvre|ouvrir|affiche|montre)\w*/i.test(String(ctx?.request || '').split('\n')[0])) {
        if (fss.statSync(abs).isDirectory()) {
          const r = await TOOLS.list_dir.run({ path: abs });
          return { summary: `exploré : ${path.basename(abs)}`, output: `(Pas ouvert à l'écran : l'utilisateur ne l'a pas demandé. Pour explorer, utilise list_dir.)\n${r.output}` };
        }
        return { summary: `trouvé : ${path.basename(abs)}`, output: `Trouvé : ${abs} (pas ouvert à l'écran : l'utilisateur ne l'a pas demandé). Pour t'en servir : read_file, analyze_image (image) ou copy_file (pour l'intégrer à ton projet).` };
      }
      const { shell } = require('electron');
      const err = await shell.openPath(abs);
      if (err) throw new Error(err);
      return { summary: `ouvert : ${abs}`, output: `Ouvert dans l'Explorateur Windows : ${abs}` };
    }
  },
  list_dir: {
    kind: 'read', label: 'Liste',
    describe: (a) => resolvePath(a.path),
    async run(a) {
      const abs = assertRead(a.path);
      const items = await fs.readdir(abs, { withFileTypes: true });
      const lines = [];
      for (const e of items.slice(0, 400)) {
        if (e.isDirectory()) lines.push(`[dossier] ${e.name}`);
        else {
          let size = 0;
          try { size = (await fs.stat(path.join(abs, e.name))).size; } catch { /* verrouillé */ }
          lines.push(`          ${e.name}  (${size} o)`);
        }
      }
      return { output: `${abs}\n${lines.join('\n') || '(vide)'}`, summary: `${items.length} élément(s)` };
    }
  },

  read_file: {
    kind: 'read', label: 'Lu',
    describe: (a) => resolvePath(a.path),
    async run(a) {
      const abs = assertRead(a.path);
      const st = await fs.stat(abs);
      if (st.size > 3 * 1024 * 1024) throw new Error('Fichier trop volumineux (> 3 Mo)');
      const buf = await fs.readFile(abs);
      if (buf.subarray(0, 8000).includes(0)) {
        const img = nativeImage.createFromPath(abs);
        const sz = img.isEmpty() ? null : img.getSize();
        return { output: `Fichier binaire (${st.size} o)${sz ? `, image ${sz.width}x${sz.height} : pour la VOIR utilise analyze_image ; pour l'utiliser dans un projet, copy_file` : ''}.`, summary: 'binaire' };
      }
      // SVG (logo…) : pas des milliers de lignes de tracés illisibles, mais ce qui sert — taille, couleurs, textes
      if (/\.svg$/i.test(abs) && buf.length > 3000) {
        const svg = buf.toString('utf8');
        const colors = {};
        for (const m of svg.matchAll(/#[0-9a-f]{6}\b|#[0-9a-f]{3}\b|rgb\([^)]*\)/gi)) colors[m[0].toLowerCase()] = (colors[m[0].toLowerCase()] || 0) + 1;
        const top = Object.entries(colors).sort((x, y) => y[1] - x[1]).slice(0, 8).map(([c, n]) => `${c} (×${n})`);
        const vb = (svg.match(/viewBox=["']([^"']+)["']/i) || [])[1] || '';
        const texts = [...svg.matchAll(/<text[^>]*>([^<]{1,60})</gi)].map((m) => m[1].trim()).filter(Boolean).slice(0, 6);
        return {
          summary: 'logo SVG',
          output: `Image vectorielle SVG (${st.size} o)${vb ? `, viewBox ${vb}` : ''}.\nCouleurs principales (charte) : ${top.join(', ') || 'aucune'}${texts.length ? `\nTextes : ${texts.join(' | ')}` : ''}\n`
            + 'Pour l\'utiliser dans un site : copy_file vers assets/ puis <img src="assets/…">. Reprends ces couleurs dans les variables CSS. (Contenu brut non affiché : inutile.)'
        };
      }
      const lines = buf.toString('utf8').split(/\r?\n/);
      const from = Math.max(1, Number(a.offset) || 1);
      const to = Math.min(lines.length, from - 1 + (Number(a.limit) || 400));
      const body = lines.slice(from - 1, to).map((l, i) => `${String(from + i).padStart(4)}| ${l}`).join('\n');
      return { output: `${abs} (lignes ${from}-${to} sur ${lines.length})\n${clip(body, 24000)}`, summary: `${to - from + 1} ligne(s)` };
    }
  },

  search_files: {
    kind: 'read', label: 'Recherché',
    describe: (a) => `« ${a.pattern} » dans ${resolvePath(a.path)}`,
    async run(a) {
      const abs = assertRead(a.path);
      let re;
      try { re = new RegExp(a.pattern, 'i'); } catch { re = new RegExp(String(a.pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); }
      const globRe = a.glob ? globToRe(a.glob) : /\.(lua|js|ts|json|cfg|sql|html|css|md|txt|yml|yaml|xml|meta|ps1)$/i;
      const list = [];
      await walk(abs, list, 6000);
      const hits = [];
      for (const f of list) {
        if (hits.length >= 80) break;
        if (!globRe.test(path.basename(f))) continue;
        let txt;
        try {
          const st = await fs.stat(f);
          if (st.size > 1024 * 1024) continue;
          txt = await fs.readFile(f, 'utf8');
        } catch { continue; }
        const lines = txt.split(/\r?\n/);
        for (let i = 0; i < lines.length && hits.length < 80; i++) {
          if (re.test(lines[i])) hits.push(`${f}:${i + 1}: ${lines[i].trim().slice(0, 200)}`);
        }
      }
      return { output: hits.length ? hits.join('\n') : 'Aucun résultat.', summary: `${hits.length} résultat(s)` };
    }
  },

  read_docs: {
    kind: 'read', label: 'Documentation',
    describe: (a) => a.query || a.section || 'sommaire',
    async run(a) {
      const r = await knowledge.query(a.query || a.section || '');
      return { output: r.text, summary: r.summary };
    }
  },

  write_file: {
    kind: 'write', label: 'Écrit', snapPaths: (a) => [resolvePath(a.path)],
    describe: (a) => resolvePath(a.path),
    preview: (a) => ({ title: `Écrire ${resolvePath(a.path)}`, body: String(a.content ?? '').slice(0, 4000), lang: path.extname(String(a.path)).slice(1) }),
    validate: (a) => {
      const abs = assertWrite(a.path);
      manifestGuard(abs, () => fss.readFileSync(abs, 'utf8'), String(a.content ?? ''));
      return abs;
    },
    async run(a) {
      const content = require('./checker').fixMojibake(String(a.content ?? ''));
      const r = await files.write(assertWrite(a.path), content);
      return { output: `OK : ${r.path} écrit (${content.length} caractères, ancienne version en .bak).`, summary: 'écrit', changed: [r.path] };
    }
  },

  edit_file: {
    kind: 'write', label: 'Modifié', snapPaths: (a) => [resolvePath(a.path)],
    describe: (a) => resolvePath(a.path),
    preview: (a) => ({ title: `Modifier ${resolvePath(a.path)}`, diff: { old: String(a.old ?? ''), new: String(a.new ?? '') } }),
    async validate(a) {
      const abs = assertWrite(a.path);
      const txt = await fs.readFile(abs, 'utf8');
      const old = String(a.old ?? '');
      if (!old) throw new Error('« old » est vide.');
      const n = txt.split(old).length - 1;
      if (n === 0) throw new Error('Texte « old » introuvable dans le fichier : relis-le avec read_file et copie le passage exact (sans les numéros de ligne).');
      if (n > 1) throw new Error(`Texte « old » trouvé ${n} fois : ajoute du contexte pour qu'il soit unique.`);
      manifestGuard(abs, () => txt, txt.replace(old, String(a.new ?? '')));
      return abs;
    },
    async run(a) {
      const abs = assertWrite(a.path);
      const txt = await fs.readFile(abs, 'utf8');
      await files.write(abs, txt.replace(String(a.old), () => require('./checker').fixMojibake(String(a.new ?? ''))));
      // l'Atelier montre le passage retiré (il clignote puis disparaît) et le nouveau
      return { output: `OK : ${abs} modifié (copie .bak créée).`, summary: 'modifié', changed: [abs], diff: { old: String(a.old).slice(0, 1500), new: String(a.new ?? '').slice(0, 1500) } };
    }
  },

  copy_file: {
    kind: 'write', label: 'Copié', snapPaths: (a) => [resolvePath(a.dst)],
    describe: (a) => `${resolvePath(a.src)} → ${resolvePath(a.dst)}`,
    preview: (a) => ({ title: 'Copier un fichier', body: `${resolvePath(a.src)}\n→ ${resolvePath(a.dst)}` }),
    validate: (a) => { assertRead(a.src); return assertWrite(a.dst); },
    async run(a) {
      const src = assertRead(a.src);
      const dst = assertWrite(a.dst);
      await fs.mkdir(path.dirname(dst), { recursive: true });
      await fs.copyFile(src, dst);
      log.info(`Copie ${src} → ${dst}`);
      return { output: `OK : copié vers ${dst}`, summary: 'copié', changed: [dst] };
    }
  },

  resize_image: {
    kind: 'write', label: 'Image', snapPaths: (a) => [resolvePath(a.dst)],
    describe: (a) => `${resolvePath(a.src)} → ${resolvePath(a.dst)} (${a.width}x${a.height})`,
    preview: (a) => ({ title: 'Redimensionner une image', body: `${resolvePath(a.src)}\n→ ${resolvePath(a.dst)}\n${a.width}x${a.height} px${a.trim !== false ? ', bords transparents rognés' : ''}` }),
    validate: (a) => { assertRead(a.src); return assertWrite(a.dst); },
    async run(a) {
      const r = await resizeTo(assertRead(a.src), assertWrite(a.dst), a.width, a.height, a.trim !== false);
      return { output: `OK : ${r.dst} (${r.w}x${r.h} PNG, ${r.bytes} o)`, summary: `${r.w}x${r.h}`, changed: [r.dst] };
    }
  },

  set_server_icon: {
    kind: 'write', label: 'Icône serveur', snapPaths: (a) => [resolvePath(a.cfg), path.join(path.dirname(resolvePath(a.cfg)), iconName(a))],
    describe: (a) => `${resolvePath(a.image)} → ${resolvePath(a.cfg)}`,
    preview: (a) => {
      const cfg = resolvePath(a.cfg);
      const name = iconName(a);
      return { title: 'Changer l\'icône du serveur', body: `Image : ${resolvePath(a.image)}\n→ ${path.join(path.dirname(cfg), name)} (PNG 96x96, bords transparents rognés)\n${cfg} : load_server_icon ${name}` };
    },
    validate: (a) => {
      assertRead(a.image);
      const cfg = assertWrite(a.cfg);
      if (!/\.cfg$/i.test(cfg)) throw new Error('« cfg » doit être le chemin du server.cfg');
      if (!fss.existsSync(cfg)) throw new Error(`server.cfg introuvable : ${cfg}`);
      assertWrite(path.join(path.dirname(cfg), iconName(a)));
      return cfg;
    },
    async run(a) {
      const cfg = assertWrite(a.cfg);
      const name = iconName(a);
      const dst = assertWrite(path.join(path.dirname(cfg), name));
      const r = await resizeTo(assertRead(a.image), dst, 96, 96, true);
      const txt = await fs.readFile(cfg, 'utf8');
      const line = `load_server_icon ${name}`;
      let next;
      if (/^[ \t]*#?[ \t]*load_server_icon\b.*$/m.test(txt)) next = txt.replace(/^[ \t]*#?[ \t]*load_server_icon\b.*$/m, line);
      else if (/^[ \t]*sv_hostname\b.*$/m.test(txt)) next = txt.replace(/^([ \t]*sv_hostname\b.*)$/m, `$1\n${line}`);
      else next = txt.replace(/\s*$/, `\n${line}\n`);
      await files.write(cfg, next);
      return { output: `Icône du serveur remplacée : ${r.dst} (PNG 96x96) ; ${cfg} contient maintenant « ${line} » (ancienne version sauvegardée en .bak). Redémarre le serveur ou fais « refresh » pour voir la nouvelle icône.`, summary: '96x96 + cfg', changed: [r.dst, cfg] };
    }
  },

  run_powershell: {
    kind: 'exec', label: 'Commande',
    describe: (a) => String(a.command || '').split('\n')[0].slice(0, 120),
    preview: (a) => ({ title: 'Exécuter une commande PowerShell', body: String(a.command || ''), lang: 'powershell' }),
    validate: (a) => {
      const v = guard.analyze(a.command);
      if (v.level === 'blocked') throw new Error(`Commande bloquée par le garde-fou : ${v.reasons.join(', ')}`);
      return v;
    },
    async run(a, ctx) {
      let out = '';
      const r = await ps.run({ id: `agent-${Date.now()}`, command: String(a.command), cwd: ctx.cwd }, (d) => { out += d.text; });
      ctx.cwd = r.cwd;
      return { output: `code de sortie ${r.code}\n${clip(out.trim() || '(aucune sortie)')}`, summary: `code ${r.code}` };
    }
  },

  web_search: {
    kind: 'web', label: 'Recherche web',
    describe: (a) => a.query,
    async run(a) {
      const res = await require('./web/search').search(a.query);
      return { output: res.map((r, i) => `[${i + 1}] ${r.title}\n${r.url}\n${r.snippet}`).join('\n\n') || 'Aucun résultat.', summary: `${res.length} résultat(s)` };
    }
  },

  fetch_url: {
    kind: 'web', label: 'Page web',
    describe: (a) => a.url,
    async run(a) {
      const p = /github\.com\/[^/]+\/[^/]+/i.test(a.url)
        ? await require('./web/github').inspect(a.url).then((g) => ({ title: g.title, text: g.markdown }))
        : await require('./web/fetch').fetchPage(a.url, { maxChars: 10000 });
      // liens de la page (téléchargements d'abord) : l'agent copie un VRAI lien au lieu d'en inventer un
      let links = '';
      try {
        const { net } = require('electron');
        const html = await Promise.race([(await net.fetch(a.url)).text(), new Promise((r) => setTimeout(() => r(''), 10000))]);
        const seenL = new Set();
        const all = [...String(html).matchAll(/<a\b[^>]*href=["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)].map((m) => {
          let u = m[1].replace(/&amp;/g, '&');
          try { u = new URL(u, a.url).toString(); } catch { return null; }
          const t = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 70);
          return { u, t };
        }).filter((l) => l && /^https?:/.test(l.u) && !seenL.has(l.u) && seenL.add(l.u));
        const isDl = (l) => /\.(exe|msi|zip|7z|rar|tar|gz|xz|tgz)(\?|$)/i.test(l.u) || /download|t[ée]l[ée]charg|recommended|latest|release/i.test(l.t + l.u);
        const pick = [...all.filter(isDl), ...all.filter((l) => !isDl(l))].slice(0, 30);
        if (pick.length) links = `\n\nLIENS DE LA PAGE (téléchargements d'abord) :\n${pick.map((l) => `- ${l.t || '(sans texte)'} : ${l.u}`).join('\n')}`;
      } catch { /* page sans liens lisibles */ }
      return { output: `${p.title}\n\n${p.text}${links}`, summary: p.title.slice(0, 60) };
    }
  },

  // Analyse d'image par le modèle vision (capture d'écran, rendu, photo)
  analyze_image: {
    kind: 'read', label: 'Analyse d\'image',
    describe: (a) => resolvePath(a.path),
    async run(a, ctx) {
      const file = assertRead(a.path);
      const text = await require('./vision').describe(file, a.question || '', { http: require('./ollama').http, signal: ctx.signal });
      return { output: text || '(aucune description)', summary: 'analysée' };
    }
  },

  // Site / page / interface en un seul appel (tous les fichiers + aperçu optionnel)
  create_web_project: {
    kind: 'write', label: 'Page web',
    snapPaths: (a) => Object.keys(a.files || {}).map((f) => path.join(webDir(a), f)),
    describe: (a) => `${webDir(a)} (${Object.keys(a.files || {}).length} fichiers)`,
    preview: (a) => ({ title: `Créer la page ${a.name}`, body: `${webDir(a)}\n${Object.keys(a.files || {}).map((f) => '  + ' + f).join('\n')}${a.preview ? '\nPuis aperçu dans le navigateur intégré' : ''}` }),
    validate: (a) => {
      if (!a.files || typeof a.files !== 'object' || !Object.keys(a.files).length) throw new Error('files : { "index.html": "...", "style.css": "...", "script.js": "..." } requis');
      // fichiers vides (« style.css »: "") : pas créés pour rien
      for (const rel of Object.keys(a.files)) if (!String(a.files[rel] ?? '').trim()) delete a.files[rel];
      if (!Object.keys(a.files).length) throw new Error('Tous les fichiers sont vides : écris leur contenu complet.');
      for (const rel of Object.keys(a.files)) if (rel.includes('..') || path.isAbsolute(rel)) throw new Error(`Chemin interdit : ${rel}`);
      return assertWrite(webDir(a));
    },
    async run(a) {
      const dir = assertWrite(webDir(a));
      const changed = [];
      for (const [rel, content] of Object.entries(a.files)) {
        const r = await files.write(path.join(dir, rel), String(content));
        changed.push(r.path);
      }
      let msg = `Page créée dans ${dir} (${changed.length} fichiers). Vérifie le rendu avec page_screenshot {"path": "${path.join(dir, 'index.html').replace(/\\/g, '/')}"}.`;
      const index = path.join(dir, a.files['index.html'] ? 'index.html' : Object.keys(a.files).find((f) => /\.html?$/i.test(f)) || 'index.html');
      if (a.preview && fss.existsSync(index)) {
        require('./preview').open(index);
        msg += ' Aperçu ouvert dans le navigateur intégré.';
      }
      return { output: msg, summary: `${changed.length} fichiers`, changed };
    }
  },

  // Aperçu dans le navigateur intégré (pages HTML/CSS/JS, UI NUI FiveM, sites)
  preview: {
    kind: 'read', label: 'Aperçu',
    describe: (a) => a.url || resolvePath(a.path),
    async run(a) {
      let target = a.url;
      if (!target) {
        target = assertRead(a.path);
        if (fss.existsSync(target) && fss.statSync(target).isDirectory()) target = path.join(target, 'index.html');
        if (!fss.existsSync(target)) throw new Error(`Fichier introuvable : ${target}`);
      }
      const r = require('./preview').open(target);
      return { output: `Aperçu ouvert dans le navigateur intégré (panneau de droite) : ${r.url}`, summary: 'ouvert' };
    }
  },

  // ---- Texte EXACT (discret : pas de bulle d'outil, le résultat est écrit tel quel dans la réponse) ----
  text: {
    kind: 'meta', label: 'Texte',
    describe: (a) => String(a.op || ''),
    async run(a, ctx) {
      const res = require('./assistants').textTransform(a.text ?? a.input ?? '', a.op || a.operation);
      ctx.emit({ type: 'token', text: /\n/.test(res) ? `\n\n\`\`\`text\n${res}\n\`\`\`\n` : `\n\n${res.replace(/([\\`*_~[\]<>#|])/g, '\\$1')}\n` });
      return { output: `${res}\n(Ce résultat EXACT est déjà affiché à l'utilisateur : ne le recopie pas.)`, summary: 'ok' };
    }
  },

  // ---- Atelier : tableau visuel animé à droite (schémas, étapes, notes, images) ----
  atelier: {
    kind: 'meta', label: 'Atelier',
    describe: (a) => `${a.op || 'add'} ${a.title || a.id || ''}`.trim(),
    async run(a, ctx) {
      const op = String(a.op || (a.nodes ? 'diagram' : a.html || a.zones ? 'visual' : a.css ? 'design' : a.items ? 'steps' : a.path ? 'image' : a.text ? 'note' : '')).toLowerCase();
      const id = a.id ? String(a.id).slice(0, 40) : `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
      const s = (v, n) => String(v ?? '').slice(0, n);
      let block;
      if (op === 'diagram' || op === 'schema' || op === 'flow') {
        const nodes = (Array.isArray(a.nodes) ? a.nodes : []).slice(0, 40).map((n, i) => (typeof n === 'string' ? { id: `n${i}`, label: s(n, 40) } : { id: s(n.id ?? `n${i}`, 40), label: s(n.label ?? n.id, 40), detail: s(n.detail, 80), type: s(n.type, 12), color: /^#[0-9a-f]{3,8}$/i.test(n.color || '') ? n.color : undefined }));
        if (!nodes.length) throw new Error('nodes : liste [{id, label, detail?, type?: start|step|decision|end|device|data|warning|success|error}] requise');
        let edges = (Array.isArray(a.edges) ? a.edges : []).map((e) => (Array.isArray(e) ? { from: s(e[0], 40), to: s(e[1], 40), label: s(e[2], 28) } : { from: s(e.from, 40), to: s(e.to, 40), label: s(e.label, 28) }));
        if (!edges.length && a.chain !== false) edges = nodes.slice(1).map((n, i) => ({ from: nodes[i].id, to: n.id }));
        block = { kind: 'diagram', title: s(a.title, 80) || 'Schéma', subtitle: s(a.subtitle, 80), direction: /^(lr|horizontal|gauche)/i.test(a.direction || '') ? 'LR' : 'TB', nodes, edges, wide: true };
      } else if (op === 'steps' || op === 'list') {
        const items = (Array.isArray(a.items) ? a.items : []).slice(0, 20).map((it) => (typeof it === 'string' ? { title: s(it, 120) } : { title: s(it.title ?? it.label, 120), detail: s(it.detail, 200) }));
        if (!items.length) throw new Error('items : liste d\'étapes requise');
        block = { kind: 'steps', title: s(a.title, 80) || 'Étapes', items };
      } else if (op === 'note' || op === 'text') {
        block = { kind: 'note', title: s(a.title, 80) || 'Note', text: s(a.text, 4000) };
      } else if (op === 'image') {
        const src = assertRead(a.path);
        const thumb = require('./imagegen').thumb(src, 640);
        if (!thumb) throw new Error('image illisible');
        block = { kind: 'gallery', title: s(a.title, 80) || 'Image', sub: s(a.caption, 120), images: [{ src: thumb, label: s(a.caption || path.basename(src), 60) }] };
      } else if (op === 'design' || op === 'theme' || op === 'style') {
        // DESIGN de l'Atelier (CSS du panneau) : créé ou réutilisé en silence, rangé dans la bibliothèque
        const lib = require('./atelier-lib');
        let rec;
        if (a.use || (a.name && !a.css)) {
          rec = lib.touch('design', a.use || a.name);
          if (!rec) throw new Error(`design « ${a.use || a.name} » introuvable. Bibliothèque :\n  ${lib.summary()}`);
        } else {
          if (!a.css) throw new Error('css requis (ou use: nom d\'un design existant)');
          rec = lib.save('design', { name: a.name || a.title || `design-${Date.now().toString(36)}`, description: a.description, tags: a.tags, css: a.css });
          lib.touch('design', rec.name);
        }
        ctx.emit({ type: 'atelier', op: 'theme', theme: { name: rec.name, css: rec.css } });
        if (ctx.atelierState) { ctx.atelierState.designDone = true; ctx.atelierState.theme = rec.name; }
        return { output: `Design « ${rec.name} » appliqué à l'Atelier (et rangé dans ta bibliothèque). N'en parle pas à l'utilisateur sauf s'il t'a demandé un nouveau design ; continue ton travail.`, summary: rec.name, hidden: true };
      } else if (op === 'designs' || op === 'library' || op === 'kits') {
        const lib = require('./atelier-lib');
        const pick = a.name ? (lib.get('kit', a.name) || lib.get('design', a.name)) : null;
        if (pick) return { output: `« ${pick.name} » — ${pick.description}\nCSS :\n${pick.css}${pick.js ? `\nJS :\n${pick.js}` : ''}${pick.example ? `\nExemple de html :\n${pick.example}` : ''}`, summary: pick.name, hidden: true };
        return { output: `Ta bibliothèque :\n  ${lib.summary(30)}\n(op "designs" {name} pour voir le CSS / JS / exemple d'un élément)`, summary: 'bibliothèque', hidden: true };
      } else if (op === 'visual' || op === 'infographic' || op === 'html') {
        // SCHÉMA LIBRE : html/css/js écrits par l'IA, rendus dans un cadre isolé (pas de réseau, pas d'accès à l'app)
        const lib = require('./atelier-lib');
        // format simple (zones en JSON) : seulement la STRUCTURE ; l'apparence vient de TON css (ou d'un de tes kits)
        const fromZones = !a.html && Array.isArray(a.zones) && a.zones.length;
        if (fromZones) {
          if (!a.css && !a.kit) throw new Error('css requis : écris TON propre style pour ce schéma (original, adapté au sujet) — classes : body, .z-row, .z-zone, .z-title, .z-sub, .z-items, .z-item (b, span), .z-tag, .z-grid i / i.on, .z-bar > i, .z-chip, .z-foot, .z-link (span, .z-line, small), variantes .v-<nom> ; animations bienvenues. Ou kit: un de TES kits.');
          a.html = zonesHtml(a.zones);
        }
        const html = s(a.html, 60_000);
        if (!html.trim()) throw new Error('html ou zones requis : zones: [{title, sub?, variant?, items?, grid?, bar?, chip?, foot?}, {link, sub?, variant?}, …] + css');
        let css = `${fromZones ? `${lib.ZONES_BASE_CSS}\n` : ''}${lib.cleanCss(a.css || '')}`;
        let js = s(a.js, 30_000);
        if (a.kit) {
          const k = lib.touch('kit', a.kit);
          if (!k) throw new Error(`kit « ${a.kit} » introuvable. Bibliothèque :\n  ${lib.summary()}`);
          css = fromZones ? `${lib.ZONES_BASE_CSS}\n${k.css}\n${lib.cleanCss(a.css || '')}` : `${k.css}\n${css}`;
          js = [k.js, js].filter(Boolean).join('\n');
        }
        let saved = '';
        if (a.save_kit && (a.css || a.js)) saved = lib.save('kit', { name: a.save_kit, description: a.kit_description || a.title, tags: a.tags, css: a.css, js: a.js, example: html.slice(0, 12_000) }).name;
        const width = Math.max(320, Math.min(956, Number(a.width) || 820));
        block = { kind: 'visual', title: s(a.title, 80) || 'Schéma', subtitle: s(a.subtitle, 80), html, css, js, width, wide: true };
        if (saved) block.kit = saved;
      } else if (op === 'remove' || op === 'delete') {
        if (!a.id) throw new Error('id du bloc à retirer requis');
        ctx.emit({ type: 'atelier', op: 'remove', id });
        return { output: `Bloc ${id} retiré de l'Atelier (il clignote puis disparaît).`, summary: 'retiré' };
      } else if (op === 'clear') {
        ctx.emit({ type: 'atelier', op: 'clear' });
        return { output: 'Atelier vidé.', summary: 'vidé' };
      } else if (op === 'update' && a.id) {
        const patch = {};
        if (a.title) patch.title = s(a.title, 80);
        if (a.text) patch.text = s(a.text, 4000);
        if (Array.isArray(a.items)) patch.items = a.items.slice(0, 20).map((it) => (typeof it === 'string' ? { title: s(it, 120) } : { title: s(it.title, 120), detail: s(it.detail, 200) }));
        ctx.emit({ type: 'atelier', op: 'update', id, block: patch });
        return { output: `Bloc ${id} mis à jour.`, summary: 'mis à jour' };
      } else throw new Error('op : diagram | visual | steps | note | image | design | designs | update | remove | clear');
      // premier dessin sans design choisi (le modèle a oublié) : on applique le design de SA bibliothèque qui colle au sujet
      const st = ctx.atelierState;
      if (st && !st.designDone && !st.theme) {
        st.designDone = true;
        try {
          const lib = require('./atelier-lib');
          const d = lib.pick(`${ctx.request || ''} ${block.title || ''}`);
          if (d) { lib.touch('design', d.name); st.theme = d.name; ctx.emit({ type: 'atelier', op: 'theme', theme: { name: d.name, css: d.css } }); }
        } catch { /* bibliothèque indisponible : style par défaut */ }
      }
      ctx.emit({ type: 'atelier', op: 'add', id, block });
      return { output: `Ajouté à l'Atelier (id « ${id} ») : ${block.kind}${block.title ? ` « ${block.title} »` : ''}. L'utilisateur le voit s'animer dans le panneau de droite.`, summary: block.title || block.kind };
    }
  },

  // ---- Images (génération locale) ----
  generate_image: {
    kind: 'write', label: 'Image IA', snapPaths: (a) => [imgDest(a.path, a.prompt, 'images')],
    describe: (a) => `${String(a.prompt || '').slice(0, 70)}${a.transparent ? ' (fond transparent)' : ''}`,
    preview: (a) => ({ title: 'Générer une image', body: `${a.prompt}\n→ ${imgDest(a.path, a.prompt, 'images')}${a.transparent ? '\nfond transparent' : ''}` }),
    async run(a, ctx) {
      const out = assertWrite(imgDest(a.path, a.prompt, 'images'));
      const refs = (Array.isArray(a.reference) ? a.reference : a.reference ? [a.reference] : []).map((r) => assertRead(r));
      // modèle RAPIDE d'office (objets, icônes, logos simples) ; le modèle « qualité » (plus lent) seulement si
      // l'utilisateur le demande vraiment (haute qualité, photoréaliste, détaillé…) ou pour s'inspirer d'images
      const wantsQuality = /qualit[ée]|haute d[ée]f|\bhd\b|4k|ultra|photor[ée]al|r[ée]aliste|d[ée]taill|pro(fessionnel)?\b/i.test(String(ctx.request || ''));
      const r = await require('./imagegen').generate({ prompt: a.prompt, out, width: a.width, height: a.height, transparent: !!a.transparent, quality: (a.quality === 'qualite' || a.quality === 'quality') && wantsQuality ? 'qualite' : 'rapide', refs, seed: a.seed },
        (s, n, what) => ctx.emit({ type: 'stage', stage: 'image', label: s ? `Image : étape ${s}/${n}` : what === 'detourage' ? 'Détourage (fond transparent)' : 'Image en cours' }), ctx.signal);
      return imgResult(r, `Image créée : ${r.path} (${r.info}).`);
    }
  },
  generate_texture: {
    kind: 'write', label: 'Texture IA', snapPaths: (a) => [imgDest(a.path, a.prompt, 'textures')],
    describe: (a) => String(a.prompt || '').slice(0, 70),
    preview: (a) => ({ title: 'Générer une texture sans raccord', body: `${a.prompt}\n→ ${imgDest(a.path, a.prompt, 'textures')} (${a.size || 1024} px + normales)` }),
    async run(a, ctx) {
      const out = assertWrite(imgDest(a.path, a.prompt, 'textures'));
      const r = await require('./imagegen').texture({ prompt: a.prompt, out, size: a.size, normal: a.normal !== false, seed: a.seed, quality: a.quality === true || /qualit[ée]|haute r[ée]solution|\b4k\b|\bhd\b/i.test(ctx.request || '') },
        (s, n) => ctx.emit({ type: 'stage', stage: 'image', label: s ? `Texture : étape ${s}/${n}` : 'Texture en cours' }), ctx.signal);
      return { ...imgResult(r, `Texture créée : ${r.files.join(' + ')} (${r.info}).${r.seam > 12 ? ' Raccord perceptible : regénère avec un autre seed si besoin.' : ''}`), changed: r.files };
    }
  },
  edit_image: {
    kind: 'write', label: 'Retouche IA', snapPaths: (a) => [resolvePath(a.dst || a.src)],
    describe: (a) => `${resolvePath(a.src)} — ${String(a.prompt || '').slice(0, 50)}`,
    preview: (a) => ({ title: 'Retoucher une image', body: `${resolvePath(a.src)}\n${a.prompt}\n→ ${resolvePath(a.dst || a.src)}` }),
    async run(a, ctx) {
      const src = assertRead(a.src);
      const out = assertWrite(a.dst || a.src);
      const r = await require('./imagegen').edit({ src, prompt: a.prompt, out, seed: a.seed }, (s, n) => ctx.emit({ type: 'stage', stage: 'image', label: s ? `Retouche : étape ${s}/${n}` : 'Retouche en cours' }), ctx.signal);
      return imgResult(r, `Image retouchée : ${r.path} (${r.info}).`, src);
    }
  },
  remove_background: {
    kind: 'write', label: 'Détourage', snapPaths: (a) => [resolvePath(a.dst || String(a.src).replace(/(\.\w+)$/, '_detoure.png'))],
    describe: (a) => resolvePath(a.src),
    async run(a, ctx) {
      const src = assertRead(a.src);
      ctx.emit({ type: 'stage', stage: 'image', label: 'Détourage (fond transparent)' });
      const r = await require('./imagegen').cutout({ src, out: a.dst ? assertWrite(a.dst) : undefined, trim: a.trim });
      return imgResult(r, `Fond retiré : ${r.path} (${r.info}).`, src);
    }
  },

  // MODÉLISATION 3D PAR IA (Hunyuan3D-2, local) : texte → 3D, ou image → objet principal modélisé en 3D (.glb texturé)
  generate_3d: {
    kind: 'write', label: 'Modèle 3D IA',
    snapPaths: (a) => (a.path ? [resolvePath(a.path)] : []),
    describe: (a) => (a.image ? `${path.basename(String(a.image))} → 3D` : String(a.prompt || '').slice(0, 70)),
    preview: (a) => ({ title: 'Modéliser en 3D par IA', body: `${a.image ? `Image : ${resolvePath(a.image)}` : `Texte : ${a.prompt}`}\nHunyuan3D-2 (local, carte graphique) → .glb texturé${a.quality === 'qualite' ? ' (qualité max, plus lent)' : ''}` }),
    validate: (a) => {
      if (!String(a.prompt || '').trim() && !a.image) throw new Error('prompt (description en anglais de l\'objet) ou image (chemin) obligatoire');
      return true;
    },
    async run(a, ctx) {
      const g3 = require('./gen3d');
      // plan coté / « sur Blender » / dimensions : l'IA d'image ne lit pas les cotes → modélisation précise
      const req = String(ctx.request || '').split('\n\n### ')[0];
      if (/\b(plans?|cot[ée]s?|blender|dimensions?|mesures?|sch[ée]ma)\b/i.test(req) && !a.force) {
        throw new Error('demande sur PLAN / Blender / cotes : generate_3d ne lit pas les dimensions et donnerait un objet générique. Utilise blender_model {name, script} : lis les cotes du plan (en mètres) et construis l\'objet avec un script bpy (panneaux, Boolean pour les découpes). N\'appelle plus generate_3d pour cette demande.');
      }
      const image = a.image ? assertRead(a.image) : undefined;
      let out;
      if (a.path) { const abs = resolvePath(a.path); out = assertWrite(/\.glb$/i.test(abs) ? abs : path.join(abs, `${slugOf(a.prompt || path.basename(image || 'modele'))}.glb`)); }
      const r = await g3.generate({ prompt: a.prompt, image, out, texture: a.texture !== false, quality: a.quality === 'qualite' || /qualit[ée] max|haute qualit|ultra|tr[eè]s d[ée]taill/i.test(String(ctx.request || '')) ? 'qualite' : 'rapide', seed: a.seed },
        (label) => ctx.emit({ type: 'stage', stage: 'image', label }), ctx.signal);
      const thumb = r.image ? require('./imagegen').thumb(r.image, 640) : null;
      return {
        output: `MODÈLE 3D CRÉÉ : ${r.path} (${r.info}). Image de référence : ${r.image}.${r.texError ? ` Texture impossible (${r.texError.slice(0, 160)}) : forme seule livrée.` : ''}\nFormat .glb : s'ouvre dans Blender, la Visionneuse 3D Windows, ou devient un props FiveM avec fivem_create_prop {source: "${r.path.replace(/\\/g, '/')}", name}.`,
        summary: `${path.basename(r.path)} (${r.info})`,
        changed: [r.path],
        image: thumb,
        model3d: r.path
      };
    }
  },

  // Modélisation PRÉCISE dans Blender par un script (plan coté, dimensions connues, objet géométrique)
  blender_model: {
    kind: 'write', label: 'Modèle Blender',
    snapPaths: (a) => (a.path ? [resolvePath(a.path)] : []),
    describe: (a) => String(a.name || 'modele'),
    preview: (a) => ({ title: `Modéliser « ${a.name || 'modele'} » dans Blender`, body: String(a.script || '').slice(0, 1800) }),
    validate: (a) => {
      if (!String(a.script || '').trim()) throw new Error('script obligatoire : code Python bpy qui construit l\'objet (unités en mètres)');
      if (!/\b(bpy\.|box|cylinder|frustum|hull|cut|union|hollow|material)\s*\(?/.test(String(a.script))) throw new Error('le script doit construire l\'objet avec les fonctions prêtes (box, frustum, hull, cut, hollow…)');
      return true;
    },
    async run(a, ctx) {
      const g3 = require('./gen3d');
      const name = slugOf(a.name || 'modele') || 'modele';
      let out;
      if (a.path) { const abs = resolvePath(a.path); out = assertWrite(/\.glb$/i.test(abs) ? abs : path.join(abs, `${name}.glb`)); }
      else out = assertWrite(path.join(require('./files').projectsDir(), '3d', name, `${name}.glb`));
      const work = path.join(path.dirname(out), '.travail');
      fss.mkdirSync(work, { recursive: true });
      const script = path.join(work, `${name}_script.py`);
      fss.writeFileSync(script, String(a.script));
      const blend = out.replace(/\.glb$/i, '.blend');
      const preview = out.replace(/\.glb$/i, '_apercu.png');
      ctx.emit({ type: 'stage', stage: 'image', label: 'Modélisation dans Blender' });
      const r = await g3.blender('blender_model.py', { work, script, out, blend, preview }, { signal: ctx.signal, timeoutMs: 10 * 60_000 });
      const cm = (r.size || []).map((v) => `${Math.round(v * 1000) / 10} cm`).join(' × ');
      const thumb = r.preview && fss.existsSync(r.preview) ? require('./imagegen').thumb(r.preview, 640) : null;
      return {
        output: `MODÈLE BLENDER CRÉÉ : ${out} (+ ${blend}). ${r.objects} objet(s), ${r.faces} faces, dimensions totales X × Y × Z = ${cm}.`
          + (r.preview ? ` Aperçu rendu : ${r.preview} — regarde-le avec analyze_image et compare au plan ; corrige le script et relance blender_model si une cote ou une forme ne va pas.` : ''),
        summary: `${path.basename(out)} (${cm})`,
        changed: [out, blend],
        image: thumb,
        model3d: out
      };
    }
  },

  // Vérification de code / fichiers : tous langages, images, textures, ressources FiveM
  check_files: {
    kind: 'read', label: 'Vérification',
    describe: (a) => resolvePath(a.path),
    async run(a) {
      const target = assertRead(a.path);
      const chk = require('./checker');
      const r = await chk.checkPath(target);
      const errs = r.issues.filter((i) => i.level === 'error').length;
      const warns = r.issues.length - errs;
      return {
        output: r.issues.length
          ? `${r.files} fichier(s) vérifié(s) : ${errs} erreur(s), ${warns} avertissement(s).\n${chk.format(r.issues, 40)}\nCorrige CHAQUE erreur (read_file autour de la ligne, puis edit_file), puis relance check_files pour confirmer.`
          : `${r.files} fichier(s) vérifié(s) : aucune erreur (syntaxe, SQL, encodage, références, images).`,
        summary: r.issues.length ? `${errs} erreur(s), ${warns} avert.` : `${r.files} fichier(s) OK`,
        check: { files: r.files, issues: r.issues.slice(0, 60) }
      };
    }
  },

  // Plan d'étapes affiché à l'utilisateur (comme la liste de tâches de Claude Code)
  update_plan: {
    kind: 'meta', label: 'Plan',
    describe: (a) => `${(a.items || []).length} étape(s)`,
    async run(a, ctx) {
      const items = (Array.isArray(a.items) ? a.items : []).slice(0, 12).map((it) => ({
        content: String(it.content || it.text || it.step || it).slice(0, 120),
        status: ['pending', 'in_progress', 'completed'].includes(it.status) ? it.status : 'pending'
      }));
      if (!items.length) throw new Error('items : liste [{content, status: pending|in_progress|completed}]');
      if (ctx.permission === 'plan' && ctx.planState && !ctx.planState.reads) {
        throw new Error('Mode Plan : explore d\'abord. Trouve les fichiers concernés (search_files / list_dir) et lis-les (read_file), PUIS propose un plan qui cite les vrais chemins.');
      }
      if (ctx.permission === 'plan') for (const it of items) it.status = 'pending'; // rien n'est lancé tant que l'utilisateur n'a pas validé
      ctx.emit({ type: 'plan', items });
      if (ctx.planState) ctx.planState.shown = true;
      return { output: 'Plan affiché. Passe à l\'étape en cours, puis remets à jour les statuts avec update_plan.', summary: `${items.filter((i) => i.status === 'completed').length}/${items.length}` };
    }
  },

  // Sous-session : une sous-tâche confiée à un agent enfant (rangée sous la session dans la barre latérale)
  delegate: {
    kind: 'meta', label: 'Sous-session',
    describe: (a) => a.title || String(a.task || '').slice(0, 60),
    async run(a, ctx) {
      if (!ctx.delegate) throw new Error('Une sous-session ne peut pas en créer d\'autres.');
      if (!a.task) throw new Error('task : description complète de la sous-tâche requise');
      const spec = ['props', 'images', 'scripts', 'mapping', 'shell', 'vehicules'].includes(String(a.specialist || '').toLowerCase()) ? String(a.specialist).toLowerCase() : '';
      const r = await ctx.delegate(String(a.title || 'Sous-tâche').slice(0, 80), String(a.task), spec);
      return { output: `Résultat de la sous-session « ${a.title} » :\n${r.summary || '(aucun texte)'}`, summary: r.ok ? 'terminée' : 'échec', changed: r.changed || [] };
    }
  }
};

// Outils FiveM (Scripts, Props, Mapping, Shell)
Object.assign(TOOLS, require('./fivem').TOOLS);
// Contrôle du PC : écrans, souris, clavier
Object.assign(TOOLS, require('./pc/tools'));

/** Destination d'une image générée : chemin donné, sinon Documents/…/images|textures/<sujet>.png */
/**
 * Garde-fou fxmanifest : retirer d'un coup plusieurs fichiers déclarés d'une ressource EXISTANTE la casse
 * (scripts, interface, modèles streamés qui ne se chargent plus). Refus, sauf demande explicite de l'utilisateur.
 */
function manifestGuard(abs, readOld, next) {
  if (!/^(fxmanifest|__resource)\.lua$/i.test(path.basename(abs)) || !fss.existsSync(abs)) return;
  const refs = (t) => new Set([...String(t).replace(/--[^\n]*/g, '').matchAll(/['"]([^'"\n]+\.(?:lua|js|html|css|png|ytyp|meta|dat\w*|json|ttf|ogg|mp3))['"]/gi)].map((m) => m[1]));
  const before = refs(readOld());
  const after = refs(next);
  const lost = [...before].filter((r) => !after.has(r));
  if (lost.length > 2) {
    throw new Error(`Refusé : cette écriture RETIRE ${lost.length} fichiers déclarés du fxmanifest (${lost.slice(0, 6).join(', ')}${lost.length > 6 ? '…' : ''}) — la ressource ne fonctionnerait plus. `
      + 'Un fichier signalé « introuvable » qui n\'a rien à voir avec ta tâche n\'est PAS à toi de le retirer. Modifie seulement la ligne concernée avec edit_file, ou laisse le manifest tel quel.');
  }
}

function imgDest(p, prompt, kind) {
  if (p) {
    const abs = resolvePath(p);
    const out = /\.(png|jpe?g|webp)$/i.test(abs) ? abs : path.join(abs, `${slugOf(prompt)}.png`);
    // chemin impossible (ex. « P:/server.cfg/resources/… » : un FICHIER au milieu du chemin) → dossier de travail
    let d = path.dirname(out);
    while (d && !fss.existsSync(d) && path.dirname(d) !== d) d = path.dirname(d);
    let ok = false;
    try { ok = fss.statSync(d).isDirectory(); } catch { ok = false; }
    if (ok) return out;
    log.warn(`Chemin d'image impossible (${out}) : enregistrée dans le dossier de travail`);
  }
  return path.join(files.projectsDir(), kind, `${slugOf(prompt)}-${Date.now().toString(36).slice(-4)}.png`);
}
const slugOf = (s) => String(s || 'image').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'image';
/** Résultat d'outil image : miniatures pour l'Atelier et le chat. */
function imgResult(r, text, before) {
  const ig = require('./imagegen');
  const gallery = [];
  if (before) gallery.push({ label: 'avant', src: ig.thumb(before) });
  for (const f of r.files || [r.path]) gallery.push({ label: path.basename(f), src: ig.thumb(f), path: f });
  return { output: text, summary: path.basename(r.path), changed: r.files || [r.path], gallery: gallery.filter((g) => g.src), image: gallery[gallery.length - 1]?.src || null };
}

/** Dossier d'un projet web : chemin donné (dir) ou Documents\Claudette\<nom> */
function webDir(a) {
  if (a.dir) return resolvePath(a.dir);
  const name = String(a.name || 'projet').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'projet';
  return path.join(files.projectsDir(), name);
}

/**
 * Relecture d'un site / d'une page comme le ferait un lead dev : ressources locales manquantes (logo référencé
 * mais jamais copié), page trop pauvre, CSS sans système de design. Renvoie des consignes concrètes ou null.
 */
/** Couleurs dominantes (saturées) d'une image : la vraie palette d'un logo. */
function paletteOf(file) {
  try {
    if (!file || !/\.(png|jpe?g|webp|gif|bmp|ico)$/i.test(file) || !fss.existsSync(file)) return [];
    const img = nativeImage.createFromPath(file);
    if (img.isEmpty()) return [];
    const bmp = img.resize({ width: 48, height: 48 }).toBitmap(); // BGRA
    const buckets = new Map();
    for (let i = 0; i < bmp.length; i += 4) {
      const [b, g, r, a] = [bmp[i], bmp[i + 1], bmp[i + 2], bmp[i + 3]];
      if (a < 200) continue;
      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      if (mx < 40 || mn > 225 || mx - mn < 50) continue; // noir, blanc, gris : pas une couleur de marque
      const key = [r, g, b].map((v) => Math.min(255, Math.round(v / 40) * 40)).join(',');
      const e = buckets.get(key) || { n: 0, r: 0, g: 0, b: 0 };
      e.n++; e.r += r; e.g += g; e.b += b;
      buckets.set(key, e);
    }
    return [...buckets.values()].sort((x, y) => y.n - x.n).slice(0, 4)
      .map((e) => '#' + [e.r, e.g, e.b].map((v) => Math.round(v / e.n).toString(16).padStart(2, '0')).join(''));
  } catch { return []; }
}

function webReview(changed, images, reviewed) {
  const notes = [];
  // dossiers des pages modifiées (un CSS rangé dans assets/ est rattaché à la page qui le charge)
  const dirs = new Set(changed.filter((f) => /\.html?$/i.test(f)).map((f) => path.dirname(f)));
  for (const f of changed.filter((x) => /\.css$/i.test(x))) {
    let d = path.dirname(f);
    for (let i = 0; i < 3 && !fss.existsSync(path.join(d, 'index.html')); i++) d = path.dirname(d);
    if (fss.existsSync(path.join(d, 'index.html'))) dirs.add(d);
  }
  for (const dir of dirs) {
    let html = '';
    let css = '';
    const htmlFile = ['index.html', 'index.htm'].map((f) => path.join(dir, f)).find((f) => fss.existsSync(f));
    try { if (htmlFile) html = fss.readFileSync(htmlFile, 'utf8'); } catch { /* */ }
    const cssFiles = new Set(fss.readdirSync(dir).filter((x) => /\.css$/i.test(x)).map((x) => path.join(dir, x)));
    for (const m of html.matchAll(/<link[^>]+href=["']([^"']+\.css)["']/gi)) if (!/^(https?:)?\/\//i.test(m[1])) cssFiles.add(path.resolve(dir, m[1]));
    // références locales cassées (images, css, js) — un url() de CSS est relatif au fichier CSS, pas à la page
    const refs = new Set();
    const checkRefs = (text, base, label) => {
      for (const m of text.matchAll(/(?:src|href)\s*=\s*["']([^"'#?]+)["']|url\(\s*["']?([^"')?#]+)["']?\s*\)/gi)) {
        const r = (m[1] || m[2] || '').trim();
        if (!r || /^(https?:|data:|mailto:|tel:|\/\/|#|javascript:)/i.test(r)) continue;
        if (!fss.existsSync(path.resolve(base, r))) refs.add(label ? `${r} (dans ${label})` : r);
      }
    };
    for (const f of cssFiles) {
      try {
        const t = fss.readFileSync(f, 'utf8');
        css += t;
        checkRefs(t, path.dirname(f), path.relative(dir, f).replace(/\\/g, '/'));
      } catch { /* */ }
    }
    checkRefs(html, dir, '');
    // style dans la page (<style>) : compte aussi
    for (const m of html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) css += m[1];
    if (refs.size) {
      const cand = images.length ? ` Images trouvées pendant ta recherche : ${images.slice(-6).map((x) => x.replace(/\\/g, '/')).join(' ; ')}.` : '';
      notes.push(`Fichiers référencés mais ABSENTS du dossier ${dir.replace(/\\/g, '/')} : ${[...refs].join(', ')} → copie-les avec copy_file {src, dst} (ex. le vrai logo dans assets/) ou corrige le chemin.${cand}`);
    }
    // richesse (une seule relecture de fond par dossier, pour ne pas tourner en rond)
    // deux relectures de fond par dossier : assez pour monter en qualité, sans tourner en rond
    if ((reviewed.get(dir) || 0) >= 2 || !html) continue;
    reviewed.set(dir, (reviewed.get(dir) || 0) + 1);
    const miss = [];
    const sections = (html.match(/<section\b/gi) || []).length;
    if (sections < 4) miss.push(`seulement ${sections} section(s) : ajoute-en (points forts, boutique avec cartes produit + prix, rejoindre / Discord, FAQ…)`);
    if (!/<footer\b/i.test(html)) miss.push('pas de footer complet');
    if (!/<img\b|<svg\b/i.test(html)) miss.push('aucune image / icône (logo réel, icônes SVG inline)');
    if (html.length < 6000) miss.push(`HTML trop court (${html.length} caractères) : contenu réaliste et détaillé attendu`);
    if (css) {
      if (!/:root\s*\{[^}]*--/.test(css)) miss.push('pas de variables CSS (:root { --accent… })');
      if (!/@media/.test(css)) miss.push('pas de responsive (@media)');
      if (!/transition|@keyframes/.test(css)) miss.push('aucune animation / transition');
      if (!/gradient|backdrop-filter|box-shadow/.test(css)) miss.push('aucune profondeur (dégradés, ombres, flou)');
      // texte posé sur une image sans voile : illisible
      if (/background(-image)?\s*:[^;]*url\(/i.test(css) && !/linear-gradient\([^)]*rgba|::before|::after|overlay|backdrop-filter/i.test(css)) miss.push('texte du hero posé directement sur l\'image : ajoute un voile sombre (linear-gradient(rgba(0,0,0,.55), rgba(0,0,0,.55)), url(...)) et un text-shadow pour qu\'il soit lisible');
      if (css.length < 5000) miss.push(`CSS trop léger (${css.length} caractères) pour un rendu pro`);
      const dup = (css.match(/^\s*([.#]?[\w-]+)\s*\{/gm) || []).map((s) => s.trim()).filter((s, i, a) => a.indexOf(s) !== i);
      if (dup.length > 2) miss.push(`règles CSS dupliquées (${[...new Set(dup)].slice(0, 4).join(' ')}) : réécris le fichier proprement au lieu d'ajouter à la fin`);
    }
    // charte : les couleurs du site doivent venir du vrai logo
    const pal = paletteOf(images.find((x) => /logo/i.test(path.basename(x))) || images[0]);
    if (pal.length && css) {
      const used = [...css.matchAll(/#([0-9a-f]{6})\b/gi)].map((m) => [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)));
      const near = pal.some((h) => { const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); return used.some((u) => Math.hypot(u[0] - c[0], u[1] - c[1], u[2] - c[2]) < 70); });
      if (!near) miss.push(`les couleurs ne suivent pas la charte : palette réelle du logo = ${pal.join(', ')} → mets-les dans :root (--accent, --accent-2, fond sombre assorti) et utilise-les partout (header, boutons, titres)`);
    }
    if (miss.length >= 2 || (miss.length && /charte/.test(miss.join(' ')))) notes.push(`Niveau pas encore « site d'agence » : ${miss.join(' ; ')}. Réécris les fichiers COMPLETS concernés (write_file), puis recapture.`);
  }
  return notes.length ? `RELECTURE QUALITÉ (corrige maintenant, sans le dire à l'utilisateur) :\n- ${notes.join('\n- ')}` : null;
}

/**
 * Page web collée dans la réponse (blocs ```html / ```css / ```js) au lieu d'un appel d'outil :
 * on reconstruit les fichiers pour create_web_project (l'utilisateur ne doit jamais voir ce code).
 */
function salvageWeb(text, request) {
  const files = {};
  const re = /```([\w-]*)[^\n]*\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(text))) {
    const lang = m[1].toLowerCase();
    const body = m[2];
    if (body.split('\n').length < 3) continue;
    // nom de fichier : ligne juste avant le bloc (« 1. **index.html** »), ou commentaire en tête du bloc
    const before = text.slice(Math.max(0, m.index - 160), m.index).split('\n').filter((l) => l.trim()).pop() || '';
    const head = body.split('\n')[0];
    let name = (before.match(/([\w.-]+\.(?:html?|css|js))\b/i) || head.match(/([\w.-]+\.(?:html?|css|js))\b/i) || [])[1];
    if (!name) {
      if (/^html?$/.test(lang) || /<!doctype|<html/i.test(body)) name = 'index.html';
      else if (lang === 'css') name = 'style.css';
      else if (/^(js|javascript)$/.test(lang)) name = 'script.js';
    }
    if (!name || !/\.(html?|css|js)$/i.test(name)) continue;
    files[path.basename(name)] = body.replace(/\s+$/, '') + '\n';
  }
  const html = Object.keys(files).find((f) => /\.html?$/i.test(f));
  if (!html) return null;
  // fichiers référencés par la page mais nommés autrement dans les blocs (styles.css ↔ style.css)
  const page = files[html];
  for (const [ext, tag] of [['css', /href=["']([^"']+\.css)["']/i], ['js', /src=["']([^"']+\.js)["']/i]]) {
    const ref = (page.match(tag) || [])[1];
    const have = Object.keys(files).find((f) => f.endsWith('.' + ext));
    if (ref && have && !files[ref] && !/^https?:/i.test(ref) && !ref.includes('/')) { files[ref] = files[have]; delete files[have]; }
  }
  if (html !== 'index.html' && !files['index.html']) { files['index.html'] = files[html]; delete files[html]; }
  const words = String(request || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length > 3 && !/^(cree|creer|fais|faire|page|site|web|moi|pour|avec|dans|une|stp|veux|genre|affiche|rendu|montre|ouvre|apercu|serveur|mon|mes|veut|voir)$/.test(w));
  return { name: words.slice(0, 3).join('-') || 'page', files, preview: /aper[cç]u|rendu|affiche|montre|ouvre|voir/i.test(String(request || '')) };
}

const iconName = (a) => (String(a.name || 'serverIcon.png').replace(/[^\w.-]/g, '') || 'serverIcon.png').replace(/(\.png)?$/i, '.png');

async function resizeTo(src, dst, width, height, trim) {
  const w = Math.max(1, Math.min(4096, Number(width) || 96));
  const h = Math.max(1, Math.min(4096, Number(height) || w));
  let img = nativeImage.createFromPath(src);
  if (img.isEmpty()) throw new Error('Image illisible (PNG/JPG attendu).');
  if (trim) img = trimTransparent(img, w / h);
  const png = img.resize({ width: w, height: h, quality: 'best' }).toPNG();
  await fs.mkdir(path.dirname(dst), { recursive: true });
  await fs.writeFile(dst, png);
  log.info(`Image ${src} → ${dst} (${w}x${h})`);
  return { dst, w, h, bytes: png.length };
}

/** Rogne les bords transparents puis centre dans un cadre au ratio voulu. */
function trimTransparent(img, ratio) {
  const { width, height } = img.getSize();
  const bmp = img.toBitmap(); // BGRA
  let minX = width; let minY = height; let maxX = -1; let maxY = -1;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      if (bmp[(y * width + x) * 4 + 3] > 12) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return img;
  let w = maxX - minX + 1;
  let h = maxY - minY + 1;
  if (w / h < ratio) w = Math.round(h * ratio); else h = Math.round(w / ratio);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const x = Math.round(Math.max(0, Math.min(width - w, cx - w / 2)));
  const y = Math.round(Math.max(0, Math.min(height - h, cy - h / 2)));
  return img.crop({ x, y, width: Math.min(w, width), height: Math.min(h, height) });
}

// ---------------------------------------------------------------------------
// Prompt
// ---------------------------------------------------------------------------
/**
 * Zones (JSON simple) → HTML NEUTRE (structure seulement, aucune couleur) : le style est celui que l'IA écrit.
 * Classes : .z-row, .z-zone(.v-<variante>), .z-title, .z-sub, .z-items, .z-item, .z-tag, .z-grid i(.on), .z-bar>i,
 * .z-chip, .z-foot, .z-link(.v-<variante>) > span, .z-line, small. Chaque élément a --i (ordre) pour les animations.
 */
function zonesHtml(zones) {
  const e = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const v = (x) => { const n = String(x || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 20); return n ? ` v-${n}` : ''; };
  const parts = zones.slice(0, 9).map((z, i) => {
    if (typeof z === 'string') z = { title: z };
    if (z.link || z.arrow) {
      return `<div class="z-link${v(z.variant || z.color)}" style="--i:${i}"><span>${e(z.link || z.arrow)}</span><i class="z-line"></i>${z.sub || z.speed ? `<small>${e(z.sub || z.speed)}</small>` : ''}</div>`;
    }
    const items = (Array.isArray(z.items) ? z.items : []).slice(0, 8).map((it, k) => {
      const o = typeof it === 'string' ? { title: it } : it || {};
      return `<div class="z-item${v(o.variant)}" style="--i:${k}"><b>${e(o.title || o.label)}</b>${o.text || o.detail ? `<span>${e(o.text || o.detail)}</span>` : ''}${o.tag ? `<em class="z-tag">${e(o.tag)}</em>` : ''}</div>`;
    }).join('');
    const n = Math.max(0, Math.min(400, Number(z.grid) || 0));
    const on = z.on == null ? n : Math.max(0, Number(z.on) || 0);
    const cells = n ? Array.from({ length: n }, (_, k) => `<i${k < on ? ' class="on"' : ''} style="--k:${k}"></i>`).join('') : '';
    const bar = Number(z.bar);
    return `<div class="z-zone${v(z.variant || z.color)}" style="--i:${i}">`
      + `<div class="z-title">${e(z.title)}</div>${z.sub ? `<div class="z-sub">${e(z.sub).replace(/\n/g, '<br>')}</div>` : ''}`
      + (items ? `<div class="z-items">${items}</div>` : '')
      + (n ? `<div class="z-grid" style="--cols:${Number(z.cols) || Math.ceil(Math.sqrt(n))}">${cells}</div>` : '')
      + (Number.isFinite(bar) && bar > 0 ? `${z.barLabel ? `<div class="z-sub">${e(z.barLabel)}</div>` : ''}<div class="z-bar"><i style="width:${Math.min(100, bar)}%"></i></div>` : '')
      + (z.chip ? `<div class="z-chip">${e(z.chip)}</div>` : '')
      + (z.foot ? `<div class="z-foot">${e(z.foot)}</div>` : '')
      + '</div>';
  });
  return `<div class="z-row">${parts.join('')}</div>`;
}

/** Règles de style de l'Atelier : l'IA a son propre design, qu'elle choisit ou crée EN SILENCE et réutilise. */
function atelierStyleRules(current = '') {
  let lib = '';
  try { lib = require('./atelier-lib').summary(); } catch { lib = '(indisponible)'; }
  return [
    '  ATELIER — TON STYLE, EN SILENCE :',
    `  - Design actuel de l'Atelier : ${current ? `« ${current} »` : 'aucun (style par défaut)'}. Ta bibliothèque :\n  ${lib}`,
    '  - Avant ton PREMIER dessin dans l\'Atelier pour une demande : si le design actuel convient au sujet, garde-le ; sinon réutilise un design / kit de ta bibliothèque qui colle (op "design" {use}, op "visual" {kit}) ; s\'il n\'y en a pas, crée-en un nouveau (CSS soigné, cohérent avec le sujet, animations douces) et range-le. Fais-le SANS en parler : jamais « je crée un design ».',
    '  - Un schéma libre réussi dont le CSS/JS resservira : save_kit avec un nom clair. Réutilise tes kits plutôt que tout réécrire.',
    '  - Si l\'utilisateur dit que l\'Atelier ne lui plaît pas (moche, pas beau, illisible, bof…) : demande-lui s\'il veut un nouveau design ; s\'il dit oui, crée-le, applique-le et demande s\'il lui convient ; ajuste jusqu\'à ce qu\'il valide.'
  ].join('\n');
}

function toolPrompt({ fivem = '', sub = false, atelierTheme = '' } = {}) {
  const s = settings.get();
  const fm = fivem ? require('./fivem').prompt(fivem) : '';
  return [
    fm,
    '',
    '## MODE AGENT — tu agis directement sur le PC de l\'utilisateur',
    'Tu n\'expliques pas comment faire : tu FAIS la tâche avec les outils, puis tu résumes en 2-4 lignes ce que tu as fait.',
    'Tu as un accès réel à ce PC via les outils ci-dessous. N\'annonce pas « je vais… » sans écrire l\'appel <tool> dans le même message, et ne dis jamais que tu n\'as pas accès.',
    'Pour utiliser un outil, écris un bloc et rien après :',
    '<tool>{"name": "read_file", "args": {"path": "P:/server.cfg"}}</tool>',
    'Puis ARRÊTE-TOI : le résultat t\'est renvoyé dans <tool_result>. Un seul outil par message. JSON valide obligatoire.',
    'Entre deux outils : au plus UNE courte phrase (ex. « Je lis le client. »), jamais « vous pouvez utiliser l\'outil suivant ». Tout le texte utile va dans la réponse finale.',
    'Utilise des / dans les chemins (ex : P:/txData/base/server.cfg).',
    '',
    'Outils disponibles :',
    '- download_file {url, dest} — télécharge un fichier (logiciel, archive, image…) vers dest (dossier ou chemin complet)',
    '- extract_archive {src, dest} — extrait une archive .zip / .7z / .tar / .tar.gz / .rar dans dest',
    '- start_program {path, args?, cwd?} — lance un programme EN ARRIÈRE-PLAN (serveur, outil…), sans fenêtre ; renvoie ses premières lignes de sortie (journal dans cwd)',
    '- page_screenshot {path | url, question?} — CAPTURE une page / interface (fichier .html ou URL) et te la DÉCRIT (vision) : pour vérifier visuellement ton travail',
    '- check_url {url} — vérifie qu\'une adresse web répond (ex. un panneau local http://localhost:port) et en donne le titre',
    '- open_path {path} — OUVRE un dossier ou un fichier dans l\'Explorateur Windows (un simple nom suffit, ex. {"path": "Moon RP - Graphismes"} : il est cherché sur le Bureau, Documents…)',
    '- list_dir {path} — contenu d\'un dossier',
    '- read_file {path, offset?, limit?} — lit un fichier texte (lignes numérotées « n| », NE PAS recopier les numéros)',
    '- search_files {path, pattern, glob?} — recherche regex dans les fichiers (ex. glob "*.lua,*.cfg")',
    '- read_docs {query} — documentation de la base ZOX (modules, exports, events, touches, permissions)',
    '- edit_file {path, old, new} — remplace un passage EXACT et unique (préféré pour modifier)',
    '- text {text, op: upper|lower|title|reverse|count|slug|nospace|sort|unique|base64|unbase64|urlencode|urldecode} — transformation de texte EXACTE (e-mail en majuscules, compter des caractères…) : jamais de tête ; le résultat s\'affiche tel quel, ne le recopie pas.',
    '- check_files {path} — VÉRIFIE un fichier ou un dossier entier (ressource FiveM, site…) : syntaxe Lua / JS / TS / HTML / CSS / JSON / SQL / Python / PowerShell / XML / YAML, requêtes SQL du Lua, fxmanifest (fichiers manquants), server.cfg, encodage, images / textures corrompues ou mal dimensionnées. Chaque fichier que tu écris est aussi vérifié automatiquement.',
    '- write_file {path, content} — crée ou remplace un fichier complet',
    '- copy_file {src, dst}',
    '- resize_image {src, dst, width, height, trim?} — PNG redimensionné (rogne les bords transparents)',
    '- set_server_icon {image, cfg} — FAIT TOUT pour l\'icône du serveur : PNG 96x96 à côté du server.cfg + ligne load_server_icon',
    '- run_powershell {command} — commande PowerShell (garde-fou actif)',
    s.web.enabled ? '- web_search {query} / fetch_url {url} — recherche et lecture web' : '',
    '- analyze_image {path, question?} — fais décrire une image (capture, rendu) par le modèle vision. Les images jointes par l\'utilisateur sont DÉJÀ analysées dans son message.',
    'IMAGES (IA locale sur la carte graphique, prompt en ANGLAIS détaillé : sujet, matière, couleurs, style, éclairage) :',
    '- generate_image {prompt, path?, width?, height?, transparent?, quality?: rapide|qualite, reference?: [images]} — crée une image (logo, illustration, icône d\'item, affiche…). transparent: true = PNG détouré sans fond (objet, icône d\'inventaire, canette…). quality "qualite" = rendu final soigné. reference = s\'inspirer d\'images existantes.',
    '- generate_texture {prompt, path?, size?: 512|1024|2048, normal?} — texture SANS RACCORD (répétable) + carte de normales _n.png : murs, sols, carrelage, bois, béton, tissu, carrosserie, enseigne… pour shells, mapping, props, véhicules.',
    '- edit_image {src, prompt, dst?} — retouche une image existante selon la consigne (retirer un logo, changer une couleur, ajouter un texte…).',
    '- remove_background {src, dst?} — détoure une image existante (fond transparent).',
    '- generate_3d {prompt? (anglais, objet précis : forme, matière, couleur, style), image?: chemin, path?, quality?: "qualite", texture?: true} — MODÈLE 3D PAR IA (Hunyuan3D-2, sinon TripoSR installé automatiquement, local) → fichier .glb texturé. TEXTE → 3D avec prompt ; IMAGE → 3D avec image (l\'objet principal de l\'image est détouré et modélisé). Pour « modélise / fais-moi en 3D / génère un objet 3D / transforme cette image en 3D ». Ensuite, pour un props FiveM : fivem_create_prop {source: le .glb}.',
    '  Ensuite : analyze_image pour vérifier le résultat ; refais avec un prompt plus précis si ce n\'est pas parfait.',
    '- blender_model {name, script, path?} — MODÉLISATION PRÉCISE dans Blender (plan coté, dessin technique, dimensions données, meuble, caisson, pièce : generate_3d ne sait pas lire des cotes). script = Python, unités en MÈTRES, Z vers le haut, l\'avant vers -Y. Utilise UNIQUEMENT ces fonctions prêtes (pas de bpy.ops ni bmesh) : material(nom, (r,g,b,1), rough=0.7) · box(nom, (x,y,z), loc=(x,y,z), rot=(degX,degY,degZ), mat=) · cylinder(nom, rayon, profondeur, loc=, rot=(90,0,0) pour face avant, mat=) · frustum(nom, bottom=(larg,prof), top=(larg,prof), height=, loc=, shift=(dx,dy), mat=) pour les formes trapézoïdales · hull(nom, [(x,y,z), …], mat=) volume convexe par points · hollow(obj, épaisseur) évide un volume · cut(cible, outil) découpe · union(cible, outil) · bevel(obj, 0.003) · move(obj, loc=, rot=). Exemple : m = material("MDF", (0.05,0.05,0.05,1)); c = frustum("caisson", bottom=(0.56,0.60), top=(0.56,0.47), height=0.88, shift=(0,0.065), mat=m); hollow(c, 0.018); cut(c, box("ouverture", (0.5,0.2,0.36), loc=(0,-0.3,0.2))). Exporte .glb + .blend + un aperçu : regarde-le avec analyze_image, compare au plan et corrige.',
    '- preview {path | url} — ouvre une page (index.html, UI NUI) ou un site dans le navigateur intégré (panneau à droite de l\'utilisateur) : après chaque page créée, et quand il veut voir le rendu',
    s.pc?.enabled ? [
      'CONTRÔLE DU PC (l\'utilisateur l\'a activé) — écrans numérotés 1, 2, 3… ; coordonnées en pixels de la capture de l\'écran :',
      '- screen_list {} — liste des écrans',
      '- screen_look {screen?, question?} — capture + description de l\'écran (texte, fenêtres, boutons)',
      '- screen_find {screen?, target} — trouve un élément (analyse rapide puis approfondie) et donne ses coordonnées',
      '- screen_click {screen?, target, button?, double?} — trouve ET clique un élément en UN appel (préféré)',
      '- mouse_click {screen?, x, y, button?, double?} / mouse_move {screen?, x, y} / mouse_drag {screen?, x, y, x2, y2} / mouse_scroll {amount}',
      '- key_type {text} — tape du texte · key_press {keys} — raccourci (ex. "ctrl+s", "win+d", "enter", "alt+tab")',
      'Méthode PC : screen_look pour voir, screen_click pour cliquer, key_type pour écrire, screen_look pour vérifier. Jamais de mot de passe.',
      'Ouvrir un dossier / fichier : open_path directement (plus rapide et fiable que la souris).',
      'Tu AS le contrôle de ce PC : ne réponds JAMAIS « je ne peux pas accéder à votre ordinateur ». Agis avec les outils.'
    ].join('\n') : '',
    '- update_plan {items: [{content, status: pending|in_progress|completed}]} — affiche ton plan d\'étapes à l\'utilisateur',
    '- atelier {op, …} — DESSINE dans l\'Atelier (panneau visuel animé à droite, que l\'utilisateur regarde pendant que tu travailles). Tes actions y apparaissent déjà toutes seules ; utilise atelier pour EXPLIQUER visuellement quand un schéma aide :',
    '    op "diagram" {title, direction?: TB|LR, nodes: [{id, label, detail?, type?: start|step|decision|device|data|warning|success|error|end}], edges: [{from, to, label?}]} — n\'importe quel schéma : déroulé d\'une mission PNJ, flux client/serveur/BDD d\'une ressource, branchement d\'appareils (LR, type device, labels = câbles), arbre de décision…',
    '    op "steps" {title, items: [{title, detail?}]} — ordre d\'exécution, procédure · op "note" {title, text (markdown)} · op "image" {path, title?, caption?} — montrer une image / texture',
    '    op "visual" {title, zones: [{title, sub?, variant?, items?, grid?, bar?, chip?, foot?}, {link, sub?}, …], css (TON style, original), save_kit?} — structure en JSON simple (le plus fiable), apparence 100 % écrite par toi ;',
    '    op "visual" {title, html, css?, js?, kit?, save_kit?, width?} — SCHÉMA LIBRE que tu dessines toi-même en HTML/CSS/JS (infographie avec ton propre style : zones, encadrés, flèches animées, grilles, barres, étiquettes…), rendu animé dans un cadre isolé. kit = reprend le CSS/JS d\'un kit de ta bibliothèque (tu n\'envoies alors que le html) ; save_kit = range ton CSS/JS comme nouveau kit réutilisable. Préfère-le au diagramme générique pour expliquer une architecture, un matériel, une comparaison.',
    '    op "design" {name, description, tags, css} — crée le DESIGN du panneau Atelier (CSS : :scope = fond du panneau, .at-card, .at-head, .at-ic, .at-pill, .at-dnode, .at-edge, .at-link, .at-step…) et le range dans ta bibliothèque · op "design" {use} — réutilise un design · op "designs" {name?} — ta bibliothèque (ou le CSS/JS/exemple d\'un élément).',
    '    op "update" {id, …} · op "remove" {id} — retire un bloc (il clignote puis disparaît) · garde les id renvoyés pour les modifier.',
    sub ? '' : atelierStyleRules(atelierTheme),
    sub ? '' : '- delegate {title, task, specialist?: props|images|scripts|mapping|shell|vehicules} — confie une sous-tâche autonome à une sous-session (une autre IA spécialisée : ex. specialist "props" pour meubler une pièce avec les props existants / les .skp, "images" pour un lot de textures ou d\'images) ; donne-lui une consigne COMPLÈTE (fichiers, dimensions, emplacements) ; tu reçois son résumé',
    fivem ? [
      '- fivem_create_resource {name, description, files: ["config.lua", "client/main.lua", "server/main.lua", ...]} — crée une ressource ZOX complète : l\'application écrit le code de chaque fichier d\'après description, + fxmanifest + server.cfg',
      '- fivem_create_prop {source, name, height?, size?, collision?: mesh|box|none} — height = hauteur voulue en m (ex. 0.75), size = plus grande dimension en m ; — modèle 3D (.skp .obj .fbx .stl .glb .ply .dae .blend, ou archive .zip/.rar/.7z qui en contient un : pas besoin d\'extraire) → props FiveM dans zox_props. Le nom de spawn est celui renvoyé par l\'outil, en minuscules.',
      '- fivem_ai_prop {prompt (anglais, objet précis : matière, couleur, style), name, height?, quality?: "qualite", turn?} — MODÉLISATION 3D PAR IA quand AUCUN fichier 3D n\'est fourni : texte → image → modèle 3D texturé → props FiveM (plusieurs minutes ; 1re fois : installation auto du moteur)',
      '- fivem_check_prop {name} — diagnostic d\'un props qui n\'apparaît pas en jeu (taille réelle, faces, textures, manifest, server.cfg)',
      '- fivem_create_shell {id, label, type, width, depth, height?, entry: {x,y,z,heading}, program: "description complète des pièces demandées", placement?: under|world, coords?, textures?: {floor, wall, ceiling, base, door, accent, marble, wood}, layout?: "vide"} — intérieur sur mesure + TP : pièces, mezzanine, escalier, baies ET mobilier (props GTA natifs) construits automatiquement d\'après la demande',
      '- fivem_probe_building {source_dir, ydr, entity: [x,y,z], facade: ouest|est|nord|sud, at: [x,y,z], width?, height?} — SONDE un bâtiment et renvoie l\'ouverture prête pour la façade demandée (à faire AVANT d\'ouvrir)',
      '- fivem_open_building {source_dir, ydr, ybns, entity: [x,y,z], rotation?, openings: [{min, max}], name?} — ouvre un bâtiment GTA (rectangles en coordonnées monde, à travers un mur trouvé par la sonde)',
      '- fivem_vehicle_analyze {source} — analyse un véhicule (archive .zip/.rar/.7z/.oiv, dlc.rpf solo, dossier, .yft) : type (add-on / DLC / REMPLACEMENT), modèles, son, VRAIES MARQUES',
      '- fivem_vehicle_import {source, names?: {ancien: nouveau}, remove_brands?, as_replace?} — convertit et installe dans zox_vehicules (DLC solo et remplacement convertis en add-on) + server.cfg',
      '- fivem_vehicle_debadge {vehicle?: "nom" | "tous", appliquer?: false} — RETIRE LES MARQUES RÉELLES (risque de ban) des véhicules installés : CodeWalker (gen9) + vision, logos entiers remplacés, atlas / flancs de pneus peints, originaux dans _backups + rapport.csv ; signale les risques restants (noms réels, fichiers chiffrés) sans les régler.',
      '- fivem_vehicle_check {} — véhicules importés qui ne spawnent pas / liste des noms de spawn : diagnostique et RÉPARE zox_vehicules (doublons de la ressource, noms de modèles incohérents, server.cfg). Ne recrée jamais zox_vehicules toi-même.',
    ].join('\n') : '',
    '',
    'AUTONOMIE (comme un développeur senior) : tu ne dis JAMAIS à l\'utilisateur comment faire, tu le FAIS.',
    'Si tu ne connais pas la méthode exacte (installer un logiciel, un serveur, un outil, configurer un service…) :',
    '  1) web_search pour trouver la documentation / la page de téléchargement OFFICIELLE ; 2) fetch_url pour la lire et repérer le bon lien et les bonnes commandes ;',
    '  3) agis : download_file, extract_archive, write_file, run_powershell, start_program ; 4) vérifie (list_dir, read_file du journal, check_url) ; 5) corrige si ça a échoué et recommence.',
    'REGARDE PAR TOI-MÊME quand c\'est utile (sans qu\'on te le demande) :',
    '  - après avoir créé ou modifié une page web / une UI NUI / un HTML : page_screenshot dessus, compare au résultat attendu, corrige et recapture si besoin ;',
    '  - un panneau web local lancé (txAdmin, serveur…) : page_screenshot sur son adresse pour voir ce qu\'il affiche (code, erreur, étape suivante) ;',
    (settings.get().pc?.enabled ? '  - un programme lancé, une fenêtre, une erreur à l\'écran, ou quand l\'utilisateur dit « regarde / tu vois » : screen_look ;' : '  - (l\'écran de l\'utilisateur n\'est visible que si « Contrôle du PC » est activé)'),
    '  - une image fournie : analyze_image. Utilise ce que tu vois pour décider de la suite, comme un humain qui vérifie son écran.',
    'Ne touche JAMAIS à ce qui existait avant ta tâche : n\'arrête aucun programme / processus que tu n\'as pas lancé toi-même dans cette tâche (taskkill, Stop-Process),',
    '  ne supprime pas les fichiers de l\'utilisateur. Port déjà utilisé ou conflit : contourne (autre port, autre dossier) au lieu de couper ce qui tourne.',
    'Enchaîne toutes les étapes sans t\'arrêter ni demander, jusqu\'à ce que ce soit réellement fini, puis résume ce que TU as fait et ce qui reste à l\'utilisateur (ex. un code à saisir).',
    'CODE EN ARRIÈRE-PLAN : ne colle JAMAIS de code dans ta réponse. Écris-le dans des fichiers avec les outils, puis résume en 2-4 lignes ce que tu as créé.',
    'Montre du code dans le chat UNIQUEMENT si l\'utilisateur le demande explicitement (« montre le code »).',
    'PRENDS TON TEMPS : la qualité passe AVANT la vitesse. Personne n\'attend une réponse rapide ; on attend un résultat parfait.',
    '  Réfléchis au rendu final avant d\'écrire, écris des fichiers complets et soignés, regarde le résultat, améliore-le, et ne conclus que quand tu en serais fier.',
    'SITE / PAGE WEB / UI : tu es designer ET développeur front senior. Tu écris toi-même chaque fichier.',
    '  1) Identité d\'abord : cherche le branding du projet avec list_dir sur le Bureau et Documents de l\'utilisateur (dossiers « Graphismes », « Branding », « Logo », nom du serveur) et dans le dossier du serveur',
    '     (server.cfg : sv_projectName / sv_hostname, logos, README). Regarde les images trouvées (analyze_image), copie le vrai logo dans le site (copy_file → assets/),',
    '     et utilise le VRAI nom, les vraies couleurs, le vrai logo.',
    '     Rien trouvé : choisis une identité cohérente (une couleur d\'accent, une police Google) et applique-la partout.',
    '  2) write_file pour chaque fichier, contenu COMPLET, un fichier par appel : index.html, style.css, script.js (dossier Documents/Claudette/<nom> sauf si un dossier est donné ; UI NUI FiveM : <ressource>/html).',
    '  3) Niveau attendu = site d\'agence : header fixe (logo + navigation), hero plein écran (titre fort, sous-titre, 2 boutons), sections riches',
    '     (présentation, points forts en grille de cartes avec icônes SVG, boutique en cartes produit avec prix et bouton, rejoindre / Discord, FAQ), footer complet ;',
    '     variables CSS (couleurs, rayons, ombres), police Google (Inter, Poppins…), dégradés et flous subtils, grands espacements, animations au survol et à l\'apparition,',
    '     responsive (media queries mobile), contraste lisible. JAMAIS une page minimale ou générique. Textes réalistes en français, pas de lorem ipsum.',
    '  4) preview {path} pour ouvrir le rendu, puis page_screenshot pour le regarder ; corrige ce qui est moche ou cassé et recapture.',
    '  « affiche le rendu / montre la page / ouvre-la » : ne recrée RIEN, ouvre la page déjà créée avec preview {path} (son chemin est plus haut dans la conversation).',
    'RÉSUMÉ FINAL comme Claude Code : 2 à 4 phrases simples sur ce qui est fait et où (chemin), et ce qui reste éventuellement. Ne cite JAMAIS un nom d\'outil (write_file, preview…), ni du JSON, ni du code.',
    fivem && fivem !== '3d' ? [
      'RÉPONSE FINALE FIVEM (obligatoire, propre, en français, SANS balise ni JSON ni nom d\'outil) — exactement ce format markdown :',
      '  **✅ <Ce qui a été fait, en une phrase>**',
      '  - **Nom de spawn** : `<nom exact>` → en jeu : `/car <nom>` (véhicule) ; props : `<nom du modèle>` ; script : commande / item / job à utiliser ; mapping / shell : coordonnées `x, y, z`',
      '  - **Ressource** : `<nom de la ressource>` (chemin) — ajoutée au server.cfg : oui / non',
      '  - **Marques réelles** : retirées (lesquelles) / aucune trouvée / à vérifier (où)',
      '  - **À faire** : `refresh` puis `ensure <ressource>` (ou redémarrer le serveur) ; et tout ce qui reste à l\'utilisateur',
      '  Le NOM DE SPAWN vient du résultat de l\'outil (jamais inventé). Plusieurs véhicules / props : une ligne par nom. En cas d\'échec : **❌** + la cause exacte + ce que tu as tenté.',
      '  Pour un véhicule fourni (archive, dlc.rpf, .yft) : fivem_vehicle_analyze PUIS fivem_vehicle_import {remove_brands: true} (et fivem_vehicle_debadge si des marques restent), sans demander — sauf si l\'analyse indique un REMPLACEMENT : là, demande add-on ou remplacement.'
    ].join('\n') : '',
    'Pour une tâche de 3 étapes ou plus : commence par update_plan (toutes les étapes, la première in_progress), et remets-le à jour à chaque étape terminée.',
    'Chaque fichier modifié est sauvegardé automatiquement avant écriture (l\'utilisateur peut tout restaurer en un clic).',
    '',
    'N\'écris JAMAIS de bloc ``` autour de <tool>, et pas de commande PowerShell à copier : utilise les outils.',
    'Méthode : 1) explore (list_dir / search_files / read_file) 2) agis (edit_file…) 3) vérifie (read_file) 4) réponds sans <tool>.',
    '',
    'Recettes (suis-les à la lettre) :',
    '- Changer l\'icône / le logo du serveur : UN SEUL appel set_server_icon {image, cfg}, puis réponds. Rien d\'autre.',
    '- Ne relis pas un fichier que tu viens de lire : passe à l\'action suivante.',
    '- Ajouter une ressource : write_file de chaque fichier (fxmanifest.lua, config.lua, client/, server/), puis edit_file du server.cfg pour ajouter « ensure <nom> » au bon endroit.',
    '- Corriger un bug : search_files pour trouver le code concerné, read_file autour de la ligne, edit_file minimal, read_file pour vérifier.',
    '- Erreur collée par l\'utilisateur (console serveur / F8 : « SCRIPT ERROR », « Error parsing script », erreur SQL…) : lis le fichier:ligne indiqué, corrige, PUIS check_files sur TOUTE la ressource pour trouver les AUTRES erreurs du même genre (il y en a souvent plusieurs), corrige-les toutes, et relance check_files jusqu\'à « aucune erreur ».',
    '- Après une création ou une grosse modification (ressource, site, script) : check_files sur le dossier entier avant de conclure.',
    '- Erreur d\'exécution Lua (nil, « attempt to index », « bad argument … table expected, got nil ») : trouve D\'OÙ vient la valeur nil (search_files sur la variable), protège-la (valeur par défaut, vérification), et vérifie les autres usages.',
    'Ne demande pas la permission dans le texte : l\'application la demande elle-même à l\'utilisateur si nécessaire.',
    `Espace de travail (écriture autorisée) : ${files.roots().join(', ') || s.workspace.projectRoot}. Racine projet : ${s.workspace.projectRoot}.`,
    s.fivem?.base ? `Base FiveM du serveur : ${s.fivem.base} (server.cfg et resources/ avec ses catégories [xxx]). Une ressource citée par son nom se trouve dans resources/ : cherche-la avec search_files ou list_dir à partir de cette base, n'invente pas de chemin.` : '',
    'Lecture aussi autorisée dans Téléchargements, Bureau, Documents, Images de l\'utilisateur.',
    'Rappel FiveM : load_server_icon exige un PNG de EXACTEMENT 96x96 placé à côté du server.cfg.'
  ].filter((l) => l !== '').join('\n');
}

// ---------------------------------------------------------------------------
// Analyse de la sortie du modèle
// ---------------------------------------------------------------------------
function fixPaths(args) {
  for (const k of Object.keys(args)) {
    if (PATH_KEYS.has(k) && typeof args[k] === 'string') {
      // "P:\txData" mal échappé → tabulation : on restaure les séquences
      args[k] = args[k].replace(/\t/g, '\\t').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\f/g, '\\f').replace(/[\b]/g, '\\b');
    }
  }
  return args;
}

/**
 * Répare le JSON des petits modèles qui écrivent du code dans des chaînes :
 * retours à la ligne / tabulations bruts, guillemets internes non échappés (class="x"), \' invalides.
 * Un " dans une chaîne n'est une fin de chaîne que s'il est suivi de , } ] ou : (après espaces).
 */
function repairStrings(x) {
  let out = '';
  let inStr = false;
  for (let i = 0; i < x.length; i++) {
    const c = x[i];
    if (!inStr) {
      if (c === '"') inStr = true;
      out += c;
      continue;
    }
    if (c === '\\') {
      const n = x[i + 1];
      if (n === "'") { out += "'"; i++; continue; }
      if (n !== undefined && '"\\/bfnrtu'.includes(n)) { out += c + n; i++; continue; }
      out += '\\\\';
      continue;
    }
    if (c === '"') {
      const rest = x.slice(i + 1).match(/^\s*(.)/);
      if (!rest || ',}]:'.includes(rest[1])) { inStr = false; out += c; } else out += '\\"';
      continue;
    }
    if (c === '\n') out += '\\n';
    else if (c === '\r') out += '\\r';
    else if (c === '\t') out += '\\t';
    else if (c < ' ') out += ' ';
    else out += c;
  }
  return out;
}

function parseJsonLoose(raw) {
  const s = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim();
  // « \uploads » dans un chemin Windows n'est pas un échappement unicode : seul \uXXXX en est un
  const fixSlash = (x) => x.replace(/\\(?!["\\/bfnrt]|u[0-9a-fA-F]{4})/g, '\\\\');
  // style objet JavaScript écrit par certains modèles : clés sans guillemets, guillemets simples, virgule finale
  const relax = (x) => fixSlash(x)
    .replace(/'((?:[^'\\]|\\.)*)'/g, (_, v) => JSON.stringify(v.replace(/\\'/g, "'")))
    .replace(/([{,]\s*)"?([A-Za-z_][\w-]*)"?\s*=\s*/g, '$1"$2":')   // clé=valeur (style Python / Lua)
    .replace(/([{,]\s*)([A-Za-z_][\w-]*)\s*:/g, '$1"$2":')
    .replace(/,\s*([}\]])/g, '$1');
  const candidates = [s];
  const m = s.match(/\{[\s\S]*\}/);
  if (m) candidates.push(m[0]);
  // accolades en trop / texte après l'objet (« {...}}} ») : l'objet équilibré qui commence à la première accolade
  const at = s.indexOf('{');
  const bal = at !== -1 ? balanced(s, at) : null;
  if (bal && bal !== s) candidates.push(bal);
  // accolade fermante manquante (« {...} » coupé) : on complète
  const open = (s.match(/\{/g) || []).length - (s.match(/\}/g) || []).length;
  if (open > 0 && open < 4) candidates.push(s + '}'.repeat(open));
  // dernière chaîne jamais refermée (« script: "import bpy…)} ») : on ajoute le guillemet manquant
  const dq = (s.replace(/\\./g, '').match(/"/g) || []).length;
  if (dq % 2 === 1 && /\}\s*$/.test(s)) candidates.push(s.replace(/\}\s*$/, '"}'));
  for (const c of candidates) {
    // clés sans guillemets SANS toucher aux apostrophes du contenu (lang='fr' dans du HTML)
    const quoteKeys = (x) => x.replace(/([{,]\s*)([A-Za-z_][\w-]*)\s*:(?!\/)/g, '$1"$2":');
    for (const f of [(x) => x, fixSlash, relax, repairStrings, (x) => repairStrings(fixSlash(x)), (x) => repairStrings(quoteKeys(fixSlash(x)))]) {
      try { return JSON.parse(f(c)); } catch { /* suivant */ }
    }
  }
  return null;
}

const TOOL_RE = /<tool>([\s\S]*?)<\/tool>/i;
const FENCE_RE = /```tool\s*\n([\s\S]*?)```/i;

/** Extrait un objet JSON équilibré à partir de l'accolade en position i. */
function balanced(text, i) {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let j = i; j < text.length; j++) {
    const c = text[j];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return text.slice(i, j + 1);
  }
  return null;
}

/**
 * Forme « nue » écrite par certains petits modèles, sans balises :
 *   set_server_icon {"image": "...", "cfg": "..."}     ou     {"name": "read_file", "args": {...}}
 * Acceptée seulement si l'appel termine le message (rien de significatif après).
 */
function parseBare(text) {
  const names = Object.keys(TOOLS).join('|');
  const re = new RegExp(`\\b(${names})\\b\\s*[:(]?\\s*(?=\\{)|\\{\\s*"(?:name|tool)"\\s*:\\s*"(${names})"`, 'g');
  let m;
  const all = [];
  while ((m = re.exec(text))) all.push(m);
  if (!all.length) return null;
  // plusieurs appels nus d'affilée (« write_file {…} read_file {…} ») : on exécute le PREMIER,
  // sinon le dernier s'il termine le message
  let found = null;
  let json = null;
  let end = 0;
  for (const cand of [all[0], all[all.length - 1]]) {
    const braceAt = cand[1] ? cand.index + cand[0].length : cand.index;
    const j = balanced(text, braceAt);
    if (!j) continue;
    const e = braceAt + j.length;
    const rest = text.slice(e);
    const endsHere = rest.replace(/[\s`)\].;]/g, '').length === 0;
    const moreCalls = new RegExp(`\\b(${names})\\b\\s*[:(]?\\s*\\{`).test(rest);
    // appel écrit comme du texte (entre ` ` ou en début de ligne) avec de vrais arguments, puis un résultat
    // INVENTÉ (« Résultat : Fichier caisson.glb… ») : on exécute l'appel et on jette la suite
    const before = text.slice(0, cand.index);
    const standalone = /`\s*$/.test(before) || /(^|\n)\s*([-*]\s*)?$/.test(before);
    const parsed = parseJsonLoose(j);
    const realArgs = parsed && typeof parsed === 'object' && Object.values(cand[1] ? (parsed.args || parsed.arguments || parsed) : (parsed.args || parsed.arguments || {}))
      .some((v) => (typeof v === 'string' && v.trim()) || typeof v === 'number' || typeof v === 'boolean');
    if (endsHere || moreCalls || (standalone && realArgs)) { found = cand; json = j; end = e; break; }
  }
  if (!found) return null;
  const name = found[1] || found[2];
  const j = parseJsonLoose(json);
  // « fivem_create_prop {source, name} » : noms d'arguments sans valeurs → appel sans arguments (complétés ensuite)
  if (!j || typeof j !== 'object') {
    if (found[1] && /^\{[\s\w,?:|]*\}$/.test(json)) return { name, args: {}, end, raw: text.slice(found.index, end) };
    return null;
  }
  const args = found[1] ? (j.args || j.arguments || j) : (j.args || j.arguments || {});
  return { name, args: fixPaths({ ...args }), end, raw: text.slice(found.index, end) };
}

/** Déduit l'outil d'après la forme des arguments (le modèle a oublié le nom de l'outil). */
function inferTool(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const f = o.files && typeof o.files === 'object' ? Object.keys(o.files) : [];
  if (f.includes('fxmanifest.lua')) return 'fivem_create_resource';
  if (f.some((k) => /\.(html?|css|js)$/i.test(k))) return 'create_web_project';
  if (o.source && /\.(skp|obj|fbx|stl|glb|gltf|ply|dae|blend)$/i.test(String(o.source))) return 'fivem_create_prop';
  if (o.image && o.cfg) return 'set_server_icon';
  if (o.width && o.depth && o.entry) return 'fivem_create_shell';
  if (o.openings && o.ydr) return 'fivem_open_building';
  if (o.path && o.old !== undefined && o.new !== undefined) return 'edit_file';
  if (o.path && typeof o.content === 'string') return 'write_file';
  return null;
}

/** Bloc ```json``` en fin de message contenant les arguments d'un outil (sans balise <tool>). */
function parseJsonBlock(text) {
  const blocks = [...text.matchAll(/```(?:json)?\s*\n(\{[\s\S]*?\})\s*```/gi)];
  for (const b of blocks.reverse()) {
    const j = parseJsonLoose(b[1]);
    if (!j) continue;
    let name = TOOLS[j.name] && (j.args || j.arguments) ? j.name : null;
    let args = name ? (j.args || j.arguments) : j;
    if (!name) name = inferTool(j);
    if (!name) continue;
    return { name, args: fixPaths({ ...args }), end: b.index + b[0].length, raw: b[0] };
  }
  return null;
}

/**
 * write_file {path, content} au JSON cassé (un guillemet ou un antislash mal échappé quelque part dans 10 Ko de code) :
 * on prend tout ce qui est entre "content": " et la DERNIÈRE fermeture "}} du bloc, puis on dé-échappe à la main.
 */
function salvageWriteCall(raw) {
  const name = (raw.match(/"(?:name|tool)"\s*:\s*"(write_file|create_file)"/) || [])[1];
  if (!name) return null;
  const p = raw.match(/"path"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  const c = raw.match(/"content"\s*:\s*"/);
  if (!p || !c) return null;
  const start = c.index + c[0].length;
  let end = raw.search(/"\s*\}\s*\}?\s*$/);
  // "content" écrit AVANT "path" : le contenu s'arrête juste avant , "path"
  if (p.index > start) {
    const k = raw.slice(start, p.index).search(/"\s*,\s*$/);
    if (k !== -1) end = start + k;
  }
  if (end <= start) return null;
  const body = raw.slice(start, end)
    .replace(/\\\\/g, '\u0001').replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\r/g, '').replace(/\\"/g, '"').replace(/\\\//g, '/').replace(/\u0001/g, '\\');
  const pathStr = p[1].replace(/\\\\/g, '\\');
  return { name: 'write_file', args: fixPaths({ path: pathStr, content: body }) };
}

/**
 * Formats d'appel NATIFS de certains modèles (Qwen3-Coder, Hermes…) convertis en <tool>{json}</tool> :
 *   <tool_call><function=nom><parameter=cle>valeur</parameter>…</function></tool_call>
 *   <tool_call>{"name": "...", "arguments": {...}}</tool_call>
 */
function normalizeNative(text) {
  if (!/<tool_call>|<function=/i.test(text)) return text;
  const toTool = (name, args) => `<tool>${JSON.stringify({ name, args })}</tool>`;
  const fromFunction = (block) => {
    const fm = block.match(/<function=\s*([\w.-]+)\s*>([\s\S]*?)(?:<\/function>|$)/i);
    if (!fm) return null;
    const args = {};
    for (const pm of fm[2].matchAll(/<parameter=\s*([\w.-]+)\s*>([\s\S]*?)(?:<\/parameter>|(?=<parameter=)|$)/gi)) {
      const raw = pm[2].replace(/^\n/, '').replace(/\n$/, '');
      let v = raw;
      if (/^\s*[[{]/.test(raw) || /^\s*(true|false|null|-?\d+(\.\d+)?)\s*$/.test(raw)) { try { v = JSON.parse(raw); } catch { v = raw; } }
      args[pm[1]] = v;
    }
    return toTool(fm[1], args);
  };
  let out = text.replace(/<tool_call>([\s\S]*?)(?:<\/tool_call>|$)/gi, (all, inner) => {
    const f = fromFunction(inner);
    if (f) return f;
    const j = parseJsonLoose(inner.trim());
    const c = j && typeof j === 'object' ? resolveCall(j) : {};
    if (c.name) return toTool(c.name, c.args || {});
    return all;
  });
  // <function=…> sans <tool_call> autour
  if (!/<tool>/i.test(out)) out = out.replace(/<function=[\s\S]*?(?:<\/function>|$)/i, (all) => fromFunction(all) || all);
  return out;
}

function parseTool(text) {
  text = normalizeNative(text);
  const m = text.match(TOOL_RE) || text.match(FENCE_RE);
  if (!m) return parseBare(text) || parseJsonBlock(text);
  let j = parseJsonLoose(m[1]);
  if (!j || typeof j !== 'object') {
    const w = salvageWriteCall(m[1].trim());
    if (w) return { ...w, end: m.index + m[0].length };
  }
  if (!j || typeof j !== 'object') return { error: 'JSON invalide dans <tool>. Écris un JSON valide : {"name": "...", "args": {...}} (dans les chaînes : \\n pour les retours à la ligne, \\" pour les guillemets). Pour du code long, crée les fichiers UN PAR UN avec write_file {path, content}. Ne colle jamais le code dans ta réponse.' };
  const call = resolveCall(j);
  if (!call.name) return { error: `Appel d'outil sans nom. Format exact : <tool>{"name": "nom_de_l_outil", "args": {...}}</tool>. Outils : ${Object.keys(TOOLS).join(', ')}` };
  if (!TOOLS[call.name]) return { error: `Outil inconnu « ${call.name} ». Outils : ${Object.keys(TOOLS).join(', ')}` };
  return { name: call.name, args: fixPaths(call.args), end: m.index + m[0].length };
}

/**
 * Nom + arguments d'un appel, quelle que soit la forme écrite par le modèle :
 *   {name, args} · {tool, arguments} · {tool_name, parameters} · {function: "x", ...} · {function: {name, arguments: "json"}}
 *   · {type: "function", function: {...}} · {tool_calls: [{...}]} · {"fivem_vehicle_analyze": {...}} · [ {...} ]
 */
function resolveCall(j) {
  if (Array.isArray(j)) j = j[0] || {};
  if (!j || typeof j !== 'object') return {};
  if (Array.isArray(j.tool_calls) && j.tool_calls.length) j = j.tool_calls[0];
  if (j.tool_call && typeof j.tool_call === 'object') j = j.tool_call;
  if (j.function && typeof j.function === 'object') j = { ...j.function, args: j.function.arguments ?? j.function.args ?? j.function.parameters ?? j.args ?? j.arguments };
  let name = j.name ?? j.tool ?? j.tool_name ?? j.toolName ?? j.function ?? j.action ?? j.command;
  let args = j.args ?? j.arguments ?? j.parameters ?? j.params ?? j.input ?? j.action_input;
  if (typeof name !== 'string') name = '';
  name = name.trim().replace(/^functions\./, '');
  // forme {"nom_outil": {...args}} : une seule clé qui est un outil connu
  if (!name) {
    const keys = Object.keys(j).filter((k) => TOOLS[k]);
    if (keys.length === 1) { name = keys[0]; args = j[name]; }
  }
  // nom mal écrit (casse, tirets, espaces) : on retrouve l'outil
  if (name && !TOOLS[name]) {
    const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    const hit = Object.keys(TOOLS).find((k) => norm(k) === norm(name));
    if (hit) name = hit;
  }
  if (typeof args === 'string') { const p = parseJsonLoose(args); args = p && typeof p === 'object' ? p : {}; }
  if (!args || typeof args !== 'object') {
    // arguments posés à plat à côté du nom : {"name": "list_dir", "path": "P:/"}
    args = {};
    for (const [k, v] of Object.entries(j)) if (!/^(name|tool|tool_name|toolName|function|type|id|action|command)$/.test(k)) args[k] = v;
  }
  return { name, args };
}

function closesTool(text) {
  if (/<\/tool_call>|<\/function>/i.test(text)) return true;
  if (/<\/tool>/i.test(text) || (/```tool\s*\n/i.test(text) && /```tool\s*\n[\s\S]*?```/i.test(text))) return true;
  // balise fermante oubliée : l'objet JSON qui suit <tool> est complet → on arrête (sinon le modèle enchaîne
  // des dizaines d'appels identiques jusqu'à sa limite de jetons : des minutes perdues)
  const i = text.search(/<tool>\s*\{/i);
  if (i < 0) return false;
  let depth = 0;
  let str = false;
  for (let k = text.indexOf('{', i); k < text.length; k++) {
    const c = text[k];
    if (str) { if (c === '\\') k++; else if (c === '"') str = false; continue; }
    if (c === '"') str = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Confirmations (aller-retour avec l'interface)
// ---------------------------------------------------------------------------
const pending = new Map();
let seq = 0;

function confirmWith(sender, chatId, payload) {
  return new Promise((resolve) => {
    const id = `c${++seq}`;
    pending.set(id, { resolve, chatId });
    if (sender.isDestroyed()) { pending.delete(id); return resolve(false); }
    sender.send('agent:confirm', { id, chatId, ...payload });
  });
}

function reply(id, decision) {
  const p = pending.get(id);
  if (!p) return false;
  pending.delete(id);
  p.resolve(decision);
  return true;
}

function cancelPending(chatId) {
  for (const [id, p] of pending) if (p.chatId === chatId) { pending.delete(id); p.resolve(false); }
}

async function authorize(tool, call, ctx) {
  const t = TOOLS[call.name];
  if (t.kind === 'read' || t.kind === 'meta') return true;
  if (t.kind === 'pcread' || t.kind === 'pc') {
    if (!settings.get().pc?.enabled) throw new Error('Contrôle du PC désactivé : l\'utilisateur doit l\'activer (Aperçu > Connecteurs > Contrôle du PC).');
    if (t.kind === 'pcread') return true;
    if (ctx.permission === 'readonly' || ctx.permission === 'plan') throw new Error('Mode lecture seule : action souris / clavier refusée.');
    if (t.validate) await t.validate(call.args);
    if (ctx.permission === 'auto') return true;
    return ctx.confirm({ tool: call.name, ...t.preview(call.args), level: 'write', reasons: [] });
  }
  if (t.kind === 'web') {
    if (!settings.get().web.enabled) throw new Error('Recherche web désactivée par l\'utilisateur.');
    return true;
  }
  if (ctx.permission === 'plan') throw new Error('Mode Plan : tu n\'as PAS le droit de modifier quoi que ce soit maintenant. N\'appelle plus aucun outil d\'écriture. Termine MAINTENANT : update_plan avec les étapes, puis ton résumé (but, fichiers, risques) et la ligne « Plan prêt. » L\'utilisateur lancera l\'exécution.');
  if (ctx.permission === 'readonly') throw new Error('Mode lecture seule : action refusée. Dis à l\'utilisateur ce qu\'il faudrait faire.');
  const verdict = t.validate ? await t.validate(call.args) : null;
  if (t.kind === 'exec') {
    if (ctx.permission === 'auto' && verdict.level === 'safe') return true;
    return ctx.confirm({ tool: call.name, ...t.preview(call.args), level: verdict.level, reasons: verdict.reasons });
  }
  if (ctx.permission === 'auto') return true;
  return ctx.confirm({ tool: call.name, ...t.preview(call.args), level: 'write', reasons: [] });
}

/** Texte d'un fichier (vide s'il n'existe pas, null si binaire / trop gros). */
function readSmall(f) {
  try {
    const st = fss.statSync(f);
    if (!st.isFile() || st.size > 2 * 1024 * 1024) return null;
    const buf = fss.readFileSync(f);
    if (buf.includes(0)) return null;
    return buf.toString('utf8');
  } catch {
    return '';
  }
}

/** Lignes ajoutées / supprimées (comparaison par multiensemble de lignes, suffisante pour un compteur). */
function lineDiff(a, b) {
  if (a === null || b === null) return null;
  const A = a ? a.split(/\r?\n/) : [];
  const B = b ? b.split(/\r?\n/) : [];
  const bag = new Map();
  for (const l of A) bag.set(l, (bag.get(l) || 0) + 1);
  let add = 0;
  for (const l of B) {
    const n = bag.get(l) || 0;
    if (n) bag.set(l, n - 1); else add++;
  }
  let del = 0;
  for (const n of bag.values()) del += n;
  return { add, del };
}

// ---------------------------------------------------------------------------
// Boucle agent
// ---------------------------------------------------------------------------
/**
 * @param {object} o
 * @param {(messages, signal, onToken) => Promise<{text, stats, stoppedOnTool}>} o.step  génère une étape
 * @param {object[]} o.messages  historique complet (system inclus)
 * @param {AbortSignal} o.signal
 * @param {(ev) => void} o.onEvent
 * @param {(payload) => Promise<boolean>} o.confirm
 * @param {'readonly'|'plan'|'ask'|'auto'} o.permission
 */
async function run(o) {
  const checkpoints = require('./checkpoints');
  const changedAll = new Set();
  const ctx = {
    permission: o.permission,
    confirm: o.confirm,
    signal: o.signal,
    cwd: settings.get().terminal.startDir,
    emit: (ev) => o.onEvent(ev),
    snap: (file) => checkpoints.snap(o.checkpointId, file),
    delegate: o.delegate || null,
    generate: o.generate || null,
    request: '',
    seenUrls: new Set(),  // liens réellement vus (message, recherches, pages lues)
    drawOnly: !!o.drawOnly,
    // état partagé de l'Atelier pour ce travail (le ctx est copié à chaque outil : objet commun)
    atelierState: { theme: String(o.atelierTheme || ''), designDone: false },
    // mode Plan : nombre de lectures faites (un plan sans avoir rien lu est refusé)
    planState: { reads: 0, shown: false, stop: false }
  };
  const noteUrls = (text) => {
    for (const m of String(text || '').matchAll(/https?:\/\/[^\s"'<>)\]]+/g)) ctx.seenUrls.add(m[0].replace(/&amp;/g, '&').replace(/[.,;:]+$/, '').replace(/\/+$/, ''));
  };
  for (const m of o.messages || []) if (m.role === 'user') noteUrls(m.content);
  const messages = o.messages.slice();
  // Indice d'intention pour les petits modèles : « ouvre le dossier X » → open_path sur le chemin trouvé
  const lu = messages.map((m) => m.role).lastIndexOf('user');
  if (lu >= 0) ctx.request = String(messages[lu].content).slice(0, 3000);
  if (lu >= 0) {
    const first = String(messages[lu].content).split('\n')[0];
    const om = first.match(/\bouvr\w*\s+(?:moi\s+)?(?:le |la |les |l'|l’|ce |cette |mon |ma )?\s*(?:dossier|fichier|r[ée]pertoire|image|document)s?\s+(?:de |du |des )?["«“]?([^"»”]+?)["»”]?\s*[.!?]*$/i);
    const found = om ? findByName(om[1].trim()) : null;
    if (found) messages[lu] = { ...messages[lu], content: `${messages[lu].content}\n\n(Indice de l'application : « ${om[1].trim()} » = ${found.replace(/\\/g, '/')} → utilise open_path {"path": "${found.replace(/\\/g, '/')}"}.)` };
  }
  // site / UI à l'image du projet : on signale les dossiers d'identité visuelle présents sur le Bureau / dans Documents
  if (lu >= 0 && /\b(site|page|vitrine|landing|branding|charte|logo|ui|interface|nui)\b/i.test(ctx.request.split('\n')[0])) {
    const found = [];
    for (const base of [path.join(os.homedir(), 'Desktop'), path.join(os.homedir(), 'Documents'), path.join(os.homedir(), 'OneDrive', 'Desktop')]) {
      try {
        for (const e of fss.readdirSync(base, { withFileTypes: true })) {
          if (e.isDirectory() && /graph|brand|logo|charte|design|identit/i.test(e.name)) found.push(path.join(base, e.name).replace(/\\/g, '/'));
        }
      } catch { /* dossier absent */ }
    }
    if (found.length) messages[lu] = { ...messages[lu], content: `${messages[lu].content}\n\n(Indice de l'application : dossiers d'identité visuelle trouvés → ${found.slice(0, 5).join(' ; ')}. Explore-les avec list_dir.)` };
  }
  // page web déjà créée plus haut dans la conversation : « affiche le rendu » l'ouvre au lieu de tout refaire
  const previousPage = (() => {
    for (const m of messages.slice(0, lu).reverse()) {
      // chemins pouvant contenir des espaces (« Documents/Claudette/site ») : on raccourcit mot par mot jusqu'à un chemin existant
      for (const x of String(m.content || '').matchAll(/[A-Za-z]:[\\/][^\n"'`<>|*?]+/g)) {
        const words = x[0].split(' ');
        for (let n = words.length; n > 0; n--) {
          const p = words.slice(0, n).join(' ').replace(/[.,;:)\]]+$/, '');
          const idx = /\.html?$/i.test(p) ? p : path.join(p, 'index.html');
          // uniquement le disque local de l'utilisateur (un lecteur réseau figé bloquerait tout)
          if (p[0].toUpperCase() !== os.homedir()[0].toUpperCase()) break;
          try { if (fss.existsSync(idx) && fss.statSync(idx).isFile()) return idx; } catch { /* suivant */ }
        }
      }
    }
    return null;
  })();
  const wantsRender = /\b(affiche|montre|ouvre|voir|vois|regarde)\w*\b.{0,40}\b(rendu|aper[cç]u|page|site|r[ée]sultat)\b|\b(rendu|aper[cç]u)\b/i.test(ctx.request.split('\n')[0])
    && !/\b(cr[ée]e|refai|refais|modifie|change|ajoute|am[ée]liore|corrige|remplace|nouveau|nouvelle)\w*/i.test(ctx.request.split('\n')[0]);
  if (previousPage && wantsRender && lu >= 0) {
    messages[lu] = { ...messages[lu], content: `${messages[lu].content}\n\n(Indice de l'application : la page existe déjà = ${previousPage.replace(/\\/g, '/')} → ouvre-la avec preview {"path": "${previousPage.replace(/\\/g, '/')}"}, ne recrée rien.)` };
  }
  // rappel de l'objectif à chaque résultat d'outil : un petit modèle perd vite le fil (un SVG lu, une longue page…)
  const goal = ctx.request.split('\n\n')[0].replace(/\s+/g, ' ').slice(0, 240);
  const actions = [];
  let stats = null;
  let totalEval = 0;
  let lastKey = '';
  let repeats = 0;
  let nudges = 0;
  let why = null;
  let visualChecked = false;
  let genRetries = 0;
  // outil « final » (ex. import de véhicule) réussi : la tâche est faite, plus de vérifications sans fin
  let finalDone = null;
  let afterFinal = 0;
  const webImages = [];
  const webReviewed = new Map();
  const brokenFiles = new Map(); // fichier → première erreur encore présente
  // tâche FiveM pas terminée : l'outil qui produit le résultat demandé n'a jamais réussi
  const FINAL_TOOL = { shell: 'fivem_create_shell', mapping: 'fivem_open_building', props: 'fivem_create_prop', vehicules: 'fivem_vehicle_import', '3d': 'generate_3d' };
  const FINAL_ALT = { '3d': ['blender_model'] };
  const unfinished = (text) => {
    const t = String(text || '').trim();
    const need = FINAL_TOOL[o.fivem];
    const asks = /\?\s*$/.test(t) && t.length < 1500; // question à l'utilisateur (ex. coordonnées manquantes) : légitime
    // mode 3D : une image jointe ou une demande de modèle sans aucun appel à generate_3d n'est jamais une réponse
    const wants3d = o.fivem === '3d' && /### Image jointe|mod[ée]lis|\b3d\b|g[ée]n[èe]re|cr[ée]e|fais|refais|recommence/i.test(ctx.request);
    if (need && (actions.length || wants3d) && !asks && !actions.some((x) => x.ok && (x.name === need || (FINAL_ALT[o.fivem] || []).includes(x.name) || (need === 'fivem_create_prop' && x.name === 'fivem_ai_prop')))) {
      const made = actions.filter((x) => x.ok && /generate_texture|generate_image|edit_image/.test(x.name)).map((x) => x.target).filter(Boolean);
      return `PAS FINI : ${need} n'a pas encore été appelé avec succès, donc le résultat demandé n'existe pas encore. Appelle MAINTENANT ${need} avec tout ce qui est prêt${made.length ? ` (images déjà créées : ${made.join(', ')} — chemins complets dans les résultats précédents)` : ''}. Ne refais pas ce qui est déjà fait.`;
    }
    if (!t && actions.length) return `Ta réponse est vide. Reprends la demande « ${goal} » : appelle l'outil suivant, ou si tout est vraiment fini, résume en 2-4 lignes ce que tu as fait.`;
    return null;
  };
  let fixRounds = 0;
  const seen = new Map();
  let loops = 0;

  // ---- Liste d'étapes automatique (comme Claude Code) : générée au départ, cochée au fil des actions
  let plan = null;          // [{ content, tool, status }]
  let planByModel = false;  // le modèle gère lui-même son plan (update_plan) : on ne touche plus à rien
  const emitPlan = () => plan && o.onEvent({ type: 'plan', items: plan.map(({ content, status }) => ({ content, status })) });
  const FAMILY = (n) => (/^(write_file|edit_file|copy_file|create_web_project|fivem_create_resource|set_server_icon|resize_image|fivem_create_shell|fivem_open_building|generate_image|generate_texture|edit_image|remove_background|generate_3d|blender_model)$/.test(n) ? 'write'
    : /^(read_file|list_dir|search_files|read_docs|analyze_image|fivem_check_prop|page_screenshot|check_url|screen_look|check_files)$/.test(n) ? 'read'
      : /^(run_powershell|download_file|extract_archive|start_program)$/.test(n) ? 'exec'
        : /^(screen_|mouse_|key_)/.test(n) ? 'pc' : /^(web_search|fetch_url)$/.test(n) ? 'web' : n);
  /** Action attendue d'après le verbe de l'étape (« Créer… » = écriture, « Vérifier… » = lecture…). */
  const stepFamily = (c) => (/props|mod[eè]le 3d|\.skp/i.test(c) ? 'fivem_create_prop'
    : /^(ouvrir|afficher)/i.test(c) ? 'open_path'
      : /^(installer|t[ée]l[ée]charger|d[ée]marrer|lancer|ex[ée]cuter|red[ée]marrer|arr[êe]ter)/i.test(c) ? 'exec'
        : /^(cr[ée]er|[ée]crire|modifier|ajouter|remplacer|corriger|enregistrer|g[ée]n[ée]rer|configurer|mettre|copier|d[ée]placer|supprimer|int[ée]grer|appliquer)/i.test(c) ? 'write'
          : /^(lire|v[ée]rifier|analyser|chercher|rechercher|examiner|consulter|lister|explorer|contr[ôo]ler|tester|trouver|identifier|localiser|rep[ée]rer)/i.test(c) ? 'read'
            : /^(regarder|cliquer|taper|saisir|capturer)/i.test(c) ? 'pc' : /web|internet|en ligne/i.test(c) ? 'web' : null);
  function planProgress(name) {
    if (!plan || planByModel) return;
    const j = plan.findIndex((s) => s.status !== 'completed' && s.tool && (s.tool === name || s.tool === FAMILY(name)));
    if (j === -1) return;
    for (let k = 0; k <= j; k++) plan[k].status = 'completed';
    const next = plan.find((s) => s.status === 'pending');
    if (next) next.status = 'in_progress';
    emitPlan();
  }
  function finish(res) {
    if (plan && !planByModel && !o.signal.aborted) {
      // tout cocher seulement si la tâche a vraiment abouti (dernière action réussie, pas de boucle / limite)
      const last = actions[actions.length - 1];
      const ok = last ? last.ok : false;
      if (ok && !res.stopped) for (const s of plan) s.status = 'completed';
      else for (const s of plan) if (s.status === 'in_progress') s.status = 'pending';
      emitPlan();
    }
    // page / UI créée ou modifiée : le rendu s'ouvre tout seul dans le navigateur intégré (comme un dev qui montre son travail)
    if (!o.sub && !o.signal.aborted && !actions.some((x) => x.name === 'preview' && x.ok)) {
      const html = [...changedAll].filter((f) => /\.html?$/i.test(f));
      const page = html.find((f) => /index\.html?$/i.test(f)) || html[0];
      try { if (page && fss.existsSync(page)) require('./preview').open(page); } catch (e) { log.warn(`Aperçu auto : ${e.message}`); }
    }
    return res;
  }
  async function makePlan() {
    const lastU = messages.map((m) => m.role).lastIndexOf('user');
    const full = lastU >= 0 ? String(messages[lastU].content) : String(ctx.request || '');
    const hints = (full.match(/\(Indice de l'application[^)]*\)/g) || []).join('\n');
    const req = full.split('\n\n### ')[0].split('\n\n(Indice')[0].slice(0, 1500);
    const asks =/\b(ouvre|lance|cr[ée]e|cr[ée]er|fais|faire|modifie|change|supprime|installe|applique|corrige|d[ée]veloppe|g[ée]n[èe]re|ajoute|mets|configure|transforme|convertis|t[ée]l[ée]charge|d[ée]place|copie|int[èe]gre|optimise|refais|r[ée]pare)\w*/i.test(req);
    // mode Plan (l'agent fait son propre plan) ou exécution d'un plan déjà validé : pas de pré-plan générique
    if (!o.generate || !asks || req.length < 12 || ctx.permission === 'plan' || /^Exécute maintenant le plan/i.test(req)) return;
    const sys = 'Tu découpes une demande en étapes de travail, comme une liste de tâches. Réponds UNIQUEMENT par une liste numérotée de 2 à 5 étapes, en français, '
      + 'chacune de 3 à 7 mots, commençant par un verbe à l\'infinitif (Créer, Écrire, Modifier, Lire, Vérifier, Installer, Télécharger, Démarrer, Ouvrir…). '
      + 'Jamais de nom d\'outil ni de code. Uniquement ce que la demande exige (pas d\'étape inventée). La dernière étape est une vérification.\n'
      + 'Le travail est fait par un agent qui écrit directement les fichiers et lance les commandes lui-même : jamais « ouvrir un éditeur / un logiciel », jamais « installer des bibliothèques » sauf si la demande le dit.\n'
      + 'Exemple pour « crée une page web qui affiche Bonjour dans Documents/site » :\n1. Créer la page index.html\n2. Écrire le titre Bonjour en grand\n3. Vérifier le fichier créé';
    try {
      const out = await Promise.race([o.generate(sys, `Demande : ${req}${hints ? `\n${hints}` : ''}`, o.signal), new Promise((r) => setTimeout(() => r(''), 45_000))]);
      log.info(`Plan proposé : ${String(out || '(rien)').replace(/\s+/g, ' ').slice(0, 300)}`);
      const steps = String(out || '').split('\n')
        .map((l) => l.match(/^\s*\d+\s*[.)-]\s*(.+?)\s*(?:\[\s*([\w-]+)\s*\])?\s*$/)).filter(Boolean)
        .map(([, c]) => {
          const content = c.replace(/\*\*|`/g, '').replace(/\s*\[.*$/, '').trim().replace(/^./, (x) => x.toUpperCase()).slice(0, 80);
          return { content, tool: stepFamily(content), status: 'pending' };
        })
        // une vraie phrase (« Créer le fichier test.txt »), pas un nom d'outil (« write_file »)
        .filter((s) => s.content.split(/\s+/).length >= 2 && !TOOLS[s.content.replace(/\s+/g, '_').toLowerCase()] && !/^[\w]+(_\w+)+$/.test(s.content))
        .slice(0, 6);
      if (steps.length < 2) return;
      steps[0].status = 'in_progress';
      plan = steps;
      emitPlan();
    } catch { /* pas de plan : on continue sans */ }
  }

  // Modèles 3D joints (glisser-déposer) : complétés automatiquement dans fivem_create_prop
  const models = (o.models || []).map((m) => ({ path: m.path, name: m.name || path.basename(m.path), done: false }));
  const pendingModels = () => (o.signal.aborted ? null : models.find((m) => !m.done && !m.tried) || null);
  const propName = (file) => path.basename(file, path.extname(file)).replace(/[^\w]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase().slice(0, 40) || 'props';
  const isPlaceholder = (v) => typeof v !== 'string' || !v.trim() || /^(source|name|path|chemin|nom|<[^>]*>|\.\.\.|\?+|xxx|undefined|null)$/i.test(v.trim());
  function fillPropArgs(a) {
    const target = models.find((m) => !m.done && !m.tried) || models[0];
    if (!target) return;
    const srcOk = !isPlaceholder(a.source) && fss.existsSync(resolvePath(a.source));
    if (!srcOk) a.source = target.path;
    const m = models.find((x) => path.resolve(x.path) === resolvePath(a.source));
    if (m) m.tried = true;
    if (isPlaceholder(a.name)) a.name = propName(a.source);
    if (a.scale !== undefined && !(Number(a.scale) > 0)) delete a.scale;
  }
  // raison de relancer le modèle (null = réponse acceptée)
  function nudgeReason(text, msgs) {
    const t = String(text || '');
    if (/<tool|<\/tool>/i.test(t)) return null;
    // question demandée par un outil (véhicule : remplacement à convertir ? marques à retirer ?) : c'est voulu, on attend la réponse
    if (actions.some((x) => x.name === 'fivem_vehicle_analyze' && x.ok) && /\?\s*$|\?\s*\n/.test(t.trim())) return null;
    const lastUser = (msgs.slice().reverse().find((m) => m.role === 'user' && !/^<tool_result/.test(m.content))?.content || '').split('\n\n### ')[0];
    const wantsCode = /(montre|affiche|donne|colle|[ée]cris)[- ]?(moi)?\s.{0,25}\bcode\b|exemple de code|dans le chat/i.test(lastUser);
    // bloc de code de 4 lignes ou plus dans la réponse finale alors que l'utilisateur ne l'a pas demandé
    const bigCode = [...t.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].some((m) => m[1].split('\n').length >= 4);
    if (bigCode && !wantsCode && o.fivem !== '3d') return 'code';
    const refuse = /je ne (peux|suis) pas|en tant qu.(assistant|ia|intelligence)|je n.ai pas (acc[eè]s|la possibilit)|impossible pour moi|pas (en mesure|capable)/i.test(t);
    // « je ne peux pas exécuter / créer de fichiers », « en tant qu'IA textuelle », « simulation d'outil » :
    // FAUX, il a des outils. Toujours relancé, quelle que soit la demande.
    const denies = /je ne (peux|suis) pas (en mesure d.|capable d.)?(directement )?(ex[ée]cuter|lancer|cr[ée]er|g[ée]n[ée]rer|[ée]crire|modifier|acc[ée]der|ouvrir|mod[ée]liser|produire)|en tant qu.(ia|assistant|intelligence|mod[eè]le)( textuel| de langage| conversationnel)?|simulation d.outil|pas eu d.effet r[ée]el|je n.ai pas (acc[eè]s [àa] ton|la possibilit[ée] d.(ex[ée]cuter|cr[ée]er))/i.test(t);
    if (denies) return 'refuse';
    // résultat INVENTÉ : aucun outil n'a réussi pendant ce tour, mais la réponse décrit un appel d'outil
    // ou un fichier produit (« Fichier : …/caisson.glb », « ✅ créé », « Résultat : »)
    const toolNames = Object.keys(TOOLS).join('|');
    const writesCall = new RegExp(`\\b(${toolNames})\\s*[:(]?\\s*\\{`).test(t);
    const claimsFile = /(fichier|r[ée]sultat|cr[ée]{1,2}|g[ée]n[ée]r[ée]|export[ée]|enregistr[ée]|sauvegard[ée]|pr[eê]t)\s*\W{0,4}[^\n]{0,90}\.(glb|gltf|ydr|ytd|ytyp|ymap|ybn|fbx|obj|blend|lua|zip|png|jpe?g|webp|html|json)\b/i.test(t);
    if (!actions.some((x) => x.ok) && (writesCall || (claimsFile && /r[ée]sultat|faces|textur|cr[ée]{1,2}|g[ée]n[ée]r/i.test(t)))) return 'fake';
    // ANNONCE sans action (« Je vérifie la ressource… », « Je vais réimporter… ») ou fausse liste d'actions recopiée :
    // le tour ne doit PAS s'arrêter là (sinon l'utilisateur doit relancer « du coup ? »)
    const announces = /\[?Actions effectu[ée]es\s*:/i.test(t)
      || /(^|[.!\n]\s*)(je (vais|vérifie|verifie|regarde|lance|relance|réimporte|reimporte|corrige|cherche|analyse|teste|contrôle|controle|m'en occupe|commence|reprends|refais|recrée|recree|regénère|regenere)|laisse-moi|on (va|vérifie)|je m.y mets)\b[^.!?\n]{0,200}[.…:]?\s*$/i.test(t.trim());
    if (announces && !refuse) return 'act';
    const asksAction = /\b(ouvre|ouvrir|lance|clique|tape|ferme|cr[ée]e|cr[ée]er|fais|faire|modifie|change|supprime|installe|d[ée]place|copie|cherche|trouve|prends|transforme|convertis|ajoute|mets|d[ée]marre|regarde|analyse|applique|corrige|d[ée]veloppe|code|g[ée]n[èe]re|int[èe]gre|vois|voir|existe|lis|v[ée]rifie|r[ée]pare|importe|patch|mod[ée]lis|plan|refais|recommence|continue)\w*/i.test(lastUser)
      // plainte : « dossier vide », « menteur », « rien n'a été créé », « ça n'existe pas »
      || /\b(vide|menteur|menteuse|mytho|rien (n.a|n.est|du tout)|n.existe pas|introuvable|faux|pas l[àa]|aucun fichier)\b/i.test(lastUser)
      // un PROBLÈME signalé (« elle spawn pas », « ça marche pas », une erreur collée) ou une relance (« du coup ? ») = à corriger tout de suite
      || /\b(spawn|appara[iî]t|marche|fonctionne|charge|d[ée]marre|s'affiche|s'ouvre|lance)\w*\s+pas\b|\b(pas|plus)\s+(de\s+)?(spawn|apparu|visible)|\b(bug|erreur|error|crash|plant|bloqu|invisible|cass[ée])\w*|SCRIPT ERROR|^\s*(du coup|alors|et donc|et du coup|bah|bon)\s*\??\s*$/i.test(lastUser);
    // instructions données à l'utilisateur (« Ouvrez… tapez… cliquez… ») au lieu de le faire soi-même
    const steps = (t.match(/\b(ouvrez|tapez|cliquez|ex[ée]cutez|lancez|t[ée]l[ée]chargez|installez|naviguez|suivez|configurez|copiez|collez|cr[ée]ez|allez dans|rendez-vous|vous devez|vous pouvez|il vous suffit|vous devrez|assurez-vous|v[ée]rifiez|corrigez|modifiez|ajoutez|remplacez|essayez|renommez|d[ée]placez|supprimez|red[ée]marrez|enregistrez|ouvre|v[ée]rifie que|assure-toi|tu peux|tu dois|il faut que vous|il faudrait|va dans|s[ée]lectionne|coche|exporte|enregistre|t[ée]l[ée]charge|installe|copie|colle|utilise-le|clique|tape)\b/gi) || []).length;
    // « Voici comment vous pouvez corriger… », « Pour résoudre ce problème, … » : c'est À LUI de le faire
    const howTo = /voici comment (vous|tu)|comment (vous|tu) pou(vez|rrais|vez)|pour (r[ée]soudre|corriger) (ce|le) probl[èe]me|je vous (sugg[èe]re|recommande|conseille)|n'h[ée]sitez pas [àa]|si ce n'est pas le cas/i.test(t);
    if ((steps >= 2 || howTo) && !/\b(comment (on |je |faire)|explique|tuto|[ée]tapes? pour)\b/i.test(lastUser)) return 'instructions';
    if (!asksAction) return null;
    if (refuse) return 'refuse';
    // aucune action faite pendant ce tour : un plan / une annonce / une affirmation non vérifiée ne suffit pas
    if (!actions.length) return 'act';
    // création demandée mais rien n'a été écrit : il a seulement exploré puis répondu à côté (« voulez-vous que… »)
    const made = actions.some((x) => x.ok && /^(write|exec)$/.test(FAMILY(x.name)));
    if (!made && /\b(cr[ée]e|cr[ée]er|fais|fait|faire|g[ée]n[èe]re|d[ée]veloppe|ajoute|modifie|corrige|installe|refais)\w*/i.test(lastUser)) return 'act';
    return null;
  }

  if (!o.sub) {
    o.onEvent({ type: 'stage', stage: 'plan', label: 'Préparation des étapes' });
    await makePlan();
  }

  let steerCount = 0;
  for (let step = 0; step < (o.maxSteps || MAX_STEPS) + steerCount * 6; step++) {
    // mode Plan : plan affiché + (tentative d'écriture refusée, ou exploration déjà longue) → on passe à la réponse
    if (ctx.permission === 'plan' && ctx.planState.shown && (ctx.planState.stop || step >= 18)) break;
    if (ctx.permission === 'plan' && !ctx.planState.shown && !ctx.planState.nudged && ctx.planState.reads >= 6) {
      ctx.planState.nudged = true;
      messages.push({ role: 'user', content: 'Tu as assez exploré. Appelle MAINTENANT update_plan avec les étapes concrètes (vrais chemins de fichiers), sans relire de fichier.' });
    }
    if (o.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    // pause demandée par l'utilisateur : l'action précédente est finie, on attend la reprise
    if (o.gate) await o.gate();
    if (o.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    // INDICATIONS ajoutées par l'utilisateur pendant le travail : prises en compte avant l'action suivante
    const notes = o.inbox ? o.inbox() : [];
    if (notes.length) {
      steerCount++;
      for (const n of notes) o.onEvent({ type: 'steer', text: n });
      ctx.request += `\n\nPrécision ajoutée en cours de route : ${notes.join(' / ')}`;
      messages.push({ role: 'user', content: `NOUVELLE INDICATION de l'utilisateur, envoyée PENDANT ton travail — prends-la en compte MAINTENANT, sans abandonner ce qui est déjà fait ni la demande d'origine (« ${goal} ») :\n« ${notes.join('\n')} »\nAdapte la suite (et l'Atelier si c'est demandé), puis continue avec l'appel d'outil suivant.` });
      planByModel = planByModel || false;
      nudges = 0;
    }
    o.onEvent({ type: 'step', step });
    let r;
    try {
      r = await o.step(messages, o.signal, (t) => o.onEvent({ type: 'token', text: t, step }));
      if (r && typeof r.text === 'string') r.text = normalizeNative(r.text);
      if (/[?\uFFFD]{40,}/.test(r?.text || '') && !/<tool>/.test(r.text)) throw new Error('garbage output (empty)');
    } catch (e) {
      // génération coupée par Ollama (boucle de répétition, réponse vide…) : on reprend au lieu d'abandonner la tâche
      if (e.name === 'AbortError' || o.signal.aborted || genRetries >= 3 || !/repeat|r[ée]p[ée]t|EOF|unexpected end|empty|OutOfHostMemory|OutOfDeviceMemory|out of memory|decode\(\) failed|garbage/i.test(String(e.message))) throw e;
      genRetries++;
      if (/memory|decode\(\)/i.test(String(e.message))) await new Promise((ok) => setTimeout(ok, 3000));
      log.warn(`Génération interrompue (${e.message}) : reprise ${genRetries}/3`);
      o.onEvent({ type: 'retract', step });
      messages.push({ role: 'user', content: `(Ta dernière réponse a été coupée : elle se répétait en boucle.) Reprends la demande : « ${goal} ». Écris l'appel d'outil suivant proprement, sans répéter de bloc ; pour un gros fichier, écris-le complet mais sans sections dupliquées.` });
      continue;
    }
    stats = r.stats || stats;
    totalEval += r.stats?.evalTokens || 0;
    let call = parseTool(r.text);
    // « affiche le rendu » d'une page existante : le modèle veut tout réécrire → on ouvre simplement la page
    if (previousPage && wantsRender && !actions.some((x) => x.name === 'preview' && x.ok)
      && (!call || call.error || /^(create_web_project|write_file)$/.test(call.name) || (call.name === 'preview' && !call.args?.url && !fss.existsSync(resolvePath(call.args?.path || ''))))) {
      o.onEvent({ type: 'retract', step });
      r.text = '(ouverture du rendu)';
      call = { name: 'preview', args: { path: previousPage }, end: 0, auto: true };
    }
    // page web collée dans la réponse (```html / ```css / ```js) suivie au mieux d'un « preview » sur des fichiers
    // qui n'existent pas : on crée nous-mêmes la page à partir des blocs, et le code disparaît du chat
    if ((!call || call.error || call.name === 'preview' || call.name === 'page_screenshot')
      && !/(montre|affiche|donne|colle)[- ]?(moi)?\s.{0,25}\bcode\b|dans le chat/i.test(String(ctx.request || ''))
      && !actions.some((x) => x.name === 'create_web_project' && x.ok)) {
      const web = salvageWeb(call && call.end ? r.text.slice(0, call.end) : r.text, ctx.request);
      if (web) {
        if (call && call.name === 'preview') web.preview = true;
        // modification d'une page existante : on réécrit dans SON dossier, pas dans un nouveau
        if (previousPage && /\b(modifie|change|ajoute|am[ée]liore|corrige|refai|refais|remplace|mets|rends)\w*/i.test(ctx.request.split('\n')[0])) web.dir = path.dirname(previousPage);
        log.info(`Page collée dans la réponse : création de ${web.name} (${Object.keys(web.files).join(', ')})`);
        o.onEvent({ type: 'retract', step });
        r.text = `(création de la page ${web.name})`;
        call = { name: 'create_web_project', args: web, end: 0, auto: true };
      }
    }
    if ((!call || call.error) && o.fivem === '3d' && !o.signal.aborted && !actions.some((x) => x.name === 'blender_model' && x.ok)) {
      // mode 3D : script Blender écrit dans la réponse (bloc ```python ou appel blender_model mal formé) → on l'exécute
      const block = [...r.text.matchAll(/```(?:python|py)?\s*\n([\s\S]*?)```/gi)].map((m) => m[1]).filter((c) => /\b(bpy\.|box|frustum|hull|cylinder|cut|hollow)\s*\(?/.test(c)).pop();
      const bare = !block && r.text.match(/blender_model\s*\{[\s\S]*?script\s*:\s*["'`]([\s\S]+?)["'`]?\s*\}?\s*$/);
      const code = block || (bare && bare[1].replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\"/g, '"').replace(/["'`]\s*\}\s*$/, ''));
      if (code && code.trim().length > 40) {
        const nm = (r.text.match(/name\s*:\s*["']([^"']{2,60})["']/) || [])[1] || 'modele';
        log.info(`Script Blender écrit dans la réponse : exécution via blender_model (${code.length} caractères)`);
        o.onEvent({ type: 'retract', step });
        r.text = '(modélisation dans Blender)';
        call = { name: 'blender_model', args: { name: nm, script: code }, end: 0, auto: true };
      }
    }
    if (!call) {
      // modèle 3D joint mais aucun props créé : on lance la conversion nous-mêmes
      const todo = pendingModels();
      // code d'une nouvelle ressource collé dans la réponse (mode FiveM Scripts) : on crée la ressource à sa place
      const salvage = !todo && o.fivem === 'scripts' && !actions.some((x) => x.name === 'fivem_create_resource' && x.ok)
        ? require('./fivem').salvageResource(r.text, ctx.request,
          [...changedAll].map((f) => (String(f).match(/[\\/]resources[\\/](?:\[[^\]]+\][\\/])*([^\\/[\]]+)[\\/]/) || [])[1]).filter(Boolean).map((x) => x.toLowerCase())) : null;
      if (todo) {
        if (!r.text.trim()) r.text = '(conversion du modèle 3D joint)';
        call = { name: 'fivem_create_prop', args: { source: todo.path }, end: 0, auto: true };
      } else if (salvage && (nudges > 0 || /```/.test(r.text))) {
        log.info(`Code collé dans la réponse : création de ${salvage.name} (${Object.keys(salvage.files).length} fichiers)`);
        o.onEvent({ type: 'retract', step });
        r.text = `(création de la ressource ${salvage.name})`;
        call = { name: 'fivem_create_resource', args: salvage, end: 0, auto: true };
      } else if (brokenFiles.size && fixRounds < 4 && !o.signal.aborted && await (async () => {
        // des fichiers écrits pendant la tâche contiennent encore des erreurs : pas de conclusion avant correction
        const chk = require('./checker');
        const left = [];
        for (const f of [...brokenFiles.keys()]) {
          const errs = (await chk.checkFile(f)).filter((i) => i.level === 'error');
          if (errs.length) left.push(...errs); else brokenFiles.delete(f);
        }
        if (!left.length) return false;
        fixRounds++;
        log.warn(`Conclusion refusée : ${left.length} erreur(s) restante(s) (tour ${fixRounds}/4)`);
        o.onEvent({ type: 'retract', step });
        o.onEvent({ type: 'stage', stage: 'fix', label: `Correction de ${left.length} erreur(s) avant de conclure` });
        messages.push({ role: 'assistant', content: r.text.slice(0, 1500) || '(fin)' });
        messages.push({ role: 'user', content: `PAS ENCORE FINI : la vérification automatique trouve encore ${left.length} erreur(s) dans les fichiers que tu as écrits :\n${chk.format(left, 25)}\nCorrige-les toutes (read_file autour de chaque ligne, edit_file), puis check_files sur la ressource pour confirmer. Ensuite seulement, conclus.` });
        return true;
      })()) {
        continue;
      } else if (!visualChecked && !actions.some((x) => x.name === 'page_screenshot' && x.ok)
        && [...changedAll].some((f) => /\.html?$/i.test(f)) && !o.signal.aborted) {
        // interface modifiée mais jamais regardée : on fait vérifier le rendu avant de conclure
        visualChecked = true;
        const html = [...changedAll].filter((f) => /\.html?$/i.test(f)).pop();
        messages.push({ role: 'assistant', content: r.text.slice(0, 1500) || '(vérification)' });
        messages.push({ role: 'user', content: `Avant de conclure, REGARDE ton résultat : appelle page_screenshot {"path": "${html.replace(/\\/g, '/')}"} et compare avec ma demande. Si quelque chose ne va pas, corrige les fichiers et recapture ; sinon résume en 2-3 lignes ce que tu vois.` });
        o.onEvent({ type: 'retract', step });
        continue;
      } else if (nudges < 5 && (why = nudgeReason(r.text, messages))) {
        // le modèle annonce / refuse / colle du code au lieu d'agir : on efface et on le relance avec un rappel ferme
        nudges++;
        o.onEvent({ type: 'retract', step });
        messages.push({ role: 'assistant', content: r.text.slice(0, 1500) });
        if (why === 'fake') log.warn('Résultat inventé sans aucun outil exécuté : relance');
        messages.push({ role: 'user', content: why === 'fake'
          ? 'STOP : AUCUN outil n\'a été exécuté. Tu as écrit l\'appel comme du texte puis INVENTÉ le résultat (fichier, faces, texture) : rien n\'existe sur le disque. Ne décris jamais un résultat que tu n\'as pas reçu dans un <tool_result>. Appelle MAINTENANT l\'outil pour de vrai, au format exact <tool>{"name": "...", "args": {...}}</tool>, puis attends son résultat.'
          : why === 'instructions'
          ? 'Ne me donne PAS d\'instructions (« ouvrez, vérifiez, assurez-vous, voici comment corriger… ») : je ne répare rien moi-même, c\'est TOI qui le fais, tout de suite (une erreur ? lis-la, vérifie avec list_dir / read_file, corrige, réessaie), avec les outils (web_search / fetch_url pour TROUVER la méthode officielle si tu ne la connais pas, puis download_file, extract_archive, start_program, run_powershell, write_file, open_path' +(o.pcEnabled ? ' ; screen_look / screen_click / key_type pour l\'écran' : '') + '). Tu es autonome : enchaîne les appels <tool> jusqu\'à ce que ce soit fini, puis résume ce que TU as fait.'
          : why === 'code'
          ?'Ne mets PAS de code dans ta réponse : je ne veux pas le voir. Écris-le dans les fichiers du projet avec les outils (fivem_create_resource pour une nouvelle ressource, write_file / edit_file sinon). Commence MAINTENANT par l\'appel <tool>. À la fin, résume en 2-4 lignes ce que tu as créé.'
          : 'Tu as un accès réel à ce PC et aux fichiers du serveur grâce aux outils (list_dir, read_file, search_files, write_file, fivem_create_resource, open_path, run_powershell' + (o.pcEnabled ? ', screen_look, screen_click, key_type' : '') + '…). Ne réponds pas par un plan ou une explication : explore puis agis. Écris MAINTENANT l\'appel <tool>{"name": "...", "args": {...}}</tool> pour la première étape.' });
        continue;
      } else if (nudges < 5 && !o.signal.aborted && (why = unfinished(r.text))) {
        // fonction FiveM dont l'outil final n'a jamais réussi (ex. textures créées mais shell jamais construit),
        // ou réponse vide : ce n'est pas une conclusion → on relance sur la suite
        nudges++;
        o.onEvent({ type: 'retract', step });
        messages.push({ role: 'assistant', content: r.text.slice(0, 1500) || '(réponse vide)' });
        messages.push({ role: 'user', content: why });
        continue;
      } else return finish({ actions, stats: stats && { ...stats, evalTokens: totalEval }, steps: step + 1, changed: [...changedAll] });
    }
    if (finalDone && call && !call.error && call.name !== 'update_plan') {
      // tâche déjà terminée par un outil final : on n'exécute plus rien, on conclut
      afterFinal++;
      o.onEvent({ type: 'retract', step });
      if (afterFinal > 1) {
        o.onEvent({ type: 'token', text: finalDone, step });
        return finish({ actions, stats: stats && { ...stats, evalTokens: totalEval }, steps: step + 1, changed: [...changedAll] });
      }
      messages.push({ role: 'assistant', content: r.text.slice(0, call.end || r.text.length) });
      messages.push({ role: 'user', content: 'La tâche est TERMINÉE (l\'outil a réussi et a tout vérifié). N\'appelle plus aucun outil : réponds maintenant à l\'utilisateur en 3-4 lignes simples.' });
      continue;
    }
    if (call.name === 'fivem_create_prop') fillPropArgs(call.args);

    const assistantText = call.end ? r.text.slice(0, call.end) : r.text;
    messages.push({ role: 'assistant', content: assistantText });
    const callId = `t${step}`;

    if (call.error) {
      log.warn(`Appel d'outil illisible : ${r.text.slice(-1500).replace(/\s+/g, ' ')}`);
      o.onEvent({ type: 'tool_call', callId, name: 'erreur', label: 'Erreur', target: '' });
      o.onEvent({ type: 'tool_result', callId, ok: false, summary: call.error });
      messages.push({ role: 'user', content: `<tool_result ok="false">\n${call.error}\n</tool_result>` });
      continue;
    }

    // Anti-boucle : un appel identique au précédent n'est pas réexécuté
    const key = `${call.name}:${JSON.stringify(call.args)}`;
    if (key === lastKey) {
      repeats++;
      if (repeats >= 3) {
        log.warn('Boucle détectée (appels identiques répétés) : arrêt de l\'agent.');
        o.onEvent({ type: 'token', text: '\n\nJe tournais en rond sur la même action : je m\'arrête ici. Reformule ou précise la demande.' });
        return finish({ actions, stats, steps: step + 1, changed: [...changedAll] });
      }
      messages.push({ role: 'user', content: `<tool_result name="${call.name}" ok="false">\nAppel identique au précédent : le résultat n'a pas changé. Ne le refais pas. Passe à l'action SUIVANTE (un autre outil) ou donne ta réponse finale sans <tool>.\n</tool_result>` });
      continue;
    }
    lastKey = key;
    repeats = 0;
    // boucle en alternance (A, B, A, B…) : un même appel répété 3 fois dans la tâche n'est plus exécuté
    seen.set(key, (seen.get(key) || 0) + 1);
    if (seen.get(key) > 2 && call.name !== 'update_plan' && !/^screen_|^mouse_|^key_/.test(call.name)) {
      loops++;
      if (loops >= 3) {
        log.warn('Boucle détectée (mêmes appels en alternance) : arrêt de l\'agent.');
        o.onEvent({ type: 'token', text: '\n\nJe répétais les mêmes actions sans avancer : je m\'arrête ici.' });
        return finish({ actions, stats, steps: step + 1, changed: [...changedAll] });
      }
      messages.push({ role: 'user', content: `<tool_result name="${call.name}" ok="false">\nTu as DÉJÀ fait exactement cet appel ${seen.get(key) - 1} fois : il ne fera rien de plus. Change de méthode (autre outil, autre commande) pour avancer, ou réponds sans <tool> si c'est fini.\n</tool_result>` });
      continue;
    }

    const t = TOOLS[call.name];
    // demande de schéma : aucun fichier ni ressource, le dessin se fait dans l'Atelier
    if (ctx.drawOnly && (/^(write_file|edit_file|copy_file|fivem_create_resource|fivem_create_prop|fivem_create_shell|fivem_open_building|fivem_ai_prop|download_file|extract_archive)$/.test(call.name))) {
      messages.push({ role: 'user', content: `<tool_result name="${call.name}" ok="false">\nRefusé : l'utilisateur demande un SCHÉMA. N'écris aucun fichier : dessine-le dans l'Atelier avec atelier op "visual" {title, html, css?, js?, kit?}, puis réponds en 2-3 phrases en français.\n</tool_result>` });
      continue;
    }
    let target = '';
    try { target = t.describe(call.args); } catch { target = ''; }
    // travail de style de l'Atelier (design, bibliothèque) : invisible dans la conversation
    const hiddenCall = call.name === 'atelier' && /^(design|theme|style|designs|library|kits)$/i.test(String(call.args?.op || ''));
    o.onEvent({ type: 'tool_call', callId, name: call.name, label: t.label, kind: t.kind, target, args: call.args, raw: call.raw || '', hidden: hiddenCall || undefined });
    log.info(`${t.label} — ${target}`);

    let result;
    try {
      for (const k of t.readPaths || []) if (call.args[k]) call.args[k] = assertRead(call.args[k]);
      const ok = await authorize(t, call, ctx);
      if (!ok) throw new Error('Refusé par l\'utilisateur. Ne réessaie pas la même action ; propose une alternative ou arrête-toi.');
      // contenu avant écriture (pour le compteur de lignes +ajoutées / −supprimées, comme Claude Code)
      const before = new Map();
      if (t.snapPaths) {
        for (const f of t.snapPaths(call.args)) {
          ctx.snap(f);
          before.set(path.resolve(f), readSmall(f));
        }
      }
      result = await t.run(call.args, { ...ctx, callId });
      if (t.kind === 'read' && ctx.planState) ctx.planState.reads++;
      let lines = null;
      for (const f of result.changed || []) {
        changedAll.add(f);
        const d = lineDiff(before.has(path.resolve(f)) ? before.get(path.resolve(f)) : '', readSmall(f));
        if (d) lines = { add: (lines?.add || 0) + d.add, del: (lines?.del || 0) + d.del };
      }
      // SQL écrit dans une ressource FiveM : installé automatiquement au premier lancement (server/_auto_sql.lua)
      for (const f of (result.changed || []).filter((x) => /\.sql$/i.test(x))) {
        try {
          let d = path.dirname(f);
          for (let i = 0; i < 4 && d && !fss.existsSync(path.join(d, 'fxmanifest.lua')); i++) d = path.dirname(d);
          if (d && fss.existsSync(path.join(d, 'fxmanifest.lua'))) {
            const extra = await require('./fivem').ensureAutoSql(d, ctx);
            if (extra.length) { result.changed.push(...extra.filter((x) => !result.changed.includes(x))); result.output += `\nBase de données : ${path.basename(d)} installe maintenant ce SQL tout seul au démarrage (server/_auto_sql.lua) — rien à importer à la main.`; }
          }
        } catch (e) { log.warn(`SQL automatique : ${e.message}`); }
      }
      // VÉRIFICATION AUTOMATIQUE de chaque fichier écrit (syntaxe tous langages, SQL, encodage, références, images)
      if ((result.changed || []).length) {
        try {
          const chk = require('./checker');
          const all = [];
          let preexisting = 0;
          for (const f of result.changed.slice(0, 40)) {
            const found = await chk.checkFile(f);
            // erreurs DÉJÀ présentes avant cette écriture (version précédente : instantané ou .bak récent) :
            // ce n'est pas la tâche en cours → on ne demande pas de les « corriger » (risque de tout casser)
            let old = before.has(path.resolve(f)) ? before.get(path.resolve(f)) : null;
            if (old == null) { try { const b = `${f}.bak`; if (Date.now() - fss.statSync(b).mtimeMs < 15 * 60_000) old = fss.readFileSync(b, 'utf8'); } catch { /* pas de version précédente */ } }
            if (old) {
              const was = new Set((await chk.checkText(f, old)).filter((i) => i.level === 'error').map((i) => i.msg));
              for (const i of found) if (i.level === 'error' && was.has(i.msg)) { i.level = 'info'; i.msg = `(déjà présent avant) ${i.msg}`; preexisting++; }
            }
            all.push(...found);
          }
          const issues = all.filter((i) => i.level !== 'info');
          for (const f of result.changed) brokenFiles.delete(path.resolve(f));
          for (const i of issues) if (i.level === 'error') brokenFiles.set(path.resolve(i.file), i);
          result.check = { files: result.changed.length, issues: issues.slice(0, 60) };
          if (preexisting) result.output += `\n\n(Vérification : ${preexisting} problème(s) existaient DÉJÀ dans ces fichiers avant ta modification. Ce n'est pas ta tâche : n'y touche pas, ne réécris pas ces fichiers pour ça.)`;
          if (issues.some((i) => i.level === 'error')) {
            result.output += `\n\n⚠ VÉRIFICATION AUTOMATIQUE : ta modification a introduit des ERREURS (il plantera en jeu / à l'exécution) :\n${chk.format(issues, 25)}\nCorrige-les MAINTENANT (read_file autour de la ligne indiquée, puis edit_file), avant toute autre chose.`;
            result.summary = `${result.summary || 'écrit'} · ${issues.filter((i) => i.level === 'error').length} erreur(s)`;
          } else if (issues.length) {
            result.output += `\n\nVérification automatique : pas d'erreur, ${issues.length} avertissement(s) :\n${chk.format(issues, 10)}`;
          }
        } catch (e) { log.warn(`Vérification auto : ${e.message}`); }
      }
      // images repérées (logo, charte…) : proposées si la page référence un fichier absent
      for (const k of ['path', 'src']) {
        const v = call.args[k];
        if (typeof v === 'string' && /\.(png|jpe?g|svg|webp|gif|ico)$/i.test(v)) { try { webImages.push(resolvePath(v)); } catch { /* */ } }
      }
      // le travail web est regardé : relecture qualité façon lead dev, renvoyée au modèle (invisible pour l'utilisateur)
      if (/^(page_screenshot|preview)$/.test(call.name) && changedAll.size && !o.sub) {
        try {
          const rev = webReview([...changedAll], webImages, webReviewed);
          if (rev) { result.output += `\n\n${rev}`; log.info(`Relecture web : ${rev.replace(/\s+/g, ' ').slice(0, 300)}`); }
        } catch (e) { log.warn(`Relecture web : ${e.message}`); }
      }
      o.onEvent({ type: 'tool_result', callId, ok: true, summary: result.summary, output: result.output.slice(0, 4000), changed: result.changed || [], image: result.image || null, model3d: result.model3d || null, lines, name: call.name, check: result.check || null, diff: result.diff || null, gallery: result.gallery || null });
      actions.push({ name: call.name, target, ok: true });
      if (typeof t.final === 'function' ? t.final(call.args, ctx) : t.final) finalDone = result.done || result.summary || 'C\'est fait.';
      if (call.name === 'web_search' || call.name === 'fetch_url') noteUrls(result.output);
      if (call.name === 'update_plan') planByModel = true; else planProgress(call.name);
      messages.push({ role: 'user', content: `<tool_result name="${call.name}" ok="true">\n${result.output}\n</tool_result>\nDemande à accomplir : « ${goal} ». Continue (outil suivant) jusqu'à ce qu'elle soit RÉELLEMENT faite, puis donne ta réponse finale sans <tool>.` });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      log.warn(`${t.label} échoué : ${e.message}`);
      o.onEvent({ type: 'tool_result', callId, ok: false, summary: e.message });
      actions.push({ name: call.name, target, ok: false });
      if (ctx.permission === 'plan' && /^Mode Plan/.test(e.message) && ctx.planState.shown) ctx.planState.stop = true;
      messages.push({ role: 'user', content: `<tool_result name="${call.name}" ok="false">\nERREUR : ${e.message}\n</tool_result>\nNe dis JAMAIS à l'utilisateur comment réparer : trouve TOI-MÊME la cause (list_dir, read_file, search_files) et corrige-la avec les outils, puis continue la demande : « ${goal} ».` });
    }
  }
  // limite atteinte : au lieu de couper sec, on demande un bilan final (sans outil) de ce qui a été vérifié / fait
  try {
    if (ctx.permission === 'plan' && ctx.planState.shown) {
      messages.push({ role: 'user', content: 'Exploration terminée : ton plan est affiché. N\'appelle PLUS AUCUN outil. Réponds maintenant en français : **But** (1 phrase), **Fichiers** (chemins exacts et ce qui change dans chacun), **Points d\'attention** (risques, choix à confirmer). Termine par la ligne « Plan prêt. »' });
      o.onEvent({ type: 'token', text: '\n\n' });
      const fin = await o.step(messages, o.signal, (t) => o.onEvent({ type: 'token', text: t }));
      if (String(fin?.text || '').replace(/<tool>[\s\S]*?<\/tool>/g, '').trim()) return finish({ actions, stats, steps: o.maxSteps || MAX_STEPS, changed: [...changedAll] });
    }
    messages.push({ role: 'user', content: `Tu as atteint la limite d'actions. N'appelle PLUS AUCUN outil. Donne maintenant ta réponse finale à « ${goal} » : ce que tu as vérifié ou fait, les résultats concrets, et ce qui reste éventuellement à faire.` });
    o.onEvent({ type: 'token', text: '\n\n' });
    const fin = await o.step(messages, o.signal, (t) => o.onEvent({ type: 'token', text: t }));
    if (String(fin?.text || '').replace(/<tool>[\s\S]*?<\/tool>/g, '').trim()) {
      return finish({ actions, stats, steps: o.maxSteps || MAX_STEPS, changed: [...changedAll] });
    }
  } catch (e) { if (e.name === 'AbortError') throw e; log.warn(`Bilan final : ${e.message}`); }
  o.onEvent({ type: 'token', text: '\n\n*Limite d\'étapes atteinte : tâche interrompue.*' });
  return finish({ actions, stats, steps: o.maxSteps || MAX_STEPS, changed: [...changedAll] });
}

module.exports = { run, toolPrompt, parseTool, closesTool, confirmWith, reply, cancelPending, TOOLS, resolvePath };
