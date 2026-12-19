/**
 * preview.js — Navigateur intégré (panneau « Aperçu ») : une vue Chromium native
 * (WebContentsView) posée sur la zone du panneau droit de la fenêtre principale.
 * Sert à afficher les pages créées par l'agent (HTML/CSS/JS, UI NUI FiveM) et n'importe quel site.
 */
const { WebContentsView, shell } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const log = require('./logger').scope('apercu');

let view = null;
let host = null;   // fenêtre principale
let send = () => {};

function state() {
  if (!view) return { url: '', title: '', canBack: false, canForward: false, loading: false };
  const wc = view.webContents;
  return {
    url: wc.getURL(),
    title: wc.getTitle(),
    canBack: wc.navigationHistory.canGoBack(),
    canForward: wc.navigationHistory.canGoForward(),
    loading: wc.isLoading()
  };
}

function ensure() {
  if (view && !view.webContents.isDestroyed()) return view;
  view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  view.setBackgroundColor('#ffffff');
  host.contentView.addChildView(view);
  view.setVisible(false);
  const wc = view.webContents;
  const push = () => send('preview:state', state());
  for (const ev of ['did-navigate', 'did-navigate-in-page', 'page-title-updated', 'did-start-loading', 'did-stop-loading']) wc.on(ev, push);
  wc.on('did-fail-load', (_e, code, desc, url) => { if (code !== -3) log.warn(`Échec du chargement ${url} : ${desc}`); push(); });
  // Les liens « nouvelle fenêtre » s'ouvrent dans l'aperçu
  wc.setWindowOpenHandler(({ url }) => {
    if (/^(https?|file):/i.test(url)) wc.loadURL(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => { if (!/^(https?|file|about|data):/i.test(url)) e.preventDefault(); });
  return view;
}

function toUrl(target) {
  const t = String(target || '').trim();
  if (/^(https?|file|about):/i.test(t)) return t;
  if (/^[a-z]:[\\/]/i.test(t) || t.startsWith('\\\\')) return pathToFileURL(path.resolve(t)).href;
  if (/^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(t)) return 'https://' + t;
  return 'https://duckduckgo.com/?q=' + encodeURIComponent(t);
}

function open(target) {
  const url = toUrl(target);
  ensure().webContents.loadURL(url).catch((e) => log.warn(`${url} : ${e.message}`));
  log.info(`Aperçu : ${url}`);
  send('preview:show', { url });
  return { ok: true, url };
}

function bounds(r) {
  if (!view) { if (!r) return; ensure(); }
  if (!r || r.width < 20 || r.height < 20) { view.setVisible(false); return; }
  view.setBounds({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });
  view.setVisible(true);
}

function nav(action) {
  if (!view) return state();
  const wc = view.webContents;
  if (action === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
  else if (action === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
  else if (action === 'reload') wc.reload();
  else if (action === 'devtools') wc.openDevTools({ mode: 'detach' });
  else if (action === 'external') {
    const url = wc.getURL();
    if (url.startsWith('file:')) shell.openPath(decodeURIComponent(new URL(url).pathname.replace(/^\//, '')));
    else if (url) shell.openExternal(url);
  }
  return state();
}

function init(win, broadcast) {
  host = win;
  send = broadcast;
}

module.exports = { init, open, bounds, nav, state };
