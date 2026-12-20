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
  if (!/^[D-Z]$/.test(L)) throw new Error(`Invalid drive letter: ${L} (D to Z only)`);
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
    log.info(`${L}: already there (${st.type}${st.target ? ' → ' + st.target : ''}).`);
    return st;
  }
  const src = String(d.source || '').trim();
  if (!src) throw new Error('No source set for the drive (Settings → Drive).');

  if (d.mode === 'netuse') {
    if (!/^\\\\[^\\]+\\[^\\]+/.test(src)) throw new Error(`Invalid UNC path: ${src} (expected \\\\server\\share)`);
    await ex('net', ['use', `${L}:`, src, '/persistent:no'], opts);
  } else {
    if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) throw new Error(`Source folder not found: ${src}`);
    await ex('subst', [`${L}:`, src], opts);
  }
  log.info(`${L}: mounted → ${src} (${d.mode}).`);
  return status();
}

async function unmount() {
  const st = await status();
  const L = st.letter;
  if (st.type === 'subst') await ex('subst', [`${L}:`, '/D'], opts);
  else if (st.type === 'netuse') await ex('net', ['use', `${L}:`, '/delete', '/y'], opts);
  else if (st.type === 'foreign') throw new Error(`${L}: wasn't mounted by subst/net use (physical disk or external mapping) — unmount refused.`);
  else return st;
  log.info(`${L}: unmounted.`);
  return status();
}

module.exports = { status, mount, unmount };
