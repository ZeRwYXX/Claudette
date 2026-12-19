/* composer.js — Commandes « / » et mentions « @fichier » dans la zone de saisie (comme Claude Code).
 *
 *  /  en début de message : liste des commandes (nouvelle session, modèle, niveau, permissions, plan, web, FiveM…)
 *  @  n'importe où : recherche d'un fichier de la base / de l'espace de travail, joint au message comme contexte
 *  ↑ ↓ pour choisir, Entrée ou Tab pour valider, Échap pour fermer.
 */
App.composer = (() => {
  const { $, el, toast, cleanErr } = App.util;
  let menu = null;          // élément du menu ouvert
  let items = [];           // entrées affichées
  let active = 0;
  let ctx = null;           // { kind: 'slash' | 'mention', start, query }
  let seq = 0;              // requêtes de recherche de fichiers (on ignore les réponses périmées)

  const input = () => $('#input');
  const setSelect = (sel, value) => {
    const s = $(sel);
    if (!s || ![...s.options].some((o) => o.value === value)) return false;
    s.value = value;
    s.dispatchEvent(new Event('change'));
    return true;
  };
  const optionsOf = (sel) => [...($(sel)?.options || [])].map((o) => ({ value: o.value, label: o.textContent.trim() }));

  // ---------------------------------------------------------------------------
  // Commandes
  // ---------------------------------------------------------------------------
  const COMMANDS = [
    { name: 'new', icon: 'plus', desc: 'Nouvelle session', run: () => App.chat.newSession() },
    { name: 'clear', icon: 'trash', desc: 'Repartir d\'une session vide', run: () => App.chat.newSession() },
    { name: 'plan', icon: 'list-checks', desc: 'Mode Plan : l\'agent prépare un plan sans rien modifier', code: true, run: () => setSelect('#permSelect', 'plan') && toast('Mode Plan : l\'agent prépare, tu valides.', 'ok') },
    { name: 'perm', icon: 'shield', desc: 'Permissions de l\'agent', code: true, args: () => optionsOf('#permSelect'), run: (v) => setSelect('#permSelect', v) },
    { name: 'model', icon: 'cpu', desc: 'Choisir le modèle', args: () => optionsOf('#modelSelect'), run: (v) => setSelect('#modelSelect', v) },
    { name: 'mode', icon: 'gauge', desc: 'Niveau de réflexion', args: () => optionsOf('#modeSelect'), run: (v) => setSelect('#modeSelect', v) },
    { name: 'web', icon: 'globe', desc: 'Recherche web : off, auto ou on', args: () => [{ value: 'off', label: 'Off' }, { value: 'auto', label: 'Auto' }, { value: 'on', label: 'On' }], run: (v) => App.web?.setWebMode?.(v) },
    { name: 'fivem', icon: 'gamepad', desc: 'Mode FiveM', code: true, args: () => [['scripts', 'Scripts'], ['props', 'Props'], ['mapping', 'Mapping'], ['vehicules', 'Véhicules'], ['shell', 'Shell'], ['', 'Désactiver']].map(([value, label]) => ({ value, label })), run: (v) => App.chat.setFivem(v) },
    { name: '3d', icon: 'blocks', desc: '3D IA : texte ou image → modèle 3D', code: true, run: () => App.chat.setFivem('3d') },
    { name: 'pause', icon: 'hourglass', desc: 'Mettre en pause / reprendre le travail en cours', run: () => App.chat.togglePause() },
    { name: 'terminal', icon: 'terminal', desc: 'Afficher le terminal', run: () => $('#tbTerminal')?.click() },
    { name: 'atelier', icon: 'network', desc: 'Ouvrir l\'Atelier', run: () => App.panel.show('atelier', true) },
    { name: 'files', icon: 'folder', desc: 'Fichiers du projet', run: () => App.panel.show('files', true) },
    { name: 'tools', icon: 'wrench', desc: 'Outils, lecteur, processus, réseau', run: () => App.panel.show('tools', true) },
    { name: 'models', icon: 'download', desc: 'Installer ou gérer les modèles d\'IA', run: () => App.setup.open() },
    { name: 'settings', icon: 'settings', desc: 'Paramètres', run: () => window.api.settings.open() },
    { name: 'report', icon: 'logs', desc: 'Envoyer le journal (relais configuré)', run: () => App.extras.sendReport?.() },
    { name: 'help', icon: 'book', desc: 'Liste des commandes', run: () => help() }
  ];

  function help() {
    const rows = COMMANDS.filter(available).map((c) => el('div', { class: 'cmd-help-row' }, [App.ic(c.icon), el('code', {}, `/${c.name}`), el('span', {}, c.desc)]));
    App.modal.open({
      title: 'Commandes', icon: 'book',
      body: el('div', { class: 'cmd-help' }, [
        el('p', { class: 'help' }, ['Tape ', el('code', {}, '/'), ' en début de message pour une commande, ', el('code', {}, '@'), ' pour joindre un fichier de ta base.']),
        ...rows
      ]),
      buttons: [{ label: 'Fermer', class: 'primary', value: true }]
    });
  }

  const available = (c) => !c.code || (App.state.space || 'code') === 'code';

  // ---------------------------------------------------------------------------
  // Menu
  // ---------------------------------------------------------------------------
  function close() {
    menu?.remove();
    menu = null; items = []; ctx = null;
  }

  function render(list, empty) {
    items = list;
    active = Math.min(active, Math.max(0, list.length - 1));
    if (!menu) {
      menu = el('div', { class: 'cmd-menu', role: 'listbox' });
      $('.composer').appendChild(menu);
    }
    menu.replaceChildren(...(list.length ? list.map((it, i) => el('div', {
      class: `cmd-item${i === active ? ' active' : ''}`, role: 'option',
      onmousedown: (e) => { e.preventDefault(); active = i; choose(); },
      onmousemove: () => { if (active !== i) { active = i; highlight(); } }
    }, [App.ic(it.icon || 'sparkle'), el('b', {}, it.label), it.hint ? el('span', { class: 'cmd-hint' }, it.hint) : null])) : [el('div', { class: 'cmd-empty' }, empty || 'Aucun résultat')]));
    highlight();
  }
  function highlight() {
    if (!menu) return;
    [...menu.children].forEach((n, i) => n.classList.toggle('active', i === active));
    menu.children[active]?.scrollIntoView({ block: 'nearest' });
  }

  /** Analyse le texte autour du curseur : commande, argument de commande ou mention. */
  function detect() {
    const inp = input();
    const v = inp.value;
    const pos = inp.selectionStart;
    const before = v.slice(0, pos);
    const slash = before.match(/^\/(\S*)(?:\s+(\S*))?$/);
    if (slash) return { kind: 'slash', cmd: slash[1].toLowerCase(), arg: slash[2], start: 0 };
    const at = before.match(/(?:^|\s)@([^\s@]*)$/);
    if (at) return { kind: 'mention', query: at[1], start: pos - at[1].length - 1 };
    return null;
  }

  async function update() {
    ctx = detect();
    if (!ctx) return close();
    if (ctx.kind === 'slash') {
      const cmd = COMMANDS.find((c) => c.name === ctx.cmd);
      if (ctx.arg !== undefined && cmd?.args) {
        const q = ctx.arg.toLowerCase();
        const opts = cmd.args().filter((o) => !q || o.value.toLowerCase().includes(q) || o.label.toLowerCase().includes(q));
        return render(opts.map((o) => ({ icon: cmd.icon, label: o.label, hint: o.value && o.value !== o.label ? o.value : '', cmd, value: o.value })), 'Aucune option');
      }
      const list = COMMANDS.filter(available).filter((c) => c.name.startsWith(ctx.cmd) || (ctx.cmd.length > 1 && c.desc.toLowerCase().includes(ctx.cmd)));
      return render(list.map((c) => ({ icon: c.icon, label: `/${c.name}`, hint: c.desc, cmd: c })), 'Aucune commande');
    }
    // mention : recherche dans la base (index en arrière-plan côté système)
    const my = ++seq;
    if (!menu) render([], 'Recherche…');
    let found = [];
    try { found = await window.api.files.find(ctx.query); } catch { found = []; }
    if (my !== seq || !ctx || ctx.kind !== 'mention') return;
    render(found.map((f) => ({ icon: f.dir ? 'folder' : 'file-text', label: f.name, hint: f.rel, file: f })), ctx.query ? 'Aucun fichier' : 'Aucun fichier dans la base');
  }

  async function choose() {
    const it = items[active];
    if (!it || !ctx) return;
    const inp = input();
    if (ctx.kind === 'slash') {
      if (it.cmd.args && it.value === undefined) {
        // commande à argument : on affiche ses options
        inp.value = `/${it.cmd.name} `;
        inp.setSelectionRange(inp.value.length, inp.value.length);
        return update();
      }
      inp.value = '';
      inp.dispatchEvent(new Event('input'));
      close();
      try { await it.cmd.run(it.value); } catch (e) { toast(cleanErr(e), 'err'); }
      return;
    }
    // mention : le nom reste dans le texte, le fichier est joint au message
    const f = it.file;
    const end = inp.selectionStart;
    const token = `@${f.name}`;
    inp.value = inp.value.slice(0, ctx.start) + token + ' ' + inp.value.slice(end);
    const caret = ctx.start + token.length + 1;
    inp.setSelectionRange(caret, caret);
    inp.dispatchEvent(new Event('input'));
    close();
    if (f.dir) {
      App.chat.addAttachment({ name: f.name, icon: 'folder', content: `### Dossier mentionné par l'utilisateur\nChemin : ${f.path}\n(Explore-le avec list_dir / read_file si besoin.)` });
      return;
    }
    try {
      App.chat.attachFile(await window.api.files.attachPath(f.path));
    } catch (e) { toast(cleanErr(e), 'err', 6000); }
  }

  function onKey(e) {
    if (!menu) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); e.stopImmediatePropagation(); active = (active + 1) % Math.max(1, items.length); highlight(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); e.stopImmediatePropagation(); active = (active - 1 + items.length) % Math.max(1, items.length); highlight(); }
    else if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
      if (!items.length) { if (e.key === 'Tab') e.preventDefault(); close(); return; }
      e.preventDefault(); e.stopImmediatePropagation(); choose();
    } else if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); }
  }

  function init() {
    const inp = input();
    if (!inp) return;
    // en phase de capture : passe AVANT l'envoi sur Entrée géré par chat.js
    inp.addEventListener('keydown', onKey, true);
    inp.addEventListener('input', () => { active = 0; update(); });
    inp.addEventListener('click', () => update());
    inp.addEventListener('blur', () => setTimeout(close, 120));
  }

  return { init, close, commands: () => COMMANDS.map((c) => c.name), help };
})();
