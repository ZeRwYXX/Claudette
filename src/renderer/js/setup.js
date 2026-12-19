/* setup.js — Assistant d'installation des modèles : s'ouvre au premier lancement après l'installation
 * (et à la demande, en cliquant l'état d'Ollama en bas à gauche). Détecte le PC, recommande les modèles
 * adaptés, l'utilisateur coche ce qu'il veut, puis Ollama et les modèles s'installent avec la progression. */
App.setup = (() => {
  const { el, toast, cleanErr, $ } = App.util;

  // catalogue : tag, taille (Go), usage, conditions de recommandation
  const CATALOG = [
    { tag: 'qwen3.6:35b-a3b-coding', gb: 22, title: 'Qwen3.6 35B — le plus puissant', desc: 'Code, agent, sites, assistants. Voit les images lui-même. Rapide malgré sa taille.', rec: (h) => h.ram >= 32, need: '32 Go de RAM conseillés' },
    { tag: 'qwen3:14b', gb: 9.3, title: 'Qwen3 14B — équilibré', desc: 'Bon niveau pour un PC plus modeste.', rec: (h) => h.ram >= 16 && h.ram < 32, need: '16 Go de RAM' },
    { tag: 'qwen3:8b', gb: 5.2, title: 'Qwen3 8B — léger', desc: 'Pour les petites configurations (réponses plus simples).', rec: (h) => h.ram < 16, need: '8 Go de RAM' },
    { tag: 'qwen2.5vl:7b', gb: 6, title: 'Qwen2.5-VL 7B — analyse d\'images', desc: 'Lit les captures et photos. Inutile avec Qwen3.6 (qui voit déjà les images).', rec: (h) => h.ram < 32, need: '' },
    { tag: 'glm-5.3:cloud', gb: 0, title: 'GLM 5.3 (cloud) — niveau très élevé', desc: 'Tourne sur les serveurs d\'Ollama : demande un compte Ollama avec des crédits (payant). Ton code est envoyé chez Ollama.', rec: () => false, need: 'compte Ollama + crédits', cloud: true }
  ];

  // accès au pont (remplaçable dans les tests pour simuler un autre PC)
  let api = () => window.api;
  const pct = (p) => (p.total ? Math.round((p.completed / p.total) * 100) : 0);

  async function open({ first = false, missing = null } = {}) {
    let hw = { ram: 0, gpu: '', vram: 0, freeDisk: 0, drive: 'C:' };
    let st = null;
    let dk = null;
    try { [hw, st, dk] = await Promise.all([api().setup.hardware(), api().ollama.status(), api().setup.disks?.().catch(() => null)]); } catch (e) { toast(cleanErr(e), 'err'); }
    const installed = new Set((st?.models || []).map((m) => m.name));
    const ollamaOk = !!st?.online || st?.installed;

    const rows = CATALOG.map((m) => {
      const has = installed.has(m.tag);
      const box = el('input', { type: 'checkbox', checked: !has && m.rec(hw), disabled: has });
      const bar = el('div', { class: 'su-bar hidden' }, el('span'));
      const state = el('span', { class: 'su-state' }, has ? 'installé' : m.cloud ? 'cloud' : `${m.gb} Go`);
      const row = el('label', { class: `su-row${has ? ' done' : ''}` }, [
        box,
        el('div', { class: 'su-main' }, [
          el('div', { class: 'su-title' }, [el('b', {}, m.title), m.rec(hw) && !has ? el('span', { class: 'su-tag' }, 'recommandé pour ce PC') : null]),
          el('div', { class: 'su-desc' }, m.desc + (m.need ? ` · ${m.need}` : '')),
          bar
        ]),
        state
      ]);
      return { m, box, bar, state, row };
    });

    const total = el('div', { class: 'su-total' });
    const moeRows = [];

    // Choix des disques : modèles Ollama et gros modèles MoE (chacun le sien)
    const disks = dk?.disks || [];
    const freeOf = (d) => disks.find((x) => x.drive === d)?.freeGB ?? 0;
    const opt = (d, sel) => el('option', { value: d.drive, selected: d.drive === sel }, `${d.drive} — ${d.freeGB} Go libres`);
    const curOllama = dk?.ollama?.drive || hw.drive;
    const selOllama = el('select', { class: 'input sm' }, disks.map((d) => opt(d, curOllama)));
    const selMoe = el('select', { class: 'input sm' }, [el('option', { value: '', selected: !dk?.moe?.drive }, 'Automatique (le disque qui a le plus de place)'), ...disks.map((d) => opt(d, dk?.moe?.drive || ''))]);
    const moveNote = el('div', { class: 'su-desc' });
    const diskBox = disks.length ? el('div', { class: 'su-disks' }, [
      el('label', {}, [App.ic('hard-drive'), el('span', {}, 'Modèles Ollama'), selOllama]),
      el('label', {}, [App.ic('hard-drive'), el('span', {}, 'Gros modèles MoE'), selMoe]),
      moveNote
    ]) : null;
    const ollamaDrive = () => selOllama.value || curOllama;
    const moeDrive = () => selMoe.value || [...disks].sort((a, b) => b.freeGB - a.freeGB)[0]?.drive || '';
    const ollamaMoved = () => ollamaDrive() !== curOllama;
    const updateTotal = () => {
      const gb = rows.filter((r) => r.box.checked && !r.box.disabled).reduce((n, r) => n + r.m.gb, 0);
      const mgb = moeRows.filter((r) => r.box.checked && !r.box.disabled).reduce((n, r) => n + (r.m.sizeGB || 0), 0);
      const used = dk?.ollama?.usedGB || 0;
      moveNote.textContent = ollamaMoved() ? `Les ${used} Go de modèles Ollama déjà installés seront déplacés de ${curOllama} vers ${ollamaDrive()} (Ollama les retrouve ensuite tout seul).` : '';
      // place nécessaire par disque (Ollama et MoE peuvent être sur le même)
      const need = {};
      if (gb || ollamaMoved()) need[ollamaDrive()] = (need[ollamaDrive()] || 0) + gb + (ollamaMoved() ? used : 0);
      if (mgb) need[moeDrive()] = (need[moeDrive()] || 0) + mgb;
      const short = Object.entries(need).filter(([d, n]) => disks.length && n > freeOf(d) - 5).map(([d]) => d);
      const parts = [];
      if (gb) parts.push(`${gb.toFixed(1).replace('.0', '')} Go (Ollama, sur ${ollamaDrive()})`);
      if (mgb) parts.push(`${Math.round(mgb)} Go de modèles MoE (sur ${moeDrive()})`);
      total.textContent = (parts.length ? `À télécharger : ${parts.join(' + ')}` : 'Rien à télécharger.') + (short.length ? ` — pas assez de place sur ${short.join(', ')} !` : '');
      total.classList.toggle('warn', short.length > 0);
    };
    selOllama.addEventListener('change', updateTotal);
    selMoe.addEventListener('change', updateTotal);
    rows.forEach((r) => r.box.addEventListener('change', updateTotal));
    updateTotal();

    // Gros modèles MoE : catalogue calculé pour CE PC (carte, VRAM, RAM) — chargé en arrière-plan
    const moeList = el('div', { class: 'su-list' }, el('div', { class: 'su-desc' }, 'Analyse de ton PC et des modèles disponibles…'));
    const fitTag = { ok: null, limite: 'RAM juste : un peu lent', trop: 'trop gros pour ce PC' };
    api().moe?.catalog().then((c) => {
      moeList.replaceChildren(...c.models.map((m) => {
        const p = m.plan || {};
        const off = m.installed || !!m.error || p.fit === 'trop';
        const box = el('input', { type: 'checkbox', disabled: off });
        const bar = el('div', { class: 'su-bar hidden' }, el('span'));
        const state = el('span', { class: 'su-state' }, m.installed ? 'installé' : m.error ? 'indisponible' : `${m.sizeGB} Go`);
        const how = m.error ? m.error : p.ngl
          ? `${m.quant} · carte ${p.onGpuGB} Go + RAM ${p.inRamGB} Go · contexte ${Math.round(p.ctx / 1024)}k · ≈ ${p.tokS} tok/s`
          : `${m.quant} · tout en RAM (${p.inRamGB} Go, calcul CPU) · ≈ ${p.tokS} tok/s`;
        const row = el('label', { class: `su-row${m.installed ? ' done' : ''}` }, [
          box,
          el('div', { class: 'su-main' }, [
            el('div', { class: 'su-title' }, [el('b', {}, `${m.title}`), el('span', { class: 'su-desc' }, ` ${m.params} · ${m.active} actifs`),
              m.recommended && !m.installed ? el('span', { class: 'su-tag' }, 'recommandé pour ce PC') : null,
              fitTag[p.fit] && !m.installed ? el('span', { class: 'su-tag warn' }, fitTag[p.fit]) : null]),
            el('div', { class: 'su-desc' }, `${m.desc} · ${how}`),
            bar
          ]),
          state
        ]);
        box.addEventListener('change', updateTotal);
        moeRows.push({ m, box, bar, state, row });
        return row;
      }));
      const g = c.hw;
      moeList.prepend(el('div', { class: 'su-desc' }, `Ton PC : ${g.gpu ? `${g.gpu} (${g.vramGB} Go de VRAM)` : 'pas de carte graphique utilisable (calcul CPU)'} · ${g.ramGB} Go de RAM · ${g.cores} cœurs. La répartition carte / RAM est recalculée à chaque chargement.`));
    }).catch((e) => moeList.replaceChildren(el('div', { class: 'su-desc' }, `Catalogue MoE indisponible : ${cleanErr(e)}`)));

    const body = el('div', { class: 'su' }, [
      el('p', { class: 'su-intro' }, missing && !first
        ? `Les modèles recommandés pour ton PC ne sont pas encore installés (${missing.map((m) => m.tag).join(', ')}). Ils sont plus puissants que les anciens : ils sont déjà cochés, il suffit de cliquer « Installer la sélection ».`
        : first
        ? 'Bienvenue ! L\'application a besoin d\'au moins un modèle d\'IA (il tourne sur ton PC, gratuitement). Coche ceux à installer : les recommandations sont adaptées à ta machine.'
        : 'Coche les modèles à installer. Les recommandations sont adaptées à ta machine. En mode « Auto », l\'application utilise toute seule le meilleur modèle installé.'),
      el('div', { class: 'su-hw' }, [
        el('span', {}, [App.ic('cpu'), `${hw.ram} Go de RAM`]),
        el('span', {}, [App.ic('activity'), hw.gpu ? `${hw.gpu}${hw.vram ? ` (${hw.vram} Go)` : ''}` : 'Carte graphique non détectée']),
        el('span', {}, [App.ic('hard-drive'), `${hw.freeDisk || '?'} Go libres sur ${hw.drive}`]),
        el('span', { class: ollamaOk ? 'ok' : 'warn' }, [App.ic(ollamaOk ? 'check' : 'download'), ollamaOk ? 'Ollama installé' : 'Ollama sera installé']
        )
      ]),
      diskBox,
      el('div', { class: 'su-list' }, rows.map((r) => r.row)),
      el('div', { class: 'su-sec' }, [el('b', {}, 'Gros modèles MoE'), el('span', { class: 'su-desc' }, 'Bien plus gros que ta carte graphique : la partie « réflexion » (attention, routeur) reste sur la carte, les experts vont en RAM. Tout est réglé automatiquement selon ton PC.')]),
      moeList,
      total
    ]);

    const choice = await App.modal.open({
      title: first ? 'Installation des modèles d\'IA' : 'Modèles d\'IA',
      icon: 'download',
      kind: 'wide',
      body,
      buttons: [{ label: first ? 'Plus tard' : 'Fermer', class: 'ghost', value: 'later' }, { label: 'Installer la sélection', class: 'primary', value: 'go', icon: 'download' }]
    });
    localStorage.setItem('setupSeen', CATALOG_VERSION);
    if (choice !== 'go') return;
    const todo = rows.filter((r) => r.box.checked && !r.box.disabled);
    const moeTodo = moeRows.filter((r) => r.box.checked && !r.box.disabled).map((r) => r.m);
    const disksChange = {
      ollama: disks.length && ollamaMoved() ? ollamaDrive() : '',
      moe: disks.length && (selMoe.value || '') !== (dk?.moe?.drive || '') ? { drive: selMoe.value || '' } : null
    };
    if (!todo.length && !moeTodo.length && ollamaOk && !disksChange.ollama && !disksChange.moe) return;
    install(todo.map((r) => r.m), !ollamaOk, moeTodo, disksChange);
  }

  /** Installation en arrière-plan (l'utilisateur peut continuer à utiliser l'app). */
  async function install(models, needOllama, moeModels = [], disksChange = {}) {
    const panel = el('div', { class: 'su-float' }, [el('b', {}, 'Installation des modèles'), el('div', { class: 'su-lines' })]);
    document.body.append(panel);
    const lines = panel.querySelector('.su-lines');
    const line = (name) => {
      const bar = el('div', { class: 'su-bar' }, el('span'));
      const txt = el('span', { class: 'su-l-t' }, 'en attente');
      lines.append(el('div', { class: 'su-l' }, [el('span', { class: 'su-l-n' }, name), bar, txt]));
      return { bar, txt };
    };
    try {
      if (needOllama) {
        const l = line('Ollama');
        l.txt.textContent = 'installation…';
        await window.api.ollama.install();
        await window.api.ollama.start();
        l.bar.firstChild.style.width = '100%';
        l.txt.textContent = 'installé';
      }
      // disques choisis : d'abord le dossier MoE (simple réglage), puis Ollama (arrêt, déplacement des modèles, relance)
      if (disksChange.moe) {
        try { await window.api.setup.setModelsDir('moe', disksChange.moe.drive); } catch (e) { toast(`Disque MoE : ${cleanErr(e)}`, 'err', 8000); }
      }
      if (disksChange.ollama) {
        const l = line(`Modèles Ollama → ${disksChange.ollama}`);
        l.txt.textContent = 'déplacement des modèles déjà installés… (Ollama est arrêté pendant ce temps)';
        try {
          const r = await window.api.setup.setModelsDir('ollama', disksChange.ollama);
          l.bar.firstChild.style.width = '100%';
          l.txt.textContent = r?.movedGB ? `${r.movedGB} Go déplacés · Ollama utilise maintenant ${disksChange.ollama}` : `Ollama utilise maintenant ${disksChange.ollama}`;
        } catch (e) {
          l.txt.textContent = `échec : ${cleanErr(e)}`; l.txt.classList.add('err');
          models = []; // sinon ils iraient sur l'ancien disque
        }
      }
      const ui = new Map(models.map((m) => [m.tag, line(m.tag)]));
      const off = window.api.ollama.onPull((p) => {
        const u = ui.get(p.name);
        if (!u) return;
        const v = pct(p);
        if (p.total) { u.bar.firstChild.style.width = `${v}%`; u.txt.textContent = `${v} % · ${(p.completed / 1e9).toFixed(1)} / ${(p.total / 1e9).toFixed(1)} Go`; }
        else u.txt.textContent = p.status || '…';
      });
      for (const m of models) {
        const u = ui.get(m.tag);
        try {
          await window.api.ollama.pull(m.tag);
          u.bar.firstChild.style.width = '100%';
          u.txt.textContent = 'prêt';
        } catch (e) { u.txt.textContent = `échec : ${cleanErr(e)}`; u.txt.classList.add('err'); }
      }
      off?.();
      // gros modèles MoE : moteur llama.cpp adapté à la carte + fichiers GGUF (reprise auto si coupure)
      if (moeModels.length) {
        const mui = new Map(moeModels.map((m) => [m.id, line(m.title)]));
        const offM = window.api.moe.onProgress((p) => {
          const u = mui.get(p.id);
          if (!u) return;
          const v = pct(p);
          if (p.total) { u.bar.firstChild.style.width = `${v}%`; u.txt.textContent = `${p.status || ''} · ${v} % · ${(p.completed / 1e9).toFixed(1)} / ${(p.total / 1e9).toFixed(1)} Go`; }
          else u.txt.textContent = p.status || '…';
        });
        for (const m of moeModels) {
          const u = mui.get(m.id);
          try {
            const r = await window.api.moe.install(m.id);
            u.bar.firstChild.style.width = '100%';
            u.txt.textContent = r?.plan ? `prêt · carte ${r.plan.onGpuGB} Go + RAM ${r.plan.inRamGB} Go` : 'prêt';
          } catch (e) { u.txt.textContent = `échec : ${cleanErr(e)}`; u.txt.classList.add('err'); }
        }
        offM?.();
      }
      toast('Modèles installés : le mode « Auto » utilise le meilleur automatiquement.', 'ok', 6000);
      App.state.ollama = await window.api.ollama.status();
      App.status.renderModelSelect?.();
    } catch (e) {
      toast(`Installation : ${cleanErr(e)}`, 'err', 8000);
    } finally {
      setTimeout(() => panel.remove(), 8000);
    }
  }

  /**
   * Au démarrage : si le modèle RECOMMANDÉ pour ce PC n'est pas installé (premier lancement, ou ancienne
   * installation avec deepseek-coder…), l'assistant s'ouvre tout seul avec les bons modèles déjà cochés.
   * Il ne revient pas après « Plus tard » tant que le catalogue ne change pas.
   */
  const CATALOG_VERSION = '2';
  async function maybeFirstRun() {
    if (localStorage.getItem('setupSeen') === CATALOG_VERSION) return;
    let hw = { ram: 0 };
    let installed = new Set();
    try {
      const [h, st] = await Promise.all([api().setup.hardware(), api().ollama.status()]);
      hw = h;
      installed = new Set((st.models || []).map((m) => m.name));
    } catch { /* Ollama absent : on ouvre l'assistant */ }
    const missing = CATALOG.filter((m) => !m.cloud && m.rec(hw) && !installed.has(m.tag));
    if (!missing.length) { localStorage.setItem('setupSeen', CATALOG_VERSION); return; }
    open({ first: !installed.size, missing });
  }

  return { open, maybeFirstRun, CATALOG, _simulate: (fake) => { api = () => fake; } };
})();
