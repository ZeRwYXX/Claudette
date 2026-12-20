/**
 * pc/tools.js — Outils « contrôle du PC » de l'agent.
 * kind 'pcread' : voir (captures, recherche) · kind 'pc' : agir (souris, clavier).
 * Les deux exigent l'interrupteur « Contrôle du PC » (Connecteurs) ; en mode « Demander »,
 * chaque action souris / clavier est validée par l'utilisateur.
 */
const pc = require('./index');

const scr = (a) => (a.screen ?? a.ecran ?? a.display ?? '');
const label = (a) => { try { return `screen ${pc.display(scr(a)).n}`; } catch { return `screen ${scr(a) || '?'}`; } };
const settle = (ms = 450) => new Promise((r) => setTimeout(r, ms));

/** Petite capture après une action, affichée dans le chat (sans analyse : instantané). */
async function after(a) {
  await settle();
  try { const { img } = await pc.capture(scr(a)); return img.resize({ width: 720, quality: 'good' }).toDataURL(); } catch { return null; }
}

const vis = (ctx) => ({ http: require('../ollama').http, signal: ctx.signal });

module.exports = {
  screen_list: {
    kind: 'pcread', label: 'Screens',
    describe: () => 'list of screens',
    async run() {
      return { output: pc.listText(), summary: `${pc.displays().length} screen(s)` };
    }
  },

  screen_look: {
    kind: 'pcread', label: 'Look at the screen',
    describe: (a) => label(a),
    async run(a, ctx) {
      const r = await pc.look(scr(a), a.question, vis(ctx));
      return { output: `Screen ${r.d.n} (${r.d.phys.width}x${r.d.phys.height}):\n${r.text}`, summary: 'analysed', image: r.image };
    }
  },

  screen_find: {
    kind: 'pcread', label: 'Search the screen',
    describe: (a) => `« ${a.target} » (${label(a)})`,
    async run(a, ctx) {
      if (!a.target) throw new Error('target: element to find (e.g. “Save button”)');
      const r = await pc.find(scr(a), a.target, { ...vis(ctx), onStage: (s) => ctx.emit({ type: 'stage_text', text: s }) });
      if (!r.hit) return { output: `“${a.target}” not found on screen ${r.d.n} (quick then deeper analysis). Check what's shown with screen_look.`, summary: 'not found', image: r.image };
      return { output: `“${a.target}” found on screen ${r.d.n} at x=${r.hit.x}, y=${r.hit.y} (${r.hit.label || ''}, confidence ${r.hit.confidence}, analysis ${r.pass}).`, summary: `(${r.hit.x}, ${r.hit.y})`, image: r.image };
    }
  },

  screen_click: {
    kind: 'pc', label: 'Click on',
    describe: (a) => `« ${a.target} » (${label(a)})`,
    preview: (a) => ({ title: `Click “${a.target}”`, body: `${label(a)} · ${a.double ? 'double click' : a.button === 'right' ? 'right click' : 'left click'}\nThe element is first searched for on screen (quick analysis, then deeper if needed).` }),
    validate: (a) => { if (!a.target) throw new Error('target required'); return true; },
    async run(a, ctx) {
      const r = await pc.find(scr(a), a.target, { ...vis(ctx), onStage: (s) => ctx.emit({ type: 'stage_text', text: s }) });
      if (!r.hit) return { output: `“${a.target}” not found on screen: no click made.`, summary: 'not found', image: r.image };
      const msg = await pc.click(scr(a), r.hit.x, r.hit.y, { button: a.button, double: a.double });
      return { output: `${msg} (“${a.target}” found, analysis ${r.pass}).`, summary: `(${r.hit.x}, ${r.hit.y})`, image: await after(a) };
    }
  },

  mouse_click: {
    kind: 'pc', label: 'Click',
    describe: (a) => `(${a.x}, ${a.y}) ${label(a)}`,
    preview: (a) => ({ title: `Click ${a.double ? 'double' : a.button || 'left'} at (${a.x}, ${a.y})`, body: label(a) }),
    validate: (a) => { pc.display(scr(a)); return true; },
    async run(a) {
      const msg = await pc.click(scr(a), a.x, a.y, { button: a.button, double: a.double });
      return { output: msg, summary: 'clicked', image: await after(a) };
    }
  },

  mouse_move: {
    kind: 'pc', label: 'Mouse',
    describe: (a) => `(${a.x}, ${a.y}) ${label(a)}`,
    preview: (a) => ({ title: `Move the mouse to (${a.x}, ${a.y})`, body: label(a) }),
    async run(a) { return { output: await pc.move(scr(a), a.x, a.y), summary: 'moved' }; }
  },

  mouse_drag: {
    kind: 'pc', label: 'Drag',
    describe: (a) => `(${a.x}, ${a.y}) → (${a.x2}, ${a.y2})`,
    preview: (a) => ({ title: 'Drag and drop', body: `${label(a)} : (${a.x}, ${a.y}) → (${a.x2}, ${a.y2})` }),
    async run(a) { return { output: await pc.drag(scr(a), a.x, a.y, a.x2, a.y2), summary: 'dragged', image: await after(a) }; }
  },

  mouse_scroll: {
    kind: 'pc', label: 'Scroll',
    describe: (a) => `${a.amount} notch(es)`,
    preview: (a) => ({ title: `Scroll (${a.amount})`, body: 'positive = up, negative = down' }),
    async run(a) { return { output: await pc.scroll(a.amount), summary: 'ok', image: await after(a) }; }
  },

  key_type: {
    kind: 'pc', label: 'Input',
    describe: (a) => `${String(a.text || '').slice(0, 40)}${String(a.text || '').length > 40 ? '…' : ''}`,
    preview: (a) => ({ title: 'Type text on the keyboard', body: String(a.text || '').slice(0, 2000) }),
    validate: (a) => {
      if (/mot de passe|password|passwd|\b\d{13,19}\b/i.test(String(a.text || ''))) throw new Error('Input refused: password or sensitive number (type it yourself).');
      return true;
    },
    async run(a) { return { output: await pc.typeText(a.text), summary: `${String(a.text).length} car.`, image: await after(a) }; }
  },

  key_press: {
    kind: 'pc', label: 'Touches',
    describe: (a) => String(a.keys || ''),
    preview: (a) => ({ title: `Press ${a.keys}`, body: 'Keyboard shortcut sent to the active window.' }),
    async run(a) { return { output: await pc.pressKeys(a.keys), summary: 'ok', image: await after(a) }; }
  }
};
