/**
 * rpf.js — Lecture des archives GTA V « RPF7 » (dlc.rpf des mods solo), sans outil externe.
 *
 * Format : en-tête 16 o (RPF7, nb d'entrées, taille des noms, chiffrement), table d'entrées de 16 o, bloc de noms.
 *   - dossier   : [nom u32][0x7FFFFF00][1er enfant u32][nb enfants u32]
 *   - binaire   : u64 (nom 16 bits, taille compressée 24 bits, bloc 24 bits) + taille réelle u32 + chiffré u32 (deflate brut)
 *   - ressource : u64 (nom, taille 24 bits, bloc 23 bits | bit 31) + flags système / graphiques ; les octets stockés
 *                 commencent par 16 o d'en-tête (RSC7, ou brouillé par la taille si ≥ 16 Mo) : on le reconstruit
 *                 toujours depuis les flags de l'entrée (voir resourceFile).
 * Les blocs font 512 o. Les .rpf imbriqués (stockés sans compression) sont lus récursivement.
 * Seules les archives non chiffrées (OPEN — cas des mods) sont lisibles : les chiffrées demandent les clés du jeu.
 */
const zlib = require('zlib');

const OPEN = 0x4e45504f;
const BLOCK = 512;

function list(buf, prefix = '') {
  if (buf.length < 16 || buf.readUInt32LE(0) !== 0x52504637) throw new Error('pas une archive RPF7');
  const count = buf.readUInt32LE(4);
  const namesLen = buf.readUInt32LE(8);
  const enc = buf.readUInt32LE(12);
  if (enc !== OPEN && enc !== 0) throw new Error(`archive RPF chiffrée (type 0x${enc.toString(16)}) : ouvre-la avec OpenIV / CodeWalker et exporte les fichiers`);
  const namesAt = 16 + count * 16;
  const name = (off) => {
    let end = namesAt + off;
    while (end < namesAt + namesLen && buf[end] !== 0) end++;
    return buf.toString('latin1', namesAt + off, end);
  };
  const entries = [];
  for (let i = 0; i < count; i++) {
    const e = 16 + i * 16;
    const x = buf.readUInt32LE(e + 4);
    if (x === 0x7fffff00) {
      entries.push({ type: 'dir', name: name(buf.readUInt32LE(e)), first: buf.readUInt32LE(e + 8), n: buf.readUInt32LE(e + 12) });
      continue;
    }
    const b0 = buf.readBigUInt64LE(e);
    const nm = name(Number(b0 & 0xffffn));
    let size = Number((b0 >> 16n) & 0xffffffn);
    if ((x & 0x80000000) === 0) {
      entries.push({ type: 'bin', name: nm, size, offset: Number((b0 >> 40n) & 0xffffffn), raw: buf.readUInt32LE(e + 8), encrypted: buf.readUInt32LE(e + 12) !== 0 });
    } else {
      const offset = Number((b0 >> 40n) & 0x7fffffn);
      if (size === 0xffffff) {
        const h = buf.subarray(offset * BLOCK, offset * BLOCK + 16);
        size = h[7] | (h[14] << 8) | (h[5] << 16) | (h[2] << 24);
      }
      entries.push({ type: 'res', name: nm, size, offset, sys: buf.readUInt32LE(e + 8), gfx: buf.readUInt32LE(e + 12) });
    }
  }
  const out = [];
  const walk = (i, dir) => {
    const d = entries[i];
    for (let k = d.first; k < d.first + d.n; k++) {
      const c = entries[k];
      const p = dir ? `${dir}/${c.name}` : c.name;
      if (c.type === 'dir') { walk(k, p); continue; }
      const at = c.offset * BLOCK;
      let data;
      if (c.type === 'res') data = resourceFile(buf.subarray(at, at + c.size), c.sys, c.gfx);
      else if (c.encrypted) data = null;
      else if (c.size === 0) data = buf.subarray(at, at + c.raw);
      else {
        try { data = zlib.inflateRawSync(buf.subarray(at, at + c.size)); } catch { data = buf.subarray(at, at + c.size); }
      }
      if (data && /\.rpf$/i.test(c.name)) {
        try { out.push(...list(Buffer.from(data), `${prefix}${p}/`)); continue; } catch (e) { out.push({ path: prefix + p, kind: 'rpf', error: e.message, data: null }); continue; }
      }
      out.push({ path: prefix + p, kind: c.type, data, encrypted: !!c.encrypted });
    }
  };
  if (entries[0]?.type === 'dir') walk(0, '');
  return out;
}

/**
 * Fichier ressource autonome : en-tête RSC7 reconstruit depuis les flags de l'entrée + données compressées.
 * Les ressources de 16 Mo et plus stockent leur taille DANS les 16 premiers octets (en-tête brouillé) :
 * les recopier tels quels donne un .yft / .ytd que FiveM refuse (« Invalid fixup … ») et fait crasher le client.
 */
function resourceFile(stored, sys, gfx) {
  const h = Buffer.alloc(16);
  h.writeUInt32LE(0x37435352, 0);                                         // « RSC7 »
  h.writeUInt32LE((((sys >>> 28) & 0xf) << 4) | ((gfx >>> 28) & 0xf), 4); // version
  h.writeUInt32LE(sys >>> 0, 8);
  h.writeUInt32LE(gfx >>> 0, 12);
  return Buffer.concat([h, stored.subarray(16)]);
}

/** Décompresse le contenu d'une ressource RSC7 (pour y chercher des noms de textures). */
function resourceBody(data) {
  if (!data || data.length < 16 || data.readUInt32LE(0) !== 0x37435352) return null;
  try { return zlib.inflateRawSync(data.subarray(16)); } catch { return null; }
}

module.exports = { list, resourceBody };
