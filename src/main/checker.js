/**
 * checker.js — Vérificateur universel des fichiers écrits par l'agent (et à la demande : outil check_files).
 *
 * Langages : Lua (CfxLua / FiveM), JavaScript / TypeScript / JSX, JSON, HTML (+ scripts inline, liens locaux),
 * CSS, SQL (fichiers .sql ET requêtes MySQL.* / oxmysql dans le Lua), Python, PowerShell, XML (.meta, .ytyp.xml,
 * .svg…), YAML, server.cfg (ensure de ressources absentes), fxmanifest (fichiers référencés absents).
 * Binaires : images (corrompues, extension trompeuse, dimensions de texture), DDS, ressources GTA (RSC7),
 * audio, polices. Partout : texte mal encodé (« Ã© ») et caractères nuls.
 *
 * Chaque problème : { file, line, col, level: 'error' | 'warn', msg }.
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const log = require('./logger').scope('verification');

const MOJIBAKE = /Ã[©¨ª«®¯´¹»¼ ‰ˆ€\u0080-\u00BF]|Ã¢â‚¬|â€[™œ\u009d“”]|Â[ «»°]/;
const SKIP_DIRS = /^(node_modules|\.git|\.svn|__pycache__|\.cache|dist|build|stream|\.vs|\.idea)$/i;

// ---------------------------------------------------------------------------
// Outils
// ---------------------------------------------------------------------------
function lineCol(text, index) {
  const before = text.slice(0, Math.max(0, index));
  const line = before.split('\n').length;
  return { line, col: index - before.lastIndexOf('\n') };
}
const issue = (file, line, col, level, msg) => ({ file, line: line || 0, col: col || 0, level, msg: String(msg).replace(/\s+/g, ' ').trim().slice(0, 300) });

function run(cmd, args, input, timeout = 20000) {
  return new Promise((resolve) => {
    const p = execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0, out: String(stdout || ''), err: String(stderr || ''), missing: err?.code === 'ENOENT' }));
    if (input !== undefined) { p.stdin.end(input); }
  });
}

/** Répare un texte encodé deux fois (UTF-8 relu en Latin-1 : « IntÃ©gration » → « Intégration »). */
function fixMojibake(text) {
  if (!MOJIBAKE.test(text)) return text;
  try {
    // chaque séquence « octets UTF-8 relus en Windows-1252 » est reconvertie ; une séquence douteuse reste telle quelle
    {
      // remplacement morceau par morceau
      return text.replace(/(?:[\u00C2-\u00F4][\u0080-\u00BF\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u0192\u02C6\u02DC\u2013\u2014\u2018-\u201E\u2020-\u2022\u2026\u2030\u2039\u203A\u20AC\u2122]{1,3})+/g, (m) => {
        try {
          const codes = [...m].map((ch) => CP1252[ch.codePointAt(0)] ?? ch.codePointAt(0));
          if (codes.some((b) => b > 0xFF)) return m;
          const s = Buffer.from(codes).toString('utf8');
          return s.includes('\uFFFD') ? m : s;
        } catch { return m; }
      });
    }
  } catch { return text; }
}
// caractères Windows-1252 (0x80-0x9F) → octet d'origine
const CP1252 = { 0x20AC: 0x80, 0x201A: 0x82, 0x0192: 0x83, 0x201E: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02C6: 0x88, 0x2030: 0x89, 0x0160: 0x8A, 0x2039: 0x8B, 0x0152: 0x8C, 0x017D: 0x8E, 0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02DC: 0x98, 0x2122: 0x99, 0x0161: 0x9A, 0x203A: 0x9B, 0x0153: 0x9C, 0x017E: 0x9E, 0x0178: 0x9F };

// ---------------------------------------------------------------------------
// Lua (FiveM : Lua 5.4 + extensions CfxLua)
// ---------------------------------------------------------------------------
function cfxToLua(code) {
  return code
    .replace(/`[^`\n]*`/g, '0')                                                    // `hash`
    .replace(/([\w.\][]+)\s*(\+|-|\*|\/|\.\.|\^|%|\/\/|<<|>>|&|\|)=(?!=)/g, '$1 = $1 $2')   // a += b
    .replace(/\?\./g, '.')                                                          // a?.b
    .replace(/<\s*(const|close)\s*>/g, '');                                         // local x <const>
}
/** Textes des autres fichiers .lua d'une ressource (pour les vérifications entre fichiers). */
function walkTexts(root) {
  const out = [];
  const walk = (d, depth) => {
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < 3 && !/^(stream|web|html|ui|nui|node_modules)$/i.test(e.name)) walk(p, depth + 1); continue; }
      if (/\.lua$/i.test(e.name)) { try { out.push(fs.readFileSync(p, 'utf8')); } catch { /* */ } }
    }
  };
  walk(root, 0);
  return out;
}

// ---------- ressources de la base et leurs exports (cache 10 min) ----------
const resCache = { at: 0, map: new Map() };
function resourceDirs() {
  if (resCache.at && Date.now() - resCache.at < 600_000) return resCache.map;
  const map = new Map();
  let base = '';
  try { base = require('./settings').get().fivem?.base || ''; } catch { /* hors application */ }
  if (base) {
    const walk = (d, depth) => {
      let ents;
      try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      if (ents.some((e) => e.isFile() && /^(fxmanifest|__resource)\.lua$/i.test(e.name))) { if (!map.has(path.basename(d).toLowerCase())) map.set(path.basename(d).toLowerCase(), d); return; }
      if (depth > 4) return;
      for (const e of ents) if (e.isDirectory() && !/^(stream|node_modules|\.git|html|web|ui|nui|data|sql)$/i.test(e.name)) walk(path.join(d, e.name), depth + 1);
    };
    walk(path.join(base, 'resources'), 0);
  }
  resCache.at = Date.now();
  resCache.map = map;
  exCache.clear();
  return map;
}
const exCache = new Map();
function exportsOf(dir) {
  if (exCache.has(dir)) return exCache.get(dir);
  const names = new Set();
  let dynamic = false;
  const scan = (d, depth) => {
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < 4 && !/^(stream|node_modules|\.git|html|web|ui|nui|sql)$/i.test(e.name)) scan(p, depth + 1); continue; }
      if (!/\.(lua|js)$/i.test(e.name)) continue;
      let t = '';
      try { if (fs.statSync(p).size > 600_000) continue; t = fs.readFileSync(p, 'utf8'); } catch { continue; }
      for (const m of t.matchAll(/\bexports\s*\(\s*['"](\w+)['"]/g)) names.add(m[1]);
      if (/\bexports\s*\(\s*[A-Za-z_][\w.]*\s*,/.test(t)) dynamic = true; // exports(nom, fn) dans une boucle
      if (/fxmanifest|__resource/i.test(e.name)) {
        for (const m of t.matchAll(/\b(?:server_)?exports?\s*(\{[\s\S]*?\}|['"][^'"]+['"])/g)) for (const n of m[1].matchAll(/['"](\w+)['"]/g)) names.add(n[1]);
      }
      for (const m of t.matchAll(/\bexports\.(\w+)\s*=/g)) names.add(m[1]);
    }
  };
  scan(dir, 0);
  const r = { names, dynamic };
  exCache.set(dir, r);
  return r;
}

function checkLua(file, code) {
  const out = [];
  code = code.replace(/^﻿/, ''); // BOM UTF-8 (éditeurs Windows) : accepté par FiveM
  // heuristiques sur le code SANS commentaires ni chaînes (même longueur : les positions restent justes)
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  const bare = code
    .replace(/--\[(=*)\[[\s\S]*?\]\1\]/g, blank)
    .replace(/--[^\n]*/g, blank)
    .replace(/\[(=*)\[[\s\S]*?\]\1\]/g, blank)
    .replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, blank);
  const js = bare.match(/=>|\.then\s*\(|\bfetch\s*\(|JSON\.stringify|^\s*(const|let)\s+\w+\s*=|console\.log|[\w)\]]\s*(?:!==|===)\s*[\w'"(]|\}\s*else\s*\{/m);
  if (js && !/^\s*=+\s*$/.test(code.split('\n')[lineCol(code, js.index).line - 1] || '')) {
    const lc = lineCol(code, js.index);
    out.push(issue(file, lc.line, lc.col, 'error', `syntaxe JavaScript dans du Lua (« ${js[0].trim()} ») : en Lua → function(...) end, local, ~=, ==, nil, json.encode`));
  }
  try {
    require('luaparse').parse(cfxToLua(code), { luaVersion: '5.3', comments: false, locations: false });
  } catch (e) {
    const m = String(e.message).match(/^\[(\d+):(\d+)\]\s*(.*)$/);
    out.push(issue(file, m ? +m[1] : e.line, m ? +m[2] : e.column, 'error', `Lua : ${m ? m[3] : e.message}`));
  }
  // API qui N'EXISTENT PAS dans la base (inventées par les modèles) : erreur avec la bonne méthode
  const FAKE = [
    [/(?:FROM|INTO|UPDATE|JOIN|TABLE)\s+`?esx_society\b/i, 'la table esx_society n\'existe pas (ESX Legacy) : métier = tables jobs + job_grades, argent = addon_account « society_<job> »'],
    [/ESX\.GetSocietyAccount|ESX\.GetSociety\s*\(|ESX\.GetSocietyMoney/, 'ESX.GetSocietyAccount n\'existe pas : TriggerEvent(\'esx_addonaccount:getSharedAccount\', \'society_<job>\', function(acc) ... acc.addMoney(n) end)'],
    [/TriggerEvent\(\s*['"]esx:getSharedObject['"]/, 'ancienne méthode : mets \'@es_extended/imports.lua\' dans shared_scripts (ESX est alors global)'],
    [/Zox\.rateLimit\([^)]*,\s*\d{1,3}\s*\)/, 'Zox.rateLimit : le dernier argument est en MILLISECONDES (ex. 20000 pour 20 s)'],
    [/GetPlayerServerId\(\s*Zox\.closestPlayer\(/, 'Zox.closestPlayer() renvoie déjà l\'ID serveur : pas de GetPlayerServerId autour'],
  ];
  for (const [re, msg] of FAKE) {
    const m = bare.match(re) || code.match(re);
    if (m) { const lc = lineCol(code, m.index); out.push(issue(file, lc.line, lc.col, 'error', `API : ${msg}`)); }
  }
  // événements réseau : un event envoyé par l'AUTRE côté (TriggerClientEvent / TriggerServerEvent dans la ressource)
  // et écouté ici avec AddEventHandler doit être déclaré par RegisterNetEvent, sinon il n'arrive JAMAIS
  try {
    let root = path.dirname(path.resolve(file));
    // racine de la ressource : fxmanifest.lua, ou config.lua pendant l'écriture (le manifest est créé à la fin)
    const isRoot = (d) => fs.existsSync(path.join(d, 'fxmanifest.lua')) || fs.existsSync(path.join(d, 'config.lua'));
    for (let i = 0; i < 3 && !isRoot(root); i++) root = path.dirname(root);
    if (isRoot(root)) {
      const sent = new Set();
      const walk = (d, depth) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) { if (depth < 3 && !/^(stream|web|html|ui|nui|node_modules)$/i.test(e.name)) walk(p, depth + 1); continue; }
          if (!/\.lua$/i.test(e.name) || path.resolve(p) === path.resolve(file)) continue;
          const t = fs.readFileSync(p, 'utf8');
          for (const m of t.matchAll(/Trigger(?:Client|Server)Event\s*\(\s*['"]([^'"]+)['"]/g)) sent.add(m[1]);
        }
      };
      walk(root, 0);
      // table jamais créée : « function Taxi.getPlayer() » sans « Taxi = {} » nulle part → plantage au chargement
      const KNOWN = new Set(['ESX', 'Zox', 'Eco', 'Config', 'Bar', 'MySQL', 'lib', 'json', 'string', 'table', 'math', 'os', 'io', 'exports', 'Citizen', 'GlobalState', 'LocalPlayer', 'Player', 'Entity', 'QBCore', 'utf8', 'coroutine', 'debug', 'vector3', 'promise', 'source']);
      const allCode = [code, ...walkTexts(root)].join('\n');
      // toute affectation compte (« Taxi = {} », « local B = Billard », « X = setmetatable(…) », paramètres…)
      const defined = new Set([...allCode.matchAll(/(?:^|[\s;(,])(?:local\s+)?(\w+)\s*=(?!=)/gm)].map((m) => m[1]));
      for (const m of allCode.matchAll(/\bfunction\s*\w*\s*\(([^)]*)\)/g)) for (const p of m[1].split(',')) defined.add(p.trim());
      for (const m of allCode.matchAll(/\bfor\s+([\w\s,]+)\s+in\b/g)) for (const p of m[1].split(',')) defined.add(p.trim());
      for (const m of bare.matchAll(/\bfunction\s+(\w+)[.:]\w+\s*\(/g)) {
        if (KNOWN.has(m[1]) || defined.has(m[1])) continue;
        const lc = lineCol(code, m.index);
        out.push(issue(file, lc.line, lc.col, 'error', `La table « ${m[1]} » n'est jamais créée : ajoute « ${m[1]} = ${m[1]} or {} » en haut du fichier (sinon « attempt to index a nil value » au chargement)`));
        defined.add(m[1]);
      }
      const declared = new Set([...code.matchAll(/RegisterNetEvent\s*\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]));
      for (const m of code.matchAll(/AddEventHandler\s*\(\s*['"]([^'"]+)['"]/g)) {
        if (sent.has(m[1]) && !declared.has(m[1]) && bare.slice(m.index, m.index + 15) === 'AddEventHandler') {
          const lc = lineCol(code, m.index);
          out.push(issue(file, lc.line, lc.col, 'error', `Événement « ${m[1]} » envoyé par l'autre côté (Trigger…Event) mais pas déclaré ici : écris RegisterNetEvent('${m[1]}', function(...) ... end) au lieu de AddEventHandler, sinon il n'arrive jamais`));
        }
      }
    }
  } catch { /* lecture de la ressource impossible */ }
  // exports.<ressource>:<fonction>() : la fonction doit être VRAIMENT exportée par cette ressource dans la base
  // (les modèles inventent volontiers exports.zox_core:getESX, exports.zox_economy:getEco…)
  const seenExp = new Set();
  for (const m of code.matchAll(/exports\s*(?:\.\s*([\w-]+)|\[\s*['"]([\w-]+)['"]\s*\])\s*:\s*(\w+)\s*\(/g)) {
    const res = (m[1] || m[2]).toLowerCase();
    const fn = m[3];
    if (seenExp.has(res + ':' + fn) || bare.slice(m.index, m.index + 7) !== 'exports') continue; // dans un commentaire / une chaîne
    seenExp.add(res + ':' + fn);
    const dir = resourceDirs().get(res);
    if (!dir || path.resolve(file).toLowerCase().includes(`${path.sep}${res}${path.sep}`)) continue; // ressource externe ou elle-même
    const ex = exportsOf(dir);
    // aucune déclaration lisible (JS compilé, exports dynamiques) : on ne peut pas conclure → pas d'alerte
    if (ex.dynamic || !ex.names.size || ex.names.has(fn)) continue;
    const lc = lineCol(code, m.index);
    const list = [...ex.names].slice(0, 25).join(', ');
    out.push(issue(file, lc.line, lc.col, 'error', `API : exports.${res}:${fn}() n'existe pas — ${res} n'exporte ${list ? `que : ${list}` : 'aucune fonction'}. Pour ESX / Zox / Eco : globals via shared_scripts (@es_extended/imports.lua, @zox_lib/import.lua, @zox_economy/import.lua).`));
  }
  // requêtes SQL dans le Lua (oxmysql / mysql-async)
  const re = /(?:MySQL\.(?:query|insert|update|scalar|single|prepare|execute|rawExecute|transaction|Async\.\w+|Sync\.\w+)(?:\.await)?|exports\.oxmysql:\w+|exports\[['"]oxmysql['"]\]:\w+)\s*\(\s*(["'])((?:\\.|(?!\1).)*)\1|(?:MySQL\.\w+(?:\.await)?)\s*\(\s*\[\[([\s\S]*?)\]\]/g;
  let m;
  while ((m = re.exec(code))) {
    const sql = m[2] ?? m[3] ?? '';
    // requête construite dynamiquement (« 'SELECT … WHERE ' .. table.concat(…) ») : non vérifiable
    if (!sql || /\.\.\s*\w|%s/.test(sql) || sql.length < 8 || /^\s*(SHOW|DESCRIBE|DESC|EXPLAIN)\b/i.test(sql) || /^\s*\.\./.test(code.slice(re.lastIndex, re.lastIndex + 8))) continue;
    const err = sqlError(sql.replace(/\\(["'])/g, '$1'));
    if (err) { const lc = lineCol(code, m.index); out.push(issue(file, lc.line, lc.col, 'error', `SQL : ${err}`)); }
  }
  // côté client / serveur : une fonction de l'autre côté n'existe pas (erreur « attempt to call a nil value » en jeu)
  const norm = String(file).replace(/\\/g, '/').toLowerCase();
  const side = /\/client\/|\/cl_[^/]*\.lua$|\/client[^/]*\.lua$/.test(norm) ? 'client' : /\/server\/|\/sv_[^/]*\.lua$|\/server[^/]*\.lua$/.test(norm) ? 'server' : '';
  const WRONG = {
    client: [/\bESX\.(GetPlayerFromId|GetPlayerFromIdentifier|GetExtendedPlayers|GetPlayers|RegisterServerCallback|RegisterUsableItem)\b/, /\bMySQL\.\w+/, /\bexports\.oxmysql\b/, /\bTriggerClientEvent\s*\(/, /\bRegisterServerEvent\s*\(/, /\bxPlayer\.(addMoney|removeMoney|addAccountMoney|removeAccountMoney|setJob|addInventoryItem|removeInventoryItem)\b/],
    server: [/\bPlayerPedId\s*\(/, /\bESX\.ShowNotification\b/, /\bESX\.Game\.\w+/, /\bESX\.TriggerServerCallback\b/, /\bTriggerServerEvent\s*\(/, /\bSetNuiFocus\s*\(/, /\bGetPlayerServerId\s*\(/]
  };
  if (side) {
    for (const r of WRONG[side]) {
      const m2 = bare.match(r);
      if (m2) { const lc = lineCol(code, m2.index); out.push(issue(file, lc.line, lc.col, 'error', `« ${m2[0].replace(/\s*\($/, '')} » n'existe que côté ${side === 'client' ? 'serveur' : 'client'} : dans un script ${side}, passe par un event (TriggerServerEvent / TriggerClientEvent) ou un callback`)); }
    }
  }
  // require() : FiveM ne le fournit pas (sauf avec @ox_lib/init.lua) → le fichier doit être déclaré dans fxmanifest.lua
  const req = bare.match(/(^|[^.\w])require\s*\(?\s*$/m) || code.match(/(^|[^.\w:])require\s*\(?\s*['"][\w./-]+['"]/m);
  if (req && side) {
    let dir = path.dirname(String(file)), manifest = '';
    for (let k = 0; k < 4 && !manifest; k++, dir = path.dirname(dir)) {
      const f = path.join(dir, 'fxmanifest.lua');
      if (fs.existsSync(f)) manifest = fs.readFileSync(f, 'utf8');
    }
    if (manifest && !/@ox_lib\/init\.lua/.test(manifest)) {
      const lc = lineCol(code, req.index + req[1].length);
      out.push(issue(file, lc.line, lc.col, 'error', 'require() n\'existe pas dans FiveM (sans ox_lib) : retire-le et déclare le fichier dans fxmanifest.lua (client_scripts / server_scripts)'));
    }
  }
  // fonctions ESX souvent inventées par les modèles
  const fake = bare.match(/\bESX\.(InputBox|ShowInputBox|OpenInputDialog|Notify|GetPlayer|AddMoney)\s*\(/);
  if (fake) { const lc = lineCol(code, fake.index); out.push(issue(file, lc.line, lc.col, 'error', `ESX.${fake[1]} n'existe pas : vérifie l'API avec read_docs ou search_files (saisie : ESX.UI.Menu.Open('dialog', …) ou lib.inputDialog d'ox_lib)`)); }
  return out;
}

// ---------------------------------------------------------------------------
// SQL (MariaDB / MySQL)
// ---------------------------------------------------------------------------
let sqlParser = null;
function sqlError(sql) {
  try {
    if (!sqlParser) { const { Parser } = require('node-sql-parser'); sqlParser = new Parser(); }
    const clean = sql.replace(/@\w+/g, '?').replace(/:\w+\b/g, '?');
    let firstErr = null;
    for (const database of ['MariaDB', 'MySQL']) {
      try { sqlParser.astify(clean, { database }); return null; } catch (e) { firstErr = firstErr || e; }
    }
    // l'analyseur ne connaît pas toutes les extensions MariaDB : on ne bloque que les erreurs de syntaxe nettes
    const msg = String(firstErr?.message || firstErr || '');
    const near = msg.match(/but "([^"]+)" found/);
    return `${near ? `syntaxe invalide près de « ${near[1]} »` : msg.slice(0, 160)}`;
  } catch (e) { return null; }
}
function checkSqlFile(file, code) {
  const out = [];
  // instructions séparées par ';' hors chaînes (DELIMITER non géré : ignoré)
  if (/^\s*DELIMITER\b/im.test(code)) return out;
  let start = 0; let q = null;
  const stmts = [];
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (q) { if (c === q && code[i - 1] !== '\\') q = null; continue; }
    if (c === '\'' || c === '"' || c === '`') { q = c; continue; }
    if (c === '-' && code[i + 1] === '-') { const e = code.indexOf('\n', i); i = e < 0 ? code.length : e; continue; }
    if (c === '/' && code[i + 1] === '*') { const e = code.indexOf('*/', i + 2); i = e < 0 ? code.length : e + 1; continue; }
    if (c === ';') { stmts.push([start, code.slice(start, i)]); start = i + 1; }
  }
  stmts.push([start, code.slice(start)]);
  for (const [at, s] of stmts) {
    const body = s.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, '').trim();
    if (!body) continue;
    const err = sqlError(body);
    if (err) { const lc = lineCol(code, at + s.search(/\S/)); out.push(issue(file, lc.line, lc.col, 'error', `SQL : ${err}`)); }
  }
  return out;
}

// ---------------------------------------------------------------------------
// JavaScript / TypeScript
// ---------------------------------------------------------------------------
function checkJs(file, code, ext) {
  const ts = /^\.(ts|tsx|mts|cts)$/.test(ext);
  const plugins = ['jsx', 'classProperties', 'topLevelAwait', 'importAttributes', 'decorators-legacy'];
  if (ts) plugins.push('typescript');
  try {
    require('@babel/parser').parse(code, { sourceType: 'unambiguous', allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true, errorRecovery: false, plugins: ts ? plugins.filter((p) => p !== 'jsx' || ext === '.tsx') : plugins });
    return [];
  } catch (e) {
    return [issue(file, e.loc?.line, (e.loc?.column ?? 0) + 1, 'error', `${ts ? 'TypeScript' : 'JavaScript'} : ${String(e.message).replace(/\s*\(\d+:\d+\)\s*$/, '')}`)];
  }
}

// ---------------------------------------------------------------------------
// HTML / CSS
// ---------------------------------------------------------------------------
const HTML_IGNORE = new Set(['missing-doctype', 'non-void-html-element-start-tag-with-trailing-solidus', 'end-tag-with-trailing-solidus', 'duplicate-attribute', 'missing-whitespace-between-attributes']);
function checkHtml(file, code) {
  const out = [];
  try {
    const parse5 = require('parse5');
    parse5.parse(code, {
      sourceCodeLocationInfo: true,
      onParseError: (err) => {
        if (HTML_IGNORE.has(err.code)) return;
        const level = /eof-in|unexpected-null|missing-end-tag-name|abrupt|unexpected-character-in-attribute-name|eof-before-tag-name/.test(err.code) ? 'error' : 'warn';
        out.push(issue(file, err.startLine, err.startCol, level, `HTML : ${err.code}`));
      }
    });
  } catch (e) { out.push(issue(file, 0, 0, 'error', `HTML : ${e.message}`)); }
  // balises non fermées les plus courantes (le parseur HTML les tolère, le rendu non)
  for (const tag of ['div', 'section', 'ul', 'table', 'form', 'script', 'style', 'main', 'header', 'footer', 'nav', 'button', 'span']) {
    const open = (code.match(new RegExp(`<${tag}\\b`, 'gi')) || []).length;
    const close = (code.match(new RegExp(`</${tag}\\s*>`, 'gi')) || []).length;
    if (open !== close && open + close > 0) out.push(issue(file, 0, 0, open > close ? 'error' : 'warn', `HTML : <${tag}> ouvert ${open} fois, fermé ${close} fois`));
  }
  // scripts inline
  for (const m of code.matchAll(/<script\b(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/type=["'](?!text\/javascript|module)/i.test(m[1]) || !m[2].trim()) continue;
    const base = lineCol(code, m.index + m[0].indexOf('>') + 1).line - 1;
    for (const i of checkJs(file, m[2], '.js')) out.push({ ...i, line: i.line + base, msg: `script intégré : ${i.msg}` });
  }
  // styles inline
  for (const m of code.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    const base = lineCol(code, m.index + m[0].indexOf('>') + 1).line - 1;
    for (const i of checkCss(file, m[1])) out.push({ ...i, line: i.line + base, msg: `style intégré : ${i.msg}` });
  }
  // fichiers locaux référencés (src / href) introuvables
  const dir = path.dirname(file);
  for (const m of code.matchAll(/\b(?:src|href)\s*=\s*["']([^"'#?]+)[^"']*["']/gi)) {
    const ref = m[1].trim();
    if (!ref || /^(https?:|nui:|data:|mailto:|tel:|javascript:|\/\/|#|\{|\$)/i.test(ref) || /cfx-nui-/.test(ref)) continue;
    const abs = ref.startsWith('/') ? null : path.resolve(dir, decodeURIComponent(ref));
    if (abs && !fs.existsSync(abs)) { const lc = lineCol(code, m.index); out.push(issue(file, lc.line, lc.col, 'error', `fichier référencé introuvable : ${ref}`)); }
  }
  return out;
}
function checkCss(file, code) {
  const out = [];
  try {
    require('css-tree').parse(code, {
      positions: true,
      onParseError: (e) => out.push(issue(file, e.line, e.column, 'error', `CSS : ${e.formattedMessage ? e.formattedMessage.split('\n')[0] : e.message}`))
    });
  } catch (e) { out.push(issue(file, 0, 0, 'error', `CSS : ${e.message}`)); }
  const open = (code.match(/\{/g) || []).length;
  const close = (code.match(/\}/g) || []).length;
  if (open !== close) out.push(issue(file, 0, 0, 'error', `CSS : ${open} « { » pour ${close} « } »`));
  return out.slice(0, 15);
}

// ---------------------------------------------------------------------------
// Données : JSON / XML / YAML
// ---------------------------------------------------------------------------
function checkJson(file, code) {
  try { JSON.parse(code.replace(/^\uFEFF/, '')); return []; } catch (e) {
    const pos = Number((String(e.message).match(/position (\d+)/) || [])[1]);
    const lc = Number.isFinite(pos) ? lineCol(code, pos) : { line: 0, col: 0 };
    return [issue(file, lc.line, lc.col, 'error', `JSON : ${e.message}`)];
  }
}
function checkXml(file, code) {
  try {
    const r = require('fast-xml-parser').XMLValidator.validate(code.replace(/^\uFEFF/, ''), { allowBooleanAttributes: true });
    if (r === true) return [];
    return [issue(file, r.err?.line, r.err?.col, 'error', `XML : ${r.err?.msg || 'invalide'}`)];
  } catch (e) { return [issue(file, 0, 0, 'error', `XML : ${e.message}`)]; }
}
function checkYaml(file, code) {
  try {
    const docs = require('yaml').parseAllDocuments(code);
    const out = [];
    for (const d of docs) for (const e of d.errors || []) out.push(issue(file, e.linePos?.[0]?.line, e.linePos?.[0]?.col, 'error', `YAML : ${e.message.split('\n')[0]}`));
    return out;
  } catch (e) { return [issue(file, 0, 0, 'error', `YAML : ${e.message}`)]; }
}

// ---------------------------------------------------------------------------
// Python / PowerShell (vrais analyseurs)
// ---------------------------------------------------------------------------
let pythonExe;
function findPython() {
  if (pythonExe !== undefined) return pythonExe;
  pythonExe = null;
  const cands = [];
  try { const b = require('./fivem').findBlender?.(); if (b) { const d = path.dirname(b); for (const v of fs.readdirSync(d)) if (/^\d+\.\d+$/.test(v)) cands.push(path.join(d, v, 'python', 'bin', 'python.exe')); } } catch { /* */ }
  const local = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python');
  try { for (const v of fs.readdirSync(local).sort().reverse()) cands.push(path.join(local, v, 'python.exe')); } catch { /* */ }
  pythonExe = cands.find((p) => fs.existsSync(p)) || 'python';
  return pythonExe;
}
async function checkPython(file) {
  const r = await run(findPython(), ['-c', 'import ast,sys\nf=sys.argv[1]\ntry:\n ast.parse(open(f,encoding="utf-8-sig").read(),f)\nexcept SyntaxError as e:\n print(f"{e.lineno}|{e.offset}|{e.msg}")', file]);
  if (r.missing) return [];
  const m = r.out.trim().match(/^(\d+)\|(\d+|None)\|(.*)$/m);
  return m ? [issue(file, +m[1], +m[2] || 0, 'error', `Python : ${m[3]}`)] : [];
}
async function checkPowershell(file) {
  const ps = `$e=$null;$t=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${file.replace(/'/g, "''")}',[ref]$t,[ref]$e);$e|%{"$($_.Extent.StartLineNumber)|$($_.Extent.StartColumnNumber)|$($_.Message)"}`;
  const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps]);
  return r.out.split('\n').map((l) => l.trim().match(/^(\d+)\|(\d+)\|(.*)$/)).filter(Boolean).slice(0, 10).map((m) => issue(file, +m[1], +m[2], 'error', `PowerShell : ${m[3]}`));
}

// ---------------------------------------------------------------------------
// FiveM : fxmanifest + server.cfg
// ---------------------------------------------------------------------------
function globExists(dir, pattern) {
  if (!/[*?]/.test(pattern)) return fs.existsSync(path.join(dir, pattern));
  const parts = pattern.split(/[\\/]/);
  const walk = (d, i) => {
    if (i >= parts.length) return true;
    const p = parts[i];
    if (p === '**') { if (walk(d, i + 1)) return true; try { for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.isDirectory() && walk(path.join(d, e.name), i)) return true; } catch { /* */ } return false; }
    const re = new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');
    try { for (const e of fs.readdirSync(d, { withFileTypes: true })) if (re.test(e.name) && (i === parts.length - 1 || e.isDirectory()) && walk(path.join(d, e.name), i + 1)) return true; } catch { /* */ }
    return false;
  };
  return walk(dir, 0);
}
function checkManifest(file, code) {
  const out = [];
  const dir = path.dirname(file);
  if (!/\bfx_version\b/.test(code)) out.push(issue(file, 1, 1, 'error', 'fxmanifest : fx_version manquant (ex. fx_version \'cerulean\')'));
  if (!/\bgame\s*['"]|\bgames\s*\{/.test(code)) out.push(issue(file, 1, 1, 'warn', 'fxmanifest : game \'gta5\' manquant'));
  const re = /\b(client_scripts?|server_scripts?|shared_scripts?|files?|ui_page|data_file\s*['"][^'"]+['"])\s*(\{[\s\S]*?\}|['"][^'"]+['"])/g;
  let m;
  while ((m = re.exec(code))) {
    for (const s of m[2].matchAll(/['"]([^'"]+)['"]/g)) {
      const ref = s[1];
      if (ref.startsWith('@') || /^https?:/.test(ref) || /^(gta5|rdr3|cerulean|bodacious|adamant)$/.test(ref)) continue;
      // audio : FiveM résout « x_game.dat » en « x_game.dat151.rel » (idem .dat54 / .dat10…)
      const audioRel = /\.dat$/i.test(ref) && (() => { try { return fs.readdirSync(path.join(dir, path.dirname(ref))).some((f) => f.toLowerCase().startsWith(path.basename(ref).toLowerCase()) && /\.rel$/i.test(f)); } catch { return false; } })();
      if (!audioRel && !globExists(dir, ref)) { const lc = lineCol(code, m.index); out.push(issue(file, lc.line, lc.col, 'error', `fxmanifest : « ${ref} » introuvable dans la ressource`)); }
    }
  }
  return out;
}
let resIndex = { at: 0, base: '', names: new Set() };
function resourceNames(resourcesDir) {
  if (resIndex.base === resourcesDir && Date.now() - resIndex.at < 60_000) return resIndex.names;
  const names = new Set();
  const walk = (d, depth) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      const p = path.join(d, e.name);
      if (/^\[.*\]$/.test(e.name)) { if (depth < 4) walk(p, depth + 1); continue; }
      if (fs.existsSync(path.join(p, 'fxmanifest.lua')) || fs.existsSync(path.join(p, '__resource.lua'))) names.add(e.name.toLowerCase());
    }
  };
  walk(resourcesDir, 0);
  resIndex = { at: Date.now(), base: resourcesDir, names };
  return names;
}
function checkCfg(file, code) {
  const out = [];
  const res = path.join(path.dirname(file), 'resources');
  if (!fs.existsSync(res)) return out;
  const names = resourceNames(res);
  code.split('\n').forEach((l, i) => {
    const m = l.match(/^\s*(?:ensure|start)\s+([^\s#]+)/i);
    if (m && !/^\[.*\]$/.test(m[1]) && !names.has(m[1].toLowerCase())) out.push(issue(file, i + 1, 1, 'warn', `server.cfg : ressource « ${m[1]} » introuvable dans resources/`));
  });
  return out;
}

// ---------------------------------------------------------------------------
// Binaires : images, textures, ressources GTA, audio, polices
// ---------------------------------------------------------------------------
const pow2 = (n) => n > 0 && (n & (n - 1)) === 0;
function sniff(buf) {
  if (buf.length < 12) return 'vide';
  if (buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') return 'png';
  if (buf[0] === 0xFF && buf[1] === 0xD8) return 'jpg';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (buf.toString('ascii', 0, 3) === 'GIF') return 'gif';
  if (buf.toString('ascii', 0, 2) === 'BM') return 'bmp';
  if (buf.toString('ascii', 0, 4) === 'DDS ') return 'dds';
  if (buf.toString('ascii', 0, 4) === 'RSC7') return 'rsc7';
  if (buf.toString('ascii', 0, 4) === 'OggS') return 'ogg';
  if (buf.toString('ascii', 0, 3) === 'ID3' || (buf[0] === 0xFF && (buf[1] & 0xE0) === 0xE0)) return 'mp3';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE') return 'wav';
  if (buf.toString('ascii', 0, 4) === 'wOFF' || buf.toString('ascii', 0, 4) === 'wOF2') return 'woff';
  if (buf.readUInt32BE(0) === 0x00010000 || buf.toString('ascii', 0, 4) === 'OTTO') return 'ttf';
  if (buf.toString('ascii', 0, 2) === 'PK') return 'zip';
  return 'inconnu';
}
const EXT_KIND = { png: 'png', jpg: 'jpg', jpeg: 'jpg', webp: 'webp', gif: 'gif', bmp: 'bmp', dds: 'dds', ogg: 'ogg', mp3: 'mp3', wav: 'wav', woff: 'woff', woff2: 'woff', ttf: 'ttf', otf: 'ttf', ydr: 'rsc7', ydd: 'rsc7', yft: 'rsc7', ytd: 'rsc7', ybn: 'rsc7', ycd: 'rsc7', ynv: 'rsc7', ymap: 'rsc7?', ytyp: 'rsc7?', zip: 'zip', rpf: 'rpf' };
function imageSize(buf, kind) {
  try {
    if (kind === 'png') return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
    if (kind === 'gif') return [buf.readUInt16LE(6), buf.readUInt16LE(8)];
    if (kind === 'bmp') return [buf.readInt32LE(18), Math.abs(buf.readInt32LE(22))];
    if (kind === 'dds') return [buf.readUInt32LE(16), buf.readUInt32LE(12)];
    if (kind === 'jpg') {
      let i = 2;
      while (i < buf.length) {
        if (buf[i] !== 0xFF) { i++; continue; }
        const mk = buf[i + 1];
        if (mk >= 0xC0 && mk <= 0xCF && ![0xC4, 0xC8, 0xCC].includes(mk)) return [buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5)];
        i += 2 + buf.readUInt16BE(i + 2);
      }
    }
    if (kind === 'webp') {
      const c = buf.toString('ascii', 12, 16);
      if (c === 'VP8X') return [1 + buf.readUIntLE(24, 3), 1 + buf.readUIntLE(27, 3)];
      if (c === 'VP8L') { const b = buf.readUInt32LE(21); return [1 + (b & 0x3FFF), 1 + ((b >> 14) & 0x3FFF)]; }
      if (c === 'VP8 ') return [buf.readUInt16LE(26) & 0x3FFF, buf.readUInt16LE(28) & 0x3FFF];
    }
  } catch { /* */ }
  return null;
}
function checkBinary(file) {
  const out = [];
  const ext = path.extname(file).slice(1).toLowerCase();
  let buf;
  try { buf = fs.readFileSync(file); } catch (e) { return [issue(file, 0, 0, 'error', `illisible : ${e.message}`)]; }
  const kind = sniff(buf);
  const want = EXT_KIND[ext];
  if (kind === 'vide') return [issue(file, 0, 0, 'error', 'fichier vide ou tronqué')];
  if (want === 'rpf') return buf.toString('ascii', 0, 4) === 'RPF7' ? [] : [issue(file, 0, 0, 'error', 'archive RPF invalide (en-tête RPF7 absent)')];
  if (want === 'rsc7?') { if (kind !== 'rsc7' && !/^\s*</.test(buf.toString('utf8', 0, 64))) out.push(issue(file, 0, 0, 'error', `.${ext} corrompu (ni ressource RSC7 ni XML)`)); return out; }
  if (want && want !== kind) {
    out.push(issue(file, 0, 0, 'error', kind === 'inconnu' ? `fichier .${ext} corrompu ou d'un autre format` : `le fichier .${ext} est en réalité un ${kind.toUpperCase()} : renomme-le ou convertis-le`));
    return out;
  }
  if (/^(png|jpg|webp|gif|bmp)$/.test(kind)) {
    const size = imageSize(buf, kind);
    if (!size || !size[0] || !size[1]) return [issue(file, 0, 0, 'error', 'image corrompue (dimensions illisibles)')];
    if (kind !== 'webp') {
      try {
        const img = require('electron').nativeImage.createFromBuffer(buf);
        if (img.isEmpty() && /^(png|jpg|bmp)$/.test(kind)) out.push(issue(file, 0, 0, 'error', 'image corrompue (impossible à décoder)'));
      } catch { /* hors Electron */ }
    }
    const [w, h] = size;
    const texture = /[\\/](stream|textures?|ytd)[\\/]/i.test(file) || /_(d|n|s|diff|norm|spec|albedo|normal|rough)\.\w+$/i.test(file);
    if (texture && (!pow2(w) || !pow2(h))) out.push(issue(file, 0, 0, 'warn', `texture ${w}x${h} : pas en puissance de 2 (512, 1024, 2048…) → flou / mipmaps cassés en jeu`));
    if (w > 8192 || h > 8192) out.push(issue(file, 0, 0, 'warn', `image énorme (${w}x${h})`));
    if (buf.length > 6 * 1024 * 1024 && /[\\/](html|web|ui|nui|assets|img|images)[\\/]/i.test(file)) out.push(issue(file, 0, 0, 'warn', `image lourde pour une interface (${(buf.length / 1048576).toFixed(1)} Mo) : compresse-la (WebP / JPG)`));
  } else if (kind === 'dds') {
    const [w, h] = imageSize(buf, 'dds') || [0, 0];
    if (!w || !h) out.push(issue(file, 0, 0, 'error', 'DDS corrompu'));
    else if (!pow2(w) || !pow2(h)) out.push(issue(file, 0, 0, 'warn', `texture DDS ${w}x${h} : pas en puissance de 2`));
    if (buf.length < 128 + (w * h) / 2 / 2) out.push(issue(file, 0, 0, 'error', 'DDS tronqué (données incomplètes)'));
  } else if (kind === 'rsc7') {
    if (buf.length < 16) out.push(issue(file, 0, 0, 'error', 'ressource GTA tronquée'));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Point d'entrée
// ---------------------------------------------------------------------------
const TEXT_EXT = /\.(lua|js|mjs|cjs|jsx|ts|tsx|mts|cts|json|html?|css|sql|py|ps1|psm1|xml|meta|svg|ya?ml|cfg|md|txt|vue|ini|toml|csv)$/i;
const BIN_EXT = /\.(png|jpe?g|webp|gif|bmp|dds|ogg|mp3|wav|woff2?|ttf|otf|ydr|ydd|yft|ytd|ybn|ycd|ynv|ymap|ytyp|rpf)$/i;

/** Vérifie un contenu texte (avant ou après écriture). rel = nom de fichier (pour l'extension). */
async function checkText(file, code) {
  const ext = path.extname(file).toLowerCase();
  const base = path.basename(file).toLowerCase();
  const out = [];
  if (code.includes('\u0000')) out.push(issue(file, 0, 0, 'error', 'caractère nul dans un fichier texte (fichier binaire ou corrompu)'));
  const mj = code.match(MOJIBAKE);
  if (mj) { const lc = lineCol(code, mj.index); out.push(issue(file, lc.line, lc.col, 'error', `texte mal encodé (« ${code.slice(mj.index, mj.index + 12).split('\n')[0]} ») : accents cassés, réécris en UTF-8`)); }
  if (ext === '.lua') { out.push(...checkLua(file, code)); if (base === 'fxmanifest.lua' || base === '__resource.lua') out.push(...checkManifest(file, code)); }
  else if (/^\.(js|mjs|cjs|jsx|ts|tsx|mts|cts)$/.test(ext)) out.push(...checkJs(file, code, ext));
  else if (ext === '.json') out.push(...checkJson(file, code));
  else if (ext === '.html' || ext === '.htm') out.push(...checkHtml(file, code));
  else if (ext === '.css') out.push(...checkCss(file, code));
  else if (ext === '.sql') out.push(...checkSqlFile(file, code));
  else if (/^\.(xml|meta|svg)$/.test(ext)) out.push(...checkXml(file, code));
  else if (ext === '.yml' || ext === '.yaml') out.push(...checkYaml(file, code));
  else if (base === 'server.cfg') out.push(...checkCfg(file, code));
  return out;
}

/** Vérifie un fichier sur disque. */
async function checkFile(file) {
  try {
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) return [];
    if (BIN_EXT.test(file)) return checkBinary(file);
    if (!TEXT_EXT.test(file)) return [];
    if (fs.statSync(file).size > 3 * 1024 * 1024) return [];
    const code = fs.readFileSync(file, 'utf8');
    const out = await checkText(file, code);
    if (/\.py$/i.test(file)) out.push(...await checkPython(file));
    if (/\.psm?1$/i.test(file)) out.push(...await checkPowershell(file));
    return out;
  } catch (e) {
    log.warn(`${file} : ${e.message}`);
    return [];
  }
}

/** Vérifie un fichier ou un dossier (récursif). */
async function checkPath(p, { maxFiles = 600 } = {}) {
  const files = [];
  const walk = (d, depth) => {
    if (files.length >= maxFiles || depth > 8) return;
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.test(e.name) || /^stream$/i.test(e.name)) walk(full, depth + 1); }
      else if (TEXT_EXT.test(e.name) || BIN_EXT.test(e.name)) files.push(full);
      if (files.length >= maxFiles) return;
    }
  };
  if (fs.existsSync(p) && fs.statSync(p).isDirectory()) walk(p, 0); else files.push(p);
  const issues = [];
  for (const f of files) issues.push(...await checkFile(f));
  return { files: files.length, issues, truncated: files.length >= maxFiles };
}

/** Texte lisible pour l'agent. */
function format(issues, max = 30) {
  const errs = issues.filter((i) => i.level === 'error');
  const warns = issues.filter((i) => i.level === 'warn');
  const lines = [...errs, ...warns].slice(0, max).map((i) => `${i.level === 'error' ? 'ERREUR' : 'attention'} ${i.file.replace(/\\/g, '/')}${i.line ? `:${i.line}${i.col ? `:${i.col}` : ''}` : ''} — ${i.msg}`);
  if (errs.length + warns.length > max) lines.push(`… et ${errs.length + warns.length - max} autre(s)`);
  return lines.join('\n');
}

module.exports = { checkText, checkFile, checkPath, format, fixMojibake, sqlError };
