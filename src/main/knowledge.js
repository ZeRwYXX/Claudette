/**
 * knowledge.js — Base de connaissances du projet (équivalent d'un CLAUDE.md).
 *
 * Sources (Paramètres → Connaissances) : fichiers Markdown, lus EN DIRECT à chaque requête
 * (la doc de la base reste donc à jour sans rien faire). Par défaut : le README de la base ZOX.
 * - summary() : sommaire + règles clés, injecté dans le prompt système (compact)
 * - query(q)  : sections pertinentes complètes, via l'outil read_docs de l'agent
 */
const fs = require('fs/promises');
const path = require('path');
const settings = require('./settings');
const log = require('./logger').scope('docs');

let cache = { key: '', sections: [] };

async function load() {
  const srcs = (settings.get().knowledge?.files || []).filter(Boolean);
  // lecteur réseau figé : on garde la dernière version connue au lieu de bloquer le chat
  const netfs = require('./netfs');
  const stats = await Promise.all(srcs.map((f) => netfs.guard(f, () => fs.stat(f).then((s) => `${f}:${s.mtimeMs}`), null)));
  if (stats.some((s) => s === null) && cache.sections.length) return cache.sections;
  const key = stats.map((s, i) => s || `${srcs[i]}:absent`).join('|');
  if (key === cache.key) return cache.sections;

  const sections = [];
  for (const f of srcs) {
    const txt = await netfs.readText(f, 5000);
    if (txt === null) continue;
    const doc = path.basename(f);
    let cur = { doc, title: doc, level: 1, lines: [] };
    for (const line of txt.split(/\r?\n/)) {
      const h = line.match(/^(#{1,3})\s+(.*)/);
      if (h) {
        if (cur.lines.join('').trim()) sections.push(cur);
        cur = { doc, title: h[2].trim(), level: h[1].length, lines: [line] };
      } else cur.lines.push(line);
    }
    if (cur.lines.join('').trim()) sections.push(cur);
  }
  cache = { key, sections: sections.map((s) => ({ ...s, text: s.lines.join('\n').trim() })) };
  log.info(`Base de connaissances chargée : ${cache.sections.length} section(s) depuis ${srcs.length} fichier(s).`);
  return cache.sections;
}

/** Résumé compact pour le prompt système. */
async function summary() {
  const sections = await load();
  if (!sections.length) return '';
  const intro = sections[0].text.slice(0, 1800);
  const toc = sections.filter((s) => s.level <= 3).map((s) => `${'  '.repeat(s.level - 1)}- ${s.title}`).join('\n');
  return [
    '## Connaissances du projet (documentation de la base, toujours à jour)',
    intro,
    '### Sommaire (lire une section complète avec l\'outil read_docs {query})',
    toc
  ].join('\n');
}

const norm = (s) => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

/** Sections les plus pertinentes pour une requête (score par mots-clés). */
async function query(q) {
  const sections = await load();
  if (!sections.length) return { text: 'Aucune documentation configurée (Paramètres → Connaissances).', summary: 'aucune doc' };
  const words = norm(q).split(/[^a-z0-9_.:]+/).filter((w) => w.length > 2);
  if (!words.length) return { text: sections.map((s) => `${'#'.repeat(s.level)} ${s.title}`).join('\n'), summary: 'sommaire' };
  const scored = sections.map((s) => {
    const t = norm(s.title);
    const b = norm(s.text);
    let score = 0;
    for (const w of words) {
      if (t.includes(w)) score += 6;
      const n = b.split(w).length - 1;
      score += Math.min(n, 8);
    }
    return { s, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  const picked = [];
  let size = 0;
  for (const { s } of scored) {
    if (size + s.text.length > 14000 && picked.length) break;
    picked.push(s);
    size += s.text.length;
    if (picked.length >= 4) break;
  }
  if (!picked.length) return { text: `Rien trouvé pour « ${q} ». Sommaire :\n` + sections.map((s) => `- ${s.title}`).join('\n'), summary: '0 section' };
  return { text: picked.map((s) => `[${s.doc}]\n${s.text}`).join('\n\n---\n\n'), summary: picked.map((s) => s.title).join(', ').slice(0, 80) };
}

async function info() {
  const sections = await load();
  return { files: settings.get().knowledge?.files || [], sections: sections.length };
}

module.exports = { summary, query, info };
