/**
 * drive.js — Montage du lecteur virtuel (P:\ par défaut).
 *  - mode "subst"  : un dossier local devient un lecteur (subst P: C:\RP\server)
 *  - mode "netuse" : un partage réseau devient un lecteur (net use P: \\NAS\rp)
 *
 * Sécurité : l'app ne démonte JAMAIS un lecteur qu'elle n'a pas pu identifier comme
 * subst / net use (disque physique, partition, mappage tiers) → type "foreign".
 */
const { execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');
const settings = require('./settings');
const log = require('./logger').scope('drive');

const ex = promisify(execFile);
const opts = { windowsHide: true, encoding: 'utf8' };

function letter() {
  const L = String(settings.get().drive.letter || 'P').trim().toUpperCase().replace(/[:\\]/g, '');
  if (!/^[D-Z]$/.test(L)) throw new Error(`Lettre de lecteur invalide : ${L} (D à Z uniquement)`);
  return L;
}

async function substMap() {
  const map = {};
  try {
    const { stdout } = await ex('subst', [], opts);
    for (const line of stdout.split(/\r?\n/)) {
      const m = line.match(/^([A-Z]):\\: => (.+)$/i);
      if (m) map[m[1].toUpperCase()] = m[2].trim();
    }
  } catch { /* subst sans mappage */ }
  return map;
}

async function netUseMap() {
  const map = {};
  try {
    const { stdout } = await ex('net', ['use'], opts);
    for (const line of stdout.split(/\r?\n/)) {
      const m = line.match(/\s([A-Z]):\s+(\\\\\S+)/i);
      if (m) map[m[1].toUpperCase()] = m[2].trim();
    }
  } catch { /* service Workstation absent */ }
  return map;
}

async function status() {
  try {
    const L = letter();
    const [subst, nu] = await Promise.all([substMap(), netUseMap()]);
    // jamais d'accès synchrone : un lecteur réseau figé bloquerait toute l'application
    const mounted = await require('./netfs').exists(`${L}:\\`, 4000);
    let type = 'none';
    if (subst[L]) type = 'subst';
    else if (nu[L]) type = 'netuse';
    else if (mounted) type = 'foreign';
    return { letter: L, mounted, type, target: subst[L] || nu[L] || null, managed: type === 'subst' || type === 'netuse' };
  } catch (e) {
    return { letter: '?', mounted: false, type: 'error', error: e.message, managed: false };
  }
}

async function mount() {
  const d = settings.get().drive;
  const L = letter();
  const st = await status();
  if (st.mounted) {
    log.info(`${L}: déjà présent (${st.type}${st.target ? ' → ' + st.target : ''}).`);
    return st;
  }
  const src = String(d.source || '').trim();
  if (!src) throw new Error('Aucune source configurée pour le lecteur (Paramètres → Lecteur).');

  if (d.mode === 'netuse') {
    if (!/^\\\\[^\\]+\\[^\\]+/.test(src)) throw new Error(`Chemin UNC invalide : ${src} (attendu \\\\serveur\\partage)`);
    await ex('net', ['use', `${L}:`, src, '/persistent:no'], opts);
  } else {
    if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) throw new Error(`Dossier source introuvable : ${src}`);
    await ex('subst', [`${L}:`, src], opts);
  }
  log.info(`${L}: monté → ${src} (${d.mode}).`);
  return status();
}

async function unmount() {
  const st = await status();
  const L = st.letter;
  if (st.type === 'subst') await ex('subst', [`${L}:`, '/D'], opts);
  else if (st.type === 'netuse') await ex('net', ['use', `${L}:`, '/delete', '/y'], opts);
  else if (st.type === 'foreign') throw new Error(`${L}: n'a pas été monté par subst/net use (disque physique ou mappage externe) — démontage refusé.`);
  else return st;
  log.info(`${L}: démonté.`);
  return status();
}

module.exports = { status, mount, unmount };
