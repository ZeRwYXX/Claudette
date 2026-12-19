/**
 * sessions.js — Persistance des conversations (un fichier JSON par session).
 */
const { app } = require('electron');
const fs = require('fs/promises');
const path = require('path');

function dir() {
  return path.join(app.getPath('userData'), 'sessions');
}

function fileOf(id) {
  if (!/^[a-z0-9-]{4,64}$/i.test(String(id))) throw new Error('Identifiant de session invalide');
  return path.join(dir(), `${id}.json`);
}

async function list() {
  await fs.mkdir(dir(), { recursive: true });
  const out = [];
  for (const f of await fs.readdir(dir())) {
    if (!f.endsWith('.json')) continue;
    try {
      const s = JSON.parse(await fs.readFile(path.join(dir(), f), 'utf8'));
      const msgs = s.messages || [];
      const lastFivem = s.fivem ?? [...msgs].reverse().find((m) => m.role === 'user' && m.fivem !== undefined)?.fivem ?? '';
      // texte cherchable (recherche dans le contenu, pas seulement le titre)
      const text = msgs.map((m) => (m.role === 'user' ? (m.display || m.content || '') : (m.content || ''))).join('\n').replace(/\s+/g, ' ').slice(0, 6000).toLowerCase();
      out.push({ id: s.id, title: s.title, updatedAt: s.updatedAt, mode: s.mode, count: msgs.length, parentId: s.parentId || null, space: s.space || 'code', assistant: s.assistant || null, fivem: lastFivem || '', text });
    } catch { /* fichier corrompu ignoré */ }
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

async function get(id) {
  return JSON.parse(await fs.readFile(fileOf(id), 'utf8'));
}

async function save(session) {
  await fs.mkdir(dir(), { recursive: true });
  session.updatedAt = Date.now();
  await fs.writeFile(fileOf(session.id), JSON.stringify(session), 'utf8');
  return { ok: true };
}

async function remove(id) {
  await fs.rm(fileOf(id), { force: true });
  return { ok: true };
}

module.exports = { list, get, save, remove };
