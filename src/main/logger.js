/**
 * logger.js — Bus de logs : mémoire (historique), fichier journalier, et diffusion
 * en temps réel vers le panneau « Console système » du renderer.
 */
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const MAX_HISTORY = 3000;
const history = [];
let sink = null;
let logFile = null;

function init(broadcast) {
  sink = broadcast;
  const dir = logsDir();
  fs.mkdirSync(dir, { recursive: true });
  logFile = path.join(dir, `app-${new Date().toISOString().slice(0, 10)}.log`);
}

function logsDir() {
  return path.join(app.getPath('userData'), 'logs');
}

function write(level, scope, msg) {
  const entry = { ts: Date.now(), level, scope, msg: msg instanceof Error ? msg.message : String(msg) };
  history.push(entry);
  if (history.length > MAX_HISTORY) history.shift();
  if (sink) sink('log:entry', entry);
  if (logFile) {
    fs.appendFile(logFile, `${new Date(entry.ts).toISOString()} [${level.toUpperCase()}] [${scope}] ${entry.msg}\n`, () => {});
  }
  if (!app.isPackaged) console.log(`[${level}] [${scope}] ${entry.msg}`);
}

function scope(name) {
  return {
    debug: (m) => write('debug', name, m),
    info: (m) => write('info', name, m),
    warn: (m) => write('warn', name, m),
    error: (m) => write('error', name, m)
  };
}

module.exports = { init, scope, logsDir, history: () => history.slice() };
