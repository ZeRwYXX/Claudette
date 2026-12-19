/**
 * pc/tools.js — Outils « contrôle du PC » de l'agent.
 * kind 'pcread' : voir (captures, recherche) · kind 'pc' : agir (souris, clavier).
 * Les deux exigent l'interrupteur « Contrôle du PC » (Connecteurs) ; en mode « Demander »,
 * chaque action souris / clavier est validée par l'utilisateur.
 */
const pc = require('./index');

const scr = (a) => (a.screen ?? a.ecran ?? a.display ?? '');
const label = (a) => { try { return `écran ${pc.display(scr(a)).n}`; } catch { return `écran ${scr(a) || '?'}`; } };
const settle = (ms = 450) => new Promise((r) => setTimeout(r, ms));

/** Petite capture après une action, affichée dans le chat (sans analyse : instantané). */
async function after(a) {
  await settle();
  try { const { img } = await pc.capture(scr(a)); return img.resize({ width: 720, quality: 'good' }).toDataURL(); } catch { return null; }
}

const vis = (ctx) => ({ http: require('../ollama').http, signal: ctx.signal });

module.exports = {
  screen_list: {
    kind: 'pcread', label: 'Écrans',
    describe: () => 'liste des écrans',
    async run() {
      return { output: pc.listText(), summary: `${pc.displays().length} écran(s)` };
    }
  },

  screen_look: {
    kind: 'pcread', label: 'Regarde l\'écran',
    describe: (a) => label(a),
    async run(a, ctx) {
      const r = await pc.look(scr(a), a.question, vis(ctx));
      return { output: `Écran ${r.d.n} (${r.d.phys.width}x${r.d.phys.height}) :\n${r.text}`, summary: 'analysé', image: r.image };
    }
  },

  screen_find: {
    kind: 'pcread', label: 'Cherche à l\'écran',
    describe: (a) => `« ${a.target} » (${label(a)})`,
    async run(a, ctx) {
      if (!a.target) throw new Error('target : élément à trouver (ex. « bouton Enregistrer »)');
      const r = await pc.find(scr(a), a.target, { ...vis(ctx), onStage: (s) => ctx.emit({ type: 'stage_text', text: s }) });
      if (!r.hit) return { output: `« ${a.target} » introuvable sur l'écran ${r.d.n} (analyse rapide puis approfondie). Vérifie avec screen_look ce qui est affiché.`, summary: 'introuvable', image: r.image };
      return { output: `« ${a.target} » trouvé sur l'écran ${r.d.n} en x=${r.hit.x}, y=${r.hit.y} (${r.hit.label || ''}, confiance ${r.hit.confidence}, analyse ${r.pass}).`, summary: `(${r.hit.x}, ${r.hit.y})`, image: r.image };
    }
  },

  screen_click: {
    kind: 'pc', label: 'Clique sur',
    describe: (a) => `« ${a.target} » (${label(a)})`,
    preview: (a) => ({ title: `Cliquer sur « ${a.target} »`, body: `${label(a)} · ${a.double ? 'double clic' : a.button === 'right' ? 'clic droit' : 'clic gauche'}\nL'élément est d'abord cherché à l'écran (analyse rapide, puis approfondie si besoin).` }),
    validate: (a) => { if (!a.target) throw new Error('target requis'); return true; },
    async run(a, ctx) {
      const r = await pc.find(scr(a), a.target, { ...vis(ctx), onStage: (s) => ctx.emit({ type: 'stage_text', text: s }) });
      if (!r.hit) return { output: `« ${a.target} » introuvable à l'écran : aucun clic effectué.`, summary: 'introuvable', image: r.image };
      const msg = await pc.click(scr(a), r.hit.x, r.hit.y, { button: a.button, double: a.double });
      return { output: `${msg} (« ${a.target} » trouvé, analyse ${r.pass}).`, summary: `(${r.hit.x}, ${r.hit.y})`, image: await after(a) };
    }
  },

  mouse_click: {
    kind: 'pc', label: 'Clic',
    describe: (a) => `(${a.x}, ${a.y}) ${label(a)}`,
    preview: (a) => ({ title: `Clic ${a.double ? 'double' : a.button || 'gauche'} en (${a.x}, ${a.y})`, body: label(a) }),
    validate: (a) => { pc.display(scr(a)); return true; },
    async run(a) {
      const msg = await pc.click(scr(a), a.x, a.y, { button: a.button, double: a.double });
      return { output: msg, summary: 'cliqué', image: await after(a) };
    }
  },

  mouse_move: {
    kind: 'pc', label: 'Souris',
    describe: (a) => `(${a.x}, ${a.y}) ${label(a)}`,
    preview: (a) => ({ title: `Déplacer la souris en (${a.x}, ${a.y})`, body: label(a) }),
    async run(a) { return { output: await pc.move(scr(a), a.x, a.y), summary: 'déplacée' }; }
  },

  mouse_drag: {
    kind: 'pc', label: 'Glisser',
    describe: (a) => `(${a.x}, ${a.y}) → (${a.x2}, ${a.y2})`,
    preview: (a) => ({ title: 'Glisser-déposer', body: `${label(a)} : (${a.x}, ${a.y}) → (${a.x2}, ${a.y2})` }),
    async run(a) { return { output: await pc.drag(scr(a), a.x, a.y, a.x2, a.y2), summary: 'glissé', image: await after(a) }; }
  },

  mouse_scroll: {
    kind: 'pc', label: 'Défilement',
    describe: (a) => `${a.amount} cran(s)`,
    preview: (a) => ({ title: `Faire défiler (${a.amount})`, body: 'positif = vers le haut, négatif = vers le bas' }),
    async run(a) { return { output: await pc.scroll(a.amount), summary: 'ok', image: await after(a) }; }
  },

  key_type: {
    kind: 'pc', label: 'Saisie',
    describe: (a) => `${String(a.text || '').slice(0, 40)}${String(a.text || '').length > 40 ? '…' : ''}`,
    preview: (a) => ({ title: 'Taper du texte au clavier', body: String(a.text || '').slice(0, 2000) }),
    validate: (a) => {
      if (/mot de passe|password|passwd|\b\d{13,19}\b/i.test(String(a.text || ''))) throw new Error('Saisie refusée : mot de passe ou numéro sensible (à taper toi-même).');
      return true;
    },
    async run(a) { return { output: await pc.typeText(a.text), summary: `${String(a.text).length} car.`, image: await after(a) }; }
  },

  key_press: {
    kind: 'pc', label: 'Touches',
    describe: (a) => String(a.keys || ''),
    preview: (a) => ({ title: `Appuyer sur ${a.keys}`, body: 'Raccourci clavier envoyé à la fenêtre active.' }),
    async run(a) { return { output: await pc.pressKeys(a.keys), summary: 'ok', image: await after(a) }; }
  }
};
