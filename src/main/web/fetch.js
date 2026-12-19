/**
 * web/fetch.js — Téléchargement HTTP léger + extraction du texte lisible d'une page HTML.
 * Utilisé par la recherche, le RAG et l'inspection GitHub (sans navigateur).
 */
const settings = require('../settings');
const log = require('../logger').scope('web');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const MAX_BYTES = 3 * 1024 * 1024;

function webSettings() {
  return settings.get().web;
}

function ensureEnabled() {
  if (!webSettings().enabled) throw new Error('Recherche web désactivée (interrupteur « Web » dans la barre du haut).');
}

/** N'autorise que http(s) : pas de file://, chrome://, javascript:… */
function assertUrl(url) {
  let u;
  try { u = new URL(String(url).trim()); } catch { throw new Error(`URL invalide : ${url}`); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error(`Protocole refusé : ${u.protocol}`);
  return u;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", hellip: '…', mdash: '—', ndash: '–', laquo: '«', raquo: '»', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç' };
function decode(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z0-9#]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}

/** HTML → texte « markdown-like » (titres, listes, blocs de code conservés). */
function htmlToText(html) {
  let h = String(html)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|nav|footer|header|form|iframe|aside|template)\b[\s\S]*?<\/\1>/gi, ' ');
  const main = h.match(/<(main|article)\b[\s\S]*?<\/\1>/i);
  if (main && main[0].length > 1500) h = main[0];
  const title = (String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
  h = h
    .replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_, c) => '\n```\n' + c.replace(/<[^>]+>/g, '') + '\n```\n')
    .replace(/<h([1-6])[^>]*>/gi, (_, n) => '\n' + '#'.repeat(Number(n)) + ' ')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<(br|\/p|\/div|\/h\d|\/tr|\/li|\/table|\/section)[^>]*>/gi, '\n')
    .replace(/<td[^>]*>/gi, ' | ')
    .replace(/<[^>]+>/g, '');
  const text = decode(h)
    .replace(/[ \t ]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { title: title ? decode(title).trim() : '', text };
}

/** GET avec timeout, UA navigateur, limite de taille. */
async function get(url, { accept = 'text/html,application/json;q=0.9,*/*;q=0.8', timeoutMs, headers = {} } = {}) {
  const u = assertUrl(url);
  const res = await fetch(u, {
    headers: { 'User-Agent': UA, Accept: accept, 'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8', ...headers },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs || webSettings().timeoutMs || 12000)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} sur ${u.hostname}`);
  const len = Number(res.headers.get('content-length') || 0);
  if (len > MAX_BYTES) throw new Error(`Page trop lourde (${(len / 1048576).toFixed(1)} Mo)`);
  const body = await res.text();
  return { url: res.url, status: res.status, type: res.headers.get('content-type') || '', body: body.slice(0, MAX_BYTES) };
}

/** Télécharge une page et renvoie son texte (tronqué à maxChars). */
async function fetchPage(url, { maxChars } = {}) {
  ensureEnabled();
  const limit = maxChars || webSettings().maxCharsPerPage || 4000;
  const r = await get(url);
  log.info(`↓ GET ${r.url} (${r.status}, ${(r.body.length / 1024).toFixed(0)} Ko)`);
  if (/json/i.test(r.type)) return { url: r.url, title: r.url, text: r.body.slice(0, limit), truncated: r.body.length > limit };
  if (!/html/i.test(r.type)) return { url: r.url, title: r.url.split('/').pop(), text: r.body.slice(0, limit), truncated: r.body.length > limit };
  const { title, text } = htmlToText(r.body);
  return { url: r.url, title: title || r.url, text: text.slice(0, limit), truncated: text.length > limit, short: text.length < 400 };
}

module.exports = { UA, get, fetchPage, htmlToText, decode, assertUrl, ensureEnabled, webSettings };
