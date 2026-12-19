/**
 * remote/tunnel.js — Connexion de Claudette au relais (Pterodactyl / VPS) pour l'accès hors de chez soi.
 *
 * Claudette ouvre une connexion SORTANTE (wss://domaine:port/agent) : aucun port à ouvrir sur la box.
 * Le relais transmet chaque requête du téléphone ; on la rejoue sur l'accès web local (127.0.0.1:port),
 * qui garde toutes ses protections (code PIN, jetons, X-Claudette).
 * Jumelage : QR code https://domaine:port/pair?id=<appareil>&k=<clé> — le relais ne connaît que l'empreinte de la clé.
 */
const http = require('http');
const os = require('os');
const crypto = require('crypto');
const settings = require('../settings');
const log = require('../logger').scope('relais');

let ws = null;
let timer = null;
let backoff = 3000;
let state = { status: 'off', error: '', since: 0 };
let lastCfg = '';

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

function cfg() {
  const r = settings.get().remote || {};
  const relay = r.relay || {};
  // une seule case : « Activer l'accès à distance » → connexion au relais (adresse du relais à renseigner dans les Paramètres)
  return { enabled: !!r.enabled && relay.enabled !== false, url: String(relay.url || '').trim().replace(/\/+$/, ''), secret: String(relay.secret || '').trim(), port: Number(r.port) || 8787 };
}

/** Identifiant + clé d'appareil (créés une fois, gardés dans les paramètres). */
function ident() {
  const r = settings.get().remote || {};
  let { deviceId, deviceKey, deviceToken } = r;
  if (!/^[a-f0-9]{16,64}$/.test(deviceId || '') || !/^[a-f0-9]{64}$/.test(deviceKey || '')) {
    deviceId = crypto.randomBytes(12).toString('hex');
    deviceKey = crypto.randomBytes(32).toString('hex');
    settings.set({ remote: { deviceId, deviceKey } });
  }
  // jeton propre à ce PC : prouve au relais (public) que cet identifiant est bien le sien
  if (!/^[a-f0-9]{64}$/.test(deviceToken || '')) {
    deviceToken = crypto.randomBytes(32).toString('hex');
    settings.set({ remote: { deviceToken } });
  }
  return { deviceId, deviceKey, deviceToken };
}

/** https://domaine:port à partir de ce que l'utilisateur a saisi (avec ou sans https://). */
function baseUrl(u) {
  if (!u) return '';
  return /^https?:\/\//i.test(u) ? u : `https://${u}`;
}

function pairUrl() {
  const c = cfg();
  if (!c.url) return '';
  const { deviceId, deviceKey } = ident();
  return `${baseUrl(c.url)}/pair?id=${deviceId}&k=${deviceKey}`;
}

/** Requête du téléphone rejouée sur l'accès web local. */
function replay(m, port) {
  return new Promise((resolve) => {
    const body = m.body ? Buffer.from(m.body, 'base64') : null;
    const headers = { ...(m.headers || {}) };
    if (body) headers['content-length'] = body.length;
    const req = http.request({ host: '127.0.0.1', port, method: m.method || 'GET', path: m.path || '/', headers, timeout: 85_000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('base64') }));
    });
    req.on('timeout', () => req.destroy(new Error('délai dépassé')));
    req.on('error', (e) => resolve({ status: 502, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ error: `accès web local : ${e.message}` })).toString('base64') }));
    if (body) req.write(body);
    req.end();
  });
}

function connect() {
  clearTimeout(timer);
  timer = null;
  const c = cfg();
  if (!c.enabled || !c.url) { state = { status: 'off', error: c.enabled && !c.url ? 'adresse du relais manquante' : '', since: Date.now() }; return; }
  const { deviceId, deviceKey, deviceToken } = ident();
  const wsUrl = baseUrl(c.url).replace(/^http/i, 'ws') + '/agent';
  state = { status: 'connecting', error: '', since: Date.now() };
  const WebSocket = require('ws');
  const sock = new WebSocket(wsUrl, {
    headers: { ...(c.secret ? { 'x-relay-secret': c.secret } : {}), 'x-device-id': deviceId, 'x-device-token': deviceToken, 'x-device-keyhash': sha256(deviceKey), 'x-device-name': os.hostname() },
    handshakeTimeout: 15_000,
    maxPayload: 40 * 1024 * 1024
  });
  ws = sock;
  sock.on('open', () => {
    backoff = 3000;
    state = { status: 'online', error: '', since: Date.now() };
    log.info(`Connecté au relais ${baseUrl(c.url)}`);
  });
  sock.on('message', async (data) => {
    let m;
    try { m = JSON.parse(data.toString()); } catch { return; }
    if (m.t !== 'req') return;
    const r = await replay(m, cfg().port);
    try { sock.send(JSON.stringify({ t: 'res', rid: m.rid, ...r })); } catch { /* connexion perdue */ }
  });
  sock.on('unexpected-response', (_req, res) => {
    state = { status: 'error', error: res.statusCode === 401 ? 'connexion refusée par le relais (relais privé ?)' : res.statusCode === 409 ? 'identifiant déjà utilisé par un autre PC' : res.statusCode === 429 ? 'relais complet ou trop de connexions' : `réponse ${res.statusCode} du relais`, since: Date.now() };
  });
  sock.on('error', (e) => {
    log.warn(`Relais : ${e.code || e.message}`);
    if (state.status !== 'error') state = { status: 'error', error: e.code === 'ENOTFOUND' ? 'domaine introuvable' : e.code === 'ECONNREFUSED' ? 'relais injoignable (serveur arrêté ou mauvais port)' : /certificate|self.signed|CERT/i.test(e.message) ? 'certificat HTTPS invalide (le relais a-t-il obtenu son certificat ?)' : e.message, since: Date.now() };
  });
  sock.on('close', () => {
    if (ws !== sock) return;
    ws = null;
    timer = null;
    if (state.status === 'online') { state = { status: 'error', error: 'connexion perdue, reconnexion…', since: Date.now() }; log.warn('Relais : connexion perdue'); }
    if (cfg().enabled) {
      timer = setTimeout(() => { timer = null; connect(); }, backoff);
      backoff = Math.min(backoff * 2, 60_000);
    }
  });
}

function stop() {
  clearTimeout(timer);
  timer = null;
  if (ws) { const s = ws; ws = null; try { s.close(); } catch { /* */ } }
  state = { status: 'off', error: '', since: Date.now() };
}

function apply() {
  const now = JSON.stringify(cfg());
  if (now === lastCfg && (state.status === 'online' || state.status === 'connecting')) return;
  lastCfg = now;
  stop();
  connect();
}

/** Nouvelle clé d'appareil : tous les téléphones jumelés via le relais doivent rescanner le QR code. */
function rotateKey() {
  const deviceKey = crypto.randomBytes(32).toString('hex');
  settings.set({ remote: { deviceKey } });
  try { ws?.send(JSON.stringify({ t: 'key', keyHash: sha256(deviceKey) })); } catch { /* */ }
}

function status() {
  const c = cfg();
  return { enabled: c.enabled, url: c.url ? baseUrl(c.url) : '', status: state.status, error: state.error, pairUrl: c.enabled && c.url ? pairUrl() : '' };
}

function init() {
  apply();
  settings.onChange(() => apply());
  // garde-fou : relais éteint au démarrage, coupure Internet, PC sorti de veille… on se reconnecte tout seul
  setInterval(() => {
    if (cfg().enabled && !ws && !timer) { log.info('Relais : nouvelle tentative de connexion'); connect(); }
  }, 30_000);
}

module.exports = { init, apply, stop, status, pairUrl, rotateKey };
