/* assist.js — Espace « Chat » : assistants personnalisables (Traduction anglais, Annonces Discord, Assistant)
 * + bascule Chat / Code de la barre de titre. Chaque assistant a une fiche « à retenir » (ex. tes préférences)
 * prise en compte à chaque message tant que la case du composer est cochée (cochée par défaut). */
App.assist = (() => {
  const { $, $$, el, toast, cleanErr } = App.util;
  let items = [];

  const SUGGEST = {
    normal: [
      ['message', 'Rédiger', 'Aide-moi à rédiger un message clair et poli pour '],
      ['calculator', 'Calculer', 'Calcule précisément : '],
      ['image', 'Analyser une image', 'Analyse cette image en détail (je la joins avec le +).']
    ],
    traduction: [
      ['globe', 'Exemple', 'Bonjour à tous, le serveur rouvre ce soir à 21 h avec plein de nouveautés !']
    ],
    discord: [
      ['megaphone', 'Ouverture / mise à jour', 'Annonce la mise à jour 2.0 du serveur ce samedi à 21 h : nouveaux métiers, nouvelle map, corrections. Mentionne @everyone.'],
      ['sparkle', 'Événement', 'Annonce un événement course de voitures dimanche 18 h, inscriptions dans le salon #courses, récompenses pour le top 3.'],
      ['shield', 'Règlement', 'Écris une annonce pour rappeler les règles principales du serveur (fair-play, pas de freekill, respect du staff).']
    ]
  };

  const iconOf = (id) => items.find((a) => a.id === id)?.icon || 'sparkle';
  // liste pas encore chargée (démarrage) : un assistant neutre, jamais undefined
  const FALLBACK = { id: 'normal', name: 'Assistant', icon: 'message', description: '', useProfile: true, profile: '' };
  const get = (id) => items.find((a) => a.id === id) || items[0] || { ...FALLBACK, id: id || 'normal' };

  async function refresh() {
    try { items = await window.api.assistants.list(); } catch (e) { toast(cleanErr(e), 'err'); }
    render();
    const cur = App.chat.current?.();
    if (cur?.assistant) {
      applyComposer(cur);
      if (!cur.messages.length) App.chat.rerender?.();
    }
  }

  function render() {
    const cur = App.chat.current?.()?.assistant;
    $('#assistantList').replaceChildren(...items.map((a) => el('li', {
      class: a.id === cur ? 'active' : '',
      title: a.description || a.name,
      onclick: () => open(a.id)
    }, [
      App.ic(a.icon || 'sparkle'),
      el('span', { class: 't' }, a.name),
      el('button', { class: 'edit', title: 'Personnaliser', onclick: (e) => { e.stopPropagation(); edit(a.id); } }, App.ic('pencil'))
    ])));
  }

  /** Nouvelle conversation avec un assistant. */
  function open(id) {
    if ((App.state.space || 'code') !== 'chat') setSpace('chat', { silent: true });
    App.state.assistant = id;
    localStorage.setItem('assistant', id);
    App.chat.newSession({ space: 'chat', assistant: id });
  }

  /** Met le composer aux couleurs de l'assistant de la session affichée. */
  function applyComposer(session) {
    const a = session?.assistant ? get(session.assistant) : null;
    const input = $('#input');
    if (a) {
      input.placeholder = a.placeholder || `Écris à ${a.name}…`;
      const pill = $('#profilePill');
      pill.classList.toggle('hidden', a.useProfile === false);
      $('#profileLabel').textContent = 'Ma fiche';
      pill.title = `${a.profileLabel || 'Fiche'} : ${String(a.profile || '').trim() ? 'prise en compte' : 'vide (clique le crayon de l\'assistant pour la remplir)'}`;
      pill.classList.toggle('empty', !String(a.profile || '').trim());
    } else {
      input.placeholder = App.chat.placeholder ? App.chat.placeholder() : 'Demande une modification, un script, un débogage… l\'agent agit directement sur ton serveur';
    }
    render();
  }

  function welcome(session) {
    const a = get(session.assistant);
    return el('div', { class: 'welcome' }, [
      el('div', { class: 'mark as-mark' }, App.ic(a.icon || 'sparkle')),
      el('h1', {}, a.name),
      el('p', {}, a.description || ''),
      el('div', { class: 'suggestions' }, (SUGGEST[a.id] || []).map(([icon, t, p]) => el('button', {
        onclick: () => { $('#input').value = p; $('#input').dispatchEvent(new Event('input')); $('#input').focus(); }
      }, [App.ic(icon), el('div', {}, [el('b', {}, t), p.length > 95 ? p.slice(0, 95) + '…' : p])])))
    ]);
  }

  /** Éditeur : nom, instructions, fiche à retenir, case « prise en compte par défaut ». */
  async function edit(id) {
    const isNew = !id;
    const a = isNew
      ? { id: `as_${Date.now().toString(36)}`, name: '', icon: 'sparkle', description: '', system: '', profile: '', profileLabel: 'À retenir sur moi', useProfile: true, placeholder: '' }
      : { ...get(id) };
    const f = {
      name: el('input', { class: 'input', value: a.name, placeholder: 'Nom de l\'assistant' }),
      description: el('input', { class: 'input', value: a.description || '', placeholder: 'À quoi il sert (affiché à l\'accueil)' }),
      icon: el('select', { class: 'select' }, ['sparkle', 'message', 'speaker', 'globe', 'megaphone', 'calculator', 'brain', 'image', 'book', 'zap', 'gamepad', 'shield', 'activity', 'pencil'].map((ic) => el('option', { value: ic, selected: ic === a.icon }, ic))),
      system: el('textarea', { class: 'input', rows: 9, placeholder: 'Comment il doit se comporter, son expertise, le format de ses réponses…' }, a.system || ''),
      profileLabel: el('input', { class: 'input', value: a.profileLabel || '', placeholder: 'Titre de la fiche (ex. Mes préférences)' }),
      profile: el('textarea', { class: 'input', rows: 7, placeholder: 'Ce qu\'il doit toujours savoir sur toi' }, a.profile || ''),
      useProfile: el('input', { type: 'checkbox', checked: a.useProfile !== false })
    };
    const row = (label, node, hint) => el('label', { class: 'as-field' }, [el('span', {}, label), node, hint ? el('small', {}, hint) : null]);
    const body = el('div', { class: 'as-editor' }, [
      el('div', { class: 'as-row' }, [row('Nom', f.name), row('Icône', f.icon)]),
      row('Description', f.description),
      row('Instructions', f.system, 'Tu peux tout personnaliser. Les outils (calcul exact, analyse d\'image, recherche web, mémoire) sont ajoutés automatiquement.'),
      row('Titre de la fiche', f.profileLabel),
      row('Fiche à retenir', f.profile, 'Prise en compte à chaque message. L\'assistant la complète aussi tout seul quand tu lui annonces un changement (« j\'ai acheté… »).'),
      el('label', { class: 'as-check' }, [f.useProfile, el('span', {}, 'Utiliser une fiche pour cet assistant (case « ' + 'Ma fiche' + ' » cochée par défaut dans la conversation)')])
    ]);
    const buttons = [];
    if (!isNew) buttons.push({ label: a.builtin ? 'Réglages d\'origine' : 'Supprimer', class: 'ghost danger-text', value: 'del', icon: a.builtin ? 'refresh' : 'trash' });
    buttons.push({ label: 'Annuler', class: 'ghost', value: null }, { label: 'Enregistrer', class: 'primary', value: 'save', icon: 'save' });
    const res = await App.modal.open({ title: isNew ? 'Nouvel assistant' : `Personnaliser · ${a.name}`, icon: a.icon || 'sparkle', body, kind: 'wide', buttons });
    try {
      if (res === 'del') {
        if (a.builtin) await window.api.assistants.reset(a.id);
        else {
          if (!(await App.modal.confirm({ title: 'Supprimer l\'assistant ?', icon: 'trash', body: el('p', {}, `« ${a.name} » sera supprimé (ses conversations restent).`), ok: 'Supprimer' }))) return;
          await window.api.assistants.remove(a.id);
        }
        toast(a.builtin ? 'Réglages d\'origine rétablis (fiche conservée).' : 'Assistant supprimé.', 'ok');
      } else if (res === 'save') {
        const name = f.name.value.trim();
        if (!name) return toast('Donne un nom à l\'assistant.', 'warn');
        await window.api.assistants.save({
          ...a, name, icon: f.icon.value, description: f.description.value.trim(), system: f.system.value.trim() || 'Tu es un assistant utile. Réponds en français.',
          profileLabel: f.profileLabel.value.trim(), profile: f.profile.value, useProfile: f.useProfile.checked
        });
        toast('Assistant enregistré.', 'ok');
        if (isNew) { await refresh(); return open(a.id); }
      } else return;
      await refresh();
      applyComposer(App.chat.current?.());
      if (!App.chat.current?.()?.messages?.length) App.chat.rerender?.();
    } catch (e) { toast(cleanErr(e), 'err'); }
  }

  /** Bascule Chat / Code (comme l'app Claude) : chaque espace garde ses conversations. */
  function setSpace(space, { silent = false } = {}) {
    App.state.space = space === 'chat' ? 'chat' : 'code';
    localStorage.setItem('space', App.state.space);
    document.body.classList.toggle('space-chat', App.state.space === 'chat');
    document.body.classList.toggle('space-code', App.state.space === 'code');
    $$('#spaceSwitch button').forEach((b) => b.classList.toggle('active', b.dataset.space === App.state.space));
    if (silent) return;
    const cur = App.chat.current?.();
    if (!cur || (cur.space || 'code') !== App.state.space) {
      App.chat.newSession(App.state.space === 'chat' ? { space: 'chat', assistant: App.state.assistant || 'normal' } : { space: 'code' });
    } else App.sidebar.renderSessions();
  }

  function init() {
    App.state.space = localStorage.getItem('space') || 'code';
    App.state.assistant = localStorage.getItem('assistant') || 'normal';
    $$('#spaceSwitch button').forEach((b) => b.addEventListener('click', () => setSpace(b.dataset.space)));
    $('#assistantNew').addEventListener('click', () => edit(null));
    setSpace(App.state.space, { silent: true });
    refresh();
  }

  /** Événement du modèle : la fiche a été complétée (« remember »). */
  function onProfile(id, profile) {
    const a = items.find((x) => x.id === id);
    if (a) a.profile = profile;
    applyComposer(App.chat.current?.());
  }

  return { init, refresh, render, open, edit, get, iconOf, welcome, applyComposer, setSpace, onProfile, list: () => items };
})();
