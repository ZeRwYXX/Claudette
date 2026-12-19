/**
 * web/search.js — Recherche web sans clé API.
 *  - DuckDuckGo (version HTML, scraping léger) — par défaut
 *  - SearXNG (instance perso, API JSON) — si configurée
 *  - Repli automatique via Chrome (puppeteer) si DuckDuckGo renvoie un défi anti-bot
 */
const { get, decode, ensureEnabled, webSettings } = require('./fetch');
const log = require('../logger').scope('web');

const strip = (s) => decode(String(s).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

function parseDuckHtml(html) {
  const results = [];
  const blocks = html.split(/<div[^>]+class="[^"]*\bresult\b[^"]*"/i).slice(1);
  for (const b of blocks) {
    if (/result--ad\b/.test(b.slice(0, 200))) continue;
    const a = b.match(/<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!a) continue;
    let href = decode(a[1]);
    const uddg = href.match(/[?&]uddg=([^&]+)/);
    if (uddg) href = decodeURIComponent(uddg[1]);
    if (href.startsWith('//')) href = 'https:' + href;
    if (!/^https?:\/\//.test(href) || /duckduckgo\.com\/y\.js/.test(href)) continue;
    const sn = b.match(/class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/i);
    results.push({ title: strip(a[2]), url: href, snippet: sn ? strip(sn[1]) : '' });
  }
  return results;
}

async function duckduckgo(query, max) {
  const { region } = webSettings();
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}&kl=${encodeURIComponent(region || 'fr-fr')}`;
  const r = await get(url);
  const results = parseDuckHtml(r.body);
  if (!results.length && /anomaly|challenge|captcha/i.test(r.body)) {
    const e = new Error('DuckDuckGo a renvoyé un défi anti-bot');
    e.code = 'CHALLENGE';
    throw e;
  }
  return results.slice(0, max);
}

async function searxng(query, max) {
  const base = String(webSettings().searxngUrl || '').replace(/\/+$/, '');
  if (!base) throw new Error('URL SearXNG non configurée (Paramètres → Web).');
  const r = await get(`${base}/search?q=${encodeURIComponent(query)}&format=json&language=fr`, { accept: 'application/json' });
  const j = JSON.parse(r.body);
  return (j.results || []).slice(0, max).map((x) => ({ title: x.title, url: x.url, snippet: x.content || '' }));
}

/** Recherche principale. */
async function search(query, { max } = {}) {
  ensureEnabled();
  const q = String(query || '').trim().slice(0, 300);
  if (!q) return [];
  const s = webSettings();
  const n = max || s.maxResults || 6;
  const t0 = Date.now();
  log.info(`Recherche « ${q} » (${s.engine === 'searxng' ? 'SearXNG' : 'DuckDuckGo'})`);
  let results;
  try {
    results = s.engine === 'searxng' ? await searxng(q, n) : await duckduckgo(q, n);
  } catch (e) {
    // Repli : la même recherche via Chrome piloté (si autorisé)
    const browser = require('./browser');
    if (s.engine !== 'searxng' && browser.isEnabled()) {
      log.warn(`${e.message} — repli via Chrome…`);
      results = (await browser.searchDuck(q, s.region)).slice(0, n);
    } else throw e;
  }
  log.info(`   ${results.length} résultat(s) en ${Date.now() - t0} ms${results[0] ? ' — 1er : ' + results[0].url : ''}`);
  return results;
}

module.exports = { search, parseDuckHtml };
