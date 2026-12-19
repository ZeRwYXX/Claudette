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
    key: 'ollama', label: 'Ollama (modèles d\'IA locaux)', optional: false,
    async check() {
      const exe = require('./ollama').findOllama();
      return exe ? { status: 'ok', text: exe } : { status: 'absent', text: 'non installé : clique sur la pastille Ollama pour l\'installer' };
    }
  },
  {
    key: 'moe', label: 'Moteur des gros modèles MoE (llama.cpp)', optional: true,
    async check() { return require('./moe').componentStatus(); },
    async repair() { return require('./moe').repairEngine(); }
  },
  {
    key: 'codewalker', label: 'CodeWalker gen9 (retrait des marques des véhicules)', optional: true,
    async check() {
      const D = require('./fivem/debadge');
      D.reset();
      const cw = await D.findCodeWalker();
      return cw ? { status: 'ok', text: cw.dir } : { status: 'absent', text: 'introuvable : range une CodeWalker compilée (gen9) dans Bureau\\CodeWalker\\ ou indique son dossier dans les Paramètres' };
    }
  },
  {
    key: 'python', label: 'Python + Pillow (peinture des atlas de logos)', optional: true,
    async check() {
      const D = require('./fivem/debadge');
      D.reset();
      const py = await D.findPython();
      return py ? { status: 'ok', text: `${py.exe} · Pillow ${py.pillow}` } : { status: 'absent', text: 'introuvable (Python 3 avec Pillow ≥ 11) : les logos mélangés à d\'autres pièces ne pourront pas être peints' };
    }
  }
];

/**
 * Vérifie tous les composants (en parallèle) ; ceux qui sont nécessaires et réparables sont réparés en arrière-plan.
 * @param {(key, state) => void} set  publication de l'état (écran de chargement, pastille, Paramètres)
 */
async function checkAll(set) {
  await Promise.all(COMPONENTS.map(async (c) => {
    set(c.key, { status: 'check', text: 'vérification…', label: c.label, optional: c.optional, pct: null });
    let st;
    try { st = await c.check(); } catch (e) { st = { status: 'erreur', text: e.message }; }
    set(c.key, { ...st, label: c.label, optional: c.optional, pct: null });
    if (st.status === 'erreur' && c.repair) {
      set(c.key, { status: 'install', text: `réparation… (${st.text})`, label: c.label, optional: c.optional, pct: null });
      try {
        await c.repair();
        st = await c.check();
      } catch (e) { st = { status: 'erreur', text: `réparation impossible : ${e.message}` }; }
      set(c.key, { ...st, label: c.label, optional: c.optional, pct: null });
    }
    if (st.status !== 'ok') log.info(`${c.label} : ${st.text}`);
  }));
}

module.exports = { COMPONENTS, checkAll };
