/* settings.js — Fenêtre de paramètres : liaison générique champs ↔ JSON via data-key. */
(async function () {
  const { $, $$, el, toast, esc } = App.util;
  let s = await window.api.settings.get();
  let dirty = false;

  const getPath = (obj, p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
  function setPath(obj, p, v) {
    const keys = p.split('.');
    let o = obj;
    for (const k of keys.slice(0, -1)) o = o[k] ??= {};
    o[keys.at(-1)] = v;
  }

  // ---------- Navigation ----------
  function showSection(name) {
    if (!$(`section[data-sec="${name}"]`)) name = 'agent';
    $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.sec === name));
    $$('.settings-scroll section').forEach((x) => x.classList.toggle('active', x.dataset.sec === name));
  }
  $$('#nav a').forEach((a) => a.addEventListener('click', () => showSection(a.dataset.sec)));
  showSection(location.hash.slice(1) || 'agent');

  // ---------- FiveM ----------
  async function refreshFivem() {
    try {
      const f = await window.api.fivem.status();
      const ok = f.baseOk && f.blender && f.sollumz;
      $('#fivemInfo').className = `guard-result ${ok ? 'safe' : 'critical'}`;
      $('#fivemInfo').innerHTML = [
        `${f.baseOk ? 'OK' : 'ABSENT'} · base: ${esc(f.base)}`,
        `${f.blender ? 'OK' : 'ABSENT'} · Blender: ${esc(f.blender || 'not found')}`,
        `${f.sollumz ? 'OK' : 'ABSENT'} · Sollumz add-on`,
        `${f.skppy ? 'OK' : 'ABSENT'} · SketchUp reader (.skp)`
      ].join('<br>');
    } catch { /* ignore */ }
  }
  refreshFivem();
  window.api.settings.onChange(() => refreshFivem());

  // ---------- Accès web (téléphone) ----------
  const ago = (t) => {
    if (!t) return 'never';
    const s = (Date.now() - t) / 1000;
    if (s < 90) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `il y a ${Math.round(s / 3600)} h`;
    if (s < 86400 * 2) return 'yesterday';
    return new Date(t).toLocaleDateString(((window.i18n && window.i18n.lang) || 'en'), { day: 'numeric', month: 'short', year: 'numeric' });
  };
  /** Appareils autorisés (QR code + PIN validés) : mémorisés, renommables, révocables un par un. */
  function devicesList(list) {
    return el('div', { class: 'remote-devices' }, [
      el('div', { class: 'help', style: 'margin:14px 0 6px;font-weight:600' }, `Allowed devices (${list.length})`),
      list.length ? null : el('div', { class: 'help' }, 'No devices yet: scan the QR code, then enter the PIN on your phone.'),
      ...list.map((d) => el('div', { class: 'remote-device', style: 'display:flex;align-items:center;gap:10px;padding:8px 10px;border:1px solid var(--border, #333);border-radius:8px;margin-bottom:6px' }, [
        el('div', { style: 'font-size:18px' }, /iPhone|Android|iPad|Samsung|SM-|Pixel/i.test(d.name) ? '📱' : '💻'),
        el('div', { style: 'flex:1;min-width:0' }, [
          el('div', { style: 'font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, d.name || 'Device'),
          el('div', { class: 'help', style: 'margin:0' }, `Allowed on ${new Date(d.at).toLocaleDateString(((window.i18n && window.i18n.lang) || 'en'), { day: 'numeric', month: 'short' })} · active ${ago(d.seen)}`)
        ]),
        el('button', { class: 'btn', onclick: (ev) => {
          // modification sur place du nom (Entrée = valider, Échap = annuler)
          const row = ev.currentTarget.closest('.remote-device');
          const title = row.querySelector('div[style*="font-weight:600"]');
          const input = el('input', { type: 'text', value: d.name, maxlength: '60', style: 'width:100%' });
          const done = async (ok) => {
            if (input.dataset.done) return; input.dataset.done = '1';
            if (ok && input.value.trim() && input.value.trim() !== d.name) await window.api.remote.renameDevice(d.id, input.value.trim());
            refreshRemote();
          };
          input.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); });
          input.addEventListener('blur', () => done(true));
          title.replaceWith(input);
          input.focus(); input.select();
        } }, 'Rename'),
        el('button', { class: 'btn', onclick: async () => {
          await window.api.remote.removeDevice(d.id);
          toast(`${d.name} is no longer allowed: it will have to enter the PIN again.`, 'ok');
          refreshRemote();
        } }, 'Remove')
      ]))
    ]);
  }
  async function refreshRemote() {
    const box = $('#remoteInfo');
    if (!box) return;
    if (box.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return; // renommage en cours
    try {
      const r = await window.api.remote.info();
      if (!r.enabled) { box.replaceChildren(el('div', { class: 'help' }, 'Tick “Enable remote access” then Save.')); return; }
      const rel = r.relay || {};
      const label = !r.running ? `Access stopped${r.error ? ` : ${r.error}` : ''}`
        : { online: `Connected: ${rel.url}`, connecting: `Connecting to ${rel.url}…`, error: `Relay: ${rel.error}`, off: rel.error || 'Relay stopped' }[rel.status] || rel.status;
      box.replaceChildren(
        el('div', { class: `guard-result ${r.running && rel.status === 'online' ? 'safe' : 'critical'}` }, label),
        el('div', { class: 'remote-grid' }, [
          rel.status === 'online' && rel.qr ? el('img', { src: rel.qr, class: 'remote-qr', alt: 'QR code' }) : null,
          el('div', {}, [
            el('div', { class: 'help' }, ['Scan the QR code with your phone (only once, from any network). It opens ', el('code', {}, rel.url || 'the relay'), '.']),
            el('div', { class: 'help', style: 'margin-top:10px' }, 'PIN code:'),
            el('div', { class: 'remote-pin' }, r.pin),
            el('div', { style: 'display:flex;gap:8px;margin-top:10px;flex-wrap:wrap' }, [
              el('button', { class: 'btn', onclick: async () => { await window.api.remote.newPin(); toast('New code: all phones are signed out.', 'ok'); refreshRemote(); } }, 'New PIN'),
              el('button', { class: 'btn', onclick: async () => { await window.api.remote.revoke(); toast('All phones are signed out: the QR code will have to be scanned again.', 'ok'); refreshRemote(); } }, 'Sign out devices')
            ]),
            el('div', { class: 'help', style: 'margin-top:10px' }, 'The QR code contains a secret key: don\'t share it. On the phone, Settings > “Install app” (iPhone: Share > Add to Home Screen).')
          ])
        ]),
        devicesList(r.devices || [])
      );
    } catch (e) { box.textContent = e.message; }
    if (!refreshRemote.t) refreshRemote.t = setInterval(() => { if (document.querySelector('section[data-sec="remote"].active')) refreshRemote(); }, 4000);
  }
  refreshRemote();
  window.api.settings.onChange(() => setTimeout(refreshRemote, 600));

  // ---------- Connaissances ----------
  async function refreshKb() {
    try {
      const k = await window.api.agent.knowledge();
      $('#kbInfo').textContent = k.sections ? `${k.sections} sections loaded from ${k.files.length} file(s).` : 'No sections loaded: check the paths, then save.';
      $('#kbInfo').className = `guard-result ${k.sections ? 'safe' : 'critical'}`;
    } catch { /* ignore */ }
  }
  refreshKb();
  window.api.settings.onChange(() => refreshKb());
  $('#kbAdd').addEventListener('click', async () => {
    const p = await window.api.system.pickFile('Documentation file (Markdown)');
    if (!p) return;
    const ta = $('[data-key="knowledge.files"]');
    ta.value = (ta.value.trim() ? ta.value.trim() + '\n' : '') + p;
    dirty = true;
  });
  window.api.settings.onSection(showSection);

  // ---------- Modes (générés) ----------
  function buildModes() {
    const box = $('#modesBox');
    box.replaceChildren();
    for (const key of Object.keys(s.modes)) {
      const k = (f) => `modes.${key}.${f}`;
      const num = (f, label, step) => el('div', { class: 'field' }, [el('label', {}, label), el('input', { class: 'input', type: 'number', step, 'data-key': k(f), 'data-type': 'number' })]);
      box.append(el('div', { class: 'mode-card' }, [
        el('h4', {}, `${s.modes[key].label} (${key})`),
        el('div', { class: 'field-row' }, [
          el('div', { class: 'field' }, [el('label', {}, 'Label'), el('input', { class: 'input', 'data-key': k('label') })]),
          el('div', { class: 'field' }, [el('label', {}, 'Model (empty = default)'), el('input', { class: 'input', list: 'modelList', 'data-key': k('model') })])
        ]),
        el('div', { class: 'field' }, [el('label', {}, 'Description'), el('input', { class: 'input', 'data-key': k('description') })]),
        el('div', { class: 'field-row' }, [
          num('temperature', 'Temperature', '0.05'), num('top_p', 'top_p', '0.05'), num('num_ctx', 'num_ctx (context)', '1024'),
          num('num_predict', 'num_predict (max tokens)', '256'), num('repeat_penalty', 'repeat_penalty', '0.01')
        ]),
        el('label', { class: 'check' }, [el('input', { type: 'checkbox', 'data-key': k('think'), 'data-type': 'bool' }), 'Native Ollama reasoning (qwen3, qwen3.6, deepseek-r1…)']),
        el('div', { class: 'field' }, [el('label', {}, 'Mode system prompt'), el('textarea', { class: 'input', 'data-key': k('system') })])
      ]));
    }
  }

  // ---------- Chargement / collecte ----------
  function fill() {
    buildModes();
    for (const f of $$('[data-key]')) {
      const v = getPath(s, f.dataset.key);
      const t = f.dataset.type;
      if (t === 'bool') f.checked = !!v;
      else if (t === 'lines') f.value = (v || []).join('\n');
      else if (t === 'json') f.value = JSON.stringify(v ?? [], null, 2);
      else f.value = v ?? '';
    }
    App.util.enhanceAll();       // menus déroulants personnalisés
    App.util.refreshSelects();
    dirty = false;
    $('#saveState').textContent = '';
  }

  function collect() {
    const out = structuredClone(s);
    for (const f of $$('[data-key]')) {
      const t = f.dataset.type;
      let v;
      if (t === 'bool') v = f.checked;
      else if (t === 'number') v = f.value === '' ? '' : Number(f.value);
      else if (t === 'lines') v = f.value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      else if (t === 'json') {
        try { v = JSON.parse(f.value || '[]'); } catch (e) { throw new Error(`Invalid JSON in “${f.dataset.key}”: ${e.message}`); }
      } else v = f.value;
      setPath(out, f.dataset.key, v);
    }
    out.drive.letter = String(out.drive.letter || 'P').toUpperCase().replace(/[^D-Z]/g, '') || 'P';
    for (const p of out.processes || []) {
      if (!p.id || !p.name || !p.command) throw new Error('Each process needs an id, a name and a command.');
    }
    return out;
  }

  async function save() {
    try {
      const next = collect();
      s = await window.api.settings.set(next);
      dirty = false;
      $('#saveState').textContent = `Saved at ${new Date().toLocaleTimeString(((window.i18n && window.i18n.lang) || 'en'))}`;
      toast('Settings saved', 'ok');
    } catch (e) { toast(e.message, 'err', 7000); }
  }

  document.addEventListener('input', (e) => {
    if (e.target.closest('[data-key]')) { dirty = true; $('#saveState').textContent = 'Unsaved changes'; }
  });
  document.addEventListener('keydown', (e) => { if (e.ctrlKey && e.key === 's') { e.preventDefault(); save(); } });

  $('#save').addEventListener('click', save);
  $('#openModels')?.addEventListener('click', () => window.api.setup.openWizard());
  $('#cancel').addEventListener('click', () => {
    if (dirty && !window.confirm('Close without saving?')) return;
    window.close();
  });
  $('#resetAll').addEventListener('click', async () => {
    if (!window.confirm('Reset ALL settings to their defaults?')) return;
    s = await window.api.settings.reset();
    fill();
    toast('Settings reset', 'warn');
  });

  // ---------- Sélecteurs de dossiers ----------
  $('#pickDriveSource').addEventListener('click', async () => {
    const p = await window.api.system.pickFolder('Drive source folder');
    if (p) { $('[data-key="drive.source"]').value = p; dirty = true; }
  });
  $$('[data-pick]').forEach((b) => b.addEventListener('click', async () => {
    const p = await window.api.system.pickFolder();
    if (p) { $(`[data-key="${b.dataset.pick}"]`).value = p; dirty = true; }
  }));

  // ---------- Chrome / Chromium embarqué ----------
  $('#pickChrome').addEventListener('click', async () => {
    const p = await window.api.system.pickFile('Choose chrome.exe / msedge.exe');
    if (p) { $('#chromePath').value = p; dirty = true; }
  });
  window.api.browser.state().then((st) => {
    $('#chromeDetected').textContent = st.detected.length
      ? `Detected: ${st.detected.map((d) => `${d.name} (${d.path})`).join(' · ')}`
      : 'No Chrome/Edge found — use the bundled Chromium.';
  });
  async function refreshEmbedded() {
    const p = await window.api.browser.embeddedPath().catch(() => null);
    $('#embeddedState').textContent = p ? `Installed: ${p}` : 'Not downloaded.';
    $('#installEmbedded').textContent = p ? 'Update' : 'Download Chrome for Testing (~170 MB)';
  }
  refreshEmbedded();
  window.api.browser.onProgress((p) => { $('#embeddedState').textContent = `Downloading… ${p.pct}%`; });
  $('#installEmbedded').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      await window.api.browser.installEmbedded();
      toast('Bundled Chromium installed: pick “Bundled Chromium” under Browser.', 'ok', 6000);
    } catch (err) { toast(err.message, 'err', 7000); }
    e.target.disabled = false;
    refreshEmbedded();
  });

  // ---------- Test Ollama ----------
  $('#testOllama').addEventListener('click', async () => {
    // On enregistre l'adresse saisie avant de tester
    await window.api.settings.set({ ollama: { host: $('[data-key="ollama.host"]').value } });
    const st = await window.api.ollama.status();
    const r = $('#ollamaResult');
    r.classList.remove('hidden');
    r.className = `guard-result ${st.online ? (st.missing.length ? 'critical' : 'safe') : 'blocked'}`;
    r.innerHTML = st.online
      ? `Ollama v${esc(st.version)} — ${st.models.length} model(s).${st.missing.length ? ` Missing: <b>${esc(st.missing.join(', '))}</b>` : ''}`
      : `Unreachable: ${esc(st.error)}`;
    refreshModels(st);
  });

  function refreshModels(st) {
    $('#modelList').replaceChildren(...(st.models || []).map((m) => el('option', { value: m.name })));
  }

  // ---------- Test du garde-fou ----------
  async function testGuard() {
    const v = await window.api.ps.check($('#guardTest').value);
    const r = $('#guardResult');
    r.className = `guard-result ${v.level}`;
    const label = { safe: 'Allowed', critical: 'Critical: confirmation asked', blocked: 'Blocked' }[v.level];
    r.innerHTML = `<b>${label}</b>${v.reasons.length ? '<br>' + v.reasons.map(esc).join('<br>') : ''}`;
  }
  $('#guardTestBtn').addEventListener('click', testGuard);
  $('#guardTest').addEventListener('keydown', (e) => e.key === 'Enter' && testGuard());

  // ---------- Infos système / admin ----------
  const sys = await window.api.system.info();
  $('#sysInfo').replaceChildren(el('div', { class: 'kv' }, [
    el('span', {}, 'Privileges'), el('span', {}, sys.elevated ? 'Administrator' : 'Standard'),
    el('span', {}, 'Version'), el('span', {}, `${sys.version} (Electron ${sys.electron})`),
    el('span', {}, 'System'), el('span', {}, sys.platform),
    el('span', {}, 'Settings'), el('span', {}, sys.settingsFile)
  ]));
  $('#relaunchAdmin').disabled = sys.elevated;
  $('#relaunchAdmin').addEventListener('click', () => window.api.system.relaunchAdmin());

  fill();
  window.api.ollama.status().then(refreshModels);
})();