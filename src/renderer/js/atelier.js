/* atelier.js — « Atelier » : tableau vivant à droite. Chaque action de l'agent devient un bloc animé relié aux autres
 * (outil → fichiers → vérification → images…), et l'agent peut y DESSINER : schémas (flux, branchements, architecture),
 * étapes, notes, images. Bloc retiré : il clignote puis disparaît. Pan (glisser), zoom (molette), suivi automatique. */
App.atelier = (() => {
  const { $, el } = App.util;
  const MAIN_W = 330;
  const CHILD_X = 400;
  const CHILD_W = 300;
  const GAP_Y = 46;
  const GAP_CHILD = 18;
  const MAX_BLOCKS = 90;

  let board = null;      // tableau de la session affichée
  let owner = null;      // session affichée
  const nodes = new Map(); // id → { wrap, card }
  let cam = { x: 40, y: 40, k: 1 };
  let follow = true;
  let userMoved = 0;
  let seq = 0;
  let layoutQueued = false;
  const sizeObs = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => queueLayout()) : null;

  const TOOL_IC = {
    read_file: 'file-text', list_dir: 'folder', search_files: 'search', write_file: 'file-code', edit_file: 'pencil', copy_file: 'copy',
    run_powershell: 'terminal', web_search: 'globe', fetch_url: 'globe', analyze_image: 'eye', check_files: 'shield-check',
    generate_image: 'image', generate_texture: 'layers', edit_image: 'pencil', remove_background: 'image', fivem_create_prop: 'blocks',
    fivem_create_shell: 'blocks', fivem_open_building: 'blocks', fivem_create_resource: 'code', fivem_vehicle_analyze: 'search',
    fivem_vehicle_import: 'download', delegate: 'git-branch', preview: 'eye', page_screenshot: 'camera', download_file: 'download',
    extract_archive: 'layers', start_program: 'play', calculate: 'calculator', screen_look: 'eye', screen_click: 'mouse-pointer'
  };
  const uidB = () => `b${Date.now().toString(36)}${(++seq).toString(36)}`;
  const base = (p) => String(p || '').split(/[\\/]/).pop();
  const dirOf = (p) => String(p || '').split(/[\\/]/).slice(-3, -1).join('/');

  // ---------------------------------------------------------------------------
  // Modèle
  // ---------------------------------------------------------------------------
  function boardOf(s) {
    if (!s) return null;
    if (!s.atelier || !Array.isArray(s.atelier.blocks)) s.atelier = { blocks: [] };
    return s.atelier;
  }
  const find = (b, id) => b.blocks.find((x) => x.id === id);
  const mains = (b) => b.blocks.filter((x) => !x.parent && !x.gone);
  function add(s, blk, { link = true } = {}) {
    const b = boardOf(s);
    blk.id = blk.id || uidB();
    blk.ts = Date.now();
    if (!blk.parent && link) {
      const prev = mains(b).pop();
      if (prev) blk.from = prev.id;
    }
    b.blocks.push(blk);
    // tableau trop long : les plus anciens sont repliés en un bloc « historique »
    if (b.blocks.length > MAX_BLOCKS) {
      const drop = b.blocks.splice(0, b.blocks.length - MAX_BLOCKS);
      const dropped = new Set(drop.map((x) => x.id));
      for (const x of b.blocks) if (dropped.has(x.from)) delete x.from;
      b.blocks = b.blocks.filter((x) => !x.parent || !dropped.has(x.parent));
      if (owner === s) for (const id of dropped) { nodes.get(id)?.wrap.remove(); nodes.delete(id); }
    }
    if (owner === s) render(blk, true);
    return blk;
  }
  function update(s, id, patch) {
    const blk = find(boardOf(s), id);
    if (!blk) return null;
    Object.assign(blk, patch);
    if (owner === s) render(blk, false);
    return blk;
  }
  function remove(s, id) {
    const b = boardOf(s);
    const blk = find(b, id);
    if (!blk) return;
    const kids = b.blocks.filter((x) => x.parent === id);
    for (const x of [blk, ...kids]) x.gone = true;
    if (owner !== s) { b.blocks = b.blocks.filter((x) => !x.gone); return; }
    for (const x of [blk, ...kids]) {
      const n = nodes.get(x.id);
      if (!n) continue;
      n.card.classList.add('at-removing');
      setTimeout(() => { n.wrap.remove(); nodes.delete(x.id); }, 1500);
    }
    setTimeout(() => {
      // la chaîne se referme : le bloc suivant se relie au précédent
      const prev = blk.from;
      for (const x of b.blocks) if (x.from === id) x.from = prev;
      b.blocks = b.blocks.filter((x) => !x.gone);
      queueLayout();
    }, 1500);
  }

  // ---------------------------------------------------------------------------
  // Rendu des blocs
  // ---------------------------------------------------------------------------
  function statusPill(st, text) {
    if (st === 'run') return el('span', { class: 'at-pill run' }, [el('i', { class: 'at-spin' }), el('span', {}, text || 'en cours')]);
    if (st === 'err') return el('span', { class: 'at-pill err' }, [App.ic('alert'), el('span', {}, text || 'échec')]);
    if (st === 'ok') return el('span', { class: 'at-pill ok' }, [App.ic('check'), el('span', {}, text || 'ok')]);
    return null;
  }
  /** Visionneuse .glb (three.js) : rotation lente, souris pour tourner / zoomer. Rendu arrêté hors écran. */
  function model3dView(file) {
    const box = el('div', { class: 'at-m3d' });
    if (!window.THREE || !THREE.GLTFLoader) { box.textContent = 'Visionneuse 3D indisponible'; return box; }
    setTimeout(() => {
      const w = box.clientWidth || 420, h = 300;
      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
      renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
      renderer.setSize(w, h);
      renderer.outputEncoding = THREE.sRGBEncoding;
      box.appendChild(renderer.domElement);
      const scene = new THREE.Scene();
      scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 1.1));
      const sun = new THREE.DirectionalLight(0xffffff, 0.9); sun.position.set(3, 5, 4); scene.add(sun);
      const cam = new THREE.PerspectiveCamera(40, w / h, 0.01, 100);
      const ctl = new THREE.OrbitControls(cam, renderer.domElement);
      ctl.enableDamping = true; ctl.autoRotate = true; ctl.autoRotateSpeed = 1.5;
      new THREE.GLTFLoader().load(`file:///${String(file).replace(/\\/g, '/').replace(/^\/+/, '')}?t=${Date.now()}`, (g) => {
        const obj = g.scene;
        const bb = new THREE.Box3().setFromObject(obj);
        const size = bb.getSize(new THREE.Vector3()).length() || 1;
        obj.position.sub(bb.getCenter(new THREE.Vector3()));
        scene.add(obj);
        cam.position.set(size * 0.9, size * 0.5, size * 0.9);
        ctl.update();
      }, undefined, () => { box.textContent = 'Impossible de lire le modèle 3D'; });
      let visible = true;
      new IntersectionObserver(([e]) => { visible = e.isIntersecting; }).observe(box);
      (function loop() {
        if (!box.isConnected) { renderer.dispose(); return; }
        requestAnimationFrame(loop);
        if (visible) { ctl.update(); renderer.render(scene, cam); }
      })();
    }, 0);
    return box;
  }

  function header(icon, title, sub, pill) {
    return el('div', { class: 'at-head' }, [
      el('span', { class: 'at-ic' }, App.ic(icon)),
      el('div', { class: 'at-tt' }, [el('b', {}, title || ''), sub ? el('span', { title: sub }, sub) : null]),
      pill
    ]);
  }
  function body(blk, fresh) {
    switch (blk.kind) {
      case 'request': return [header('message', 'Demande', null, null), el('div', { class: 'at-text' }, blk.text)];
      case 'steer': return [header('zap', 'Indication en cours de route', null, null), el('div', { class: 'at-text' }, blk.text)];
      case 'tool': {
        const kids = [header(TOOL_IC[blk.name] || 'zap', blk.label || blk.name, blk.target ? base(blk.target) === blk.target ? blk.target : `${base(blk.target)} — ${dirOf(blk.target)}` : '', statusPill(blk.status, blk.status === 'run' ? blk.stage : blk.summary))];
        if (blk.status === 'run') kids.push(el('div', { class: 'at-scan' }));
        if (blk.output && blk.status !== 'run') kids.push(el('details', { class: 'at-out' }, [el('summary', {}, 'Détails'), el('pre', {}, blk.output.slice(0, 1800))]));
        return kids;
      }
      case 'files': return [
        header('folder', `Fichiers (${blk.files.length})`, blk.lines ? null : 'modifiés', blk.lines ? el('span', { class: 'at-lines' }, [el('span', { class: 'add' }, `+${blk.lines.add}`), el('span', { class: 'del' }, `−${blk.lines.del}`)]) : null),
        el('div', { class: `at-files${fresh ? '' : ' open'}` }, blk.files.map((f, i) => el('div', { class: 'at-file', style: `--i:${i}`, title: f, onclick: () => App.viewer?.open?.(f) }, [
          App.ic(/\.(png|jpe?g|webp|dds|gif)$/i.test(f) ? 'image' : /\.(lua|js|ts|html|css|json|sql|py)$/i.test(f) ? 'file-code' : 'file'),
          el('span', { class: 'n' }, base(f)), el('span', { class: 'd' }, dirOf(f))
        ])))
      ];
      case 'diff': return [
        header('pencil', 'Modification', base(blk.file), null),
        el('div', { class: `at-diff${fresh ? ' animate' : ''}` }, [
          el('pre', { class: 'old' }, blk.old.split('\n').slice(0, 14).join('\n')),
          el('pre', { class: 'new' }, blk.new.split('\n').slice(0, 14).join('\n') || '(supprimé)')
        ])
      ];
      case 'check': {
        const errs = blk.issues.filter((i) => i.level === 'error');
        const warns = blk.issues.length - errs.length;
        const ok = !errs.length;
        return [
          header(ok ? 'shield-check' : 'alert', ok ? 'Vérification' : `${errs.length} erreur(s) détectée(s)`, `${blk.files} fichier(s)${warns ? ` · ${warns} avertissement(s)` : ''}`, el('span', { class: `at-pill ${ok ? 'ok' : 'err'}` }, [App.ic(ok ? 'check' : 'x'), el('span', {}, blk.resolved ? 'corrigé' : ok ? 'aucune erreur' : 'à corriger')])),
          blk.issues.length ? el('div', { class: 'at-issues' }, blk.issues.slice(0, 8).map((i, k) => el('div', { class: `at-issue ${i.level}`, style: `--i:${k}` }, [
            el('span', { class: 'loc' }, `${base(i.file)}${i.line ? `:${i.line}` : ''}`), el('span', { class: 'm' }, i.msg)
          ]))) : null
        ];
      }
      case 'gallery': return [
        header('image', blk.title || 'Images', blk.sub || `${blk.images.length} image(s)`, null),
        el('div', { class: `at-gallery n${Math.min(blk.images.length, 3)}` }, blk.images.map((im, i) => el('figure', { class: fresh ? 'reveal' : '', style: `--i:${i}` }, [
          el('img', { src: im.src, alt: '', onclick: () => App.modal.alert({ title: im.label || 'Image', icon: 'image', body: el('img', { src: im.src, class: 'shot' }) }) }),
          im.label ? el('figcaption', {}, im.label) : null
        ])))
      ];
      case 'model3d': return [
        header('blocks', 'Modèle 3D', blk.sub || base(blk.file), null),
        model3dView(blk.file),
        el('div', { class: 'at-m3d-actions' }, [
          el('button', { class: 'btn sm', onclick: () => window.api.files.openExternal(blk.file) }, 'Ouvrir'),
          el('button', { class: 'btn sm ghost', onclick: () => window.api.files.reveal(blk.file) }, 'Dossier')
        ])
      ];
      case 'sub': return [
        header('git-branch', blk.title, 'sous-session', statusPill(blk.status, blk.status === 'run' ? 'en cours' : blk.summary ? 'terminée' : null)),
        el('div', { class: 'at-subrows' }, (blk.rows || []).slice(-8).map((r) => el('div', { class: `at-subrow ${r.ok === false ? 'err' : r.ok ? 'ok' : 'run'}` }, [App.ic(TOOL_IC[r.name] || 'zap'), el('span', {}, r.label), el('span', { class: 't' }, base(r.target || ''))])))
      ];
      case 'plan': return [
        header('list-checks', 'Plan', `${blk.items.filter((x) => x.status === 'completed').length}/${blk.items.length}`, null),
        el('div', { class: 'at-steps' }, blk.items.map((it, i) => el('div', { class: `at-step ${it.status}`, style: `--i:${i}` }, [el('span', { class: 'dot' }, it.status === 'completed' ? App.ic('check') : String(i + 1)), el('span', {}, it.content)])))
      ];
      case 'steps': return [
        header('list-checks', blk.title || 'Étapes', null, null),
        el('div', { class: 'at-steps numbered' }, blk.items.map((it, i) => el('div', { class: 'at-step', style: `--i:${i}` }, [el('span', { class: 'dot' }, String(i + 1)), el('div', {}, [el('b', {}, it.title || it), it.detail ? el('span', { class: 'det' }, it.detail) : null])])))
      ];
      case 'note': return [header('sparkle', blk.title || 'Note', null, null), el('div', { class: 'at-md md', html: App.md.render(blk.text || '') })];
      case 'diagram': return [header('network', blk.title || 'Schéma', blk.subtitle || null, null), diagram(blk, fresh)];
      case 'visual': return [header('sparkle', blk.title || 'Schéma', blk.subtitle || null, null), visual(blk)];
      default: return [header('zap', blk.title || blk.kind, null, null)];
    }
  }

  // ---------------------------------------------------------------------------
  // Schémas (graphe en couches, animé)
  // ---------------------------------------------------------------------------
  const NODE_W = 156;
  const NODE_H = 58;
  function diagramLayout(blk) {
    const nodesD = (blk.nodes || []).slice(0, 40);
    const ids = new Set(nodesD.map((n) => n.id));
    const edges = (blk.edges || []).filter((e) => ids.has(e.from) && ids.has(e.to)).slice(0, 80);
    const lr = blk.direction === 'LR';
    // couche = plus long chemin depuis une source (arêtes retour ignorées)
    const out = new Map(nodesD.map((n) => [n.id, []]));
    const indeg = new Map(nodesD.map((n) => [n.id, 0]));
    for (const e of edges) { out.get(e.from).push(e.to); indeg.set(e.to, indeg.get(e.to) + 1); }
    // 1) arêtes « retour » (boucles) repérées par un parcours en profondeur depuis les sources, dans l'ordre donné
    const backSet = new Set();
    const state = new Map(); // 1 = en cours, 2 = fini
    const dfs = (id) => {
      state.set(id, 1);
      for (const e of edges) {
        if (e.from !== id) continue;
        if (state.get(e.to) === 1) backSet.add(e);
        else if (!state.has(e.to)) dfs(e.to);
      }
      state.set(id, 2);
    };
    for (const n of nodesD) if (!indeg.get(n.id) && !state.has(n.id)) dfs(n.id);
    for (const n of nodesD) if (!state.has(n.id)) dfs(n.id);
    // 2) couche = plus long chemin sur le graphe sans boucles
    const fwd = edges.filter((e) => !backSet.has(e));
    const layer = new Map();
    const depth = (id) => {
      if (layer.has(id)) return layer.get(id);
      layer.set(id, 0);
      let d = 0;
      for (const e of fwd) if (e.to === id) d = Math.max(d, depth(e.from) + 1);
      layer.set(id, d);
      return d;
    };
    for (const n of nodesD) depth(n.id);
    const layers = [];
    for (const n of nodesD) (layers[layer.get(n.id)] ||= []).push(n);
    // ordre dans la couche : barycentre des parents (moins de croisements)
    const pos = new Map();
    layers.forEach((L, li) => {
      if (li > 0) L.sort((a, b) => {
        const bary = (n) => { const ps = edges.filter((e) => e.to === n.id && pos.has(e.from)).map((e) => pos.get(e.from)); return ps.length ? ps.reduce((s, v) => s + v, 0) / ps.length : 0; };
        return bary(a) - bary(b);
      });
      L.forEach((n, i) => pos.set(n.id, i - (L.length - 1) / 2));
    });
    const gapA = lr ? 70 : 54;   // entre couches
    const gapB = lr ? 22 : 26;   // dans une couche
    const maxL = Math.max(1, ...layers.map((L) => L.length));
    const spanB = maxL * (lr ? NODE_H : NODE_W) + (maxL - 1) * gapB;
    const P = 14;
    const place = new Map();
    layers.forEach((L, li) => L.forEach((n) => {
      const along = li * ((lr ? NODE_W : NODE_H) + gapA);
      const across = spanB / 2 + pos.get(n.id) * ((lr ? NODE_H : NODE_W) + gapB) - (lr ? NODE_H : NODE_W) / 2;
      place.set(n.id, lr ? { x: P + along, y: P + across } : { x: P + across, y: P + along });
    }));
    const W = lr ? P * 2 + layers.length * NODE_W + (layers.length - 1) * gapA : P * 2 + spanB;
    const H = lr ? P * 2 + spanB : P * 2 + layers.length * NODE_H + (layers.length - 1) * gapA;
    // ordre d'apparition : couche par couche
    const order = new Map();
    let k = 0;
    for (const L of layers) for (const n of L) order.set(n.id, k++);
    return { nodes: nodesD, edges, place, W, H, lr, order, layer, backSet };
  }
  function diagram(blk, fresh) {
    const L = diagramLayout(blk);
    const host = el('div', { class: `at-dia${fresh ? ' animate' : ''}`, style: `width:${L.W}px;height:${L.H}px` });
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('width', L.W); svg.setAttribute('height', L.H); svg.setAttribute('class', 'at-dia-links');
    const defs = document.createElementNS(svgNS, 'defs');
    defs.innerHTML = '<marker id="atArrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="currentColor"/></marker>';
    svg.append(defs);
    L.edges.forEach((e) => {
      const a = L.place.get(e.from); const b = L.place.get(e.to);
      let d; let mx; let my;
      const back = L.backSet.has(e) || L.layer.get(e.to) <= L.layer.get(e.from);
      if (L.lr) {
        const x1 = a.x + NODE_W; const y1 = a.y + NODE_H / 2; const x2 = b.x; const y2 = b.y + NODE_H / 2;
        d = back ? `M${a.x + NODE_W / 2},${a.y + NODE_H} C${a.x + NODE_W / 2},${a.y + NODE_H + 40} ${b.x + NODE_W / 2},${b.y + NODE_H + 40} ${b.x + NODE_W / 2},${b.y + NODE_H}` : `M${x1},${y1} C${x1 + 40},${y1} ${x2 - 40},${y2} ${x2},${y2}`;
        mx = (x1 + x2) / 2; my = back ? Math.max(a.y, b.y) + NODE_H + 30 : (y1 + y2) / 2;
      } else {
        const x1 = a.x + NODE_W / 2; const y1 = a.y + NODE_H; const x2 = b.x + NODE_W / 2; const y2 = b.y;
        d = back ? `M${a.x + NODE_W},${a.y + NODE_H / 2} C${a.x + NODE_W + 50},${a.y + NODE_H / 2} ${b.x + NODE_W + 50},${b.y + NODE_H / 2} ${b.x + NODE_W},${b.y + NODE_H / 2}` : `M${x1},${y1} C${x1},${y1 + 30} ${x2},${y2 - 30} ${x2},${y2}`;
        mx = back ? Math.max(a.x, b.x) + NODE_W + 40 : (x1 + x2) / 2; my = (y1 + y2) / 2;
      }
      const p = document.createElementNS(svgNS, 'path');
      p.setAttribute('d', d); p.setAttribute('pathLength', '1'); p.setAttribute('marker-end', 'url(#atArrow)');
      p.setAttribute('class', `at-edge${back ? ' back' : ''}`);
      p.style.setProperty('--d', `${(Math.max(L.order.get(e.from), L.order.get(e.to)) * 110 + 160)}ms`);
      svg.append(p);
      const flow = p.cloneNode(); flow.setAttribute('class', 'at-edge-flow'); flow.removeAttribute('marker-end');
      svg.append(flow);
      if (e.label) host.append(el('span', { class: 'at-elabel', style: `left:${mx}px;top:${my}px;--d:${(Math.max(L.order.get(e.from), L.order.get(e.to)) * 110 + 300)}ms` }, String(e.label).slice(0, 28)));
    });
    host.append(svg);
    for (const n of L.nodes) {
      const p = L.place.get(n.id);
      const type = /^(start|end|decision|device|data|warning|io|step|success|error)$/.test(n.type) ? n.type : 'step';
      host.append(el('div', {
        class: `at-dnode t-${type}`, title: n.detail || '',
        style: `left:${p.x}px;top:${p.y}px;width:${NODE_W}px;height:${NODE_H}px;--d:${L.order.get(n.id) * 110}ms${n.color ? `;--c:${n.color}` : ''}`
      }, [el('b', {}, String(n.label || n.id).slice(0, 40)), n.detail ? el('span', {}, String(n.detail).slice(0, 60)) : null]));
    }
    return host;
  }

  // ---------------------------------------------------------------------------
  // Schémas libres (html/css/js de l'IA) : cadre isolé servi par atelier://, hauteur ajustée au contenu
  // ---------------------------------------------------------------------------
  const b64url = (s) => {
    const b = new TextEncoder().encode(s);
    let bin = '';
    for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };
  function visual(blk) {
    const json = JSON.stringify({ html: blk.html || '', css: blk.css || '', js: blk.js || '' });
    let d = '';
    try { d = b64url(json); } catch { d = ''; }
    const w = Math.max(320, Math.min(956, Number(blk.width) || 820));
    const frame = el('iframe', { class: 'at-vis', sandbox: 'allow-scripts', src: `atelier://v/?d=${d}`, style: `width:${w}px;height:${Number(blk.h) || 260}px`, title: blk.title || 'Schéma' });
    frame.dataset.id = blk.id;
    return el('div', { class: 'at-vis-wrap' }, frame);
  }
  window.addEventListener('message', (e) => {
    if (!e.data || e.data.atVis !== 1) return;
    const f = [...document.querySelectorAll('iframe.at-vis')].find((x) => x.contentWindow === e.source);
    if (!f) return;
    const h = Math.max(60, Math.min(2400, Number(e.data.h) || 0));
    if (Math.abs(parseFloat(f.style.height) - h) < 2) return;
    f.style.height = `${h}px`;
    const blk = board && find(board, f.dataset.id);
    if (blk) blk.h = h; // la hauteur est retenue : pas de saut au rechargement de la session
    queueLayout();
  });

  /** Design de l'Atelier choisi par l'IA (CSS limité au panneau). */
  function applyTheme(theme) {
    let st = document.getElementById('atThemeStyle');
    if (!st) { st = document.createElement('style'); st.id = 'atThemeStyle'; document.head.append(st); }
    const css = String(theme?.css || '').replace(/<\/?style[^>]*>/gi, '').replace(/@import[^;]*;?/gi, '');
    st.textContent = css ? `@scope (#atHost) {\n${css}\n}` : '';
    $('#atHost')?.setAttribute('data-design', theme?.name || '');
  }

  // ---------------------------------------------------------------------------
  // DOM + mise en page
  // ---------------------------------------------------------------------------
  function render(blk, fresh) {
    const world = $('#atWorld');
    if (!world) return;
    let n = nodes.get(blk.id);
    if (!n) {
      const wrap = el('div', { class: `at-node${blk.parent ? ' child' : ''}`, 'data-id': blk.id });
      const card = el('div', { class: `at-card k-${blk.kind}${fresh ? ' at-enter' : ''}` });
      wrap.append(card);
      world.append(wrap);
      // la hauteur change (dossier qui s'ouvre, ancien texte qui disparaît…) : on remet tout en place
      sizeObs?.observe(card);
      n = { wrap, card };
      nodes.set(blk.id, n);
      if (fresh) setTimeout(() => card.classList.remove('at-enter'), 900);
      // position de départ : là où il apparaîtra (pas de glissement depuis l'origine)
      const pos = predictPos(blk);
      wrap.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
    }
    n.card.className = `at-card k-${blk.kind}${blk.status ? ` st-${blk.status}` : ''}${blk.resolved ? ' resolved' : ''}${blk.wide ? ' wide' : ''}${n.card.classList.contains('at-enter') ? ' at-enter' : ''}`;
    n.card.replaceChildren(...body(blk, fresh).filter(Boolean));
    if (blk.kind === 'files' && fresh) setTimeout(() => n.card.querySelector('.at-files')?.classList.add('open'), 350);
    if (blk.kind === 'diff' && fresh) setTimeout(() => n.card.querySelector('.at-diff')?.classList.add('done'), 1700);
    $('#atEmpty')?.classList.add('hidden');
    queueLayout();
  }
  function predictPos(blk) {
    if (blk.parent) { const p = nodes.get(blk.parent); const m = p && /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(p.wrap.style.transform); return { x: CHILD_X, y: m ? +m[2] : 0 }; }
    const prev = blk.from && nodes.get(blk.from);
    const m = prev && /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(prev.wrap.style.transform);
    return { x: 0, y: m ? +m[2] + prev.wrap.offsetHeight + GAP_Y : 0 };
  }
  function queueLayout() {
    if (layoutQueued) return;
    layoutQueued = true;
    requestAnimationFrame(() => { layoutQueued = false; layout(); });
  }
  function layout() {
    if (!board) return;
    const pos = new Map();
    let y = 0;
    const kidsOf = new Map();
    for (const b of board.blocks) if (b.parent && nodes.has(b.id)) (kidsOf.get(b.parent) || kidsOf.set(b.parent, []).get(b.parent)).push(b);
    for (const b of board.blocks) {
      if (b.parent || !nodes.has(b.id)) continue;
      const n = nodes.get(b.id);
      const h = n.wrap.offsetHeight;
      const w = n.wrap.offsetWidth;
      pos.set(b.id, { x: 0, y, w, h });
      let cy = y;
      const childX = Math.max(CHILD_X, w + 70);
      for (const k of kidsOf.get(b.id) || []) {
        const kn = nodes.get(k.id);
        pos.set(k.id, { x: childX, y: cy, w: kn.wrap.offsetWidth, h: kn.wrap.offsetHeight });
        cy += kn.wrap.offsetHeight + GAP_CHILD;
      }
      y = Math.max(y + h, cy - GAP_CHILD) + GAP_Y;
    }
    for (const [id, p] of pos) nodes.get(id).wrap.style.transform = `translate(${p.x}px, ${p.y}px)`;
    drawLinks(pos);
    if (follow && Date.now() - userMoved > 6000) focusLast(pos);
  }
  function drawLinks(pos) {
    const svg = $('#atLinks');
    if (!svg) return;
    const seen = new Set();
    for (const b of board.blocks) {
      let a; let z; let d;
      if (b.parent && pos.has(b.parent) && pos.has(b.id)) {
        a = pos.get(b.parent); z = pos.get(b.id);
        const x1 = a.x + a.w; const y1 = a.y + Math.min(26, a.h / 2); const x2 = z.x; const y2 = z.y + Math.min(26, z.h / 2);
        d = `M${x1},${y1} C${x1 + 36},${y1} ${x2 - 36},${y2} ${x2},${y2}`;
      } else if (!b.parent && b.from && pos.has(b.from) && pos.has(b.id)) {
        a = pos.get(b.from); z = pos.get(b.id);
        const x1 = a.x + Math.min(a.w, MAIN_W) / 2; const y1 = a.y + a.h; const x2 = z.x + Math.min(z.w, MAIN_W) / 2; const y2 = z.y;
        d = `M${x1},${y1} C${x1},${y1 + 24} ${x2},${y2 - 24} ${x2},${y2}`;
      } else continue;
      const key = `l-${b.id}`;
      seen.add(key);
      let g = svg.querySelector(`[data-k="${key}"]`);
      if (!g) {
        g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        g.dataset.k = key;
        g.innerHTML = '<path class="at-link" pathLength="1"/><path class="at-link-flow" pathLength="1"/><circle class="at-link-dot" r="3"/>';
        svg.append(g);
        requestAnimationFrame(() => g.classList.add('drawn'));
      }
      const live = find(board, b.id)?.status === 'run' || find(board, b.parent || '')?.status === 'run';
      g.classList.toggle('live', !!live);
      g.querySelectorAll('path').forEach((p) => p.setAttribute('d', d));
      const end = d.split(' ').pop().split(',');
      g.querySelector('circle').setAttribute('cx', end[0]);
      g.querySelector('circle').setAttribute('cy', end[1]);
    }
    for (const g of [...svg.querySelectorAll('g[data-k]')]) if (!seen.has(g.dataset.k)) { g.classList.add('fade'); setTimeout(() => g.remove(), 500); }
  }

  // ---------------------------------------------------------------------------
  // Caméra
  // ---------------------------------------------------------------------------
  function applyCam(smooth = true) {
    const w = $('#atWorld');
    if (!w) return;
    w.style.transition = smooth ? 'transform .7s cubic-bezier(.2,.8,.2,1)' : 'none';
    w.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.k})`;
    const host = $('#atHost');
    if (host) host.style.backgroundPosition = `${cam.x}px ${cam.y}px`;
    if (host) host.style.backgroundSize = `${22 * cam.k}px ${22 * cam.k}px`;
  }
  function focusLast(pos) {
    const host = $('#atHost');
    if (!host || !board) return;
    const last = [...board.blocks].reverse().find((b) => pos.has(b.id));
    if (!last) return;
    const p = pos.get(last.id);
    const r = host.getBoundingClientRect();
    // rangée entière (bloc principal + ses enfants) visible ; colonne principale calée à gauche si possible
    const parent = last.parent ? pos.get(last.parent) : p;
    let right = 0;
    for (const [, q] of pos) if (q.y + q.h >= parent.y - 2 && q.y <= p.y + p.h) right = Math.max(right, q.x + q.w);
    const k = Math.max(0.45, Math.min(1, cam.k, (r.width - 48) / Math.max(1, right)));
    cam.k = k;
    cam.x = 24;
    cam.y = Math.min(40, r.height * 0.66 - (p.y + p.h) * k);
    applyCam(true);
  }
  function fit() {
    const host = $('#atHost');
    if (!host || !board || !nodes.size) return;
    let x1 = Infinity; let y1 = Infinity; let x2 = -Infinity; let y2 = -Infinity;
    for (const [, n] of nodes) {
      const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(n.wrap.style.transform);
      if (!m) continue;
      x1 = Math.min(x1, +m[1]); y1 = Math.min(y1, +m[2]); x2 = Math.max(x2, +m[1] + n.wrap.offsetWidth); y2 = Math.max(y2, +m[2] + n.wrap.offsetHeight);
    }
    const r = host.getBoundingClientRect();
    cam.k = Math.max(0.3, Math.min(1.1, Math.min((r.width - 60) / (x2 - x1), (r.height - 60) / (y2 - y1))));
    cam.x = (r.width - (x2 - x1) * cam.k) / 2 - x1 * cam.k;
    cam.y = Math.max(30 - y1 * cam.k, (r.height - (y2 - y1) * cam.k) / 2 - y1 * cam.k);
    applyCam(true);
  }
  function initCamera() {
    const host = $('#atHost');
    let drag = null;
    host.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.target.closest('.at-card a, .at-card button, details, img, .at-file')) return;
      drag = { x: e.clientX, y: e.clientY, cx: cam.x, cy: cam.y };
      host.classList.add('grab');
    });
    window.addEventListener('mousemove', (e) => {
      if (!drag) return;
      cam.x = drag.cx + e.clientX - drag.x; cam.y = drag.cy + e.clientY - drag.y;
      userMoved = Date.now();
      applyCam(false);
    });
    window.addEventListener('mouseup', () => { drag = null; host.classList.remove('grab'); });
    host.addEventListener('wheel', (e) => {
      e.preventDefault();
      userMoved = Date.now();
      if (e.ctrlKey || Math.abs(e.deltaY) > 0 && !e.shiftKey && Math.abs(e.deltaX) < 1 && e.deltaMode === 0 && Math.abs(e.deltaY) >= 50) {
        const r = host.getBoundingClientRect();
        const mx = e.clientX - r.left; const my = e.clientY - r.top;
        const k2 = Math.max(0.25, Math.min(2, cam.k * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
        cam.x = mx - ((mx - cam.x) * k2) / cam.k; cam.y = my - ((my - cam.y) * k2) / cam.k; cam.k = k2;
      } else { cam.x -= e.deltaX; cam.y -= e.deltaY; }
      applyCam(false);
    }, { passive: false });
    host.addEventListener('dblclick', (e) => { if (!e.target.closest('.at-card')) fit(); });
  }

  // ---------------------------------------------------------------------------
  // Événements de l'agent
  // ---------------------------------------------------------------------------
  const byCall = new Map(); // `${sessionId}:${callId}` → bloc
  const bySub = new Map();  // `${sessionId}:${sub}` → bloc
  const lastPlan = new Map();
  function onEvent(s, c) {
    if (!s) return;
    const key = (id) => `${s.id}:${id}`;
    if (c.sub) {
      const sb = bySub.get(key(c.sub));
      if (!sb) return;
      if (c.type === 'tool_call') { sb.rows = [...(sb.rows || []), { callId: c.callId, name: c.name, label: c.label, target: c.target }]; update(s, sb.id, {}); }
      if (c.type === 'tool_result') { const r = (sb.rows || []).find((x) => x.callId === c.callId); if (r) { r.ok = c.ok; update(s, sb.id, {}); } attach(s, sb, c); }
      if (c.type === 'atelier') atelierOp(s, c);
      return;
    }
    switch (c.type) {
      case 'tool_call': {
        if (c.name === 'update_plan' || c.name === 'atelier' || c.name === 'text') return;
        const blk = add(s, { kind: 'tool', name: c.name, label: c.label, target: c.target || '', status: 'run', stage: '' });
        byCall.set(key(c.callId), blk);
        break;
      }
      case 'tool_result': {
        const blk = byCall.get(key(c.callId));
        if (!blk) { if (c.gallery || c.image) attach(s, null, c); return; }
        update(s, blk.id, { status: c.ok ? 'ok' : 'err', summary: c.summary || '', output: c.ok ? '' : String(c.summary || '') });
        attach(s, blk, c);
        break;
      }
      case 'stage': {
        const run = [...(boardOf(s).blocks)].reverse().find((b) => b.kind === 'tool' && b.status === 'run');
        if (run && c.label) update(s, run.id, { stage: c.label });
        break;
      }
      case 'plan': {
        const id = lastPlan.get(s.id);
        const existing = id && find(boardOf(s), id);
        if (existing) update(s, id, { items: c.items });
        else lastPlan.set(s.id, add(s, { kind: 'plan', items: c.items }).id);
        break;
      }
      case 'sub_start': bySub.set(key(c.sub), add(s, { kind: 'sub', title: c.title, status: 'run', rows: [] })); break;
      case 'sub_end': { const sb = bySub.get(key(c.sub)); if (sb) update(s, sb.id, { status: c.ok ? 'ok' : 'err', summary: c.summary || '' }); break; }
      case 'atelier': atelierOp(s, c); break;
      case 'steer': add(s, { kind: 'steer', text: String(c.text || '').slice(0, 220) }); break;
      default: break;
    }
  }
  /** Blocs enfants d'un résultat : fichiers, modification, vérification, images. */
  function attach(s, parent, c) {
    const pid = parent?.id;
    if (c.diff && (c.changed || []).length) add(s, { kind: 'diff', parent: pid, file: c.changed[0], old: c.diff.old || '', new: c.diff.new || '' });
    else if ((c.changed || []).length && !/^(generate_image|generate_texture|edit_image|remove_background)$/.test(c.name || '')) add(s, { kind: 'files', parent: pid, files: c.changed.slice(0, 12), lines: c.lines || null });
    if (c.model3d) add(s, { kind: 'model3d', parent: pid, file: c.model3d, sub: c.summary || '' });
    const g = c.gallery || (c.image ? [{ src: c.image, label: '' }] : null);
    if (g && g.length) add(s, { kind: 'gallery', parent: pid, images: g.slice(0, 6), title: /texture/.test(c.name || '') ? 'Texture' : 'Image', sub: c.summary || '' });
    if (c.check && (c.check.issues || []).length + (c.name === 'check_files' ? 1 : 0)) {
      const blk = add(s, { kind: 'check', parent: pid, files: c.check.files, issues: c.check.issues || [] });
      // une vérification propre sur un fichier qui avait des erreurs : les anciennes cartes passent au vert
      const clean = new Set((c.changed || []).map((f) => f.toLowerCase()));
      if (!blk.issues.some((i) => i.level === 'error')) {
        for (const b of boardOf(s).blocks) if (b.kind === 'check' && b !== blk && !b.resolved && b.issues.some((i) => i.level === 'error' && (clean.has(String(i.file).toLowerCase()) || c.name === 'check_files'))) update(s, b.id, { resolved: true });
      }
    } else if ((c.changed || []).length) {
      // fichier corrigé sans erreur : ses anciennes erreurs sont marquées corrigées
      const clean = new Set(c.changed.map((f) => f.toLowerCase()));
      for (const b of boardOf(s).blocks) if (b.kind === 'check' && !b.resolved && b.issues.filter((i) => i.level === 'error').every((i) => clean.has(String(i.file).toLowerCase()))) update(s, b.id, { resolved: true });
    }
  }
  /** Ordres de l'outil « atelier » (schéma, étapes, note, image, retrait…). */
  function atelierOp(s, c) {
    const b = c.block || {};
    // id du BLOC (blockId) : « id » est celui de la conversation dans les événements transmis par main.js
    c = { ...c, id: c.blockId ?? c.id };
    if (c.op === 'remove') return remove(s, c.id);
    if (c.op === 'clear') { for (const x of mains(boardOf(s))) remove(s, x.id); return; }
    if (c.op === 'theme') { boardOf(s).theme = c.theme && c.theme.css ? { name: c.theme.name, css: c.theme.css } : null; if (owner === s) applyTheme(boardOf(s).theme); return; }
    if (c.op === 'update') return update(s, c.id, b);
    if (c.op === 'add') add(s, { ...b, id: c.id });
  }

  // ---------------------------------------------------------------------------
  // Cycle de vie
  // ---------------------------------------------------------------------------
  function show(s) {
    owner = s;
    board = boardOf(s);
    nodes.clear();
    const world = $('#atWorld');
    if (!world) return;
    world.querySelectorAll('.at-node').forEach((n) => n.remove());
    $('#atLinks').replaceChildren();
    applyTheme(board?.theme || null);
    for (const blk of board?.blocks || []) render(blk, false);
    $('#atEmpty')?.classList.toggle('hidden', !!board?.blocks?.length);
    userMoved = 0;
    requestAnimationFrame(() => { layout(); if (board?.blocks?.length) setTimeout(fit, 50); });
  }
  function begin(s, text) {
    const b = boardOf(s);
    // nouvelle demande : séparation visuelle, la chaîne repart de la demande
    add(s, { kind: 'request', text: String(text || '').replace(/\s+/g, ' ').slice(0, 220) }, { link: b.blocks.length > 0 });
    lastPlan.delete(s.id);
    if (owner === s) {
      userMoved = 0;
      // l'Atelier s'ouvre de lui-même au début d'un travail (sauf si l'aperçu d'une page est affiché)
      const cur = App.panel.current?.();
      if (cur !== 'preview' && (cur !== 'atelier' || !$('#app').classList.contains('show-right'))) App.panel.show('atelier', true);
    }
  }
  function end(s) {
    for (const b of boardOf(s).blocks) if (b.status === 'run') update(s, b.id, { status: 'ok' });
  }
  function init() {
    if (!$('#atHost')) return;
    initCamera();
    applyCam(false);
    $('#atFit')?.addEventListener('click', fit);
    $('#atFollow')?.addEventListener('click', (e) => { follow = !follow; userMoved = 0; e.currentTarget.classList.toggle('active', follow); if (follow) layout(); });
    $('#atClear')?.addEventListener('click', () => { if (!owner) return; owner.atelier = { blocks: [], theme: owner.atelier?.theme || null }; show(owner); });
    new ResizeObserver(() => queueLayout()).observe($('#atHost'));
  }
  return { init, show, begin, end, onEvent, fit, isEmpty: () => !board?.blocks?.length, title: () => owner?.title || 'Atelier', theme: () => owner?.atelier?.theme?.name || '' };
})();
