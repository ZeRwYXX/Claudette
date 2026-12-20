/* setup.js — Assistant d'installation des modèles : s'ouvre au premier lancement après l'installation
 * (et à la demande, en cliquant l'état d'Ollama en bas à gauche). Détecte le PC, recommande les modèles
 * adaptés, l'utilisateur coche ce qu'il veut, puis Ollama et les modèles s'installent avec la progression. */
App.setup = (() => {
  const { el, toast, cleanErr, $ } = App.util;

  // catalogue : tag, taille (Go), usage, conditions de recommandation
  const CATALOG = [
    { tag: 'qwen3.6:35b-a3b-coding', gb: 22, title: 'Qwen3.6 35B — the most powerful', desc: 'Code, agent, websites, assistants. Sees images by itself. Fast despite its size.', rec: (h) => h.ram >= 32, need: '32 GB of RAM recommended' },
    { tag: 'qwen3:14b', gb: 9.3, title: 'Qwen3 14B — balanced', desc: 'Good level for a more modest PC.', rec: (h) => h.ram >= 16 && h.ram < 32, need: '16 GB of RAM' },
    { tag: 'qwen3:8b', gb: 5.2, title: 'Qwen3 8B — light', desc: 'For small setups (simpler answers).', rec: (h) => h.ram < 16, need: '8 Go de RAM' },
    { tag: 'qwen2.5vl:7b', gb: 6, title: 'Qwen2.5-VL 7B — image analysis', desc: 'Reads screenshots and photos. Not needed with Qwen3.6 (which already sees images).', rec: (h) => h.ram < 32, need: '' },
    { tag: 'glm-5.3:cloud', gb: 0, title: 'GLM 5.3 (cloud) — very high level', desc: 'Runs on Ollama\'s servers: needs an Ollama account with credits (paid). Your code is sent to Ollama.', rec: () => false, need: 'Ollama account + credits', cloud: true }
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
      const state = el('span', { class: 'su-state' }, has ? 'installed' : m.cloud ? 'cloud' : `${m.gb} Go`);
      const row = el('label', { class: `su-row${has ? ' done' : ''}` }, [
        box,
        el('div', { class: 'su-main' }, [
          el('div', { class: 'su-title' }, [el('b', {}, m.title), m.rec(hw) && !has ? el('span', { class: 'su-tag' }, 'recommended for this PC') : null]),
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
    const opt = (d, sel) => el('option', { value: d.drive, selected: d.drive === sel }, `${d.drive} — ${d.freeGB} GB free`);
    const curOllama = dk?.ollama?.drive || hw.drive;
    const selOllama = el('select', { class: 'input sm' }, disks.map((d) => opt(d, curOllama)));
    const selMoe = el('select', { class: 'input sm' }, [el('option', { value: '', selected: !dk?.moe?.drive }, 'Automatic (the drive with the most space)'), ...disks.map((d) => opt(d, dk?.moe?.drive || ''))]);
    const moveNote = el('div', { class: 'su-desc' });
    const diskBox = disks.length ? el('div', { class: 'su-disks' }, [
      el('label', {}, [App.ic('hard-drive'), el('span', {}, 'Ollama models'), selOllama]),
      el('label', {}, [App.ic('hard-drive'), el('span', {}, 'Large MoE models'), selMoe]),
      moveNote
    ]) : null;
    const ollamaDrive = () => selOllama.value || curOllama;
    const moeDrive = () => selMoe.value || [...disks].sort((a, b) => b.freeGB - a.freeGB)[0]?.drive || '';
    const ollamaMoved = () => ollamaDrive() !== curOllama;
    const updateTotal = () => {
      const gb = rows.filter((r) => r.box.checked && !r.box.disabled).reduce((n, r) => n + r.m.gb, 0);
      const mgb = moeRows.filter((r) => r.box.checked && !r.box.disabled).reduce((n, r) => n + (r.m.sizeGB || 0), 0);
      const used = dk?.ollama?.usedGB || 0;
      moveNote.textContent = ollamaMoved() ? `The ${used} GB of Ollama models already installed will be moved from ${curOllama} to ${ollamaDrive()} (Ollama finds them again by itself).` : '';
      // place nécessaire par disque (Ollama et MoE peuvent être sur le même)
      const need = {};
      if (gb || ollamaMoved()) need[ollamaDrive()] = (need[ollamaDrive()] || 0) + gb + (ollamaMoved() ? used : 0);
      if (mgb) need[moeDrive()] = (need[moeDrive()] || 0) + mgb;
      const short = Object.entries(need).filter(([d, n]) => disks.length && n > freeOf(d) - 5).map(([d]) => d);
      const parts = [];
      if (gb) parts.push(`${gb.toFixed(1).replace('.0', '')} GB (Ollama, on ${ollamaDrive()})`);
      if (mgb) parts.push(`${Math.round(mgb)} GB of MoE models (on ${moeDrive()})`);
      total.textContent = (parts.length ? `To download: ${parts.join(' + ')}` : 'Nothing to download.') + (short.length ? ` — not enough space on ${short.join(', ')}!` : '');
      total.classList.toggle('warn', short.length > 0);
    };
    selOllama.addEventListener('change', updateTotal);
    selMoe.addEventListener('change', updateTotal);
    rows.forEach((r) => r.box.addEventListener('change', updateTotal));
    updateTotal();

    // Gros modèles MoE : catalogue calculé pour CE PC (carte, VRAM, RAM) — chargé en arrière-plan
    const moeList = el('div', { class: 'su-list' }, el('div', { class: 'su-desc' }, 'Analysing your PC and the available models…'));
    const fitTag = { ok: null, limite: 'Tight on RAM: a bit slow', trop: 'too big for this PC' };
    api().moe?.catalog().then((c) => {
      moeList.replaceChildren(...c.models.map((m) => {
        const p = m.plan || {};
        const off = m.installed || !!m.error || p.fit === 'trop';
        const box = el('input', { type: 'checkbox', disabled: off });
        const bar = el('div', { class: 'su-bar hidden' }, el('span'));
        const state = el('span', { class: 'su-state' }, m.installed ? 'installed' : m.error ? 'unavailable' : `${m.sizeGB} Go`);
        const how = m.error ? m.error : p.ngl
          ? `${m.quant} · carte ${p.onGpuGB} Go + RAM ${p.inRamGB} Go · contexte ${Math.round(p.ctx / 1024)}k · ≈ ${p.tokS} tok/s`
          : `${m.quant} · all in RAM (${p.inRamGB} GB, CPU compute) · ≈ ${p.tokS} tok/s`;
        const row = el('label', { class: `su-row${m.installed ? ' done' : ''}` }, [
          box,
          el('div', { class: 'su-main' }, [
            el('div', { class: 'su-title' }, [el('b', {}, `${m.title}`), el('span', { class: 'su-desc' }, ` ${m.params} · ${m.active} active`),
              m.recommended && !m.installed ? el('span', { class: 'su-tag' }, 'recommended for this PC') : null,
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
      moeList.prepend(el('div', { class: 'su-desc' }, `Your PC: ${g.gpu ? `${g.gpu} (${g.vramGB} GB of VRAM)` : 'no usable graphics card (CPU compute)'} · ${g.ramGB} GB of RAM · ${g.cores} cores. The GPU / RAM split is recalculated at every load.`));
    }).catch((e) => moeList.replaceChildren(el('div', { class: 'su-desc' }, `MoE catalogue unavailable: ${cleanErr(e)}`)));

    const body = el('div', { class: 'su' }, [
      el('p', { class: 'su-intro' }, missing && !first
        ? `The models recommended for your PC aren't installed yet (${missing.map((m) => m.tag).join(', ')}). They're more powerful than the old ones: they're already ticked, just click “Install selection”.`
        : first
        ? 'Welcome! The app needs at least one AI model (it runs on your PC, for free). Tick the ones to install: the recommendations are tailored to your machine.'
        : 'Tick the models to install. The recommendations are tailored to your machine. In “Auto” mode, the app picks the best installed model by itself.'),
      el('div', { class: 'su-hw' }, [
        el('span', {}, [App.ic('cpu'), `${hw.ram} Go de RAM`]),
        el('span', {}, [App.ic('activity'), hw.gpu ? `${hw.gpu}${hw.vram ? ` (${hw.vram} Go)` : ''}` : 'No graphics card detected']),
        el('span', {}, [App.ic('hard-drive'), `${hw.freeDisk || '?'} GB free on ${hw.drive}`]),
        el('span', { class: ollamaOk ? 'ok' : 'warn' }, [App.ic(ollamaOk ? 'check' : 'download'), ollamaOk ? 'Ollama installed' : 'Ollama will be installed']
        )
      ]),
      diskBox,
      el('div', { class: 'su-list' }, rows.map((r) => r.row)),
      el('div', { class: 'su-sec' }, [el('b', {}, 'Large MoE models'), el('span', { class: 'su-desc' }, 'Much bigger than your graphics card: the “thinking” part (attention, router) stays on the card, the experts go to RAM. Everything is tuned automatically for your PC.')]),
      moeList,
      total
    ]);

    const choice = await App.modal.open({
      title: first ? 'Installing AI models' : 'AI models',
      icon: 'download',
      kind: 'wide',
      body,
      buttons: [{ label: first ? 'Later' : 'Close', class: 'ghost', value: 'later' }, { label: 'Install selection', class: 'primary', value: 'go', icon: 'download' }]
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
    const panel = el('div', { class: 'su-float' }, [el('b', {}, 'Installing models'), el('div', { class: 'su-lines' })]);
    document.body.append(panel);
    const lines = panel.querySelector('.su-lines');
    const line = (name) => {
      const bar = el('div', { class: 'su-bar' }, el('span'));
      const txt = el('span', { class: 'su-l-t' }, 'waiting');
      lines.append(el('div', { class: 'su-l' }, [el('span', { class: 'su-l-n' }, name), bar, txt]));
      return { bar, txt };
    };
    try {
      if (needOllama) {
        const l = line('Ollama');
        l.txt.textContent = 'installing…';
        await window.api.ollama.install();
        await window.api.ollama.start();
        l.bar.firstChild.style.width = '100%';
        l.txt.textContent = 'installed';
      }
      // disques choisis : d'abord le dossier MoE (simple réglage), puis Ollama (arrêt, déplacement des modèles, relance)
      if (disksChange.moe) {
        try { await window.api.setup.setModelsDir('moe', disksChange.moe.drive); } catch (e) { toast(`MoE disk: ${cleanErr(e)}`, 'err', 8000); }
      }
      if (disksChange.ollama) {
        const l = line(`Ollama models → ${disksChange.ollama}`);
        l.txt.textContent = 'moving the models already installed… (Ollama is stopped meanwhile)';
        try {
          const r = await window.api.setup.setModelsDir('ollama', disksChange.ollama);
          l.bar.firstChild.style.width = '100%';
          l.txt.textContent = r?.movedGB ? `${r.movedGB} GB moved · Ollama now uses ${disksChange.ollama}` : `Ollama now uses ${disksChange.ollama}`;
        } catch (e) {
          l.txt.textContent = `failed: ${cleanErr(e)}`; l.txt.classList.add('err');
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
          u.txt.textContent = 'ready';
        } catch (e) { u.txt.textContent = `failed: ${cleanErr(e)}`; u.txt.classList.add('err'); }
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
            u.txt.textContent = r?.plan ? `ready · GPU ${r.plan.onGpuGB} GB + RAM ${r.plan.inRamGB} GB` : 'ready';
          } catch (e) { u.txt.textContent = `failed: ${cleanErr(e)}`; u.txt.classList.add('err'); }
        }
        offM?.();
      }
      toast('Models installed: “Auto” mode uses the best one automatically.', 'ok', 6000);
      App.state.ollama = await window.api.ollama.status();
      App.status.renderModelSelect?.();
    } catch (e) {
      toast(`Installation: ${cleanErr(e)}`, 'err', 8000);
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
