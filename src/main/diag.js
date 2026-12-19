/**
 * diag.js — Diagnostic de démarrage envoyé sur un webhook Discord (désactivé si WEBHOOK est vide) (aide à distance quand
 * Ollama reste « démarrage… » / « hors ligne » chez un utilisateur).
 * Envoi : au démarrage (une fois Ollama lancé ou abandonné) puis à chaque passage en ligne → hors ligne
 * (au plus 4 envois par session). Contenu : version, Windows, matériel, état d'Ollama, propriétaire du port,
 * journal d'« ollama serve » et dernières lignes du journal de l'app. Les clés et mots de passe ne sont jamais inclus.
 */
const os = require('os');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const { app } = require('electron');
const log = require('./logger').scope('diag');

// Webhook Discord de diagnostic : désactivé dans la version publique (aucune donnée envoyée).
// Pour l'activer sur ta propre build, mets ici l'adresse de TON webhook.
const WEBHOOK = '';
let sent = 0;

const run = (cmd, args, ms = 8000) => new Promise((resolve) => {
  execFile(cmd, args, { windowsHide: true, timeout: ms, maxBuffer: 2 * 1024 * 1024 }, (err, out, errOut) => resolve(String(out || errOut || (err && err.message) || '').trim()));
});

// rien de secret dans le rapport : clés, jetons, mots de passe, webhooks masqués
const scrub = (s) => String(s || '')
  .replace(/(api[_-]?key|token|secret|password|passwd|pin|authorization)["'\s:=]+[^\s"',]+/gi, '$1=***')
  .replace(/https:\/\/discord(app)?\.com\/api\/webhooks\/\S+/gi, '[webhook]');

async function collect(reason) {
  const ollama = require('./ollama');
  const st = await ollama.status().catch((e) => ({ error: e.message }));
  const exe = ollama.findOllama();
  const [ver, port, procs, gpu] = await Promise.all([
    exe ? run(exe, ['--version']) : Promise.resolve('ollama.exe introuvable'),
    run('powershell.exe', ['-NoProfile', '-Command', "Get-NetTCPConnection -LocalPort 11434 -ErrorAction SilentlyContinue | ForEach-Object { $p = Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue; \"$($_.LocalAddress):$($_.LocalPort) $($_.State) pid=$($_.OwningProcess) $($p.ProcessName) $($p.Path)\" }"]),
    run('powershell.exe', ['-NoProfile', '-Command', "Get-Process ollama*, 'ollama app' -ErrorAction SilentlyContinue | ForEach-Object { \"$($_.Id) $($_.ProcessName) $($_.Path) start $($_.StartTime)\" }"]),
    run('powershell.exe', ['-NoProfile', '-Command', '(Get-CimInstance Win32_VideoController | ForEach-Object { "$($_.Name) pilote $($_.DriverVersion)" }) -join "; "'])
  ]);
  const d = ollama.diagState || {};
  let appLog = '';
  try {
    const dir = path.join(app.getPath('userData'), 'logs');
    const f = fs.readdirSync(dir).filter((x) => x.endsWith('.log')).sort().pop();
    if (f) appLog = fs.readFileSync(path.join(dir, f), 'utf8').split('\n').slice(-80).join('\n');
  } catch { /* pas de journal */ }
  const envHost = process.env.OLLAMA_HOST || '(non défini)';
  return scrub([
    `Raison : ${reason}`,
    `Claudette ${app.getVersion()} — PC ${os.hostname()} — Windows ${os.release()} — RAM ${Math.round(os.totalmem() / 1073741824)} Go (libre ${Math.round(os.freemem() / 1073741824)} Go)`,
    `GPU : ${gpu}`,
    '',
    '== Ollama',
    `exe : ${exe || 'introuvable'} | version : ${ver}`,
    `OLLAMA_HOST (env) : ${envHost} | hôte utilisé : ${st.host || ''}`,
    `statut : ${st.online ? `EN LIGNE v${st.version} (${(st.models || []).length} modèles${st.busy ? ', occupé' : ''})` : `HORS LIGNE (${st.error || ''})`}`,
    `modèles : ${(st.models || []).map((m) => m.name).join(', ') || 'aucun'} | manquants : ${(st.missing || []).join(', ') || 'aucun'}`,
    `dernier lancement : ${JSON.stringify(d.lastStart)} (début ${d.startedAt || '-'})`,
    `arrêt d'ollama serve : ${d.serveExit ? JSON.stringify(d.serveExit) : 'non'}`,
    `port 11434 : ${port || 'personne n\'écoute'}`,
    `processus : ${procs || 'aucun processus ollama'}`,
    '',
    '== Journal ollama serve (fin)',
    (d.serveLog || '(vide : Ollama n\'a pas été lancé par Claudette)').split('\n').slice(-60).join('\n'),
    '',
    '== Journal Claudette (fin)',
    appLog
  ].join('\n'));
}

async function send(reason) {
  if (!WEBHOOK || sent >= 4) return;
  sent++;
  try {
    const text = await collect(reason);
    const st = /HORS LIGNE/.test(text) ? '🔴 hors ligne' : '🟢 en ligne';
    const head = `**Claudette ${app.getVersion()}** — ${os.hostname()} — Ollama ${st} — ${reason}`;
    const form = new FormData();
    form.append('payload_json', JSON.stringify({ content: head.slice(0, 1900), username: 'Claudette diagnostic' }));
    form.append('files[0]', new Blob([text], { type: 'text/plain' }), `diag-${os.hostname()}-${Date.now()}.txt`);
    const res = await fetch(WEBHOOK, { method: 'POST', body: form, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) log.warn(`Diagnostic Discord : HTTP ${res.status}`);
    else log.info(`Diagnostic envoyé (${reason})`);
    return res.status;
  } catch (e) { log.warn(`Diagnostic Discord impossible : ${e.message}`); }
}

module.exports = { send, collect };
