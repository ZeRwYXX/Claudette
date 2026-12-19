/**
 * netfs.js — Accès disque protégé contre les lecteurs réseau qui ne répondent plus (P:\ via SMB).
 *
 * Un lecteur réseau figé bloque une lecture pour toujours : sans garde-fou, le chat reste sur
 * « Connexion au modèle » et l'application ne se ferme plus. Ici chaque accès a un délai ; au-delà,
 * le lecteur est marqué injoignable pendant 60 s (plus aucune lecture n'y est lancée) et on continue sans lui.
 */
const fs = require('fs/promises');
const path = require('path');
const log = require('./logger').scope('disque');

const TIMEOUT = Symbol('timeout');
const down = new Map(); // racine (ex. « P:\ ») -> date de fin d'exclusion

const rootOf = (p) => path.parse(path.resolve(String(p || '.'))).root.toUpperCase();

function isDown(p) {
  return (down.get(rootOf(p)) || 0) > Date.now();
}

/** Exécute fn() (accès disque sur p) avec un délai ; renvoie fallback si erreur, délai dépassé ou lecteur injoignable. */
async function guard(p, fn, fallback, ms = 3000) {
  const root = rootOf(p);
  if (isDown(p)) return fallback;
  let timer;
  const late = new Promise((res) => { timer = setTimeout(() => res(TIMEOUT), ms); });
  try {
    const v = await Promise.race([Promise.resolve().then(fn), late]);
    if (v === TIMEOUT) {
      down.set(root, Date.now() + 60_000);
      log.warn(`Lecteur ${root} ne répond pas (plus de ${ms / 1000} s) : ignoré pendant 60 s.`);
      return fallback;
    }
    return v;
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

const exists = (p, ms) => guard(p, () => fs.stat(p).then(() => true), false, ms);
const readText = (p, ms) => guard(p, () => fs.readFile(p, 'utf8'), null, ms);
const readDir = (p, ms) => guard(p, () => fs.readdir(p, { withFileTypes: true }), [], ms);

module.exports = { guard, exists, readText, readDir, isDown, rootOf };
