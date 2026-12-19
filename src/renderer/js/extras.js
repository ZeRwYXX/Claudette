/* extras.js — Palette de commandes (Ctrl+K), raccourcis (Échap = arrêter, Ctrl+Espace = pause), « Envoyer le journal »,
 * export de l'Atelier (PNG / copier / Discord) et premier lancement guidé (4 écrans). */
App.extras = (() => {
  const { $, el, toast, cleanErr } = App.util;

  // ---------------------------------------------------------------------------
  // Envoyer le journal (rapport de plantage en un clic)
  // ---------------------------------------------------------------------------
  async function sendReport() {
    const note = el('textarea', { class: 'input', rows: 3, placeholder: 'Que s\'est-il passé ? (facultatif)' });
    const withSession = el('input', { type: 'checkbox', checked: true });
    const body = el('div', { class: 'rp-body' }, [
      el('p', {}, 'Le journal de Claudette (aujourd\'hui et hier), la version, le système et les réglages SANS mots de passe ni codes partent sur ton relais, pour qu\'on puisse trouver le problème sans captures d\'écran.'),
      note,
      el('label', { class: 'check', style: 'margin-top:8px' }, [withSession, ' Joindre la conversation affichée']),
    ]);
    const ok = await App.modal.open({ title: 'Envoyer le journal', icon: 'activity', body, buttons: [{ label: 'Annuler', class: 'ghost', value: false }, { label: 'Envoyer', class: 'primary', value: true, icon: 'arrow-up' }] });
    if (!ok) return;
    try {
      const r = await window.api.report.send({ note: note.value, session: withSession.checked ? App.chat.current() : null });
      toast(`Journal envoyé (réf. ${r.id.slice(-6)}). Merci !`, 'ok', 6000);
    } catch (e) { toast(`Envoi impossible : ${cleanErr(e)}`, 'err', 7000); }
  }

  // ---------------------------------------------------------------------------
  // Export de l'Atelier
  // ---------------------------------------------------------------------------
  async function exportAtelier(action) {
    if (App.atelier.isEmpty()) return toast('L\'Atelier est vide.', 'info');
    if (!action) {
      action = await App.modal.open({
        title: 'Exporter l\'Atelier', icon: 'image', body: el('p', {}, 'L\'Atelier est recadré pour tout montrer, puis enregistré en image.'),
        buttons: [{ label: 'Annuler', class: 'ghost', value: null }, { label: 'Envoyer sur Discord', class: '', value: 'discord', icon: 'megaphone' }, { label: 'Copier', class: '', value: 'copy', icon: 'copy' }, { label: 'Enregistrer en PNG', class: 'primary', value: 'save', icon: 'download' }]
      });
      if (!action) return;
    }
    if (App.panel.current?.() !== 'atelier' || !$('#app').classList.contains('show-right')) App.panel.show('atelier', true);
    App.atelier.fit();
    await new Promise((r) => setTimeout(r, 900)); // fin de l'animation de cadrage
    const r = $('#atHost').getBoundingClientRect();
    try {
      const res = await window.api.atelier.export({ rect: { x: r.left, y: r.top, width: r.width, height: r.height }, action, title: `Atelier — ${App.atelier.title()}` });
      if (res?.ok) toast(action === 'copy' ? 'Image copiée : colle-la où tu veux (Ctrl+V).' : action === 'discord' ? 'Envoyée sur Discord.' : 'Image enregistrée.', 'ok');
    } catch (e) { toast(cleanErr(e), 'err', 7000); }
  }

  // ---------------------------------------------------------------------------
  // Palette de commandes (Ctrl+K)
  // ---------------------------------------------------------------------------
  function commands() {
    const c = [];
    const add = (label, icon, run, hint = '') => c.push({ label, icon, run, hint });
    add('Nouvelle session', 'plus', () => App.chat.newSession(), 'Ctrl+N');
    add('Paramètres', 'settings', () => window.api.settings.open(), 'Ctrl+,');
    add('Atelier', 'network', () => App.panel.show('atelier', true));
    add('Navigateur / aperçu', 'eye', () => App.panel.show('preview', true));
    add('Fichiers du projet', 'folder', () => App.panel.show('files', true));
    add('Terminal', 'terminal', () => App.bottom.show('terminal'), 'Ctrl+`');
    add('Console système', 'logs', () => App.bottom.show('console'));
    add('Envoyer le journal (rapport de problème)', 'activity', sendReport);
    add('Exporter l\'Atelier en image', 'image', () => exportAtelier());
    add('Gérer les modèles d\'IA', 'cpu', () => App.setup?.open?.());
    add('Outils installés (Blender, Sollumz, images)', 'download', () => App.prereq?.details?.());
    add('Premier lancement guidé', 'sparkle', () => onboarding(true));
    if (App.chat.isStreaming()) {
      add('Pause / reprendre le travail', 'hourglass', () => App.chat.togglePause(), 'Ctrl+Espace');
      add('Arrêter le travail en cours', 'stop', () => App.chat.stop(), 'Échap');
    }
    add('Espace Code', 'code', () => App.assist?.setSpace?.('code'));
    add('Espace Chat', 'message', () => App.assist?.setSpace?.('chat'));
    for (const [fm, name] of [['scripts', 'Scripts'], ['props', 'Props'], ['mapping', 'Mapping'], ['shell', 'Shell'], ['vehicules', 'Véhicules'], ['', 'aucun']]) add(`Mode FiveM : ${name}`, 'gamepad', () => { App.assist?.setSpace?.('code'); App.chat.setFivem(fm); });
    add('Mode 3D IA (texte / image → 3D)', 'blocks', () => { App.assist?.setSpace?.('code'); App.chat.setFivem('3d'); });
    for (const a of App.assist?.list?.() || []) add(`Assistant : ${a.name}`, a.icon || 'message', () => App.assist.open(a.id));
    return c;
  }
  let paletteOpen = false;
  async function palette() {
    if (paletteOpen) return;
    paletteOpen = true;
    const sessions = await window.api.sessions.list().catch(() => []);
    const input = el('input', { class: 'input pal-in', placeholder: 'Commande ou session… (↑ ↓ Entrée)', spellcheck: 'false' });
    const list = el('div', { class: 'pal-list' });
    let sel = 0;
    let items = [];
    const back = el('div', { class: 'modal-back pal-back' });
    const close = () => { back.remove(); paletteOpen = false; document.removeEventListener('keydown', onKey, true); };
    const render = () => {
      const q = input.value.trim().toLowerCase();
      const cmds = commands().filter((x) => !q || x.label.toLowerCase().includes(q));
      const sess = (q ? sessions.filter((s) => s.title.toLowerCase().includes(q) || (s.text || '').includes(q)) : sessions.slice(0, 6)).slice(0, 8)
        .map((s) => ({ label: s.title, icon: s.space === 'chat' ? 'message' : 'code', hint: s.space === 'chat' ? 'Chat' : 'Code', run: () => App.chat.load(s.id) }));
      items = [...cmds.slice(0, 14), ...sess];
      sel = Math.min(sel, Math.max(0, items.length - 1));
      list.replaceChildren(...items.map((x, i) => el('div', { class: `pal-item${i === sel ? ' on' : ''}${i === cmds.slice(0, 14).length && sess.length ? ' first-sess' : ''}`, onmouseenter: () => { sel = i; render(); }, onclick: () => { close(); x.run(); } }, [
        App.ic(x.icon), el('span', { class: 'l' }, x.label), x.hint ? el('span', { class: 'h' }, x.hint) : null
      ])));
      if (!items.length) list.append(el('div', { class: 'pal-empty' }, 'Aucun résultat'));
      list.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); sel = (sel + 1) % Math.max(1, items.length); render(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = (sel - 1 + items.length) % Math.max(1, items.length); render(); }
      else if (e.key === 'Enter') { e.preventDefault(); const x = items[sel]; close(); x?.run(); }
    };
    input.addEventListener('input', () => { sel = 0; render(); });
    back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
    back.append(el('div', { class: 'pal' }, [el('div', { class: 'pal-top' }, [App.ic('search'), input, el('kbd', {}, 'Échap')]), list]));
    $('#modalRoot').append(back);
    document.addEventListener('keydown', onKey, true);
    render();
    input.focus();
  }

  // ---------------------------------------------------------------------------
  // Premier lancement guidé (4 écrans)
  // ---------------------------------------------------------------------------
  async function onboarding(force = false) {
    const s = await window.api.settings.get();
    if (s.onboarded && !force) return;
    // une autre fenêtre (catalogue des modèles au premier lancement…) est ouverte : on attend qu'elle se ferme
    for (let i = 0; i < 600 && $('#modalRoot')?.childElementCount > 0; i++) await new Promise((r) => setTimeout(r, 500));
    const step = (n, title, body, buttons) => App.modal.open({ title: `${n}/4 · ${title}`, icon: 'sparkle', body, buttons });
    // 1) base FiveM
    const baseIn = el('input', { class: 'input', value: s.fivem?.base || '', spellcheck: 'false', placeholder: 'P:\\txData\\MaBase.base' });
    const pick = el('button', { class: 'btn sm', onclick: async () => { const p = await window.api.system.pickFolder('Dossier de la base FiveM (celui qui contient server.cfg)'); if (p) baseIn.value = p; } }, [App.ic('folder'), el('span', {}, 'Choisir…')]);
    const r1 = await step(1, 'Ta base FiveM', el('div', {}, [
      el('p', {}, 'Bienvenue dans Claudette ! Indique le dossier de ta base FiveM (celui qui contient server.cfg) : l\'IA y crée et corrige tes scripts, shells, props et véhicules.'),
      el('div', { class: 'inline' }, [baseIn, pick]),
      el('p', { class: 'muted' }, 'Pas de serveur FiveM ? Laisse vide : tout le reste fonctionne.')
    ]), [{ label: 'Passer le guide', class: 'ghost', value: 'skip' }, { label: 'Suivant', class: 'primary', value: 'next' }]);
    if (r1 === 'skip' || r1 == null) { await window.api.settings.set({ onboarded: true }); return; }
    if (baseIn.value.trim()) await window.api.settings.set({ fivem: { base: baseIn.value.trim() } });
    // 2) modèles d'IA
    const r2 = await step(2, 'Les modèles d\'IA', el('div', {}, [
      el('p', {}, 'Claudette fonctionne avec des modèles d\'IA installés sur ton PC (Ollama) : rien ne part sur Internet.'),
      el('p', {}, 'Le catalogue détecte ta configuration et coche les modèles adaptés. La génération d\'images, Blender et Sollumz s\'installent tout seuls en arrière-plan.')
    ]), [{ label: 'Passer', class: 'ghost', value: 'next' }, { label: 'Ouvrir le catalogue', class: 'primary', value: 'open' }]);
    if (r2 === 'open') await App.setup?.open?.({ first: true });
    // 3) licence PyMateria
    const st = await window.api.prereq.status().catch(() => null);
    if (st?.sollumz?.status === 'licence') {
      const r3 = await step(3, 'Export des modèles 3D (Sollumz)', el('div', {}, [
        el('p', {}, 'Pour exporter les shells, mappings et props au format du jeu, Sollumz utilise le composant PyMateria de Cfx.re, soumis à une licence.'),
        el('p', {}, [el('a', { href: '#', onclick: (e) => { e.preventDefault(); window.api.files.openExternal('https://static.cfx.re/PyMateria-License-Agreement.pdf'); } }, 'Lire la licence PyMateria')])
      ]), [{ label: 'Plus tard', class: 'ghost', value: false }, { label: 'J\'accepte la licence', class: 'primary', value: true }]);
      if (r3) window.api.prereq.acceptPymateria().catch(() => {});
    } else {
      await step(3, 'Outils 3D', el('p', {}, st?.sollumz?.status === 'ok' ? 'Blender et Sollumz sont prêts : shells, mappings et props peuvent être exportés pour le jeu.' : 'Blender et Sollumz s\'installent automatiquement au démarrage (la pastille en bas du chat montre l\'avancement).'), [{ label: 'Suivant', class: 'primary', value: true }]);
    }
    // 4) téléphone
    const r4 = await step(4, 'Claudette sur ton téléphone', el('div', {}, [
      el('p', {}, 'Pilote Claudette depuis ton téléphone, même hors de chez toi : tes conversations, l\'écran du PC, les notifications quand une tâche est finie.'),
      el('p', { class: 'muted' }, 'Activation : un QR code à scanner et un code PIN, dans Paramètres > Accès web.')
    ]), [{ label: 'Plus tard', class: 'ghost', value: false }, { label: 'Activer maintenant', class: 'primary', value: true }]);
    if (r4) { await window.api.settings.set({ remote: { enabled: true } }); window.api.settings.open(); }
    await window.api.settings.set({ onboarded: true });
    toast('C\'est prêt ! Ctrl+K ouvre la palette de commandes à tout moment.', 'ok', 6000);
  }

  // ---------------------------------------------------------------------------
  // Raccourcis
  // ---------------------------------------------------------------------------
  function init() {
    $('#cReport')?.addEventListener('click', sendReport);
    $('#atExport')?.addEventListener('click', () => exportAtelier());
    document.addEventListener('keydown', (e) => {
      const modal = $('#modalRoot')?.childElementCount > 0;
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); palette(); return; }
      if (e.ctrlKey && (e.code === 'Space' || e.key === ' ')) {
        e.preventDefault();
        const p = App.chat.togglePause();
        if (p !== null) toast(p ? 'En pause (après l\'action en cours). Ctrl+Espace pour reprendre.' : 'Reprise du travail.', 'info', 2500);
        return;
      }
      if (e.key === 'Escape' && !modal && !e.defaultPrevented && App.chat.isStreaming()) {
        // Échap : arrête le travail en cours (sauf si on tape dans un champ qui a du texte)
        const t = e.target;
        if (t && /^(INPUT|TEXTAREA)$/.test(t.tagName) && t.value) return;
        e.preventDefault();
        App.chat.stop();
        toast('Travail arrêté.', 'info', 2000);
      }
    });
    setTimeout(() => onboarding(false).catch(() => {}), 1500);
  }
  return { init, palette, sendReport, exportAtelier, onboarding };
})();
