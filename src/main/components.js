/**
 * components.js — Composants externes vérifiés à CHAQUE ouverture de Claudette (et sur « Vérifier / réparer »).
 *
 * Liste EXTENSIBLE : un nouveau composant = une entrée dans COMPONENTS (clé, nom, facultatif ?, check, repair?).
 * Rien n'est mis en cache d'une ouverture à l'autre : un outil apparu entre-temps (CodeWalker copiée sur le Bureau,
 * Python installé, Ollama ajouté…) est trouvé tout seul, un outil disparu est signalé.
 *
 * check()  → { status: 'ok' | 'absent' | 'erreur', text }   (absent = pas installé ; erreur = installé mais cassé)
 * repair() → réparation / installation automatique (facultative) quand le composant est nécessaire
 */
const fs = require('fs');
const path = require('path');
const log = require('./logger').scope('composants');

const COMPONENTS = [
  {
    key: 'ollama', label: 'Ollama (local AI models)', optional: false,
    async check() {
      const exe = require('./ollama').findOllama();
      return exe ? { status: 'ok', text: exe } : { status: 'absent', text: 'not installed: click the Ollama badge to install it' };
    }
  },
  {
    key: 'moe', label: 'Engine for large MoE models (llama.cpp)', optional: true,
    async check() { return require('./moe').componentStatus(); },
    async repair() { return require('./moe').repairEngine(); }
  },
  {
    key: 'codewalker', label: 'CodeWalker gen9 (vehicle brand removal)', optional: true,
    async check() {
      const D = require('./fivem/debadge');
      D.reset();
      const cw = await D.findCodeWalker();
      return cw ? { status: 'ok', text: cw.dir } : { status: 'absent', text: 'not found: put a compiled CodeWalker (gen9) in Desktop\\CodeWalker\\ or set its folder in Settings' };
    }
  },
  {
    key: 'python', label: 'Python + Pillow (painting logo atlases)', optional: true,
    async check() {
      const D = require('./fivem/debadge');
      D.reset();
      const py = await D.findPython();
      return py ? { status: 'ok', text: `${py.exe} · Pillow ${py.pillow}` } : { status: 'absent', text: 'not found (Python 3 with Pillow ≥ 11): logos mixed with other parts can\'t be painted' };
    }
  }
];

/**
 * Vérifie tous les composants (en parallèle) ; ceux qui sont nécessaires et réparables sont réparés en arrière-plan.
 * @param {(key, state) => void} set  publication de l'état (écran de chargement, pastille, Paramètres)
 */
async function checkAll(set) {
  await Promise.all(COMPONENTS.map(async (c) => {
    set(c.key, { status: 'check', text: 'checking…', label: c.label, optional: c.optional, pct: null });
    let st;
    try { st = await c.check(); } catch (e) { st = { status: 'error', text: e.message }; }
    set(c.key, { ...st, label: c.label, optional: c.optional, pct: null });
    if (st.status === 'error' && c.repair) {
      set(c.key, { status: 'install', text: `repairing… (${st.text})`, label: c.label, optional: c.optional, pct: null });
      try {
        await c.repair();
        st = await c.check();
      } catch (e) { st = { status: 'error', text: `can't repair: ${e.message}` }; }
      set(c.key, { ...st, label: c.label, optional: c.optional, pct: null });
    }
    if (st.status !== 'ok') log.info(`${c.label} : ${st.text}`);
  }));
}

module.exports = { COMPONENTS, checkAll };
