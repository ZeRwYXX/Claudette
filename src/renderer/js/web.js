/* web.js — Connecteurs Web/Chrome, vue « Web & Chrome » (recherche, navigateur, GitHub, scénarios). */
App.web = (() => {
  const { $, el, toast, copy, bt, cleanErr } = App.util;
  let lastPage = null;

  const EXAMPLE_STEPS = JSON.stringify([
    { action: 'goto', url: 'https://docs.fivem.net/natives/' },
    { action: 'waitFor', selector: 'input' },
    { action: 'type', selector: 'input', text: 'GetEntityCoords' },
    { action: 'wait', ms: 1200 },
    { action: 'expectText', text: 'GetEntityCoords' },
    { action: 'screenshot' }
  ], null, 2);

  // ---------- Connecteurs ----------
  function renderToggles() {
    const s = App.state.settings;
    $('#swWeb input').checked = !!s.web.enabled;
    $('#swChrome input').checked = !!s.browser.enabled;
    $('#swPc input').checked = !!s.pc?.enabled;
    $('#pcSub').classList.toggle('hidden', !s.pc?.enabled);
    $('#webDisabled').classList.toggle('hidden', s.web.enabled || s.browser.enabled);
    $('#btnWebMode').disabled = !s.web.enabled;
    renderWebMode();
  }

  async function toggle(kind, on) {
    await window.api.settings.set({ [kind]: { enabled: on } });
    toast(`${kind === 'web' ? 'Recherche web' : 'Contrôle de Chrome'} ${on ? 'activé' : 'désactivé'}`, on ? 'ok' : 'warn', 1800);
  }

  // ---------- Bouton web du composer ----------
  const MODES = ['off', 'auto', 'on'];
  const LABEL = { off: 'Web off', auto: 'Web auto', on: 'Web on' };
  function webMode() {
    return App.state.settings.web.enabled ? (localStorage.getItem('webMode') || App.state.settings.web.chatMode || 'auto') : 'off';
  }
  function renderWebMode() {
    const m = webMode();
    const b = $('#btnWebMode');
    b.querySelector('span').textContent = LABEL[m];
    b.className = `c-pill ${m}`;
    b.title = { off: 'Recherche web désactivée pour ce message', auto: 'L\'agent cherche sur le web s\'il en a besoin', on: 'Recherche web systématique avant de répondre' }[m];
  }

  // ---------- Recherche ----------
  async function doSearch() {
    const q = $('#webQuery').value.trim();
    if (!q) return;
    const box = $('#webResults');
    box.replaceChildren(el('div', { class: 'muted' }, 'Recherche…'));
    try {
      const res = await window.api.web.search(q);
      if (!res.length) return box.replaceChildren(el('div', { class: 'muted' }, 'Aucun résultat.'));
      box.replaceChildren(...res.map((r) => el('div', { class: 'wres' }, [
        el('a', { href: r.url, target: '_blank', title: r.url }, r.title),
        el('div', { class: 'u' }, r.url.replace(/^https?:\/\//, '').slice(0, 64)),
        r.snippet ? el('div', { class: 's' }, r.snippet) : null,
        el('div', { class: 'row' }, [
          bt('paperclip', 'Au chat', () => attachUrl(r.url)),
          bt('compass', 'Chrome', () => { $('#browserUrl').value = r.url; openInBrowser(); })
        ])
      ])));
    } catch (e) { box.replaceChildren(el('div', { class: 'error-line' }, cleanErr(e))); }
  }

  async function attachUrl(url) {
    try {
      if (/github\.com\/[^/]+\/[^/]+/i.test(url)) return attachGithub(url);
      toast(`Lecture de ${url}`, 'info', 1500);
      let p = await window.api.web.fetch(url);
      if (p.short && App.state.settings.browser.enabled) p = await window.api.browser.open(url);
      App.chat.addAttachment({ name: p.title.slice(0, 40), icon: 'globe', content: `### Page web : ${p.title}\nURL : ${p.url}\n\n${p.text}` });
    } catch (e) { toast(cleanErr(e), 'err', 6000); }
  }

  // ---------- Navigateur ----------
  async function openInBrowser() {
    const url = $('#browserUrl').value.trim();
    if (!url) return;
    const prev = $('#browserPreview');
    prev.replaceChildren(el('div', { class: 'muted' }, 'Chargement…'));
    try {
      lastPage = await window.api.browser.open(/^https?:/i.test(url) ? url : `https://${url}`);
      prev.replaceChildren(el('div', { class: 'card' }, [
        el('div', { class: 'title' }, lastPage.title || 'Sans titre'),
        el('div', { class: 'muted' }, lastPage.url),
        el('div', { class: 'excerpt' }, lastPage.text.slice(0, 600) + (lastPage.text.length > 600 ? '…' : ''))
      ]));
      refreshState();
    } catch (e) { prev.replaceChildren(el('div', { class: 'error-line' }, cleanErr(e))); }
  }

  async function shot() {
    try {
      const s = await window.api.browser.screenshot();
      App.modal.alert({ title: s.url, icon: 'camera', body: el('img', { src: s.dataUrl, class: 'shot' }) });
    } catch (e) { toast(cleanErr(e), 'err', 6000); }
  }

  // ---------- GitHub ----------
  async function attachGithub(url) {
    try {
      toast('Inspection GitHub…', 'info', 1500);
      const g = await window.api.web.github(url);
      App.chat.addAttachment({ name: g.title, icon: 'github', content: g.markdown });
    } catch (e) { toast(cleanErr(e), 'err', 6000); }
  }

  // ---------- Scénarios de test ----------
  async function runSteps(steps, target) {
    const box = target || $('#stepsResult');
    box.replaceChildren(el('div', { class: 'muted' }, 'Exécution du scénario…'));
    try {
      const r = await window.api.browser.run(steps);
      box.replaceChildren(
        el('div', { class: `guard-result ${r.ok ? 'safe' : 'blocked'}` }, r.ok ? 'Scénario réussi' : 'Scénario en échec'),
        ...r.results.map((x) => el('div', { class: `step ${x.ok ? 'ok' : 'ko'}` }, [
          App.ic(x.ok ? 'check' : 'x'), el('span', {}, x.step), el('span', { class: 'muted' }, x.info || ''),
          x.image ? el('img', { src: x.image, class: 'shot' }) : null
        ])),
        bt('paperclip', 'Résultat au chat', () => App.chat.addAttachment({
          name: 'Résultat test web',
          icon: 'flask',
          content: `### Résultat du scénario web (${r.ok ? 'réussi' : 'échec'})\n\`\`\`json\n${JSON.stringify(steps, null, 2)}\n\`\`\`\n${r.results.map((x) => `- ${x.ok ? 'OK' : 'ECHEC'} ${x.step} — ${x.info || ''}${x.data ? '\n\n' + x.data.text.slice(0, 3000) : ''}`).join('\n')}`
        }))
      );
      return r;
    } catch (e) { box.replaceChildren(el('div', { class: 'error-line' }, cleanErr(e))); return null; }
  }

  async function refreshState() {
    try {
      const st = await window.api.browser.state();
      $('#browserState').textContent = !st.enabled ? 'désactivé' : st.running ? (st.headless ? 'actif, invisible' : 'actif, visible') : 'fermé';
    } catch { /* ignore */ }
  }

  function init() {
    $('#swWeb input').addEventListener('change', (e) => toggle('web', e.target.checked));
    $('#swChrome input').addEventListener('change', (e) => toggle('browser', e.target.checked));
    $('#swPc input').addEventListener('change', async (e) => {
      await window.api.settings.set({ pc: { enabled: e.target.checked } });
      toast(e.target.checked ? 'Contrôle du PC activé : l\'agent peut voir tes écrans et utiliser souris / clavier (Ctrl+Alt+Échap pour arrêter)' : 'Contrôle du PC désactivé', e.target.checked ? 'warn' : 'ok', 4000);
    });
    $('#pcTest').addEventListener('click', (e) => { e.preventDefault(); window.api.pc.test(); });
    window.api.pc.displays().then((d) => { $('#pcMeta').textContent = `${d.length} écran${d.length > 1 ? 's' : ''}`; }).catch(() => {});
    $('#btnWebMode').addEventListener('click', () => {
      const next = MODES[(MODES.indexOf(webMode()) + 1) % MODES.length];
      localStorage.setItem('webMode', next);
      renderWebMode();
    });
    $('#webGo').addEventListener('click', doSearch);
    $('#webQuery').addEventListener('keydown', (e) => e.key === 'Enter' && doSearch());
    $('#browserGo').addEventListener('click', openInBrowser);
    $('#browserUrl').addEventListener('keydown', (e) => e.key === 'Enter' && openInBrowser());
    $('#browserAttach').addEventListener('click', () => {
      if (!lastPage) return toast('Ouvre d\'abord une page.', 'warn');
      App.chat.addAttachment({ name: lastPage.title.slice(0, 40), icon: 'globe', content: `### Page web : ${lastPage.title}\nURL : ${lastPage.url}\n\n${lastPage.text}` });
    });
    $('#browserShot').addEventListener('click', shot);
    $('#browserClose').addEventListener('click', async () => { await window.api.browser.close(); refreshState(); toast('Chrome fermé', 'ok', 1500); });
    $('#browserSettings').addEventListener('click', () => window.api.settings.open('browser'));
    $('#ghInspect').addEventListener('click', () => { const u = $('#ghUrl').value.trim(); if (u) attachGithub(u); });
    $('#ghZip').addEventListener('click', async () => {
      const u = $('#ghUrl').value.trim();
      if (!u) return;
      try {
        const r = await window.api.web.githubZip(u);
        if (r.ok) toast(`ZIP enregistré : ${r.path}`, 'ok', 6000);
      } catch (e) { toast(cleanErr(e), 'err', 7000); }
    });
    $('#stepsJson').value = localStorage.getItem('webSteps') || EXAMPLE_STEPS;
    $('#stepsJson').addEventListener('input', (e) => localStorage.setItem('webSteps', e.target.value));
    $('#stepsRun').addEventListener('click', () => {
      let steps;
      try { steps = JSON.parse($('#stepsJson').value); } catch (e) { return toast(`JSON invalide : ${e.message}`, 'err'); }
      runSteps(steps);
    });
    renderToggles();
    refreshState();
    setInterval(refreshState, 15000);
  }

  /** Commande /web : fixe le mode du bouton Web (off / auto / on). */
  function setWebMode(m) {
    if (!MODES.includes(m)) return;
    localStorage.setItem('webMode', m);
    renderWebMode();
  }

  return { init, renderToggles, webMode, setWebMode, runSteps, attachUrl, attachGithub, copy };
})();
