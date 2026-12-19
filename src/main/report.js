/**
 * report.js — « Envoyer le journal » : journal du jour (et de la veille), version, système, réglages SANS secrets,
 * état des outils et, si l'utilisateur le veut, la session ouverte → relais configuré (Paramètres > Accès à distance), s'il y en a un.
 */
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const settings = require('./settings');
const logger = require('./logger');
const log = logger.scope('rapport');

const SECRET = /pin|secret|token|password|passwd|motdepasse|apikey|api_key|webhook|key$/i;
function scrub(v, depth = 0) {
  if (depth > 6) return '…';
  if (Array.isArray(v)) return v.map((x) => scrub(x, depth + 1));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET.test(k) ? (x ? '***' : x) : scrub(x, depth + 1)]));
  return v;
}
function tail(file, max) {
  try {
    const st = fs.statSync(file);
    const fd = fs.openSync(file, 'r');
    const len = Math.min(max, st.size);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, st.size - len);
    fs.closeSync(fd);
    return buf.toString('utf8');
  } catch { return ''; }
}

async function send({ session, note } = {}) {
  const dir = logger.logsDir();
  let logs = [];
  try { logs = fs.readdirSync(dir).filter((f) => f.endsWith('.log')).sort().slice(-2); } catch { /* */ }
  const body = {
    version: app.getVersion(),
    note: String(note || '').slice(0, 2000),
    system: { os: `${os.type()} ${os.release()}`, arch: os.arch(), cpus: os.cpus()[0]?.model, cores: os.cpus().length, ramGo: +(os.totalmem() / 1073741824).toFixed(1), freeGo: +(os.freemem() / 1073741824).toFixed(1), host: os.hostname().replace(/./g, (c, i) => (i < 2 ? c : '*')) },
    packaged: app.isPackaged,
    logs: Object.fromEntries(logs.map((f) => [f, tail(path.join(dir, f), 600 * 1024)])),
    recent: logger.history().slice(-300),
    settings: scrub(settings.get()),
    prereq: (() => { try { const p = require('./prereq'); return { ...p.status(), images: p.imagesReady() }; } catch { return null; } })(),
    session: session ? scrub(JSON.parse(JSON.stringify(session, (k, v) => (typeof v === 'string' && v.startsWith('data:image') ? '[image]' : v)))) : null
  };
  const base = String(settings.get().remote?.relay?.url || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('aucun relais configuré (Paramètres > Accès à distance) : envoi du journal impossible');
  const url = `${/^https?:\/\//i.test(base) ? base : `https://${base}`}/report`;
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`relais : ${r.status} ${await r.text().catch(() => '')}`.trim());
  const j = await r.json();
  log.info(`Journal envoyé (${j.id})`);
  return j;
}

module.exports = { send };
