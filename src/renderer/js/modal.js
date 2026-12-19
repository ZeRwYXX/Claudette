/* modal.js — Boîtes de dialogue (confirmation, alerte, formulaire). */
App.modal = (() => {
  const { el, $ } = App.util;

  function open({ title, icon = 'info', body, kind = '', buttons = [] }) {
    return new Promise((resolve) => {
      const close = (v) => { back.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
      const onKey = (e) => { if (e.key === 'Escape') close(null); };
      const foot = el('footer', {}, buttons.map((b) => el('button', {
        class: `btn ${b.class || ''}`,
        onclick: () => close(b.value !== undefined ? b.value : b.collect?.())
      }, [b.icon ? App.ic(b.icon) : null, el('span', {}, b.label)])));
      const box = el('div', { class: `modal ${kind}` }, [el('header', {}, [App.ic(icon), el('span', {}, title)]), el('div', { class: 'body' }, body), foot]);
      const back = el('div', { class: 'modal-back', onclick: (e) => { if (e.target === back) close(null); } }, box);
      $('#modalRoot').append(back);
      document.addEventListener('keydown', onKey);
      (box.querySelector('input, textarea') || foot.lastChild)?.focus();
    });
  }

  const confirm = ({ title, body, kind = 'warn', ok = 'Confirmer', okClass = 'danger', icon = 'alert', cancel = 'Annuler' }) =>
    open({ title, body, kind, icon, buttons: [{ label: cancel, class: 'ghost', value: false }, { label: ok, class: okClass, value: true }] }).then(Boolean);

  const alert = ({ title, body, kind = '', icon = 'info' }) => open({ title, body, kind, icon, buttons: [{ label: 'OK', class: 'primary', value: true }] });

  /** Vérification visuelle d'une commande par le garde-fou (terminal). */
  function guardDialog(command, verdict) {
    const blocked = verdict.level === 'blocked';
    const body = el('div', {}, [
      el('p', {}, blocked
        ? 'Cette commande touche une zone interdite. Elle ne sera pas exécutée.'
        : 'Cette commande est jugée critique. Vérifie-la avant de l\'exécuter :'),
      el('ul', { class: 'reasons' }, verdict.reasons.map((r) => el('li', {}, r))),
      el('pre', {}, el('code', { class: 'hljs', html: hljs.highlight(command, { language: 'powershell', ignoreIllegals: true }).value }))
    ]);
    if (blocked) return alert({ title: 'Commande bloquée par le garde-fou', body, kind: 'danger', icon: 'lock' }).then(() => false);
    return confirm({ title: 'Validation requise', body, ok: 'Exécuter quand même', icon: 'shield' });
  }

  return { open, confirm, alert, guardDialog };
})();
