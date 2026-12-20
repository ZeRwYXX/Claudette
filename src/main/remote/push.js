/**
 * remote/push.js — Notifications sur le téléphone (Web Push, sans service tiers) : tâche longue terminée,
 * question de l'IA ou autorisation en attente. Clés VAPID générées une fois et gardées dans le dossier de l'app.
 * Sur le PC : notification Windows si la fenêtre n'est pas au premier plan.
 */
const { app, Notification, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const log = require('../logger').scope('notifications');

const file = () => path.join(app.getPath('userData'), 'remote-push.json');
let data = null;
function load() {
  if (data) return data;
  try { data = JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { data = {}; }
  if (!data.publicKey || !data.privateKey) {
    const k = require('web-push').generateVAPIDKeys();
    data = { ...data, publicKey: k.publicKey, privateKey: k.privateKey };
  }
  data.subs = Array.isArray(data.subs) ? data.subs : [];
  save();
  return data;
}
function save() { try { fs.writeFileSync(file(), JSON.stringify(data)); } catch (e) { log.warn(e.message); } }

const publicKey = () => load().publicKey;

/** Abonnement d'un téléphone (lié à son jeton de connexion : retirer l'appareil coupe ses notifications). */
function subscribe(sub, tokenId) {
  if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) throw new Error('invalid subscription');
  const d = load();
  d.subs = d.subs.filter((s) => s.endpoint !== sub.endpoint);
  d.subs.push({ endpoint: sub.endpoint, keys: { p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) }, tok: tokenId || '', at: Date.now() });
  save();
  log.info('Phone subscribed to notifications');
  return true;
}
function unsubscribe(endpoint) {
  const d = load();
  d.subs = d.subs.filter((s) => s.endpoint !== endpoint);
  save();
  return true;
}
/** Retire les abonnements des appareils déconnectés (jetons supprimés). */
function prune(validTokenIds) {
  const d = load();
  const before = d.subs.length;
  d.subs = d.subs.filter((s) => !s.tok || validTokenIds.has(s.tok));
  if (d.subs.length !== before) save();
}

/** Envoie une notification : téléphones abonnés + Windows si Claudette n'est pas au premier plan. */
async function notify({ title, body, url = '/', tag = 'claudette', desktop = true }) {
  const focused = BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && w.isFocused());
  if (desktop && !focused && Notification.isSupported()) {
    try {
      const n = new Notification({ title: String(title).slice(0, 120), body: String(body || '').slice(0, 240), silent: false });
      n.on('click', () => { const w = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && /index\.html/.test(x.webContents.getURL())); if (w) { if (w.isMinimized()) w.restore(); w.show(); w.focus(); } });
      n.show();
    } catch { /* */ }
  }
  const d = load();
  if (!d.subs.length) return 0;
  const wp = require('web-push');
  wp.setVapidDetails('mailto:notifications@claudette.local', d.publicKey, d.privateKey);
  const payload = JSON.stringify({ title: String(title).slice(0, 120), body: String(body || '').slice(0, 300), url, tag });
  let sent = 0;
  for (const s of [...d.subs]) {
    try { await wp.sendNotification({ endpoint: s.endpoint, keys: s.keys }, payload, { TTL: 3600, urgency: 'high' }); sent++; } catch (e) {
      // abonnement expiré / désinstallé : retiré
      if (e.statusCode === 404 || e.statusCode === 410) unsubscribe(s.endpoint);
      else log.warn(`Notification : ${e.statusCode || ''} ${e.message}`);
    }
  }
  return sent;
}

module.exports = { publicKey, subscribe, unsubscribe, notify, prune };
