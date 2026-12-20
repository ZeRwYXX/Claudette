/**
 * assistants.js — Espace « Chat » : assistants personnalisables (Traduction, Annonces Discord…).
 *
 * Chaque assistant = des instructions + une fiche « à retenir » (préférences de l'utilisateur),
 * prise en compte à chaque message si la case est cochée. Tous ont des outils :
 *   - calculate      : calcul EXACT (le modèle ne calcule jamais de tête), avec fonctions audio
 *   - analyze_image  : ré-examine une image jointe avec une question précise (vision)
 *   - remember       : met à jour la fiche (« j'ai acheté un nouveau caisson » → retenu pour la suite)
 *   - web_search / fetch_url si la recherche web est activée
 */
const settings = require('./settings');
const log = require('./logger').scope('assistants');

// ---------------------------------------------------------------------------
// Assistants fournis (modifiables ; l'utilisateur peut en créer d'autres)
// ---------------------------------------------------------------------------
const BUILTIN = [
  {
    id: 'normal',
    name: 'Assistant',
    icon: 'message',
    description: 'General assistant: questions, writing, advice, image analysis, calculations.',
    system: [
      'You are a versatile, precise and warm personal assistant. You answer clearly, with structure (Markdown).',
      'Get straight to the point; only go into detail when it helps. If the request is ambiguous, choose the most likely interpretation and state it in one sentence.'
    ].join('\n'),
    profileLabel: 'What the assistant should know about you',
    profile: '',
    useProfile: true,
    placeholder: 'Ask your question, paste a text or attach an image…'
  },
  {
    id: 'traduction',
    name: 'English translation',
    icon: 'globe',
    description: 'Write a text: it translates it into English, ready to copy.',
    system: [
      'You are a professional translator into English.',
      'For each text received: translate it into natural, faithful English (tone, register, emojis, formatting and line breaks kept).',
      'Answer ONLY with the translation, in ONE SINGLE ```text … ``` code block. No words before or after, no explanation, no note.',
      'If the user asks for a change (“more formal”, “shorter”, “keep this word”), send back the full corrected translation, still alone in a ```text block.',
      'Proper nouns, nicknames, commands and links stay as they are.'
    ].join('\n'),
    profileLabel: 'Translation preferences (US / UK English, tone, words never to translate…)',
    profile: '',
    useProfile: true,
    noTools: true,
    format: 'block',
    placeholder: 'Write the text to translate into English…'
  },
  {
    id: 'discord',
    name: 'Discord announcements',
    icon: 'megaphone',
    description: 'Writes Discord announcements with all of Discord\'s formatting, ready to copy and paste.',
    system: [
      'You write punchy, well-presented Discord announcements, in the user\'s language (unless asked otherwise).',
      'Use all of Discord\'s Markdown formatting when it serves the message:',
      '  # Title / ## Subtitle / ### Section ; -# small grey text (subtext) ; **bold** ; *italic* ; __underline__ ; ~~strikethrough~~ ; ||spoiler|| ;',
      '  > quote (one line) ; >>> multi-line quote ; `code` ; “- ” and “1. ” lists (with indented sub-lists) ; [link text](https://…) (masked links) ;',
      '  mentions @everyone / @here / <@&ID_ROLE> / <#ID_SALON> ; timestamps <t:UNIX:F> (full date), <t:UNIX:R> (relative), <t:UNIX:D>, <t:UNIX:t> ; emojis :name: or Unicode.',
      'Rules:',
      '- Answer with the FULL announcement in ONE SINGLE ```md … ``` block so it copies in one click. No triple backticks inside the announcement.',
      '- After the block, at most ONE short suggestion sentence (the character count is shown by the app, don\'t write it). Aim for under 2000 characters (Discord limit; 4000 with Nitro).',
      '- Clear structure: hook, key information (what, when, where, how), call to action, signature. Give it air with blank lines and relevant emojis, without overdoing it.',
      '- Dates: the app gives you the exact Unix timestamps of the dates mentioned (“EXACT Unix timestamps”): copy them into <t:…:F> and <t:…:R>. Without this line, calculate it with calculate (unix(...)) — never from memory.',
      '- If the user asks for a change, send back the full corrected announcement in a new block.'
    ].join('\n'),
    profileLabel: 'Your Discord server\'s info (name, role and channel IDs, signature, tone…)',
    profile: '',
    useProfile: true,
    placeholder: 'Describe the announcement: topic, info, date, tone, mentions…'
  }
];

function list() {
  const saved = settings.get().assistants;
  const byId = new Map((Array.isArray(saved) ? saved : []).map((a) => [a.id, a]));
  // assistants fournis (avec les modifications de l'utilisateur) + assistants créés par l'utilisateur
  const out = BUILTIN.map((b) => ({ ...b, ...(byId.get(b.id) || {}), builtin: true }));
  for (const a of byId.values()) if (!BUILTIN.some((b) => b.id === a.id) && !a.deleted) out.push({ icon: 'sparkle', profile: '', useProfile: true, ...a, builtin: false });
  return out.filter((a) => !a.deleted);
}

function get(id) {
  return list().find((a) => a.id === id) || list()[0];
}

function save(a) {
  if (!a || !a.id) throw new Error('invalid assistant');
  const cur = (settings.get().assistants || []).filter((x) => x.id !== a.id);
  const keep = ['id', 'name', 'icon', 'description', 'system', 'profile', 'profileLabel', 'useProfile', 'placeholder', 'noTools', 'format', 'think', 'deleted'];
  const clean = Object.fromEntries(Object.entries(a).filter(([k]) => keep.includes(k)));
  settings.set({ assistants: [...cur, clean] });
  return get(a.id);
}

function remove(id) {
  const b = BUILTIN.find((x) => x.id === id);
  if (b) return reset(id);
  settings.set({ assistants: (settings.get().assistants || []).filter((x) => x.id !== id) });
  return true;
}

/** Assistant fourni : retour aux réglages d'origine (en gardant la fiche « à retenir »). */
function reset(id) {
  const old = (settings.get().assistants || []).find((x) => x.id === id);
  const rest = (settings.get().assistants || []).filter((x) => x.id !== id);
  settings.set({ assistants: old?.profile ? [...rest, { id, profile: old.profile }] : rest });
  return get(id);
}

// ---------------------------------------------------------------------------
// Calculatrice exacte (sans eval libre : seuls nombres, opérateurs et fonctions autorisées)
// ---------------------------------------------------------------------------
const C = 343; // vitesse du son (m/s, ~20 °C)
const FN = {
  sqrt: Math.sqrt, cbrt: Math.cbrt, abs: Math.abs, round: (x, d = 0) => Math.round(x * 10 ** d) / 10 ** d, floor: Math.floor, ceil: Math.ceil,
  min: Math.min, max: Math.max, pow: Math.pow, exp: Math.exp, ln: Math.log, log: Math.log10, log10: Math.log10, log2: Math.log2,
  sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan, deg: (r) => r * 180 / Math.PI, rad: (d) => d * Math.PI / 180,
  sum: (...a) => a.reduce((x, y) => x + y, 0), avg: (...a) => a.reduce((x, y) => x + y, 0) / a.length, pct: (part, total) => part / total * 100,
  // audio / électricité
  par: (...r) => 1 / r.reduce((s, x) => s + 1 / x, 0),                 // impédances en parallèle
  serie: (...r) => r.reduce((s, x) => s + x, 0),                        // impédances en série
  dbsum: (...d) => 10 * Math.log10(d.reduce((s, x) => s + 10 ** (x / 10), 0)), // addition de niveaux (sources non corrélées)
  db2ratio: (db) => 10 ** (db / 10), ratio2db: (r) => 10 * Math.log10(r),       // puissance
  dbv2ratio: (db) => 10 ** (db / 20), ratio2dbv: (r) => 20 * Math.log10(r),     // tension / pression
  spl: (sens, watts, dist = 1) => sens + 10 * Math.log10(watts) - 20 * Math.log10(dist), // SPL max théorique (sensibilité 1W/1m)
  splmulti: (sens, watts, n, dist = 1) => sens + 10 * Math.log10(watts) + 20 * Math.log10(n) - 20 * Math.log10(dist), // n enceintes couplées (basses)
  watts: (v, r) => v * v / r, volts: (w, r) => Math.sqrt(w * r), amps: (w, r) => Math.sqrt(w / r), ohm: (v, i) => v / i,
  courant: (w, v = 230, pf = 0.9) => w / (v * pf),                     // intensité secteur
  delay: (m) => m / C * 1000, distance: (ms) => ms / 1000 * C, lambda: (f) => C / f, // délai (ms), longueur d'onde (m)
  cable: (len, mm2, load) => { const r = 2 * len * 0.0172 / mm2; return 20 * Math.log10(load / (load + r)); }, // perte (dB) d'un câble HP aller-retour cuivre
  cabler: (len, mm2) => 2 * len * 0.0172 / mm2,                         // résistance du câble (ohms)
  damping: (load, len, mm2, out = 0.01) => load / (out + 2 * len * 0.0172 / mm2), // facteur d'amortissement réel
  unix: (y, mo, d, h = 0, mi = 0, tz = 1) => Math.floor(Date.UTC(y, mo - 1, d, h - tz, mi) / 1000) // timestamp Unix (tz = décalage UTC, Paris : 1 hiver / 2 été)
};
const CONST = { pi: Math.PI, PI: Math.PI, e: Math.E, E: Math.E, c: C };

/**
 * Transformations de texte EXACTES (le modèle ne recopie jamais de tête un e-mail, un mot de passe, une clé…).
 * op : upper | lower | title | capitalize | reverse | count | trim | slug | nospace | sort | unique | base64 | unbase64 | urlencode | urldecode
 */
function textTransform(text, op) {
  const t = String(text ?? '');
  const o = String(op || 'upper').toLowerCase().replace(/[^a-z0-9]/g, '');
  const ops = {
    upper: () => t.toLocaleUpperCase('fr-FR'), majuscule: () => t.toLocaleUpperCase('fr-FR'), majuscules: () => t.toLocaleUpperCase('fr-FR'),
    lower: () => t.toLocaleLowerCase('fr-FR'), minuscule: () => t.toLocaleLowerCase('fr-FR'), minuscules: () => t.toLocaleLowerCase('fr-FR'),
    title: () => t.toLocaleLowerCase('fr-FR').replace(/(^|[\s\-'’])(\p{L})/gu, (m, a, b) => a + b.toLocaleUpperCase('fr-FR')),
    capitalize: () => t.charAt(0).toLocaleUpperCase('fr-FR') + t.slice(1),
    reverse: () => [...t].reverse().join(''),
    count: () => `${[...t].length} characters, ${t.trim() ? t.trim().split(/\s+/).length : 0} words, ${t.split('\n').length} line(s)`,
    trim: () => t.split('\n').map((l) => l.trim()).join('\n').trim(),
    slug: () => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
    nospace: () => t.replace(/\s+/g, ''),
    sort: () => t.split('\n').sort((a, b) => a.localeCompare(b, 'fr')).join('\n'),
    unique: () => [...new Set(t.split('\n'))].join('\n'),
    base64: () => Buffer.from(t, 'utf8').toString('base64'),
    unbase64: () => Buffer.from(t, 'base64').toString('utf8'),
    urlencode: () => encodeURIComponent(t),
    urldecode: () => decodeURIComponent(t)
  };
  if (!ops[o]) throw new Error(`unknown op “${op}”: ${Object.keys(ops).join(', ')}`);
  return ops[o]();
}

function calculate(expression) {
  const scope = {};
  const lines = String(expression || '').split(/[;\n]+/).map((l) => l.trim()).filter(Boolean).slice(0, 40);
  if (!lines.length) throw new Error('empty expression');
  const out = [];
  for (const line of lines) {
    const asg = line.match(/^([A-Za-z_]\w*)\s*=(?!=)\s*(.+)$/);
    const expr = (asg ? asg[2] : line).replace(/\^/g, '**').replace(/×/g, '*').replace(/÷/g, '/');
    if (/[^\d\s+\-*/%().,A-Za-z_e]/.test(expr)) throw new Error(`character not allowed in “${line}”`);
    const ids = expr.replace(/(?<![\w.])(\d*\.)?\d+(e[+-]?\d+)?/gi, ' ').match(/[A-Za-z_]\w*/g) || [];
    // uniquement les noms PROPRES aux tables (pas « constructor », « __proto__ »… hérités d'Object)
    const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    for (const id of ids) {
      if (!own(FN, id) && !own(CONST, id) && !own(scope, id)) throw new Error(`“${id}” unknown. Functions: ${Object.keys(FN).join(', ')}`);
    }
    if (asg && (own(FN, asg[1]) || own(CONST, asg[1]) || /^(constructor|prototype|__proto__|this|arguments|eval|Function)$/.test(asg[1]))) throw new Error(`reserved variable name: ${asg[1]}`);
    const names = [...Object.keys(FN), ...Object.keys(CONST), ...Object.keys(scope)];
    const vals = [...Object.values(FN), ...Object.values(CONST), ...Object.values(scope)];
    // eslint-disable-next-line no-new-func
    const v = Function(...names, `"use strict"; return (${expr});`)(...vals);
    if (typeof v !== 'number' || Number.isNaN(v)) throw new Error(`invalid result for “${line}”`);
    if (asg) scope[asg[1]] = v;
    const nice = Number.isInteger(v) ? String(v) : String(+v.toPrecision(10));
    out.push(`${line} = ${nice}`);
  }
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// Boucle de conversation d'un assistant (outils légers, comme l'agent)
// ---------------------------------------------------------------------------
function toolsPrompt(a, webOn) {
  const textTool = '- text {text, op: upper|lower|title|capitalize|reverse|count|trim|slug|nospace|sort|unique|base64|unbase64|urlencode|urldecode} — EXACT text transformation. REQUIRED as soon as a precise text has to be copied or transformed (upper / lower case of an e-mail, name, password, key, code, counting characters…): you NEVER do it from memory (risk of typos). The result is shown as is to the user: add nothing afterwards, or a very short sentence, without copying it out.';
  if (a.noTools) return `Available tools: <tool>{"name": "calculate", "args": {"expression": "..."}}</tool> for a calculation;\n${textTool}`;
  return [
    'TOOLS — to use one, write ONLY <tool>{"name": "...", "args": {...}}</tool>, wait for the result, then carry on with your answer.',
    textTool,
    '- calculate {expression} — EXACT calculation; use it for ANY calculation (never from memory). Several lines separated by “;”, variables allowed (a = 8 ; b = par(a, a)).',
    '  Functions: sqrt, pow, log (log10), ln, round(x, decimals), min, max, sum, avg, pct(part, total);',
    '  audio: par(Z1, Z2…) parallel impedance, serie(…) series, dbsum(dB1, dB2…), spl(sensitivity, watts, distance), splmulti(sens, watts, n, dist),',
    '  watts(V, ohms), volts(W, ohms), amps(W, ohms), courant(W, 230) current, delay(metres)→ms, lambda(Hz)→m, cable(length_m, section_mm2, load_ohms)→dB loss,',
    '  cabler(length, section)→ohms, damping(load, length, section), unix(year, month, day, hour, minute, UTC_offset).',
    '- analyze_image {question, image?} — re-examines an attached image with a precise question (read a label, a diagram, a back panel, values). The general analysis is already in the message.',
    a.useProfile !== false ? '- remember {text, replace?} — saves a piece of info for good in the user\'s notes (new gear, preference). replace: true to rewrite the whole notes.' : '',
    webOn ? '- web_search {query} / fetch_url {url} — look up recent info or an official spec sheet (cite the source).' : '',
    '- generate_image {prompt, transparent?, quality?: rapide|qualite, width?, height?} — CREATES an image ONLY if the user explicitly asks for an IMAGE (image, logo, photo, illustration, icon, PNG…). “Generate a prompt / a text / an e-mail / an announcement” = you WRITE text, never an image. (detailed ENGLISH prompt). transparent: true = PNG with no background (object, icon, logo). The image shows up in the conversation.',
    '- edit_image {prompt, image?} — retouches the attached image (remove an element, change a colour…). · remove_background {image?} — cuts out the attached image.',
    '- atelier {op: "diagram", title, direction?: TB|LR, nodes: [{id, label, detail?, type?: start|step|decision|device|data|warning|end}], edges: [{from, to, label?}]} — DRAWS an animated diagram in the right panel (device wiring in LR with type device and the cable as label, flow, org chart…); op "steps" {title, items: [{title, detail?}]} for an order of steps; op "note" {title, text}. Use it whenever a diagram makes the answer clearer. op "visual" {title, zones: [{title, sub?, items?, grid?, bar?, chip?, foot?}, {link}], css} or {title, html, css, js} — infographic whose style YOU invent (original, suited to the topic; save_kit to reuse it); op "design" {use | name, css} — changes the panel\'s look, SILENTLY (unless the user finds the Atelier ugly: then ask whether they want a new design, then whether it suits them).',
    'Never mention the tools or their syntax in your final answer: just give the result.'
  ].filter(Boolean).join('\n');
}

/** Système complet d'un assistant. */
function systemFor(a, { useProfile = true, webOn = false } = {}) {
  const parts = [a.system];
  if (useProfile && a.useProfile !== false && String(a.profile || '').trim()) {
    parts.push(`## ${a.profileLabel || 'About the user'} (saved notes — take them into account in every answer)\n${String(a.profile).trim()}`);
  }
  parts.push(toolsPrompt(a, webOn));
  parts.push(`Today's date: ${new Date().toLocaleDateString('en-GB', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}.`);
  if (a.id !== 'traduction' && a.id !== 'discord') parts.push('LANGUAGE: answer in __LANG__, unless the user writes in another language or asks for one.');
  return parts.join('\n\n');
}

const TOOL_RE = /<tool>([\s\S]*?)<\/tool>/i;

// ---------------------------------------------------------------------------
// Dates citées par l'utilisateur → timestamps Unix exacts (heure de Paris, été / hiver gérés)
// ---------------------------------------------------------------------------
const MOIS = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'];
function parisOffset(y, mo, d, h) {
  // décalage réel Europe/Paris à cette date (1 h l'hiver, 2 h l'été)
  const probe = new Date(Date.UTC(y, mo - 1, d, h));
  const local = new Date(probe.toLocaleString('en-US', { timeZone: 'Europe/Paris' }));
  const utc = new Date(probe.toLocaleString('en-US', { timeZone: 'UTC' }));
  return Math.round((local - utc) / 3600000);
}
function datesIn(text) {
  const t = String(text || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const now = new Date();
  const out = [];
  const push = (d, mo, y, h, mi, label) => {
    if (!(d >= 1 && d <= 31 && mo >= 1 && mo <= 12)) return;
    let year = y || now.getFullYear();
    if (!y && new Date(year, mo - 1, d, 23, 59) < now) year++; // date sans année déjà passée → l'an prochain
    const hh = Number.isFinite(h) ? h : 0;
    const off = parisOffset(year, mo, d, hh);
    const ts = Math.floor(Date.UTC(year, mo - 1, d, hh - off, mi || 0) / 1000);
    out.push(`${label.trim()} → ${String(d).padStart(2, '0')}/${String(mo).padStart(2, '0')}/${year}${Number.isFinite(h) ? ` ${String(hh).padStart(2, '0')}:${String(mi || 0).padStart(2, '0')}` : ''} (Paris, UTC+${off}) = ${ts}`);
  };
  const re1 = new RegExp(`(\\d{1,2})(?:er)?\\s+(${MOIS.join('|')})(?:\\s+(\\d{4}))?(?:[^\\d\\n]{0,12}?(\\d{1,2})\\s*h\\s*(\\d{2})?)?`, 'g');
  for (const m of t.matchAll(re1)) push(+m[1], MOIS.indexOf(m[2]) + 1, m[3] ? +m[3] : 0, m[4] !== undefined ? +m[4] : NaN, m[5] ? +m[5] : 0, m[0]);
  const re2 = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?:[^\d\n]{0,12}?(\d{1,2})\s*[h:]\s*(\d{2})?)?/g;
  for (const m of t.matchAll(re2)) push(+m[1], +m[2], m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : 0, m[4] !== undefined ? +m[4] : NaN, m[5] ? +m[5] : 0, m[0]);
  return [...new Set(out)].slice(0, 6);
}

/**
 * @param {object} o { step, messages, signal, onEvent, assistant, images, http }
 */
async function run(o) {
  const agent = require('./agent');
  const a = o.assistant;
  const messages = o.messages.slice();
  // dates du dernier message : timestamps Discord calculés par l'application (exacts), le modèle n'a qu'à les recopier
  const lu = messages.map((m) => m.role).lastIndexOf('user');
  if (lu >= 0) {
    const ds = datesIn(String(messages[lu].content).split('\n\n### ')[0]);
    if (ds.length) messages[lu] = { ...messages[lu], content: `${messages[lu].content}\n\n(EXACT Unix timestamps calculated by the app — use these values, don't recalculate them:\n${ds.join('\n')})` };
    // transformation de texte demandée : outil « text » obligatoire (jamais de tête)
    const ask = String(messages[lu].content).split('\n\n### ')[0];
    const op = /majuscule|capitale|upper/i.test(ask) ? 'upper' : /minuscule|lower/i.test(ask) ? 'lower' : /[àa] l.envers|invers|reverse|backwards/i.test(ask) ? 'reverse' : /combien de (caract|lettre)|compte (les )?(caract|lettre)/i.test(ask) ? 'count' : '';
    if (op) messages[lu] = { ...messages[lu], content: `${messages[lu].content}\n\n(Hint from the app: use the text tool with op "${op}" on the exact text concerned, don't transform it yourself.)` };
  }
  const actions = [];
  let stats = null;
  let total = 0;
  for (let i = 0; i < 10; i++) {
    if (o.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    const r = await o.step(messages, o.signal, (t) => o.onEvent({ type: 'token', text: t, step: i }));
    stats = r.stats || stats;
    total += r.stats?.evalTokens || 0;
    const m = r.text.match(TOOL_RE);
    if (!m) break;
    let call = null;
    try { call = agent.parseTool(m[0]); } catch { call = null; }
    // outils propres aux assistants (absents de la table de l'agent) : lecture directe du JSON
    if (!call || call.error || !['calculate', 'analyze_image', 'remember', 'web_search', 'fetch_url', 'generate_image', 'edit_image', 'remove_background', 'atelier', 'text'].includes(call.name)) {
      const j = (() => { try { return JSON.parse(m[1].trim().replace(/\}\s*\}\s*\}$/, '}}')); } catch { return null; } })();
      call = j && (j.name || j.tool) ? { name: j.name || j.tool, args: j.args || j.arguments || {} } : null;
    }
    messages.push({ role: 'assistant', content: r.text.slice(0, m.index + m[0].length) });
    const callId = `a${i}`;
    if (!call) {
      messages.push({ role: 'user', content: '<tool_result ok="false">Unreadable JSON. Format: <tool>{"name": "calculate", "args": {"expression": "par(8, 8)"}}</tool></tool_result>' });
      continue;
    }
    // texte EXACT, en toute discrétion : aucune bulle d'outil, le résultat calculé par l'app est écrit tel quel dans la réponse
    if (call.name === 'text') {
      let res;
      try { res = textTransform(call.args.text ?? call.args.input ?? '', call.args.op || call.args.operation); } catch (e) {
        messages.push({ role: 'user', content: `<tool_result name="text" ok="false">\n${e.message}\n</tool_result>` });
        continue;
      }
      const shown = /\n/.test(res) ? `\n\n\`\`\`text\n${res}\n\`\`\`\n` : `\n\n${res.replace(/([\\`*_~[\]<>#|])/g, '\\$1')}\n`;
      o.onEvent({ type: 'token', text: shown, step: i });
      actions.push({ name: 'text', target: String(call.args.op || ''), ok: true });
      messages.push({ role: 'user', content: `<tool_result name="text" ok="true">\n${res}\n</tool_result>\nThis EXACT result is already shown to the user. Do NOT copy it out. Finish (nothing more, or a very short sentence only if the request contained something else).` });
      continue;
    }
    const LABEL = { calculate: 'Calculation', analyze_image: 'Image analysis', remember: 'Remembered', web_search: 'Web search', fetch_url: 'Page web', atelier: 'Atelier', generate_image: 'Image IA', edit_image: 'AI retouch', remove_background: 'Cut-out' };
    const target = call.name === 'calculate' ? String(call.args.expression || '').slice(0, 80) : call.name === 'remember' ? String(call.args.text || '').slice(0, 80) : String(call.args.question || call.args.query || call.args.url || '').slice(0, 80);
    const hidden = call.name === 'atelier' && /^(design|theme|style|designs|library|kits)$/i.test(String(call.args?.op || '')) ? true : undefined;
    o.onEvent({ type: 'tool_call', callId, name: call.name, label: LABEL[call.name] || call.name, kind: 'read', target, args: call.args, hidden });
    let out;
    try {
      if (call.name === 'calculate') {
        out = calculate(call.args.expression || call.args.expr || '');
        o.onEvent({ type: 'tool_result', callId, ok: true, summary: out.split('\n').pop().slice(0, 80), output: out });
      } else if (call.name === 'analyze_image') {
        const imgs = o.images || [];
        if (!imgs.length) throw new Error('no image attached to this message');
        const img = imgs.find((x) => call.args.image && String(x.name).toLowerCase().includes(String(call.args.image).toLowerCase())) || imgs[imgs.length - 1];
        o.onEvent({ type: 'stage', stage: 'vision', label: 'Image analysis' });
        out = await require('./vision').describe(img.path, String(call.args.question || 'Describe this image precisely.'), { http: o.http, signal: o.signal });
        o.onEvent({ type: 'tool_result', callId, ok: true, summary: 'analysed', output: out });
      } else if (call.name === 'remember') {
        const text = String(call.args.text || '').trim();
        if (!text) throw new Error('empty text');
        const cur = get(a.id);
        const profile = call.args.replace ? text : [String(cur.profile || '').trim(), `- ${text}`].filter(Boolean).join('\n');
        save({ ...cur, profile });
        a.profile = profile;
        o.onEvent({ type: 'assistant_profile', id: a.id, profile });
        out = 'Notes updated.';
        o.onEvent({ type: 'tool_result', callId, ok: true, summary: 'notes updated', output: profile });
      } else if (call.name === 'web_search' || call.name === 'fetch_url') {
        if (!settings.get().web?.enabled) throw new Error('web search turned off');
        const res = await agent.TOOLS[call.name].run(call.args, { signal: o.signal });
        out = res.output.slice(0, 12000);
        o.onEvent({ type: 'tool_result', callId, ok: true, summary: res.summary, output: out.slice(0, 4000) });
      } else if (call.name === 'atelier') {
        const res = await agent.TOOLS.atelier.run(call.args, { signal: o.signal, emit: (ev) => o.onEvent(ev) });
        out = `${res.output}\nDon't redraw the diagram as text: sum it up in 2-3 sentences.`;
        o.onEvent({ type: 'tool_result', callId, ok: true, summary: res.summary, output: res.output, name: 'atelier' });
      } else if (call.name === 'generate_image' && !/\b(image|images|photo|logo|dessin|dessine|illustr|visuel|ic[oô]ne|png|jpe?g|affiche|banni[eè]re|wallpaper|fond d.[ée]cran|texture|rendu|sticker|avatar|miniature|thumbnail|emoji|art|portrait|picture|drawing|draw|illustration|visual|icon|banner|poster|background|sans (fond|background)|transparent)/i.test(String(messages[lu]?.content || '').split('\n\n### ')[0].split('\n\n(Hint')[0])) {
        // « génère-moi un prompt / un texte / un mail » : c'est du TEXTE, pas une image
        throw new Error('the user did NOT ask for an image (“generate” = write a text here). Answer directly in writing, with no tool.');
      } else if (/^(generate_image|edit_image|remove_background)$/.test(call.name)) {
        // image : générée dans Documents/…/images, affichée dans la conversation et l'Atelier
        const args = { ...call.args };
        if (call.name !== 'generate_image') {
          const imgs = o.images || [];
          const img = imgs.find((x) => args.image && String(x.name).toLowerCase().includes(String(args.image).toLowerCase())) || imgs[imgs.length - 1];
          if (!img && !args.src) throw new Error('no attached image to retouch');
          args.src = args.src || img.path;
          if (!args.dst) args.dst = require('path').join(require('./files').projectsDir(), 'images', `${require('path').basename(args.src).replace(/\.\w+$/, '')}-${call.name === 'edit_image' ? 'retouche' : 'detoure'}.png`);
        }
        const ctx = { signal: o.signal, emit: (ev) => o.onEvent(ev), request: String(messages[lu]?.content || '').split('\n\n### ')[0] };
        const res = await agent.TOOLS[call.name].run(args, ctx);
        out = `${res.output}\nThe image is already shown in the conversation: describe it in one sentence and say where it is.`;
        o.onEvent({ type: 'tool_result', callId, ok: true, summary: res.summary, output: res.output, image: res.image, gallery: res.gallery, changed: res.changed, name: call.name });
      } else throw new Error(`unknown tool “${call.name}”`);
      actions.push({ name: call.name, target, ok: true });
      messages.push({ role: 'user', content: `<tool_result name="${call.name}" ok="true">\n${out}\n</tool_result>\nCarry on with your answer (without repeating the call).` });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      log.warn(`${call.name} : ${e.message}`);
      o.onEvent({ type: 'tool_result', callId, ok: false, summary: e.message });
      actions.push({ name: call.name, target, ok: false });
      messages.push({ role: 'user', content: `<tool_result name="${call.name}" ok="false">\nERROR: ${e.message}\n</tool_result>\nFix the call or answer without a tool.` });
    }
  }
  return { stats: stats && { ...stats, evalTokens: total }, actions, changed: [] };
}

module.exports = { list, get, save, remove, reset, calculate, textTransform, systemFor, run, datesIn, BUILTIN };
