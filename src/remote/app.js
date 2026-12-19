/* app.js — Claudette sur téléphone (style app mobile) : accueil épuré, menu latéral avec les conversations récentes
 * (Code + assistants), saisie en pilule (photo, dictée, envoi), validations, écran du PC, réglages en cartes, thèmes. */
(() => {
  'use strict';
  const $app = document.getElementById('app');

  // ---------- Icônes ----------
  const P = {
    menu: '<path d="M4 7h16M4 12h11M4 17h7"/>',
    compose: '<path d="M12 20h9"/><path d="M16.4 3.6a2 2 0 0 1 2.8 2.8L8 17.6 4 19l1.4-4z"/>',
    code: '<path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/>',
    chat: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
    screen: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
    gear: '<path d="M20 7h-9M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>',
    close: '<path d="M18 6 6 18M6 6l12 12"/>',
    plus: '<path d="M5 12h14M12 5v14"/>',
    up: '<path d="m5 12 7-7 7 7M12 19V5"/>',
    stop: '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none"/>',
    mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M19 10a7 7 0 0 1-14 0M12 17v5"/>',
    copy: '<rect x="8" y="8" width="14" height="14" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    trash: '<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    tool: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9l-3.8 3.8Z"/>',
    share: '<path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8M16 6l-4-4-4 4M12 2v13"/>',
    dots: '<circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/>',
    chev: '<path d="m9 18 6-6-6-6"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    pointer: '<path d="m4 4 7.07 17 2.51-7.39L21 11.07z"/>',
    cpu: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
    star: '<path d="M12 2v6M12 16v6M2 12h6M16 12h6M4.9 4.9l4.2 4.2M14.9 14.9l4.2 4.2M4.9 19.1l4.2-4.2M14.9 9.1l4.2-4.2"/>',
    speaker: '<rect x="4" y="2" width="16" height="20" rx="2"/><circle cx="12" cy="14" r="4"/><path d="M12 6h.01"/>',
    globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20M2 12h20"/>',
    megaphone: '<path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/>',
    message: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
    sparkle: '<path d="M12 3l1.9 5.8L20 10.7l-5.6 3.2L16 20l-4-3.3L8 20l1.6-6.1L4 10.7l6.1-1.9Z"/>',
    gamepad: '<path d="M6 12h4M8 10v4M15 13h.01M18 11h.01"/><rect x="2" y="6" width="20" height="12" rx="2"/>',
    image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
    pause: '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>',
    play: '<path d="M7 4.5v15a1 1 0 0 0 1.5.9l12-7.5a1 1 0 0 0 0-1.8l-12-7.5A1 1 0 0 0 7 4.5Z"/>',
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
    steer: '<path d="M4 17l6-6-6-6M12 19h8"/>'
  };
  const ic = (n, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24">${P[n] || P.sparkle}</svg>`;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
  function toast(msg, ms = 2400) { const t = h(`<div class="toast">${esc(msg)}</div>`); $app.append(t); setTimeout(() => t.remove(), ms); }

  // ---------- Thème ----------
  const setTheme = (t) => { localStorage.setItem('theme', t); document.documentElement.dataset.theme = t; };
  setTheme(localStorage.getItem('theme') || 'system');

  // ---------- API ----------
  async function api(path, body) {
    const r = await fetch(path, body === undefined ? { credentials: 'same-origin' } : { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Claudette': '1' }, body: JSON.stringify(body) });
    if (r.status === 401 && path !== '/api/login') { renderLogin(); throw new Error('non connecté'); }
    const j = r.headers.get('content-type')?.includes('json') ? await r.json() : null;
    if (!r.ok) throw new Error(j?.error || `erreur ${r.status}`);
    return j;
  }

  // ---------- État ----------
  const MODES = [['', 'Agent', 'code'], ['scripts', 'Scripts', 'gamepad'], ['vehicules', 'Véhicules', 'gamepad'], ['props', 'Props', 'gamepad'], ['mapping', 'Mapping', 'gamepad'], ['shell', 'Shell', 'gamepad']];
  const S = { pcName: '', version: '', assistants: [], recents: [], convId: null, conv: null, pick: { space: 'code', fivem: '', assistant: null }, images: [], lastSig: '' };
  let pollT = null;
  let recentT = null;
  let installEvt = null;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; });

  // ---------- Markdown (blocs de code avec Copier) ----------
  function md(text) {
    const box = document.createElement('div');
    box.className = 'md';
    box.innerHTML = DOMPurify.sanitize(marked.parse(String(text || ''), { breaks: true, gfm: true }));
    for (const pre of box.querySelectorAll('pre')) {
      const code = pre.querySelector('code');
      const lang = (code?.className.match(/language-([\w-]+)/) || [])[1] || 'texte';
      const raw = code ? code.textContent : pre.textContent;
      const wrap = h(`<div class="code"><div class="bar"><span>${esc(lang)} · ${[...raw.replace(/\n+$/, '')].length} car.</span><button>${ic('copy')}<span>Copier</span></button></div></div>`);
      const p2 = document.createElement('pre');
      p2.textContent = raw;
      wrap.append(p2);
      wrap.querySelector('button').onclick = async () => {
        try { await navigator.clipboard.writeText(raw); } catch {
          const ta = document.createElement('textarea'); ta.value = raw; document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove();
        }
        wrap.querySelector('button span').textContent = 'Copié';
        setTimeout(() => { const s = wrap.querySelector('button span'); if (s) s.textContent = 'Copier'; }, 1500);
      };
      pre.replaceWith(wrap);
    }
    for (const a of box.querySelectorAll('a')) { a.target = '_blank'; a.rel = 'noopener'; }
    return box;
  }

  // ---------- Connexion ----------
  function renderLogin() {
    clearTimeout(pollT); clearTimeout(recentT);
    $app.className = '';
    $app.replaceChildren(h(`<div class="login">
      <div class="mark"><i></i></div>
      <h2>Claudette</h2>
      <p>Entre le code PIN affiché sur ton PC (Paramètres &gt; Accès web).</p>
      <input class="pin" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="••••••" />
      <div class="err"></div>
      <button class="bigbtn">Se connecter</button>
    </div>`));
    const input = $app.querySelector('.pin');
    const go = async () => {
      try {
        // identifiant propre à ce téléphone : s'il se reconnecte, Claudette le reconnaît (pas de doublon dans la liste)
        let uid = '';
        try { uid = localStorage.getItem('cl_uid') || ''; if (!uid) { uid = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join(''); localStorage.setItem('cl_uid', uid); } } catch { /* navigation privée */ }
        const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
        await api('/api/login', { pin: input.value.trim(), uid, mode: standalone ? 'app' : 'web' });
        await boot();
      } catch (e) { $app.querySelector('.err').textContent = e.message; input.select(); }
    };
    input.oninput = () => { if (/^\d{6}$/.test(input.value)) go(); };
    $app.querySelector('.bigbtn').onclick = go;
    setTimeout(() => input.focus(), 200);
  }

  // ---------- Coquille de l'app ----------
  function shell() {
    $app.className = '';
    $app.replaceChildren(
      h(`<header class="top"><button class="round" data-a="menu">${ic('menu')}</button><h1></h1><button class="round" data-a="new">${ic('compose')}</button></header>`),
      h('<main class="main"><div class="thread"></div></main>'),
      h('<div class="hello"><div class="mark"><i></i></div><h2></h2><p></p></div>'),
      h('<div class="modes"></div>'),
      h(`<div class="composer"><div class="att"></div><div class="pill">
          <label class="rb">${ic('plus')}<input type="file" accept="image/*" multiple hidden /></label>
          <textarea rows="1" placeholder="Écris à Claudette…"></textarea>
          <button class="rb ghost mic hidden">${ic('mic')}</button>
          <button class="rb go send">${ic('up')}</button>
        </div></div>`),
      h('<div class="scrim"></div>'),
      h(`<aside class="drawer">
          <div class="dr-head"><h3>Claudette</h3><button class="round" data-a="screen">${ic('screen')}</button><button class="round" data-a="settings">${ic('gear')}</button></div>
          <div class="dr-body"></div>
          <div class="dr-foot"><button class="avatar" data-a="settings"></button><button class="newbtn" data-a="new">${ic('plus')}<span>Nouvelle session</span></button></div>
        </aside>`)
    );
    $app.querySelectorAll('[data-a]').forEach((b) => {
      b.onclick = () => ({ menu: openDrawer, new: () => { closeDrawer(); newConv(); }, screen: () => { closeDrawer(); openScreen(); }, settings: () => { closeDrawer(); openSettings(); } }[b.dataset.a]());
    });
    $app.querySelector('.scrim').onclick = closeDrawer;
    $app.querySelector('.avatar').textContent = (S.pcName || 'P').charAt(0).toUpperCase();
    // balayage depuis le bord gauche → menu
    let sx = null;
    $app.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX < 28 ? e.touches[0].clientX : null; }, { passive: true });
    $app.addEventListener('touchmove', (e) => { if (sx !== null && e.touches[0].clientX - sx > 60) { sx = null; openDrawer(); } }, { passive: true });

    // saisie
    const ta = $app.querySelector('textarea');
    const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 150) + 'px'; drawSendBtn(); };
    ta.oninput = grow;
    ta.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && window.matchMedia('(pointer:fine)').matches) { e.preventDefault(); sendNow(); } };
    $app.querySelector('input[type=file]').onchange = async (e) => {
      for (const f of [...e.target.files].slice(0, 4)) S.images.push({ name: f.name, data: await shrink(f) });
      e.target.value = '';
      drawAtt();
    };
    $app.querySelector('.send').onclick = sendNow;
    setupMic(ta, grow);
  }

  function openDrawer() { S.recentSig = ''; renderDrawer(); $app.classList.add('open'); refreshRecents(); }
  function closeDrawer() { $app.classList.remove('open'); }

  function renderDrawer() {
    const body = $app.querySelector('.dr-body');
    if (!body) return;
    const navs = [
      h(`<button class="nav">${ic('code')}<span>Agent (code)</span></button>`),
      ...S.assistants.map((a) => h(`<button class="nav" data-as="${esc(a.id)}">${ic(a.icon)}<span>${esc(a.name)}</span></button>`)),
      h(`<button class="nav">${ic('screen')}<span>Écran du PC</span></button>`)
    ];
    navs[0].onclick = () => { closeDrawer(); newConv({ space: 'code', fivem: '', assistant: null }); };
    navs.slice(1, -1).forEach((b) => { b.onclick = () => { closeDrawer(); newConv({ space: 'chat', fivem: '', assistant: b.dataset.as }); }; });
    navs[navs.length - 1].onclick = () => { closeDrawer(); openScreen(); };
    const list = S.recents.map((s) => {
      const b = h(`<button class="rec">${ic(s.space === 'chat' ? 'chat' : 'code')}<span class="t">${esc(s.title)}</span>${s.live ? '<span class="spin"></span>' : ''}</button>`);
      b.onclick = () => { closeDrawer(); openConv(s.id); };
      return b;
    });
    body.replaceChildren(...navs, h('<div class="dr-label">Récents</div>'), ...(list.length ? list : [h('<div class="dr-label" style="color:var(--text-4)">Aucune conversation</div>')]));
  }

  async function refreshRecents() {
    clearTimeout(recentT);
    try {
      const [c, t] = await Promise.all([api('/api/sessions?space=code'), api('/api/sessions?space=chat')]);
      const next = [...c.map((x) => ({ ...x, space: 'code' })), ...t.map((x) => ({ ...x, space: 'chat' }))].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 60);
      // redessiné seulement si la liste change (sinon un toucher pendant le rafraîchissement raterait sa cible)
      const sig = JSON.stringify(next.map((x) => [x.id, x.title, x.live]));
      if (sig !== S.recentSig) { S.recents = next; S.recentSig = sig; if ($app.classList.contains('open')) renderDrawer(); }
    } catch { /* hors ligne */ }
    if ($app.classList.contains('open')) recentT = setTimeout(refreshRecents, 4000);
  }

  // ---------- Nouvelle conversation / conversation ----------
  function greeting() {
    const hr = new Date().getHours();
    return hr < 5 ? 'C\'est une session de nuit.' : hr < 12 ? 'Bonjour, on s\'y met ?' : hr < 18 ? 'Bon après-midi.' : hr < 23 ? 'Bonsoir.' : 'C\'est une session de nuit.';
  }
  function newConv(pick) {
    clearTimeout(pollT);
    if (pick) S.pick = pick;
    S.convId = null; S.conv = null; S.lastSig = ''; S.images = [];
    drawAtt();
    drawConv();
  }
  function openConv(id) {
    S.convId = id; S.conv = null; S.lastSig = ''; S.images = [];
    drawAtt();
    drawConv();
    poll();
  }

  function drawModes() {
    const box = $app.querySelector('.modes');
    if (S.convId) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    const chips = [
      ...MODES.map(([k, l, i]) => ({ on: S.pick.space === 'code' && S.pick.fivem === k, l, i, set: { space: 'code', fivem: k, assistant: null } })),
      ...S.assistants.map((a) => ({ on: S.pick.space === 'chat' && S.pick.assistant === a.id, l: a.name, i: a.icon, set: { space: 'chat', fivem: '', assistant: a.id } }))
    ];
    box.replaceChildren(...chips.map((c) => {
      const b = h(`<button class="chip${c.on ? ' on' : ''}">${ic(c.i)}${esc(c.l)}</button>`);
      b.onclick = () => { S.pick = c.set; drawConv(); };
      return b;
    }));
  }

  function drawConv() {
    const c = S.conv;
    const asg = S.assistants.find((a) => a.id === (c?.assistant || S.pick.assistant));
    const head = $app.querySelector('.top h1');
    if (S.convId) head.innerHTML = `${esc(c?.title || 'Conversation')}${c?.live ? '<small>Claudette travaille…</small>' : ''}`;
    else head.innerHTML = `<small>${esc(S.pick.space === 'chat' ? asg?.name || 'Assistant' : S.pick.fivem ? `FiveM · ${MODES.find((m) => m[0] === S.pick.fivem)[1]}` : 'Agent de développement')}</small>`;
    const hello = $app.querySelector('.hello');
    hello.classList.toggle('hidden', !!S.convId);
    if (!S.convId) {
      hello.querySelector('h2').textContent = greeting();
      hello.querySelector('p').textContent = S.pick.space === 'chat' ? (asg?.description || '') : 'L\'agent agit sur ton PC, tes fichiers et ton serveur.';
    }
    $app.querySelector('textarea').placeholder = S.convId ? 'Répondre…' : S.pick.space === 'chat' ? 'Écris ici…' : 'Que dois-je faire ?';
    drawSendBtn();
    drawModes();
    const thread = $app.querySelector('.thread');
    if (!S.convId) { thread.replaceChildren(); return; }
    if (!c) return;
    const sig = JSON.stringify(c.messages);
    if (sig === S.lastSig) return;
    const main = $app.querySelector('.main');
    const stick = !S.lastSig || main.scrollTop + main.clientHeight >= main.scrollHeight - 160;
    S.lastSig = sig;
    thread.replaceChildren(...c.messages.map(msgNode));
    if (stick) main.scrollTop = main.scrollHeight;
  }

  async function poll() {
    clearTimeout(pollT);
    if (!S.convId) return;
    try { S.conv = await api(`/api/session?id=${encodeURIComponent(S.convId)}`); drawConv(); } catch (e) { if (e.message !== 'non connecté') toast(e.message); }
    pollT = setTimeout(poll, S.conv?.live ? 900 : 4000);
  }

  /** Pendant le travail : champ vide = bouton STOP ; texte écrit = envoyer une INDICATION (prise en compte tout de suite). */
  function drawSendBtn() {
    const send = $app.querySelector('.send');
    if (!send) return;
    const ta = $app.querySelector('textarea');
    const typed = !!(ta?.value.trim() || S.images.length);
    const stop = !!S.conv?.live && !typed;
    send.className = `rb send ${stop ? 'stop' : 'go'}`;
    send.innerHTML = stop ? ic('stop') : ic('up');
    if (ta) ta.placeholder = S.conv?.live ? 'Ajouter une indication pendant qu\'il travaille…' : S.convId ? 'Répondre…' : ta.placeholder;
  }

  async function sendNow() {
    const ta = $app.querySelector('textarea');
    const text = ta.value.trim();
    if (S.conv?.live && !text && !S.images.length) { await api('/api/stop', { id: S.convId }).catch(() => {}); return; }
    if (!text && !S.images.length) return;
    const btn = $app.querySelector('.send');
    btn.disabled = true;
    try {
      const body = { id: S.convId, text, images: S.images };
      if (!S.convId) Object.assign(body, { space: S.pick.space, assistant: S.pick.assistant, fivem: S.pick.fivem });
      const r = await api('/api/send', body);
      ta.value = ''; ta.style.height = 'auto';
      S.images = []; drawAtt(); drawSendBtn();
      if (S.conv?.live) toast('Indication envoyée : prise en compte avant sa prochaine action');
      if (!S.convId) { S.convId = r.id; S.lastSig = ''; drawConv(); }
      setTimeout(poll, 350);
    } catch (e) { toast(e.message); } finally { btn.disabled = false; }
  }

  function drawAtt() {
    const box = $app.querySelector('.att');
    if (!box) return;
    box.replaceChildren(...S.images.map((im, i) => {
      const s = h(`<span><img src="${im.data}" alt="" /><button>×</button></span>`);
      s.querySelector('button').onclick = () => { S.images.splice(i, 1); drawAtt(); };
      return s;
    }));
  }

  /** Dictée vocale (si le navigateur la propose) : maintenir / toucher le micro. */
  function setupMic(ta, grow) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const btn = $app.querySelector('.mic');
    if (!SR || !btn) return;
    btn.classList.remove('hidden');
    let rec = null;
    btn.onclick = () => {
      if (rec) { rec.stop(); return; }
      rec = new SR();
      rec.lang = 'fr-FR'; rec.interimResults = true; rec.continuous = false;
      const base = ta.value ? ta.value.trimEnd() + ' ' : '';
      rec.onresult = (e) => { ta.value = base + [...e.results].map((r) => r[0].transcript).join(''); grow(); };
      rec.onend = () => { rec = null; btn.classList.remove('rec'); };
      rec.onerror = () => { rec = null; btn.classList.remove('rec'); };
      btn.classList.add('rec');
      rec.start();
    };
  }

  function msgNode(m) {
    if (m.role === 'user') {
      const u = h(`<div class="u">${m.fivem ? `<span class="tag">FiveM · ${esc(m.fivem)}</span>` : ''}${m.thumbs?.length ? `<div class="thumbs">${m.thumbs.map((t) => `<img src="${esc(t)}" alt="" />`).join('')}</div>` : ''}</div>`);
      u.append(document.createTextNode(m.text || ''));
      return u;
    }
    const a = h('<div class="a"></div>');
    for (const p of m.parts) {
      if (p.type === 'text') a.append(md(p.md));
      else if (p.type === 'tools') {
        const d = h(`<details class="tools"><summary>${ic('tool')}<span>${esc(p.summary)}</span></summary></details>`);
        for (const c of p.calls) d.append(h(`<div class="row${c.ok === false ? ' ko' : ''}"><b>${esc(c.label)}</b><span>${esc(c.ok === false ? c.summary : c.target)}</span></div>`));
        a.append(d);
      } else if (p.type === 'plan') {
        const pl = h('<div class="plan"></div>');
        for (const it of p.items) pl.append(h(`<div class="${it.status === 'completed' ? 'done' : it.status === 'in_progress' ? 'run' : ''}"><i class="p"></i><span>${esc(it.content)}</span></div>`));
        a.append(pl);
      } else if (p.type === 'confirm') a.append(askNode(p));
      else if (p.type === 'steer') a.append(h(`<div class="steer${p.pending ? ' pending' : ''}">${ic('steer')}<span><small>${p.pending ? 'Indication envoyée' : 'Indication prise en compte'}</small>${esc(p.text)}</span></div>`));
    }
    if (m.error) a.append(h(`<div class="error">${esc(m.error)}</div>`));
    if (m.live) {
      const lv = h(`<div class="live${m.paused ? ' paused' : ''}">${ic('star', 'star')}<span>${esc(m.paused ? 'En pause' : m.stage)}${m.secs ? ` · ${m.secs >= 60 ? Math.floor(m.secs / 60) + ' min ' : ''}${m.secs % 60} s` : ''}</span><button class="pz">${ic(m.paused ? 'play' : 'pause')}${m.paused ? 'Reprendre' : 'Pause'}</button></div>`);
      lv.querySelector('.pz').onclick = async () => {
        try { const r = await api('/api/pause', { id: S.convId }); toast(r.paused ? 'En pause (après l\'action en cours)' : 'Reprise du travail'); S.lastSig = ''; poll(); } catch (e) { toast(e.message); }
      };
      a.append(lv);
    }
    else if (m.model) a.append(h(`<div class="meta">${m.auto ? 'auto · ' : ''}${esc(m.model)}</div>`));
    return a;
  }

  function askNode(p) {
    const decided = p.decided !== null && p.decided !== undefined;
    const shown = typeof p.decided === 'string' ? `${p.yes} : ${p.decided}` : p.decided ? p.yes : p.no;
    const box = h(`<div class="ask${p.level === 'critical' ? ' danger' : ''}${decided ? ' done' : ''}">
      <b>${esc(decided ? `${p.title} — ${shown}` : (p.kind === 'question' ? p.title : `Validation : ${p.title}`))}</b>
      ${p.body ? `<pre>${esc(p.body)}</pre>` : ''}
      ${!decided && p.input !== undefined && p.input !== null ? `<input class="field" value="${esc(p.input)}" autocapitalize="none" spellcheck="false" />` : ''}
      ${decided ? '' : `<div class="acts"><button class="no">${esc(p.no)}</button><button class="yes">${esc(p.yes)}</button></div>`}
    </div>`);
    if (!decided) {
      const go = async (v) => {
        const field = box.querySelector('input');
        if (v && field) v = field.value.trim() || p.input;
        box.classList.add('done');
        box.querySelector('.acts')?.remove();
        field?.remove();
        try { await api('/api/confirm', { id: p.id, value: v }); } catch (e) { toast(e.message); }
      };
      box.querySelector('.no').onclick = () => go(false);
      box.querySelector('.yes').onclick = () => go(true);
    }
    return box;
  }

  function shrink(file) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const k = Math.min(1, 1600 / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(img.src);
        resolve(c.toDataURL('image/jpeg', 0.85));
      };
      img.src = URL.createObjectURL(file);
    });
  }

  // ---------- Panneaux plein écran ----------
  function sheet(title, rightBtn) {
    const s = h(`<section class="sheet"><div class="sh-head"><button class="round close">${ic('close')}</button><h2>${esc(title)}</h2>${rightBtn || '<span style="width:52px"></span>'}</div><div class="sh-body"></div></section>`);
    $app.append(s);
    requestAnimationFrame(() => s.classList.add('show'));
    const close = () => { s.classList.remove('show'); setTimeout(() => s.remove(), 300); s.dispatchEvent(new Event('closed')); };
    s.querySelector('.close').onclick = close;
    return { el: s, body: s.querySelector('.sh-body'), close };
  }

  // ---------- Notifications (Web Push) ----------
  const b64u = (s) => { const p = '='.repeat((4 - (s.length % 4)) % 4); const r = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...r].map((c) => c.charCodeAt(0))); };
  async function enablePush() {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') throw new Error('Autorise les notifications pour cette application dans les réglages du téléphone');
    const reg = await navigator.serviceWorker.ready;
    const { key } = await api('/api/push/key');
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(key) });
    await api('/api/push/subscribe', { subscription: sub.toJSON() });
    localStorage.setItem('push', '1');
  }
  async function disablePush() {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) { await api('/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe().catch(() => {}); }
    localStorage.setItem('push', '0');
  }

  async function openSettings() {
    const { body } = sheet('Paramètres');
    let st = {};
    try { st = await api('/api/state'); } catch { /* */ }
    const theme = localStorage.getItem('theme') || 'system';
    body.append(
      h(`<div class="group"><div class="account"><div class="avatar">${esc((S.pcName || 'P').charAt(0).toUpperCase())}</div><div><b>${esc(S.pcName || 'Mon PC')}</b><small>Claudette ${esc(S.version)} · connecté</small></div></div></div>`),
      h('<div class="g-label">Agent</div>')
    );
    const agent = h(`<div class="group">
      <label class="srow">${ic('shield')}<span class="t">Actions de l'agent</span><select class="perm"><option value="chat">Chat seul</option><option value="readonly">Lecture seule</option><option value="ask">Demander</option><option value="auto">Automatique</option></select>${ic('chev', 'chev')}</label>
      <label class="srow">${ic('pointer')}<span class="t">Contrôle du PC<small>Voit l'écran, clique, tape au clavier</small></span><span class="sw"><input type="checkbox" class="pc" ${st.pc ? 'checked' : ''} /><span></span></span></label>
      <label class="srow">${ic('cpu')}<span class="t">Modèle</span><select class="model"><option value="">Auto</option>${(st.models || []).map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('')}</select>${ic('chev', 'chev')}</label>
    </div>`);
    agent.querySelector('.perm').value = st.permission || 'ask';
    agent.querySelector('.perm').onchange = async (e) => { await api('/api/state', { permission: e.target.value }); toast('Enregistré'); };
    agent.querySelector('.pc').onchange = async (e) => { await api('/api/state', { pc: e.target.checked }); toast(e.target.checked ? 'Contrôle du PC activé' : 'Contrôle du PC désactivé'); };
    agent.querySelector('.model').value = st.model || '';
    agent.querySelector('.model').onchange = async (e) => { await api('/api/state', { model: e.target.value }); toast('Modèle enregistré'); };
    const pushOk = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    const pushOn = pushOk && Notification.permission === 'granted' && localStorage.getItem('push') === '1';
    const app = h(`<div class="group">
      <label class="srow">${ic('bell')}<span class="t">Notifications<small>${pushOk ? 'Tâche terminée, question ou autorisation en attente' : (/iPhone|iPad/.test(navigator.userAgent) ? 'Installe d\'abord l\'application (écran d\'accueil)' : 'Non disponibles dans ce navigateur')}</small></span><span class="sw"><input type="checkbox" class="push" ${pushOn ? 'checked' : ''} ${pushOk ? '' : 'disabled'} /><span></span></span></label>
      <button class="srow">${ic('screen')}<span class="t">Écran du PC</span>${ic('chev', 'chev')}</button>
      <button class="srow">${ic('download')}<span class="t">Installer l'application</span>${ic('chev', 'chev')}</button>
    </div>`);
    const [bScreen, bInstall] = app.querySelectorAll('button');
    bScreen.onclick = openScreen;
    bInstall.onclick = install;
    app.querySelector('.push').onchange = async (e) => {
      const box = e.target;
      try {
        if (box.checked) { await enablePush(); toast('Notifications activées'); } else { await disablePush(); toast('Notifications désactivées'); }
      } catch (err) { box.checked = false; toast(err.message); }
    };
    const themes = h(`<div class="group"><div class="themes">
      <button class="theme${theme === 'light' ? ' on' : ''}" data-t="light"><span class="pv l"></span>Clair</button>
      <button class="theme${theme === 'dark' ? ' on' : ''}" data-t="dark"><span class="pv d"></span>Sombre</button>
      <button class="theme${theme === 'system' ? ' on' : ''}" data-t="system"><span class="pv s"></span>Système</button>
    </div></div>`);
    themes.querySelectorAll('.theme').forEach((b) => { b.onclick = () => { setTheme(b.dataset.t); themes.querySelectorAll('.theme').forEach((x) => x.classList.toggle('on', x === b)); }; });
    const out = h(`<div class="group"><button class="srow danger">${ic('logout')}<span class="t">Se déconnecter</span></button></div>`);
    out.querySelector('button').onclick = async () => { await api('/api/logout', {}).catch(() => {}); renderLogin(); };
    body.append(agent, h('<div class="g-label">Application</div>'), app, h('<div class="g-label">Apparence</div>'), themes, out);
  }

  async function openScreen() {
    const sh = sheet('Écran du PC');
    let screens = [];
    try { screens = await api('/api/screens'); } catch { /* */ }
    let n = screens.find((s) => s.primary)?.n || '';
    const chips = h('<div class="screens"></div>');
    const draw = () => chips.replaceChildren(...screens.map((s) => {
      const b = h(`<button class="chip${String(s.n) === String(n) ? ' on' : ''}">${ic('screen')}Écran ${s.n}</button>`);
      b.onclick = () => { n = s.n; draw(); };
      return b;
    }));
    draw();
    const wrap = h('<div class="screen-wrap"><img alt="Écran du PC" /></div>');
    sh.body.append(chips, wrap, h('<p class="help" style="margin-top:12px">Vue en direct. Pour agir, demande-le à l\'agent : avec « Contrôle du PC » activé (Paramètres), il clique et tape lui-même.</p>'));
    const img = wrap.querySelector('img');
    let url = '';
    let alive = true;
    sh.el.addEventListener('closed', () => { alive = false; });
    const tick = async () => {
      if (!alive) return;
      try {
        const r = await fetch(`/api/screen?n=${n}&w=${Math.round(Math.min(1920, (window.innerWidth || 400) * (window.devicePixelRatio || 2)))}&t=${Date.now()}`, { credentials: 'same-origin' });
        if (r.ok) { const next = URL.createObjectURL(await r.blob()); img.src = next; if (url) URL.revokeObjectURL(url); url = next; }
      } catch { /* */ }
      setTimeout(tick, 1500);
    };
    tick();
  }

  function install() {
    if (installEvt) { installEvt.prompt(); installEvt.userChoice.finally(() => { installEvt = null; }); return; }
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    const steps = standalone ? '<p>Claudette est déjà installée sur ce téléphone.</p>'
      : ios ? `<ol><li>Ouvre cette page dans <b>Safari</b>.</li><li>Touche <b>Partager</b> ${ic('share', 'inline')}.</li><li>Choisis <b>« Sur l'écran d'accueil »</b> puis <b>Ajouter</b>.</li></ol>`
        : `<ol><li>Ouvre cette page dans <b>Chrome</b>.</li><li>Touche le menu ${ic('dots', 'inline')}.</li><li>Choisis <b>« Installer l'application »</b> ou <b>« Ajouter à l'écran d'accueil »</b>.</li></ol>`;
    const m = h(`<div class="mini-sheet"><div class="box"><div class="grab"></div><h3>Installer Claudette</h3>${steps}<button class="bigbtn" style="max-width:none">Compris</button></div></div>`);
    m.onclick = (e) => { if (e.target === m || e.target.closest('.bigbtn')) m.remove(); };
    $app.append(m);
  }

  // ---------- Démarrage ----------
  async function boot() {
    try {
      const me = await api('/api/me');
      S.pcName = me.name; S.version = me.version;
      S.assistants = await api('/api/assistants');
    } catch { return renderLogin(); }
    shell();
    newConv({ space: 'code', fivem: '', assistant: null });
    refreshRecents();
    // ouverte depuis une notification : la conversation concernée s'affiche directement
    const m = location.hash.match(/^#s=([\w-]+)/);
    if (m) { history.replaceState(null, '', '/'); openConv(m[1]); }
    // abonnement renouvelé en silence (les navigateurs en changent parfois)
    if (localStorage.getItem('push') === '1' && 'Notification' in window && Notification.permission === 'granted') enablePush().catch(() => {});
  }
  if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('/sw.js').catch(() => {});
  // notification touchée pendant que l'appli est ouverte
  navigator.serviceWorker?.addEventListener?.('message', (e) => { if (e.data?.open) { const m = String(e.data.open).match(/#s=([\w-]+)/); if (m) openConv(m[1]); } });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.convId) poll(); });
  boot();
})();
