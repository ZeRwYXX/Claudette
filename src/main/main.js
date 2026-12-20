/**
 * main.js — Point d'entrée Electron (processus principal).
 * Crée les fenêtres, enregistre les canaux IPC, lance les moniteurs (Ollama, lecteur P:\).
 * Toute action système passe par ici : le renderer n'a aucun accès direct à Node.
 */
const { app, BrowserWindow, ipcMain, shell, dialog, Menu, protocol } = require('electron');
const path = require('path');
const os = require('os');

// schéma des dessins libres de l'Atelier (doit être déclaré avant « ready »)
protocol.registerSchemesAsPrivileged([{ scheme: 'atelier', privileges: { standard: true, secure: true } }]);

// L'app s'appelle désormais « Claudette » : on garde le dossier de données existant (réglages, conversations,
// assistants, sauvegardes) s'il existe — AVANT tout module qui lit le dossier userData.
{
  const legacy = path.join(app.getPath('appData'), 'ZOX DevStudio');
  if (require('fs').existsSync(legacy)) app.setPath('userData', legacy);
}

const settings = require('./settings');
const logger = require('./logger');
const admin = require('./admin');
const ollama = require('./ollama');
const ps = require('./powershell');
const guard = require('./guard');
const drive = require('./drive');
const procs = require('./processes');
const files = require('./files');
const sessions = require('./sessions');
const snippets = require('./snippets');
const network = require('./network');
const webSearch = require('./web/search');
const webFetch = require('./web/fetch');
const github = require('./web/github');
const browser = require('./web/browser');
const agent = require('./agent');
const knowledge = require('./knowledge');

const log = logger.scope('app');
// Filet de sécurité : une erreur dans une tâche de fond (tunnel, minuteur…) est journalisée
// au lieu d'afficher la fenêtre « A JavaScript error occurred in the main process ».
process.on('uncaughtException', (e) => { try { log.error(`Unhandled error: ${e?.stack || e}`); } catch { /* */ } });
process.on('unhandledRejection', (e) => { try { log.warn(`Rejected promise: ${e?.stack || e}`); } catch { /* */ } });
const DEV = process.argv.includes('--dev');
const RENDERER = path.join(__dirname, '..', 'renderer');

let mainWin = null;
let settingsWin = null;
let monitors = [];

function broadcast(channel, payload) {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(channel, payload);
  }
}

// Barre de titre personnalisée : boutons réduire / agrandir / fermer dessinés par l'interface (style Claudette,
// sans l'infobulle « Fermer » à l'ancienne des boutons natifs de Windows)
const APP_ICON = path.join(__dirname, '..', 'assets', 'icon.png');

const titleBar = {
  icon: APP_ICON,
  titleBarStyle: 'hidden'
};

const webPrefs = {
  preload: path.join(__dirname, 'preload.js'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  spellcheck: false
};

function hardenWindow(win) {
  // Aucun lien n'ouvre de fenêtre Electron : les URL http(s) partent dans le navigateur.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) e.preventDefault();
  });
}

function createMainWindow() {
  mainWin = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#111112',
    title: 'Claudette',
    autoHideMenuBar: true,
    show: false,
    ...titleBar,
    webPreferences: webPrefs
  });
  hardenWindow(mainWin);
  mainWin.loadFile(path.join(RENDERER, 'index.html'));
  // affichée par le démarrage (après l'écran de chargement) ; promesse résolue quand l'interface est prête
  mainWin.readyPromise = new Promise((r) => mainWin.once('ready-to-show', r));
  require('./preview').init(mainWin, broadcast);
  if (DEV) mainWin.webContents.openDevTools({ mode: 'detach' });

  // Les erreurs JS de l'interface remontent dans la console système
  mainWin.webContents.on('console-message', (e) => {
    if (e.level === 'error') logger.scope('ui').error(`${e.message} (${path.basename(String(e.sourceId || ''))}:${e.lineNumber})`);
  });

  // --screenshot=<fichier.png> : capture de l'interface après chargement (debug / doc)
  const shotArg = process.argv.find((a) => a.startsWith('--screenshot='));
  if (shotArg) {
    mainWin.webContents.once('did-finish-load', () => setTimeout(async () => {
      const img = await mainWin.webContents.capturePage();
      require('fs').writeFileSync(shotArg.split('=').slice(1).join('='), img.toPNG());
      log.info('Screenshot saved.');
    }, 4000));
  }
  mainWin.on('closed', () => { mainWin = null; });
}

function openSettingsWindow(section) {
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.focus();
    if (section) settingsWin.webContents.send('settings:section', section);
    return;
  }
  settingsWin = new BrowserWindow({
    width: 980,
    height: 760,
    minWidth: 760,
    minHeight: 520,
    parent: mainWin || undefined,
    backgroundColor: '#111112',
    title: 'Settings — Claudette',
    autoHideMenuBar: true,
    show: false,
    ...titleBar,
    webPreferences: webPrefs
  });
  hardenWindow(settingsWin);
  settingsWin.loadFile(path.join(RENDERER, 'settings.html'), { hash: section || '' });
  settingsWin.once('ready-to-show', () => settingsWin.show());
  settingsWin.on('closed', () => { settingsWin = null; });
}

/** Enregistre un handler IPC avec journalisation uniforme des erreurs. */
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await fn(event, ...args);
    } catch (e) {
      logger.scope(channel.split(':')[0]).error(e.message);
      throw e;
    }
  });
}

function registerIpc() {
  // --- Paramètres
  handle('settings:get', () => settings.get());
  handle('settings:set', (_e, patch) => settings.set(patch));
  handle('settings:reset', () => settings.reset());
  handle('settings:open', (_e, section) => openSettingsWindow(section));

  // --- Ollama
  handle('ollama:status', () => ollama.status());
  // bouton « Gérer les modèles d'IA » des Paramètres : ouvre le catalogue dans la fenêtre principale
  // --- Accès web (téléphone)
  handle('remote:info', () => require('./remote/server').info());
  handle('report:send', (_e, opts) => require('./report').send(opts || {}));
  // notification (téléphone + Windows) : tâche terminée, réponse attendue
  handle('remote:notify', (_e, n) => require('./remote/push').notify(n || {}).catch(() => 0));
  // Atelier → image : enregistrer en PNG, copier, ou envoyer sur Discord (webhook réglé dans Paramètres)
  handle('atelier:export', async (e, { rect, action, title }) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    const r = { x: Math.max(0, Math.round(rect.x)), y: Math.max(0, Math.round(rect.y)), width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)) };
    const img = await w.webContents.capturePage(r);
    const png = img.toPNG();
    const name = `atelier-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.png`;
    if (action === 'copy') { require('electron').clipboard.writeImage(img); return { ok: true }; }
    if (action === 'discord') {
      const hook = String(settings.get().discord?.webhook || '').trim();
      if (!/^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+/.test(hook)) throw new Error('Discord webhook not set up: Settings > Startup > Discord webhook');
      const fd = new FormData();
      fd.append('payload_json', JSON.stringify({ content: String(title || '').slice(0, 1800), username: 'Claudette' }));
      fd.append('files[0]', new Blob([png], { type: 'image/png' }), name);
      const res = await fetch(hook, { method: 'POST', body: fd });
      if (!res.ok) throw new Error(`Discord : ${res.status} ${(await res.text()).slice(0, 200)}`);
      return { ok: true };
    }
    const out = await dialog.showSaveDialog(w, { title: 'Save the Atelier', defaultPath: path.join(app.getPath('pictures'), name), filters: [{ name: 'Image PNG', extensions: ['png'] }] });
    if (out.canceled || !out.filePath) return { ok: false };
    require('fs').writeFileSync(out.filePath, png);
    shell.showItemInFolder(out.filePath);
    return { ok: true, path: out.filePath };
  });
  // boutons de fenêtre (barre de titre maison)
  handle('win:control', (e, action) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (!w) return false;
    if (action === 'min') w.minimize();
    else if (action === 'max') { if (w.isMaximized()) w.unmaximize(); else w.maximize(); }
    else if (action === 'close') w.close();
    if (!w.__wcHooked) {
      w.__wcHooked = true;
      const send = () => { if (!w.isDestroyed()) w.webContents.send('win:state', { maximized: w.isMaximized() }); };
      w.on('maximize', send); w.on('unmaximize', send);
    }
    return { maximized: w.isMaximized() };
  });
  // Prérequis (Blender, Sollumz, moteur d'images)
  handle('prereq:status', () => ({ ...require('./prereq').status(), ready: require('./prereq').imagesReady() }));
  handle('prereq:acceptPymateria', () => require('./prereq').acceptPymateria());
  handle('prereq:retry', async () => { const p = require('./prereq'); p.ensureImages(); await Promise.all([p.ensureBlender(null), p.checkComponents()]); return p.status(); });
  handle('remote:newPin', () => { require('./remote/server').newPin(); return require('./remote/server').info(); });
  handle('remote:revoke', () => { require('./remote/server').revokeAll(); return require('./remote/server').info(); });
  handle('remote:removeDevice', (_e, id) => { require('./remote/server').removeDevice(String(id || '')); return true; });
  handle('remote:renameDevice', (_e, id, name) => { require('./remote/server').renameDevice(String(id || ''), String(name || '')); return true; });
  handle('setup:open', () => { const w = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && /index\.html/.test(x.webContents.getURL())); if (w) { w.show(); w.focus(); w.webContents.send('setup:open'); } return true; });
  // Matériel (assistant d'installation des modèles) : RAM, carte graphique, place libre
  handle('setup:hardware', async () => {
    const os = require('os');
    const { execFile } = require('child_process');
    const run = (cmd, args) => new Promise((r) => execFile(cmd, args, { windowsHide: true, timeout: 8000 }, (err, out) => r(err ? '' : String(out))));
    let gpu = '';
    let vram = 0;
    const smi = await run('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits']);
    if (smi.trim()) {
      const [n, m] = smi.trim().split('\n')[0].split(',');
      gpu = n.trim(); vram = Math.round(Number(m) / 1024);
    } else {
      const w = await run('powershell.exe', ['-NoProfile', '-Command', "Get-ItemProperty 'HKLM:\\SYSTEM\\ControlSet001\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue | Where-Object { $_.'HardwareInformation.qwMemorySize' } | Select-Object -First 1 | ForEach-Object { $_.DriverDesc + '|' + $_.'HardwareInformation.qwMemorySize' }"]);
      const [n, m] = w.trim().split('|');
      if (n) { gpu = n; vram = Math.round(Number(m) / 1024 ** 3) || 0; }
    }
    // place libre sur le disque des modèles Ollama (dossier choisi, sinon .ollama de l'utilisateur)
    const drive = ollama.modelsDir().slice(0, 2);
    const df = await run('powershell.exe', ['-NoProfile', '-Command', `(Get-PSDrive ${drive[0]}).Free`]);
    return { ram: Math.round(os.totalmem() / 1024 ** 3), gpu, vram, freeDisk: Math.round(Number(df) / 1024 ** 3) || 0, drive };
  });
  // Disques pour les modèles : liste (place libre) et choix du disque d'Ollama / des gros modèles MoE
  handle('setup:disks', async () => {
    const moe = require('./moe');
    const od = ollama.modelsDir();
    const md = settings.get().moe?.dir || '';
    return {
      disks: (await moe.disks()).map((d) => ({ drive: d.drive.toUpperCase(), freeGB: Math.floor(d.freeGB) })),
      system: (process.env.SystemDrive || 'C:').toUpperCase(),
      ollama: { dir: od, drive: od.slice(0, 2).toUpperCase(), usedGB: +(ollama.dirSize(od) / 1e9).toFixed(1) },
      moe: { dir: md, drive: md ? md.slice(0, 2).toUpperCase() : '' }
    };
  });
  handle('setup:setModelsDir', async (_e, { kind, drive } = {}) => {
    const d = /^[A-Za-z]:$/.test(String(drive || '')) ? String(drive).toUpperCase() : '';
    const sys = (process.env.SystemDrive || 'C:').toUpperCase();
    if (kind === 'moe') {
      // vide = automatique (le disque qui a la place)
      const dir = !d ? '' : d === sys ? path.join(process.env.LOCALAPPDATA || os.homedir(), 'Claudette', 'moe', 'modeles') : `${d}\\Claudette-modeles\\moe`;
      settings.set({ moe: { dir } });
      return { ok: true, dir };
    }
    if (!d) throw new Error('disk required');
    const target = d === sys ? path.join(os.homedir(), '.ollama', 'models') : `${d}\\Claudette-modeles\\ollama`;
    const r = await ollama.setModelsDir(target);
    broadcast('ollama:status', await ollama.status());
    return r;
  });
  // Gros modèles MoE (llama.cpp, experts en RAM) : catalogue adapté au PC, installation avec progression
  handle('moe:catalog', () => require('./moe').catalog());
  handle('moe:install', async (_e, id) => {
    const r = await require('./moe').install(String(id), (p) => broadcast('moe:progress', p));
    broadcast('ollama:status', await ollama.status());
    return r;
  });
  handle('moe:cancel', (_e, id) => require('./moe').cancel(String(id)));
  handle('ollama:pull', async (_e, name) => {
    await ollama.acquire();
    try {
      const r = await ollama.pull(String(name), (p) => broadcast('ollama:pull', p));
      broadcast('ollama:status', await ollama.status());
      return r;
    } finally { ollama.release(); }
  });
  handle('ollama:chat', (e, req) => ollama.chat(
    { ...req, confirm: (payload) => agent.confirmWith(e.sender, req.id, payload) },
    // l'id de la conversation passe EN DERNIER : un événement qui a son propre « id » (bloc de l'Atelier) ne doit
    // pas l'écraser, sinon l'interface ne reconnaît plus la conversation et l'événement est perdu
    (ev) => { if (!e.sender.isDestroyed()) e.sender.send('ollama:chunk', { ...ev, ...(ev && ev.id !== undefined ? { blockId: ev.id } : {}), id: req.id }); }
  ));
  handle('ollama:abort', (_e, id) => { agent.cancelPending(id); return ollama.abort(id); });
  handle('ollama:steer', (_e, id, text) => ollama.steer(id, text));
  handle('ollama:pause', (_e, id, on) => ollama.pause(id, on));
  // réponse : oui / non, ou un texte (ex. nouveau nom de spawn demandé par une question)
  handle('agent:reply', (_e, id, decision) => agent.reply(id, typeof decision === 'string' ? decision.slice(0, 200) : !!decision));
  handle('checkpoint:list', (_e, id) => require('./checkpoints').list(id));
  handle('checkpoint:restore', (_e, id) => require('./checkpoints').restore(id));
  handle('usage:summary', () => require('./usage').summary());
  handle('fivem:status', () => require('./fivem').status());
  handle('pc:displays', () => require('./pc').displays().map((d) => ({ n: d.n, width: d.phys.width, height: d.phys.height, primary: d.primary })));
  handle('pc:test', async () => { const pc = require('./pc'); pc.showOverlay('Claudette: indicator test'); pc.hideOverlay(4000); return true; });
  handle('preview:open', (_e, target) => require('./preview').open(target));
  handle('preview:bounds', (_e, r) => require('./preview').bounds(r));
  handle('preview:nav', (_e, action) => require('./preview').nav(action));
  handle('preview:state', () => require('./preview').state());
  handle('knowledge:info', () => knowledge.info());
  handle('ollama:start', async () => { const r = await ollama.acquire(); broadcast('ollama:status', await ollama.status()); ollama.release(); return r; });
  handle('ollama:install', async () => { const r = await ollama.install(); broadcast('ollama:status', await ollama.status()); return r; });

  // --- PowerShell (avec garde-fou appliqué ici, jamais contournable par l'UI)
  handle('ps:check', (_e, command) => guard.analyze(command));
  handle('ps:run', async (e, req) => {
    const verdict = guard.analyze(req.command);
    const plog = logger.scope('guard');
    if (verdict.level === 'blocked') {
      plog.error(`BLOCKED: ${req.command.slice(0, 160)} — ${verdict.reasons.join(' | ')}`);
      return { status: 'blocked', ...verdict };
    }
    if (verdict.level === 'critical' && settings.get().security.confirmCritical && !req.confirmed) {
      return { status: 'needs-confirm', ...verdict };
    }
    if (verdict.level === 'critical') plog.warn(`Critical command confirmed: ${req.command.slice(0, 160)}`);
    const res = await ps.run(req, (d) => {
      if (!e.sender.isDestroyed()) e.sender.send('ps:data', { id: req.id, ...d });
    });
    return { status: 'done', ...res };
  });
  handle('ps:kill', (_e, id) => ps.kill(id));

  // --- Lecteur virtuel
  const pushDrive = async () => { const st = await drive.status(); broadcast('drive:status', st); return st; };
  handle('drive:status', () => drive.status());
  handle('drive:mount', async () => { await drive.mount(); return pushDrive(); });
  handle('drive:unmount', async () => { await drive.unmount(); return pushDrive(); });

  // --- Fichiers
  handle('files:roots', () => files.roots());
  handle('files:list', (_e, dir) => files.list(dir));
  handle('files:find', (_e, q) => files.find(q));
  handle('files:read', (_e, p) => files.read(p));
  handle('files:write', (_e, p, content) => files.write(p, content));
  // Image collée (Ctrl+V) : octets envoyés par l'interface, enregistrés dans userData/uploads
  handle('files:saveUpload', (_e, name, bytes) => files.saveUpload(name, bytes));
  // Fichier glissé-déposé dans le composer (geste explicite de l'utilisateur)
  handle('files:attachPath', (_e, p) => files.readPicked(p));
  // Pièce jointe : le chemin vient de la boîte de dialogue ouverte ICI (jamais du renderer)
  handle('files:pickAttach', async (e) => {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
      title: 'Attach a file or an image',
      defaultPath: settings.get().workspace.projectRoot,
      properties: ['openFile']
    });
    if (r.canceled || !r.filePaths[0]) return null;
    return files.readPicked(r.filePaths[0]);
  });
  handle('files:saveAs', async (e, content, suggested) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const def = path.join(settings.get().workspace.projectRoot || os.homedir(), suggested || 'snippet.lua');
    const r = await dialog.showSaveDialog(win, { title: 'Save the code', defaultPath: def });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    return files.write(r.filePath, content);
  });
  handle('files:openExternal', (_e, p) => shell.openPath(files.assertAllowed(p)));
  handle('files:reveal', (_e, p) => shell.showItemInFolder(files.assertAllowed(p)));

  // --- Processus gérés
  handle('procs:list', () => procs.list());
  handle('procs:start', (_e, id) => procs.start(id));
  handle('procs:stop', (_e, id) => procs.stop(id));

  // --- Sessions & snippets
  handle('sessions:list', () => sessions.list());
  handle('sessions:get', (_e, id) => sessions.get(id));
  handle('sessions:save', (_e, s) => sessions.save(s));
  handle('sessions:remove', (_e, id) => sessions.remove(id));
  // --- Assistants (espace Chat)
  handle('assistants:list', () => require('./assistants').list());
  handle('assistants:save', (_e, a) => require('./assistants').save(a));
  handle('assistants:remove', (_e, id) => require('./assistants').remove(id));
  handle('assistants:reset', (_e, id) => require('./assistants').reset(id));
  handle('snippets:list', () => snippets.list());
  handle('snippets:save', (_e, s) => snippets.save(s));
  handle('snippets:remove', (_e, id) => snippets.remove(id));

  // --- Web (recherche, lecture, GitHub) & automation Chrome
  handle('web:search', (_e, q) => webSearch.search(q));
  handle('web:fetch', (_e, url) => webFetch.fetchPage(url, { maxChars: 20000 }));
  handle('web:github', (_e, url) => github.inspect(url));
  handle('web:githubZip', async (e, url) => {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
      title: 'Destination folder (inside the workspace)',
      defaultPath: settings.get().workspace.projectRoot,
      properties: ['openDirectory', 'createDirectory']
    });
    if (r.canceled) return { ok: false, canceled: true };
    return github.downloadZip(url, r.filePaths[0]);
  });
  handle('browser:state', () => browser.state());
  handle('browser:open', (_e, url) => browser.open(url));
  handle('browser:screenshot', () => browser.screenshot());
  handle('browser:run', (_e, steps) => browser.runSteps(steps));
  handle('browser:close', () => browser.close());
  handle('browser:installEmbedded', () => browser.installEmbedded((p) => broadcast('browser:progress', p)));
  handle('browser:embeddedPath', () => browser.embeddedPath());

  // --- Réseau, logs, système
  handle('net:info', () => network.info());
  handle('logs:history', () => logger.history());
  handle('logs:openFolder', () => shell.openPath(logger.logsDir()));
  handle('system:info', async () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    elevated: await admin.isElevated(),
    host: os.hostname(),
    platform: `${os.type()} ${os.release()}`,
    user: os.userInfo().username,
    userData: app.getPath('userData'),
    settingsFile: settings.file()
  }));
  handle('system:relaunchAdmin', async () => {
    if (await admin.relaunchElevated()) setTimeout(() => app.quit(), 300);
    return true;
  });
  handle('system:pickFolder', async (e, title) => {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), { title: title || 'Choose a folder', properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('system:pickFile', async (e, title) => {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), { title: title || 'Choose a file', properties: ['openFile'] });
    return r.canceled ? null : r.filePaths[0];
  });
}

function startMonitors() {
  const tickOllama = async () => broadcast('ollama:status', await ollama.status());
  const tickDrive = async () => broadcast('drive:status', await drive.status());
  let lastOnline = null;
  const ollamaWatch = async () => {
    const st = await ollama.status();
    broadcast('ollama:status', st);
    if (st.online !== lastOnline) {
      const olog = logger.scope('ollama');
      if (st.online) olog.info(`Ollama online (v${st.version}) — ${st.models.length} model(s) installed.`);
      else olog.warn(`Ollama offline on ${st.host} (${st.error}).`);
      if (st.online && st.missing.length) olog.warn(`Required model(s) missing: ${st.missing.join(', ')}`);
      // passage en ligne → hors ligne : diagnostic (Ollama qui tombe après un moment)
      if (lastOnline === true && !st.online && !ollama.idleStopped()) require('./diag').send('Ollama went offline');
      lastOnline = st.online;
    }
    // pas de relance automatique : Ollama est lancé uniquement quand une demande en a besoin
  };
  ollamaWatch();
  monitors.push(setInterval(ollamaWatch, 10_000));
  monitors.push(setInterval(tickDrive, 15_000));
  let uiLang = require('./i18n').lang;
  settings.onChange((s) => {
    broadcast('settings:changed', s);
    // nouvelle langue : on recharge les fenêtres pour retraduire toute l'interface
    if ((s.ui?.language || 'en') !== uiLang) {
      uiLang = require('./i18n').setLanguage(s.ui?.language || 'en');
      for (const w of BrowserWindow.getAllWindows()) { try { w.webContents.reload(); } catch { /* */ } }
    }
    if (!s.browser.enabled) browser.close(); // interrupteur coupé → on ferme Chrome immédiatement
    tickOllama();
    tickDrive();
  });
}

async function boot() {
  logger.init(broadcast);
  settings.load();
  const i18n = require('./i18n');
  i18n.setLanguage(settings.get().ui?.language || 'en');
  ipcMain.on('i18n:get', (e) => { e.returnValue = i18n.payload(); });

  // 1) Élévation optionnelle — AVANT le verrou d'instance unique, pour que la
  //    nouvelle instance élevée puisse le prendre une fois celle-ci fermée.
  if (settings.get().runAsAdmin && !admin.wasRelaunched() && !(await admin.isElevated())) {
    if (await admin.relaunchElevated()) {
      app.exit(0);
      return;
    }
  }

  // 2) Instance unique (petite attente si on vient d'être relancé en admin)
  let locked = app.requestSingleInstanceLock();
  for (let i = 0; !locked && admin.wasRelaunched() && i < 6; i++) {
    await new Promise((r) => setTimeout(r, 500));
    locked = app.requestSingleInstanceLock();
  }
  if (!locked) { app.exit(0); return; }
  app.on('second-instance', () => {
    if (mainWin) { if (mainWin.isMinimized()) mainWin.restore(); mainWin.focus(); }
  });

  Menu.setApplicationMenu(null);
  // Écran de démarrage instantané (logo + barre) : mises à jour, Ollama, puis l'app
  // démarrage annoncé (le script de mise à jour vérifie qu'une nouvelle version s'ouvre vraiment, sinon retour arrière)
  require('./updater').markBoot(false);
  const sp0 = require('./updater').splash();
  const sp = { ...sp0, set: (pct, text) => sp0.set(pct, i18n.tr(text)) };
  sp.version(app.getVersion());
  try {
    if (await require('./updater').run((pct, text) => sp.set(pct, text)) === 'installing') { app.exit(0); return; }
  } catch (e) { log.warn(`Update: ${e.message}`); }
  require('./updater').ensureDesktopShortcut();
  sp.set(null, 'Loading the interface…');
  registerIpc();
  procs.init(broadcast);
  createMainWindow();
  // Ollama n'est PAS lancé au démarrage : il démarre à la première demande et se ferme quand elle est finie
  await Promise.race([mainWin.readyPromise, new Promise((r) => setTimeout(r, 8000))]);
  // Blender + Sollumz vérifiés / réparés (installés s'ils manquent) ; modèles d'images en arrière-plan.
  // Au-delà de 2 min (gros téléchargement), l'app s'ouvre et l'installation continue derrière.
  sp.set(null, 'Checking Blender and Sollumz…');
  await Promise.race([
    require('./prereq').startup((pct, text) => sp.set(pct, text)).catch((e) => log.warn(`Prerequisites: ${e.message}`)),
    new Promise((r) => setTimeout(r, 120_000))
  ]);
  sp.set(100, 'Ready');
  mainWin.show();
  sp.close();
  setTimeout(() => require('./updater').markBootOk(), 2500);

  const elevated = await admin.isElevated();
  log.info(`Claudette ${app.getVersion()} started — ${elevated ? 'ADMINISTRATOR' : 'mode standard'}.`);

  // 3) Montage automatique du lecteur + auto-démarrage des processus
  if (settings.get().drive.autoMount) {
    try { await drive.mount(); } catch (e) { logger.scope('drive').error(`Auto-mount: ${e.message}`); }
  }
  procs.autoStart();
  require('./checkpoints').prune(30);   // sauvegardes de plus de 30 jours
  try { require('./remote/server').init(); } catch (e) { log.warn(`Web access: ${e.message}`); }
  // Ollama à la demande : s'il tourne déjà sans que personne s'en serve, il est fermé
  ollama.stopIfIdle().catch(() => {}).finally(async () => broadcast('ollama:status', await ollama.status()));
  startMonitors();
}

// Schémas libres de l'Atelier (html/css/js écrits par l'IA) : servis par atelier://v/?d=… dans un cadre
// isolé (iframe sandbox, origine opaque) avec une CSP sans réseau — le code de l'IA ne voit ni l'app ni Internet.
app.whenReady().then(() => require('./atelier-lib').registerProtocol());
app.whenReady().then(boot);

app.on('window-all-closed', () => app.quit());

let quitting = false;
app.on('before-quit', async (e) => {
  if (quitting) return;
  e.preventDefault();
  quitting = true;
  try { require('./imagegen').stopServer(); } catch { /* */ }
  try { require('./moe').stop({ all: true }); } catch { /* */ }
  monitors.forEach(clearInterval);
  try { require('./pc').shutdown(); } catch { /* ignore */ }
  try { await Promise.all([procs.stopAllOnExit(), browser.close()]); } catch { /* best effort */ }
  // Ollama fermé avec Claudette, sauf si un autre programme s'en sert
  try { await Promise.race([ollama.stopIfIdle({ quitting: true }), new Promise((r) => setTimeout(r, 8000))]); } catch { /* */ }
  app.quit();
});
