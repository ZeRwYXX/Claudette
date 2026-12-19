/**
 * checkpoints.js — Sauvegardes avant modification (comme les checkpoints de Claude Code).
 *
 * Avant que l'agent écrive un fichier, son contenu d'origine est copié dans
 * userData/checkpoints/<requête>/ (ou noté « absent » s'il n'existait pas).
 * restore(<requête>) remet tous les fichiers dans l'état d'avant la réponse.
 */
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const log = require('./logger').scope('sauvegarde');

const root = () => path.join(app.getPath('userData'), 'checkpoints');
const dirOf = (id) => {
  if (!/^[a-z0-9-]{4,80}$/i.test(String(id))) throw new Error('Identifiant de sauvegarde invalide');
  return path.join(root(), id);
};

function readIndex(id) {
  try { return JSON.parse(fs.readFileSync(path.join(dirOf(id), 'index.json'), 'utf8')); } catch { return { id, created: Date.now(), files: [] }; }
}

function writeIndex(id, idx) {
  fs.mkdirSync(dirOf(id), { recursive: true });
  fs.writeFileSync(path.join(dirOf(id), 'index.json'), JSON.stringify(idx, null, 2));
}

/** À appeler AVANT d'écrire `file` pendant la requête `id` (une seule sauvegarde par fichier et par requête). */
function snap(id, file) {
  if (!id) return;
  const abs = path.resolve(file);
  const idx = readIndex(id);
  if (idx.files.some((f) => f.path.toLowerCase() === abs.toLowerCase())) return;
  let backup = null;
  try {
    if (fs.statSync(abs).isFile()) {
      backup = `${idx.files.length}_${path.basename(abs)}`;
      fs.mkdirSync(dirOf(id), { recursive: true });
      fs.copyFileSync(abs, path.join(dirOf(id), backup));
    }
  } catch { /* fichier inexistant : sera supprimé à la restauration */ }
  idx.files.push({ path: abs, backup, at: Date.now() });
  writeIndex(id, idx);
}

function list(id) {
  return readIndex(id).files.map((f) => ({ path: f.path, existed: !!f.backup }));
}

/** Restaure l'état d'avant la requête (ordre inverse). */
function restore(id) {
  const idx = readIndex(id);
  const done = [];
  for (const f of [...idx.files].reverse()) {
    try {
      if (f.backup) {
        fs.mkdirSync(path.dirname(f.path), { recursive: true });
        fs.copyFileSync(path.join(dirOf(id), f.backup), f.path);
        done.push({ path: f.path, action: 'restauré' });
      } else if (fs.existsSync(f.path)) {
        fs.rmSync(f.path, { force: true });
        done.push({ path: f.path, action: 'supprimé (créé par l\'agent)' });
      }
    } catch (e) {
      done.push({ path: f.path, action: `échec : ${e.message}` });
    }
  }
  idx.restoredAt = Date.now();
  writeIndex(id, idx);
  log.warn(`Restauration ${id} : ${done.length} fichier(s) remis dans leur état d'origine.`);
  return { ok: true, files: done };
}

/** Nettoyage des sauvegardes de plus de 30 jours. */
function prune(days = 30) {
  try {
    for (const d of fs.readdirSync(root())) {
      const p = path.join(root(), d);
      if (Date.now() - fs.statSync(p).mtimeMs > days * 86400000) fs.rmSync(p, { recursive: true, force: true });
    }
  } catch { /* rien à nettoyer */ }
}

module.exports = { snap, list, restore, prune };
