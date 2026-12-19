/* markdown.js — Rendu Markdown sécurisé (marked + DOMPurify) + blocs de code interactifs. */
App.md = (() => {
  const { el, copy } = App.util;
  const RUNNABLE = new Set(['powershell', 'ps1', 'ps', 'pwsh', 'posh']);
  const EXT = { lua: 'lua', javascript: 'js', js: 'js', typescript: 'ts', json: 'json', sql: 'sql', html: 'html', xml: 'xml', css: 'css', powershell: 'ps1', ps1: 'ps1', ini: 'cfg', yaml: 'yml', python: 'py' };

  marked.setOptions({ gfm: true, breaks: false });

  function render(text) {
    const html = marked.parse(String(text || ''));
    return DOMPurify.sanitize(html, { USE_PROFILES: { html: true } });
  }

  /** Sépare les balises <think>…</think> (modèles de raisonnement) du texte de réponse. */
  function splitThink(text) {
    const s = String(text || '');
    const open = s.indexOf('<think>');
    if (open === -1) return { thinking: '', answer: s, thinkingOpen: false };
    const close = s.indexOf('</think>', open);
    if (close === -1) return { thinking: s.slice(open + 7), answer: s.slice(0, open), thinkingOpen: true };
    return { thinking: s.slice(open + 7, close), answer: s.slice(0, open) + s.slice(close + 8), thinkingOpen: false };
  }

  /** Remplace chaque <pre><code> par un bloc avec en-tête (langue, copier, exécuter…). */
  function enhance(root, opts = {}) {
    const streaming = !!opts.streaming;
    for (const code of root.querySelectorAll('pre > code')) {
      const pre = code.parentElement;
      if (pre.parentElement?.classList.contains('codeblock')) continue;
      const langClass = [...code.classList].find((c) => c.startsWith('language-'));
      const lang = langClass ? langClass.slice(9).toLowerCase() : '';
      const raw = code.textContent;

      if (lang && hljs.getLanguage(lang)) hljs.highlightElement(code);
      else if (!streaming && raw.length < 20000) { try { code.innerHTML = hljs.highlightAuto(raw).value; code.classList.add('hljs'); } catch { /* ignore */ } }

      const btn = (icon, label, title, onclick, cls = '') => el('button', { class: cls, title, onclick }, [App.ic(icon), label ? el('span', {}, label) : null]);
      const head = el('div', { class: 'cb-head' }, [el('span', { class: 'lang' }, lang || 'code')]);
      head.append(btn('copy', 'Copier', 'Copier', () => copy(raw)));
      // pas de bouton « Exécuter » sur un appel d'outil de l'agent recopié dans un bloc (ex. fivem_create_prop {…})
      const looksLikeTool = /^\s*[a-z]+_[a-z_]+\s*[{(]/i.test(raw);
      if (RUNNABLE.has(lang) && !looksLikeTool && App.state?.settings?.security?.allowAgentRun !== false) {
        head.append(btn('play', 'Exécuter', 'Exécuter dans le terminal (garde-fou actif)', () => App.terminal.runCommand(raw, { source: 'assistant' }), 'run'));
        head.append(btn('terminal', '', 'Coller dans le terminal sans exécuter', () => App.terminal.prefill(raw)));
      }
      if (lang === 'webtest' && !streaming) {
        head.append(btn('play', 'Lancer le test web', 'Exécuter ce scénario dans Chrome', async (e) => {
          let steps;
          try { steps = JSON.parse(raw); } catch (err) { return App.util.toast(`JSON invalide : ${err.message}`, 'err'); }
          const block = e.target.closest('.codeblock');
          let out = block.nextElementSibling;
          if (!out?.classList.contains('webtest-out')) { out = el('div', { class: 'webtest-out' }); block.after(out); }
          App.web.runSteps(steps, out);
        }, 'run'));
      }
      head.append(btn('save', '', 'Enregistrer dans un fichier', async () => {
        const guess = (raw.split('\n')[0].match(/[\w\-./\\]+\.(lua|js|json|sql|html|css|cfg|ps1|ts|md|yml)\b/) || [])[0];
        const name = guess ? guess.split(/[\\/]/).pop() : `snippet.${EXT[lang] || 'txt'}`;
        try {
          const r = await window.api.files.saveAs(raw, name);
          if (r.ok) App.util.toast(`Enregistré : ${r.path}`, 'ok');
        } catch (e) { App.util.toast(e.message, 'err', 6000); }
      }));

      // Code en arrière-plan : les longs blocs sont repliés, affichés seulement à la demande
      const lines = raw.split('\n').length;
      // code en arrière-plan : tout bloc de plus de 3 lignes est replié (« Afficher le code » pour le voir)
      const collapsed = !opts.expanded && lines > 3; // assistants (traduction, annonces) : le bloc EST la réponse, jamais replié
      const wrap = el('div', { class: `codeblock${collapsed ? ' collapsed' : ''}` });
      if (collapsed) {
        const langEl = head.querySelector('.lang');
        langEl.textContent = `${lang || 'code'} · ${lines} lignes`;
        const toggle = btn('chevron-down', 'Afficher le code', 'Afficher / masquer le code', () => {
          const open = wrap.classList.toggle('collapsed') === false;
          toggle.querySelector('span').textContent = open ? 'Masquer' : 'Afficher le code';
        });
        head.insertBefore(toggle, langEl.nextSibling);
      }
      // assistants : texte à copier → retour à la ligne + nombre RÉEL de caractères (limite Discord 2000)
      if (opts.expanded) {
        const n = [...raw.replace(/\n+$/, '')].length;
        const langEl = head.querySelector('.lang');
        if (langEl) langEl.textContent = `${lang && lang !== 'md' ? lang : 'texte'} · ${n} caractère${n > 1 ? 's' : ''}${n > 2000 ? ' · plus de 2000 (Nitro requis)' : ''}`;
        if (n > 2000) langEl?.classList.add('over');
        wrap.classList.add('wrap');
      }
      pre.replaceWith(wrap);
      wrap.append(head, pre);
    }
    for (const a of root.querySelectorAll('a[href]')) a.setAttribute('target', '_blank');
  }

  return { render, splitThink, enhance };
})();
