/**
 * powershell.js — Exécution de commandes PowerShell en streaming.
 * Chaque commande tourne dans un processus dédié (pas de session persistante) ;
 * le répertoire courant est suivi via un marqueur imprimé en fin d'exécution,
 * ce qui permet aux `cd` de « persister » entre deux commandes du terminal.
 */
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const settings = require('./settings');
const log = require('./logger').scope('powershell');

const CWD_MARK = '__ZOX_CWD__';
const running = new Map(); // id -> ChildProcess

/**
 * Écrit le script dans un .ps1 temporaire (UTF-8 avec BOM, requis par PowerShell 5.1)
 * et renvoie les arguments du shell. On évite -EncodedCommand : il renvoie les erreurs
 * au format CLIXML illisible quand stderr est redirigé.
 */
const path = require('path');
const TMP_DIR = path.join(os.tmpdir(), 'zox-devstudio-ps');

function scriptArgs(script) {
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const file = path.join(TMP_DIR, `cmd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.ps1`);
  fs.writeFileSync(file, '﻿' + script, 'utf8');
  return { file, args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file] };
}

function cleanup(file) {
  fs.rm(file, { force: true }, () => {});
}

function safeCwd(cwd) {
  const netfs = require('./netfs');
  // dossier sur un lecteur réseau injoignable : on ne le touche pas (accès synchrone = blocage)
  const ok = (d) => { try { return d && !netfs.isDown(d) && fs.statSync(d).isDirectory(); } catch { return false; } };
  if (ok(cwd)) return cwd;
  const start = settings.get().terminal.startDir;
  if (ok(start)) return start;
  return os.homedir();
}

function wrap(command) {
  return [
    "$ProgressPreference = 'SilentlyContinue'",
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$OutputEncoding = [System.Text.Encoding]::UTF8',
    'try {',
    command,
    '} catch { Write-Error $_ }',
    `finally { [Console]::Out.WriteLine('${CWD_MARK}' + (Get-Location).ProviderPath) }`,
    'if ($LASTEXITCODE) { exit $LASTEXITCODE }'
  ].join('\n');
}

/**
 * Lance une commande. Les sorties sont transmises ligne par ligne.
 * @returns {Promise<{code:number, cwd:string}>}
 */
function run({ id, command, cwd }, onData) {
  const shell = settings.get().terminal.shell || 'powershell.exe';
  let workDir = safeCwd(cwd);
  log.info(`$ ${command.length > 200 ? command.slice(0, 200) + '…' : command}  (dans ${workDir})`);

  return new Promise((resolve) => {
    const { file, args } = scriptArgs(wrap(command));
    const child = spawn(shell, args, { cwd: workDir, windowsHide: true, env: process.env });
    running.set(id, child);

    let outBuf = '';
    const flushOut = (final) => {
      const parts = outBuf.split(/\r?\n/);
      outBuf = final ? '' : parts.pop();
      const lines = [];
      for (const line of parts) {
        if (line.startsWith(CWD_MARK)) workDir = line.slice(CWD_MARK.length).trim() || workDir;
        else lines.push(line);
      }
      if (final && lines.length && lines[lines.length - 1] === '') lines.pop();
      if (lines.length) onData({ stream: 'stdout', text: lines.join('\n') + '\n' });
    };

    child.stdout.on('data', (d) => { outBuf += d.toString('utf8'); flushOut(false); });
    child.stderr.on('data', (d) => onData({ stream: 'stderr', text: d.toString('utf8') }));
    child.on('error', (e) => {
      log.error(`Impossible de lancer ${shell} : ${e.message}`);
      onData({ stream: 'stderr', text: e.message + '\n' });
    });
    child.on('close', (code) => {
      flushOut(true);
      running.delete(id);
      cleanup(file);
      if (code) log.warn(`Commande terminée avec le code ${code}`);
      resolve({ code: code ?? -1, cwd: workDir });
    });
  });
}

function kill(id) {
  const child = running.get(id);
  if (!child) return false;
  execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
  log.warn(`Commande ${id} interrompue (PID ${child.pid}).`);
  return true;
}

module.exports = { run, kill, wrap, scriptArgs, cleanup };
