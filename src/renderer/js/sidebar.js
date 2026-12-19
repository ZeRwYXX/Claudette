/* sidebar.js — Barre latérale gauche (navigation, sessions) et panneau droit
 * (Aperçu, Fichiers, Web, Outils, Snippets). */
App.sidebar = (() => {
  const { $, el, fmtAgo } = App.util;

  // étiquettes automatiques : mode FiveM (espace Code) ou assistant (espace Chat)
  const FM_LABEL = { scripts: 'Scripts', props: 'Props', mapping: 'Mapping', shell: 'Shell', vehicules: 'Véhicules', '3d': '3D IA', '': 'Général' };
  const tagOf = (s) => ((s.space || 'code') === 'chat' ? (App.assist?.get?.(s.assistant)?.name || 'Assistant') : FM_LABEL[s.fivem || ''] || 'Général');
  async function renderSessions() {
    const list = await window.api.sessions.list();
    const q = $('#sessionSearch').value.trim().toLowerCase();
    const cur = App.chat.currentId();
    // chaque espace (Chat / Code) a ses propres conversations
    const space = App.state.space || 'code';
    const inSpace = list.filter((s) => (s.space || 'code') === space && !s.parentId);
    // puces de filtre (avec le nombre de sessions), seulement si plusieurs étiquettes existent
    const counts = new Map();
    for (const s of inSpace) counts.set(tagOf(s), (counts.get(tagOf(s)) || 0) + 1);
    let tag = localStorage.getItem(`sessTag:${space}`) || '';
    if (tag && !counts.has(tag)) tag = '';
    const chips = $('#sessionTags');
    if (chips) {
      chips.replaceChildren(...(counts.size > 1 ? [['', inSpace.length], ...[...counts].sort((a, b) => b[1] - a[1])] : []).map(([t, n]) => el('button', {
        class: `stag${t === tag ? ' on' : ''}`,
        onclick: () => { localStorage.setItem(`sessTag:${space}`, t === tag ? '' : t); renderSessions(); }
      }, [el('span', {}, t || 'Tout'), el('i', {}, String(n))])));
    }
    const filtered = list.filter((s) => (s.space || 'code') === space
      && (!tag || s.parentId || tagOf(s) === tag)
      && (!q || s.title.toLowerCase().includes(q) || (s.text || '').includes(q)));
    // sous-sessions rangées sous leur session principale
    const ids = new Set(filtered.map((s) => s.id));
    const kids = {};
    for (const s of filtered) if (s.parentId && ids.has(s.parentId)) (kids[s.parentId] ||= []).push(s);
    const items = [];
    for (const s of filtered) {
      if (s.parentId && ids.has(s.parentId)) continue;
      items.push(s);
      for (const k of (kids[s.id] || []).sort((a, b) => a.updatedAt - b.updatedAt)) items.push({ ...k, child: true });
    }
    $('#sessionList').replaceChildren(...items.map((s) =>
      el('li', { class: `${s.id === cur ? 'active' : ''}${s.child ? ' child' : ''}`, onclick: () => App.chat.load(s.id), title: `${s.title}\n${fmtAgo(s.updatedAt)}` }, [
        s.child ? App.ic('git-branch', 'branch') : s.assistant && App.assist ? App.ic(App.assist.iconOf(s.assistant), 'branch') : null,
        el('span', { class: 't' }, s.title),
        App.chat.isLive(s.id) ? el('span', { class: 'live', title: 'Génération en cours' }) : null,
        el('button', {
          class: 'del', title: 'Supprimer',
          onclick: async (e) => {
            e.stopPropagation();
            if (!(await App.modal.confirm({ title: 'Supprimer la session ?', icon: 'trash', body: el('p', {}, `« ${s.title} » sera supprimée définitivement.`), ok: 'Supprimer' }))) return;
            App.chat.stopSession(s.id);
            await window.api.sessions.remove(s.id);
            if (s.id === cur) App.chat.newSession(); else renderSessions();
          }
        }, App.ic('trash'))
      ])
    ));
    if (!items.length) $('#sessionList').append(el('li', { class: 'muted', style: 'cursor:default' }, q ? 'Aucun résultat' : 'Aucune session'));
  }

  function setLive() {
    renderSessions();
  }

  function renderDrive() { App.panel?.renderDrive(); }

  function init() {
    $('#navNew').addEventListener('click', () => App.chat.newSession());
    $('#navSearch').addEventListener('click', () => {
      const w = $('#sessionSearchWrap');
      w.classList.toggle('hidden');
      if (!w.classList.contains('hidden')) $('#sessionSearch').focus();
    });
    $('#sessionSearch').addEventListener('input', renderSessions);
    $('#navDocs').addEventListener('click', () => {
      $('#input').value = 'Résume-moi la documentation de la base ZOX : modules, touches, et ce que je peux te demander de faire.';
      $('#input').focus();
    });
    renderSessions();
  }

  return { init, renderSessions, setLive, renderDrive };
})();

App.panel = (() => {
  const { $, $$, el, toast, fmtAgo, fmtBytes, copy, bt, cleanErr } = App.util;
  let current = 'overview';
  let snippetsCache = [];

  function show(view, force = false) {
    const app = $('#app');
    if (current === view && app.classList.contains('show-right') && !force) {
      app.classList.remove('show-right');
    } else {
      app.classList.add('show-right');
      current = view;
    }
    const open = app.classList.contains('show-right');
    app.classList.toggle('wide-right', open && (current === 'preview' || current === 'atelier'));
    $$('[data-rview]').forEach((v) => v.classList.toggle('active', v.dataset.rview === current));
    $$('.titlebar [data-panel]').forEach((b) => b.classList.toggle('active', open && b.dataset.panel === current));
    $$('.nav [data-panel]').forEach((b) => b.classList.toggle('active', open && b.dataset.panel === current));
    syncPreview();
    if (!open) { localStorage.setItem('rpanel', ''); return; }
    if (view === 'files' && !$('#fileTree').childElementCount) renderRoots();
    if (view === 'tools') { renderDrive(); renderProcs(); renderNetwork(); }
    localStorage.setItem('rpanel', open ? current : '');
  }

  // ---------- Navigateur intégré ----------
  let pvLoaded = false;
  let pvHidden = false;   // masqué pendant une modale / un menu (la vue native passe au-dessus du HTML)
  function syncPreview() {
    const visible = $('#app').classList.contains('show-right') && current === 'preview' && pvLoaded && !pvHidden;
    if (!visible) return window.api.preview.bounds(null);
    requestAnimationFrame(() => {
      const r = $('#pvHost').getBoundingClientRect();
      window.api.preview.bounds({ x: r.left, y: r.top, width: r.width, height: r.height });
    });
  }
  function previewOverlay(hidden) {
    if (pvHidden === hidden) return;
    pvHidden = hidden;
    syncPreview();
  }
  function renderPvState(st) {
    if (!st) return;
    if (document.activeElement !== $('#pvUrl')) $('#pvUrl').value = st.url && !st.url.startsWith('about:') ? decodeURI(st.url) : '';
    $('#pvBack').disabled = !st.canBack;
    $('#pvForward').disabled = !st.canForward;
    $('#pvReload').classList.toggle('spinning', !!st.loading);
  }
  function initPreview() {
    new ResizeObserver(syncPreview).observe($('#pvHost'));
    window.addEventListener('resize', syncPreview);
    window.api.preview.onState(renderPvState);
    window.api.preview.onShow(() => {
      pvLoaded = true;
      $('#pvHost').classList.add('loaded');
      show('preview', true);
    });
    const go = () => { const v = $('#pvUrl').value.trim(); if (v) window.api.preview.open(v); };
    $('#pvUrl').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    $('#pvBack').addEventListener('click', () => window.api.preview.nav('back'));
    $('#pvForward').addEventListener('click', () => window.api.preview.nav('forward'));
    $('#pvReload').addEventListener('click', () => window.api.preview.nav('reload'));
    $('#pvExternal').addEventListener('click', () => window.api.preview.nav('external'));
    $('#pvDevtools').addEventListener('click', () => window.api.preview.nav('devtools'));
    // la vue native recouvre le HTML : on la masque pendant les modales et menus déroulants
    new MutationObserver(() => previewOverlay(!!document.querySelector('.modal-back, .dd-menu'))).observe(document.body, { childList: true, subtree: false });
  }

  // ---------- Aperçu ----------
  const fmtK =(n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1).replace('.', ',')}k` : String(n));

  /** Comme Claude Code : % de la fenêtre de contexte TOTALE du modèle. */
  function setContext(used, size, max) {
    const total = max || size;
    const pct = Math.min(100, Math.max(used ? 1 : 0, Math.round((used / total) * 100)));
    $('#ctxPct').textContent = `${pct} %`;
    $('#ctxBar').style.width = `${pct}%`;
    $('#ctxDetail').textContent = `${fmtK(used)} / ${fmtK(total)} jetons · ${fmtK(Math.max(0, total - used))} restants`;
  }

  function resetContext() {
    $('#ctxPct').textContent = '0 %';
    $('#ctxBar').style.width = '0%';
    $('#ctxDetail').textContent = 'Aucune requête dans cette session.';
  }

  function renderResults(list) {
    const ul = $('#results');
    $('#resultsCount').textContent = list?.length ? String(list.length) : '';
    if (!list?.length) return ul.replaceChildren(el('li', { class: 'r-empty' }, 'Les fichiers créés ou modifiés par l\'agent apparaîtront ici.'));
    ul.replaceChildren(...list.slice().reverse().map((f) => el('li', { title: f, onclick: () => openResult(f) }, [
      App.ic(/\.(png|jpe?g|gif|webp)$/i.test(f) ? 'image' : 'file-code'), el('span', {}, f.split(/[\\/]/).pop())
    ])));
  }

  function openResult(f) {
    if (/\.(png|jpe?g|gif|webp|ico)$/i.test(f)) window.api.files.reveal(f).catch((e) => toast(cleanErr(e), 'err'));
    else App.viewer.open(f);
  }

  // ---------- Fichiers ----------
  async function renderRoots() {
    const roots = await window.api.files.roots();
    const sel = $('#rootSelect');
    const prev = sel.value;
    sel.replaceChildren(...roots.map((r) => el('option', { value: r }, r)));
    if (!roots.length) {
      $('#fileTree').replaceChildren(el('div', { class: 'empty' }, 'Aucune racine accessible : monte le lecteur ou configure l\'espace de travail.'));
      return;
    }
    sel.value = roots.includes(prev) ? prev : roots[0];
    loadTree(sel.value);
  }

  async function loadTree(root) {
    const tree = $('#fileTree');
    tree.replaceChildren();
    await expand(tree, root);
  }

  async function expand(container, dir) {
    let items;
    try { items = await window.api.files.list(dir); } catch (e) {
      container.append(el('div', { class: 'empty' }, cleanErr(e)));
      return;
    }
    if (!items.length) container.append(el('div', { class: 'empty' }, 'Vide'));
    for (const it of items) {
      const node = el('div', { class: 'node', title: it.dir ? it.path : `${it.path} — ${fmtBytes(it.size)}` }, [
        it.dir ? App.ic('chevron-right', 'caret') : el('span', { class: 'nocaret' }),
        App.ic(it.dir ? 'folder' : fileIcon(it.name)),
        el('span', {}, it.name)
      ]);
      container.append(node);
      if (it.dir) {
        const kids = el('div', { class: 'children hidden' });
        container.append(kids);
        node.addEventListener('click', async () => {
          const open = kids.classList.toggle('hidden') === false;
          node.classList.toggle('open', open);
          if (open && !kids.dataset.loaded) { kids.dataset.loaded = '1'; await expand(kids, it.path); }
        });
      } else {
        node.addEventListener('click', () => {
          $$('#fileTree .node.sel').forEach((n) => n.classList.remove('sel'));
          node.classList.add('sel');
          App.viewer.open(it.path);
        });
      }
    }
  }

  function fileIcon(name) {
    const ext = name.split('.').pop().toLowerCase();
    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'ytd'].includes(ext)) return 'image';
    if (['lua', 'js', 'ts', 'html', 'css', 'sql', 'ps1', 'json'].includes(ext)) return 'file-code';
    if (['cfg', 'ini', 'toml', 'yml', 'yaml'].includes(ext)) return 'settings';
    if (['md', 'txt', 'log'].includes(ext)) return 'file-text';
    return 'file';
  }

  // ---------- Snippets ----------
  async function renderSnippets(reload = true) {
    if (reload) snippetsCache = await window.api.snippets.list();
    const q = $('#snippetSearch').value.trim().toLowerCase();
    const groups = {};
    for (const s of snippetsCache) {
      if (q && !`${s.title} ${s.category} ${s.lang}`.toLowerCase().includes(q)) continue;
      (groups[s.category] ||= []).push(s);
    }
    const box = $('#snippetList');
    box.replaceChildren();
    for (const [cat, items] of Object.entries(groups)) {
      box.append(el('div', { class: 'snip-cat' }, cat));
      for (const s of items) box.append(el('div', { class: 'snip', onclick: () => openSnippet(s) }, [el('span', { class: 'lang' }, s.lang), el('span', {}, s.title)]));
    }
  }

  function openSnippet(s) {
    const lang = hljs.getLanguage(s.lang) ? s.lang : 'plaintext';
    const body = el('div', {}, [el('pre', {}, el('code', { class: 'hljs', html: hljs.highlight(s.code, { language: lang, ignoreIllegals: true }).value }))]);
    const buttons = [];
    if (!s.builtin) buttons.push({ label: 'Supprimer', class: 'danger', icon: 'trash', value: 'delete' });
    buttons.push({ label: 'Copier', class: 'ghost', icon: 'copy', value: 'copy' });
    buttons.push({ label: 'Joindre au chat', class: 'ghost', icon: 'paperclip', value: 'attach' });
    buttons.push({ label: 'Enregistrer', class: 'ghost', icon: 'save', value: 'save' });
    if (s.lang === 'powershell') buttons.push({ label: 'Terminal', class: 'ghost', icon: 'terminal', value: 'term' });
    buttons.push({ label: 'Fermer', class: 'primary', value: null });
    App.modal.open({ title: s.title, icon: 'blocks', body, buttons }).then(async (action) => {
      if (action === 'copy') copy(s.code);
      if (action === 'attach') App.chat.addAttachment({ name: s.title, icon: 'blocks', content: `### Snippet de référence : ${s.title}\n\`\`\`${s.lang}\n${s.code}\n\`\`\`` });
      if (action === 'term') App.terminal.prefill(s.code);
      if (action === 'save') {
        const first = s.code.split('\n')[0].match(/[\w\-./]+\.\w+/);
        const r = await window.api.files.saveAs(s.code, first ? first[0].split('/').pop() : `snippet.${s.lang === 'powershell' ? 'ps1' : s.lang}`).catch((e) => toast(cleanErr(e), 'err'));
        if (r?.ok) toast(`Enregistré : ${r.path}`, 'ok');
      }
      if (action === 'delete') { snippetsCache = await window.api.snippets.remove(s.id); renderSnippets(false); }
    });
  }

  async function newSnippet() {
    const title = el('input', { class: 'input', placeholder: 'Titre' });
    const category = el('input', { class: 'input', value: 'Perso' });
    const lang = el('input', { class: 'input', value: 'lua' });
    const code = el('textarea', { class: 'input', placeholder: 'Code…', spellcheck: 'false' });
    const body = el('div', {}, [el('label', {}, 'Titre'), title, el('label', {}, 'Catégorie'), category, el('label', {}, 'Langage'), lang, el('label', {}, 'Code'), code]);
    const ok = await App.modal.open({ title: 'Nouveau snippet', icon: 'plus', body, buttons: [{ label: 'Annuler', class: 'ghost', value: false }, { label: 'Enregistrer', class: 'primary', icon: 'check', value: true }] });
    if (!ok || !code.value.trim()) return;
    snippetsCache = await window.api.snippets.save({ title: title.value, category: category.value, lang: lang.value, code: code.value });
    renderSnippets(false);
    toast('Snippet enregistré', 'ok');
  }

  // ---------- Outils : lecteur ----------
  function renderDrive() {
    const d = App.state.drive;
    const s = App.state.settings;
    const card = $('#driveCard');
    if (!d || !card) return;
    const typeLabel = { subst: 'subst (dossier local)', netuse: 'net use (réseau)', foreign: 'disque existant', none: 'non monté', error: 'erreur' }[d.type];
    card.replaceChildren(
      el('div', { class: 'row' }, [el('span', { class: `led ${d.mounted ? 'on' : 'off'}` }), el('span', { class: 'title' }, `Lecteur ${d.letter}:\\`), el('span', { class: 'spacer' }), el('span', { class: 'muted' }, typeLabel)]),
      el('div', { class: 'muted', style: 'margin:6px 0 8px' }, d.target ? d.target : s.drive.source ? `Source : ${s.drive.source}` : 'Aucune source configurée'),
      el('div', { class: 'row' }, [
        bt('hard-drive', 'Monter', () => driveAction('mount'), 'btn sm success'),
        bt('power', 'Démonter', () => driveAction('unmount'), 'btn sm danger'),
        el('span', { class: 'spacer' }),
        App.util.ib('settings', 'Réglages du lecteur', () => window.api.settings.open('drive'))
      ])
    );
    const [mountBtn, unmountBtn] = card.querySelectorAll('.btn');
    mountBtn.disabled = d.mounted;
    unmountBtn.disabled = !d.managed;
  }

  async function driveAction(kind) {
    if (kind === 'unmount') {
      const d = App.state.drive;
      const ok = await App.modal.confirm({
        title: `Démonter ${d.letter}:\\ ?`, icon: 'hard-drive',
        body: el('p', {}, `${d.letter}: → ${d.target || '?'} sera déconnecté. FXServer, txAdmin ou tout programme qui utilise ce lecteur perdra l'accès aux fichiers.`),
        ok: 'Démonter'
      });
      if (!ok) return;
    }
    try {
      App.state.drive = await window.api.drive[kind]();
      App.status.renderDrive();
      toast(kind === 'mount' ? 'Lecteur monté' : 'Lecteur démonté', 'ok');
      renderRoots();
    } catch (e) { toast(cleanErr(e), 'err', 7000); }
  }

  // ---------- Outils : processus & réseau ----------
  async function renderProcs() {
    const list = await window.api.procs.list();
    const box = $('#procList');
    if (!list.length) return box.replaceChildren(el('div', { class: 'muted' }, 'Aucun profil (Paramètres, Processus).'));
    box.replaceChildren(...list.map((p) => el('div', { class: 'proc' }, [
      el('span', { class: `led ${p.running ? 'on' : ''}` }),
      el('div', { class: 'name' }, [el('b', {}, p.name), el('small', {}, p.running ? `PID ${p.pid} · ${fmtAgo(p.startedAt)}` : p.type === 'powershell' ? 'script PowerShell' : p.command)]),
      p.running
        ? App.util.ib('stop', 'Arrêter', () => procAction('stop', p.id))
        : App.util.ib('play', 'Démarrer', () => procAction('start', p.id))
    ])));
  }

  async function procAction(kind, id) {
    try { await window.api.procs[kind](id); } catch (e) { toast(cleanErr(e), 'err', 7000); }
    renderProcs();
  }

  async function renderNetwork() {
    const box = $('#netInfo');
    box.replaceChildren(el('div', { class: 'muted' }, 'Analyse…'));
    const info = await window.api.net.info();
    box.replaceChildren(
      ...info.services.map((s) => el('div', { class: 'proc' }, [
        el('span', { class: `led ${s.up ? 'on' : 'off'}` }),
        el('div', { class: 'name' }, [el('b', {}, s.name), el('small', {}, `${s.host}:${s.port}${s.up ? ` · ${s.ms} ms` : ' · fermé'}`)])
      ])),
      el('div', { class: 'muted', style: 'margin-top:4px' }, `${info.hostname} · ${info.interfaces.map((i) => i.address).join(', ')}`)
    );
  }

  function init() {
    $$('[data-panel]').forEach((b) => b.addEventListener('click', () => show(b.dataset.panel)));
    $('#rootSelect').addEventListener('change', (e) => loadTree(e.target.value));
    $('#btnFilesRefresh').addEventListener('click', renderRoots);
    $('#snippetSearch').addEventListener('input', () => renderSnippets(false));
    $('#btnNewSnippet').addEventListener('click', newSnippet);
    $('#btnNetRefresh').addEventListener('click', renderNetwork);
    $('#actOpenProject').addEventListener('click', () => window.api.files.openExternal(App.state.settings.workspace.projectRoot).catch((e) => toast(cleanErr(e), 'err')));
    $('#actLogs').addEventListener('click', () => window.api.logs.openFolder());
    $('#actDiag').addEventListener('click', () => {
      const s = snippetsCache.find((x) => x.id === 'ps-diag');
      if (s) App.terminal.runCommand(s.code, { source: 'user' });
    });
    $('#actAdmin').addEventListener('click', async () => {
      if (await App.modal.confirm({ title: 'Relancer en administrateur ?', icon: 'shield', body: el('p', {}, 'L\'application va se fermer et se relancer avec une demande UAC. Les processus gérés seront arrêtés.'), ok: 'Relancer', okClass: 'primary' })) {
        window.api.system.relaunchAdmin();
      }
    });
    window.api.procs.onEvent(() => { if (current === 'tools') renderProcs(); });
    renderSnippets();
    initPreview();
    const saved = localStorage.getItem('rpanel');
    if (saved === '') $('#app').classList.remove('show-right');
    else { $('#app').classList.remove('show-right'); show(saved || 'overview'); }
  }

  return { init, show, current: () => current, setContext, resetContext, renderResults, renderDrive, renderRoots, renderProcs, refreshTree: () => { if ($('#fileTree').childElementCount) renderRoots(); } };
})();
