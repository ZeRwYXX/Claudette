/**
 * i18n.js — Interface languages.
 *
 * The source is written in English. Each other language is a JSON file in src/i18n/<code>.json
 * mapping the English text to its translation. Keys may hold placeholders {0}, {1}… (and # for a count),
 * so already-formatted text such as "3 files" is matched by the "{0} files" entry.
 *
 * Main process: t('English text', ...args) and tr('already formatted text').
 * Windows: the dictionary is sent over IPC (i18n:get) and applied by renderer/js/i18n.js.
 */
const fs = require('fs');
const path = require('path');

const LANGUAGES = {
  en: { label: 'English', name: 'English' },
  fr: { label: 'Français', name: 'French' },
  es: { label: 'Español', name: 'Spanish' },
  de: { label: 'Deutsch', name: 'German' },
  it: { label: 'Italiano', name: 'Italian' },
  pt: { label: 'Português', name: 'Portuguese' }
};

let lang = 'en';
let dict = {};
let patterns = [];

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function compile() {
  patterns = [];
  for (const [k, v] of Object.entries(dict)) {
    if (!/\{\d\}|#/.test(k)) continue;
    const order = [];
    const src = k.split(/(\{\d\}|#)/).map((part) => {
      if (/^\{\d\}$/.test(part)) { order.push(Number(part[1])); return '([\\s\\S]+?)'; }
      if (part === '#') { order.push('#'); return '(\\d+)'; }
      return esc(part);
    }).join('');
    try { patterns.push({ re: new RegExp(`^${src}$`), order, to: v }); } catch { /* entrée invalide */ }
  }
  // les modèles les plus longs d'abord : « {0} files left » avant « {0} files »
  patterns.sort((a, b) => b.re.source.length - a.re.source.length);
}

function setLanguage(code) {
  lang = LANGUAGES[code] ? code : 'en';
  dict = {};
  if (lang !== 'en') {
    try { dict = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'i18n', `${lang}.json`), 'utf8')); } catch { dict = {}; }
  }
  compile();
  return lang;
}

/** Translates an English source string, then fills {0}, {1}… with args. */
function t(s, ...args) {
  const out = dict[s] ?? s;
  return args.length ? out.replace(/\{(\d)\}/g, (m, i) => (args[i] !== undefined ? String(args[i]) : m)) : out;
}

/** Translates text that is already formatted ("3 files" → "3 fichiers"). */
function tr(s) {
  if (typeof s !== 'string' || lang === 'en' || !s.trim()) return s;
  const lead = s.match(/^\s*/)[0];
  const trail = s.match(/\s*$/)[0];
  const core = s.trim();
  if (dict[core] !== undefined) return lead + dict[core] + trail;
  for (const p of patterns) {
    const m = core.match(p.re);
    if (!m) continue;
    let k = 0;
    const vals = {};
    let hash = null;
    for (const o of p.order) { const v = m[++k]; if (o === '#') hash = v; else vals[o] = tr(v); }
    return lead + p.to.replace(/\{(\d)\}/g, (x, i) => vals[i] ?? x).replace(/#/g, () => hash ?? '#') + trail;
  }
  return s;
}

module.exports = {
  LANGUAGES,
  setLanguage,
  t,
  tr,
  get lang() { return lang; },
  /** English name of the language, for the AI's instructions ("Answer in Spanish"). */
  languageName: () => LANGUAGES[lang].name,
  payload: () => ({ lang, dict, languages: Object.fromEntries(Object.entries(LANGUAGES).map(([k, v]) => [k, v.label])) })
};
