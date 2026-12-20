/**
 * admin.js — Détection des droits administrateur et relance élevée (UAC).
 *
 * L'option « Exécuter en tant qu'administrateur au démarrage » relance l'app via
 * Start-Process -Verb RunAs (prompt UAC standard). Si l'utilisateur refuse l'UAC,
 * l'app continue simplement en mode standard. Pour un exécutable qui exige TOUJOURS
 * l'élévation, utiliser le build `npm run build:admin` (manifeste requireAdministrator).
 */
const { app } = require('electron');
const { execFile } = require('child_process');
const { promisify } = require('util');
const log = require('./logger').scope('admin');

const ex = promisify(execFile);
const FLAG = '--zox-elevated';
let cached = null;

async function isElevated() {
  if (cached !== null) return cached;
  try {
    await ex('net', ['session'], { windowsHide: true });
    cached = true;
  } catch {
    cached = false;
  }
  return cached;
}

function psQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

/** Relance l'app élevée. Renvoie true si le nouveau processus a été lancé. */
async function relaunchElevated() {
  const args = process.argv.slice(1).filter((a) => a !== FLAG);
  args.push(FLAG);
  // Start-Process concatène les arguments : on entoure chacun de guillemets doubles.
  const argList = args.map((a) => psQuote(`"${a}"`)).join(',');
  const cmd = `Start-Process -FilePath ${psQuote(process.execPath)} -ArgumentList @(${argList}) -WorkingDirectory ${psQuote(process.cwd())} -Verb RunAs`;
  try {
    await ex('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true });
    log.info('Restart as administrator accepted.');
    return true;
  } catch {
    log.warn('Elevation refused or cancelled — continuing in standard mode.');
    return false;
  }
}

function wasRelaunched() {
  return process.argv.includes(FLAG);
}

module.exports = { isElevated, relaunchElevated, wasRelaunched };
