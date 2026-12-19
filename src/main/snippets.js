/**
 * snippets.js — Snippets intégrés (lecture seule) + snippets utilisateur (éditables).
 */
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const builtin = require('./data/snippets');

function file() {
  return path.join(app.getPath('userData'), 'snippets.json');
}

function readUser() {
  try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return []; }
}

function writeUser(list) {
  fs.writeFileSync(file(), JSON.stringify(list, null, 2), 'utf8');
}

function list() {
  return [...builtin.map((s) => ({ ...s, builtin: true })), ...readUser().map((s) => ({ ...s, builtin: false }))];
}

function save(snippet) {
  const s = {
    id: snippet.id || `user-${Date.now().toString(36)}`,
    category: String(snippet.category || 'Perso').slice(0, 40),
    title: String(snippet.title || 'Sans titre').slice(0, 120),
    lang: String(snippet.lang || 'plaintext').slice(0, 20),
    code: String(snippet.code || '')
  };
  const all = readUser().filter((x) => x.id !== s.id);
  all.push(s);
  writeUser(all);
  return list();
}

function remove(id) {
  writeUser(readUser().filter((x) => x.id !== id));
  return list();
}

module.exports = { list, save, remove };
