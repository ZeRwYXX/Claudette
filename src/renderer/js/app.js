/* app.js — Initialisation de l'interface : état global, volets, raccourcis. */
App.state = { settings: null, mode: 'rapide', model: '', permission: 'ask', ollama: null, drive: null };

App.ui = (() => {
  const { $$ } = App.util;
  function showTab(name) {
    $$('.main .pane').forEach((p) => p.classList.toggle('active', p.dataset.pane === name));
  }
  return { showTab };
})();

/* Panneau bas (terminal / console) */
App.bottom = (() => {
  const { $, $$ } = App.util;
  let cur = 'terminal';
  const isOpen = () => !$('#bottom').classList.contains('hidden');

  function setOpen(open) {
    $('#bottom').classList.toggle('hidden', !open);
    $('#bottomResizer').classList.toggle('hidden', !open);
    $('#tbTerminal').classList.toggle('active', open && cur === 'terminal');
    $('#tbConsole').classList.toggle('active', open && cur === 'console');
  }

  function show(name) {
    cur = name;
    $$('.bottom-tabs .btab').forEach((t) => t.classList.toggle('active', t.dataset.btab === name));
    $$('.bpane').forEach((p) => p.classList.toggle('active', p.dataset.bpane === name));
    $$('.btab-tools').forEach((t) => t.classList.toggle('hidden', t.dataset.for !== name));
    setOpen(true);
    if (name === 'console') {
      App.console.seen();
      const o = $('#consoleOut');
      o.scrollTop = o.scrollHeight;
    }
    if (name === 'terminal') $('#termInput').focus();
  }

  function toggle(name) {
    if (isOpen() && cur === name) setOpen(false); else show(name);
  }

  function init() {
    $$('.bottom-tabs .btab').forEach((t) => t.addEventListener('click', () => show(t.dataset.btab)));
    $('#bottomClose').addEventListener('click', () => setOpen(false));
    $('#tbTerminal').addEventListener('click', () => toggle('terminal'));
    $('#tbConsole').addEventListener('click', () => toggle('console'));
    const bottom = $('#bottom');
    const saved = Number(localStorage.getItem('bottomHeight'));
    if (saved > 80) bottom.style.height = saved + 'px';
    const rz = $('#bottomResizer');
    rz.addEventListener('mousedown', (e) => {
      e.preventDefault();
      rz.classList.add('drag');
      const startY = e.clientY;
      const startH = bottom.offsetHeight;
      const move = (ev) => { bottom.style.height = Math.max(110, Math.min(window.innerHeight - 260, startH + (startY - ev.clientY))) + 'px'; };
      const up = () => {
        rz.classList.remove('drag');
        localStorage.setItem('bottomHeight', bottom.offsetHeight);
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
  }
  return { init, show, toggle, isOpen, current: () => cur };
})();

/* Activité du jour (popover du pied de composer, façon « limites d'utilisation ») */
App.usage = (() => {
  const { $, el } = App.util;
  const k = (n) => (n >= 1000000 ? `${(n / 1e6).toFixed(1).replace('.', ',')} M` : n >= 1000 ? `${(n / 1000).toFixed(1).replace('.', ',')} k` : String(n));
  const dur = (ms) => { const m = Math.round(ms / 60000); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; };

  async function open() {
    const anchor = $('#usageBtn');
    let u;
    try { u = await window.api.usage.summary(); } catch { return; }
    const d = u.day;
    const maxTok = Math.max(1, ...u.days.map((x) => x.evalTokens));
    const row = (label, value, pct) => el('div', { class: 'u-row' }, [
      el('div', { class: 'u-line' }, [el('span', {}, label), el('b', {}, value)]),
      pct !== undefined ? el('div', { class: 'meter' }, el('span', { style: `width:${Math.max(2, Math.min(100, pct))}%` })) : null
    ]);
    const tools = Object.entries(d.tools || {}).sort((a, b) => b[1] - a[1]).slice(0, 4);
    const content = [
      el('div', { class: 'u-head' }, [el('b', {}, 'Today\'s activity'), el('span', { class: 'r-meta' }, new Date().toLocaleDateString(((window.i18n && window.i18n.lang) || 'en'), { weekday: 'long', day: 'numeric', month: 'long' }))]),
      row('Requests', String(d.requests)),
      row('Tokens generated', k(d.evalTokens), (d.evalTokens / maxTok) * 100),
      row('Tokens read (context)', k(d.promptTokens)),
      row('Agent actions', String(d.actions)),
      tools.length ? el('div', { class: 'u-tools' }, tools.map(([n, c]) => el('span', { class: 'att' }, `${n} × ${c}`))) : null,
      row('Files changed', String((d.files || []).length)),
      (d.files || []).length ? el('ul', { class: 'u-files' }, d.files.slice(-5).reverse().map((f) => el('li', { title: f }, f.split(/[\\/]/).pop()))) : null,
      row('Generation time', dur(d.genMs || 0)),
      el('div', { class: 'u-head', style: 'margin-top:10px' }, [el('b', {}, 'Last 7 days'), el('span', { class: 'r-meta' }, `${u.week.requests} requests · ${k(u.week.evalTokens)} tokens`)]),
      el('div', { class: 'u-chart' }, u.days.map((x) => el('div', { class: 'u-bar', title: `${x.day}: ${x.requests} requests, ${k(x.evalTokens)} tokens` }, [
        el('span', { style: `height:${Math.max(3, (x.evalTokens / maxTok) * 100)}%` }),
        el('i', {}, new Date(x.day).toLocaleDateString(((window.i18n && window.i18n.lang) || 'en'), { weekday: 'narrow' }))
      ])))
    ];
    App.util.popover(anchor, content, 'usage-pop');
  }
  return { open };
})();

(async function main() {
  const { $ } = App.util;
  const s = await window.api.settings.get();
  App.state.settings = s;
  App.state.mode = s.modes[s.activeMode] ? s.activeMode : Object.keys(s.modes)[0];
  // 0.3.2 : l'ancien choix deepseek-coder (faible en mode agent) est oublié une fois → qwen3:14b par défaut
  if (!localStorage.getItem('migr032')) {
    if (/deepseek-coder|qwen2\.5-coder:1\.5b/i.test(localStorage.getItem('modelOverride') || '')) localStorage.removeItem('modelOverride');
    localStorage.setItem('migr032', '1');
  }
  // 0.3.3 : nouveau modèle par défaut (qwen3.6 35B coding) → un ancien choix plus faible est oublié une fois
  if (!localStorage.getItem('migr033')) {
    if (!/qwen3\.6|:cloud/i.test(localStorage.getItem('modelOverride') || '')) localStorage.removeItem('modelOverride');
    localStorage.setItem('migr033', '1');
  }
  // 0.4.2 : choix automatique du modèle par défaut (« Auto »)
  if (!localStorage.getItem('migr042')) { localStorage.removeItem('modelOverride'); localStorage.setItem('migr042', '1'); }
  App.state.model = localStorage.getItem('modelOverride') || '';
  App.state.permission = s.agent?.permission || 'ask';
  document.documentElement.style.setProperty('--fs', `${s.ui.fontSize || 14}px`);

  App.bottom.init();
  App.console.init();
  App.terminal.init(s);
  App.status.init();
  App.sidebar.init();
  App.panel.init();
  App.atelier.init();
  App.prereq?.init();
  // espace Chat (assistants) / Code (agent) : choisi avant la première session
  App.state.space = localStorage.getItem('space') || 'code';
  App.state.assistant = localStorage.getItem('assistant') || 'normal';
  App.chat.init();
  App.composer.init();
  App.assist.init();
  App.viewer.init();
  App.web.init();
  App.extras.init();

  App.util.enhanceAll();   // menus déroulants personnalisés (plus de <select> natif)
  $('#usageBtn').addEventListener('click', () => App.usage.open());

  const toggleSidebar = () => {
    $('#app').classList.toggle('no-side');
    localStorage.setItem('noSide', $('#app').classList.contains('no-side') ? '1' : '');
  };
  if (localStorage.getItem('noSide')) $('#app').classList.add('no-side');
  $('#tbSidebar').addEventListener('click', toggleSidebar);
  $('#tbSettings').addEventListener('click', () => window.api.settings.open());
  $('#footSettings').addEventListener('click', () => window.api.settings.open());
  document.addEventListener('keydown', (e) => {
    if (!e.ctrlKey) return;
    const k = e.key.toLowerCase();
    if (k === ',') { e.preventDefault(); window.api.settings.open(); }
    if (k === 'n') { e.preventDefault(); App.chat.newSession(); }
    if (k === 'b') { e.preventDefault(); toggleSidebar(); }
    if (e.key === '`') { e.preventDefault(); App.bottom.toggle('terminal'); }
  });

  // Paramètres modifiés depuis la fenêtre dédiée → mise à jour à chaud
  window.api.settings.onChange((ns) => {
    App.state.settings = ns;
    if (ns.modes[ns.activeMode]) App.state.mode = ns.activeMode;
    App.state.permission = ns.agent?.permission || App.state.permission;
    document.documentElement.style.setProperty('--fs', `${ns.ui.fontSize || 14}px`);
    App.status.renderModes();
    App.status.renderPermission();
    App.status.renderOllama();
    App.status.renderKnowledge();
    App.web.renderToggles();
    App.chat.updateHint();
  });

  const [oll, drv, sys] = await Promise.all([window.api.ollama.status(), window.api.drive.status(), window.api.system.info()]);
  App.state.ollama = oll;
  App.state.drive = drv;
  App.status.renderOllama();
  App.status.renderDrive();
  App.status.renderEnv(sys);
  // premier lancement après installation : choix des modèles d'IA à installer
  App.setup.maybeFirstRun();
  window.api.setup.onOpen(() => App.setup.open());
  $('#input').focus();
})();
