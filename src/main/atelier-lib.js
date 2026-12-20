/**
 * atelier-lib.js — Bibliothèque de style de l'IA pour l'Atelier.
 *  - designs : CSS appliqué à tout le panneau Atelier (cartes, liens, schémas), choisi ou créé par l'IA
 *    en silence au début d'un travail, puis réutilisé quand il colle au sujet ;
 *  - kits    : CSS + JS de ses schémas libres (op « visual ») — une infographie réussie devient un kit réutilisable.
 * Tout est rangé dans <données>/atelier/{designs,kits}/*.json, avec un compteur d'utilisation.
 */
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const ROOT = () => path.join(app.getPath('userData'), 'atelier');
const KINDS = { design: 'designs', kit: 'kits' };
const slug = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

/** CSS sans fuite : pas d'@import, pas d'URL externe (images en data: seulement), pas de sortie de balise. */
function cleanCss(css, max = 40_000) {
  return String(css || '')
    .slice(0, max)
    .replace(/<\/?style[^>]*>/gi, '')
    .replace(/@import[^;]*;?/gi, '')
    .replace(/url\(\s*(['"]?)(?!data:)[^)]*\1\s*\)/gi, 'none')
    .replace(/expression\s*\(|behavior\s*:|-moz-binding/gi, '');
}

function dir(kind) {
  const d = path.join(ROOT(), KINDS[kind]);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function get(kind, name) {
  try { return JSON.parse(fs.readFileSync(path.join(dir(kind), `${slug(name)}.json`), 'utf8')); } catch { return null; }
}
function save(kind, rec) {
  const id = slug(rec.name);
  if (!id) throw new Error('name required');
  const prev = get(kind, id) || {};
  const out = {
    ...prev,
    name: id,
    description: String(rec.description ?? prev.description ?? '').slice(0, 200),
    tags: (Array.isArray(rec.tags) ? rec.tags : String(rec.tags || '').split(/[,;]/)).map((t) => String(t).trim().toLowerCase()).filter(Boolean).slice(0, 12),
    css: cleanCss(rec.css ?? prev.css),
    ...(kind === 'kit' ? { js: String(rec.js ?? prev.js ?? '').slice(0, 30_000), example: String(rec.example ?? prev.example ?? '').slice(0, 12_000) } : {}),
    uses: prev.uses || 0,
    created: prev.created || new Date().toISOString(),
    updated: new Date().toISOString()
  };
  fs.writeFileSync(path.join(dir(kind), `${id}.json`), JSON.stringify(out, null, 2));
  return out;
}
function touch(kind, name) {
  const r = get(kind, name);
  if (!r) return null;
  r.uses = (r.uses || 0) + 1;
  r.lastUsed = new Date().toISOString();
  fs.writeFileSync(path.join(dir(kind), `${r.name}.json`), JSON.stringify(r, null, 2));
  return r;
}
function list(kind) {
  seed();
  return fs.readdirSync(dir(kind)).filter((f) => f.endsWith('.json')).map((f) => { try { return JSON.parse(fs.readFileSync(path.join(dir(kind), f), 'utf8')); } catch { return null; } })
    .filter(Boolean).sort((a, b) => (b.uses || 0) - (a.uses || 0) || String(b.updated).localeCompare(String(a.updated)));
}
/** Design de la bibliothèque qui colle le mieux à un texte (mots du sujet ↔ étiquettes / description). */
function pick(text) {
  const words = new Set(String(text || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter((w) => w.length > 2));
  const syn = { ram: 'materiel', vram: 'materiel', gpu: 'materiel', cpu: 'materiel', pc: 'materiel', moe: 'materiel', serveur: 'architecture', client: 'architecture', base: 'architecture', flux: 'flux', etapes: 'flux' };
  for (const w of [...words]) if (syn[w]) words.add(syn[w]);
  let best = null;
  for (const d of list('design')) {
    const hay = `${(d.tags || []).join(' ')} ${d.description || ''}`.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    let s = (d.uses || 0) * 0.1;
    for (const w of words) if (hay.includes(w)) s += 2;
    if (!best || s > best.s) best = { d, s };
  }
  return best?.d || null;
}

/** Résumé court pour le prompt : ce que l'IA a déjà dans sa bibliothèque. */
function summary(max = 10) {
  const fmt = (r) => `${r.name}${r.tags?.length ? ` [${r.tags.slice(0, 4).join(', ')}]` : ''}${r.description ? ` — ${r.description.slice(0, 70)}` : ''}`;
  const d = list('design').slice(0, max).map(fmt);
  const k = list('kit').slice(0, max).map(fmt);
  return `designs : ${d.length ? d.join(' · ') : '(none)'}\n  kits : ${k.length ? k.join(' · ') : '(none)'}`;
}

// ---------------------------------------------------------------------------
// Format « zones » : STRUCTURE seulement (mise en page, aucune couleur ni effet). Tout le style vient du CSS
// que l'IA écrit elle-même pour ce schéma (ou d'un de SES kits) : la bibliothèque part vide, rien n'est imposé.
// ---------------------------------------------------------------------------
const ZONES_BASE_CSS = `.z-row{display:flex;align-items:stretch}
.z-zone{position:relative;flex:1;min-width:0}
.z-items{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr))}
.z-item{position:relative;min-width:0}
.z-item>b,.z-item>span{display:block}
.z-grid{display:grid;grid-template-columns:repeat(var(--cols,10),1fr)}
.z-grid i{display:block;aspect-ratio:1}
.z-bar{overflow:hidden}.z-bar>i{display:block;height:100%}
.z-link{flex:0 0 auto;display:flex;flex-direction:column;align-items:center;justify-content:center;min-width:70px}
.z-link .z-line{display:block;width:100%}`;

/** Anciens éléments pré-installés (ancienne version) : retirés, la bibliothèque n'appartient qu'à l'IA. */
let cleaned = false;
function seed() {
  if (cleaned) return;
  cleaned = true;
  const old = [['kit', 'usine-neon', 'Neon infographic: zones (cyan/pink)'], ['design', 'neon-nuit', 'Midnight-blue background, cards with a neon cyan border']];
  for (const [k, n, desc] of old) {
    const r = get(k, n);
    if (r && String(r.description || '').startsWith(desc)) try { fs.unlinkSync(path.join(dir(k), `${n}.json`)); } catch { /* */ }
  }
}

// ---------------------------------------------------------------------------
// atelier://v/?d=<base64url {html, css, js}> : page d'un schéma libre, pour une iframe sandbox (origine opaque).
// CSP sans réseau : le code de l'IA ne peut ni joindre Internet ni toucher à l'application.
// ---------------------------------------------------------------------------
const BASE_CSS = 'html,body{margin:0}body{background:transparent;color:#e8e6e3;font:13px/1.45 "Segoe UI",system-ui,sans-serif;overflow:hidden}*{box-sizing:border-box}';
const SIZE_JS = '(function(){var s=function(){var d=document.documentElement;parent.postMessage({atVis:1,h:Math.ceil(document.body?Math.max(document.body.scrollHeight,document.body.getBoundingClientRect().height):d.scrollHeight)},"*")};if(window.ResizeObserver)new ResizeObserver(s).observe(document.documentElement);addEventListener("load",s);setTimeout(s,60);setTimeout(s,900);setTimeout(s,2500);})();';
const CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:";
function doc(url) {
  let d = {};
  try {
    const raw = new URL(url).searchParams.get('d') || '';
    d = JSON.parse(Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  } catch { d = { html: '<p style="padding:12px">Unreadable diagram.</p>' }; }
  const esc = (s) => String(s || '').replace(/<\/(script|style)/gi, '<\\/$1');
  return `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}</style><style>${esc(cleanCss(d.css, 80_000))}</style></head><body>${String(d.html || '')}<script>${SIZE_JS}</script><script>try{${esc(d.js)}}catch(e){console.error(e)}</script></body></html>`;
}
function registerProtocol() {
  require('electron').protocol.handle('atelier', (req) => new Response(doc(req.url), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': CSP } }));
}

module.exports = { get, save, touch, list, pick, summary, cleanCss, slug, doc, registerProtocol, ZONES_BASE_CSS };
