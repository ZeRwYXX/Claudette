/**
 * web/browser.js — Pilotage de Chrome via puppeteer-core.
 *  - source "local"    : chrome.exe / msedge.exe installé (chemin auto-détecté ou configuré)
 *  - source "embedded" : Chrome for Testing téléchargé dans le dossier de l'app (à la demande)
 *  - mode Headless (invisible) ou Visible (suivre l'action à l'écran)
 *
 * Profil dédié (dossier de l'app) : on ne touche jamais au profil Chrome personnel
 * sauf si l'utilisateur en indique un explicitement. Téléchargements bloqués.
 * Chaque action (navigation, clic, saisie…) est journalisée dans la console (scope « chrome »).
 */
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const settings = require('../settings');
const { assertUrl, decode } = require('./fetch');
const log = require('../logger').scope('chrome');

let puppeteer = null;
let browser = null;
let page = null;
let launching = null;
let launchedWith = '';

function cfg() {
  return settings.get().browser;
}

function isEnabled() {
  return !!cfg().enabled;
}

function ensureEnabled() {
  if (!isEnabled()) throw new Error('Contrôle de Chrome désactivé (interrupteur « Chrome » dans la barre du haut).');
}

function embeddedDir() {
  return path.join(app.getPath('userData'), 'chromium');
}

const exists = (p) => { try { return !!p && fs.statSync(p).isFile(); } catch { return false; } };

/** Liste les navigateurs Chromium détectés sur le PC. */
function detect() {
  const env = process.env;
  const pf = env.ProgramFiles || 'C:\\Program Files';
  const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = env.LOCALAPPDATA || '';
  const list = [
    ['Google Chrome', path.join(pf, 'Google\\Chrome\\Application\\chrome.exe')],
    ['Google Chrome (x86)', path.join(pf86, 'Google\\Chrome\\Application\\chrome.exe')],
    ['Google Chrome (utilisateur)', path.join(local, 'Google\\Chrome\\Application\\chrome.exe')],
    ['Microsoft Edge', path.join(pf86, 'Microsoft\\Edge\\Application\\msedge.exe')],
    ['Microsoft Edge', path.join(pf, 'Microsoft\\Edge\\Application\\msedge.exe')],
    ['Brave', path.join(pf, 'BraveSoftware\\Brave-Browser\\Application\\brave.exe')]
  ];
  return list.filter(([, p]) => exists(p)).map(([name, p]) => ({ name, path: p }));
}

async function embeddedPath() {
  const b = require('@puppeteer/browsers');
  const installed = await b.getInstalledBrowsers({ cacheDir: embeddedDir() });
  const chrome = installed.find((x) => x.browser === b.Browser.CHROME);
  return chrome ? chrome.executablePath : null;
}

async function executablePath() {
  const c = cfg();
  if (c.source === 'embedded') {
    const p = await embeddedPath();
    if (!p) throw new Error('Chromium embarqué non téléchargé (Paramètres → Chrome → Télécharger).');
    return p;
  }
  if (c.executablePath) {
    if (!exists(c.executablePath)) throw new Error(`Navigateur introuvable : ${c.executablePath}`);
    return c.executablePath;
  }
  const found = detect()[0];
  if (!found) throw new Error('Aucun Chrome/Edge détecté — indique le chemin de chrome.exe ou télécharge le Chromium embarqué.');
  return found.path;
}

/** Télécharge Chrome for Testing (stable) dans le dossier de l'app. */
async function installEmbedded(onProgress) {
  const b = require('@puppeteer/browsers');
  const platform = b.detectBrowserPlatform();
  const buildId = await b.resolveBuildId(b.Browser.CHROME, platform, 'stable');
  log.info(`Téléchargement de Chrome for Testing ${buildId}…`);
  let lastPct = -1;
  const r = await b.install({
    browser: b.Browser.CHROME,
    buildId,
    cacheDir: embeddedDir(),
    downloadProgressCallback: (done, total) => {
      const pct = total ? Math.floor((done / total) * 100) : 0;
      if (pct !== lastPct) { lastPct = pct; onProgress?.({ pct }); if (pct % 20 === 0) log.info(`   ${pct}%`); }
    }
  });
  log.info(`Chromium embarqué prêt : ${r.executablePath}`);
  return { ok: true, path: r.executablePath, buildId };
}

async function getBrowser() {
  ensureEnabled();
  const c = cfg();
  const sig = `${c.source}|${c.executablePath}|${c.headless}|${c.profileDir}`;
  if (browser?.connected && sig === launchedWith) return browser;
  if (browser && sig !== launchedWith) await close();
  if (launching) return launching;

  launching = (async () => {
    puppeteer ||= require('puppeteer-core');
    const exe = await executablePath();
    const userDataDir = c.profileDir || path.join(app.getPath('userData'), 'chrome-profile');
    log.info(`Lancement de ${path.basename(exe)} (${c.headless ? 'headless' : 'visible'}) — profil ${userDataDir}`);
    browser = await puppeteer.launch({
      executablePath: exe,
      headless: !!c.headless,
      userDataDir,
      defaultViewport: c.headless ? { width: 1366, height: 860 } : null,
      args: ['--no-first-run', '--no-default-browser-check', '--disable-features=Translate,MediaRouter', '--lang=fr-FR']
    });
    launchedWith = sig;
    browser.on('disconnected', () => { log.info('Navigateur fermé.'); browser = null; page = null; });
    return browser;
  })().finally(() => { launching = null; });
  return launching;
}

async function getPage() {
  const b = await getBrowser();
  if (page && !page.isClosed()) return page;
  const pages = await b.pages();
  page = pages[0] || (await b.newPage());
  page.setDefaultNavigationTimeout(cfg().navTimeoutMs || 30000);
  page.setDefaultTimeout(15000);
  if (cfg().blockDownloads !== false) {
    const cdp = await page.createCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
  }
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) log.info(`${f.url()}`); });
  page.on('popup', (p) => log.info(`Popup ouverte : ${p.url()}`));
  return page;
}

/** Extraction du contenu lisible de la page courante (exécutée dans la page). */
async function extract(p, maxChars) {
  return p.evaluate((max) => {
    const root = (document.querySelector('main, article, [role=main], .markdown-body, #content') || document.body).cloneNode(true);
    root.querySelectorAll('script,style,noscript,svg,nav,footer,header,aside,iframe,form').forEach((n) => n.remove());
    root.querySelectorAll('pre').forEach((pre) => { pre.textContent = '\n```\n' + pre.innerText + '\n```\n'; });
    root.querySelectorAll('h1,h2,h3,h4').forEach((h) => { h.textContent = '\n' + '#'.repeat(Number(h.tagName[1])) + ' ' + h.innerText + '\n'; });
    const text = (root.innerText || root.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
    const links = [...document.querySelectorAll('a[href]')]
      .map((a) => ({ text: (a.innerText || a.title || '').trim().slice(0, 100), href: a.href }))
      .filter((l) => l.text && /^https?:/.test(l.href))
      .slice(0, 60);
    return { title: document.title, url: location.href, text: text.slice(0, max), truncated: text.length > max, links };
  }, maxChars);
}

/** Ouvre une URL et renvoie titre, texte, liens. */
async function open(url, { maxChars = 12000 } = {}) {
  const u = assertUrl(url);
  const p = await getPage();
  log.info(`Ouverture ${u.href}`);
  const t0 = Date.now();
  await p.goto(u.href, { waitUntil: 'domcontentloaded' });
  await p.waitForNetworkIdle({ idleTime: 500, timeout: 6000 }).catch(() => {});
  const data = await extract(p, maxChars);
  log.info(`   « ${data.title} » — ${data.text.length} caractères, ${data.links.length} liens (${Date.now() - t0} ms)`);
  return data;
}

async function screenshot() {
  const p = await getPage();
  const b64 = await p.screenshot({ encoding: 'base64', type: 'jpeg', quality: 70 });
  log.info(`Capture de ${p.url()}`);
  return { url: p.url(), dataUrl: `data:image/jpeg;base64,${b64}` };
}

/** Repli de recherche : DuckDuckGo HTML ouvert dans Chrome. */
async function searchDuck(query, region) {
  const p = await getPage();
  await p.goto(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}&kl=${encodeURIComponent(region || 'fr-fr')}`, { waitUntil: 'domcontentloaded' });
  const html = await p.content();
  return require('./search').parseDuckHtml(html);
}

/**
 * Exécute un scénario de test / d'automatisation.
 * Étapes : goto{url} · click{selector|text} · type{selector,text} · press{key} · waitFor{selector}
 *          wait{ms} · expectText{text} · expectTitle{text} · extract{} · screenshot{}
 */
async function runSteps(steps) {
  if (!Array.isArray(steps) || !steps.length) throw new Error('Scénario vide (tableau JSON d\'étapes attendu).');
  if (steps.length > 50) throw new Error('50 étapes maximum.');
  const p = await getPage();
  const results = [];
  log.info(`Scénario web : ${steps.length} étape(s)`);
  for (const [i, s] of steps.entries()) {
    const label = `${i + 1}. ${s.action}`;
    try {
      let info = '';
      switch (s.action) {
        case 'goto':
          await p.goto(assertUrl(s.url).href, { waitUntil: 'domcontentloaded' });
          info = p.url();
          break;
        case 'click':
          if (s.selector) await p.click(s.selector);
          else if (s.text) {
            const el = await p.waitForSelector(`::-p-text(${s.text})`, { timeout: 8000 });
            await el.click();
          } else throw new Error('selector ou text requis');
          info = s.selector || s.text;
          log.info(`   clic : ${info}`);
          break;
        case 'type':
          await p.type(s.selector, String(s.text ?? ''), { delay: 15 });
          info = `${s.selector} ← ${String(s.text).slice(0, 40)}`;
          log.info(`   ⌨ saisie : ${s.selector}`);
          break;
        case 'press':
          await p.keyboard.press(s.key || 'Enter');
          info = s.key || 'Enter';
          break;
        case 'waitFor':
          await p.waitForSelector(s.selector, { timeout: s.timeout || 15000 });
          info = s.selector;
          break;
        case 'wait':
          await new Promise((r) => setTimeout(r, Math.min(Number(s.ms) || 1000, 15000)));
          info = `${s.ms} ms`;
          break;
        case 'expectText': {
          const body = await p.evaluate(() => document.body.innerText);
          if (!body.includes(s.text)) throw new Error(`texte absent : « ${s.text} »`);
          info = `« ${s.text} » trouvé`;
          break;
        }
        case 'expectTitle': {
          const t = await p.title();
          if (!t.includes(s.text)) throw new Error(`titre « ${t} » ne contient pas « ${s.text} »`);
          info = t;
          break;
        }
        case 'extract': {
          const d = await extract(p, s.maxChars || 6000);
          results.push({ step: label, ok: true, info: d.title, data: d });
          continue;
        }
        case 'screenshot': {
          const shot = await screenshot();
          results.push({ step: label, ok: true, info: shot.url, image: shot.dataUrl });
          continue;
        }
        default:
          throw new Error(`action inconnue « ${s.action} »`);
      }
      results.push({ step: label, ok: true, info });
    } catch (e) {
      log.warn(`   ${label} : ${e.message}`);
      results.push({ step: label, ok: false, info: e.message });
      if (!s.optional) break;
    }
  }
  const ok = results.every((r) => r.ok) && results.length === steps.length;
  log[ok ? 'info' : 'warn'](`Scénario ${ok ? 'réussi ' : 'en échec '} (${results.filter((r) => r.ok).length}/${steps.length})`);
  return { ok, results };
}

async function close() {
  const b = browser;
  browser = null;
  page = null;
  launchedWith = '';
  if (b) { try { await b.close(); } catch { /* déjà fermé */ } }
  return { ok: true };
}

function state() {
  return { enabled: isEnabled(), running: !!browser?.connected, url: page && !page.isClosed() ? page.url() : null, headless: !!cfg().headless, detected: detect() };
}

module.exports = { isEnabled, detect, embeddedPath, installEmbedded, open, screenshot, runSteps, searchDuck, close, state, decode };
