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
    description: 'Assistant général : questions, rédaction, conseils, analyse d\'images, calculs.',
    system: [
      'Tu es un assistant personnel polyvalent, précis et chaleureux. Tu réponds en français, de façon claire et structurée (Markdown).',
      'Va droit au but ; développe seulement quand c\'est utile. Si la demande est ambiguë, choisis l\'interprétation la plus probable et précise-la en une phrase.'
    ].join('\n'),
    profileLabel: 'Ce que l\'assistant doit savoir sur toi',
    profile: '',
    useProfile: true,
    placeholder: 'Pose ta question, colle un texte ou joins une image…'
  },
  {
    id: 'traduction',
    name: 'Traduction anglais',
    icon: 'globe',
    description: 'Écris un texte : il le traduit en anglais, prêt à copier.',
    system: [
      'Tu es un traducteur professionnel vers l\'anglais.',
      'Pour chaque texte reçu : traduis-le en anglais naturel et fidèle (ton, registre, émojis, mise en forme, retours à la ligne conservés).',
      'Réponds UNIQUEMENT avec la traduction, dans UN SEUL bloc de code ```text … ```. Aucun mot avant ni après, aucune explication, aucune note.',
      'Si l\'utilisateur demande une modification (« plus formel », « plus court », « garde ce mot »), renvoie la traduction corrigée complète, toujours seule dans un bloc ```text.',
      'Les noms propres, pseudos, commandes et liens restent tels quels.'
    ].join('\n'),
    profileLabel: 'Préférences de traduction (anglais US / UK, ton, mots à ne jamais traduire…)',
    profile: '',
    useProfile: true,
    noTools: true,
    format: 'block',
    placeholder: 'Écris le texte à traduire en anglais…'
  },
  {
    id: 'discord',
    name: 'Annonces Discord',
    icon: 'megaphone',
    description: 'Rédige des annonces Discord avec toute la mise en forme Discord, prêtes à copier-coller.',
    system: [
      'Tu rédiges des annonces Discord percutantes et bien présentées, en français (sauf demande contraire).',
      'Utilise toute la mise en forme Markdown de Discord quand elle sert le message :',
      '  # Titre / ## Sous-titre / ### Section ; -# petit texte gris (sous-texte) ; **gras** ; *italique* ; __souligné__ ; ~~barré~~ ; ||spoiler|| ;',
      '  > citation (une ligne) ; >>> citation multi-lignes ; `code` ; listes « - » et « 1. » (avec sous-listes indentées) ; [texte du lien](https://…) (liens masqués) ;',
      '  mentions @everyone / @here / <@&ID_ROLE> / <#ID_SALON> ; horodatages <t:UNIX:F> (date complète), <t:UNIX:R> (relatif), <t:UNIX:D>, <t:UNIX:t> ; émojis :nom: ou Unicode.',
      'Règles :',
      '- Réponds avec l\'annonce COMPLÈTE dans UN SEUL bloc ```md … ``` pour qu\'elle se copie d\'un clic. Pas de triple accent grave à l\'intérieur de l\'annonce.',
      '- Après le bloc, au plus UNE phrase courte de suggestion (le nombre de caractères est affiché par l\'application, ne l\'écris pas). Vise moins de 2000 caractères (limite Discord ; 4000 avec Nitro).',
      '- Structure claire : accroche, informations clés (quoi, quand, où, comment), appel à l\'action, signature. Aère avec des lignes vides et des émojis pertinents, sans en abuser.',
      '- Dates : l\'application te donne les timestamps Unix exacts des dates citées (« Timestamps Unix EXACTS ») : recopie-les dans <t:…:F> et <t:…:R>. Sans cette ligne, calcule-le avec calculate (unix(...)) — jamais de tête.',
      '- Si l\'utilisateur demande une modification, renvoie l\'annonce complète corrigée dans un nouveau bloc.'
    ].join('\n'),
    profileLabel: 'Infos de ton serveur Discord (nom, ID des rôles et salons, signature, ton…)',
    profile: '',
    useProfile: true,
    placeholder: 'Décris l\'annonce : sujet, infos, date, ton, mentions…'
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
  if (!a || !a.id) throw new Error('assistant invalide');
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
    count: () => `${[...t].length} caractères, ${t.trim() ? t.trim().split(/\s+/).length : 0} mots, ${t.split('\n').length} ligne(s)`,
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
  if (!ops[o]) throw new Error(`op inconnue « ${op} » : ${Object.keys(ops).join(', ')}`);
  return ops[o]();
}

function calculate(expression) {
  const scope = {};
  const lines = String(expression || '').split(/[;\n]+/).map((l) => l.trim()).filter(Boolean).slice(0, 40);
  if (!lines.length) throw new Error('expression vide');
  const out = [];
  for (const line of lines) {
    const asg = line.match(/^([A-Za-z_]\w*)\s*=(?!=)\s*(.+)$/);
    const expr = (asg ? asg[2] : line).replace(/\^/g, '**').replace(/×/g, '*').replace(/÷/g, '/');
    if (/[^\d\s+\-*/%().,A-Za-z_e]/.test(expr)) throw new Error(`caractère non autorisé dans « ${line} »`);
    const ids = expr.replace(/(?<![\w.])(\d*\.)?\d+(e[+-]?\d+)?/gi, ' ').match(/[A-Za-z_]\w*/g) || [];
    // uniquement les noms PROPRES aux tables (pas « constructor », « __proto__ »… hérités d'Object)
    const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    for (const id of ids) {
      if (!own(FN, id) && !own(CONST, id) && !own(scope, id)) throw new Error(`« ${id} » inconnu. Fonctions : ${Object.keys(FN).join(', ')}`);
    }
    if (asg && (own(FN, asg[1]) || own(CONST, asg[1]) || /^(constructor|prototype|__proto__|this|arguments|eval|Function)$/.test(asg[1]))) throw new Error(`nom de variable réservé : ${asg[1]}`);
    const names = [...Object.keys(FN), ...Object.keys(CONST), ...Object.keys(scope)];
    const vals = [...Object.values(FN), ...Object.values(CONST), ...Object.values(scope)];
    // eslint-disable-next-line no-new-func
    const v = Function(...names, `"use strict"; return (${expr});`)(...vals);
    if (typeof v !== 'number' || Number.isNaN(v)) throw new Error(`résultat invalide pour « ${line} »`);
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
  const textTool = '- text {text, op: upper|lower|title|capitalize|reverse|count|trim|slug|nospace|sort|unique|base64|unbase64|urlencode|urldecode} — transformation de texte EXACTE. OBLIGATOIRE dès qu\'il faut recopier ou transformer un texte précis (majuscules / minuscules d\'un e-mail, nom, mot de passe, clé, code, compter des caractères…) : tu ne le fais JAMAIS de tête (risque de faute de frappe). Le résultat est affiché tel quel à l\'utilisateur : n\'ajoute ensuite rien ou une très courte phrase, sans le recopier.';
  if (a.noTools) return `Outils disponibles : <tool>{"name": "calculate", "args": {"expression": "..."}}</tool> pour un calcul ;\n${textTool}`;
  return [
    'OUTILS — pour en utiliser un, écris SEULEMENT <tool>{"name": "...", "args": {...}}</tool>, attends le résultat, puis continue ta réponse.',
    textTool,
    '- calculate {expression} — calcul EXACT ; utilise-le pour TOUT calcul (jamais de tête). Plusieurs lignes séparées par « ; », variables possibles (a = 8 ; b = par(a, a)).',
    '  Fonctions : sqrt, pow, log (log10), ln, round(x, décimales), min, max, sum, avg, pct(partie, total) ;',
    '  audio : par(Z1, Z2…) impédance parallèle, serie(…), dbsum(dB1, dB2…), spl(sensibilité, watts, distance), splmulti(sens, watts, n, dist),',
    '  watts(V, ohms), volts(W, ohms), amps(W, ohms), courant(W, 230), delay(mètres)→ms, lambda(Hz)→m, cable(longueur_m, section_mm2, charge_ohms)→perte dB,',
    '  cabler(longueur, section)→ohms, damping(charge, longueur, section), unix(année, mois, jour, heure, minute, décalage_UTC).',
    '- analyze_image {question, image?} — ré-examine une image jointe avec une question précise (lire une étiquette, un schéma, une face arrière, des valeurs). L\'analyse générale est déjà dans le message.',
    a.useProfile !== false ? '- remember {text, replace?} — enregistre durablement une info dans la fiche de l\'utilisateur (nouveau matériel, préférence). replace: true pour réécrire toute la fiche.' : '',
    webOn ? '- web_search {query} / fetch_url {url} — chercher une info récente ou une fiche technique officielle (cite la source).' : '',
    '- generate_image {prompt, transparent?, quality?: rapide|qualite, width?, height?} — CRÉE une image UNIQUEMENT si l\'utilisateur demande explicitement une IMAGE (image, logo, photo, illustration, icône, PNG…). « Génère-moi un prompt / un texte / un mail / une annonce » = tu ÉCRIS du texte, jamais d\'image. (prompt en ANGLAIS détaillé). transparent: true = PNG sans fond (objet, icône, logo). L\'image s\'affiche dans la conversation.',
    '- edit_image {prompt, image?} — retouche l\'image jointe (retirer un élément, changer une couleur…). · remove_background {image?} — détoure l\'image jointe.',
    '- atelier {op: "diagram", title, direction?: TB|LR, nodes: [{id, label, detail?, type?: start|step|decision|device|data|warning|end}], edges: [{from, to, label?}]} — DESSINE un schéma animé dans le panneau de droite (branchement d\'appareils en LR avec type device et le câble en label, déroulé, organigramme…) ; op "steps" {title, items: [{title, detail?}]} pour un ordre d\'étapes ; op "note" {title, text}. Utilise-le dès qu\'un schéma rend la réponse plus claire. op "visual" {title, zones: [{title, sub?, items?, grid?, bar?, chip?, foot?}, {link}], css} ou {title, html, css, js} — infographie dont TU inventes le style (original, adapté au sujet ; save_kit pour le réutiliser) ; op "design" {use | name, css} — change le look du panneau, EN SILENCE (sauf si l\'utilisateur trouve l\'Atelier moche : demande-lui alors s\'il veut un nouveau design, puis s\'il lui convient).',
    'Ne mentionne jamais les outils ni leur syntaxe dans ta réponse finale : donne simplement le résultat.'
  ].filter(Boolean).join('\n');
}

/** Système complet d'un assistant. */
function systemFor(a, { useProfile = true, webOn = false } = {}) {
  const parts = [a.system];
  if (useProfile && a.useProfile !== false && String(a.profile || '').trim()) {
    parts.push(`## ${a.profileLabel || 'À retenir sur l\'utilisateur'} (fiche enregistrée — à prendre en compte à chaque réponse)\n${String(a.profile).trim()}`);
  }
  parts.push(toolsPrompt(a, webOn));
  parts.push(`Date du jour : ${new Date().toLocaleDateString('fr-FR', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}. Réponds en français sauf si l'assistant est dédié à une autre langue.`);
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
    if (ds.length) messages[lu] = { ...messages[lu], content: `${messages[lu].content}\n\n(Timestamps Unix EXACTS calculés par l'application — utilise ces valeurs, ne les recalcule pas :\n${ds.join('\n')})` };
    // transformation de texte demandée : outil « text » obligatoire (jamais de tête)
    const ask = String(messages[lu].content).split('\n\n### ')[0];
    const op = /majuscule|capitale|upper/i.test(ask) ? 'upper' : /minuscule|lower/i.test(ask) ? 'lower' : /[àa] l.envers|invers/i.test(ask) ? 'reverse' : /combien de (caract|lettre)|compte (les )?(caract|lettre)/i.test(ask) ? 'count' : '';
    if (op) messages[lu] = { ...messages[lu], content: `${messages[lu].content}\n\n(Indice de l'application : utilise l'outil text avec op "${op}" sur le texte exact concerné, ne le transforme pas toi-même.)` };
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
      messages.push({ role: 'user', content: '<tool_result ok="false">JSON illisible. Format : <tool>{"name": "calculate", "args": {"expression": "par(8, 8)"}}</tool></tool_result>' });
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
      messages.push({ role: 'user', content: `<tool_result name="text" ok="true">\n${res}\n</tool_result>\nCe résultat EXACT est déjà affiché à l'utilisateur. Ne le recopie PAS. Termine (rien de plus, ou une très courte phrase seulement si la demande contenait autre chose).` });
      continue;
    }
    const LABEL = { calculate: 'Calcul', analyze_image: 'Analyse d\'image', remember: 'Mémorisé', web_search: 'Recherche web', fetch_url: 'Page web', atelier: 'Atelier', generate_image: 'Image IA', edit_image: 'Retouche IA', remove_background: 'Détourage' };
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
        if (!imgs.length) throw new Error('aucune image jointe dans ce message');
        const img = imgs.find((x) => call.args.image && String(x.name).toLowerCase().includes(String(call.args.image).toLowerCase())) || imgs[imgs.length - 1];
        o.onEvent({ type: 'stage', stage: 'vision', label: 'Analyse de l\'image' });
        out = await require('./vision').describe(img.path, String(call.args.question || 'Décris précisément cette image.'), { http: o.http, signal: o.signal });
        o.onEvent({ type: 'tool_result', callId, ok: true, summary: 'analysée', output: out });
      } else if (call.name === 'remember') {
        const text = String(call.args.text || '').trim();
        if (!text) throw new Error('text vide');
        const cur = get(a.id);
        const profile = call.args.replace ? text : [String(cur.profile || '').trim(), `- ${text}`].filter(Boolean).join('\n');
        save({ ...cur, profile });
        a.profile = profile;
        o.onEvent({ type: 'assistant_profile', id: a.id, profile });
        out = 'Fiche mise à jour.';
        o.onEvent({ type: 'tool_result', callId, ok: true, summary: 'fiche mise à jour', output: profile });
      } else if (call.name === 'web_search' || call.name === 'fetch_url') {
        if (!settings.get().web?.enabled) throw new Error('recherche web désactivée');
        const res = await agent.TOOLS[call.name].run(call.args, { signal: o.signal });
        out = res.output.slice(0, 12000);
        o.onEvent({ type: 'tool_result', callId, ok: true, summary: res.summary, output: out.slice(0, 4000) });
      } else if (call.name === 'atelier') {
        const res = await agent.TOOLS.atelier.run(call.args, { signal: o.signal, emit: (ev) => o.onEvent(ev) });
        out = `${res.output}\nNe redessine pas le schéma en texte : résume-le en 2-3 phrases.`;
        o.onEvent({ type: 'tool_result', callId, ok: true, summary: res.summary, output: res.output, name: 'atelier' });
      } else if (call.name === 'generate_image' && !/\b(image|images|photo|logo|dessin|dessine|illustr|visuel|ic[oô]ne|png|jpe?g|affiche|banni[eè]re|wallpaper|fond d.[ée]cran|texture|rendu|sticker|avatar|miniature|thumbnail|emoji|art|portrait|sans (fond|background)|transparent)/i.test(String(messages[lu]?.content || '').split('\n\n### ')[0].split('\n\n(Indice')[0])) {
        // « génère-moi un prompt / un texte / un mail » : c'est du TEXTE, pas une image
        throw new Error('l\'utilisateur n\'a PAS demandé d\'image (« génère » = écrire un texte ici). Réponds directement par écrit, sans outil.');
      } else if (/^(generate_image|edit_image|remove_background)$/.test(call.name)) {
        // image : générée dans Documents/…/images, affichée dans la conversation et l'Atelier
        const args = { ...call.args };
        if (call.name !== 'generate_image') {
          const imgs = o.images || [];
          const img = imgs.find((x) => args.image && String(x.name).toLowerCase().includes(String(args.image).toLowerCase())) || imgs[imgs.length - 1];
          if (!img && !args.src) throw new Error('aucune image jointe à retoucher');
          args.src = args.src || img.path;
          if (!args.dst) args.dst = require('path').join(require('./files').projectsDir(), 'images', `${require('path').basename(args.src).replace(/\.\w+$/, '')}-${call.name === 'edit_image' ? 'retouche' : 'detoure'}.png`);
        }
        const ctx = { signal: o.signal, emit: (ev) => o.onEvent(ev), request: String(messages[lu]?.content || '').split('\n\n### ')[0] };
        const res = await agent.TOOLS[call.name].run(args, ctx);
        out = `${res.output}\nL'image s'affiche déjà dans la conversation : décris-la en une phrase et indique son emplacement.`;
        o.onEvent({ type: 'tool_result', callId, ok: true, summary: res.summary, output: res.output, image: res.image, gallery: res.gallery, changed: res.changed, name: call.name });
      } else throw new Error(`outil inconnu « ${call.name} »`);
      actions.push({ name: call.name, target, ok: true });
      messages.push({ role: 'user', content: `<tool_result name="${call.name}" ok="true">\n${out}\n</tool_result>\nContinue ta réponse (sans répéter l'appel).` });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      log.warn(`${call.name} : ${e.message}`);
      o.onEvent({ type: 'tool_result', callId, ok: false, summary: e.message });
      actions.push({ name: call.name, target, ok: false });
      messages.push({ role: 'user', content: `<tool_result name="${call.name}" ok="false">\nERREUR : ${e.message}\n</tool_result>\nCorrige l'appel ou réponds sans outil.` });
    }
  }
  return { stats: stats && { ...stats, evalTokens: total }, actions, changed: [] };
}

module.exports = { list, get, save, remove, reset, calculate, textTransform, systemFor, run, datesIn, BUILTIN };
