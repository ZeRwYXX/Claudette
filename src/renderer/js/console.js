/* console.js — Panneau « Console système » : logs temps réel du processus principal. */
App.console = (() => {
  const { $, el, fmtTime } = App.util;
  const LEVELS = { debug: 0, info: 1, warn: 2, error: 3 };
  const MAX = 2500;
  let entries = [];
  let unseenErrors = 0;

  function visible(e) {
    if (LEVELS[e.level] < LEVELS[$('#cLevel').value]) return false;
    const f = $('#cFilter').value.trim().toLowerCase();
    return !f || e.scope.toLowerCase().includes(f) || e.msg.toLowerCase().includes(f);
  }

  function line(e) {
    return el('div', { class: `log ${e.level}` }, [
      el('span', { class: 'ts' }, fmtTime(e.ts)),
      el('span', { class: 'lv' }, e.level.toUpperCase()),
      el('span', { class: 'sc' }, `[${e.scope}]`),
      el('span', { class: 'lm' }, e.msg)
    ]);
  }

  function rerender() {
    const out = $('#consoleOut');
    out.replaceChildren(...entries.filter(visible).map(line));
    out.scrollTop = out.scrollHeight;
  }

  function add(e) {
    entries.push(e);
    if (entries.length > MAX) entries = entries.slice(-MAX);
    const out = $('#consoleOut');
    if (visible(e)) {
      const stick = out.scrollTop + out.clientHeight >= out.scrollHeight - 30;
      out.append(line(e));
      if (out.childElementCount > MAX) out.firstChild.remove();
      if (stick) out.scrollTop = out.scrollHeight;
    }
    if (e.level === 'error' && !(App.bottom?.isOpen() && App.bottom?.current() === 'console')) {
      unseenErrors++;
      $('#errBadge').classList.remove('hidden');
    }
  }

  function seen() {
    unseenErrors = 0;
    $('#errBadge').classList.add('hidden');
  }

  async function init() {
    entries = await window.api.logs.history();
    rerender();
    window.api.logs.onEntry(add);
    $('#cLevel').addEventListener('change', rerender);
    $('#cFilter').addEventListener('input', rerender);
    $('#cClear').addEventListener('click', () => { entries = []; rerender(); });
  }

  return { init, seen };
})();
