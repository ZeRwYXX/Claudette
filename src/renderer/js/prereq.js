/* prereq.js — Outils installés automatiquement (Blender, Sollumz, génération d'images) : pastille d'avancement
 * dans le pied du chat, détail au clic, et acceptation (une fois) de la licence PyMateria de Sollumz. */
App.prereq = (() => {
  const { $, el, toast } = App.util;
  let st = null;
  let askedPym = false;
  const NAMES = { blender: 'Blender', sollumz: 'Sollumz (GTA export)', images: 'AI image generation', ai3d: 'AI 3D modelling (TripoSR)' };

  function chip() {
    const btn = $('#prereqBtn');
    if (!btn || !st) return;
    const busy = Object.values(st).find((x) => x && x.status === 'install');
    const lic = st.sollumz?.status === 'licence';
    const err = Object.values(st).find((x) => x && x.status === 'error');
    btn.classList.toggle('hidden', !busy && !lic && !err);
    btn.classList.toggle('warn', !!err && !busy);
    $('#prereqText').textContent = busy ? (busy.pct != null ? `Installing ${Math.round(busy.pct)} %` : 'Installing…') : lic ? 'Sollumz licence' : err ? 'Tool needs repair' : '';
    if (lic && !askedPym && !sessionStorage.getItem('pymLater')) { askedPym = true; setTimeout(askPymateria, 1500); }
  }
  async function askPymateria() {
    const body = el('div', {}, [
      el('p', {}, 'To export shells, mappings and props in the game\'s format (.ydr, .ybn), Sollumz uses the PyMateria component from Cfx.re (the makers of FiveM).'),
      el('p', {}, ['It is under a licence: ', el('a', { href: '#', onclick: (e) => { e.preventDefault(); window.api.files.openExternal('https://static.cfx.re/PyMateria-License-Agreement.pdf'); } }, 'read the PyMateria licence'), '.']),
      el('p', { class: 'muted' }, 'If you accept it, Claudette installs it by itself in the background, now and after every Sollumz reinstall.')
    ]);
    const ok = await App.modal.confirm({ title: 'PyMateria licence (Sollumz)', icon: 'shield', body, ok: 'I accept the licence', okClass: 'primary', cancel: 'Later' });
    if (!ok) { sessionStorage.setItem('pymLater', '1'); return; }
    toast('Installing PyMateria in the background…', 'info');
    try { st = await window.api.prereq.acceptPymateria(); chip(); toast(st.sollumz?.status === 'ok' ? 'Sollumz is ready.' : st.sollumz?.text || 'Sollumz: see the console', st.sollumz?.status === 'ok' ? 'ok' : 'err', 6000); } catch (e) { toast(App.util.cleanErr(e), 'err'); }
  }
  async function details() {
    if (st?.sollumz?.status === 'licence') return askPymateria();
    // tous les composants connus : les outils installés par Claudette + ceux déclarés dans components.js (liste qui grandit)
    const keys = [...new Set([...Object.keys(NAMES), ...Object.keys(st || {}).filter((k) => st[k] && typeof st[k] === 'object' && st[k].status)])];
    const rows = keys.map((k) => {
      const x = st?.[k] || {};
      const n = NAMES[k] || x.label || k;
      const state = x.status === 'absent' && x.optional ? 'optional, missing' : '';
      return el('div', { class: `pq-row ${x.status || ''}` }, [
        App.ic(x.status === 'ok' ? 'check-circle' : x.status === 'error' ? 'alert' : x.status === 'install' ? 'download' : 'circle-dashed'),
        el('div', {}, [el('b', {}, n), el('span', {}, `${state ? `${state} — ` : ''}${x.text || '—'}`)]),
        x.status === 'install' && x.pct != null ? el('div', { class: 'meter' }, el('span', { style: `width:${x.pct}%` })) : null
      ]);
    });
    const again = await App.modal.confirm({ title: 'Tools and components (checked at every launch)', icon: 'download', body: el('div', { class: 'pq-list' }, rows), ok: 'Check / repair', okClass: 'primary', cancel: 'Close' });
    if (again) { toast('Checking…', 'info'); try { st = await window.api.prereq.retry(); chip(); } catch (e) { toast(App.util.cleanErr(e), 'err'); } }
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
      if (prev === 'install' && p.status === 'ok') toast(`${NAMES[p.key] || p.label || p.key}: ready.`, 'ok', 4000);
      if (p.status === 'error' && prev !== 'error') toast(p.text, 'err', 7000);
    });
  }
  return { init, details };
})();
