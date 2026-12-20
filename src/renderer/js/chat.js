/* chat.js — Conversation + agent : plan d'étapes, actions groupées, confirmations,
 * sous-sessions, sauvegardes / restauration, fonctions FiveM. */
App.chat = (() => {
  const { $, $$, el, uid, toast, copy, throttleRaf, ib, cleanErr, fmtBytes } = App.util;
  let session = null;
  // Générations en cours : PLUSIEURS chats peuvent tourner en parallèle (une par session).
  // run = { id, msg, node, render, t0, chars, timer, subs: Map, owner }
  const runs = new Map();     // id de session -> run
  const byChat = new Map();   // id de requête -> run
  const runOf = (s = session) => (s ? runs.get(s.id) : null);
  let attachments = [];
  const suggested = new Set(); // suggestions de modèle déjà affichées

  const SUGGESTIONS = {
    '': [
      ['file-code', 'Create a resource', 'Create a garage resource suited to my framework (menus, notifications, callbacks, target), with fxmanifest, config.lua, client, server and SQL, then add it to server.cfg.'],
      ['shield-check', 'Security audit', 'Analyse the server-side network events of my zox_ resources and flag those that don\'t validate source, distance, permission or amount. Fix the most serious ones.'],
      ['image', 'Server icon', 'Check the load_server_icon line in my server.cfg and that the image is 96x96.'],
      ['alert', 'Fix an error', 'Here\'s an error from my FXServer console, find the cause in the files and fix it:\n\n']
    ],
    scripts: [
      ['file-code', 'New resource', 'Create a car wash resource: interaction zone, configurable price, payment validated server-side, notification to the player.'],
      ['pencil', 'Edit a script', 'In zox_ambulance, add a /heal command for on-duty EMS that heals the nearest player (distance checked server-side).']
    ],
    props: [
      ['blocks', 'Props from SketchUp', 'Create a props from the file Downloads/Untitled.skp, name: zox_furniture_test.'],
      ['image', 'Props from OBJ / FBX / STL', 'Turn this model into a FiveM props (I\'m attaching it with the +).']
    ],
    mapping: [
      ['compass', 'Open a building', 'I want to open a building\'s door to create an interior. Tell me which files to extract with CodeWalker.'],
      ['layers', 'Interior behind a door', 'Create a walk-in interior (no teleport) behind the opening I\'ll give you.']
    ],
    vehicules: [
      ['download', 'Import a vehicle', 'Import the vehicle from my Downloads folder (I\'m attaching it with the +).'],
      ['shield', 'Remove the brands', 'Import this vehicle and remove the real brands (logos, names): I\'m attaching it with the +.']
    ],
    '3d': [
      ['blocks', 'Text → 3D', 'Model in 3D a club armchair in aged brown leather with wooden legs.'],
      ['image', 'Image → 3D', 'Turn the main object of this image into a 3D model (I\'m attaching it with the +).']
    ],
    shell: [
      ['layers', '4-car garage', 'Create a 4-car garage shell (14 x 12 m), in-game entrance at 215.8, -810.1, 30.7, heading 160.'],
      ['layers', 'Laboratory', 'Create a 14 x 10 m lab shell with a partition in the middle and a door, entrance at 1391.5, 3605.2, 38.9, heading 200.']
    ]
  };
  const PLACEHOLDER = {
    '': 'Ask for a change, a script, a fix… the agent works directly on your files',
    scripts: 'FiveM scripts: describe the resource to create or the ZOX / ESX script to change',
    props: 'Props: attach a 3D model with the + (.skp, .obj, .fbx, .stl, .glb…) or give its path',
    mapping: 'Mapping: which building to open (address, coordinates, ymap / IPL) and where to put the entrance?',
    shell: 'Shell: type (garage, house, apartment, lab…), size and in-game entrance point (x, y, z, heading)',
    vehicules: 'Vehicles: attach the archive (.zip, .rar, dlc.rpf, .yft) with the + or drop it here: the app converts and installs it',
    '3d': 'AI 3D: describe an object, or attach an image with the +: the AI models the main object in 3D (textured .glb)'
  };

  const TOOL_ICON = {
    generate_image: 'image', generate_texture: 'image', edit_image: 'pencil', remove_background: 'image', check_files: 'check-circle', atelier: 'blocks',
    read_file: 'file-text', list_dir: 'folder', search_files: 'search', read_docs: 'book', edit_file: 'pencil',
    calculate: 'calculator', remember: 'brain', fivem_vehicle_analyze: 'search', fivem_vehicle_import: 'download',
    write_file: 'file-code', copy_file: 'copy', resize_image: 'image', set_server_icon: 'image', run_powershell: 'terminal', analyze_image: 'eye',
    web_search: 'globe', fetch_url: 'globe', erreur: 'alert', update_plan: 'list-checks', delegate: 'git-branch', preview: 'eye', create_web_project: 'globe',
    open_path: 'folder', download_file: 'download', extract_archive: 'folder', start_program: 'terminal', check_url: 'globe', page_screenshot: 'eye', fivem_create_resource: 'file-code', fivem_create_prop: 'blocks', fivem_check_prop: 'activity',
    screen_list: 'laptop', screen_look: 'eye', screen_find: 'search', screen_click: 'mouse-pointer', mouse_click: 'mouse-pointer',
    mouse_move: 'mouse-pointer', mouse_drag: 'mouse-pointer', mouse_scroll: 'mouse-pointer', key_type: 'terminal', key_press: 'terminal', fivem_create_shell: 'layers', fivem_open_building: 'compass'
  };

  // ---------- Sessions ----------
  const blank = (extra = {}) => {
    // chaque conversation appartient à un espace : « code » (agent) ou « chat » (assistant)
    const space = extra.space || (extra.parentId ? 'code' : App.state.space || 'code');
    const assistant = space === 'chat' ? (extra.assistant || App.state.assistant || 'normal') : null;
    return { id: uid(), title: 'New session', createdAt: Date.now(), updatedAt: Date.now(), mode: App.state.mode, messages: [], results: [], ...extra, space, assistant };
  };

  // changer de chat n'arrête plus la génération : elle continue en arrière-plan
  function newSession(extra = {}) {
    session = blank(extra && extra.type ? {} : extra); // (appel direct depuis un clic : l'événement n'est pas une option)
    if (session.assistant) { App.state.assistant = session.assistant; localStorage.setItem('assistant', session.assistant); }
    App.assist?.applyComposer(session);
    renderAll();
    updateBusy();
    renderQueue();
    App.sidebar.renderSessions();
    App.panel.renderResults(session.results);
    App.panel.resetContext();
    App.atelier?.show(session);
    App.ui.showTab('chat');
    $('#input').focus();
  }

  async function load(id) {
    try {
      // session en cours de génération : on reprend l'objet vivant (la copie disque est en retard)
      const live = runs.get(id);
      session = live ? live.owner : await window.api.sessions.get(id);
      session.results ||= [];
      // une conversation de l'autre espace : on bascule l'interface avec elle
      if ((session.space || 'code') !== (App.state.space || 'code')) App.assist?.setSpace(session.space || 'code', { silent: true });
      App.assist?.applyComposer(session);
      // mode FiveM de la session (Shell, Scripts…) : celui enregistré, sinon celui de son dernier message
      if (!session.assistant) {
        const fm = session.fivem ?? [...session.messages].reverse().find((m) => m.role === 'user' && m.fivem !== undefined)?.fivem ?? '';
        setFivem(fm || '', { fromSession: true });
      }
      renderAll();
      updateBusy();
      renderQueue();
      App.ui.showTab('chat');
      App.sidebar.renderSessions();
      App.panel.renderResults(session.results);
      App.atelier?.show(session);
      if (session.context) App.panel.setContext(session.context.used, session.context.size, session.context.max);
      else App.panel.resetContext();
    } catch (e) { toast(`Unreadable session: ${cleanErr(e)}`, 'err'); }
  }

  async function persist(s = session) {
    if (!s.messages.length) return;
    await window.api.sessions.save(s);
    App.sidebar.renderSessions();
  }

  async function rename(title) {
    session.title = title.slice(0, 80) || session.title;
    $('#chatTitle').textContent = session.title;
    await persist();
  }

  // ---------- Nettoyage du texte (balises d'outils masquées) ----------
  const BARE_RE = new RegExp('(```[\\w-]*\\s*\\n?\\s*)?\\b(' + Object.keys(TOOL_ICON).filter((n) => n.includes('_')).join('|') + ')\\b\\s*[:(]?\\s*\\{');
  function cleanText(raw, final = false) {
    let t = String(raw || '')
      .replace(/<\s*[|｜][^<>]{0,40}?[|｜]\s*>/g, '')   // jetons internes du modèle (<|tool_calls_end|>…)
      .replace(/```[\w-]*\s*(?=<tool>)/gi, '')
      .replace(/<tool>[\s\S]*?<\/tool>\s*(```)?/gi, '')
      .replace(/```tool\s*\n[\s\S]*?```/gi, '')
      // format natif Qwen3-Coder / Hermes : jamais affiché
      .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, '')
      .replace(/<function=[\s\S]*?<\/function>/gi, '');
    const open = t.search(/<tool>|```tool|<tool_call>|<function=/i);
    if (open !== -1) t = t.slice(0, open);
    // appel d'outil « nu » en cours d'écriture (write_file {…}, éventuellement dans un bloc ```) : jamais affiché
    const bare = t.search(BARE_RE);
    if (bare !== -1) t = t.slice(0, bare);
    t = t.replace(/<(t(o(o(l)?)?)?)?$/i, '').replace(/<\/?tool_result[\s\S]*$/i, '');
    // fausse liste d'actions imitée par le modèle (anciennes conversations) : jamais affichée
    t = t.replace(/\[?(Actions effectuées|Actions (taken|done|performed))\s*:[^\]\n]*\]?/gi, '').replace(/\((Note de l'application|Note from the app)[^)]*\)/gi, '');
    // bloc ```json d'appel d'outil ({"name": …, "args": …} / {"path": …} / {"files": …}) : jamais affiché
    t = t.replace(/```(?:json)?[ \t]*\n\s*\{[\s\S]*?\}\s*(```|$)/gi, (b) => (/"(name|tool|args|arguments|path|files|url|command|source)"\s*:/.test(b) ? '' : b));
    if (final && ((t.match(/```/g) || []).length % 2) === 1) {
      // fence orpheline seulement (un bloc complet ```…``` reste intact)
      if (/```[\w-]*\s*$/.test(t)) t = t.replace(/```[\w-]*\s*$/, '');
      else t = t.replace(/^\s*```[\w-]*[ \t]*\n/, '');
    }
    return t;
  }

  /**
   * Comme Claude Code : le code est écrit dans les fichiers, pas dans le chat. Les blocs de code
   * (même en cours d'écriture) sont retirés de l'affichage, sauf si l'utilisateur a demandé à voir du code.
   * Les phrases d'annonce orphelines (« Voici les fichiers : », « 1. **index.html** ») partent avec.
   */
  const WANTS_CODE = /(montre|affiche|donne|colle|[ée]cris|envoie)[- ]?(moi)?\s.{0,25}\b(code|script|fichier)\b|exemple de code|dans le chat|en texte|\b(show|give|paste|write|send)( me)?\b.{0,25}\b(code|script|file)\b|code (example|sample)|in the chat|as text/i;
  const FILE_RE = /\b[\w-]+\.(html?|css|js|lua|json|sql|py|ts|md)\b/i;
  function stripCode(t, live) {
    // lignes « (suite de la tâche) », « (vérification) » : bruit interne, jamais affiché
    t = t.replace(/^[ \t]*\([^()\n]{2,60}\)[ \t]*$/gm, '').trim();
    if (live) {
      // en cours d'écriture : on coupe dès qu'un bloc de code commence (il ne sera jamais montré),
      // ainsi que l'annonce qui le précède (« Voici les fichiers… », « Fichier index.html »)
      const f = t.indexOf('```');
      if (f !== -1) {
        const paras = t.slice(0, f).split(/\n\s*\n/);
        while (paras.length && (/:\s*$/.test(paras[paras.length - 1].trim()) || paras[paras.length - 1].trim().length < 90 && FILE_RE.test(paras[paras.length - 1]) || /voici|ci-dessous|exemple de (fichier|code)|here (is|are)|below|example (file|code)/i.test(paras[paras.length - 1]))) paras.pop();
        return paras.join('\n\n').trim();
      }
    }
    if (!/```/.test(t)) return t;
    let lines = t.replace(/```[^\n]*\n[\s\S]*?(```|$)/g, '\n\u0000\n').split('\n');
    const announce = { test: (l) => /:\s*$/.test(l) || (l.trim().length < 90 && FILE_RE.test(l) && !/[.!?]\s*$/.test(l.trim())) };
    // lignes d'annonce (« Voici les fichiers : », « 1. **index.html** ») collées à un bloc retiré, en cascade
    for (let changed = true; changed;) {
      changed = false;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i] === '\u0000' || !lines[i].trim() || !announce.test(lines[i])) continue;
        let j = i + 1;
        while (j < lines.length && !lines[j].trim()) j++;
        if (j >= lines.length || lines[j] === '\u0000') { lines[i] = '\u0000'; changed = true; }
      }
    }
    return lines.filter((l) => l !== '\u0000').join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  function userAskedCode(m) {
    const i = session.messages.indexOf(m);
    for (let j = (i < 0 ? session.messages.length : i) - 1; j >= 0; j--) {
      if (session.messages[j].role === 'user') return WANTS_CODE.test(String(session.messages[j].content || '').split('\n\n### ')[0]);
    }
    return false;
  }

  function textOf(m) {
    if (!m.parts) return m.content || '';
    return m.parts.filter((p) => p.type === 'text').map((p) => cleanText(p.raw)).join('\n\n').trim();
  }

  // ---------- Rendu ----------
  function renderAll() {
    const box = $('#messages');
    const asName = session.assistant && App.assist ? App.assist.get(session.assistant)?.name : '';
    $('#chatTitle').textContent = session.parentId ? `${session.title} (sub-session)` : asName && session.title === 'New session' ? asName : session.title;
    if (!session.messages.length) return box.replaceChildren(session.assistant && App.assist ? App.assist.welcome(session) : welcome());
    const run = runOf();
    const thread = el('div', { class: 'thread' }, [
      session.parentId ? el('button', { class: 'back-parent', onclick: () => load(session.parentId) }, [App.ic('arrow-left'), 'Back to the main session']) : null,
      ...session.messages.map((m) => {
        if (run && m === run.msg) {
          // réponse encore en génération : nœud vivant rattaché au run
          run.node = el('div', { class: 'msg assistant' });
          fillAssistant(run.node, m, true);
          return run.node;
        }
        return messageNode(m);
      })
    ]);
    box.replaceChildren(thread);
    box.scrollTop = box.scrollHeight;
  }

  function thread() {
    let t = $('#messages .thread');
    if (!t) { t = el('div', { class: 'thread' }); $('#messages').replaceChildren(t); }
    return t;
  }

  function welcome() {
    const fm = App.state.fivem || '';
    const titles = { '': 'What shall we build today?', scripts: 'FiveM · Scripts', props: 'FiveM · Props', mapping: 'FiveM · Mapping', shell: 'FiveM · Shell', vehicules: 'FiveM · Vehicles', '3d': 'AI 3D modelling' };
    const sub = {
      '': 'The agent reads, searches and edits your files and runs commands itself, under the safeguard\'s control. It knows your base\'s documentation.',
      scripts: 'Complete ZOX / ESX resources: fxmanifest, config, client, secured server, SQL, added to server.cfg.',
      props: 'A 3D model (.skp, .obj, .fbx, .stl, .glb, .ply, .dae, .blend) becomes a streamed FiveM props, with collision, in zox_props.',
      mapping: 'Opens a GTA building (entrance rectangles cut into the model and the collisions) then creates its interior.',
      shell: 'Custom interior placed under the map (garage, house, apartment, lab…), reached by teleport from the entrance point.',
      vehicules: 'Add-on, single-player DLC (dlc.rpf) or replace: the app reads the archive, converts it to a FiveM add-on (sounds and tuning parts included), offers to remove the real brands, then installs it in zox_vehicules.',
      '3d': 'Text → 3D or image → 3D, locally on your graphics card (Hunyuan3D-2, or TripoSR): detailed shape + painted texture, a .glb file ready for Blender or a FiveM props.'
    };
    return el('div', { class: 'welcome' }, [
      el('div', { class: 'mark' }),
      el('h1', {}, titles[fm]),
      el('p', {}, sub[fm]),
      el('div', { class: 'suggestions' }, (SUGGESTIONS[fm] || SUGGESTIONS['']).map(([icon, t, p]) => el('button', {
        onclick: () => { $('#input').value = p; autoGrow(); $('#input').focus(); }
      }, [App.ic(icon), el('div', {}, [el('b', {}, t), p.length > 95 ? p.slice(0, 95) + '…' : p])])))
    ]);
  }

  function messageNode(m) {
    if (m.role === 'user') {
      return el('div', { class: 'msg user' }, [
        m.fivem ? el('div', { class: 'msg-tag' }, [App.ic('gamepad'), `FiveM · ${m.fivem}`]) : null,
        m.thumbs?.length ? el('div', { class: 'msg-thumbs' }, m.thumbs.map((t) => el('img', { src: t, alt: '', onclick: () => App.modal.alert({ title: 'Attached image', icon: 'image', body: el('img', { src: t, class: 'shot' }) }) }))) : null,
        el('div', { class: 'bubble' }, m.display ?? m.content),
        m.attachments?.length ? el('div', { class: 'att-list' }, m.attachments.map((a) => el('span', { class: 'att' }, [App.ic('paperclip'), a]))) : null,
        el('div', { class: 'msg-actions' }, [
          ib('copy', 'Copy', () => copy(m.display ?? m.content)),
          ib('pencil', 'Edit again', () => { $('#input').value = m.display ?? m.content; autoGrow(); $('#input').focus(); })
        ])
      ]);
    }
    const node = el('div', { class: 'msg assistant' });
    fillAssistant(node, m, false);
    return node;
  }

  function toolsSummary(calls) {
    const count = (names) => calls.filter((c) => names.includes(c.name)).length;
    const parts = [];
    const add = (n, one, many) => { if (n) parts.push(n === 1 ? one : many.replace('#', n)); };
    add(count(['read_file']), 'read 1 file', 'read # files');
    add(count(['list_dir']), 'listed 1 folder', 'listed # folders');
    add(count(['search_files']), 'searched the code', 'searched # times');
    add(count(['read_docs']), 'checked the docs', 'checked the docs # times');
    add(count(['edit_file', 'write_file']), 'edited 1 file', 'edited # files');
    add(count(['copy_file']), 'copied 1 file', 'copied # files');
    add(count(['resize_image']), 'processed 1 image', 'processed # images');
    add(count(['set_server_icon']), 'changed the server icon', 'changed the icon # times');
    add(count(['run_powershell']), 'ran 1 command', 'ran # commands');
    add(count(['web_search', 'fetch_url']), 'browsed the web', 'browsed the web # times');
    add(count(['fivem_create_resource']), 'created 1 resource', 'created # resources');
    add(count(['fivem_create_prop']), 'created 1 props', 'created # props');
    add(count(['open_path']), 'opened 1 folder', 'opened # items');
    add(count(['download_file']), 'downloaded 1 file', 'downloaded # files');
    add(count(['extract_archive']), 'extracted 1 archive', 'extracted # archives');
    add(count(['start_program']), 'started 1 program', 'started # programs');
    add(count(['check_url']), 'checked 1 address', 'checked # addresses');
    add(count(['page_screenshot']), 'captured 1 page', 'captured # pages');
    add(count(['fivem_check_prop']), 'diagnosed 1 props', 'diagnosed # props');
    add(count(['fivem_create_shell']), 'created 1 shell', 'created # shells');
    add(count(['fivem_open_building']), 'opened 1 building', 'opened # buildings');
    add(count(['delegate']), 'started 1 sub-session', 'started # sub-sessions');
    add(count(['create_web_project']), 'created 1 web page', 'created # web pages');
    add(count(['analyze_image']), 'analysed 1 image', 'analysed # images');
    add(count(['screen_look', 'screen_list']), 'looked at the screen', 'looked at the screen # times');
    add(count(['screen_find']), 'searched the screen', 'searched the screen # times');
    add(count(['screen_click', 'mouse_click', 'mouse_move', 'mouse_drag', 'mouse_scroll']), 'used the mouse', 'used the mouse # times');
    add(count(['key_type', 'key_press']), 'used the keyboard', 'used the keyboard # times');
    add(count(['preview']), 'opened the preview', 'opened the preview # times');
    add(count(['calculate']), 'calculated', 'calculated # times');
    add(count(['fivem_vehicle_analyze']), 'analysed 1 vehicle', 'analysed # vehicles');
    add(count(['fivem_vehicle_import']), 'imported 1 vehicle', 'imported # vehicles');
    add(count(['remember']), 'updated your notes', 'updated your notes # times');
    add(count(['generate_image']), 'generated 1 image', 'generated # images');
    add(count(['generate_texture']), 'generated 1 texture', 'generated # textures');
    add(count(['edit_image']), 'retouched 1 image', 'retouched # images');
    add(count(['remove_background']), 'cut out 1 image', 'cut out # images');
    add(count(['check_files']), 'checked the code', 'checked the code # times');
    add(count(['atelier']), 'drew in the Atelier', 'drew # times in the Atelier');
    const failed = calls.filter((c) => c.ok === false).length;
    let s = parts.join(', ') || 'actions';
    s = s.charAt(0).toUpperCase() + s.slice(1);
    if (failed) s += `, ${failed} failed`;
    return s;
  }

  /** « +12 −3 » : lignes ajoutées / supprimées par les écritures de ce groupe d'actions */
  function linesBadge(calls) {
    let add = 0;
    let del = 0;
    for (const c of calls) if (c.lines) { add += c.lines.add || 0; del += c.lines.del || 0; }
    if (!add && !del) return [];
    return [el('span', { class: 'ln-add' }, `+${add}`), el('span', { class: 'ln-del' }, `−${del}`)];
  }

  function toolsNode(part, live) {
    const running = part.calls.some((c) => c.ok === undefined);
    const wrap = el('div', { class: `tools${part.open ? ' open' : ''}` });
    const head = el('button', { class: 'tools-head', onclick: () => { part.open = !part.open; wrap.classList.toggle('open', part.open); } }, [
      running && live ? el('span', { class: 'run-dot' }) : null,
      el('span', {}, toolsSummary(part.calls)),
      ...linesBadge(part.calls),
      App.ic('chevron-right', 'chev')
    ]);
    const list = el('div', { class: 'tools-list' }, part.calls.map((c) => {
      const row = el('div', { class: `tool${c.open ? ' open' : ''}` });
      const st = c.ok === undefined ? (live ? el('span', { class: 'spin' }) : el('span', { class: 'st' }, 'interrupted'))
        : el('span', { class: `st ${c.ok ? 'ok' : 'err'}` }, c.summary || (c.ok ? 'ok' : 'failed'));
      row.append(
        el('div', { class: 'tool-row', onclick: () => { c.open = !c.open; row.classList.toggle('open', c.open); } }, [
          App.ic(TOOL_ICON[c.name] || 'zap'), el('span', { class: 'lbl' }, c.label || c.name), el('span', { class: 'tgt', title: c.target }, c.target || ''), st
        ]),
        el('pre', { class: 'tool-out' }, c.output || c.summary || '')
      );
      return row;
    }));
    wrap.append(head, list);
    // aperçus produits par les outils (rendu d'un props…) : toujours visibles
    const imgs = part.calls.filter((c) => c.image);
    if (imgs.length) wrap.append(el('div', { class: 'tool-images' }, imgs.map((c) => el('figure', {}, [
      el('img', { src: c.image, alt: '', onclick: () => App.modal.alert({ title: c.target || 'Preview', icon: 'image', body: el('img', { src: c.image, class: 'shot' }) }) }),
      el('figcaption', {}, `Preview · ${c.target || c.label}`)
    ]))));
    return wrap;
  }

  function visionNode(p, live) {
    return el('div', {}, p.items.map((it) => el('details', { class: 'vision', open: live && it.status === 'run' }, [
      el('summary', {}, [
        it.status === 'run' && live ? el('span', { class: 'spin' }) : App.ic(it.status === 'err' ? 'alert' : 'eye'),
        `${it.status === 'run' ? 'Image analysis' : it.status === 'err' ? 'Analysis failed' : 'What the AI sees in the image'} « ${it.name} »`
      ]),
      it.text ? el('div', { class: 'think-body' }, it.text) : null
    ])));
  }

  function planNode(p, live) {
    return el('div', { class: 'plan-card' }, p.items.map((it) => el('div', { class: `plan-item ${it.status}` }, [
      it.status === 'completed' ? el('span', { class: 'pdot done' }, App.ic('check'))
        : it.status === 'in_progress' ? el('span', { class: 'pdot run' }, [el('i'), el('i'), el('i')])
          : el('span', { class: 'pdot todo' }),
      el('span', {}, it.content)
    ])));
  }

  function subNode(p) {
    const state = p.status === 'run' ? el('span', { class: 'spin' }) : App.ic(p.status === 'ok' ? 'check-circle' : 'alert', p.status === 'ok' ? 'ok' : 'err');
    return el('div', { class: 'sub-card' }, [
      App.ic('git-branch'),
      el('div', { class: 'sub-main' }, [el('b', {}, p.title), el('span', {}, p.status === 'run' ? (p.stage || 'Working…') : (p.summary || '').slice(0, 140))]),
      state,
      p.childId ? el('button', { class: 'btn sm ghost', onclick: () => load(p.childId) }, [App.ic('external-link'), el('span', {}, 'Open')]) : null
    ]);
  }

  function confirmNode(p) {
    // question posée par l'application (ex. retirer les vraies marques ?) : deux réponses claires, pas d'« autoriser »
    if (p.kind === 'question') {
      const card = el('div', { class: `confirm-card question${p.decided != null ? ' done' : ''}` });
      const label = (v) => (typeof v === 'string' ? `${p.yes} : ${v}` : v ? p.yes : p.no);
      const head = el('span', {}, p.decided == null ? p.title : `${p.title} — ${label(p.decided)}`);
      // question avec réponse à écrire (ex. nouveau nom de spawn) : champ prérempli avec la proposition
      const field = p.input != null && p.decided == null ? el('input', { class: 'input cc-input', value: p.input, spellcheck: 'false' }) : null;
      const decide = (v) => {
        if (p.decided != null) return;
        if (v && field) v = field.value.trim() || p.input;
        p.decided = v;
        window.api.agent.reply(p.id, v);
        card.classList.add('done');
        head.textContent = `${p.title} — ${label(v)}`;
        field?.remove();
      };
      field?.addEventListener('keydown', (e) => { if (e.key === 'Enter') decide(true); });
      card.append(
        el('div', { class: 'cc-title' }, [App.ic('info'), head]),
        p.body ? el('div', { class: 'cc-q' }, p.body) : null,
        field,
        el('div', { class: 'cc-actions' }, [
          el('button', { class: 'btn sm ghost', onclick: () => decide(false) }, el('span', {}, p.no || 'Non')),
          el('button', { class: 'btn sm primary', onclick: () => decide(true) }, [App.ic('check'), el('span', {}, p.yes || 'Yes')])
        ])
      );
      return card;
    }
    const danger = p.level === 'critical';
    const decided = p.decided !== undefined && p.decided !== null;
    const card = el('div', { class: `confirm-card${danger ? ' danger' : ''}${decided ? ' done' : ''}` });
    const body = [];
    if (p.diff) {
      body.push(diffView(p.diff.old, p.diff.new, p.diff.file || p.title));
    } else if (p.body) body.push(el('pre', {}, p.body));
    if (p.reasons?.length) body.push(el('ul', {}, p.reasons.map((r) => el('li', {}, r))));
    if (p.level !== 'critical' || p.tool !== 'run_powershell') body.push(el('div', { class: 'cc-note' }, [App.ic('history'), 'Automatic backup before editing: one-click restore.']));
    const title = `${p.sub ? `[${p.sub}] ` : ''}${p.title}`;
    const decide = (v, always) => {
      if (p.decided !== undefined && p.decided !== null) return;
      p.decided = v;
      if (always) {
        App.state.permission = 'auto';
        window.api.settings.set({ agent: { permission: 'auto' } });
        App.status.renderPermission();
      }
      window.api.agent.reply(p.id, v);
      card.classList.add('done', 'collapsed');
      card.querySelector('.cc-title span').textContent = `${v ? 'Allowed' : 'Denied'} — ${title}`;
    };
    // action déjà décidée : une ligne compacte (« Écrire main.lua +42 −0 ») qu'on déplie au clic, comme dans Claude Code
    const lines = (t) => (t ? String(t).split('\n').length : 0);
    const dv = body.find((b) => b.classList?.contains('diff'));
    const stats = dv ? [Number(dv.dataset.add), Number(dv.dataset.del)] : p.diff ? [lines(p.diff.new), lines(p.diff.old)] : p.body && p.tool !== 'run_powershell' ? [lines(p.body), 0] : null;
    const titleRow = el('div', { class: 'cc-title', onclick: () => { if (card.classList.contains('done')) card.classList.toggle('collapsed'); } }, [
      App.ic(danger ? 'alert' : p.decided === false ? 'x' : p.decided === true ? 'check' : 'shield'),
      el('span', { class: 'cc-name' }, p.decided === true ? title : p.decided === false ? `Denied — ${title}` : `Warning: ${title}`),
      stats ? el('span', { class: 'cc-stats' }, [el('i', { class: 'add' }, `+${stats[0]}`), el('i', { class: 'del' }, `−${stats[1]}`)]) : null,
      el('span', { class: 'cc-chev' }, App.ic('chevron-down'))
    ]);
    if (decided) card.classList.add('collapsed');
    card.append(
      titleRow,
      ...body,
      el('div', { class: 'cc-actions' }, [
        el('button', { class: 'btn sm ghost', onclick: () => decide(false) }, [App.ic('x'), el('span', {}, 'Deny')]),
        danger ? null : el('button', { class: 'btn sm', onclick: () => decide(true, true) }, el('span', {}, 'Always allow')),
        el('button', { class: 'btn sm primary', onclick: () => decide(true) }, [App.ic('check'), el('span', {}, 'Allow')])
      ])
    );
    return card;
  }

  /** Diff unifié (lignes communes / retirées / ajoutées) avec numéros de ligne, comme dans Claude Code. */
  function diffView(oldText, newText, file) {
    const a = String(oldText ?? '').split('\n');
    const b = String(newText ?? '').split('\n');
    if (a.length === 1 && a[0] === '') a.length = 0;
    // plus longue sous-suite commune (fichiers d'une modification : quelques centaines de lignes au plus)
    const n = a.length, m = b.length;
    const ops = [];
    if (n * m <= 400000) {
      const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
      for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
      let i = 0, j = 0;
      while (i < n && j < m) {
        if (a[i] === b[j]) { ops.push(['=', a[i], i + 1, j + 1]); i++; j++; }
        else if (L[i + 1][j] >= L[i][j + 1]) { ops.push(['-', a[i], i + 1, null]); i++; }
        else { ops.push(['+', b[j], null, j + 1]); j++; }
      }
      while (i < n) { ops.push(['-', a[i], i + 1, null]); i++; }
      while (j < m) { ops.push(['+', b[j], null, j + 1]); j++; }
    } else {
      a.forEach((l, i) => ops.push(['-', l, i + 1, null]));
      b.forEach((l, j) => ops.push(['+', l, null, j + 1]));
    }
    // on ne garde que 3 lignes de contexte autour des changements
    const keep = ops.map((o, k) => o[0] !== '=' || ops.slice(Math.max(0, k - 3), k + 4).some((x) => x[0] !== '='));
    const rows = [];
    let skipped = 0;
    const flush = () => { if (skipped) { rows.push(el('div', { class: 'dl gap' }, [el('span', { class: 'n' }), el('span', { class: 'n' }), el('span', { class: 's' }, '⋯'), el('span', { class: 'c' }, `${skipped} unchanged line${skipped > 1 ? 's' : ''}`)])); skipped = 0; } };
    ops.forEach((o, k) => {
      if (!keep[k]) { skipped++; return; }
      flush();
      const cls = o[0] === '+' ? 'add' : o[0] === '-' ? 'del' : '';
      rows.push(el('div', { class: `dl ${cls}` }, [el('span', { class: 'n' }, o[2] ?? ''), el('span', { class: 'n' }, o[3] ?? ''), el('span', { class: 's' }, o[0] === '=' ? ' ' : o[0]), el('span', { class: 'c' }, o[1] || ' ')]));
    });
    flush();
    const add = ops.filter((o) => o[0] === '+').length, del = ops.filter((o) => o[0] === '-').length;
    const name = String(file || '').replace(/^(Modifier|Écrire|Créer|Edit|Write|Create)\s+/i, '');
    return el('div', { class: 'diff', 'data-add': add, 'data-del': del }, [
      el('div', { class: 'diff-head' }, [App.ic('file-code'), el('span', { class: 'f' }, name || 'modification'), el('span', { class: 'add' }, `+${add}`), el('span', { class: 'del' }, `−${del}`)]),
      el('div', { class: 'diff-body' }, rows)
    ]);
  }

  /** Mode Plan → exécution : permission choisie, puis l'agent réalise le plan qu'il vient de présenter. */
  async function runPlan(m, permission) {
    m.planRun = true;
    App.state.permission = permission;
    await window.api.settings.set({ agent: { permission } });
    App.status.renderPermission();
    updateHint();
    const steps = (m.parts || []).filter((p) => p.type === 'plan').pop()?.items || [];
    send([
      'Now carry out the plan above: actually edit the files (edit_file / write_file), step by step, updating update_plan as you go.',
      steps.length ? `Approved steps:\n${steps.map((s, i) => `${i + 1}. ${s.content}`).join('\n')}` : '',
      'No diagram and no Atelier: the expected result is the edited files. Check them with check_files at the end.'
    ].filter(Boolean).join('\n\n'));
  }

  function restoreNode(m) {
    const n = (m.changed || []).length;
    const list = el('ul', { class: 'restore-files hidden' }, (m.changed || []).map((f) => el('li', { title: f }, f)));
    return el('div', { class: `restore-bar${m.restored ? ' done' : ''}` }, [
      App.ic(m.restored ? 'history' : 'shield-check'),
      el('span', {}, m.restored ? `Changes undone (${n} file(s) restored)` : `${n} file(s) changed · backup kept`),
      el('div', { class: 'spacer' }),
      el('button', { class: 'btn sm ghost', onclick: () => list.classList.toggle('hidden') }, el('span', {}, 'View')),
      m.restored ? null : el('button', { class: 'btn sm', onclick: () => restore(m) }, [App.ic('history'), el('span', {}, 'Restore')]),
      list
    ]);
  }

  async function restore(m) {
    const ok = await App.modal.confirm({
      title: 'Restore the state from before this answer?', icon: 'history',
      body: el('div', {}, [el('p', {}, 'These files will go back to their original version (files created by the agent will be deleted):'), el('pre', {}, (m.changed || []).join('\n'))]),
      ok: 'Restore', okClass: 'primary'
    });
    if (!ok) return;
    try {
      const r = await window.api.checkpoints.restore(m.checkpoint);
      m.restored = true;
      toast(`${r.files.length} file(s) restored`, 'ok');
      renderAll();
      await persist();
    } catch (e) { toast(cleanErr(e), 'err', 7000); }
  }

  /**
   * Rendu d'une réponse. INCRÉMENTAL : chaque bloc a une clé (son contenu) ; un bloc inchangé garde son
   * élément DOM (pas de clignotement, pas d'animation rejouée, état ouvert / fermé conservé) ;
   * seul ce qui change (le texte en cours d'écriture, une étape cochée…) est reconstruit.
   */
  function fillAssistant(node, m, live) {
    const out = [];
    const add = (key, make) => out.push([key, make]);
    if (m.web && (m.web.sources.length || m.web.queries.length)) {
      add(`web:${m.web.sources.length}:${m.web.queries.join('|')}`, () => el('details', { class: 'websrc' }, [
        el('summary', {}, [App.ic('globe'), `${m.web.sources.length} web source(s)${m.web.queries.length ? ' — ' + m.web.queries.join(', ') : ''}`]),
        el('ol', {}, m.web.sources.map((s) => el('li', {}, el('a', { href: s.url, target: '_blank', title: s.url }, s.title || s.url))))
      ]));
    }
    if (m.draft) add(`draft:${m.draft.length}`, () => el('details', { class: 'draft' }, [el('summary', {}, [App.ic('compass'), `Pre-analysis (${m.draftModel || 'light model'})`]), el('div', { class: 'think-body' }, m.draft)]));

    const parts = m.parts || [{ type: 'text', raw: m.content || '' }];
    // mode « chat seul » sans aucune action : le code est la réponse, on le garde
    // le code s'affiche toujours (comme Claude Code) ; les longs blocs sont repliés par markdown.js
    const showCode = true;
    const seenText = new Set(); // phrase d'étape répétée à l'identique entre deux outils : affichée une seule fois
    for (const [i, p] of parts.entries()) {
      if (p.type === 'text') {
        const key = cleanText(p.raw).trim();
        if (key && key.length < 400 && i < parts.length - 1) { if (seenText.has(key)) continue; seenText.add(key); }
        const split = App.md.splitThink(cleanText(p.raw));
        const thinking = split.thinking;
        let answer = showCode ? split.answer.replace(/^[ \t]*\([^()\n]{2,60}\)[ \t]*$/gm, '').trim() : stripCode(split.answer, live);
        // assistant « réponse à copier » (traduction) : toujours dans un bloc copiable, même si le modèle l'oublie
        const asg = session?.assistant && App.assist ? App.assist.get(session.assistant) : null;
        // formules LaTeX simples écrites malgré la consigne ($8\,\Omega$) → texte lisible (8 Ω)
        if (asg) answer = answer.replace(/\$([^$\n]{1,80}?)\$/g, (m0, x) => (/\\|Ω/.test(x) || /^[\d\s.,+\-*/=()^×≈]+$/.test(x) ? x.replace(/\\Omega/g, 'Ω').replace(/\\(,|;|:|!|quad)/g, ' ').replace(/\\times/g, '×').replace(/\\cdot/g, '·').replace(/\\approx/g, '≈').replace(/\\(?:text|mathrm)\{([^}]*)\}/g, '$1').replace(/\\frac\{([^}]*)\}\{([^}]*)\}/g, '($1)/($2)').replace(/\\[a-zA-Z]+/g, '').replace(/[{}]/g, '') : m0));
        if (asg?.format === 'block' && !live && answer.trim() && !/```/.test(answer)) answer = '```text\n' + answer.trim() + '\n```';
        const allThinking = i === 0 ? [m.thinking, thinking].filter(Boolean).join('\n') : thinking;
        if (allThinking.trim()) add(`think:${i}:${allThinking.length}`, () => el('details', { class: 'think' }, [el('summary', {}, [App.ic('sparkle'), 'Model reasoning']), el('div', { class: 'think-body' }, allThinking.trim())]));
        if (answer.trim()) {
          add(`md:${i}:${live ? 1 : 0}:${answer}`, () => {
            const md = el('div', { class: 'md', html: App.md.render(answer) });
            App.md.enhance(md, { streaming: live, expanded: !!session?.assistant });
            return md;
          });
        }
      } else if (p.type === 'tools') {
        const sig = p.calls.map((c) => [c.name, c.ok, c.summary, c.lines?.add, c.lines?.del, !!c.image].join(',')).join(';');
        add(`tools:${i}:${live && p.calls.some((c) => c.ok === undefined) ? 1 : 0}:${sig}`, () => toolsNode(p, live));
      } else if (p.type === 'confirm') add(`confirm:${i}:${p.decided}`, () => confirmNode(p));
      else if (p.type === 'plan') continue; // la liste d'étapes est épinglée sous la réponse (voir plus bas)
      else if (p.type === 'vision') add(`vision:${i}:${live ? 1 : 0}:${p.items.map((x) => x.status + (x.text || '').length).join(',')}`, () => visionNode(p, live));
      else if (p.type === 'sub') add(`sub:${i}:${p.status}:${p.stage || ''}:${p.summary || ''}`, () => subNode(p));
      else if (p.type === 'steer') add(`steer:${i}:${p.pending ? 1 : 0}`, () => el('div', { class: `steer-note${p.pending ? ' pending' : ''}` }, [
        App.ic(p.pending ? 'hourglass' : 'check'),
        el('span', { class: 'sn-l' }, p.pending ? 'Hint sent' : 'Hint taken into account'),
        el('span', { class: 'sn-t' }, p.text)
      ]));
    }
    // liste d'étapes épinglée sous la réponse, mise à jour en direct (comme Claude Code)
    const planPart = parts.find((p) => p.type === 'plan');
    if (planPart) add(`plan:${live ? 1 : 0}:${planPart.items.map((x) => x.status + x.content).join('|')}`, () => planNode(planPart, live));
    if (m.error) add(`err:${m.error}`, () => el('div', { class: 'error' }, [App.ic('alert'), el('span', {}, m.error)]));
    if (!live && m.checkpoint && (m.changed || []).length) add(`restore:${m.restored ? 1 : 0}`, () => restoreNode(m));
    // mode Plan : le plan est prêt → un clic le fait exécuter (comme « Approuver le plan » de Claude Code)
    if (!live && m.permission === 'plan' && !m.error && session && !session.assistant && session.messages[session.messages.length - 1] === m) {
      add(`planrun:${m.planRun ? 1 : 0}`, () => el('div', { class: 'plan-run' }, m.planRun
        ? [App.ic('check'), el('span', {}, 'Plan started')]
        : [
            App.ic('list-checks'), el('span', {}, 'Plan ready. Nothing has been changed yet.'),
            el('div', { class: 'spacer' }),
            el('button', { class: 'btn sm ghost', onclick: () => { $('#input').value = 'Change the plan: '; $('#input').focus(); } }, 'Change the plan'),
            el('button', { class: 'btn sm', onclick: () => runPlan(m, 'ask') }, [App.ic('shield'), el('span', {}, 'Run with approvals')]),
            el('button', { class: 'btn sm primary', onclick: () => runPlan(m, 'auto') }, [App.ic('play'), el('span', {}, 'Run this plan')])
          ]));
    }
    if (live) {
      const run = runs.get(session?.id);
      const paused = !!(run && run.msg === m && run.paused);
      add(`live:${paused ? 1 : 0}`, () => el('div', { class: `live-row${paused ? ' paused' : ''}` }, [
        el('span', { class: 'dots' }, [el('span'), el('span'), el('span')]), el('span', { class: 'lr-t' }),
        run && run.msg === m && !session?.assistant ? el('button', { class: 'btn sm ghost lr-pause', title: paused ? 'Resume work' : 'Pause (after the current action)', onclick: () => togglePause(run) }, [App.ic(paused ? 'play' : 'hourglass'), el('span', {}, paused ? 'Resume' : 'Pause')]) : null
      ]));
    } else {
      // travail interrompu (app fermée, arrêt, plantage) : on peut le faire reprendre là où il en était
      if ((m.interrupted || m.running) && !runs.has(session?.id) && m === session?.messages[session.messages.length - 1]) {
        add('resume', () => el('div', { class: 'resume-bar' }, [
          App.ic('history'),
          el('span', {}, 'Work stopped before the end.'),
          el('button', { class: 'btn sm primary', onclick: () => resumeWork(m) }, [App.ic('play'), el('span', {}, 'Pick up where it left off')])
        ]));
      }
      const meta = [];
      if (m.model) meta.push(m.modelAuto ? `auto · ${m.model}` : m.model);
      if (m.stats) meta.push(`${m.stats.evalTokens} tokens`, `${(m.stats.totalMs / 1000).toFixed(1)} s`);
      add(`meta:${meta.join('|')}`, () => el('div', { class: 'msg-meta' }, [
        el('span', {}, meta.join(' · ')),
        el('div', { class: 'msg-actions', style: 'margin:0' }, [ib('copy', 'Copy the answer', () => copy(textOf(m)))])
      ]));
    }

    // réconciliation : on réutilise les éléments dont la clé n'a pas changé
    const old = new Map();
    for (const c of node.children) if (c.__k !== undefined) old.set(c.__k, c);
    const kids = out.map(([k, make]) => {
      const e = old.get(k) || make();
      old.delete(k);
      e.__k = k;
      return e;
    });
    // 1) on retire d'abord les blocs périmés (sinon les blocs suivants seraient DÉPLACÉS → animations relancées)
    const keep = new Set(kids);
    for (const c of [...node.children]) if (!keep.has(c)) c.remove();
    // 2) puis on insère les nouveaux à leur place ; les blocs inchangés ne bougent pas
    kids.forEach((k, i) => { if (node.children[i] !== k) node.insertBefore(k, node.children[i] || null); });
    node.classList.toggle('live', !!live);

    if (live) {
      const r = [...runs.values()].find((x) => x.msg === m);
      const secs = Math.round((Date.now() - (r?.t0 || Date.now())) / 1000);
      const tok = Math.round((r?.chars || 0) / 4);
      const t = node.querySelector('.live-row .lr-t');
      if (t) t.textContent = `${secs >= 60 ? Math.floor(secs / 60) + ' min ' : ''}${secs % 60} s · ${tok >= 1000 ? (tok / 1000).toFixed(1) + 'k' : tok} tokens · ${m.stage || 'Thinking'}`;
    }
  }

  // ---------- Pièces jointes ----------
  function addAttachment(a) {
    if (attachments.some((x) => x.name === a.name)) return toast('Already attached.', 'warn');
    attachments.push(a);
    renderAttachments();
  }

  function renderAttachments() {
    $('#attachments').replaceChildren(...attachments.map((a, i) => el('span', { class: `att${a.thumb ? ' att-img' : ''}`, title: a.name }, [
      a.thumb ? el('img', { src: a.thumb, alt: '' }) : App.ic(a.icon || 'paperclip'),
      el('span', { class: 'att-name' }, a.name),
      el('button', { onclick: () => { attachments.splice(i, 1); renderAttachments(); } }, App.ic('x'))
    ])));
  }

  async function attachFromDisk() {
    try {
      const f = await window.api.files.pickAttach();
      if (f) attachFile(f);
    } catch (e) { toast(cleanErr(e), 'err', 6000); }
  }

  /** Colle une image (Ctrl+V) ou dépose des fichiers dans le composer. */
  async function attachBlob(file) {
    // .webp / .gif / .bmp / .avif : convertis en PNG (lisibles par le modèle vision et les miniatures)
    if (/^image\/(webp|gif|bmp|avif)$/i.test(file.type)) {
      const bmp = await createImageBitmap(file);
      const canvas = Object.assign(document.createElement('canvas'), { width: bmp.width, height: bmp.height });
      canvas.getContext('2d').drawImage(bmp, 0, 0);
      const png = await new Promise((r) => canvas.toBlob(r, 'image/png'));
      const f = await window.api.files.saveUpload((file.name || 'capture').replace(/\.\w+$/, '') + '.png', new Uint8Array(await png.arrayBuffer()));
      if (f) attachFile(f);
      return;
    }
    const p = window.api.files.pathForFile(file);
    const f = p ? await window.api.files.attachPath(p) : await window.api.files.saveUpload(file.name || 'capture.png', new Uint8Array(await file.arrayBuffer()));
    if (f) attachFile(f);
  }

  /** Pièce jointe image (composer du PC ou photo envoyée depuis le téléphone). */
  const imageAttachment = (f) => ({
    name: f.name, icon: 'image', thumb: f.thumb || null, image: { path: f.path, name: f.name },
    content: ['### Image attached by the user', `Path: ${f.path}`, `Format: ${String(f.ext || '').toUpperCase()}${f.width ? `, ${f.width}x${f.height} px` : ''}, ${fmtBytes(f.size)}`,
      '(Its content is described below by the vision model; the path can be used by your tools, e.g. resize_image or copy_file.)'].join('\n')
  });

  function attachFile(f) {
    try {
      if (f.kind === 'image') {
        addAttachment(imageAttachment(f));
      } else if (f.kind === 'model') {
        addAttachment({
          name: f.name, icon: 'blocks', model: { path: f.path, name: f.name },
          content: ['### 3D model provided by the user', `Path: ${f.path}`, `Format: ${f.ext.toUpperCase()}, ${fmtBytes(f.size)}`,
            '(Use this path as fivem_create_prop\'s “source”.)'].join('\n')
        });
        if (!App.state.fivem && /^(skp|obj|fbx|stl|glb|gltf|ply|dae|blend)$/i.test(f.ext)) setFivem('props');
      } else if (f.kind === 'vehicle' && App.state.fivem === 'props' && /^(zip|rar|7z)$/i.test(f.ext)) {
        // mode Props : une archive = un modèle 3D zippé, PAS un véhicule
        addAttachment({
          name: f.name, icon: 'blocks', model: { path: f.path, name: f.name },
          content: ['### PROPS archive provided by the user (this is NOT a vehicle)', `Path: ${f.path}`, `Format: ${f.ext.toUpperCase()}, ${fmtBytes(f.size)}`,
            '(Call fivem_create_prop {source: this path} directly: the tool extracts the archive and finds the 3D model. Do NOT use fivem_vehicle_analyze.)'].join('\n')
        });
      } else if (f.kind === 'vehicle') {
        addAttachment({
          name: f.name, icon: 'gamepad',
          content: ['### Archive / vehicle provided by the user', `Path: ${f.path}`, `Format: ${f.ext.toUpperCase()}, ${fmtBytes(f.size)}`,
            '(For a vehicle: fivem_vehicle_analyze {source: this path}, then fivem_vehicle_import.)'].join('\n')
        });
        if (!App.state.fivem && !session?.assistant) setFivem('vehicules');
      } else addAttachment({ name: f.name, icon: 'file-text', content: fileBlock(f) });
    } catch (e) { toast(cleanErr(e), 'err', 6000); }
  }

  const fileBlock = (f) => `### File: ${f.path}\n\`\`\`${f.lang === 'plaintext' ? '' : f.lang}\n${f.content}\n\`\`\``;

  // ---------- FiveM ----------
  function setFivem(mode, { fromSession = false } = {}) {
    App.state.fivem = mode || '';
    localStorage.setItem('fivemMode', App.state.fivem);
    // le mode appartient à la session : on le retrouve en revenant dessus
    if (!fromSession && session) session.fivem = App.state.fivem;
    // « 3D IA » est un mode à part (hors FiveM) : son propre bouton, la barre FiveM reste fermée
    const is3d = App.state.fivem === '3d';
    $('#btnFivem').classList.toggle('on', !!App.state.fivem && !is3d);
    $('#btn3d').classList.toggle('on', is3d);
    $('#fivemModes').classList.toggle('hidden', !App.state.fivem || is3d);
    $$('#fivemModes [data-fm]').forEach((b) => b.classList.toggle('active', b.dataset.fm === App.state.fivem));
    $('#input').placeholder = PLACEHOLDER[App.state.fivem];
    if (!session.messages.length) renderAll();
    updateHint();
  }

  // ---------- Envoi / streaming ----------
  function updateHint() {
    const perm = { chat: 'chat only', readonly: 'read only', plan: 'plan mode: nothing is changed', ask: 'action approval', auto: 'automatic actions' }[App.state.permission];
    $('#composerHint').textContent = perm || '';
  }

  function historyFor(skip, s = session) {
    // Les actions d'un tour passé sont rappelées dans le message SUIVANT de l'utilisateur (note de l'application),
    // jamais dans la réponse de l'assistant : sinon le modèle recopie « [Actions effectuées : …] » au lieu d'agir.
    let note = '';
    const out = [];
    for (const m of s.messages.filter((x) => x !== skip)) {
      if (m.role !== 'assistant') {
        out.push({ role: m.role, content: note && m.role === 'user' ? `${m.content}\n\n(Note from the app: on your previous turn, you actually ran: ${note})` : m.content });
        if (m.role === 'user') note = '';
        continue;
      }
      const content = App.md.splitThink(textOf(m)).answer.trim().replace(/\[(Actions effectuées|Actions (taken|done|performed))\s*:[^\]]*\]?/gi, '').trim();
      note = (m.actions || []).map((a) => `${a.name} ${a.target}${a.ok ? '' : ' (failed)'}`).join(' ; ');
      if (m.restored) note += `${note ? ' ; ' : ''}then the user undid these changes (files restored)`;
      out.push({ role: 'assistant', content: content || '(actions taken)' });
    }
    return out;
  }

  // ---------- File d'attente : messages envoyés pendant une génération ----------
  // chaque message en attente garde sa session (sid) : il part dans le bon chat
  const queue = [];
  function renderQueue() {
    const sid = session?.id;
    $('#queue').replaceChildren(...queue.map((q, i) => (q.sid !== sid ? null : el('div', { class: 'queued' }, [
      App.ic('history'),
      el('span', { class: 'q-label' }, 'Waiting'),
      el('span', { class: 'q-text', title: q.text }, q.text || q.attachments.map((a) => a.name).join(', ')),
      el('button', { title: 'Remove from the queue', onclick: () => { queue.splice(i, 1); renderQueue(); } }, App.ic('x'))
    ]))).filter(Boolean));
  }

  /** Envoie le prochain message en attente d'une session (même si l'utilisateur regarde un autre chat). */
  async function flushQueue(owner) {
    const i = queue.findIndex((q) => q.sid === owner.id);
    if (i === -1 || runs.has(owner.id)) return;
    const q = queue.splice(i, 1)[0];
    renderQueue();
    await send(q.text, { owner, attachments: q.attachments, fivem: q.fivem, queued: true });
  }

  /** Pause / reprise du travail de l'agent (l'action en cours se termine d'abord). */
  async function togglePause(run) {
    run.paused = !run.paused;
    try { await window.api.ollama.pause(run.id, run.paused); } catch { /* */ }
    run.msg.stage = run.paused ? 'Paused' : 'Resuming work';
    run.render();
  }

  /** Reprend un travail interrompu : l'agent repart de ce qui est déjà fait (sans tout refaire). */
  function resumeWork(m) {
    const owner = session;
    const done = [];
    for (const p of m.parts || []) if (p.type === 'tools') for (const c of p.calls) done.push(`${c.ok === false ? '✗' : c.ok ? '✓' : '…'} ${c.label || c.name} ${c.target || ''}`.trim());
    const plan = (m.parts || []).find((p) => p.type === 'plan');
    const lastUser = [...owner.messages].reverse().find((x) => x.role === 'user');
    m.interrupted = false;
    delete m.running;
    const text = [
      'RESUME: your previous work was interrupted before the end (app closed or stopped).',
      `Original request: “${(lastUser?.display || lastUser?.content || '').slice(0, 1500)}”`,
      done.length ? `Already done (don't redo it, only check the state of the files if needed):\n${done.slice(-40).join('\n')}` : 'Nothing had been done yet.',
      plan ? `Current plan: ${plan.items.map((x) => `${x.status === 'completed' ? '✓' : '○'} ${x.content}`).join(' ; ')}` : '',
      'Resume EXACTLY where you stopped and finish the request.'
    ].filter(Boolean).join('\n\n');
    send(text, { owner, displayText: 'Resume the interrupted work', fivem: lastUser?.fivem || owner.fivem || '' });
  }

  /**
   * Envoie un message dans une session (par défaut celle affichée). La génération appartient à SA session :
   * l'utilisateur peut changer de chat ou en ouvrir un autre, elle continue et s'affiche s'il revient.
   */
  async function send(textOverride, opts = {}) {
    const owner = opts.owner || session;
    const fromComposer = !opts.queued;
    const input = $('#input');
    let text = (textOverride ?? input.value).trim();
    const atts = opts.attachments || attachments;
    const fivem = owner.assistant ? '' : opts.fivem ?? (App.state.fivem || '');
    if (!text && !atts.length) return;
    const visible = () => session === owner;
    const clearComposer = () => {
      if (!fromComposer) return;
      input.value = '';
      autoGrow();
      attachments = [];
      renderAttachments();
    };
    if (runs.has(owner.id)) {
      // l'agent travaille : le message lui est transmis TOUT DE SUITE (lu avant sa prochaine action), comme une
      // précision en cours de route (« ajoute un sous-sol », « montre ton plan dans l'Atelier »…)
      const run = runs.get(owner.id);
      const note = [text, ...atts.map((a) => a.content)].filter(Boolean).join('\n\n');
      if (note && !owner.assistant) {
        let ok = false;
        try { ok = await window.api.ollama.steer(run.id, note); } catch { ok = false; }
        if (ok) {
          run.msg.parts.push({ type: 'steer', text: text || atts.map((a) => a.name).join(', '), pending: true });
          clearComposer();
          run.render();
          return;
        }
      }
      queue.push({ text, attachments: atts.slice(), sid: owner.id, fivem });
      clearComposer();
      renderQueue();
      toast('Message queued: it will be sent when this chat finishes generating', 'info', 2200);
      return;
    }

    let webQuery = '';
    const cmd = fromComposer && text.match(/^\/(web|browse|gh)\s+([\s\S]+)$/i);
    if (cmd) {
      const [, kind, arg] = cmd;
      if (!App.state.settings.web.enabled) return toast('Turn on web search first (Overview, Connectors).', 'warn');
      if (kind.toLowerCase() !== 'web') {
        input.value = '';
        autoGrow();
        return kind.toLowerCase() === 'gh' ? App.web.attachGithub(arg.trim()) : App.web.attachUrl(arg.trim());
      }
      webQuery = arg.split('\n')[0].trim();
      text = arg.trim();
    }

    const images = atts.filter((a) => a.image).map((a) => a.image);
    const models = atts.filter((a) => a.model).map((a) => a.model);
    const typed = text;
    // message vide + pièce jointe : on formule l'intention à la place de l'utilisateur
    // l'intention dépend du mode actif (Véhicules → import complet + marques + nom de spawn, etc.)
    const DEFAULT_ASK = {
      vehicules: 'Turn this vehicle into a FiveM-compatible vehicle for our server (add-on installed in zox_vehicules + server.cfg). Check for any visible real car brands (logos, names, badges, plates) and remove them. At the end, give me the spawn name for /car.',
      props: 'Turn this 3D model into a FiveM props for our server (zox_props, collision, server.cfg). Check there\'s no visible real brand. At the end, give me the props name to spawn it.',
      scripts: 'Install and adapt this resource for our server (following the base\'s framework): check the code, fix what\'s wrong, add it to server.cfg. At the end, tell me how to use it in game (commands, items, jobs).',
      mapping: 'Install this mapping on our server (stream + server.cfg) and check it. Remove any visible real brand. At the end, give me the coordinates to teleport there.',
      shell: 'Install this shell on our server and check it. At the end, give me its entrance point and how to get there.',
      '3d': images.length ? 'Model the main object of this image in 3D (textured .glb).' : 'Model this file in 3D (textured .glb).'
    };
    if (!text) text = DEFAULT_ASK[fivem]
      || (models.length ? (models.length > 1 ? 'Turn these 3D models into FiveM props.' : 'Turn this 3D model into a FiveM props.')
        : images.length ? 'Analyse this image.' : 'Analyse this file.');
    const content = [text, ...atts.map((a) => a.content)].filter(Boolean).join('\n\n');
    if (!owner.assistant) owner.fivem = fivem || '';
    const userMsg = {
      role: 'user', content, display: opts.displayText || text, ts: Date.now(), fivem: fivem || '',
      attachments: atts.filter((a) => !a.thumb).map((a) => a.name),
      thumbs: atts.filter((a) => a.thumb).map((a) => a.thumb)
    };
    if (!owner.messages.length) {
      owner.title = (typed || atts[0]?.name || 'Session').replace(/\s+/g, ' ').slice(0, 70);
      if (visible()) {
        $('#chatTitle').textContent = owner.title;
        $('#messages').replaceChildren();
      }
    }
    owner.mode = App.state.mode;
    owner.messages.push(userMsg);
    if (visible()) thread().append(messageNode(userMsg));
    clearComposer();

    // « running » reste enregistré tant que la réponse n'est pas finie : si l'app est fermée en plein travail,
    // la session propose de reprendre là où l'agent en était
    const msg = { role: 'assistant', parts: [], thinking: '', draft: '', model: '', mode: App.state.mode, ts: Date.now(), stage: 'Connecting to the model', running: true, permission: owner.assistant ? 'chat' : App.state.permission };
    owner.messages.push(msg);
    const box = $('#messages');
    const id = uid();
    const run = { id, msg, node: el('div', { class: 'msg assistant' }), t0: Date.now(), chars: 0, subs: new Map(), owner };
    if (visible()) thread().append(run.node);
    run.render = throttleRaf(() => {
      if (runs.get(owner.id) !== run || session !== owner) return;
      const stick = box.scrollTop + box.clientHeight >= box.scrollHeight - 120;
      fillAssistant(run.node, msg, true);
      if (stick) box.scrollTop = box.scrollHeight;
    }, 70);
    let tick = 0;
    run.timer = setInterval(() => {
      run.render();
      // sauvegarde régulière : rien n'est perdu si l'app se ferme en plein travail
      if (++tick % 15 === 0) window.api.sessions.save(owner).catch(() => {});
    }, 1000);
    runs.set(owner.id, run);
    byChat.set(id, run);
    updateBusy();
    run.render();
    if (visible()) box.scrollTop = box.scrollHeight;
    // enregistrée tout de suite : le chat apparaît dans la liste même si on en ouvre un autre
    persist(owner).catch(() => {});

    try { App.atelier?.begin(owner, userMsg.display || userMsg.content); } catch (e) { console.error('[atelier]', e?.stack || e); }
    let res;
    try {
      res = await window.api.ollama.chat({
        id, mode: App.state.mode, model: App.state.model || '', messages: historyFor(msg, owner),
        web: App.web.webMode(), webQuery, permission: owner.assistant ? 'chat' : App.state.permission, fivem: owner.assistant ? '' : fivem, images, models,
        assistant: owner.assistant || undefined, useProfile: $('#profileCheck') ? $('#profileCheck').checked : true,
        atelierTheme: owner.atelier?.theme?.name || ''
      });
    } catch (e) {
      res = { ok: false, error: cleanErr(e) };
    }

    clearInterval(run.timer);
    try { App.atelier?.end(owner); } catch { /* */ }
    msg.model = res.model || msg.model;
    msg.stage = '';
    msg.actions = res.actions || [];
    msg.changed = res.changed || [];
    msg.checkpoint = res.checkpoint || null;
    delete msg.running;
    if (res.ok) msg.stats = res.stats;
    else if (res.aborted) { msg.parts.push({ type: 'text', raw: '\n\n*Interrupted.*' }); if (msg.parts.some((p) => p.type === 'tools')) msg.interrupted = true; }
    else { msg.error = res.error; if (msg.parts.some((p) => p.type === 'tools')) msg.interrupted = true; }
    for (const p of msg.parts) if (p.type === 'steer') p.pending = false;
    for (const p of msg.parts) if (p.type === 'text') p.raw = cleanText(p.raw, true);
    msg.parts = msg.parts.filter((p) => p.type !== 'text' || p.raw.trim());
    for (const p of msg.parts) if (p.type === 'sub' && p.status === 'run') p.status = 'err';
    msg.content = textOf(msg);
    // tâche longue (plus de 30 s) ou terminée pendant qu'on regarde ailleurs : notification (téléphone / Windows)
    if (!res.aborted && (Date.now() - run.t0 > 30_000 || !visible())) {
      const ok = res.ok && !msg.error;
      window.api.remote?.notify?.({
        title: ok ? 'Claudette is done' : 'Claudette stopped',
        body: `${owner.title} — ${String(ok ? msg.content : msg.error || '').replace(/[#*`>_~|]/g, '').replace(/\s+/g, ' ').slice(0, 160)}`,
        url: `/#s=${owner.id}`, tag: `done-${owner.id}`
      });
    }
    runs.delete(owner.id);
    byChat.delete(id);
    updateBusy();
    for (const s of run.subs.values()) if (!s.saved) await finishSub(s, false);
    if (visible()) {
      fillAssistant(run.node, msg, false);
      box.scrollTop = box.scrollHeight;
    } else {
      toast(`Answer finished in “${owner.title}”`, 'info', 3000);
    }
    await persist(owner);
    if (msg.changed.length) App.panel.refreshTree?.();
    if (queue.some((q) => q.sid === owner.id)) setTimeout(() => flushQueue(owner), 400);
  }

  function lastTextPart(m) {
    const last = m.parts[m.parts.length - 1];
    if (last?.type === 'text') return last;
    const p = { type: 'text', raw: '' };
    m.parts.push(p);
    return p;
  }

  /** Applique un événement de l'agent à un message (principal ou sous-session). */
  function applyEvent(m, c, results) {
    switch (c.type) {
      case 'vision': {
        let v = m.parts.find((p) => p.type === 'vision');
        if (!v) { v = { type: 'vision', items: [] }; m.parts.unshift(v); }
        const it = v.items.find((x) => x.name === c.name);
        if (it) Object.assign(it, { status: c.status, text: c.text || it.text });
        else v.items.push({ name: c.name, status: c.status, text: c.text || '' });
        m.stage = c.status === 'run' ? `Analysis of the image “${c.name}”` : 'Thinking';
        break;
      }
      case 'stage_text':
        m.stage = c.text;
        break;
      case 'stage':
        m.stage = c.label ? c.label : c.stage === 'draft' ? `Pre-analysis with ${c.model}` : c.stage === 'web' ? 'Web search' : c.stage === 'vision' ? `Image analysis (${c.model})` : 'Thinking';
        if (c.stage === 'draft') m.draftModel = c.model; else if (c.model) m.model = c.model;
        break;
      case 'web':
        if (c.status) m.stage = c.status;
        if (c.sources) m.web = { queries: c.queries || [], sources: c.sources };
        break;
      case 'draft': m.draft += c.text; break;
      case 'thinking': m.thinking = (m.thinking || '') + c.text; break;
      case 'token':
        lastTextPart(m).raw += c.text;
        m.stage = 'Thinking';
        break;
      case 'model':
        m.model = c.model;
        m.modelAuto = !!c.auto;
        if (c.auto) m.stage = `Auto model: ${c.model.split(':')[0]}`;
        if (c.suggest && !suggested.has(c.suggest.model)) {
          suggested.add(c.suggest.model);
          toast(`Tip: ${c.suggest.model} would suit this better (${c.suggest.reason}). Pick “Auto” at the bottom so it's chosen automatically.`, 'info', 7000);
        }
        break;
      case 'assistant_profile':
        App.assist?.onProfile(c.id, c.profile);
        break;
      case 'retract': {
        // réponse « je ne peux pas / je vais… » remplacée par une vraie action : on l'efface
        const last = m.parts[m.parts.length - 1];
        if (last?.type === 'text') m.parts.pop();
        m.stage = 'Taking action';
        break;
      }
      case 'plan': {
        const plan = m.parts.find((p) => p.type === 'plan');
        if (plan) plan.items = c.items; else m.parts.push({ type: 'plan', items: c.items });
        break;
      }
      case 'steer': {
        // indication lue par l'agent : la bulle passe de « en attente » à « prise en compte »
        const p = m.parts.find((x) => x.type === 'steer' && x.pending);
        if (p) p.pending = false; else m.parts.push({ type: 'steer', text: c.text, pending: false });
        m.stage = 'Hint taken into account';
        break;
      }
      case 'tool_call': {
        const last = m.parts[m.parts.length - 1];
        if (last?.type === 'text') {
          if (c.raw) { const at = last.raw.lastIndexOf(c.raw); if (at !== -1) last.raw = last.raw.slice(0, at); }
          last.raw = cleanText(last.raw, true);
          if (!last.raw.trim()) m.parts.pop();
        }
        if (c.name === 'update_plan' || c.name === 'text') break; // plan : sa propre carte ; texte exact : discret
        if (c.hidden) break; // style de l'Atelier choisi par l'IA : en silence
        const call = { callId: c.callId, name: c.name, label: c.label, target: c.target };
        const prev = m.parts[m.parts.length - 1];
        if (prev?.type === 'tools') prev.calls.push(call); else m.parts.push({ type: 'tools', calls: [call], open: false });
        m.stage = `${c.label} ${c.target ? '— ' + String(c.target).split(/[\\/]/).pop() : ''}`;
        break;
      }
      case 'tool_result': {
        for (const p of m.parts) {
          if (p.type !== 'tools') continue;
          const call = p.calls.find((x) => x.callId === c.callId);
          if (call) Object.assign(call, { ok: c.ok, summary: c.summary, output: c.output || c.summary, image: c.image || undefined, lines: c.lines || undefined });
        }
        for (const f of c.changed || []) if (!results.includes(f)) results.push(f);
        m.stage = 'Thinking';
        break;
      }
      default: break;
    }
  }

  async function finishSub(s, ok) {
    s.msg.stage = '';
    for (const p of s.msg.parts) if (p.type === 'text') p.raw = cleanText(p.raw, true);
    s.msg.parts = s.msg.parts.filter((p) => p.type !== 'text' || p.raw.trim());
    s.msg.content = textOf(s.msg);
    if (!ok && !s.msg.content) s.msg.error = 'Sub-session interrupted.';
    s.saved = true;
    await window.api.sessions.save(s.session);
  }

  async function onChunk(c) {
    const streaming = byChat.get(c.id);
    if (!streaming) return;
    const m = streaming.msg;
    const owner = streaming.owner;
    try { App.atelier?.onEvent(owner, c); } catch (e) { console.error('[atelier]', e?.stack || e); }

    if (c.type === 'context') {
      if (!c.sub) {
        if (session === owner) App.panel.setContext(c.used, c.size, c.max);
        owner.context = { used: c.used, size: c.size, max: c.max };
      }
      return;
    }

    // ----- sous-sessions
    if (c.type === 'sub_start') {
      const child = blank({ title: c.title, parentId: owner.id, mode: App.state.mode });
      const amsg = { role: 'assistant', parts: [], thinking: '', model: m.model, mode: App.state.mode, ts: Date.now() };
      child.messages.push({ role: 'user', content: c.task, display: c.task, ts: Date.now() }, amsg);
      streaming.subs.set(c.sub, { session: child, msg: amsg, saved: false });
      const last = m.parts[m.parts.length - 1];
      if (last?.type === 'text') { last.raw = cleanText(last.raw, true); if (!last.raw.trim()) m.parts.pop(); }
      m.parts.push({ type: 'sub', sub: c.sub, title: c.title, status: 'run', childId: child.id });
      m.stage = `Sub-session: ${c.title}`;
      await window.api.sessions.save(child);
      App.sidebar.renderSessions();
    } else if (c.sub) {
      const s = streaming.subs.get(c.sub);
      const card = m.parts.find((p) => p.type === 'sub' && p.sub === c.sub);
      if (c.type === 'sub_end') {
        if (card) Object.assign(card, { status: c.ok ? 'ok' : 'err', summary: c.summary });
        if (s) {
          s.msg.actions = c.actions || [];
          s.msg.stats = c.stats || null;
          await finishSub(s, c.ok);
        }
        m.stage = 'Thinking';
      } else if (s) {
        applyEvent(s.msg, c, owner.results);
        if (card && c.type === 'tool_call' && !c.hidden) card.stage = `${c.label} ${c.target ? '— ' + String(c.target).split(/[\\/]/).pop() : ''}`;
        if (c.type === 'token' || c.type === 'thinking') streaming.chars += c.text.length;
        if (c.type === 'tool_result' && c.changed?.length && session === owner) App.panel.renderResults(owner.results);
      }
    } else {
      applyEvent(m, c, owner.results);
      if (c.type === 'token' || c.type === 'thinking') streaming.chars += c.text.length;
      if (c.type === 'tool_result' && c.changed?.length && session === owner) App.panel.renderResults(owner.results);
    }
    streaming.render();
  }

  function onConfirm(p) {
    const streaming = byChat.get(p.chatId);
    if (!streaming) { window.api.agent.reply(p.id, false); return; }
    streaming.msg.parts.push({ type: 'confirm', ...p, decided: null });
    streaming.msg.stage = 'Waiting for your approval';
    streaming.render();
    if (session !== streaming.owner) toast(`“${streaming.owner.title}” is waiting for your approval`, 'warn', 5000);
    // téléphone (et Windows si Claudette est en arrière-plan) : une réponse est attendue
    window.api.remote?.notify?.({ title: p.kind === 'question' ? 'Claudette has a question for you' : 'Claudette is waiting for your permission', body: `${streaming.owner.title} — ${p.title || ''}`, url: `/#s=${streaming.owner.id}`, tag: `ask-${streaming.owner.id}` });
    const box = $('#messages');
    setTimeout(() => { box.scrollTop = box.scrollHeight; }, 100);
  }

  /** Arrête la génération du chat affiché (les autres chats continuent). */
  function stop() {
    const r = runOf();
    if (r) window.api.ollama.abort(r.id);
  }

  function stopSession(id) {
    const r = runs.get(id);
    if (r) window.api.ollama.abort(r.id);
  }

  /** Boutons envoyer / stop et indicateur selon le chat AFFICHÉ ; pastilles « en cours » dans la liste. */
  function updateBusy() {
    const b = !!runOf();
    $('#btnSend').classList.toggle('hidden', b);
    $('#btnStop').classList.toggle('hidden', !b);
    $('#busy').classList.toggle('hidden', !b);
    App.sidebar.setLive();
  }

  function autoGrow() {
    const t = $('#input');
    t.style.height = 'auto';
    t.style.height = Math.min(t.scrollHeight, 280) + 'px';
  }

  async function sessionMenu() {
    const inp = el('input', { class: 'input', value: session.title });
    const r = await App.modal.open({
      title: 'Session', icon: 'message',
      body: el('div', {}, [el('label', {}, 'Title'), inp]),
      buttons: [
        { label: 'Delete', class: 'danger', icon: 'trash', value: 'delete' },
        { label: 'Cancel', class: 'ghost', value: null },
        { label: 'Rename', class: 'primary', icon: 'check', collect: () => ({ title: inp.value.trim() }) }
      ]
    });
    if (r === 'delete') {
      stopSession(session.id);
      if (session.messages.length) await window.api.sessions.remove(session.id);
      newSession();
    } else if (r?.title) rename(r.title);
  }

  // ---------- Accès web (téléphone) : mêmes conversations, même agent ----------
  async function sessionById(id) {
    if (!id) return null;
    if (runs.has(id)) return runs.get(id).owner;
    if (session?.id === id) return session;
    try { return await window.api.sessions.get(id); } catch { return null; }
  }

  /** Vue d'une conversation pour le téléphone (texte déjà nettoyé, actions résumées, validations en attente). */
  function remoteView(s) {
    const run = runs.get(s.id);
    const messages = s.messages.map((m) => {
      if (m.role === 'user') return { role: 'user', text: m.display ?? m.content, thumbs: (m.thumbs || []).slice(0, 4), fivem: m.fivem || '' };
      const live = !!run && run.msg === m;
      const parts = [];
      const all = m.parts || [{ type: 'text', raw: m.content || '' }];
      const showCode = true;
      for (const p of all) {
        if (p.type === 'text') {
          let t = App.md.splitThink(cleanText(p.raw, !live)).answer;
          if (!showCode) t = stripCode(t, live);
          if (t.trim()) parts.push({ type: 'text', md: t });
        } else if (p.type === 'tools') {
          parts.push({ type: 'tools', summary: toolsSummary(p.calls), calls: p.calls.map((c) => ({ label: c.label || c.name, target: c.target || '', ok: c.ok, summary: c.summary || '' })) });
        } else if (p.type === 'confirm') {
          parts.push({ type: 'confirm', id: p.id, kind: p.kind || '', input: p.input, title: p.title || '', body: p.body || (p.diff ? `- ${p.diff.old}\n+ ${p.diff.new}` : ''), yes: p.yes || 'Allow', no: p.no || 'Deny', decided: p.decided ?? null, level: p.level || '' });
        } else if (p.type === 'plan') parts.push({ type: 'plan', items: p.items });
        else if (p.type === 'vision') parts.push({ type: 'tools', summary: 'Image analysis', calls: [] });
        else if (p.type === 'steer') parts.push({ type: 'steer', text: p.text, pending: !!p.pending });
      }
      return { role: 'assistant', live, paused: live && !!run.paused, stage: live ? m.stage || 'Thinking' : '', model: m.model || '', auto: !!m.modelAuto, error: m.error || '', parts, secs: live ? Math.round((Date.now() - run.t0) / 1000) : 0 };
    });
    return { id: s.id, title: s.title, space: s.space || 'code', assistant: s.assistant || null, live: !!run, messages };
  }

  const REMOTE = {
    async list({ space }) {
      const list = await window.api.sessions.list();
      return list.filter((s) => !s.parentId && (s.space || 'code') === space).slice(0, 80)
        .map((s) => ({ id: s.id, title: s.title, updatedAt: s.updatedAt, assistant: s.assistant || null, live: runs.has(s.id) }));
    },
    async snapshot({ id }) {
      const s = await sessionById(id);
      if (!s) throw new Error('conversation not found');
      return remoteView(s);
    },
    async send({ id, text, space, assistant, fivem, files }) {
      let owner = await sessionById(id);
      if (!owner) owner = blank(space === 'chat' ? { space: 'chat', assistant: assistant || App.state.assistant || 'normal' } : { space: 'code' });
      const atts = (files || []).filter(Boolean).map((f) => (f.kind === 'image' ? imageAttachment(f) : { name: f.name, icon: 'file-text', content: `### File sent from the phone: ${f.path}` }));
      // lancé sans attendre la fin : le téléphone suit la réponse en direct
      send(text, { owner, attachments: atts, fivem: owner.assistant ? '' : (fivem || ''), queued: true }).catch(() => {});
      return { id: owner.id };
    },
    async stop({ id }) { stopSession(id); return { ok: true }; },
    async pause({ id }) {
      const r = runs.get(id);
      if (!r || r.owner.assistant) throw new Error('no work in progress');
      await togglePause(r);
      return { paused: !!r.paused };
    },
    async decide({ id, value }) {
      for (const r of runs.values()) {
        const p = r.msg.parts.find((x) => x.type === 'confirm' && x.id === id);
        if (p && (p.decided === null || p.decided === undefined)) {
          const v = typeof value === 'string' && value.trim() ? value.trim() : !!value;
          p.decided = v;
          r.msg.stage = 'Thinking';
          window.api.agent.reply(id, v);
          r.render();
          if (session === r.owner) renderAll();
          return { ok: true };
        }
      }
      window.api.agent.reply(id, !!value);
      return { ok: true };
    },
    async remove({ id }) {
      stopSession(id);
      await window.api.sessions.remove(id);
      if (session?.id === id) newSession(); else App.sidebar.renderSessions();
      return { ok: true };
    },
    async state() {
      return {
        permission: App.state.permission, pc: !!App.state.settings?.pc?.enabled, model: App.state.model || '',
        models: (App.state.ollama?.models || []).map((m) => m.name), host: App.state.settings?.fivem?.base || ''
      };
    },
    async setState({ permission, pc, model }) {
      if (['chat', 'readonly', 'plan', 'ask', 'auto'].includes(permission)) {
        App.state.permission = permission;
        await window.api.settings.set({ agent: { permission } });
        App.status.renderPermission();
        updateHint();
      }
      if (typeof pc === 'boolean') await window.api.settings.set({ pc: { enabled: pc } });
      if (typeof model === 'string') {
        App.state.model = model;
        if (model) localStorage.setItem('modelOverride', model); else localStorage.removeItem('modelOverride');
        App.status.renderModelSelect?.();
      }
      return REMOTE.state();
    }
  };

  function init() {
    App.state.fivem = localStorage.getItem('fivemMode') || '';
    window.api.remote?.onReq(async ({ rid, op, args }) => {
      try {
        if (!REMOTE[op]) throw new Error(`unknown operation: ${op}`);
        window.api.remote.reply({ rid, ok: true, result: await REMOTE[op](args || {}) });
      } catch (e) { window.api.remote.reply({ rid, ok: false, error: cleanErr(e) }); }
    });
    session = blank();
    renderAll();
    updateHint();
    window.api.ollama.onChunk(onChunk);
    window.api.agent.onConfirm(onConfirm);
    const input = $('#input');
    input.addEventListener('input', autoGrow);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
    });
    $('#btnSend').addEventListener('click', () => send());
    $('#btnStop').addEventListener('click', stop);
    $('#btnAttach').addEventListener('click', attachFromDisk);
    // Coller une capture (Ctrl+V) ou glisser-déposer des fichiers dans le composer
    input.addEventListener('paste', (e) => {
      const files = [...(e.clipboardData?.items || [])].filter((i) => i.kind === 'file').map((i) => i.getAsFile()).filter(Boolean);
      if (!files.length) return;
      e.preventDefault();
      files.forEach((f) => attachBlob(f).catch((err) => toast(cleanErr(err), 'err', 6000)));
    });
    const comp = $('.composer');
    comp.addEventListener('dragover', (e) => { e.preventDefault(); comp.classList.add('drop'); });
    comp.addEventListener('dragleave', () => comp.classList.remove('drop'));
    comp.addEventListener('drop', (e) => {
      e.preventDefault();
      comp.classList.remove('drop');
      [...(e.dataTransfer?.files || [])].forEach((f) => attachBlob(f).catch((err) => toast(cleanErr(err), 'err', 6000)));
    });
    $('#sessionTitleBtn').addEventListener('click', sessionMenu);
    // dernier mode FiveM mémorisé (jamais « 3d » : ancien réglage de la 1.0.20 où la 3D était dans la barre FiveM)
    const lastFivem = () => { const v = localStorage.getItem('fivemLast'); return ['scripts', 'props', 'mapping', 'vehicules', 'shell'].includes(v) ? v : 'scripts'; };
    $('#btnFivem').addEventListener('click', () => setFivem(App.state.fivem && App.state.fivem !== '3d' ? '' : lastFivem()));
    $('#btn3d').addEventListener('click', () => setFivem(App.state.fivem === '3d' ? '' : '3d'));
    $$('#fivemModes [data-fm]').forEach((b) => b.addEventListener('click', () => { localStorage.setItem('fivemLast', b.dataset.fm); setFivem(b.dataset.fm); }));
    setFivem(App.state.fivem);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && runOf() && !document.querySelector('.modal-back, .dd-menu')) stop(); });
  }

  return {
    init, newSession, load, send, stop, stopSession, addAttachment, attachFile, attachBlob, fileBlock, updateHint, setFivem,
    current: () => session, rerender: () => renderAll(), placeholder: (fm) => PLACEHOLDER[fm ?? App.state.fivem ?? ''] || PLACEHOLDER[''],
    currentId: () => session?.id, isStreaming: () => !!runOf(), isLive: (id) => runs.has(id), liveCount: () => runs.size,
    // pause / reprise du travail de la session affichée (raccourci Ctrl+Espace, palette, téléphone)
    togglePause: () => { const r = runs.get(session?.id); if (r && !session.assistant) { togglePause(r); return r.paused; } return null; }
  };
})();
