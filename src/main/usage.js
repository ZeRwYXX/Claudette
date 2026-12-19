/**
 * usage.js — Activité du jour (et de la semaine) : requêtes, jetons, actions, fichiers modifiés.
 * Stocké dans userData/usage.json, un enregistrement par jour.
 */
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const file = () => path.join(app.getPath('userData'), 'usage.json');
const today = () => new Date().toLocaleDateString('sv-SE'); // AAAA-MM-JJ local

function load() {
  try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return {}; }
}

function empty() {
  return { requests: 0, promptTokens: 0, evalTokens: 0, genMs: 0, actions: 0, files: [], tools: {}, errors: 0, firstAt: Date.now(), lastAt: 0 };
}

/** Enregistre une requête terminée. */
function record({ stats, actions = [], changed = [], error = false }) {
  const all = load();
  const d = all[today()] || empty();
  d.requests++;
  d.promptTokens += stats?.promptTokens || 0;
  d.evalTokens += stats?.evalTokens || 0;
  d.genMs += stats?.totalMs || 0;
  d.actions += actions.length;
  for (const a of actions) d.tools[a.name] = (d.tools[a.name] || 0) + 1;
  for (const f of changed) if (!d.files.includes(f)) d.files.push(f);
  if (error) d.errors++;
  d.lastAt = Date.now();
  all[today()] = d;
  // on garde 60 jours
  const keys = Object.keys(all).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - 60))) delete all[k];
  fs.writeFileSync(file(), JSON.stringify(all));
}

function summary() {
  const all = load();
  const day = all[today()] || empty();
  const week = empty();
  const now = new Date();
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const k = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i).toLocaleDateString('sv-SE');
    const d = all[k];
    days.push({ day: k, requests: d?.requests || 0, evalTokens: d?.evalTokens || 0 });
    if (!d) continue;
    week.requests += d.requests;
    week.evalTokens += d.evalTokens;
    week.promptTokens += d.promptTokens;
    week.actions += d.actions;
    week.genMs += d.genMs;
    for (const f of d.files) if (!week.files.includes(f)) week.files.push(f);
  }
  return { day: { ...day, date: today() }, week, days };
}

module.exports = { record, summary };
