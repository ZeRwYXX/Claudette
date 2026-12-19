/**
 * pc/index.js — Contrôle du PC par l'agent (« Remote Control ») : écrans, souris, clavier.
 *
 *  - Écrans numérotés 1, 2, 3… (gauche → droite), captures en pixels physiques.
 *  - Souris / clavier via un pilote PowerShell persistant (user32 : SetCursorPos, mouse_event, SendKeys).
 *  - Indicateur à l'écran (bordure + bandeau) sur chaque écran pendant le contrôle, exclu des captures.
 *  - Arrêt d'urgence global : Ctrl+Alt+Échap.
 *  - Recherche d'un élément : analyse rapide (écran entier) puis approfondie (zoom par zones).
 *
 * Coordonnées données à l'agent : pixels de la capture de l'écran choisi (0,0 = coin haut gauche).
 */
const { app, BrowserWindow, screen, desktopCapturer, globalShortcut, nativeImage } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const settings = require('../settings');
const log = require('../logger').scope('pc');

let helper = null;
let helperBuf = '';
const waiting = new Map();
let seq = 0;
let overlays = [];
let stopHandlers = new Set();
let hideTimer = null;

// ---------------------------------------------------------------------------
// Écrans
// ---------------------------------------------------------------------------
function displays() {
  const primary = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays()
    .slice()
    .sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y)
    .map((d, i) => {
      const o = screen.dipToScreenPoint({ x: d.bounds.x, y: d.bounds.y });
      return {
        n: i + 1, id: d.id, primary: d.id === primary, scale: d.scaleFactor, bounds: d.bounds,
        phys: { x: Math.round(o.x), y: Math.round(o.y), width: Math.round(d.bounds.width * d.scaleFactor), height: Math.round(d.bounds.height * d.scaleFactor) }
      };
    });
}

function display(n) {
  const list = displays();
  if (n === undefined || n === null || n === '') return list.find((d) => d.primary) || list[0];
  const d = list.find((x) => x.n === Number(n));
  if (!d) throw new Error(`Écran ${n} inexistant (écrans disponibles : ${list.map((x) => x.n).join(', ')})`);
  return d;
}

function listText() {
  return displays().map((d) => `Écran ${d.n} : ${d.phys.width}x${d.phys.height}${d.primary ? ' (principal)' : ''}`).join('\n');
}

/** Capture d'un écran (nativeImage en pixels physiques). Les indicateurs sont exclus (setContentProtection). */
async function capture(n) {
  const d = display(n);
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: d.phys.width, height: d.phys.height } });
  const src = sources.find((s) => String(s.display_id) === String(d.id)) || sources[d.n - 1] || sources[0];
  if (!src) throw new Error('Capture d\'écran impossible');
  let img = src.thumbnail;
  const sz = img.getSize();
  if (sz.width !== d.phys.width) img = img.resize({ width: d.phys.width, height: d.phys.height, quality: 'best' });
  return { img, d };
}

function saveTmp(img, name) {
  const dir = path.join(app.getPath('userData'), 'screens');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${Date.now().toString(36)}-${name}.png`);
  fs.writeFileSync(f, img.toPNG());
  return f;
}

const thumb = (img, w = 720) => img.resize({ width: Math.min(w, img.getSize().width), quality: 'good' }).toDataURL();

// ---------------------------------------------------------------------------
// Pilote souris / clavier
// ---------------------------------------------------------------------------
function ensureHelper() {
  if (helper && !helper.killed && helper.exitCode === null) return helper;
  const { scriptArgs } = require('../powershell');
  const script = fs.readFileSync(path.join(__dirname, 'input.ps1'), 'utf8');
  const { args } = scriptArgs(script);
  helper = spawn('powershell.exe', args, { windowsHide: true });
  helperBuf = '';
  helper.stdout.on('data', (d) => {
    helperBuf += d.toString();
    let i;
    while ((i = helperBuf.indexOf('\n')) >= 0) {
      const line = helperBuf.slice(0, i).trim();
      helperBuf = helperBuf.slice(i + 1);
      const m = line.match(/^(OK|ERR|POS) (\S+)\s*(.*)$/);
      if (m && waiting.has(m[2])) {
        const w = waiting.get(m[2]);
        waiting.delete(m[2]);
        if (m[1] === 'ERR') w.reject(new Error(m[3])); else w.resolve(m[3]);
      }
    }
  });
  helper.stderr.on('data', (d) => log.warn(`pilote : ${d.toString().slice(0, 200)}`));
  helper.on('exit', () => { helper = null; });
  return helper;
}

function send(cmd, timeoutMs = 15000) {
  const h = ensureHelper();
  const id = `c${++seq}`;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { waiting.delete(id); reject(new Error('Pilote souris/clavier : pas de réponse')); }, timeoutMs);
    waiting.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
    h.stdin.write(JSON.stringify({ ...cmd, id }) + '\n');
  });
}

/** Coordonnées de capture (écran n) → pixels physiques de l'écran virtuel. */
function toPhys(d, x, y) {
  const X = Number(x); const Y = Number(y);
  if (!Number.isFinite(X) || !Number.isFinite(Y)) throw new Error('x et y doivent être des nombres (pixels de la capture)');
  if (X < 0 || Y < 0 || X > d.phys.width || Y > d.phys.height) throw new Error(`(${X}, ${Y}) hors de l'écran ${d.n} (${d.phys.width}x${d.phys.height})`);
  return { x: Math.round(d.phys.x + X), y: Math.round(d.phys.y + Y) };
}

// SendKeys : caractères spéciaux à échapper
const escapeKeys = (t) => String(t).replace(/[+^%~(){}[\]]/g, (c) => `{${c}}`);
const KEYMAP = {
  enter: '{ENTER}', entree: '{ENTER}', 'entrée': '{ENTER}', tab: '{TAB}', esc: '{ESC}', escape: '{ESC}', echap: '{ESC}', 'échap': '{ESC}',
  backspace: '{BACKSPACE}', delete: '{DELETE}', suppr: '{DELETE}', del: '{DELETE}', up: '{UP}', down: '{DOWN}', left: '{LEFT}', right: '{RIGHT}',
  home: '{HOME}', end: '{END}', pageup: '{PGUP}', pagedown: '{PGDN}', space: ' ', espace: ' ', insert: '{INSERT}', printscreen: '{PRTSC}'
};
function keysToSendKeys(spec) {
  const parts = String(spec).toLowerCase().split('+').map((s) => s.trim()).filter(Boolean);
  let mods = '';
  let win = false;
  let key = '';
  for (const p of parts) {
    if (p === 'ctrl' || p === 'control') mods += '^';
    else if (p === 'shift' || p === 'maj') mods += '+';
    else if (p === 'alt') mods += '%';
    else if (p === 'win' || p === 'windows' || p === 'meta') win = true;
    else if (/^f([1-9]|1[0-6])$/.test(p)) key = `{${p.toUpperCase()}}`;
    else if (KEYMAP[p] !== undefined) key = KEYMAP[p];
    else if (p.length === 1) key = escapeKeys(p);
    else throw new Error(`Touche inconnue « ${p} » (ex. ctrl+s, alt+tab, enter, f5, win+d)`);
  }
  return { text: mods + key, win };
}

// ---------------------------------------------------------------------------
// Indicateur à l'écran
// ---------------------------------------------------------------------------
function showOverlay(label = 'Claudette contrôle cet écran') {
  clearTimeout(hideTimer);
  if (!overlays.length) {
    for (const d of displays()) {
      const w = new BrowserWindow({
        x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
        transparent: true, frame: false, resizable: false, movable: false, focusable: false,
        skipTaskbar: true, hasShadow: false, alwaysOnTop: true, show: false, backgroundColor: '#00000000',
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
      });
      w.setAlwaysOnTop(true, 'screen-saver');
      w.setIgnoreMouseEvents(true);
      w.setContentProtection(true);   // invisible dans les captures d'écran de l'agent
      w.loadFile(path.join(__dirname, '..', '..', 'renderer', 'overlay.html'), { query: { n: String(d.n) } });
      w.once('ready-to-show', () => w.showInactive());
      overlays.push({ w, d });
    }
    try { globalShortcut.register('Control+Alt+Escape', emergencyStop); } catch { /* raccourci déjà pris */ }
    log.info('Contrôle du PC : indicateur affiché (Ctrl+Alt+Échap pour arrêter).');
  }
  for (const o of overlays) o.w.webContents.send?.('noop');
  overlayEval(`window.zoxSetLabel && window.zoxSetLabel(${JSON.stringify(label)})`);
}

function overlayEval(js, onlyN) {
  for (const o of overlays) {
    if (onlyN && o.d.n !== onlyN) continue;
    if (!o.w.isDestroyed()) o.w.webContents.executeJavaScript(js).catch(() => {});
  }
}

/** Marque visuellement l'action (onde à l'endroit du clic) sur l'écran concerné. */
function pulse(d, x, y, text) {
  const dx = x / d.scale; const dy = y / d.scale;   // pixels physiques de l'écran -> DIP de la fenêtre
  overlayEval(`window.zoxPulse && window.zoxPulse(${dx}, ${dy}, ${JSON.stringify(text || '')})`, d.n);
}

function hideOverlay(delay = 1500) {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    for (const o of overlays) if (!o.w.isDestroyed()) o.w.destroy();
    overlays = [];
    try { globalShortcut.unregister('Control+Alt+Escape'); } catch { /* ignore */ }
  }, delay);
}

function emergencyStop() {
  log.warn('ARRÊT D\'URGENCE (Ctrl+Alt+Échap) : contrôle du PC interrompu.');
  for (const fn of stopHandlers) { try { fn(); } catch { /* ignore */ } }
  hideOverlay(0);
}

function onStop(fn) { stopHandlers.add(fn); return () => stopHandlers.delete(fn); }

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------
async function click(n, x, y, { button = 'left', double = false } = {}) {
  const d = display(n);
  const p = toPhys(d, x, y);
  showOverlay();
  pulse(d, x, y, double ? 'double clic' : button === 'right' ? 'clic droit' : 'clic');
  await send({ op: 'click', x: p.x, y: p.y, button, double: !!double });
  return `Clic ${button}${double ? ' double' : ''} en (${Math.round(x)}, ${Math.round(y)}) sur l'écran ${d.n}`;
}

async function move(n, x, y) {
  const d = display(n);
  const p = toPhys(d, x, y);
  showOverlay();
  pulse(d, x, y, '');
  await send({ op: 'move', x: p.x, y: p.y });
  return `Souris en (${Math.round(x)}, ${Math.round(y)}) sur l'écran ${d.n}`;
}

async function drag(n, x, y, x2, y2) {
  const d = display(n);
  const a = toPhys(d, x, y);
  const b = toPhys(d, x2, y2);
  showOverlay();
  pulse(d, x, y, 'glisser');
  await send({ op: 'drag', x: a.x, y: a.y, x2: b.x, y2: b.y }, 20000);
  return `Glisser de (${x}, ${y}) à (${x2}, ${y2}) sur l'écran ${d.n}`;
}

async function scroll(amount) {
  showOverlay();
  await send({ op: 'scroll', amount: Math.max(-30, Math.min(30, Number(amount) || -3)) });
  return `Défilement de ${amount} cran(s)`;
}

async function typeText(text) {
  const t = String(text || '');
  if (!t) throw new Error('text vide');
  if (t.length > 2000) throw new Error('2000 caractères maximum par saisie');
  showOverlay();
  overlayEval('window.zoxPulse && window.zoxPulse(-1, -1, "saisie clavier")');
  // les retours à la ligne deviennent Entrée
  await send({ op: 'type', text: t.split('\n').map(escapeKeys).join('{ENTER}') }, 60000);
  return `Texte tapé (${t.length} caractères)`;
}

async function pressKeys(spec) {
  const k = keysToSendKeys(spec);
  if (/^%\{F4\}$/.test(k.text)) throw new Error('alt+f4 interdit (fermerait la fenêtre active sans contrôle)');
  showOverlay();
  overlayEval(`window.zoxPulse && window.zoxPulse(-1, -1, ${JSON.stringify(spec)})`);
  await send({ op: 'keys', text: k.text, win: k.win });
  return `Touches ${spec}`;
}

// ---------------------------------------------------------------------------
// Vision : description et recherche (rapide puis approfondie)
// ---------------------------------------------------------------------------
/** Image à la taille « native » du modèle vision (multiples de 28) pour des coordonnées fiables. */
function fit28(img, maxW = 1288) {
  const { width, height } = img.getSize();
  const W = Math.min(maxW, Math.floor(width / 28) * 28);
  const H = Math.max(28, Math.round((height * W / width) / 28) * 28);
  return { img: img.resize({ width: W, height: H, quality: 'best' }), W, H, sx: width / W, sy: height / H };
}

async function look(n, question, { http, signal }) {
  showOverlay('Claudette regarde cet écran');
  const { img, d } = await capture(n);
  const f = saveTmp(fit28(img).img, `ecran${d.n}`);
  const text = await require('../vision').describe(f, question || 'Décris l\'écran : fenêtres ouvertes, application active, texte lisible, boutons.', { http, signal });
  return { text, image: thumb(img), d };
}

async function askLocate(file, W, H, target, { http, signal }) {
  const vision = require('../vision');
  const raw = await vision.ask(file, [
    `Trouve dans cette capture d'écran (${W}x${H} pixels) l'élément : « ${target} ».`,
    'Réponds UNIQUEMENT en JSON : {"found": true|false, "x": entier, "y": entier, "confidence": 0.0-1.0, "label": "texte de l\'élément"}',
    `x, y = CENTRE de l'élément en pixels de cette image (0 <= x < ${W}, 0 <= y < ${H}). found false si tu n'es pas sûr.`
  ].join('\n'), { http, signal, json: true });
  let j = null;
  try { j = JSON.parse(raw); } catch { const m = String(raw).match(/\{[\s\S]*\}/); if (m) { try { j = JSON.parse(m[0]); } catch { /* ignore */ } } }
  if (!j || !j.found || !Number.isFinite(Number(j.x)) || !Number.isFinite(Number(j.y))) return null;
  return { x: Number(j.x), y: Number(j.y), confidence: Number(j.confidence) || 0.5, label: j.label || '' };
}

/**
 * Cherche un élément : 1) analyse rapide de l'écran entier ; 2) si introuvable ou douteux,
 * analyse approfondie par zones (4 quarts zoomés x2, avec chevauchement).
 */
async function find(n, target, { http, signal, onStage }) {
  showOverlay('Claudette cherche sur cet écran');
  const { img, d } = await capture(n);
  const full = fit28(img);
  onStage?.('Analyse rapide de l\'écran');
  const f1 = saveTmp(full.img, `find${d.n}`);
  let hit = await askLocate(f1, full.W, full.H, target, { http, signal });
  let pass = 'rapide';
  if (hit) hit = { ...hit, x: hit.x * full.sx, y: hit.y * full.sy };
  if (!hit || hit.confidence < 0.6) {
    pass = 'approfondie';
    onStage?.('Analyse approfondie (zoom par zones)');
    const { width, height } = img.getSize();
    const tw = Math.round(width * 0.58); const th = Math.round(height * 0.58);
    const zones = [[0, 0], [width - tw, 0], [0, height - th], [width - tw, height - th]];
    let best = hit;
    for (const [zx, zy] of zones) {
      if (signal?.aborted) break;
      const crop = img.crop({ x: zx, y: zy, width: tw, height: th });
      const z = fit28(crop);
      const f = saveTmp(z.img, `zone${d.n}`);
      const h = await askLocate(f, z.W, z.H, target, { http, signal });
      if (h && (!best || h.confidence > best.confidence)) best = { ...h, x: zx + h.x * z.sx, y: zy + h.y * z.sy };
      if (best && best.confidence >= 0.85) break;
    }
    hit = best;
  }
  if (hit) pulse(d, hit.x, hit.y, 'trouvé');
  return { hit: hit && { ...hit, x: Math.round(hit.x), y: Math.round(hit.y) }, pass, d, image: thumb(img) };
}

function shutdown() {
  hideOverlay(0);
  if (helper) { try { helper.kill(); } catch { /* ignore */ } }
}

module.exports = { displays, display, listText, capture, click, move, drag, scroll, typeText, pressKeys, look, find, showOverlay, hideOverlay, onStop, shutdown, emergencyStop };
