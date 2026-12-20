/**
 * i18n.js — Translates the interface into the chosen language.
 *
 * The interface is written in English. This script watches the page and swaps English text and
 * attributes (title, placeholder, aria-label, data-tip…) for the chosen language, using the
 * dictionary sent by the main process. Messages (Markdown answers, user bubbles), code, terminals
 * and fields the user types into are never touched.
 */
(function () {
  let payload = { lang: 'en', dict: {} };
  try { payload = (window.api && window.api.i18n && window.api.i18n.get()) || payload; } catch { /* anglais */ }
  const lang = payload.lang || 'en';
  const dict = payload.dict || {};
  document.documentElement.lang = lang;

  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [];
  for (const [k, v] of Object.entries(dict)) {
    if (!/\{\d\}|#/.test(k)) continue;
    const order = [];
    const src = k.split(/(\{\d\}|#)/).map((part) => {
      if (/^\{\d\}$/.test(part)) { order.push(Number(part[1])); return '([\\s\\S]+?)'; }
      if (part === '#') { order.push('#'); return '(\\d+)'; }
      return esc(part);
    }).join('');
    try { patterns.push({ re: new RegExp(`^${src}$`), order, to: v }); } catch { /* */ }
  }
  patterns.sort((a, b) => b.re.source.length - a.re.source.length);

  function tr(s) {
    if (typeof s !== 'string' || lang === 'en') return s;
    const core = s.trim();
    if (!core || core.length > 400 || !/[A-Za-z]/.test(core)) return s;
    let out = dict[core];
    if (out === undefined) {
      for (const p of patterns) {
        const m = core.match(p.re);
        if (!m) continue;
        let k = 0; const vals = {}; let hash = null;
        for (const o of p.order) { const v = m[++k]; if (o === '#') hash = v; else vals[o] = tr(v); }
        out = p.to.replace(/\{(\d)\}/g, (x, i) => vals[i] ?? x).replace(/#/g, () => hash ?? '#');
        break;
      }
    }
    if (out === undefined) return s;
    return s.match(/^\s*/)[0] + out + s.match(/\s*$/)[0];
  }

  window.i18n = { lang, t: (s, ...a) => (dict[s] ?? s).replace(/\{(\d)\}/g, (m, i) => (a[i] !== undefined ? String(a[i]) : m)), tr };
  if (lang === 'en') return;

  // ce qui n'est jamais traduit : réponses Markdown, bulles utilisateur, code, terminaux, saisies
  const SKIP = '.md, .bubble, pre, code, textarea, [contenteditable], .xterm, .term-out, .console-out, .think, .no-i18n, #fileTree, script, style';
  // a field's own hint (placeholder, title) is translated, never what is typed in it
  const SKIP_ATTR = '.md, .bubble, pre, code, .xterm, .term-out, .console-out, .think, .no-i18n, #fileTree, script, style';
  const FIELD = 'textarea, [contenteditable]';
  const ATTRS = ['title', 'placeholder', 'aria-label', 'data-tip', 'data-title', 'data-desc', 'alt', 'label'];
  const done = new WeakMap();   // nœud texte → texte qu'on y a mis (évite de retraduire en boucle)

  function textNode(n) {
    const v = n.nodeValue;
    if (done.get(n) === v) return;
    const p = n.parentElement;
    if (!p || p.closest(SKIP)) return;
    const out = tr(v);
    done.set(n, out);
    if (out !== v) n.nodeValue = out;
  }
  function attrs(elm) {
    if (elm.closest(SKIP_ATTR)) return;
    for (const a of ATTRS) {
      const v = elm.getAttribute(a);
      if (!v) continue;
      const out = tr(v);
      if (out !== v) elm.setAttribute(a, out);
    }
    if (elm.tagName === 'INPUT' && /^(button|submit)$/i.test(elm.type) && elm.value) { const o = tr(elm.value); if (o !== elm.value) elm.value = o; }
  }
  function walk(root) {
    if (root.nodeType === 3) return textNode(root);
    if (root.nodeType !== 1) return;
    if (root.matches && root.matches(SKIP)) { if (root.matches(FIELD)) attrs(root); return; }
    attrs(root);
    const it = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => {
        if (n.nodeType === 1 && n.matches(SKIP)) { if (n.matches(FIELD)) attrs(n); return NodeFilter.FILTER_REJECT; }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    let n;
    while ((n = it.nextNode())) { if (n.nodeType === 3) textNode(n); else attrs(n); }
  }

  const titleEl = () => document.querySelector('title');
  function fixTitle() { const o = tr(document.title); if (o !== document.title) document.title = o; }

  const mo = new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'characterData') textNode(m.target);
      else if (m.type === 'attributes') attrs(m.target);
      else for (const n of m.addedNodes) walk(n);
    }
  });
  function start() {
    walk(document.body);
    fixTitle();
    mo.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    const te = titleEl();
    if (te) new MutationObserver(fixTitle).observe(te, { childList: true, characterData: true, subtree: true });
  }
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
