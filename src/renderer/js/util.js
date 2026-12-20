/* util.js — Helpers DOM et formatage partagés (namespace global App). */
window.App = window.App || {};

// Boutons de fenêtre maison (toutes les fenêtres qui ont .win-ctrls) ; double-clic sur la barre = agrandir
document.addEventListener('DOMContentLoaded', () => {
  if (!window.api?.win) return;
  const setMax = (s) => document.documentElement.classList.toggle('maximized', !!s?.maximized);
  document.querySelectorAll('.win-ctrls .wc').forEach((b) => b.addEventListener('click', async () => setMax(await window.api.win.control(b.dataset.wc))));
  window.api.win.onState(setMax);
  document.querySelector('.titlebar')?.addEventListener('dblclick', (e) => { if (!e.target.closest('button, select, input')) window.api.win.control('max').then(setMax); });
});

App.util = (() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  /** Crée un élément : el('div', { class: 'x', onclick: fn }, [enfants | texte]) */
  function el(tag, attrs = {}, children = []) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else if (k === 'class') n.className = v;
      else if (k === 'html') n.innerHTML = v;
      else if (k === 'text') n.textContent = v;
      else if (k === 'dataset') Object.assign(n.dataset, v);
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const c of [].concat(children)) {
      if (c === null || c === undefined || c === false) continue;
      n.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return n;
  }

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => (Date.now().toString(36) + Math.random().toString(36).slice(2, 8)).toLowerCase();

  function fmtBytes(n) {
    if (!n) return '0 o';
    const u = ['o', 'Ko', 'Mo', 'Go', 'To'];
    const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), u.length - 1);
    return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${u[i]}`;
  }

  const fmtTime = (ts) => new Date(ts).toLocaleTimeString(((window.i18n && window.i18n.lang) || 'en'), { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  function fmtAgo(ts) {
    const s = Math.round((Date.now() - ts) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `il y a ${Math.floor(s / 3600)} h`;
    return new Date(ts).toLocaleDateString(((window.i18n && window.i18n.lang) || 'en'));
  }

  function toast(msg, kind = 'info', ms = 3500) {
    const icon = { ok: 'check', warn: 'alert', err: 'alert', info: 'info' }[kind] || 'info';
    const t = el('div', { class: `toast ${kind}` }, [App.ic(icon), el('span', {}, String(msg).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))]);
    $('#toasts').append(t);
    setTimeout(() => t.remove(), ms);
  }

  async function copy(text) {
    await navigator.clipboard.writeText(text);
    toast('Copied to the clipboard', 'ok', 1500);
  }

  function throttleRaf(fn, minMs = 50) {
    let pending = false;
    let last = 0;
    return () => {
      if (pending) return;
      pending = true;
      const run = () => {
        const now = performance.now();
        if (now - last < minMs) return requestAnimationFrame(run);
        last = now;
        pending = false;
        fn();
      };
      requestAnimationFrame(run);
    };
  }

  const extLang = (name) => {
    const ext = String(name).split('.').pop().toLowerCase();
    return { lua: 'lua', js: 'javascript', ts: 'typescript', json: 'json', html: 'xml', css: 'css', sql: 'sql', cfg: 'ini', ps1: 'powershell', md: 'markdown', yml: 'yaml', yaml: 'yaml', xml: 'xml', py: 'python' }[ext] || '';
  };

  /** Bouton icône : ib('copy', 'Copier', onclick, 'cls') */
  const ib = (icon, title, onclick, cls = 'tb-btn') => el('button', { class: cls, title, onclick }, App.ic(icon));
  /** Bouton icône + libellé */
  const bt = (icon, label, onclick, cls = 'btn sm ghost') => el('button', { class: cls, onclick }, [App.ic(icon), el('span', {}, label)]);
  const cleanErr = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

  // ------------------------------------------------------------------ menus déroulants personnalisés
  // Remplace l'affichage natif d'un <select> (qui reste la source de vérité : value + événement change).
  let openMenu = null;
  const closeMenu = () => { if (openMenu) { openMenu.remove(); openMenu = null; } };
  document.addEventListener('mousedown', (e) => { if (openMenu && !openMenu.contains(e.target) && !e.target.closest('.dd-btn, .dd-anchor')) closeMenu(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
  window.addEventListener('resize', closeMenu);
  window.addEventListener('blur', closeMenu);

  function enhanceSelect(sel) {
    if (!sel || sel._enh) { sel?._enh?.refresh(); return; }
    sel.classList.add('native-hidden');
    const label = el('span', { class: 'dd-label' });
    const btn = el('button', { class: `dd-btn ${sel.dataset.dd || ''}`, type: 'button' }, [label, App.ic('chevron-down', 'dd-chev')]);
    sel.after(btn);
    const refresh = () => {
      const o = sel.options[sel.selectedIndex];
      label.textContent = o ? o.textContent : '';
      btn.title = sel.title || label.textContent;
      btn.disabled = sel.disabled;
    };
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (openMenu && openMenu._for === sel) return closeMenu();
      closeMenu();
      const menu = el('div', { class: 'dd-menu' });
      menu._for = sel;
      for (const o of sel.options) {
        if (o.hidden) continue;
        const selected = o.value === sel.value;
        menu.append(el('button', {
          class: `dd-item${selected ? ' sel' : ''}`, type: 'button',
          onclick: () => {
            closeMenu();
            if (sel.value !== o.value) { sel.value = o.value; sel.dispatchEvent(new Event('change', { bubbles: true })); }
            refresh();
          }
        }, [
          el('span', { class: 'dd-text' }, [el('span', { class: 'dd-main' }, o.textContent), o.dataset.desc ? el('span', { class: 'dd-desc' }, o.dataset.desc) : null]),
          selected ? App.ic('check', 'dd-check') : el('span', { class: 'dd-check' })
        ]));
      }
      document.body.append(menu);
      openMenu = menu;
      const r = btn.getBoundingClientRect();
      const mh = menu.offsetHeight;
      const mw = Math.max(menu.offsetWidth, r.width);
      menu.style.minWidth = `${r.width}px`;
      const up = r.bottom + mh + 8 > window.innerHeight && r.top - mh - 8 > 0;
      menu.style.top = `${up ? r.top - mh - 6 : r.bottom + 6}px`;
      menu.style.left = `${Math.min(r.left, window.innerWidth - mw - 8)}px`;
      menu.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
    });
    new MutationObserver(refresh).observe(sel, { childList: true, subtree: true, attributes: true });
    sel.addEventListener('change', refresh);
    sel._enh = { refresh, btn };
    refresh();
  }

  function enhanceAll(root = document) {
    for (const s of root.querySelectorAll('select:not([data-native])')) enhanceSelect(s);
  }
  const refreshSelects = (root = document) => root.querySelectorAll('select').forEach((s) => s._enh?.refresh());

  /** Popover ancré sur un élément (au-dessus si pas de place dessous). */
  function popover(anchor, content, cls = '') {
    if (openMenu && openMenu._for === anchor) { closeMenu(); return null; }
    closeMenu();
    const menu = el('div', { class: `dd-menu pop ${cls}` }, content);
    menu._for = anchor;
    document.body.append(menu);
    openMenu = menu;
    const r = anchor.getBoundingClientRect();
    const mh = menu.offsetHeight;
    const mw = menu.offsetWidth;
    const up = r.bottom + mh + 8 > window.innerHeight;
    menu.style.top = `${up ? r.top - mh - 8 : r.bottom + 8}px`;
    menu.style.left = `${Math.max(8, Math.min(r.right - mw, window.innerWidth - mw - 8))}px`;
    return menu;
  }

  return { $, $$, el, esc, uid, fmtBytes, fmtTime, fmtAgo, toast, copy, throttleRaf, extLang, ib, bt, cleanErr, enhanceSelect, enhanceAll, refreshSelects, popover, closeMenu };
})();
