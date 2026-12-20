/* terminal.js — Terminal PowerShell intégré (historique, cwd persistant, garde-fou). */
App.terminal = (() => {
  const { $, el, uid, toast } = App.util;
  const MAX_LINES = 4000;
  let cwd = '';
  let current = null; // { id, command, output }
  let last = null;    // dernière commande terminée { command, output, code }
  let history = JSON.parse(localStorage.getItem('termHistory') || '[]');
  let hIndex = history.length;

  const out = () => $('#termOut');

  function print(text, cls = '') {
    const o = out();
    const stick = o.scrollTop + o.clientHeight >= o.scrollHeight - 30;
    o.append(el('div', { class: cls }, text));
    while (o.childElementCount > MAX_LINES) o.firstChild.remove();
    if (stick) o.scrollTop = o.scrollHeight;
  }

  function setPrompt() {
    $('#termPrompt').textContent = `PS ${cwd || '~'}>`;
    $('#termPrompt').title = cwd;
    $('.term-in').classList.toggle('busy', !!current);
  }

  /** Exécute une commande via le main (le garde-fou y est appliqué). */
  async function runCommand(command, { source = 'user' } = {}) {
    command = String(command || '').trim();
    if (!command) return null;
    if (current) { toast('A command is already running (to interrupt it).', 'warn'); return null; }
    App.bottom.show('terminal');

    const id = uid();
    current = { id, command, output: '' };
    setPrompt();
    const head = el('div', { class: 'cmd' }, [el('span', { class: 'cwd' }, `PS ${cwd || '~'}> `), command]);
    if (source === 'assistant') head.prepend(el('span', { class: 'sys' }, '[assistant] '));
    out().append(head);
    out().scrollTop = out().scrollHeight;

    try {
      let r = await window.api.ps.run({ id, command, cwd });
      if (r.status === 'needs-confirm') {
        const ok = await App.modal.guardDialog(command, r);
        if (!ok) { print('Cancelled by the user.', 'sys'); return { status: 'canceled' }; }
        r = await window.api.ps.run({ id, command, cwd, confirmed: true });
      }
      if (r.status === 'blocked') {
        print(`BLOCKED by the safeguard: ${r.reasons.join(' · ')}`, 'blocked');
        await App.modal.guardDialog(command, r);
        return r;
      }
      if (r.status === 'done') {
        cwd = r.cwd || cwd;
        if (r.code) print(`(exit code ${r.code})`, 'sys');
        last = { command, output: current.output, code: r.code };
      }
      return r;
    } catch (e) {
      print(e.message, 'err');
      return { status: 'error', error: e.message };
    } finally {
      current = null;
      setPrompt();
    }
  }

  function onData(d) {
    if (!current || d.id !== current.id) return;
    current.output += d.text;
    if (current.output.length > 200_000) current.output = current.output.slice(-200_000);
    const text = d.text.replace(/\n$/, '');
    if (text) print(text, d.stream === 'stderr' ? 'err' : '');
  }

  function prefill(cmd) {
    App.bottom.show('terminal');
    const i = $('#termInput');
    i.value = String(cmd).trim().replace(/\r?\n/g, '; ');
    i.focus();
  }

  function sendToChat() {
    if (!last) return toast('No command output to send.', 'warn');
    App.chat.addAttachment({
      name: `Output: ${last.command.slice(0, 40)}`,
      icon: 'terminal',
      content: `### PowerShell command run (code ${last.code})\n\`\`\`powershell\n${last.command}\n\`\`\`\n### Output\n\`\`\`\n${last.output.slice(-15000) || '(no output)'}\n\`\`\``
    });
    App.ui.showTab('chat');
    $('#input').focus();
  }

  function init(settings) {
    cwd = settings.terminal.startDir || '';
    setPrompt();
    print('PowerShell terminal — every command goes through the safeguard (System32, HKLM, disks… are blocked).', 'sys');
    window.api.ps.onData(onData);

    const input = $('#termInput');
    input.addEventListener('keydown', async (e) => {
      if (e.key === 'Enter') {
        const cmd = input.value.trim();
        if (!cmd) return;
        if (cmd === 'cls' || cmd === 'clear') { out().replaceChildren(); input.value = ''; return; }
        history = history.filter((h) => h !== cmd).concat(cmd).slice(-200);
        localStorage.setItem('termHistory', JSON.stringify(history));
        hIndex = history.length;
        input.value = '';
        await runCommand(cmd, { source: 'user' });
      } else if (e.key === 'ArrowUp') {
        if (hIndex > 0) input.value = history[--hIndex];
        e.preventDefault();
      } else if (e.key === 'ArrowDown') {
        hIndex = Math.min(history.length, hIndex + 1);
        input.value = history[hIndex] || '';
        e.preventDefault();
      } else if (e.key === 'c' && e.ctrlKey && current && input.selectionStart === input.selectionEnd) {
        kill();
      }
    });
    $('#tKill').addEventListener('click', kill);
    $('#tClear').addEventListener('click', () => out().replaceChildren());
    $('#tToChat').addEventListener('click', sendToChat);
    out().addEventListener('click', () => { if (!window.getSelection().toString()) input.focus(); });
  }

  function kill() {
    if (!current) return;
    window.api.ps.kill(current.id);
    print('^C, interrupt requested', 'sys');
  }

  return { init, runCommand, prefill, sendToChat };
})();
