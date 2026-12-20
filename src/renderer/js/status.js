/* status.js — Sélecteurs du pied de composer (modèle, réflexion, permissions) + état
 * de l'environnement (Ollama, lecteur, admin) dans le panneau Aperçu et la barre latérale. */
App.status = (() => {
  const { $, el, fmtBytes, toast, esc, cleanErr } = App.util;
  const pulling = new Map(); // nom → pourcentage

  // ---------- Niveau de réflexion ----------
  function renderModes() {
    const s = App.state.settings;
    const sel = $('#modeSelect');
    sel.replaceChildren(...Object.entries(s.modes).map(([k, m]) => el('option', { value: k, 'data-desc': m.description || '' }, m.label || k)));
    sel.value = App.state.mode;
  }

  function setMode(key) {
    App.state.mode = key;
    window.api.settings.set({ activeMode: key });
    renderModelSelect();
    App.chat.updateHint();
  }

  function modeModel() {
    const s = App.state.settings;
    return s.modes[App.state.mode]?.model || s.ollama.defaultModel;
  }

  // ---------- Modèle ----------
  function renderModelSelect() {
    const sel = $('#modelSelect');
    const models = App.state.ollama?.models || [];
    const cur = App.state.model;
    sel.replaceChildren(
      el('option', { value: '', 'data-desc': 'Picks the best model for each request by itself (and keeps it loaded)' }, 'Auto (recommended)'),
      ...models.map((m) => el('option', { value: m.name, 'data-desc': [m.params, m.quant, fmtBytes(m.size)].filter(Boolean).join(' · ') }, m.name))
    );
    if (cur && !models.some((m) => m.name === cur)) sel.append(el('option', { value: cur }, `${cur} (absent)`));
    sel.value = cur || '';
  }

  // ---------- Permissions de l'agent ----------
  function renderPermission() {
    const sel = $('#permSelect');
    sel.value = App.state.permission;
    sel._enh?.refresh(); // menu stylé : afficher la nouvelle valeur (ex. Plan → Auto après « Exécuter ce plan »)
  }

  // ---------- Ollama ----------
  function renderOllama() {
    const st = App.state.ollama;
    if (!st) return;
    const pullName = pulling.size ? [...pulling.keys()][0] : null;
    let label; let cls;
    if (pullName) { label = `Downloading ${pullName} ${pulling.get(pullName)} %`; cls = 'warn'; }
    else if (st.online && st.missing.length) { label = `${st.missing.length} model(s) missing`; cls = 'warn'; }
    else if (st.online) { label = `Ollama ${st.version}`; cls = 'ok'; }
    else if (st.starting) { label = 'Ollama is starting…'; cls = 'warn'; }
    else if (st.installed === false) { label = 'Ollama not installed'; cls = 'err'; }
    else { label = 'Ollama offline'; cls = 'err'; }

    $('#footStatus').replaceChildren(el('i', { class: `sdot ${cls}` }), document.createTextNode(`${label} · ${App.state.model || 'auto model'}`));
    $('#envOllamaLabel').textContent = st.online ? `Ollama ${st.version}` : 'Ollama';
    const es = $('#envOllamaState');
    es.textContent = st.online ? (st.missing.length ? 'model missing' : `${st.models.length} model(s)`) : label.replace('Ollama ', '');
    es.className = `r-meta ${cls}`;
    renderModelSelect();
  }

  async function pull(name) {
    if (pulling.has(name)) return;
    pulling.set(name, 0);
    renderOllama();
    toast(`Download of ${name} started`);
    try {
      await window.api.ollama.pull(name);
      toast(`${name} installed`, 'ok');
    } catch (e) {
      toast(`Download of ${name} failed: ${cleanErr(e)}`, 'err', 7000);
    } finally {
      pulling.delete(name);
      App.state.ollama = await window.api.ollama.status();
      renderOllama();
    }
  }

  function showOllamaDialog() {
    const st = App.state.ollama;
    // Ollama en marche : la fenêtre des modèles = le catalogue à cocher (recommandations selon le PC)
    if (st?.online && App.setup) return App.setup.open();
    if (!st?.online) {
      const installed = st?.installed;
      const action = el('button', {
        class: 'btn primary',
        onclick: async (e) => {
          const b = e.currentTarget;
          b.disabled = true;
          b.lastChild.textContent = installed ? 'Starting…' : 'Installing (a few minutes)…';
          try {
            const r = installed ? await window.api.ollama.start() : await window.api.ollama.install();
            toast(r?.started || r?.reason === 'already-running' ? 'Ollama is online' : `Ollama: ${r?.reason || 'failed'}`, r?.started ? 'ok' : 'warn', 6000);
          } catch (err) { toast(cleanErr(err), 'err', 8000); }
          App.state.ollama = await window.api.ollama.status();
          renderOllama();
          b.disabled = false;
          b.lastChild.textContent = installed ? 'Start Ollama' : 'Install Ollama';
        }
      }, [App.ic(installed ? 'play' : 'download'), el('span', {}, installed ? 'Start Ollama' : 'Install Ollama')]);
      return App.modal.alert({
        title: 'Ollama is offline',
        icon: 'alert',
        kind: 'danger',
        body: el('div', {}, [
          el('p', { html: installed
            ? `Ollama is installed but doesn't answer on <code>${esc(st.host)}</code>. The app restarts it automatically in the background; you can force it to start:`
            : '<b>Ollama is not installed.</b> The app can install it (winget), then start it in the background at every launch.' }),
          action
        ])
      });
    }
    const body = el('div', {}, [
      el('p', { class: 'muted' }, `Ollama ${st.version} — ${st.host}`),
      st.missing.length ? el('div', {}, [
        el('h4', {}, 'Required models missing'),
        ...st.missing.map((m) => el('div', { class: 'card row' }, [
          el('span', { class: 'mono', style: 'flex:1' }, m),
          el('button', { class: 'btn sm primary', onclick: (e) => { e.currentTarget.disabled = true; pull(m); } }, [App.ic('download'), el('span', {}, 'Download')])
        ]))
      ]) : null,
      el('h4', {}, 'Installed models'),
      ...st.models.map((m) => el('div', { class: 'card row' }, [
        el('span', { class: 'mono', style: 'flex:1' }, m.name),
        el('span', { class: 'muted' }, [m.params, m.quant, fmtBytes(m.size)].filter(Boolean).join(' · '))
      ])),
      el('h4', {}, 'Download another model'),
      (() => {
        const inp = el('input', { class: 'input', placeholder: 'ex : qwen2.5-coder:1.5b' });
        return el('div', { class: 'inline' }, [inp, el('button', { class: 'btn', onclick: () => inp.value.trim() && pull(inp.value.trim()) }, [App.ic('download'), el('span', {}, 'Download')])]);
      })()
    ]);
    App.modal.alert({ title: 'Ollama models', icon: 'cpu', body });
  }

  // ---------- Lecteur & admin ----------
  function renderDrive() {
    const d = App.state.drive;
    if (!d) return;
    const label = { subst: 'mounted (subst)', netuse: 'network', foreign: 'disk', none: 'not mounted', error: 'error' }[d.type] || d.type;
    $('#envDriveLabel').textContent = `Drive ${d.letter}:\\${d.target ? ' → ' + d.target : ''}`;
    const st = $('#envDriveState');
    st.textContent = label;
    st.className = `r-meta ${d.mounted ? 'ok' : d.type === 'error' ? 'err' : 'warn'}`;
    App.sidebar?.renderDrive();
  }

  function renderEnv(sys) {
    $('#envHost').textContent = sys.host || 'This computer';
    const a = $('#envAdmin');
    a.textContent = sys.elevated ? 'Administrator' : 'Standard';
    a.className = `r-meta ${sys.elevated ? 'ok' : ''}`;
  }

  async function renderKnowledge() {
    try {
      const k = await window.api.agent.knowledge();
      $('#kbState').textContent = k.sections ? `${k.sections} sections` : 'none';
      $('#kbState').className = `r-meta ${k.sections ? 'ok' : 'warn'}`;
    } catch { /* ignore */ }
  }

  function init() {
    renderModes();
    renderPermission();
    $('#modeSelect').addEventListener('change', (e) => setMode(e.target.value));
    $('#modelSelect').addEventListener('change', (e) => {
      App.state.model = e.target.value;
      localStorage.setItem('modelOverride', App.state.model);
      renderOllama();
      App.chat.updateHint();
    });
    $('#permSelect').addEventListener('change', (e) => {
      App.state.permission = e.target.value;
      window.api.settings.set({ agent: { permission: e.target.value } });
      App.chat.updateHint();
    });
    $('#envOllama').addEventListener('click', showOllamaDialog);
    // état d'Ollama en bas à gauche : ouvre l'assistant d'installation des modèles
    $('#footStatus').style.cursor = 'pointer';
    $('#footStatus').title = 'Install / manage AI models';
    $('#footStatus').addEventListener('click', () => App.setup?.open());
    $('#envDrive').addEventListener('click', () => App.panel.show('tools'));
    $('#kbRow').addEventListener('click', () => window.api.settings.open('knowledge'));

    window.api.ollama.onStatus((st) => { App.state.ollama = st; renderOllama(); });
    window.api.ollama.onPull((p) => {
      if (p.total) { pulling.set(p.name, Math.floor((p.completed / p.total) * 100)); renderOllama(); }
    });
    window.api.drive.onStatus((d) => { App.state.drive = d; renderDrive(); });
    renderKnowledge();
  }

  return { init, renderModelSelect, renderModes, renderOllama, renderDrive, renderEnv, renderPermission, renderKnowledge, modeModel, pull, showOllamaDialog };
})();
