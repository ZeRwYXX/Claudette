/**
 * web/github.js — Inspection de code GitHub sans clé (API publique, 60 req/h)
 * et téléchargement d'archive ZIP d'un dépôt dans l'espace de travail.
 */
const fs = require('fs/promises');
const path = require('path');
const { get, ensureEnabled, UA, assertUrl } = require('./fetch');
const files = require('../files');
const log = require('../logger').scope('web');

const MAX_FILE = 60_000;

function parse(url) {
  const u = assertUrl(url);
  if (!/(^|\.)github\.com$/i.test(u.hostname) && u.hostname !== 'raw.githubusercontent.com') throw new Error('Ce n\'est pas une URL GitHub.');
  const parts = u.pathname.split('/').filter(Boolean);
  if (u.hostname === 'raw.githubusercontent.com') {
    const [owner, repo, branch, ...rest] = parts;
    return { owner, repo, kind: 'blob', branch, path: rest.join('/') };
  }
  const [owner, repo, kind, branch, ...rest] = parts;
  if (!owner || !repo) throw new Error('URL GitHub incomplète (attendu github.com/propriétaire/dépôt).');
  return { owner, repo: repo.replace(/\.git$/, ''), kind: kind || 'repo', branch, path: rest.join('/') };
}

async function api(p) {
  const r = await get(`https://api.github.com${p}`, { accept: 'application/vnd.github+json' });
  return JSON.parse(r.body);
}

async function raw(owner, repo, branch, p) {
  const r = await get(`https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${p.split('/').map(encodeURIComponent).join('/')}`, { accept: 'text/plain,*/*' });
  return r.body;
}

/**
 * Inspecte une URL GitHub :
 *  - fichier (blob) → contenu
 *  - dépôt / dossier → arborescence + README
 * Renvoie un bloc markdown prêt à être injecté dans le contexte du LLM.
 */
async function inspect(url) {
  ensureEnabled();
  const g = parse(url);
  log.info(`GitHub : ${g.owner}/${g.repo} (${g.kind}${g.path ? ' ' + g.path : ''})`);

  if (g.kind === 'blob' && g.path) {
    const content = await raw(g.owner, g.repo, g.branch, g.path);
    const ext = path.extname(g.path).slice(1);
    return {
      title: `${g.owner}/${g.repo}/${g.path}`,
      markdown: `### GitHub : ${g.owner}/${g.repo} — ${g.path} (branche ${g.branch})\n\`\`\`${ext}\n${content.slice(0, MAX_FILE)}\n\`\`\`${content.length > MAX_FILE ? '\n(tronqué)' : ''}`
    };
  }

  const info = await api(`/repos/${g.owner}/${g.repo}`);
  const branch = g.branch || info.default_branch;
  const tree = await api(`/repos/${g.owner}/${g.repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
  const prefix = g.kind === 'tree' && g.path ? g.path.replace(/\/$/, '') + '/' : '';
  const paths = (tree.tree || []).filter((t) => t.type === 'blob' && t.path.startsWith(prefix)).map((t) => t.path);
  let readme = '';
  const readmePath = paths.find((p) => /^readme(\.md|\.txt)?$/i.test(p.slice(prefix.length)));
  if (readmePath) { try { readme = (await raw(g.owner, g.repo, branch, readmePath)).slice(0, 8000); } catch { /* pas de README */ } }
  // Inclut le manifeste FiveM s'il existe : très utile pour comprendre une ressource
  let manifest = '';
  const fx = paths.find((p) => /(^|\/)fxmanifest\.lua$/i.test(p));
  if (fx) { try { manifest = (await raw(g.owner, g.repo, branch, fx)).slice(0, 4000); } catch { /* ignore */ } }

  const md = [
    `### Dépôt GitHub : ${g.owner}/${g.repo}${prefix ? ' — ' + prefix : ''} (branche ${branch})`,
    info.description ? `> ${info.description}` : '',
    `⭐ ${info.stargazers_count ?? '?'} · licence ${info.license?.spdx_id || '?'} · màj ${String(info.pushed_at || '').slice(0, 10)}`,
    `#### Arborescence (${paths.length} fichiers${paths.length > 300 ? ', 300 premiers' : ''})`,
    '```', paths.slice(0, 300).join('\n'), '```',
    manifest ? `#### ${fx}\n\`\`\`lua\n${manifest}\n\`\`\`` : '',
    readme ? `#### README\n${readme}` : ''
  ].filter(Boolean).join('\n');
  return { title: `${g.owner}/${g.repo}`, markdown: md, branch, files: paths.length };
}

/** Télécharge l'archive ZIP d'un dépôt dans un dossier de l'espace de travail. */
async function downloadZip(url, destDir) {
  ensureEnabled();
  const g = parse(url);
  const dir = files.assertAllowed(destDir);
  const branch = g.branch || (await api(`/repos/${g.owner}/${g.repo}`)).default_branch;
  const zipUrl = `https://codeload.github.com/${g.owner}/${g.repo}/zip/refs/heads/${encodeURIComponent(branch)}`;
  log.info(`Téléchargement ZIP ${g.owner}/${g.repo}@${branch} → ${dir}`);
  const res = await fetch(zipUrl, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} (archive GitHub)`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 200 * 1024 * 1024) throw new Error('Archive > 200 Mo — refusée.');
  await fs.mkdir(dir, { recursive: true });
  const out = path.join(dir, `${g.repo}-${branch.replace(/[^\w.-]/g, '_')}.zip`);
  await fs.writeFile(out, buf);
  log.info(`   ZIP enregistré : ${out} (${(buf.length / 1048576).toFixed(1)} Mo)`);
  return { ok: true, path: out, size: buf.length };
}

module.exports = { inspect, downloadZip, parse };
