/**
 * textures.js — Retrait des vrais logos dans les textures GTA (.ytd et textures intégrées aux .yft).
 *
 * 1. scan     : toutes les textures d'une ressource RSC7 (structure grcTexture repérée dans le segment virtuel :
 *               nom à +0x28, largeur/hauteur à +0x50, format à +0x58, mipmaps à +0x5D, pixels à +0x70).
 * 2. décodage : DXT1 / DXT5 / A8R8G8B8 → image, montrée au modèle de vision qui renvoie les zones de logos
 *               (marques et modèles réels : BMW, M4, AMG…), même dans les planches au nom générique (image_18…).
 * 3. retouche : chaque zone est remplie (couleur moyenne autour, relief neutre pour une carte de normales,
 *               transparent pour un décalque) sur TOUS les niveaux de mipmap ; planche couverte de logos → vidée.
 * Le fichier est recompressé avec la même structure : le jeu le lit comme l'original.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const { nativeImage } = require('electron');
const log = require('../logger').scope('textures');

function sizeFromFlags(f) {
  const s = [((f >>> 27) & 1), ((f >>> 26) & 1) << 1, ((f >>> 25) & 1) << 2, ((f >>> 24) & 1) << 3, ((f >>> 17) & 0x7f) << 4, ((f >>> 11) & 0x3f) << 5, ((f >>> 7) & 0xf) << 6, ((f >>> 5) & 3) << 7, ((f >>> 4) & 1) << 8];
  return (0x200 << (f & 0xf)) * s.reduce((a, b) => a + b, 0);
}
const FMT = { 0x31545844: 'DXT1', 0x35545844: 'DXT5', 21: 'ARGB' };

function open(file) {
  if (file.readUInt32LE(0) !== 0x37435352) throw new Error('pas une ressource RSC7');
  return { head: file.subarray(0, 16), body: zlib.inflateRawSync(file.subarray(16)), sys: sizeFromFlags(file.readUInt32LE(8)) };
}
function close(r) { return Buffer.concat([Buffer.from(r.head), zlib.deflateRawSync(r.body, { level: 9 })]); }

/** Toutes les textures lisibles (formats DXT1 / DXT5 / A8R8G8B8). */
function scan(r) {
  const { body, sys } = r;
  const out = [];
  const seen = new Set();
  for (let t = 0; t + 0x78 <= sys; t += 16) {
    const fmt = FMT[body.readUInt32LE(t + 0x58)];
    if (!fmt) continue;
    const w = body.readUInt16LE(t + 0x50);
    const h = body.readUInt16LE(t + 0x52);
    if (!w || !h || w > 8192 || h > 8192) continue;
    const np = Number(body.readBigUInt64LE(t + 0x28));
    const dp = Number(body.readBigUInt64LE(t + 0x70));
    if (np < 0x50000000 || np >= 0x60000000 || dp < 0x60000000 || dp >= 0x70000000) continue;
    const no = np - 0x50000000;
    let e = no;
    while (e < body.length && body[e] && e - no < 64) e++;
    const name = body.toString('latin1', no, e);
    if (!/^[\w.-]{2,}$/.test(name)) continue;
    const data = dp - 0x60000000 + sys;
    if (seen.has(data)) continue;
    seen.add(data);
    const levels = Math.max(1, body[t + 0x5d] || 1);
    const stride = body.readUInt16LE(t + 0x56);
    out.push({ name, w, h, fmt, levels, data, stride });
  }
  return out;
}

const mipSize = (fmt, w, h) => (fmt === 'ARGB' ? w * h * 4 : Math.max(1, Math.ceil(w / 4)) * Math.max(1, Math.ceil(h / 4)) * (fmt === 'DXT1' ? 8 : 16));

// ---------- décodage (niveau 0) ----------
const c565 = (c) => [((c >> 11) & 31) * 255 / 31 | 0, ((c >> 5) & 63) * 255 / 63 | 0, (c & 31) * 255 / 31 | 0];
const to565 = (r, g, b) => ((r * 31 / 255 + 0.5) << 11) | ((g * 63 / 255 + 0.5) << 5) | (b * 31 / 255 + 0.5);
function decode(body, tx) {
  const { w, h, fmt, data } = tx;
  const out = Buffer.alloc(w * h * 4);
  if (fmt === 'ARGB') {
    for (let i = 0; i < w * h; i++) { out[i * 4] = body[data + i * 4 + 2]; out[i * 4 + 1] = body[data + i * 4 + 1]; out[i * 4 + 2] = body[data + i * 4]; out[i * 4 + 3] = body[data + i * 4 + 3]; }
    return out;
  }
  const bw = Math.max(1, Math.ceil(w / 4));
  const bh = Math.max(1, Math.ceil(h / 4));
  let o = data;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      let alpha = null;
      if (fmt === 'DXT5') {
        const a0 = body[o]; const a1 = body[o + 1];
        let bits = 0n;
        for (let i = 0; i < 6; i++) bits |= BigInt(body[o + 2 + i]) << BigInt(8 * i);
        const pal = [a0, a1];
        if (a0 > a1) for (let i = 1; i < 7; i++) pal.push(((7 - i) * a0 + i * a1) / 7 | 0);
        else { for (let i = 1; i < 5; i++) pal.push(((5 - i) * a0 + i * a1) / 5 | 0); pal.push(0, 255); }
        alpha = [];
        for (let i = 0; i < 16; i++) alpha.push(pal[Number((bits >> BigInt(3 * i)) & 7n)]);
        o += 8;
      }
      const c0 = body.readUInt16LE(o); const c1 = body.readUInt16LE(o + 2); const idx = body.readUInt32LE(o + 4);
      o += 8;
      const p0 = c565(c0); const p1 = c565(c1);
      const pal = [p0, p1];
      if (c0 > c1 || fmt === 'DXT5') pal.push(p0.map((v, i) => (2 * v + p1[i]) / 3 | 0), p0.map((v, i) => (v + 2 * p1[i]) / 3 | 0));
      else pal.push(p0.map((v, i) => (v + p1[i]) / 2 | 0), [0, 0, 0]);
      for (let i = 0; i < 16; i++) {
        const x = bx * 4 + (i & 3); const y = by * 4 + (i >> 2);
        if (x >= w || y >= h) continue;
        const k = (idx >> (2 * i)) & 3;
        const p = (y * w + x) * 4;
        out[p] = pal[k][0]; out[p + 1] = pal[k][1]; out[p + 2] = pal[k][2];
        out[p + 3] = alpha ? alpha[i] : (fmt === 'DXT1' && c0 <= c1 && k === 3 ? 0 : 255);
      }
    }
  }
  return out;
}

/** Carte de normales (violette) : on y remet un relief neutre, pas une couleur. */
function isNormalMap(rgba) {
  let r = 0; let g = 0; let b = 0; let n = 0;
  for (let i = 0; i < rgba.length; i += 4 * 37) { r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2]; n++; }
  r /= n; g /= n; b /= n;
  return b > 180 && Math.abs(r - 128) < 45 && Math.abs(g - 128) < 45;
}

/** Image PNG (≤ 1024 px) d'une texture pour le modèle de vision. */
function previewPng(rgba, w, h, file) {
  const bgra = Buffer.alloc(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) { bgra[i] = rgba[i + 2]; bgra[i + 1] = rgba[i + 1]; bgra[i + 2] = rgba[i]; bgra[i + 3] = 255; }
  let img = nativeImage.createFromBitmap(bgra, { width: w, height: h });
  if (Math.max(w, h) > 1024) img = img.resize(w >= h ? { width: 1024 } : { height: 1024 });
  fs.writeFileSync(file, img.toPNG());
  return file;
}

// ---------------------------------------------------------------------------
// Retrait des logos de marques réelles (méthode « debadge ») — SANS toucher au modèle 3D :
// chaque texture de logo est REMPLACÉE ENTIÈREMENT (même nom) par une texture 32×32 A8R8G8B8 avec tous ses
// mipmaps, de valeur neutre selon son type. Jamais de retouche à l'intérieur d'une texture (carrosserie, livrée,
// planche mélangée) : la pièce du logo existe toujours dans le .yft mais n'affiche plus rien.
// ---------------------------------------------------------------------------
// mots qui signalent un logo
const LOGO_WORD = /logo|badge|bdg|emblem|decal|sticker|(^|[_\-.])signs?([_\-.\d]|$)/i;
// à ne JAMAIS toucher : tableau de bord, compteurs, écrans, pictos intérieurs, airbag, plaques, livrées, peinture
const NEVER = /dash|dial|gauge|speedo|tacho|cluster|screen|display|lcd|driver|airbag|srs|plate|licen|number|livery|liv\d|carpaint|paint|vehicle_generic|script_rt|nav|radio|button|switch|pedal|seatbelt|warning|picto|icon/i;
// marques FICTIVES de GTA : jamais retirées
const GTA_BRANDS = /annis|dinka|obey|smc|cosmos|pfister|benefactor|bravado|declasse|grotti|karin|ubermacht|vapid|ocelot|dewbauchee|albany|imponte|lampadati|maibatsu|pegassi|truffade|vulcar|weeny|zirconium|overflod|progen|coil|enus|emperor|canis|cheval|bollokan|vysser|mammoth|nagasaki|principe|shitzu|maxwell|jobuilt|invetero|schyster|willard|buckingham|vomfeuer|dundreary|hijak|lcc|hvy|brute|stanley|mtl/i;

/** Type de texture d'après son nom → valeur de remplacement. */
function kindOf(name) {
  const n = String(name).toLowerCase();
  if (/(_n|_nm|_nrml|_norm|_normal)\d*$|normal|nrml/.test(n)) return 'normal';
  if (/_ao\d*$|_ao_/.test(n)) return 'ao';
  if (/(_s|_sp|_spec|_gloss|_glos|_ref)\d*$|spec|gloss/.test(n)) return 'spec';
  return 'diffuse';
}
const FILL = { normal: [128, 128, 255, 255], ao: [255, 255, 255, 255], spec: [0, 0, 0, 255], diffuse: [0, 0, 0, 0] };
const FILL_LABEL = { normal: 'normale plate (128,128,255)', ao: 'AO blanc', spec: 'spéculaire noir', diffuse: 'transparent' };
// base d'un groupe (le logo et ses cartes _n / _s / _ao… vont ensemble)
const baseOf = (name) => String(name).toLowerCase().replace(/(_n|_nm|_nrml|_norm|_normal|_ao|_s|_sp|_spec|_gloss|_glos|_ref|_d|_diff|_a|_alpha|_op|_opacity)\d*$/i, '');

/** Chaîne A8R8G8B8 S×S de couleur unie (tous les niveaux jusqu'à 1×1), octets BGRA. */
function solidChain(S, [r, g, b, a]) {
  const parts = [];
  for (let s = S; s >= 1; s >>= 1) {
    const buf = Buffer.alloc(s * s * 4);
    for (let i = 0; i < buf.length; i += 4) { buf[i] = b; buf[i + 1] = g; buf[i + 2] = r; buf[i + 3] = a; }
    parts.push(buf);
  }
  return Buffer.concat(parts);
}
const chainBytes = (s) => { let n = 0; for (let x = s; x >= 1; x >>= 1) n += x * x * 4; return n; };

const PROMPT = 'Texture d\'un véhicule GTA. Est-ce UNIQUEMENT un logo, badge, emblème, sticker ou plaque constructeur d\'une MARQUE RÉELLE '
  + '(BMW, Mercedes, Audi, Porsche, Ferrari, Brembo, Recaro…) ? Réponds « non » si c\'est un tableau de bord, un compteur, un pictogramme, '
  + 'une étiquette (airbag…), une plaque d\'immatriculation, une livrée, de la carrosserie, de l\'intérieur, une planche qui MÉLANGE un logo et autre chose, '
  + 'ou une marque fictive de GTA (Annis, Dinka, Obey, Pfister…). Réponds UNIQUEMENT en JSON : {"logo": true|false, "melange": true|false, "marque": "..."}';

/**
 * Retire les logos de marques réelles d'un .ytd (méthode « debadge »).
 * @param {Buffer} fileBuf  le .ytd
 * @param {object} o  { file (nom, pour le rapport), brandOf(name) → {brand}|null, see(png, prompt) → JSON, onProgress, signal, memo, deadline }
 * @returns {{ data: Buffer|null, cleared: string[], report: object[], skipped?: string }}
 */
async function removeLogos(fileBuf, { file = '', brandOf = () => null, see, onProgress, signal, memo = new Map(), deadline = Infinity }) {
  const report = [];
  if (fileBuf.readUInt32LE(0) !== 0x37435352) return { data: null, cleared: [], report, skipped: 'pas une ressource RSC7' };
  // en-tête RSC7 version 5 (format « Enhanced » / gen9) au lieu de 13 : lu de travers (largeurs à 0) → ON NE SAUVEGARDE PAS
  const version = fileBuf.readUInt32LE(4);
  if (version !== 13) {
    report.push({ file, texture: '*', type: '', action: 'ignoré', detail: `en-tête RSC7 version ${version} (format Enhanced/gen9 ou inconnu) : non modifié` });
    return { data: null, cleared: [], report, skipped: `RSC7 v${version} (gen9) non géré` };
  }
  const r = open(fileBuf);
  const tex = allTextures(r);
  const readable = new Map(scan(r).map((t) => [t.data - r.sys, t])); // décodables (DXT1 / DXT5 / ARGB) pour la vision

  // 1) candidats : nom de logo ou de marque réelle, jamais un élément de la liste NEVER, jamais une marque GTA seule
  const groups = new Map();
  for (const t of tex) {
    const n = t.name;
    const real = brandOf(n);
    if (!(LOGO_WORD.test(n) || real)) continue;
    if (NEVER.test(n)) { report.push({ file, texture: n, type: kindOf(n), action: 'gardé', detail: 'exclu (tableau de bord, écran, plaque, livrée…)' }); continue; }
    if (GTA_BRANDS.test(n) && !real) { report.push({ file, texture: n, type: kindOf(n), action: 'gardé', detail: 'marque fictive GTA' }); continue; }
    const k = baseOf(n);
    if (!groups.has(k)) groups.set(k, { members: [], real: false, logoWord: false });
    const g = groups.get(k);
    if (!g.members.includes(t)) g.members.push(t);
    g.real = g.real || !!real;
    g.logoWord = g.logoWord || LOGO_WORD.test(n);
  }
  // cartes associées (même base, nom sans mot-clé : « bmw_badge_n ») rattachées à leur groupe
  for (const t of tex) {
    const g = groups.get(baseOf(t.name));
    if (g && !g.members.includes(t) && !NEVER.test(t.name)) g.members.push(t);
  }

  // 2) décision : la vision REGARDE la texture (seulement un vrai logo, pas une planche mélangée) ; sinon le nom seul
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claudette-logo-'));
  const chosen = [];
  try {
    let i = 0;
    for (const g of groups.values()) {
      i++;
      if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      const strong = g.real && g.logoWord; // « bmw_logo », « audi_badge » : sans ambiguïté
      const main = g.members.find((t) => kindOf(t.name) === 'diffuse' && readable.has(t.data)) || g.members.find((t) => readable.has(t.data));
      let verdict = null;
      if (see && main && Date.now() < deadline) {
        const key = `${main.name}|${main.w}x${main.h}`;
        verdict = memo.get(key) || null;
        if (!verdict) {
          onProgress?.(`Vérification des logos : ${main.name} (${i}/${groups.size})`);
          try {
            const rgba = decode(r.body, readable.get(main.data));
            const txt = await see(previewPng(rgba, main.w, main.h, path.join(tmp, `${main.name}.png`)), PROMPT);
            verdict = JSON.parse(String(txt).replace(/^[^{]*/, '').replace(/[^}]*$/, ''));
            memo.set(key, verdict);
          } catch (e) { if (e.name === 'AbortError') throw e; log.warn(`${main.name} : vision illisible (${e.message})`); verdict = null; }
        }
      }
      let ok; let why;
      if (verdict && typeof verdict.logo === 'boolean') {
        ok = verdict.logo === true && verdict.melange !== true;
        why = ok ? `logo ${verdict.marque || ''} (vérifié à l'image)`.replace(/\s+/g, ' ') : verdict.melange ? 'planche mélangée : gardée' : 'pas un logo de marque réelle (vérifié à l\'image)';
      } else {
        // sans vérification à l'image : seulement un nom sans ambiguïté ET une petite texture (un badge fait rarement
        // plus de 512 px ; au-delà, c'est souvent une planche qui mélange logo et autre chose → on ne touche pas)
        const big = g.members.some((t) => Math.max(t.w, t.h) > 512);
        ok = strong && !big;
        why = ok ? 'nom sans ambiguïté (logo + marque réelle), image non vérifiable'
          : strong && big ? 'grande texture (> 512 px) non vérifiable à l\'image : possible planche mélangée, gardée'
            : 'non vérifiable à l\'image et nom ambigu : gardé';
      }
      for (const t of g.members) {
        if (ok) chosen.push({ t, why });
        else report.push({ file, texture: t.name, type: kindOf(t.name), action: 'gardé', detail: why });
      }
    }
  } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ } }
  if (!chosen.length) return { data: null, cleared: [], report };

  // 3) remplacement EN PLACE : 32×32 A8R8G8B8 + mipmaps (plus petit si l'emplacement d'origine est trop court)
  const cleared = [];
  const done = new Set();
  for (const { t, why } of chosen) {
    const kind = kindOf(t.name);
    let S = 32;
    while (S > 4 && chainBytes(S) > t.size) S >>= 1;
    if (chainBytes(S) > t.size) { report.push({ file, texture: t.name, type: kind, action: 'gardé', detail: 'emplacement trop petit pour la texture de remplacement' }); continue; }
    if (!done.has(t.data)) { solidChain(S, FILL[kind]).copy(r.body, r.sys + t.data); done.add(t.data); }
    const b = r.body;
    b.writeUInt16LE(S, t.at + 0x50);
    b.writeUInt16LE(S, t.at + 0x52);
    b.writeUInt16LE(S * 4, t.at + 0x56);
    b.writeUInt32LE(21, t.at + 0x58); // D3DFMT_A8R8G8B8
    b[t.at + 0x5d] = Math.log2(S) + 1;
    cleared.push(`${t.name} → ${FILL_LABEL[kind]}`);
    report.push({ file, texture: t.name, type: kind, action: 'remplacé', detail: `${t.w}×${t.h} → ${S}×${S} A8R8G8B8, ${FILL_LABEL[kind]} — ${why}` });
  }
  if (!cleared.length) return { data: null, cleared, report };
  const out = close(r);
  // relecture : même nombre de textures, sinon on ne livre pas le fichier
  const check = allTextures(open(out)).length;
  if (check !== tex.length) {
    report.push({ file, texture: '*', type: '', action: 'annulé', detail: `relecture : ${check} textures au lieu de ${tex.length}` });
    return { data: null, cleared: [], report };
  }
  return { data: out, cleared, report };
}

/** Rapport CSV (séparateur ;) des textures examinées. */
function reportCsv(rows) {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return ['fichier;texture;type;action;detail', ...rows.map((x) => [x.file, x.texture, x.type, x.action, x.detail].map(q).join(';'))].join('\r\n');
}

// ---------------------------------------------------------------------------
// Allègement d'un .ytd trop lourd (FiveM : « Oversized assets … models not loading/rendering »)
// ---------------------------------------------------------------------------
// formats GTA (D3DFORMAT / FourCC) → octets par bloc 4×4 (compressé) ou par pixel
const FORMATS = {
  0x31545844: { bc: 8 }, 0x33545844: { bc: 16 }, 0x35545844: { bc: 16 },   // DXT1 / DXT3 / DXT5
  0x31495441: { bc: 8 }, 0x32495441: { bc: 16 }, 0x20374342: { bc: 16 },   // ATI1 (BC4) / ATI2 (BC5) / BC7
  21: { px: 4 }, 22: { px: 4 }, 25: { px: 2 }, 28: { px: 1 }, 50: { px: 1 }  // A8R8G8B8 / X8R8G8B8 / A1R5G5B5 / A8 / L8
};
const levelSize = (f, w, h) => (f.bc ? Math.max(1, Math.ceil(w / 4)) * Math.max(1, Math.ceil(h / 4)) * f.bc : w * h * f.px);
const rowPitch = (f, w) => (f.bc ? Math.max(1, Math.ceil(w / 4)) * f.bc : w * f.px);

/** Toutes les structures grcTexture (tous formats), avec la taille de leurs pixels dans le segment physique. */
function allTextures(r) {
  const { body, sys } = r;
  const out = [];
  for (let t = 0; t + 0x78 <= sys; t += 16) {
    const np = Number(body.readBigUInt64LE(t + 0x28));
    const dp = Number(body.readBigUInt64LE(t + 0x70));
    if (np < 0x50000000 || np >= 0x60000000 || dp < 0x60000000 || dp >= 0x70000000) continue;
    const w = body.readUInt16LE(t + 0x50);
    const h = body.readUInt16LE(t + 0x52);
    const levels = body[t + 0x5d];
    if (!w || !h || w > 16384 || h > 16384 || !levels || levels > 15 || body.readUInt16LE(t + 0x54) !== 1) continue;
    const no = np - 0x50000000;
    let e = no;
    while (e < body.length && body[e] && e - no < 64) e++;
    const name = body.toString('latin1', no, e);
    if (!/^[\w .+-]{1,}$/.test(name)) continue;
    const fmtCode = body.readUInt32LE(t + 0x58);
    const f = FORMATS[fmtCode];
    if (!f) throw new Error(`texture ${name} : format inconnu (0x${fmtCode.toString(16)}), allègement impossible sans risque`);
    let size = 0;
    for (let l = 0; l < levels; l++) size += levelSize(f, Math.max(1, w >> l), Math.max(1, h >> l));
    out.push({ at: t, name, w, h, levels, f, data: dp - 0x60000000, size });
  }
  return out;
}

// ---------- ré-encodage (redimensionnement + DXT) ----------
const CODE = { DXT1: 0x31545844, DXT5: 0x35545844 };
const NAME_OF = { 0x31545844: 'DXT1', 0x35545844: 'DXT5', 21: 'ARGB', 22: 'XRGB' };
const potFloor = (x) => { let p = 1; while (p * 2 <= x) p *= 2; return p; };

/** Réduction par moyenne de zone (RGBA). */
function resize(src, w, h, nw, nh) {
  if (nw === w && nh === h) return src;
  const out = Buffer.alloc(nw * nh * 4);
  for (let y = 0; y < nh; y++) {
    const y0 = Math.floor(y * h / nh); const y1 = Math.max(y0 + 1, Math.floor((y + 1) * h / nh));
    for (let x = 0; x < nw; x++) {
      const x0 = Math.floor(x * w / nw); const x1 = Math.max(x0 + 1, Math.floor((x + 1) * w / nw));
      let r = 0; let g = 0; let b = 0; let a = 0;
      for (let yy = y0; yy < y1; yy++) {
        let p = (yy * w + x0) * 4;
        for (let xx = x0; xx < x1; xx++, p += 4) { r += src[p]; g += src[p + 1]; b += src[p + 2]; a += src[p + 3]; }
      }
      const n = (y1 - y0) * (x1 - x0);
      const o = (y * nw + x) * 4;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = a / n;
    }
  }
  return out;
}

/** Encodage DXT1 / DXT5 (boîte englobante + palette au plus proche) d'un niveau RGBA. */
function encodeDxt(rgba, w, h, fmt) {
  const bw = Math.max(1, Math.ceil(w / 4)); const bh = Math.max(1, Math.ceil(h / 4));
  const bpb = fmt === 'DXT1' ? 8 : 16;
  const out = Buffer.alloc(bw * bh * bpb);
  const px = new Uint8Array(64);
  let o = 0;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      for (let i = 0; i < 16; i++) {
        const x = Math.min(w - 1, bx * 4 + (i & 3)); const y = Math.min(h - 1, by * 4 + (i >> 2));
        const p = (y * w + x) * 4;
        px[i * 4] = rgba[p]; px[i * 4 + 1] = rgba[p + 1]; px[i * 4 + 2] = rgba[p + 2]; px[i * 4 + 3] = rgba[p + 3];
      }
      if (fmt === 'DXT5') {
        let amin = 255; let amax = 0;
        for (let i = 0; i < 16; i++) { const a = px[i * 4 + 3]; if (a < amin) amin = a; if (a > amax) amax = a; }
        out[o] = amax; out[o + 1] = amin;
        let bits = 0n;
        if (amax > amin) {
          const pal = [amax, amin];
          for (let i = 1; i < 7; i++) pal.push(((7 - i) * amax + i * amin) / 7 | 0);
          for (let i = 0; i < 16; i++) {
            const a = px[i * 4 + 3];
            let best = 0; let bd = 999;
            for (let k = 0; k < 8; k++) { const d = Math.abs(pal[k] - a); if (d < bd) { bd = d; best = k; } }
            bits |= BigInt(best) << BigInt(3 * i);
          }
        }
        for (let i = 0; i < 6; i++) out[o + 2 + i] = Number((bits >> BigInt(8 * i)) & 0xffn);
        o += 8;
      }
      // extrêmes de couleur (boîte englobante resserrée de 1/16)
      const lo = [255, 255, 255]; const hi = [0, 0, 0];
      for (let i = 0; i < 16; i++) for (let c = 0; c < 3; c++) { const v = px[i * 4 + c]; if (v < lo[c]) lo[c] = v; if (v > hi[c]) hi[c] = v; }
      for (let c = 0; c < 3; c++) { const ins = (hi[c] - lo[c]) >> 4; lo[c] += ins; hi[c] -= ins; }
      let c0 = to565(hi[0], hi[1], hi[2]); let c1 = to565(lo[0], lo[1], lo[2]);
      if (c0 < c1) [c0, c1] = [c1, c0];
      let idx = 0;
      if (c0 !== c1) {
        const p0 = c565(c0); const p1 = c565(c1);
        const pal = [p0, p1, p0.map((v, i) => (2 * v + p1[i]) / 3 | 0), p0.map((v, i) => (v + 2 * p1[i]) / 3 | 0)];
        for (let i = 0; i < 16; i++) {
          let best = 0; let bd = Infinity;
          for (let k = 0; k < 4; k++) {
            const dr = pal[k][0] - px[i * 4]; const dg = pal[k][1] - px[i * 4 + 1]; const db = pal[k][2] - px[i * 4 + 2];
            const d = dr * dr * 3 + dg * dg * 4 + db * db * 2;
            if (d < bd) { bd = d; best = k; }
          }
          idx |= best << (2 * i);
        }
      }
      out.writeUInt16LE(c0, o); out.writeUInt16LE(c1, o + 2); out.writeUInt32LE(idx >>> 0, o + 4);
      o += 8;
    }
  }
  return out;
}

/** Chaîne complète de mipmaps (jusqu'à 4 px de côté) encodée. */
function buildChain(rgba, w, h, fmt) {
  const parts = [];
  let cur = rgba; let cw = w; let ch = h; let levels = 0;
  for (;;) {
    parts.push(encodeDxt(cur, cw, ch, fmt));
    levels++;
    if (Math.min(cw, ch) <= 4) break;
    const nw = cw >> 1; const nh = ch >> 1;
    cur = resize(cur, cw, ch, nw, nh); cw = nw; ch = nh;
  }
  return { data: Buffer.concat(parts), levels };
}

/**
 * Allège un .ytd trop lourd pour FiveM (« Oversized assets … models not loading/rendering ») :
 *  - textures avec mipmaps : on retire les plus grands niveaux (sans perte au-delà de la résolution) ;
 *  - textures non compressées (ARGB), sans mipmaps ou de taille non puissance de 2 : redimensionnées en puissance de 2,
 *    ré-encodées en DXT1 (opaques) / DXT5 (avec transparence), mipmaps générés ;
 * plafond de résolution abaissé (2048 → 1024 → 512…) jusqu'à tenir dans `maxPhys`, puis le fichier est recompacté.
 * @returns {{ data, before, after, limit, changed: string[] } | null}  null = déjà assez léger
 */
function shrinkYtd(fileBuf, { maxPhys = 32 * 1024 * 1024, minSize = 256 } = {}) {
  const r = open(fileBuf);
  const gfx = fileBuf.readUInt32LE(12);
  const before = r.body.length - r.sys;
  if (before <= maxPhys) return null;
  const tex = allTextures(r);
  if (!tex.length) throw new Error('aucune texture trouvée');
  const blocks = new Map();
  for (const t of tex) if (!blocks.has(t.data)) blocks.set(t.data, t);
  const used = [...blocks.values()].reduce((s, t) => s + t.size, 0);
  if (used < before * 0.5) throw new Error(`structure inattendue (textures = ${Math.round(used / 1048576)} Mo sur ${Math.round(before / 1048576)} Mo)`);
  // pixels décodés (une fois) des textures à ré-encoder
  const rgbaCache = new Map();
  const rgbaOf = (t) => {
    if (!rgbaCache.has(t.data)) {
      const fmtName = NAME_OF[r.body.readUInt32LE(t.at + 0x58)];
      const px = decode(r.body, { w: t.w, h: t.h, fmt: fmtName === 'XRGB' ? 'ARGB' : fmtName, data: r.sys + t.data });
      if (fmtName === 'XRGB') for (let i = 3; i < px.length; i += 4) px[i] = 255;
      let alpha = false;
      for (let i = 3; i < px.length; i += 4) if (px[i] < 250) { alpha = true; break; }
      rgbaCache.set(t.data, { px, alpha });
    }
    return rgbaCache.get(t.data);
  };
  const chainSize = (fmt, w, h) => { let s = 0; for (;;) { s += levelSize(FORMATS[CODE[fmt]], w, h); if (Math.min(w, h) <= 4) return s; w >>= 1; h >>= 1; } };
  // l'intérieur (vu de près, rarement) cède de la résolution avant l'extérieur
  const INTERIOR = /^int|interior|carpet|leather|lthr|curtain|bed|seat|steer|fabric|stitch|dash|cabin|cockpit/i;
  const plan = (top) => [...blocks.values()].map((t) => {
    const limit = INTERIOR.test(t.name) ? Math.max(minSize, top >> 1) : top;
    const fmtName = NAME_OF[r.body.readUInt32LE(t.at + 0x58)];
    const pot = potFloor(t.w) === t.w && potFloor(t.h) === t.h;
    const big = Math.max(t.w, t.h) > limit;
    const reencode = fmtName && Math.max(t.w, t.h) >= 64 && (fmtName === 'ARGB' || fmtName === 'XRGB' || (big && (!pot || t.levels === 1)) || (!pot && t.levels === 1 && Math.max(t.w, t.h) > 256));
    if (reencode) {
      const nw = Math.max(4, Math.min(limit, potFloor(t.w))); const nh = Math.max(4, Math.min(limit, potFloor(t.h)));
      const fmt = rgbaOf(t).alpha ? 'DXT5' : 'DXT1';
      return { t, mode: 'enc', nw, nh, fmt, size: chainSize(fmt, nw, nh) };
    }
    let k = 0;
    const minDim = t.f.bc ? 4 : 1;
    while (Math.max(t.w >> k, t.h >> k) > limit && k < t.levels - 1 && Math.min(t.w >> (k + 1), t.h >> (k + 1)) >= minDim) k++;
    let skip = 0;
    for (let l = 0; l < k; l++) skip += levelSize(t.f, Math.max(1, t.w >> l), Math.max(1, t.h >> l));
    return { t, mode: 'drop', k, skip, size: t.size - skip };
  });
  // disposition : pages de taille unique P (un bloc ne chevauche jamais deux pages)
  const layout = (p) => {
    const biggest = Math.max(...p.map((x) => x.size));
    let shift = 0;
    while ((0x2000 << shift) < biggest && shift < 15) shift++;
    for (;;) {
      const P = 0x2000 << shift;
      const pos = new Map();
      // rangement « premier emplacement libre », les plus gros d'abord : les petites textures comblent les trous
      const fill = [];
      for (const x of [...p].sort((a, b) => b.size - a.size)) {
        let k = fill.findIndex((used) => Math.ceil(used / 256) * 256 + x.size <= P);
        if (k < 0) { fill.push(0); k = fill.length - 1; }
        const at = Math.ceil(fill[k] / 256) * 256;
        pos.set(x.t.data, k * P + at);
        fill[k] = at + x.size;
      }
      const pages = fill.length;
      if (pages <= 127 || shift >= 15) return { pos, pages, P, shift, total: pages * P };
      shift++;
    }
  };
  let limit = 2048;
  let p = plan(limit);
  let L = layout(p);
  while (L.total > maxPhys && limit > minSize) { limit >>= 1; p = plan(limit); L = layout(p); }
  if (L.pages > 127) throw new Error('trop de données même après réduction');
  const phys = Buffer.alloc(L.total);
  const result = new Map();
  for (const x of p) {
    const at = L.pos.get(x.t.data);
    if (x.mode === 'enc') {
      const { px } = rgbaOf(x.t);
      const chain = buildChain(resize(px, x.t.w, x.t.h, x.nw, x.nh), x.nw, x.nh, x.fmt);
      chain.data.copy(phys, at);
      result.set(x.t.data, { w: x.nw, h: x.nh, levels: chain.levels, code: CODE[x.fmt], f: FORMATS[CODE[x.fmt]] });
    } else {
      r.body.copy(phys, at, r.sys + x.t.data + x.skip, r.sys + x.t.data + x.t.size);
      result.set(x.t.data, { w: Math.max(1, x.t.w >> x.k), h: Math.max(1, x.t.h >> x.k), levels: x.t.levels - x.k, code: r.body.readUInt32LE(x.t.at + 0x58), f: x.t.f });
    }
  }
  const changed = [];
  for (const t of tex) {
    const n = result.get(t.data);
    const b = r.body;
    b.writeUInt16LE(n.w, t.at + 0x50);
    b.writeUInt16LE(n.h, t.at + 0x52);
    b.writeUInt16LE(rowPitch(n.f, n.w), t.at + 0x56);
    b.writeUInt32LE(n.code, t.at + 0x58);
    b[t.at + 0x5d] = n.levels;
    b.writeBigUInt64LE(BigInt(0x60000000 + L.pos.get(t.data)), t.at + 0x70);
    if (n.w !== t.w || n.h !== t.h || n.code !== FORMATS && n.f !== t.f) changed.push(`${t.name} ${t.w}×${t.h} → ${n.w}×${n.h}${n.f !== t.f ? ` (${NAME_OF[n.code]})` : ''}`);
  }
  const head = Buffer.from(r.head);
  head.writeUInt32LE(((gfx & 0xf0000000) | (L.pages << 17) | L.shift) >>> 0, 12);
  const out = close({ head, body: Buffer.concat([r.body.subarray(0, r.sys), phys]) });
  return { data: out, before, after: phys.length, limit, changed: [...new Set(changed)] };
}

module.exports = { open, close, scan, decode, removeLogos, reportCsv, kindOf, isNormalMap, shrinkYtd, allTextures, sizeFromFlags };
