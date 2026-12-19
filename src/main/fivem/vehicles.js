/**
 * vehicles.js — Import de véhicules dans la base FiveM.
 *
 * Accepte : archive (.zip / .rar / .7z / .oiv), dlc.rpf de mod solo, dossier « prêt FiveM » ou simples .yft / .ytd.
 *   1. analyse  : type (add-on, DLC solo, remplacement d'un véhicule du jeu, ressource FiveM), modèles, noms,
 *                 sons, kits de pièces, et VRAIES MARQUES (marque, noms affichés, noms de textures / logos).
 *   2. import   : ressource zox_vehicules (un dossier par véhicule : stream/, data/, audio) + noms affichés + ensure.
 *                 Un remplacement est converti en add-on (nouveau nom de spawn, metas générés).
 *                 Les marques réelles peuvent être retirées : marque et noms remplacés par les équivalents GTA,
 *                 textures de logos effacées (rendues transparentes) dans les .ytd.
 */
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const zlib = require('zlib');
const os = require('os');
const rpf = require('./rpf');
const log = require('../logger').scope('vehicules');

// ---------------------------------------------------------------------------
// Marques réelles → équivalent GTA (parodies officielles du jeu)
// ---------------------------------------------------------------------------
const MAKES = {
  honda: 'Dinka', acura: 'Dinka', toyota: 'Karin', lexus: 'Emperor', nissan: 'Annis', infiniti: 'Annis', datsun: 'Annis', mazda: 'Annis',
  subaru: 'Karin', mitsubishi: 'Maibatsu', suzuki: 'Shitzu', bmw: 'Ubermacht', mercedes: 'Benefactor', 'mercedes-benz': 'Benefactor', benz: 'Benefactor', amg: 'Benefactor',
  audi: 'Obey', volkswagen: 'BF', vw: 'BF', porsche: 'Pfister', ferrari: 'Grotti', lamborghini: 'Pegassi', maserati: 'Lampadati', alfa: 'Lampadati', 'alfa-romeo': 'Lampadati',
  fiat: 'Grotti', ford: 'Vapid', chevrolet: 'Declasse', chevy: 'Declasse', dodge: 'Bravado', chrysler: 'Albany', cadillac: 'Albany', lincoln: 'Albany', jeep: 'Canis',
  gmc: 'Vapid', hummer: 'Mammoth', bugatti: 'Truffade', mclaren: 'Progen', aston: 'Dewbauchee', 'aston-martin': 'Dewbauchee', bentley: 'Enus', rolls: 'Enus', 'rolls-royce': 'Enus',
  jaguar: 'Ocelot', lotus: 'Ocelot', tesla: 'Coil', koenigsegg: 'Overflod', pagani: 'Pegassi', volvo: 'Vulcar', peugeot: 'Vulcar', renault: 'Vulcar',
  citroen: 'Vulcar', hyundai: 'Dinka', kia: 'Dinka', landrover: 'Gallivanter', 'land-rover': 'Gallivanter', rangerover: 'Gallivanter', harley: 'Western', ducati: 'Principe',
  yamaha: 'Shitzu', kawasaki: 'Shitzu', ktm: 'Pegassi', opel: 'Ubermacht', skoda: 'BF', dacia: 'Vulcar'
};
// équipementiers / sponsors (logos fréquents sur les pièces) : retirés sans équivalent
// (mots trop courants exclus : monster, shell, spoon, rays, bride, liberty… sinon faux positifs)
const PARTS = ['recaro', 'brembo', 'bbs', 'sparco', 'momo', 'enkei', 'hks', 'greddy', 'tomei', 'nismo', 'mugen', 'blitz', 'apexi', 'toyo', 'nitto', 'michelin',
  'pirelli', 'yokohama', 'bridgestone', 'falken', 'redbull', 'castrol', 'motul', 'akrapovic', 'ohlins', 'bilstein', 'eibach', 'cusco', 'libertywalk', 'rocketbunny',
  'pandem', 'vossen', 'rotiform', 'advan', 'takata', 'volkracing', 'rotiform'];
const PARTS_SET = new Set(PARTS.filter((p) => p.length >= 3));

/** Mots d'un nom (« honda_logo_d » → honda, logo, d). */
const tokens = (s) => String(s || '').toLowerCase().split(/[^a-z0-9]+|(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])/).filter(Boolean);
function brandOf(name) {
  const t = tokens(name);
  for (const w of t) if (MAKES[w]) return { brand: w, gta: MAKES[w] };
  const joined = String(name || '').toLowerCase();
  for (const k of Object.keys(MAKES)) if (k.includes('-') && joined.includes(k.replace('-', ''))) return { brand: k, gta: MAKES[k] };
  for (const w of t) if (PARTS_SET.has(w)) return { brand: w, gta: '' };
  return null;
}

/**
 * Marque collée dans un nom de spawn (« bmw4mw », « audirs6 », « nissangtr ») : renvoie la marque et un nom proposé
 * sans elle (bmw4mw → bm4mw : on garde les 2 premières lettres, comme demandé par l'utilisateur).
 */
function brandInModel(model) {
  const m = String(model || '').toLowerCase();
  const keys = Object.keys(MAKES).filter((k) => !k.includes('-') && k.length >= 3).sort((a, b) => b.length - a.length);
  for (const k of keys) {
    // marque en tête (bmw4mw), ou marque longue n'importe où (lamborghiniurus) : pas de faux positif sur 3 lettres au milieu
    if (m.startsWith(k) || (k.length >= 5 && m.includes(k))) {
      let suggest = m.replace(k, k.slice(0, 2)).replace(/[^a-z0-9_]/g, '').slice(0, 11);
      if (!/^[a-z]/.test(suggest)) suggest = `v${suggest}`.slice(0, 11);
      return { brand: k, gta: MAKES[k], suggest };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Utilitaires de format
// ---------------------------------------------------------------------------
/** Hash Jenkins « joaat » utilisé par GTA (noms de textes, modèles). */
function joaat(s) {
  let h = 0;
  for (const ch of String(s).toLowerCase()) {
    h = (h + ch.charCodeAt(0)) >>> 0;
    h = (h + (h << 10)) >>> 0;
    h = (h ^ (h >>> 6)) >>> 0;
  }
  h = (h + (h << 3)) >>> 0;
  h = (h ^ (h >>> 11)) >>> 0;
  h = (h + (h << 15)) >>> 0;
  return h >>> 0;
}

/** Textes d'un .gxt2 (noms affichés des véhicules) : Map hash → texte. */
function readGxt2(buf) {
  const out = new Map();
  if (!buf || buf.length < 8 || buf.toString('latin1', 0, 4) !== '2TXG') return out;
  const n = buf.readUInt32LE(4);
  for (let i = 0; i < n; i++) {
    const at = 8 + i * 8;
    if (at + 8 > buf.length) break;
    const h = buf.readUInt32LE(at);
    const off = buf.readUInt32LE(at + 4);
    let end = off;
    while (end < buf.length && buf[end] !== 0) end++;
    out.set(h, buf.toString('utf8', off, end));
  }
  return out;
}

/** Noms de textures / d'objets dans une ressource décompressée (chaînes propres terminées par 0). */
function namesIn(body) {
  const out = new Set();
  let s = -1;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    const ok = (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95 || c === 45 || c === 46 || (c >= 65 && c <= 90);
    if (ok) { if (s < 0) s = i; continue; }
    if (c === 0 && s > 0 && body[s - 1] === 0 && i - s >= 3 && i - s <= 48) {
      const w = body.toString('latin1', s, i);
      if (/[a-z]{2}/i.test(w) && /^[a-z]/i.test(w)) out.add(w);
    }
    s = -1;
  }
  return [...out];
}

const tag = (xml, name) => [...String(xml).matchAll(new RegExp(`<${name}>([^<]*)</${name}>`, 'g'))].map((m) => m[1].trim());

// ---------------------------------------------------------------------------
// Effacement d'une texture dans un .ytd (logo) : pixels remplacés par du transparent, structure intacte
// ---------------------------------------------------------------------------
function sizeFromFlags(flags) {
  const s0 = ((flags >>> 27) & 0x1) << 0;
  const s1 = ((flags >>> 26) & 0x1) << 1;
  const s2 = ((flags >>> 25) & 0x1) << 2;
  const s3 = ((flags >>> 24) & 0x1) << 3;
  const s4 = ((flags >>> 17) & 0x7f) << 4;
  const s5 = ((flags >>> 11) & 0x3f) << 5;
  const s6 = ((flags >>> 7) & 0xf) << 6;
  const s7 = ((flags >>> 5) & 0x3) << 7;
  const s8 = ((flags >>> 4) & 0x1) << 8;
  const base = 0x200 << (flags & 0xf);
  return base * (s0 + s1 + s2 + s3 + s4 + s5 + s6 + s7 + s8);
}
const FOURCC = { 0x31545844: 'DXT1', 0x33545844: 'DXT3', 0x35545844: 'DXT5', 0x31495441: 'ATI1', 0x32495441: 'ATI2', 0x20374342: 'BC7' };
function mipBytes(fmt, w, h) {
  const bw = Math.max(1, Math.ceil(w / 4));
  const bh = Math.max(1, Math.ceil(h / 4));
  const f = FOURCC[fmt];
  if (f === 'DXT1' || f === 'ATI1') return bw * bh * 8;
  if (f) return bw * bh * 16;
  if (fmt === 21 || fmt === 20) return w * h * 4; // A8R8G8B8 / X8R8G8B8
  if (fmt === 28 || fmt === 50) return w * h;     // A8 / L8
  return 0;
}
/**
 * @returns {{ data: Buffer, cleared: string[] }} nouveau fichier .ytd (RSC7) avec les textures choisies effacées
 */
function clearTextures(ytd, shouldClear) {
  const sys = ytd.readUInt32LE(8);
  const gfx = ytd.readUInt32LE(12);
  const body = zlib.inflateRawSync(ytd.subarray(16));
  const sysSize = sizeFromFlags(sys);
  const V = (p) => (p >= 0x50000000 && p < 0x60000000 ? p - 0x50000000 : -1);
  const P = (p) => (p >= 0x60000000 && p < 0x70000000 ? sysSize + (p - 0x60000000) : -1);
  const ptr = (off) => Number(body.readBigUInt64LE(off));
  const cleared = [];
  // dictionnaire de textures en tête du segment virtuel : hashes des noms à +0x20, pointeurs des textures à +0x30
  const listPtr = V(ptr(0x30));
  const count = body.readUInt16LE(0x38);
  if (listPtr < 0 || count > 4096) throw new Error('structure de .ytd inattendue');
  for (let i = 0; i < count; i++) {
    const t = V(ptr(listPtr + i * 8));
    if (t < 0) continue;
    const nameAt = V(ptr(t + 0x28));
    let end = nameAt;
    while (nameAt >= 0 && end < body.length && body[end] !== 0) end++;
    const name = nameAt >= 0 ? body.toString('latin1', nameAt, end) : '';
    if (!shouldClear(name)) continue;
    const w = body.readUInt16LE(t + 0x50);
    const h = body.readUInt16LE(t + 0x52);
    const fmt = body.readUInt32LE(t + 0x58);
    const levels = body[t + 0x5d] || 1;
    const data = P(ptr(t + 0x70));
    if (data < 0 || !w || !h) continue;
    let total = 0;
    for (let l = 0; l < levels; l++) total += mipBytes(fmt, Math.max(1, w >> l), Math.max(1, h >> l));
    if (!total || data + total > body.length) continue;
    const f = FOURCC[fmt];
    if (f === 'DXT1') for (let o = data; o < data + total; o += 8) { body.writeUInt32LE(0, o); body.writeUInt32LE(0xffffffff, o + 4); } // index 3 = transparent
    else body.fill(0, data, data + total); // DXT5 / BC… / ARGB : noir totalement transparent
    cleared.push(name);
  }
  const head = Buffer.alloc(16);
  ytd.copy(head, 0, 0, 16);
  return { data: Buffer.concat([head, zlib.deflateRawSync(body, { level: 9 })]), cleared, gfx };
}

// ---------------------------------------------------------------------------
// Collecte des fichiers (archive, rpf, dossier)
// ---------------------------------------------------------------------------
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}

async function extractArchive(src, dest) {
  const { execFile } = require('child_process');
  const run = (cmd, args) => new Promise((res, rej) => execFile(cmd, args, { windowsHide: true, timeout: 10 * 60_000, maxBuffer: 1 << 26 }, (e, so, se) => (e ? rej(new Error(String(se || e.message).slice(0, 300))) : res())));
  fs.mkdirSync(dest, { recursive: true });
  const ext = path.extname(src).toLowerCase();
  if (ext === '.zip' || ext === '.oiv') {
    try { await run(require('path').join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', src, '-C', dest]); return; } catch { /* repli 7-Zip */ }
  }
  const seven = ['C:\\Program Files\\7-Zip\\7z.exe', 'C:\\Program Files (x86)\\7-Zip\\7z.exe'].find((p) => fs.existsSync(p));
  if (seven) return run(seven, ['x', '-y', `-o${dest}`, src]);
  if (ext === '.rar') {
    const winrar = ['C:\\Program Files\\WinRAR\\UnRAR.exe', 'C:\\Program Files\\WinRAR\\WinRAR.exe'].find((p) => fs.existsSync(p));
    if (winrar) return run(winrar, ['x', '-y', src, dest + '\\']);
  }
  return run(require('path').join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', src, '-C', dest]);
}

/** Tous les fichiers utiles : { rel, base, data } (les .rpf sont ouverts). */
async function collect(source) {
  const src = path.resolve(source);
  if (!fs.existsSync(src)) throw new Error(`Introuvable : ${src}`);
  const work = path.join(os.tmpdir(), 'zox-vehicules', `${path.basename(src).replace(/[^\w.-]+/g, '_')}-${Date.now().toString(36)}`);
  let roots = [];
  const st = fs.statSync(src);
  if (st.isDirectory()) roots = walk(src);
  else if (/\.(zip|rar|7z|oiv)$/i.test(src)) { await extractArchive(src, work); roots = walk(work); }
  else roots = [src];
  // archives imbriquées (zip dans le zip)
  for (const f of roots.slice()) {
    if (/\.(zip|rar|7z)$/i.test(f) && f !== src) {
      const sub = `${f}_x`;
      try { await extractArchive(f, sub); roots.push(...walk(sub)); } catch (e) { log.warn(`${path.basename(f)} : ${e.message}`); }
    }
  }
  const items = [];
  const notes = [];
  for (const f of roots) {
    const rel = path.relative(st.isDirectory() ? src : path.dirname(f), f).replace(/\\/g, '/');
    if (/\.rpf$/i.test(f)) {
      try {
        for (const it of rpf.list(fs.readFileSync(f))) if (it.data) items.push({ rel: `${path.basename(path.dirname(f))}/${path.basename(f)}/${it.path}`, base: path.basename(it.path), data: Buffer.from(it.data), fromRpf: true });
      } catch (e) { notes.push(`${path.basename(f)} : ${e.message}`); }
      continue;
    }
    if (/\.(yft|ytd|ycd|meta|rel|awc|gxt2|lua|xml|txt|md|dat\d*)$/i.test(f) || /fxmanifest|__resource/i.test(f)) {
      items.push({ rel, base: path.basename(f), data: fs.readFileSync(f), file: f });
    }
  }
  return { items, notes, work };
}

// ---------------------------------------------------------------------------
// Analyse
// ---------------------------------------------------------------------------
async function analyze(source) {
  const { items, notes } = await collect(source);
  const by = (re) => items.filter((i) => re.test(i.base));
  const metaText = (name) => by(new RegExp(`^${name}$`, 'i')).map((i) => i.data.toString('utf8')).join('\n');
  const vehiclesMeta = metaText('vehicles\\.meta');
  const models = tag(vehiclesMeta, 'modelName');
  const yfts = by(/\.yft$/i).map((i) => i.base.replace(/\.yft$/i, '')).filter((n) => !/_hi$/i.test(n));
  const isFiveM = items.some((i) => /^(fxmanifest\.lua|__resource\.lua)$/i.test(i.base));
  const isDlc = items.some((i) => i.fromRpf) && models.length > 0;
  // un remplacement n'apporte PAS de vehicles.meta : il écrase un modèle du jeu du même nom
  let type = models.length ? (isDlc ? 'dlc' : isFiveM ? 'fivem' : 'addon') : yfts.length ? 'replace' : 'inconnu';
  // modèles principaux : ceux du vehicles.meta, sinon les .yft hors pièces de tuning (vehiclemods)
  const mods = new Set(by(/\.yft$/i).filter((i) => /vehiclemods|_mods\.rpf|\/mods?\//i.test(i.rel)).map((i) => i.base));
  const mainModels = models.length ? models : [...new Set(yfts.filter((n) => !mods.has(`${n}.yft`)))];

  // noms affichés (gxt2) et marques
  const texts = new Map();
  for (const g of by(/\.gxt2$/i)) for (const [h, t] of readGxt2(g.data)) texts.set(h, t);
  const gameNames = tag(vehiclesMeta, 'gameName');
  const makes = tag(vehiclesMeta, 'vehicleMakeName');
  const types = tag(vehiclesMeta, 'type');
  const KIND = { VEHICLE_TYPE_TRAILER: 'remorque', VEHICLE_TYPE_BIKE: 'moto', VEHICLE_TYPE_QUADBIKE: 'quad', VEHICLE_TYPE_BOAT: 'bateau', VEHICLE_TYPE_HELI: 'hélicoptère', VEHICLE_TYPE_PLANE: 'avion', VEHICLE_TYPE_BICYCLE: 'vélo', VEHICLE_TYPE_SUBMARINE: 'sous-marin' };
  const vehicles = mainModels.map((m, i) => {
    const gn = gameNames[i] || m;
    return { model: m, gameName: gn, label: texts.get(joaat(gn)) || '', make: makes[i] || '', makeLabel: texts.get(joaat(makes[i] || '')) || '', kind: KIND[String(types[i] || '').trim()] || '' };
  });

  const brands = [];
  const seen = new Set();
  const addBrand = (where, text) => {
    const b = brandOf(text);
    if (!b) return;
    const k = `${where}|${text}`;
    if (seen.has(k)) return;
    seen.add(k);
    brands.push({ where, text, brand: b.brand, gta: b.gta });
  };
  for (const v of vehicles) {
    addBrand('marque (vehicles.meta)', v.make);
    addBrand('marque affichée', v.makeLabel);
    addBrand('nom affiché', v.label);
    addBrand('nom du modèle', v.model);
    const bm = brandInModel(v.model);
    if (bm && !brands.some((b) => b.text === v.model)) brands.push({ where: 'nom de spawn', text: v.model, brand: bm.brand, gta: bm.gta });
  }
  for (const t of texts.values()) addBrand('texte du jeu', t);
  const logoTextures = [];
  for (const it of by(/\.ytd$/i)) {
    const body = rpf.resourceBody(it.data);
    if (!body) continue;
    for (const n of namesIn(body)) {
      const b = brandOf(n);
      if (b) { logoTextures.push({ ytd: it.base, texture: n, brand: b.brand }); addBrand(`texture ${it.base}`, n); }
    }
  }
  for (const it of by(/\.yft$/i)) addBrand('fichier', it.base);

  // aperçu des textures (Atelier) : logos d'abord, puis les plus grandes textures couleur des .ytd principaux
  const gallery = [];
  try {
    const { nativeImage } = require('electron');
    const tex = require('./textures');
    const logos = new Set(logoTextures.map((t) => `${t.ytd}|${t.texture}`.toLowerCase()));
    const cands = [];
    for (const it of by(/\.ytd$/i).sort((a, b) => b.data.length - a.data.length).slice(0, 4)) {
      let r;
      try { r = tex.open(it.data); } catch { continue; }
      for (const t of tex.scan(r)) cands.push({ it, r, t, logo: logos.has(`${it.base}|${t.name}`.toLowerCase()) });
    }
    cands.sort((a, b) => (b.logo - a.logo) || (b.t.w * b.t.h - a.t.w * a.t.h));
    for (const c of cands) {
      if (gallery.length >= 6) break;
      if (c.t.w < 64 || c.t.h < 64) continue;
      const rgba = tex.decode(c.r.body, c.t);
      if (!c.logo && tex.isNormalMap(rgba)) continue;
      const bgra = Buffer.alloc(rgba.length);
      for (let i = 0; i < rgba.length; i += 4) { bgra[i] = rgba[i + 2]; bgra[i + 1] = rgba[i + 1]; bgra[i + 2] = rgba[i]; bgra[i + 3] = rgba[i + 3]; }
      let img = nativeImage.createFromBitmap(bgra, { width: c.t.w, height: c.t.h });
      if (Math.max(c.t.w, c.t.h) > 220) img = img.resize(c.t.w >= c.t.h ? { width: 220, quality: 'good' } : { height: 220, quality: 'good' });
      gallery.push({ label: `${c.logo ? 'logo · ' : ''}${c.t.name} (${c.t.w}x${c.t.h})`, src: img.toDataURL() });
    }
  } catch { /* aperçu facultatif */ }

  const audio = by(/\.(dat\d+\.rel|rel)$/i).map((i) => i.base);
  const awc = by(/\.awc$/i).map((i) => i.rel);
  const kits = tag(metaText('carcols\\.meta'), 'kitName');
  const handling = tag(metaText('handling\\.meta'), 'handlingName');
  const size = items.reduce((n, i) => n + i.data.length, 0);
  return {
    source, type, vehicles, mods: [...mods].length, stream: by(/\.(yft|ytd|ycd)$/i).length, audio, awc: awc.length, kits, handling,
    brands, logoTextures, notes, sizeMb: +(size / 1048576).toFixed(1), gallery,
    replaced: type === 'replace' ? mainModels : []
  };
}

// ---------------------------------------------------------------------------
// Metas générés (conversion d'un remplacement en add-on)
// ---------------------------------------------------------------------------
function vehiclesMetaFor(name, label, make) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<CVehicleModelInfo__InitDataList>
  <residentTxd>vehshare</residentTxd>
  <residentAnims />
  <InitDatas>
    <Item>
      <modelName>${name}</modelName>
      <txdName>${name}</txdName>
      <handlingId>${name.toUpperCase()}</handlingId>
      <gameName>${name.toUpperCase()}</gameName>
      <vehicleMakeName>${(make || '').toUpperCase()}</vehicleMakeName>
      <expressionDictName>null</expressionDictName>
      <expressionName>null</expressionName>
      <animConvRoofDictName>null</animConvRoofDictName>
      <animConvRoofName>null</animConvRoofName>
      <animConvRoofWindowsAffected />
      <ptfxAssetName>null</ptfxAssetName>
      <audioNameHash>SULTAN</audioNameHash>
      <layout>LAYOUT_STANDARD</layout>
      <coverBoundOffsets>STANDARD_COVER_OFFSET_INFO</coverBoundOffsets>
      <explosionInfo>EXPLOSION_INFO_DEFAULT</explosionInfo>
      <scenarioLayout />
      <cameraName>DEFAULT_FOLLOW_VEHICLE_CAMERA</cameraName>
      <aimCameraName>DEFAULT_THIRD_PERSON_VEHICLE_AIM_CAMERA</aimCameraName>
      <bonnetCameraName>VEHICLE_BONNET_CAMERA_STANDARD</bonnetCameraName>
      <povCameraName>DEFAULT_POV_CAMERA</povCameraName>
      <FirstPersonDriveByIKOffset x="0.000000" y="-0.060000" z="-0.050000" />
      <FirstPersonDriveByUnarmedIKOffset x="0.000000" y="-0.100000" z="0.000000" />
      <FirstPersonProjectileDriveByIKOffset x="0.000000" y="-0.075000" z="-0.045000" />
      <FirstPersonProjectileDriveByPassengerIKOffset x="0.000000" y="-0.075000" z="-0.045000" />
      <FirstPersonDriveByRightPassengerIKOffset x="0.000000" y="-0.060000" z="-0.050000" />
      <FirstPersonDriveByRightPassengerUnarmedIKOffset x="0.000000" y="-0.100000" z="0.000000" />
      <FirstPersonMobilePhoneOffset x="0.135000" y="0.223000" z="0.523000" />
      <FirstPersonPassengerMobilePhoneOffset x="0.136000" y="0.198000" z="0.425000" />
      <PovCameraOffset x="0.000000" y="-0.150000" z="0.650000" />
      <PovCameraVerticalAdjustmentForRollCage value="0.000000" />
      <PovPassengerCameraOffset x="0.000000" y="0.000000" z="0.000000" />
      <PovRearPassengerCameraOffset x="0.000000" y="0.000000" z="0.000000" />
      <vfxInfoName>VFXVEHICLEINFO_CAR_GENERIC</vfxInfoName>
      <shouldUseCinematicViewMode value="true" />
      <shouldCameraTransitionOnClimbUpDown value="false" />
      <shouldCameraIgnoreExiting value="false" />
      <AllowPretendOccupants value="true" />
      <AllowJoyriding value="true" />
      <AllowSundayDriving value="true" />
      <AllowBodyColorMapping value="true" />
      <wheelScale value="0.250000" />
      <wheelScaleRear value="0.250000" />
      <dirtLevelMin value="0.000000" />
      <dirtLevelMax value="0.300000" />
      <envEffScaleMin value="0.000000" />
      <envEffScaleMax value="1.000000" />
      <envEffScaleMin2 value="0.000000" />
      <envEffScaleMax2 value="1.000000" />
      <damageMapScale value="0.600000" />
      <damageOffsetScale value="1.000000" />
      <diffuseTint value="0x00FFFFFF" />
      <steerWheelMult value="1.000000" />
      <HDTextureDist value="5.000000" />
      <lodDistances content="float_array">15.000000 30.000000 60.000000 120.000000 500.000000 500.000000</lodDistances>
      <minSeatHeight value="0.835" />
      <identicalModelSpawnDistance value="20" />
      <maxNumOfSameColor value="10" />
      <defaultBodyHealth value="1000.000000" />
      <pretendOccupantsScale value="1.000000" />
      <visibleSpawnDistScale value="1.000000" />
      <trackerPathWidth value="2.000000" />
      <weaponForceMult value="1.000000" />
      <frequency value="10" />
      <swankness>SWANKNESS_3</swankness>
      <maxNum value="999" />
      <flags>FLAG_SPORTS FLAG_RICH_CAR FLAG_RECESSED_HEADLIGHT_CORONAS FLAG_HAS_INTERIOR_EXTRAS</flags>
      <type>VEHICLE_TYPE_CAR</type>
      <plateType>VPT_FRONT_AND_BACK_PLATES</plateType>
      <dashboardType>VDT_RACE</dashboardType>
      <vehicleClass>VC_SPORT</vehicleClass>
      <wheelType>VWT_SPORT</wheelType>
      <trailers />
      <additionalTrailers />
      <drivers />
      <extraIncludes />
      <doorsWithCollisionWhenClosed />
      <driveableDoors />
      <bumpersNeedToCollideWithMap value="false" />
      <needsRopeTexture value="false" />
      <requiredExtras />
      <rewards />
      <cinematicPartCamera>
        <Item>WHEEL_FRONT_RIGHT_CAMERA</Item>
        <Item>WHEEL_FRONT_LEFT_CAMERA</Item>
        <Item>WHEEL_REAR_RIGHT_CAMERA</Item>
        <Item>WHEEL_REAR_LEFT_CAMERA</Item>
      </cinematicPartCamera>
      <NmBraceOverrideSet />
      <buoyancySphereOffset x="0.000000" y="0.000000" z="0.000000" />
      <buoyancySphereSizeScale value="1.000000" />
      <pOverrideRagdollThreshold type="NULL" />
      <firstPersonDrivebyData>
        <Item>STD_SULTAN_FRONT_LEFT</Item>
        <Item>STD_SULTAN_FRONT_RIGHT</Item>
      </firstPersonDrivebyData>
    </Item>
  </InitDatas>
  <txdRelationships>
    <Item>
      <parent>vehicles_race_generic</parent>
      <child>${name}</child>
    </Item>
  </txdRelationships>
</CVehicleModelInfo__InitDataList>
`;
}
function handlingFor(name) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<CHandlingDataMgr>
  <HandlingData>
    <Item type="CHandlingData">
      <handlingName>${name.toUpperCase()}</handlingName>
      <fMass value="1400.000000" />
      <fInitialDragCoeff value="8.000000" />
      <fPercentSubmerged value="85.000000" />
      <vecCentreOfMassOffset x="0.000000" y="0.000000" z="0.000000" />
      <vecInertiaMultiplier x="1.000000" y="1.200000" z="1.400000" />
      <fDriveBiasFront value="0.000000" />
      <nInitialDriveGears value="6" />
      <fInitialDriveForce value="0.320000" />
      <fDriveInertia value="1.000000" />
      <fClutchChangeRateScaleUpShift value="2.500000" />
      <fClutchChangeRateScaleDownShift value="2.500000" />
      <fInitialDriveMaxFlatVel value="158.000000" />
      <fBrakeForce value="1.000000" />
      <fBrakeBiasFront value="0.450000" />
      <fHandBrakeForce value="0.800000" />
      <fSteeringLock value="40.000000" />
      <fTractionCurveMax value="2.450000" />
      <fTractionCurveMin value="2.200000" />
      <fTractionCurveLateral value="22.500000" />
      <fTractionSpringDeltaMax value="0.150000" />
      <fLowSpeedTractionLossMult value="1.000000" />
      <fCamberStiffnesss value="0.000000" />
      <fTractionBiasFront value="0.485000" />
      <fTractionLossMult value="1.000000" />
      <fSuspensionForce value="2.400000" />
      <fSuspensionCompDamp value="1.400000" />
      <fSuspensionReboundDamp value="2.200000" />
      <fSuspensionUpperLimit value="0.100000" />
      <fSuspensionLowerLimit value="-0.120000" />
      <fSuspensionRaise value="0.000000" />
      <fSuspensionBiasFront value="0.500000" />
      <fAntiRollBarForce value="0.800000" />
      <fAntiRollBarBiasFront value="0.600000" />
      <fRollCentreHeightFront value="0.200000" />
      <fRollCentreHeightRear value="0.200000" />
      <fCollisionDamageMult value="1.000000" />
      <fWeaponDamageMult value="1.000000" />
      <fDeformationDamageMult value="0.700000" />
      <fEngineDamageMult value="1.500000" />
      <fPetrolTankVolume value="65.000000" />
      <fOilVolume value="5.000000" />
      <fSeatOffsetDistX value="0.000000" />
      <fSeatOffsetDistY value="0.000000" />
      <fSeatOffsetDistZ value="0.000000" />
      <nMonetaryValue value="60000" />
      <strModelFlags>440010</strModelFlags>
      <strHandlingFlags>0</strHandlingFlags>
      <strDamageFlags>0</strDamageFlags>
      <AIHandling>AVERAGE</AIHandling>
      <SubHandlingData>
        <Item type="CCarHandlingData">
          <fBackEndPopUpCarImpulseMult value="0.100000" />
          <fBackEndPopUpBuildingImpulseMult value="0.030000" />
          <fBackEndPopUpMaxDeltaSpeed value="0.600000" />
        </Item>
        <Item type="NULL" />
        <Item type="NULL" />
      </SubHandlingData>
    </Item>
  </HandlingData>
</CHandlingDataMgr>
`;
}
function variationsFor(name) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<CVehicleModelInfoVariation>
  <variationData>
    <Item>
      <modelName>${name}</modelName>
      <colors>
        <Item><indices content="char_array">0 0 0 156</indices><liveries><Element value="false" /></liveries></Item>
        <Item><indices content="char_array">111 111 0 156</indices><liveries><Element value="false" /></liveries></Item>
        <Item><indices content="char_array">27 27 0 156</indices><liveries><Element value="false" /></liveries></Item>
        <Item><indices content="char_array">64 64 0 156</indices><liveries><Element value="false" /></liveries></Item>
      </colors>
      <kits><Item>0_default_modkit</Item></kits>
      <windowsWithExposedEdges />
      <plateProbabilities>
        <Probabilities>
          <Item><Name>Standard White</Name><Value value="100" /></Item>
        </Probabilities>
      </plateProbabilities>
      <lightSettings value="1" />
      <sirenSettings value="0" />
    </Item>
  </variationData>
</CVehicleModelInfoVariation>
`;
}

// ---------------------------------------------------------------------------
// Import dans la base
// ---------------------------------------------------------------------------
/**
 * @param {object} o { source, resDir (dossier zox_vehicules), names: {ancien: nouveau}, removeBrands, write(file, data), log }
 * @returns {{ vehicles, written, cleared, manifestLines }}
 */
async function importVehicles(o) {
  const a = await analyze(o.source);
  const { items } = await collect(o.source);
  if (a.type === 'inconnu') throw new Error('Aucun véhicule trouvé (ni .yft ni vehicles.meta). Vérifie l\'archive.');
  const rename = new Map(Object.entries(o.names || {}).map(([k, v]) => [k.toLowerCase(), String(v).toLowerCase().replace(/[^a-z0-9_]/g, '')]));
  if (a.type === 'replace') {
    for (const m of a.replaced) if (!rename.get(m.toLowerCase())) rename.set(m.toLowerCase(), `${m.toLowerCase()}z`.slice(0, 11));
  }
  // dossier du pack = nom (après renommage) du véhicule PRINCIPAL (pas la remorque livrée avec)
  const main = a.vehicles.find((v) => !/(^|_)tr(l)?$|trailer/i.test(v.model)) || a.vehicles[0];
  const pack = (rename.size === 1 ? [...rename.values()][0] : (main && (rename.get(main.model.toLowerCase()) || main.model)) || 'vehicule').toLowerCase().replace(/[^a-z0-9_]/g, '');
  const vdir = path.join(o.resDir, 'vehicules', pack);
  const written = [];
  const put = async (rel, data) => { const f = path.join(vdir, rel); await o.write(f, data); written.push(f); };
  const ren = (s) => {
    let out = s;
    for (const [from, to] of rename) out = out.replace(new RegExp(`(^|[^a-z0-9])${from}(?=$|[^a-z0-9])`, 'gi'), (m, p) => p + to);
    return out;
  };
  // ré-import : un autre dossier qui déclare déjà ces modèles (ancien nom, essai précédent) ferait DOUBLON
  // (deux vehicles.meta / deux .yft du même nom → véhicule cassé, crash possible) → mis de côté dans _sauvegardes
  const models = new Set(a.vehicles.flatMap((v) => [v.model.toLowerCase(), rename.get(v.model.toLowerCase()) || '']).filter(Boolean));
  const moved = [];
  try {
    for (const d of fs.readdirSync(path.join(o.resDir, 'vehicules'))) {
      if (d.toLowerCase() === pack) continue;
      let meta = '';
      try { meta = fs.readFileSync(path.join(o.resDir, 'vehicules', d, 'data', 'vehicles.meta'), 'utf8'); } catch { continue; }
      const theirs = [...meta.matchAll(/<modelName>\s*([^<\s]+)\s*<\/modelName>/gi)].map((m) => m[1].toLowerCase());
      if (!theirs.some((m) => models.has(m))) continue;
      const bk = path.resolve(o.resDir, '..', '..', '..', '_sauvegardes', `zox_vehicules_${d}-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}`);
      for (const sub of ['vehicules', 'stream']) {
        const from = path.join(o.resDir, sub, d);
        if (!fs.existsSync(from)) continue;
        fs.mkdirSync(path.join(bk, sub), { recursive: true });
        fs.cpSync(from, path.join(bk, sub, d), { recursive: true });
        fs.rmSync(from, { recursive: true, force: true });
      }
      moved.push(`${d} → ${bk}`);
      log.info(`Doublon ${d} mis de côté : ${bk}`);
    }
  } catch (e) { if (e.code !== 'ENOENT') log.warn(`Recherche de doublons : ${e.message}`); }
  const cleared = [];
  const shrunk = [];
  const logoReport = [];     // rapport de chaque texture examinée (rapport.csv)
  const logoOriginals = [];  // .ytd d'origine des fichiers modifiés (sauvegardés)
  const memo = new Map(); // résultats de la vision par texture (partagés entre .ytd / +hi.ytd)
  // recherche visuelle des logos limitée à 6 minutes pour tout le véhicule (au-delà : logos repérés par leur nom seulement)
  const deadline = Date.now() + 6 * 60_000;
  const brandFix = (txt) => {
    if (!o.removeBrands) return txt;
    let out = String(txt);
    for (const [k, gta] of Object.entries(MAKES)) out = out.replace(new RegExp(`\\b${k.replace('-', '[- ]?')}\\b`, 'gi'), (m) => (m === m.toUpperCase() ? gta.toUpperCase() : gta));
    for (const p of PARTS_SET) out = out.replace(new RegExp(`\\b${p}\\b\\s*`, 'gi'), '');
    return out.replace(/\s{2,}/g, ' ').trim();
  };

  // 1) modèles / textures / animations → stream/
  for (const it of items.filter((i) => /\.(yft|ytd|ycd)$/i.test(i.base))) {
    let base = it.base;
    // nouveau nom de spawn (remplacement converti, ou nom contenant une marque) : fichiers renommés
    if (rename.size) base = base.replace(/^([^.+_]+)(?=[._+])/, (m) => rename.get(m.toLowerCase()) || m);
    let data = it.data;
    // logos de marques réelles (méthode « debadge ») : seulement dans les .ytd du véhicule (et +hi.ytd) ; chaque texture
    // de logo est remplacée ENTIÈREMENT par une 32×32 neutre (même nom) — le modèle 3D n'est jamais touché
    if (o.removeBrands && o.logoTextures !== false && /\.ytd$/i.test(base) && !/vehiclemods|_mods\.rpf/i.test(it.rel)) {
      try {
        const r = await require('./textures').removeLogos(data, {
          file: base, brandOf: (n) => brandOf(n),
          see: o.see || null, onProgress: o.onProgress, signal: o.signal, memo, deadline
        });
        logoReport.push(...r.report);
        if (r.skipped) log.warn(`${base} : logos non retirés (${r.skipped})`);
        if (r.data) {
          logoOriginals.push({ base, data });
          data = r.data;
          cleared.push(...r.cleared.map((n) => `${base} → ${n}`));
        }
      } catch (e) { if (e.name === 'AbortError') throw e; log.warn(`${base} : retrait des logos impossible (${e.message})`); logoReport.push({ file: base, texture: '*', type: '', action: 'erreur', detail: e.message }); }
    }
    // .ytd trop lourd (FiveM : « Oversized assets … models not loading/rendering » → pièces invisibles, carrosserie grise) :
    // textures réduites (extérieur prioritaire) et recompressées jusqu'à tenir sous 32 Mo
    if (/\.ytd$/i.test(base)) {
      try {
        const s = require('./textures').shrinkYtd(data);
        if (s) {
          data = s.data;
          shrunk.push(`${base} : ${Math.round(s.before / 1048576)} → ${Math.round(s.after / 1048576)} Mo (textures ≤ ${s.limit} px)`);
          log.info(`${base} allégé : ${Math.round(s.before / 1048576)} → ${Math.round(s.after / 1048576)} Mo`);
        }
      } catch (e) { log.warn(`${base} : allègement impossible (${e.message})`); shrunk.push(`${base} : TROP LOURD, allègement impossible (${e.message})`); }
    }
    // garde-fou : un .yft / .ytd invalide fait CRASHER le client FiveM (« Invalid fixup ») → jamais installé
    if (/\.(yft|ytd)$/i.test(base) && !require('./rpf').resourceBody(data)) throw new Error(`${base} n'est pas une ressource RSC7 valide (extraction ratée) : import annulé pour ne pas faire crasher les joueurs`);
    // FiveM ne streame que le dossier stream/ à la RACINE de la ressource (sous-dossiers permis)
    const sf = path.join(o.resDir, 'stream', pack, /vehiclemods|_mods\.rpf/i.test(it.rel) ? 'mods' : '', base);
    await o.write(sf, data);
    written.push(sf);
  }

  // 2) metas
  const metas = { 'vehicles.meta': null, 'carvariations.meta': null, 'carcols.meta': null, 'handling.meta': null, 'vehiclelayouts.meta': null };
  for (const k of Object.keys(metas)) {
    const found = items.filter((i) => i.base.toLowerCase() === k);
    if (found.length) metas[k] = found.map((i) => i.data.toString('utf8')).sort((x, y) => y.length - x.length)[0];
  }
  if (a.type === 'replace') {
    // remplacement → add-on : metas générés pour le nouveau nom (handling d'origine repris s'il était fourni)
    const [from, to] = [...rename][0];
    metas['vehicles.meta'] = vehiclesMetaFor(to, '', o.removeBrands ? '' : '');
    metas['carvariations.meta'] = variationsFor(to);
    if (metas['handling.meta']) metas['handling.meta'] = metas['handling.meta'].replace(/<handlingName>[^<]*<\/handlingName>/, `<handlingName>${to.toUpperCase()}</handlingName>`);
    else metas['handling.meta'] = handlingFor(to);
    log.info(`Remplacement ${from} converti en add-on ${to}`);
  }
  for (const [k, txt] of Object.entries(metas)) {
    if (!txt) continue;
    let t = a.type === 'replace' ? txt : ren(txt);
    if (o.removeBrands && k === 'vehicles.meta') t = t.replace(/<vehicleMakeName>([^<]*)<\/vehicleMakeName>/g, (m, mk) => `<vehicleMakeName>${brandOf(mk) ? (brandOf(mk).gta || '').toUpperCase() : mk}</vehicleMakeName>`);
    await put(`data/${k}`, t);
  }

  // 3) sons (moteur personnalisé)
  const audioLines = [];
  for (const it of items.filter((i) => /\.dat\d+\.rel$/i.test(i.base))) {
    await put(`audioconfig/${it.base}`, it.data);
    const kind = /\.dat151\.rel$/i.test(it.base) ? 'AUDIO_GAMEDATA' : /\.dat54\.rel$/i.test(it.base) ? 'AUDIO_SOUNDDATA' : /\.dat4\.rel$/i.test(it.base) ? 'AUDIO_SYNTHDATA' : null;
    if (kind) audioLines.push(`data_file '${kind}' 'vehicules/${pack}/audioconfig/${it.base.replace(/\.dat\d+\.rel$/i, '.dat')}'`);
  }
  const packs = new Set();
  for (const it of items.filter((i) => /\.awc$/i.test(i.base))) {
    const m = it.rel.match(/sfx\/([^/]+)\//i);
    const dlc = m ? m[1] : `dlc_${pack}`;
    packs.add(dlc);
    await put(`sfx/${dlc}/${it.base}`, it.data);
  }
  for (const p of packs) audioLines.push(`data_file 'AUDIO_WAVEPACK' 'vehicules/${pack}/sfx/${p}'`);

  // 4) noms affichés (le .gxt2 n'existe pas dans FiveM : AddTextEntry côté client)
  const names = [];
  for (const v of a.vehicles) {
    const model = rename.get(v.model.toLowerCase()) || v.model;
    const gameName = a.type === 'replace' ? model.toUpperCase() : ren(v.gameName);
    let label = v.label || (a.type === 'replace' ? `${v.model} (custom)` : v.model);
    if (o.removeBrands) label = brandFix(label);
    names.push({ model, gameName, label });
    if (v.make && v.makeLabel) names.push({ gameName: o.removeBrands && brandOf(v.make) ? (brandOf(v.make).gta || v.make).toUpperCase() : v.make, label: o.removeBrands ? brandFix(v.makeLabel) : v.makeLabel });
  }
  // la police du jeu n'affiche que l'alphabet latin (un nom chinois = case vide) ; on ne remplace JAMAIS un nom
  // générique de GTA (TRAILER, CAR…) : il changerait le nom de tous les véhicules du jeu qui l'utilisent
  const GENERIC = /^(trailer|car|truck|bike|boat|null|carnotfound|tanker|trailers\d*)$/i;
  const latin = (s) => /^[\x20-\x7e -ſ]*$/.test(s);
  for (const n of names) {
    if (!latin(n.label)) n.label = n.model ? n.model.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : n.gameName.charAt(0) + n.gameName.slice(1).toLowerCase();
  }
  // extras OBLIGATOIRES (souvent le châssis / les réservoirs d'un camion) : un véhicule créé côté serveur ne les active
  // pas toujours → pièces invisibles. Script client qui les force (propriétaire réseau uniquement).
  const required = [];
  const vm = metas['vehicles.meta'] ? (a.type === 'replace' ? metas['vehicles.meta'] : ren(metas['vehicles.meta'])) : '';
  // un bloc par véhicule : du <modelName> jusqu'au suivant (les listes imbriquées <Item> empêchent un découpage par Item)
  for (const it of vm.split(/(?=<modelName>)/i).slice(1)) {
    const model = (it.match(/^<modelName>\s*([^<\s]+)\s*<\/modelName>/i) || [])[1];
    const req = (it.match(/<requiredExtras>([^<]*)<\/requiredExtras>/i) || [])[1] || '';
    const ids = [...req.matchAll(/EXTRA_(\d+)/gi)].map((m) => Number(m[1]));
    if (model && ids.length) required.push(`  [GetHashKey('${model}')] = { ${ids.join(', ')} },`);
  }
  const extrasLua = required.length ? [
    '',
    '-- Extras obligatoires (requiredExtras) forcés : sinon pièces invisibles sur un véhicule créé par le serveur',
    'local REQUIRED = {', ...required, '}',
    'CreateThread(function()',
    '  while true do',
    "    for _, veh in ipairs(GetGamePool('CVehicle')) do",
    '      local need = REQUIRED[GetEntityModel(veh)]',
    '      if need and NetworkHasControlOfEntity(veh) then',
    '        for _, id in ipairs(need) do',
    '          if DoesExtraExist(veh, id) and not IsVehicleExtraTurnedOn(veh, id) then SetVehicleExtra(veh, id, false) end',
    '        end',
    '      end',
    '    end',
    '    Wait(1000)',
    '  end',
    'end)'
  ] : [];
  const lua = ['-- Noms affichés des véhicules (généré par Claudette)', 'CreateThread(function()', ...names.filter((n) => n.gameName && !GENERIC.test(n.gameName)).map((n) => `  AddTextEntry('${n.gameName}', '${String(n.label).replace(/'/g, "\\'")}')`), 'end)', ...extrasLua, ''].join('\n');
  await put('names.lua', lua);

  // logos : originaux des .ytd modifiés + rapport.csv (quelle texture, remplacée par quoi, ou gardée et pourquoi)
  let logoBackup = '';
  if (o.removeBrands && logoReport.length) {
    try {
      logoBackup = path.resolve(o.resDir, '..', '..', '..', '_sauvegardes', `logos-${pack}-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}`);
      fs.mkdirSync(logoBackup, { recursive: true });
      for (const x of logoOriginals) fs.writeFileSync(path.join(logoBackup, x.base), x.data);
      fs.writeFileSync(path.join(logoBackup, 'rapport.csv'), '﻿' + require('./textures').reportCsv(logoReport));
      log.info(`Logos ${pack} : ${cleared.length} texture(s) remplacée(s), originaux + rapport dans ${logoBackup}`);
    } catch (e) { log.warn(`Sauvegarde des logos : ${e.message}`); logoBackup = ''; }
  }

  return { analysis: a, pack, dir: vdir, vehicles: names.filter((n) => n.model), written, cleared, audioLines, moved, shrunk, logoBackup, logoReport };
}

// ---------------------------------------------------------------------------
// Vérification / réparation : un véhicule ne SPAWN que si le <modelName> de vehicles.meta a son .yft
// du même nom dans stream/ (et un .ytd pour les textures). Certains mods sont livrés incohérents
// (ex. metas « rt3000_custom » mais fichiers « rt3000c.yft ») : on renomme les FICHIERS pour coller aux
// metas (les pièces de tuning des metas, carcols, portent déjà le nom des metas).
// ---------------------------------------------------------------------------
const metaModels = (file) => {
  try { return [...fs.readFileSync(file, 'utf8').matchAll(/<modelName>\s*([^<\s]+)\s*<\/modelName>/gi)].map((m) => m[1]); } catch { return []; }
};
function listFiles(dir, out = []) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) { const p = path.join(dir, e.name); if (e.isDirectory()) listFiles(p, out); else out.push(p); }
  return out;
}
/** Paire (nom des metas sans fichier) ↔ (fichier sans metas) la plus probable : préfixe commun + initiale du suffixe. */
function bestPair(model, candidates) {
  let best = null;
  const m = model.toLowerCase();
  for (const c of candidates) {
    const f = c.toLowerCase();
    let k = 0;
    while (k < m.length && k < f.length && m[k] === f[k]) k++;
    if (k < 3) continue;
    const restM = m.slice(k).replace(/^[_-]+/, '');
    const restF = f.slice(k).replace(/^[_-]+/, '');
    const score = k * 2 + (restM[0] && restM[0] === restF[0] ? 5 : 0) + (!restM && !restF ? 10 : 0);
    if (!best || score > best.score) best = { c, score };
  }
  return best?.c || null;
}
/**
 * Contrôle (et répare si fix) un véhicule du pack : modèles déclarés ↔ fichiers streamés.
 * @returns {{ pack, models: string[], fixed: string[], missing: string[], orphans: string[] }}
 */
function auditPack(resDir, pack, { fix = true } = {}) {
  const sdir = path.join(resDir, 'stream', pack);
  const models = metaModels(path.join(resDir, 'vehicules', pack, 'data', 'vehicles.meta'));
  const all = listFiles(sdir);
  const mainYft = () => all.filter((f) => /\.yft$/i.test(f) && !/[\\/]mods[\\/]/i.test(f) && !/_hi\.yft$/i.test(f)).map((f) => path.basename(f, '.yft'));
  const have = new Set(mainYft().map((b) => b.toLowerCase()));
  let missing = models.filter((m) => !have.has(m.toLowerCase()));
  let orphans = mainYft().filter((b) => !models.some((m) => m.toLowerCase() === b.toLowerCase()));
  const fixed = [];
  if (fix && missing.length && orphans.length) {
    for (const m of [...missing]) {
      const f = bestPair(m, orphans);
      if (!f) continue;
      // renomme tous les fichiers du pack qui commencent par l'ancien nom (modèle, _hi, +hi.ytd, pièces de tuning)
      const re = new RegExp(`^${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[._+])`, 'i');
      let n = 0;
      for (const file of all) {
        const b = path.basename(file);
        if (!re.test(b)) continue;
        const to = path.join(path.dirname(file), b.replace(re, m));
        if (fs.existsSync(to)) continue;
        fs.renameSync(file, to);
        n++;
      }
      // noms affichés : l'entrée de texte suit le nouveau nom
      const nl = path.join(resDir, 'vehicules', pack, 'names.lua');
      try { const t = fs.readFileSync(nl, 'utf8'); fs.writeFileSync(nl, t.replace(new RegExp(`AddTextEntry\\('${f}'`, 'gi'), `AddTextEntry('${m}'`)); } catch { /* pas de names.lua */ }
      fixed.push(`${f} → ${m} (${n} fichier(s) renommé(s))`);
      log.info(`Véhicule ${pack} : fichiers ${f}* renommés en ${m}* pour correspondre à vehicles.meta`);
      orphans = orphans.filter((o) => o !== f);
      missing = missing.filter((x) => x !== m);
      all.splice(0, all.length, ...listFiles(sdir));
    }
  }
  return { pack, models, fixed, missing, orphans };
}
/** Tous les véhicules de la ressource : noms de spawn, réparations faites, problèmes restants. */
function auditAll(resDir, opts) {
  const packs = new Set();
  for (const sub of ['vehicules', 'stream']) {
    try { for (const e of fs.readdirSync(path.join(resDir, sub), { withFileTypes: true })) if (e.isDirectory()) packs.add(e.name); } catch { /* */ }
  }
  return [...packs].sort().map((p) => {
    const hasMeta = fs.existsSync(path.join(resDir, 'vehicules', p, 'data', 'vehicles.meta'));
    const hasStream = fs.existsSync(path.join(resDir, 'stream', p));
    if (!hasMeta) return { pack: p, models: [], fixed: [], missing: [], orphans: [], note: 'fichiers 3D seuls, sans vehicles.meta : remplacement d\'un véhicule du jeu, ou import incomplet (ne spawn pas sous ce nom)' };
    if (!hasStream) return { pack: p, models: metaModels(path.join(resDir, 'vehicules', p, 'data', 'vehicles.meta')), fixed: [], missing: [], orphans: [], note: 'metas sans fichiers 3D (stream/ manquant) : ne spawn pas' };
    return auditPack(resDir, p, opts);
  });
}

/** Ressource zox_vehicules (manifest à globs : chaque nouveau véhicule est pris automatiquement). */
function packManifest(audioLines) {
  return [
    "fx_version 'cerulean'",
    "game 'gta5'",
    "lua54 'yes'",
    '',
    "name 'zox_vehicules'",
    "author 'ZOX'",
    "description 'Véhicules add-on importés par Claudette (un dossier par véhicule dans vehicules/)'",
    "version '1.0.0'",
    '',
    "client_scripts { 'vehicules/*/names.lua' }",
    '',
    'files {',
    "  'vehicules/**/data/*.meta',",
    "  'vehicules/**/audioconfig/*.rel',",
    "  'vehicules/**/sfx/**/*.awc',",
    '}',
    '',
    "data_file 'HANDLING_FILE'            'vehicules/**/data/handling.meta'",
    "data_file 'VEHICLE_METADATA_FILE'    'vehicules/**/data/vehicles.meta'",
    "data_file 'CARCOLS_FILE'             'vehicules/**/data/carcols.meta'",
    "data_file 'VEHICLE_VARIATION_FILE'   'vehicules/**/data/carvariations.meta'",
    "data_file 'VEHICLE_LAYOUTS_FILE'     'vehicules/**/data/vehiclelayouts.meta'",
    '',
    '-- sons moteur personnalisés (ajoutés automatiquement à chaque import)',
    ...audioLines,
    ''
  ].join('\n');
}

module.exports = { auditPack, auditAll, extractArchive, walk, analyze, importVehicles, packManifest, brandOf, brandInModel, clearTextures, readGxt2, joaat, MAKES };
