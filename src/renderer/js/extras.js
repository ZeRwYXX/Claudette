/* extras.js — Palette de commandes (Ctrl+K), raccourcis (Échap = arrêter, Ctrl+Espace = pause), « Envoyer le journal »,
 * export de l'Atelier (PNG / copier / Discord) et premier lancement guidé (4 écrans). */
App.extras = (() => {
  const { $, el, toast, cleanErr } = App.util;

  // ---------------------------------------------------------------------------
  // Envoyer le journal (rapport de plantage en un clic)
  // ---------------------------------------------------------------------------
  async function sendReport() {
    const note = el('textarea', { class: 'input', rows: 3, placeholder: 'What happened? (optional)' });
    const withSession = el('input', { type: 'checkbox', checked: true });
    const body = el('div', { class: 'rp-body' }, [
      el('p', {}, 'Claudette\'s log (today and yesterday), the version, the system and the settings WITHOUT passwords or codes are sent to your relay, so the problem can be found without screenshots.'),
      note,
      el('label', { class: 'check', style: 'margin-top:8px' }, [withSession, ' Attach the conversation on screen']),
    ]);
    const ok = await App.modal.open({ title: 'Send the log', icon: 'activity', body, buttons: [{ label: 'Cancel', class: 'ghost', value: false }, { label: 'Send', class: 'primary', value: true, icon: 'arrow-up' }] });
    if (!ok) return;
    try {
      const r = await window.api.report.send({ note: note.value, session: withSession.checked ? App.chat.current() : null });
      toast(`Log sent (ref. ${r.id.slice(-6)}). Thanks!`, 'ok', 6000);
    } catch (e) { toast(`Can't send: ${cleanErr(e)}`, 'err', 7000); }
  }

  // ---------------------------------------------------------------------------
  // Export de l'Atelier
  // ---------------------------------------------------------------------------
  async function exportAtelier(action) {
    if (App.atelier.isEmpty()) return toast('The Atelier is empty.', 'info');
    if (!action) {
      action = await App.modal.open({
        title: 'Export the Atelier', icon: 'image', body: el('p', {}, 'The Atelier is reframed to show everything, then saved as an image.'),
        buttons: [{ label: 'Cancel', class: 'ghost', value: null }, { label: 'Send to Discord', class: '', value: 'discord', icon: 'megaphone' }, { label: 'Copy', class: '', value: 'copy', icon: 'copy' }, { label: 'Save as PNG', class: 'primary', value: 'save', icon: 'download' }]
      });
      if (!action) return;
    }
    if (App.panel.current?.() !== 'atelier' || !$('#app').classList.contains('show-right')) App.panel.show('atelier', true);
    App.atelier.fit();
    await new Promise((r) => setTimeout(r, 900)); // fin de l'animation de cadrage
    const r = $('#atHost').getBoundingClientRect();
    try {
      const res = await window.api.atelier.export({ rect: { x: r.left, y: r.top, width: r.width, height: r.height }, action, title: `Atelier — ${App.atelier.title()}` });
      if (res?.ok) toast(action === 'copy' ? 'Image copied: paste it anywhere (Ctrl+V).' : action === 'discord' ? 'Sent to Discord.' : 'Image saved.', 'ok');
    } catch (e) { toast(cleanErr(e), 'err', 7000); }
  }

  // ---------------------------------------------------------------------------
  // Palette de commandes (Ctrl+K)
  // ---------------------------------------------------------------------------
  function commands() {
    const c = [];
    const add = (label, icon, run, hint = '') => c.push({ label, icon, run, hint });
    add('New session', 'more', () => App.chat.newSession(), 'Ctrl+N');
    add('Settings', 'settings', () => window.api.settings.open(), 'Ctrl+,');
    add('Atelier', 'network', () => App.panel.show('atelier', true));
    add('Browser / preview', 'eye', () => App.panel.show('preview', true));
    add('Project files', 'folder', () => App.panel.show('files', true));
    add('Terminal', 'terminal', () => App.bottom.show('terminal'), 'Ctrl+`');
    add('System console', 'logs', () => App.bottom.show('console'));
    add('Send the log (problem report)', 'activity', sendReport);
    add('Export the Atelier as an image', 'image', () => exportAtelier());
    add('Manage AI models', 'cpu', () => App.setup?.open?.());
    add('Installed tools (Blender, Sollumz, images)', 'download', () => App.prereq?.details?.());
    add('Guided first run', 'sparkle', () => onboarding(true));
    if (App.chat.isStreaming()) {
      add('Pause / resume work', 'hourglass', () => App.chat.togglePause(), 'Ctrl+Space');
      add('Stop the current work', 'stop', () => App.chat.stop(), 'Esc');
    }
    add('Code space', 'code', () => App.assist?.setSpace?.('code'));
    add('Chat space', 'message', () => App.assist?.setSpace?.('chat'));
    for (const [fm, name] of [['scripts', 'Scripts'], ['props', 'Props'], ['mapping', 'Mapping'], ['shell', 'Shell'], ['vehicules', 'Vehicles'], ['', 'none']]) add(`FiveM mode: ${name}`, 'gamepad', () => { App.assist?.setSpace?.('code'); App.chat.setFivem(fm); });
    add('AI 3D mode (text / image → 3D)', 'blocks', () => { App.assist?.setSpace?.('code'); App.chat.setFivem('3d'); });
    for (const a of App.assist?.list?.() || []) add(`Assistant: ${a.name}`, a.icon || 'message', () => App.assist.open(a.id));
    return c;
  }
  let paletteOpen = false;
  async function palette() {
    if (paletteOpen) return;
    paletteOpen = true;
    const sessions = await window.api.sessions.list().catch(() => []);
    const input = el('input', { class: 'input pal-in', placeholder: 'Command or session… (↑ ↓ Enter)', spellcheck: 'false' });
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
      if (!items.length) list.append(el('div', { class: 'pal-empty' }, 'No results'));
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
    back.append(el('div', { class: 'pal' }, [el('div', { class: 'pal-top' }, [App.ic('search'), input, el('kbd', {}, 'Esc')]), list]));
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
    const baseIn = el('input', { class: 'input', value: s.fivem?.base || '', spellcheck: 'false', placeholder: 'C:\\FXServer\\server-data' });
    const pick = el('button', { class: 'btn sm', onclick: async () => { const p = await window.api.system.pickFolder('FiveM base folder (the one with server.cfg)'); if (p) baseIn.value = p; } }, [App.ic('folder'), el('span', {}, 'Choose…')]);
    const r1 = await step(1, 'Your FiveM base', el('div', {}, [
      el('p', {}, 'Welcome to Claudette! If you run a FiveM server, point to your base folder (the one with server.cfg): the AI creates and fixes your scripts, shells, props and vehicles there.'),
      el('div', { class: 'inline' }, [baseIn, pick]),
      el('p', { class: 'muted' }, 'No FiveM server? Leave it empty: everything else works.')
    ]), [{ label: 'Skip the guide', class: 'ghost', value: 'skip' }, { label: 'Next', class: 'primary', value: 'next' }]);
    if (r1 === 'skip' || r1 == null) { await window.api.settings.set({ onboarded: true }); return; }
    if (baseIn.value.trim()) await window.api.settings.set({ fivem: { base: baseIn.value.trim() } });
    // 2) modèles d'IA
    const r2 = await step(2, 'AI models', el('div', {}, [
      el('p', {}, 'Claudette runs on AI models installed on your PC (Ollama): nothing goes to the Internet.'),
      el('p', {}, 'The catalogue detects your hardware and ticks the right models. Image generation, Blender and Sollumz install themselves in the background.')
    ]), [{ label: 'Skip', class: 'ghost', value: 'next' }, { label: 'Open the catalogue', class: 'primary', value: 'open' }]);
    if (r2 === 'open') await App.setup?.open?.({ first: true });
    // 3) licence PyMateria
    const st = await window.api.prereq.status().catch(() => null);
    if (st?.sollumz?.status === 'licence') {
      const r3 = await step(3, '3D model export (Sollumz)', el('div', {}, [
        el('p', {}, 'To export shells, mappings and props in the game\'s format, Sollumz uses Cfx.re\'s PyMateria component, which is under a licence.'),
        el('p', {}, [el('a', { href: '#', onclick: (e) => { e.preventDefault(); window.api.files.openExternal('https://static.cfx.re/PyMateria-License-Agreement.pdf'); } }, 'Read the PyMateria licence')])
      ]), [{ label: 'Later', class: 'ghost', value: false }, { label: 'I accept the licence', class: 'primary', value: true }]);
      if (r3) window.api.prereq.acceptPymateria().catch(() => {});
    } else {
      await step(3, '3D tools', el('p', {}, st?.sollumz?.status === 'ok' ? 'Blender and Sollumz are ready: shells, mappings and props can be exported for the game.' : 'Blender and Sollumz install automatically at startup (the badge at the bottom of the chat shows progress).'), [{ label: 'Next', class: 'primary', value: true }]);
    }
    // 4) téléphone
    const r4 = await step(4, 'Claudette on your phone', el('div', {}, [
      el('p', {}, 'Drive Claudette from your phone, even away from home: your conversations, the PC screen, notifications when a task is done.'),
      el('p', { class: 'muted' }, 'Setup: a QR code to scan and a PIN, in Settings > Web access.')
    ]), [{ label: 'Later', class: 'ghost', value: false }, { label: 'Turn on now', class: 'primary', value: true }]);
    if (r4) { await window.api.settings.set({ remote: { enabled: true } }); window.api.settings.open(); }
    await window.api.settings.set({ onboarded: true });
    toast('All set! Ctrl+K opens the command palette at any time.', 'ok', 6000);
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
        if (p !== null) toast(p ? 'Paused (after the current action). Ctrl+Space to resume.' : 'Resuming work.', 'info', 2500);
        return;
      }
      if (e.key === 'Escape' && !modal && !e.defaultPrevented && App.chat.isStreaming()) {
        // Échap : arrête le travail en cours (sauf si on tape dans un champ qui a du texte)
        const t = e.target;
        if (t && /^(INPUT|TEXTAREA)$/.test(t.tagName) && t.value) return;
        e.preventDefault();
        App.chat.stop();
        toast('Work stopped.', 'info', 2000);
      }
    });
    setTimeout(() => onboarding(false).catch(() => {}), 1500);
  }
  return { init, palette, sendReport, exportAtelier, onboarding };
})();
