/**
 * guard.js — Garde-fou des commandes PowerShell et des chemins de fichiers.
 *
 * Trois niveaux :
 *   - "blocked"  : interdit, jamais exécuté (cœur Windows, registre HKLM, disques, Defender…)
 *   - "critical" : exécuté uniquement après confirmation explicite dans l'UI
 *   - "safe"     : exécuté directement
 *
 * Le blocage est toujours appliqué côté processus principal : même si l'interface
 * envoie `confirmed: true`, une commande "blocked" ne part jamais.
 */
const path = require('path');
const settings = require('./settings');

const HKLM = '(?:HKLM|HKCR|HKU|HKEY_LOCAL_MACHINE|HKEY_CLASSES_ROOT|HKEY_USERS)';
const DEL = '(?:Remove-Item|ri|rm|rmdir|rd|del|erase)';
const CORE_SERVICES = '(?:WinDefend|wuauserv|TrustedInstaller|EventLog|mpssvc|BFE|CryptSvc|RpcSs|SamSs|wscsvc|WdNisSvc|Sense|LSM|Winmgmt)';

const BLOCKED = [
  [/(?:[a-z]:)?\\windows\\(?:system32|syswow64|winsxs|boot|servicing)\b/i, 'Cible le cœur de Windows (System32 / SysWOW64 / WinSxS)'],
  [/\$env:(?:windir|systemroot)\b|%(?:windir|systemroot)%/i, 'Référence au dossier système Windows'],
  [new RegExp(`\\b(?:Set|New|Remove|Rename|Clear|Move|Copy)-Item(?:Property)?\\b[^\\n;|]*\\b${HKLM}`, 'i'), 'Écriture dans le registre machine (HKLM/HKCR/HKU)'],
  [new RegExp(`\\breg(?:\\.exe)?\\s+(?:add|delete|import|load|unload|restore|copy)\\s+["']?${HKLM}`, 'i'), 'reg.exe sur une ruche système'],
  [/\b(?:bcdedit|bcdboot|diskpart|reagentc|bootrec|bootsect)\b/i, 'Outil de démarrage / partitionnement'],
  [/\b(?:Format-Volume|Clear-Disk|Initialize-Disk|Remove-Partition|Resize-Partition|Set-Partition)\b/i, 'Opération destructive sur un disque'],
  [/\bformat(?:\.com)?\s+[a-z]:/i, 'Formatage de disque'],
  [/\bvssadmin\b[^\n]*\b(?:delete|resize)\b|\bwbadmin\b[^\n]*\bdelete\b|\bshadowcopy\b[^\n]*\bdelete\b/i, 'Suppression des clichés / sauvegardes système'],
  [/\b(?:Set|Add|Remove)-MpPreference\b|\bMpCmdRun\b/i, 'Modification de Windows Defender'],
  [/\bnetsh\b[^\n]*\bfirewall\b[^\n]*\bstate\s+off\b|\bSet-NetFirewallProfile\b[^\n]*-Enabled\s+\$?(?:false|0)/i, 'Désactivation du pare-feu'],
  [new RegExp(`\\b(?:Stop|Set|Remove|Suspend)-Service\\b[^\\n]*\\b${CORE_SERVICES}\\b|\\bsc(?:\\.exe)?\\s+(?:stop|delete|config)\\s+${CORE_SERVICES}\\b`, 'i'), 'Arrêt / modification d\'un service critique Windows'],
  [/\s-(?:e|ec|enc|encodedcommand)\s+[A-Za-z0-9+/=]{16,}/i, 'Commande encodée en base64 (non inspectable)'],
  [/\b(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod|curl|wget|DownloadString|DownloadFile)\b[\s\S]*\|\s*(?:iex|Invoke-Expression)\b/i, 'Exécution de code téléchargé (… | iex)'],
  [/\b(?:iex|Invoke-Expression)\b[\s\S]*\b(?:DownloadString|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b/i, 'Exécution de code téléchargé (iex …)'],
  [new RegExp(`\\b${DEL}\\b[^\\n;|]*\\s["']?[a-z]:\\\\?\\*?["']?(?=\\s|$|;|\\|)`, 'i'), 'Suppression à la racine d\'un disque'],
  [new RegExp(`\\b${DEL}\\b[^\\n;|]*\\\\(?:Program Files(?: \\(x86\\))?|ProgramData\\\\Microsoft|Recovery|System Volume Information)\\b`, 'i'), 'Suppression dans un dossier système protégé'],
  [/\b(?:Disable|Enable)-WindowsOptionalFeature\b|\bdism(?:\.exe)?\b[^\n]*\/(?:remove|disable)/i, 'Modification des composants Windows'],
  [/\bnet(?:\.exe)?\s+(?:user|localgroup)\b[^\n]*\/(?:add|delete)\b|\b(?:New|Remove|Add)-Local(?:User|GroupMember)\b/i, 'Création / modification de comptes Windows'],
  [/\b(?:takeown|cacls)\b/i, 'Prise de possession de fichiers'],
  [/\bEnableLUA\b|\bConsentPromptBehavior/i, 'Désactivation de l\'UAC']
];

const CRITICAL = [
  [new RegExp(`\\b${DEL}\\b`, 'i'), 'Suppression de fichiers / dossiers'],
  [/\b(?:Stop-Process|spps|kill|taskkill)\b/i, 'Arrêt de processus'],
  [/\b(?:Stop|Restart|Start|Set|New|Remove)-Service\b|\bsc(?:\.exe)?\s+(?:stop|start|delete|config|create)\b|\bnet(?:\.exe)?\s+(?:stop|start)\b/i, 'Gestion des services'],
  [/\b(?:Restart|Stop)-Computer\b|\bshutdown(?:\.exe)?\b|\blogoff\b/i, 'Redémarrage / arrêt du PC'],
  [/\bnet(?:\.exe)?\s+use\b|\bsubst\b|\bNew-PSDrive\b[^\n]*-Persist/i, 'Modification des lecteurs réseau'],
  [/-Verb\s+RunAs\b/i, 'Élévation de privilèges (UAC)'],
  [/\b(?:Set|New|Remove|Rename)-ItemProperty\b|\breg(?:\.exe)?\s+(?:add|delete|import)\b|\bHKCU:/i, 'Modification du registre utilisateur'],
  [/\b(?:Move-Item|Rename-Item|mi|mv|move|ren)\b/i, 'Déplacement / renommage de fichiers'],
  [/\b(?:Set-Content|Clear-Content|Out-File)\b/i, 'Écrasement de fichier'],
  [/\b(?:Invoke-WebRequest|iwr|Invoke-RestMethod|irm|curl|wget|Start-BitsTransfer)\b/i, 'Accès réseau / téléchargement'],
  [/\b(?:New|Set|Remove)-NetFirewallRule\b|\bnetsh\b/i, 'Règles réseau / pare-feu'],
  [/\bSet-ExecutionPolicy\b/i, 'Politique d\'exécution PowerShell'],
  [/\bgit\s+(?:push\b[^\n]*(?:--force|\s-f\b)|reset\s+--hard|clean\s+-[a-z]*f)/i, 'Opération git destructive'],
  [/\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)|TRUNCATE(?:\s+TABLE)?|DELETE\s+FROM)\b/i, 'Requête SQL destructive'],
  [/\bschtasks\b|\b(?:Register|Unregister|Set)-ScheduledTask\b/i, 'Tâche planifiée'],
  [/\bcipher(?:\.exe)?\b/i, 'Chiffrement / effacement disque'],
  [/\bStart-Process\b/i, 'Lancement d\'un processus externe']
];

function extraPatterns() {
  const list = settings.get().security.extraBlockedPatterns || [];
  const out = [];
  for (const src of list) {
    if (!src || !String(src).trim()) continue;
    try { out.push([new RegExp(src, 'i'), `Motif interdit personnalisé : ${src}`]); } catch { /* regex invalide ignorée */ }
  }
  return out;
}

/** Analyse une commande PowerShell. */
function analyze(command) {
  const cmd = String(command || '');
  const reasons = [];
  for (const [re, why] of [...BLOCKED, ...extraPatterns()]) if (re.test(cmd)) reasons.push(why);
  if (reasons.length) return { level: 'blocked', reasons };
  for (const [re, why] of CRITICAL) if (re.test(cmd)) reasons.push(why);
  if (reasons.length) return { level: 'critical', reasons };
  return { level: 'safe', reasons: [] };
}

/** Dossiers où l'app n'écrit jamais, quel que soit l'espace de travail configuré. */
function protectedDirs() {
  const env = process.env;
  return [
    env.SystemRoot || 'C:\\Windows',
    env.ProgramFiles || 'C:\\Program Files',
    env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    path.join(env.ProgramData || 'C:\\ProgramData', 'Microsoft'),
    'C:\\Recovery',
    'C:\\System Volume Information'
  ].map((p) => path.resolve(p).toLowerCase());
}

function isInside(child, parent) {
  const c = path.resolve(child).toLowerCase();
  const p = path.resolve(parent).toLowerCase().replace(/\\+$/, '');
  return c === p || c.startsWith(p + '\\');
}

function isProtectedPath(p) {
  return protectedDirs().some((d) => isInside(p, d));
}

module.exports = { analyze, isProtectedPath, isInside };
