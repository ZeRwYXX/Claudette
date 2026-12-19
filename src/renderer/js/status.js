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
      el('option', { value: '', 'data-desc': 'Choisit tout seul le meilleur modèle pour chaque demande (et garde-le chargé)' }, 'Auto (recommandé)'),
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
    if (pullName) { label = `Téléchargement ${pullName} ${pulling.get(pullName)} %`; cls = 'warn'; }
    else if (st.online && st.missing.length) { label = `${st.missing.length} modèle(s) manquant(s)`; cls = 'warn'; }
    else if (st.online) { label = `Ollama ${st.version}`; cls = 'ok'; }
    else if (st.starting) { label = 'Ollama démarre…'; cls = 'warn'; }
    else if (st.installed === false) { label = 'Ollama non installé'; cls = 'err'; }
    else { label = 'Ollama hors ligne'; cls = 'err'; }

    $('#footStatus').replaceChildren(el('i', { class: `sdot ${cls}` }), document.createTextNode(`${label} · ${App.state.model || 'modèle auto'}`));
    $('#envOllamaLabel').textContent = st.online ? `Ollama ${st.version}` : 'Ollama';
    const es = $('#envOllamaState');
    es.textContent = st.online ? (st.missing.length ? 'modèle manquant' : `${st.models.length} modèle(s)`) : label.replace('Ollama ', '');
    es.className = `r-meta ${cls}`;
    renderModelSelect();
  }

  async function pull(name) {
    if (pulling.has(name)) return;
    pulling.set(name, 0);
    renderOllama();
    toast(`Téléchargement de ${name} lancé`);
    try {
      await window.api.ollama.pull(name);
      toast(`${name} installé`, 'ok');
    } catch (e) {
      toast(`Échec du téléchargement de ${name} : ${cleanErr(e)}`, 'err', 7000);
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
          b.lastChild.textContent = installed ? 'Démarrage…' : 'Installation (quelques minutes)…';
          try {
            const r = installed ? await window.api.ollama.start() : await window.api.ollama.install();
            toast(r?.started || r?.reason === 'already-running' ? 'Ollama est en ligne' : `Ollama : ${r?.reason || 'échec'}`, r?.started ? 'ok' : 'warn', 6000);
          } catch (err) { toast(cleanErr(err), 'err', 8000); }
          App.state.ollama = await window.api.ollama.status();
          renderOllama();
          b.disabled = false;
          b.lastChild.textContent = installed ? 'Démarrer Ollama' : 'Installer Ollama';
        }
      }, [App.ic(installed ? 'play' : 'download'), el('span', {}, installed ? 'Démarrer Ollama' : 'Installer Ollama')]);
      return App.modal.alert({
        title: 'Ollama est hors ligne',
        icon: 'alert',
        kind: 'danger',
        body: el('div', {}, [
          el('p', { html: installed
            ? `Ollama est installé mais ne répond pas sur <code>${esc(st.host)}</code>. L'app le relance automatiquement en arrière-plan ; tu peux forcer le démarrage :`
            : '<b>Ollama n\'est pas installé.</b> L\'app peut l\'installer (winget), puis le lancera en arrière-plan à chaque démarrage.' }),
          action
        ])
      });
    }
    const body = el('div', {}, [
      el('p', { class: 'muted' }, `Ollama ${st.version} — ${st.host}`),
      st.missing.length ? el('div', {}, [
        el('h4', {}, 'Modèles requis manquants'),
        ...st.missing.map((m) => el('div', { class: 'card row' }, [
          el('span', { class: 'mono', style: 'flex:1' }, m),
          el('button', { class: 'btn sm primary', onclick: (e) => { e.currentTarget.disabled = true; pull(m); } }, [App.ic('download'), el('span', {}, 'Télécharger')])
        ]))
      ]) : null,
      el('h4', {}, 'Modèles installés'),
      ...st.models.map((m) => el('div', { class: 'card row' }, [
        el('span', { class: 'mono', style: 'flex:1' }, m.name),
        el('span', { class: 'muted' }, [m.params, m.quant, fmtBytes(m.size)].filter(Boolean).join(' · '))
      ])),
      el('h4', {}, 'Télécharger un autre modèle'),
      (() => {
        const inp = el('input', { class: 'input', placeholder: 'ex : qwen2.5-coder:1.5b' });
        return el('div', { class: 'inline' }, [inp, el('button', { class: 'btn', onclick: () => inp.value.trim() && pull(inp.value.trim()) }, [App.ic('download'), el('span', {}, 'Télécharger')])]);
      })()
    ]);
    App.modal.alert({ title: 'Modèles Ollama', icon: 'cpu', body });
  }

  // ---------- Lecteur & admin ----------
  function renderDrive() {
    const d = App.state.drive;
    if (!d) return;
    const label = { subst: 'monté (subst)', netuse: 'réseau', foreign: 'disque', none: 'non monté', error: 'erreur' }[d.type] || d.type;
    $('#envDriveLabel').textContent = `Lecteur ${d.letter}:\\${d.target ? ' → ' + d.target : ''}`;
    const st = $('#envDriveState');
    st.textContent = label;
    st.className = `r-meta ${d.mounted ? 'ok' : d.type === 'error' ? 'err' : 'warn'}`;
    App.sidebar?.renderDrive();
  }

  function renderEnv(sys) {
    $('#envHost').textContent = sys.host || 'Cet ordinateur';
    const a = $('#envAdmin');
    a.textContent = sys.elevated ? 'Administrateur' : 'Standard';
    a.className = `r-meta ${sys.elevated ? 'ok' : ''}`;
  }

  async function renderKnowledge() {
    try {
      const k = await window.api.agent.knowledge();
      $('#kbState').textContent = k.sections ? `${k.sections} sections` : 'aucune';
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
    $('#footStatus').title = 'Installer / gérer les modèles d\'IA';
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
