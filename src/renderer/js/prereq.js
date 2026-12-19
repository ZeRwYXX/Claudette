/* prereq.js — Outils installés automatiquement (Blender, Sollumz, génération d'images) : pastille d'avancement
 * dans le pied du chat, détail au clic, et acceptation (une fois) de la licence PyMateria de Sollumz. */
App.prereq = (() => {
  const { $, el, toast } = App.util;
  let st = null;
  let askedPym = false;
  const NAMES = { blender: 'Blender', sollumz: 'Sollumz (export GTA)', images: 'Génération d\'images IA', ai3d: 'Modélisation 3D par IA (TripoSR)' };

  function chip() {
    const btn = $('#prereqBtn');
    if (!btn || !st) return;
    const busy = Object.values(st).find((x) => x && x.status === 'install');
    const lic = st.sollumz?.status === 'licence';
    const err = Object.values(st).find((x) => x && x.status === 'erreur');
    btn.classList.toggle('hidden', !busy && !lic && !err);
    btn.classList.toggle('warn', !!err && !busy);
    $('#prereqText').textContent = busy ? (busy.pct != null ? `Installation ${Math.round(busy.pct)} %` : 'Installation…') : lic ? 'Licence Sollumz' : err ? 'Outil à réparer' : '';
    if (lic && !askedPym && !sessionStorage.getItem('pymLater')) { askedPym = true; setTimeout(askPymateria, 1500); }
  }
  async function askPymateria() {
    const body = el('div', {}, [
      el('p', {}, 'Pour exporter les shells, mappings et props au format du jeu (.ydr, .ybn), Sollumz utilise le composant PyMateria de Cfx.re (l\'éditeur de FiveM).'),
      el('p', {}, ['Il est soumis à une licence : ', el('a', { href: '#', onclick: (e) => { e.preventDefault(); window.api.files.openExternal('https://static.cfx.re/PyMateria-License-Agreement.pdf'); } }, 'lire la licence PyMateria'), '.']),
      el('p', { class: 'muted' }, 'Si tu l\'acceptes, Claudette l\'installe toute seule en arrière-plan, maintenant et après chaque réinstallation de Sollumz.')
    ]);
    const ok = await App.modal.confirm({ title: 'Licence PyMateria (Sollumz)', icon: 'shield', body, ok: 'J\'accepte la licence', okClass: 'primary', cancel: 'Plus tard' });
    if (!ok) { sessionStorage.setItem('pymLater', '1'); return; }
    toast('Installation de PyMateria en arrière-plan…', 'info');
    try { st = await window.api.prereq.acceptPymateria(); chip(); toast(st.sollumz?.status === 'ok' ? 'Sollumz est prêt.' : st.sollumz?.text || 'Sollumz : voir la console', st.sollumz?.status === 'ok' ? 'ok' : 'err', 6000); } catch (e) { toast(App.util.cleanErr(e), 'err'); }
  }
  async function details() {
    if (st?.sollumz?.status === 'licence') return askPymateria();
    // tous les composants connus : les outils installés par Claudette + ceux déclarés dans components.js (liste qui grandit)
    const keys = [...new Set([...Object.keys(NAMES), ...Object.keys(st || {}).filter((k) => st[k] && typeof st[k] === 'object' && st[k].status)])];
    const rows = keys.map((k) => {
      const x = st?.[k] || {};
      const n = NAMES[k] || x.label || k;
      const state = x.status === 'absent' && x.optional ? 'facultatif, absent' : '';
      return el('div', { class: `pq-row ${x.status || ''}` }, [
        App.ic(x.status === 'ok' ? 'check-circle' : x.status === 'erreur' ? 'alert' : x.status === 'install' ? 'download' : 'circle-dashed'),
        el('div', {}, [el('b', {}, n), el('span', {}, `${state ? `${state} — ` : ''}${x.text || '—'}`)]),
        x.status === 'install' && x.pct != null ? el('div', { class: 'meter' }, el('span', { style: `width:${x.pct}%` })) : null
      ]);
    });
    const again = await App.modal.confirm({ title: 'Outils et composants (vérifiés à chaque ouverture)', icon: 'download', body: el('div', { class: 'pq-list' }, rows), ok: 'Vérifier / réparer', okClass: 'primary', cancel: 'Fermer' });
    if (again) { toast('Vérification en cours…', 'info'); try { st = await window.api.prereq.retry(); chip(); } catch (e) { toast(App.util.cleanErr(e), 'err'); } }
  }
  async function init() {
    $('#prereqBtn')?.addEventListener('click', details);
    try { st = await window.api.prereq.status(); } catch { st = null; }
    chip();
    window.api.prereq.onStatus((p) => {
      if (!st) st = {};
      const prev = st[p.key]?.status;
      st[p.key] = p;
      chip();
      if (prev === 'install' && p.status === 'ok') toast(`${NAMES[p.key] || p.label || p.key} : prêt.`, 'ok', 4000);
      if (p.status === 'erreur' && prev !== 'erreur') toast(p.text, 'err', 7000);
    });
  }
  return { init, details };
})();
