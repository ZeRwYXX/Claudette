/**
 * processes.js — Processus d'arrière-plan gérés (serveur de jeu, BDD, scripts de backup…).
 * Chaque profil est défini dans les paramètres. Les sorties partent dans la console
 * système (scope « proc:<nom> »). Redémarrage automatique optionnel avec anti-boucle.
 */
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const settings = require('./settings');
const guard = require('./guard');
const { wrap, scriptArgs, cleanup } = require('./powershell');
const logger = require('./logger');

const log = logger.scope('process');
const procs = new Map(); // id -> { child, startedAt, stopping }
const restartHistory = new Map(); // id -> timestamps des redémarrages auto (anti-boucle)
let emit = () => {};

function init(broadcast) {
  emit = (payload) => broadcast('procs:event', payload);
}

function profiles() {
  return settings.get().processes || [];
}

function find(id) {
  const p = profiles().find((x) => x.id === id);
  if (!p) throw new Error(`Profil de processus inconnu : ${id}`);
  return p;
}

/** Découpe une ligne d'arguments en respectant les guillemets. */
function splitArgs(str) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(str || '')))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

function list() {
  return profiles().map((p) => {
    const r = procs.get(p.id);
    return { ...p, running: !!r, pid: r?.child.pid || null, startedAt: r?.startedAt || null };
  });
}

function start(id) {
  const p = find(id);
  if (procs.has(id)) return list();
  const verdict = guard.analyze(`${p.command} ${p.args || ''}`);
  if (verdict.level === 'blocked') throw new Error(`Refusé par le garde-fou : ${verdict.reasons.join(', ')}`);

  const cwd = p.cwd && fs.existsSync(p.cwd) ? p.cwd : undefined;
  let child;
  if (p.type === 'powershell') {
    const shell = settings.get().terminal.shell || 'powershell.exe';
    const { file, args } = scriptArgs(wrap(p.command));
    child = spawn(shell, args, { cwd, windowsHide: true });
    child.once('close', () => cleanup(file));
  } else {
    if (!fs.existsSync(p.command)) throw new Error(`Exécutable introuvable : ${p.command}`);
    child = spawn(p.command, splitArgs(p.args), { cwd, windowsHide: !p.showWindow });
  }

  const plog = logger.scope(`proc:${p.name}`);
  const entry = { child, startedAt: Date.now(), stopping: false };
  procs.set(id, entry);
  log.info(`${p.name} démarré (PID ${child.pid}).`);

  const pipe = (stream, level) => {
    let buf = '';
    stream.on('data', (d) => {
      buf += d.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      for (const l of lines) if (l.trim()) plog[level](l.replace(/\x1b\[[0-9;]*m/g, ''));
    });
  };
  pipe(child.stdout, 'info');
  pipe(child.stderr, 'warn');

  child.on('error', (e) => log.error(`${p.name} : ${e.message}`));
  child.on('close', (code) => {
    const wasStopping = entry.stopping;
    procs.delete(id);
    log[code ? 'warn' : 'info'](`${p.name} arrêté (code ${code}).`);
    emit({ id, type: 'exit', code });
    if (!wasStopping && p.autoRestart) {
      const now = Date.now();
      const hist = (restartHistory.get(id) || []).filter((t) => now - t < 60_000);
      if (hist.length >= 5) {
        log.error(`${p.name} : 5 crashs en 1 minute — redémarrage automatique suspendu.`);
        restartHistory.delete(id);
        return;
      }
      hist.push(now);
      restartHistory.set(id, hist);
      log.warn(`${p.name} : redémarrage automatique dans 5 s…`);
      setTimeout(() => {
        try { start(id); } catch (e) { log.error(e.message); }
      }, 5000);
    }
  });

  emit({ id, type: 'start', pid: child.pid });
  return list();
}

function killTree(pid) {
  return new Promise((resolve) => execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve()));
}

async function stop(id) {
  const r = procs.get(id);
  if (!r) return list();
  r.stopping = true;
  log.info(`Arrêt de ${find(id).name} (PID ${r.child.pid})…`);
  await killTree(r.child.pid);
  return list();
}

function autoStart() {
  for (const p of profiles()) {
    if (p.autoStart) {
      try { start(p.id); } catch (e) { log.error(`Auto-démarrage ${p.name} : ${e.message}`); }
    }
  }
}

async function stopAllOnExit() {
  const tasks = [];
  for (const [id, r] of procs) {
    const p = profiles().find((x) => x.id === id);
    if (!p || p.stopOnExit !== false) { r.stopping = true; tasks.push(killTree(r.child.pid)); }
  }
  await Promise.all(tasks);
}

module.exports = { init, list, start, stop, autoStart, stopAllOnExit };
