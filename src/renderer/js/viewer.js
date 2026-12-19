/* viewer.js — Aperçu / édition d'un fichier du projet. */
App.viewer = (() => {
  const { $, toast } = App.util;
  let file = null;
  let editing = false;

  async function open(p) {
    try {
      file = await window.api.files.read(p);
    } catch (e) { return toast(e.message, 'err', 6000); }
    editing = false;
    $('#viewerTitle').textContent = file.name;
    $('#viewerPath').textContent = file.path;
    renderCode();
    App.ui.showTab('viewer');
  }

  function renderCode() {
    const code = $('#viewerCode');
    const lang = hljs.getLanguage(file.lang) ? file.lang : 'plaintext';
    code.className = 'hljs';
    code.innerHTML = file.content.length < 400_000
      ? hljs.highlight(file.content, { language: lang, ignoreIllegals: true }).value
      : App.util.esc(file.content);
    $('#viewerEdit').classList.add('hidden');
    $('.viewer-code').classList.remove('hidden');
    $('#vEdit span').textContent = 'Éditer';
    $('#vSave').classList.add('hidden');
  }

  function toggleEdit() {
    if (!file) return;
    editing = !editing;
    if (editing) {
      const ta = $('#viewerEdit');
      ta.value = file.content;
      ta.classList.remove('hidden');
      $('.viewer-code').classList.add('hidden');
      $('#vEdit span').textContent = 'Aperçu';
      $('#vSave').classList.remove('hidden');
      ta.focus();
    } else {
      file.content = $('#viewerEdit').value;
      renderCode();
    }
  }

  async function save() {
    if (!file || !editing) return;
    const content = $('#viewerEdit').value;
    try {
      await window.api.files.write(file.path, content);
      file.content = content;
      toast(`Enregistré (${file.name}), copie .bak créée`, 'ok');
    } catch (e) { toast(e.message, 'err', 6000); }
  }

  function init() {
    $('#vEdit').addEventListener('click', toggleEdit);
    $('#vSave').addEventListener('click', save);
    $('#vAttach').addEventListener('click', () => file && App.chat.addAttachment({ name: file.name, icon: 'file-code', content: App.chat.fileBlock(file) }));
    $('#vAsk').addEventListener('click', () => {
      if (!file) return;
      App.chat.addAttachment({ name: file.name, icon: 'file-code', content: App.chat.fileBlock(file) });
      App.ui.showTab('chat');
      $('#input').value = `Analyse ${file.name} : bugs, failles de sécurité (events non validés), problèmes de performance. Propose les correctifs.`;
      $('#input').focus();
    });
    $('#vExternal').addEventListener('click', () => file && window.api.files.openExternal(file.path));
    $('#viewerClose').addEventListener('click', (e) => {
      e.stopPropagation();
      file = null;
      App.ui.showTab('chat');
    });
    $('#viewerEdit').addEventListener('keydown', (e) => {
      if (e.key === 's' && e.ctrlKey) { e.preventDefault(); save(); }
      if (e.key === 'Tab') {
        e.preventDefault();
        const t = e.target;
        const [s, en] = [t.selectionStart, t.selectionEnd];
        t.value = t.value.slice(0, s) + '    ' + t.value.slice(en);
        t.selectionStart = t.selectionEnd = s + 4;
      }
    });
  }

  return { init, open };
})();
