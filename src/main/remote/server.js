/**
 * remote/server.js — Accès web à Claudette depuis le téléphone (réseau local uniquement).
 *
 * Sécurité :
 *   - désactivé par défaut (Paramètres > Accès web) ;
 *   - n'accepte QUE les adresses du réseau local (192.168.x, 10.x, 172.16-31.x, localhost) : même si un port est
 *     ouvert sur la box par erreur, Internet est refusé ;
 *   - code PIN à 6 chiffres, tentatives limitées (5 erreurs → blocage 1 min), jeton de session aléatoire
 *     (cookie HttpOnly, SameSite=Strict) ; les POST exigent l'en-tête X-Claudette (pas de requête d'un autre site) ;
 *   - changer le PIN déconnecte tous les appareils.
 * Le téléphone pilote les MÊMES conversations que le PC : les messages sont envoyés par la fenêtre principale
 * (mêmes sessions, même agent, mêmes validations), via un pont IPC (remote:req / remote:reply).
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { app, BrowserWindow, ipcMain, nativeImage } = require('electron');
const settings = require('../settings');
const log = require('../logger').scope('acces-web');

const STATIC = path.join(__dirname, '..', '..', 'remote');
const NODE_MODULES = path.join(__dirname, '..', '..', '..', 'node_modules');
let server = null;
let current = { port: 0 };
const fails = new Map(); // ip → { n, until }

// ---------------------------------------------------------------------------
// Jetons (persistés : le téléphone reste connecté après un redémarrage)
// ---------------------------------------------------------------------------
const tokFile = () => path.join(app.getPath('userData'), 'remote-tokens.json');
let tokens = null;
function loadTokens() {
  if (tokens) return tokens;
  try { tokens = new Map(Object.entries(JSON.parse(fs.readFileSync(tokFile(), 'utf8')))); } catch { tokens = new Map(); }
  return tokens;
}
function saveTokens() {
  try { fs.writeFileSync(tokFile(), JSON.stringify(Object.fromEntries(loadTokens()))); } catch (e) { log.warn(e.message); }
}
let seenSave = null;
const saveSeenSoon = () => { if (!seenSave) seenSave = setTimeout(() => { seenSave = null; saveTokens(); }, 30_000); };

/** Nom lisible de l'appareil à partir du navigateur : « iPhone · Safari », « Samsung SM-S918B · Chrome »… */
function deviceName(ua, hint) {
  const u = String(ua || '');
  let dev = /iPad/.test(u) ? 'iPad' : /iPhone/.test(u) ? 'iPhone' : '';
  if (!dev) {
    const m = u.match(/Android[^;)]*;\s*([^;)]+?)(?:\s+Build|\))/);
    if (m && !/^(K|wv|Mobile)$/i.test(m[1].trim())) dev = m[1].trim();
    else if (/Android/.test(u)) dev = 'Android';
    else if (/Windows/.test(u)) dev = 'PC Windows';
    else if (/Macintosh/.test(u)) dev = 'Mac';
    else dev = 'Device';
  }
  const br = /SamsungBrowser/.test(u) ? 'Samsung Internet' : /EdgA?\//.test(u) ? 'Edge' : /Firefox|FxiOS/.test(u) ? 'Firefox' : /CriOS|Chrome/.test(u) ? 'Chrome' : /Safari/.test(u) ? 'Safari' : '';
  return [dev, hint === 'app' ? 'appli' : br].filter(Boolean).join(' · ').slice(0, 60);
}
const tokenId = (tok) => crypto.createHash('sha256').update(tok).digest('hex').slice(0, 12);
function devices() {
  return [...loadTokens().entries()].map(([tok, t]) => ({ id: tokenId(tok), name: t.name || t.device || t.ip, at: t.at, seen: t.seen, ip: t.ip }))
    .sort((a, b) => (b.seen || 0) - (a.seen || 0));
}
function removeDevice(id) {
  const tk = loadTokens();
  for (const k of [...tk.keys()]) if (tokenId(k) === id) { log.info(`Device removed: ${tk.get(k).name || tk.get(k).device}`); tk.delete(k); }
  saveTokens();
  // ses notifications s'arrêtent aussi
  try { require('./push').prune(new Set([...tk.keys()].map(tokenId))); } catch { /* */ }
}
function renameDevice(id, name) {
  const tk = loadTokens();
  for (const [k, t] of tk) if (tokenId(k) === id) t.name = String(name || '').trim().slice(0, 60) || t.name;
  saveTokens();
}
function revokeAll() {
  tokens = new Map();
  saveTokens();
  try { require('./push').prune(new Set()); } catch { /* */ }
  // téléphones jumelés via le relais : nouvelle clé d'appareil, ils doivent rescanner le QR code
  try { require('./tunnel').rotateKey(); } catch { /* relais absent */ }
}

function cfg() {
  const r = settings.get().remote || {};
  return { enabled: !!r.enabled, port: Number(r.port) || 8787, pin: String(r.pin || '') };
}
function ensurePin() {
  if (/^\d{6}$/.test(cfg().pin)) return cfg().pin;
  const pin = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
  settings.set({ remote: { pin } });
  return pin;
}
function newPin() {
  const pin = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
  settings.set({ remote: { pin } });
  revokeAll();
  return pin;
}

// ---------------------------------------------------------------------------
// Réseau local uniquement
// ---------------------------------------------------------------------------
function isLocal(addr) {
  const a = String(addr || '').replace(/^::ffff:/, '');
  if (a === '::1' || a === '127.0.0.1' || a.startsWith('127.')) return true;
  if (/^10\./.test(a) || /^192\.168\./.test(a) || /^169\.254\./.test(a)) return true;
  const m = a.match(/^172\.(\d+)\./);
  if (m && +m[1] >= 16 && +m[1] <= 31) return true;
  if (/^(fe80|fc|fd)/i.test(a)) return true;
  return false;
}
function lanUrls(port) {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family === 'IPv4' && !i.internal && isLocal(i.address) && !/^169\.254/.test(i.address)) out.push({ name, url: `http://${i.address}:${port}` });
    }
  }
  // Wi-Fi / Ethernet d'abord (les cartes virtuelles VPN / WSL / VirtualBox ensuite)
  return out.sort((a, b) => (/vethernet|virtual|vbox|vmware|wsl|hyper|tailscale|zerotier/i.test(a.name) ? 1 : 0) - (/vethernet|virtual|vbox|vmware|wsl|hyper|tailscale|zerotier/i.test(b.name) ? 1 : 0));
}

// ---------------------------------------------------------------------------
// Pont vers la fenêtre principale (les conversations vivent dans son interface)
// ---------------------------------------------------------------------------
const pending = new Map();
let seq = 0;
function mainWindow() {
  return BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && /renderer[\\/]+index\.html|index\.html$/.test(decodeURIComponent(w.webContents.getURL())) && !/settings|overlay/.test(w.webContents.getURL()));
}
function call(op, args = {}, timeoutMs = 20000) {
  const w = mainWindow();
  if (!w) return Promise.reject(new Error('main window closed'));
  return new Promise((resolve, reject) => {
    const rid = `r${++seq}`;
    const t = setTimeout(() => { pending.delete(rid); reject(new Error('no answer from the app')); }, timeoutMs);
    pending.set(rid, { resolve, reject, t });
    w.webContents.send('remote:req', { rid, op, args });
  });
}
ipcMain.handle('remote:reply', (_e, { rid, ok, result, error }) => {
  const p = pending.get(rid);
  if (!p) return;
  pending.delete(rid);
  clearTimeout(p.t);
  if (ok) p.resolve(result); else p.reject(new Error(error || 'error'));
});

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const HEADERS = {
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'"
};

function send(res, code, body, type = 'application/json') {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, { ...HEADERS, 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(data);
}
const cookie = (req, name) => (String(req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`)) || [])[1] || '';
// appareil mémorisé : cookie prolongé à chaque visite (plus de code PIN à retaper)
const COOKIE_AGE = 60 * 60 * 24 * 400;
const setTok = (res, tok) => res.setHeader('Set-Cookie', `cl_tok=${tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${COOKIE_AGE}`);
function authed(req, res) {
  const t = cookie(req, 'cl_tok');
  if (!t || t.length !== 64) return false;
  const tk = loadTokens();
  for (const k of tk.keys()) {
    if (crypto.timingSafeEqual(Buffer.from(k), Buffer.from(t.padEnd(64).slice(0, 64)))) {
      const d = tk.get(k);
      if (Date.now() - (d.refreshed || d.at || 0) > 86_400_000) { d.refreshed = Date.now(); setTok(res, k); }
      d.seen = Date.now();
      saveSeenSoon();
      return k;
    }
  }
  return false;
}
function readBody(req, max = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > max) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('invalid JSON')); } });
    req.on('error', reject);
  });
}

let iconCache = {};
function icon(size) {
  if (iconCache[size]) return iconCache[size];
  const src = [path.join(process.resourcesPath || '', 'icon.png'), path.join(__dirname, '..', '..', '..', 'build', 'icon.png')].find((p) => fs.existsSync(p));
  let img = src ? nativeImage.createFromPath(src) : nativeImage.createEmpty();
  if (!img.isEmpty()) img = img.resize({ width: size, height: size, quality: 'best' });
  iconCache[size] = img.isEmpty() ? Buffer.alloc(0) : img.toPNG();
  return iconCache[size];
}

async function api(req, res, url) {
  const ip = req.socket.remoteAddress;
  const p = url.pathname;
  const post = req.method === 'POST';
  if (post && req.headers['x-claudette'] !== '1') return send(res, 403, { error: 'request refused' });

  if (p === '/api/login' && post) {
    const f = fails.get(ip) || { n: 0, until: 0 };
    if (f.until > Date.now()) return send(res, 429, { error: `Too many tries: try again in ${Math.ceil((f.until - Date.now()) / 1000)} s` });
    const { pin, uid, mode } = await readBody(req, 4096);
    const ok = /^\d{6}$/.test(String(pin)) && crypto.timingSafeEqual(Buffer.from(String(pin)), Buffer.from(ensurePin()));
    if (!ok) {
      f.n++;
      if (f.n >= 5) { f.until = Date.now() + 60_000; f.n = 0; }
      fails.set(ip, f);
      log.warn(`Wrong PIN from ${ip}`);
      return send(res, 401, { error: 'Code incorrect' });
    }
    fails.delete(ip);
    const tok = crypto.randomBytes(32).toString('hex');
    const tk = loadTokens();
    // même téléphone qui se reconnecte (identifiant gardé par l'appli) : on remplace l'ancienne entrée, en gardant son nom
    const u = /^[a-f0-9]{16,64}$/.test(String(uid || '')) ? String(uid) : '';
    let name = deviceName(req.headers['user-agent'], mode);
    let at = Date.now();
    if (u) for (const [k, t] of [...tk]) if (t.uid === u) { name = t.name || name; at = t.at || at; tk.delete(k); }
    tk.set(tok, { uid: u, name, at, seen: Date.now(), refreshed: Date.now() });
    saveTokens();
    log.info(`Device allowed: ${name}`);
    setTok(res, tok);
    return send(res, 200, { ok: true, name });
  }
  const me = authed(req, res);
  if (!me) return send(res, 401, { error: 'not connected' });

  if (p === '/api/logout' && post) {
    loadTokens().delete(me);
    saveTokens();
    res.setHeader('Set-Cookie', 'cl_tok=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    return send(res, 200, { ok: true });
  }
  if (p === '/api/me') return send(res, 200, { ok: true, name: os.hostname(), version: app.getVersion(), device: loadTokens().get(me)?.name || '' });
  if (p === '/api/sessions') return send(res, 200, await call('list', { space: url.searchParams.get('space') || 'code' }));
  if (p === '/api/session') return send(res, 200, await call('snapshot', { id: url.searchParams.get('id') }));
  if (p === '/api/assistants') return send(res, 200, require('../assistants').list().map(({ id, name, icon, description, placeholder, useProfile, profile }) => ({ id, name, icon, description, placeholder, useProfile, hasProfile: !!String(profile || '').trim() })));
  if (p === '/api/state' && !post) return send(res, 200, await call('state'));
  if (p === '/api/state' && post) return send(res, 200, await call('setState', await readBody(req, 8192)));
  if (p === '/api/send' && post) {
    const b = await readBody(req);
    // photos jointes : enregistrées comme si elles avaient été déposées dans l'app (analyse d'image incluse)
    const files = require('../files');
    const atts = [];
    for (const im of (Array.isArray(b.images) ? b.images : []).slice(0, 4)) {
      const m = String(im.data || '').match(/^data:image\/(png|jpe?g|webp);base64,(.+)$/);
      if (!m) continue;
      atts.push(await files.saveUpload(String(im.name || `photo.${m[1] === 'jpeg' ? 'jpg' : m[1]}`).replace(/[^\w.-]+/g, '_'), Buffer.from(m[2], 'base64')));
    }
    return send(res, 200, await call('send', { id: b.id || null, text: String(b.text || '').slice(0, 20000), space: b.space === 'chat' ? 'chat' : 'code', assistant: b.assistant || null, fivem: b.fivem || '', files: atts }));
  }
  if (p === '/api/stop' && post) return send(res, 200, await call('stop', await readBody(req, 4096)));
  if (p === '/api/pause' && post) return send(res, 200, await call('pause', await readBody(req, 4096)));
  // notifications (Web Push) : clé publique, abonnement / désabonnement de ce téléphone
  if (p === '/api/push/key') return send(res, 200, { key: require('./push').publicKey() });
  if (p === '/api/push/subscribe' && post) { const b = await readBody(req, 8192); require('./push').subscribe(b.subscription, tokenId(me)); return send(res, 200, { ok: true }); }
  if (p === '/api/push/unsubscribe' && post) { const b = await readBody(req, 8192); require('./push').unsubscribe(String(b.endpoint || '')); return send(res, 200, { ok: true }); }
  if (p === '/api/confirm' && post) return send(res, 200, await call('decide', await readBody(req, 4096)));
  if (p === '/api/delete' && post) return send(res, 200, await call('remove', await readBody(req, 4096)));
  if (p === '/api/screens') return send(res, 200, require('../pc').displays().map((d) => ({ n: d.n, primary: d.primary, w: d.phys.width, h: d.phys.height })));
  if (p === '/api/screen') {
    const { img } = await require('../pc').capture(url.searchParams.get('n') || undefined);
    const w = Math.min(Number(url.searchParams.get('w')) || 1280, 1920);
    const small = img.getSize().width > w ? img.resize({ width: w, quality: 'good' }) : img;
    return send(res, 200, small.toJPEG(70), 'image/jpeg');
  }
  return send(res, 404, { error: 'not found' });
}

function serveStatic(req, res, url) {
  let p = url.pathname === '/' ? '/index.html' : url.pathname;
  if (p === '/icon-192.png') return send(res, 200, icon(192), 'image/png');
  if (p === '/icon-512.png' || p === '/apple-touch-icon.png') return send(res, 200, icon(p === '/apple-touch-icon.png' ? 180 : 512), 'image/png');
  // langue de l'interface : dictionnaire + traducteur partagé avec l'app
  if (p === '/lang.js') {
    const body = `window.api = window.api || {}; window.api.i18n = { get: () => (${JSON.stringify(require('../i18n').payload())}) };`;
    return send(res, 200, body, 'text/javascript; charset=utf-8');
  }
  let file;
  if (p === '/lib/i18n.js') file = path.join(__dirname, '..', '..', 'renderer', 'js', 'i18n.js');
  else if (p === '/lib/marked.js') file = path.join(NODE_MODULES, 'marked', 'lib', 'marked.umd.js');
  else if (p === '/lib/purify.js') file = path.join(NODE_MODULES, 'dompurify', 'dist', 'purify.min.js');
  else {
    file = path.normalize(path.join(STATIC, p));
    if (!file.startsWith(STATIC)) return send(res, 403, 'forbidden', 'text/plain');
  }
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'not found', 'text/plain');
    res.writeHead(200, { ...HEADERS, 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': p === '/sw.js' ? 'no-cache' : 'no-cache' });
    res.end(data);
  });
}

function handler(req, res) {
  if (!isLocal(req.socket.remoteAddress)) {
    log.warn(`Access refused (outside the local network): ${req.socket.remoteAddress}`);
    res.writeHead(403); return res.end();
  }
  const url = new URL(req.url, 'http://local');
  if (url.pathname.startsWith('/api/')) {
    api(req, res, url).catch((e) => { log.warn(`${url.pathname} : ${e.message}`); send(res, 500, { error: e.message }); });
  } else serveStatic(req, res, url);
}

// ---------------------------------------------------------------------------
// Démarrage / arrêt (suit les paramètres)
// ---------------------------------------------------------------------------
function stop() {
  clearTimeout(retryTimer);
  if (!server) return;
  try { server.close(); } catch { /* */ }
  server = null;
  current = { port: 0 };
  log.info('Web access stopped');
}
let retryTimer = null;
function apply(attempt = 0) {
  clearTimeout(retryTimer);
  const c = cfg();
  if (!c.enabled) return stop();
  // déjà lancé (ou en cours de lancement) sur ce port : ne pas créer un 2e serveur
  if (server && current.port === c.port) return;
  stop();
  ensurePin();
  const srv = http.createServer(handler);
  server = srv;
  current = { port: c.port };
  srv.on('error', (e) => {
    if (server !== srv) return;
    server = null;
    current = { port: 0, error: e.message };
    // port encore tenu (ancien Claudette qui se ferme après une mise à jour, fermeture pas finie…) : on réessaie
    if (e.code === 'EADDRINUSE' && attempt < 15) {
      log.warn(`Web access: port ${c.port} busy, retrying (${attempt + 1}/15)`);
      retryTimer = setTimeout(() => apply(attempt + 1), 2000);
      return;
    }
    log.error(`Web access: ${e.code === 'EADDRINUSE' ? `port ${c.port} is already used by another program, choose another one` : e.message}`);
  });
  // uniquement sur ce PC : le téléphone passe par le relais configuré, rien n'est ouvert sur le réseau local
  srv.listen(c.port, '127.0.0.1', () => {
    if (server !== srv) return;
    current = { port: c.port };
    log.info(`Web access on (local 127.0.0.1:${c.port}, remote through the relay)`);
  });
}

async function info() {
  const c = cfg();
  const urls = lanUrls(c.port);
  let qr = '';
  try { if (urls[0]) qr = await require('qrcode').toDataURL(urls[0].url, { margin: 1, width: 220, color: { dark: '#111111', light: '#ffffff' } }); } catch (e) { log.warn(`QR : ${e.message}`); }
  const relay = require('./tunnel').status();
  let relayQr = '';
  try { if (relay.pairUrl) relayQr = await require('qrcode').toDataURL(relay.pairUrl, { margin: 1, width: 220, color: { dark: '#111111', light: '#ffffff' } }); } catch { /* */ }
  return { relay: { ...relay, qr: relayQr, pairUrl: undefined }, enabled: c.enabled, running: !!server && current.port === c.port, port: c.port, pin: c.enabled ? ensurePin() : c.pin, urls, qr, devices: devices(), error: current.error || '' };
}

function init() {
  apply();
  try { require('./tunnel').init(); } catch (e) { log.warn(`Relay: ${e.message}`); }
  let last = JSON.stringify(cfg());
  settings.onChange(() => {
    const now = JSON.stringify(cfg());
    if (now !== last) { last = now; apply(); }
  });
}

module.exports = { init, info, newPin, revokeAll, apply, stop, isLocal, removeDevice, renameDevice };
