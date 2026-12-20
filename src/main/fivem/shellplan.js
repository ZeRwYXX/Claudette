'use strict';
// ---------------------------------------------------------------------------
// Plan automatique d'un shell d'habitation : la DEMANDE en français (cuisine, îlot, chambres, salle de bain,
// mezzanine, baies vitrées, poutres…) devient un plan chiffré :
//   - STRUCTURE construite par shell_build.py : cloisons, dalle de mezzanine, escalier, garde-corps verre,
//     fenêtres, poutres, éléments FIXES (plan de travail, îlot, douche, baignoire) avec collisions ;
//   - MOBILIER = vrais props GTA natifs (gamme appartements de luxe apa_mp_h_*, avec modèles de secours),
//     posés par zox_shells (Config.Shells[id].props) : collisions natives, retouchables en jeu (/shelldeco).
// Le modèle n'a aucune coordonnée à inventer ; ce qui ne peut pas être construit est signalé.
// Repère du shell : origine au centre du sol, +x = est, +y = nord, porte d'entrée sur le mur sud (y = -D/2).
// ---------------------------------------------------------------------------

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const r2 = (v) => Math.round(v * 100) / 100;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** Props natifs (déjà utilisés dans la base ZOX) : [modèles par ordre de préférence], empreinte x/y (m) vue de face. */
const P = {
  sofa:      { m: ['apa_mp_h_stn_sofa2seat_02', 'v_res_mp_sofa', 'prop_couch_lg_02'], w: 2.3, d: 1.0 },
  sofaCorner:{ m: ['apa_mp_h_stn_sofacorn_01', 'apa_mp_h_stn_sofacorn_06', 'v_res_mp_sofa'], w: 3.0, d: 2.2 },
  armchair:  { m: ['apa_mp_h_stn_chairarm_12', 'apa_mp_h_stn_chairarm_13', 'apa_mp_h_yacht_armchair_01'], w: 0.9, d: 0.9 },
  coffee:    { m: ['apa_mp_h_tab_coffee_07', 'apa_mp_h_tab_coffee_08', 'apa_mp_h_yacht_coffee_table_01'], w: 1.2, d: 0.7 },
  sideboard: { m: ['apa_mp_h_str_sideboardm_02', 'prop_tv_stand_01'], w: 1.9, d: 0.5 },
  tv:        { m: ['ex_prop_ex_tv_flat_01', 'prop_tv_flat_01', 'prop_tv_flat_02'], w: 1.5, d: 0.15 },
  floorLamp: { m: ['apa_mp_h_lit_floorlamp_10', 'apa_mp_h_lit_floorlamp_06', 'apa_mp_h_lit_floorlamp_13'], w: 0.5, d: 0.5 },
  table:     { m: ['apa_mp_h_din_table_06', 'prop_table_01'], w: 2.4, d: 1.2 },
  chair:     { m: ['apa_mp_h_din_chair_12', 'prop_chair_04a', 'prop_chair_08'], w: 0.5, d: 0.5 },
  stool:     { m: ['ba_prop_int_glam_stool', 'prop_bar_stool_01'], w: 0.45, d: 0.45 },
  bed:       { m: ['apa_mp_h_bed_double_08', 'apa_mp_h_bed_double_09', 'apa_mp_h_yacht_bed_01', 'v_res_msonbed_s'], w: 2.1, d: 2.3 },
  sideTable: { m: ['apa_mp_h_tab_sidelrg_04', 'apa_mp_h_bed_chestdrawer_02'], w: 0.6, d: 0.5 },
  tableLamp: { m: ['apa_mp_h_lit_lamptable_02', 'apa_mp_h_yacht_table_lamp_01', 'apa_mp_h_lit_lamptable_09'], w: 0.3, d: 0.3 },
  dresser:   { m: ['apa_mp_h_bed_chestdrawer_02', 'prop_cabinet_01b'], w: 1.4, d: 0.55 },
  wardrobe:  { m: ['v_res_tre_wardrobe', 'prop_cabinet_01'], w: 1.4, d: 0.65 },
  desk:      { m: ['h4_prop_office_desk_01', 'prop_office_desk_01'], w: 1.7, d: 0.8 },
  officeChair:{ m: ['ex_prop_offchair_exec_01', 'prop_off_chair_04', 'prop_off_chair_05'], w: 0.7, d: 0.7 },
  laptop:    { m: ['ex_prop_ex_laptop_01a', 'prop_laptop_01a'], w: 0.4, d: 0.3 },
  bookcase:  { m: ['prop_cabinet_02b', 'v_med_cor_filingcab'], w: 1.0, d: 0.45 },
  plant:     { m: ['apa_mp_h_acc_plant_tall_01', 'apa_mp_h_acc_plant_palm_01', 'prop_plant_int_03a'], w: 0.6, d: 0.6 },
  art:       { m: ['apa_mp_h_acc_artwalll_02'], w: 1.2, d: 0.05 },
  fridge:    { m: ['prop_fridge_03', 'prop_fridge_01'], w: 0.95, d: 0.8 },
  coffeeMac: { m: ['prop_coffee_mac_02', 'prop_coffee_mac_01'], w: 0.4, d: 0.4 },
  fruit:     { m: ['apa_mp_h_acc_fruitbowl_01'], w: 0.4, d: 0.4 },
  flowers:   { m: ['apa_mp_h_acc_vase_flowers_01', 'apa_mp_h_acc_vase_flowers_02'], w: 0.3, d: 0.3 },
  toilet:    { m: ['prop_toilet_02', 'prop_toilet_01'], w: 0.45, d: 0.7 },
  sink:      { m: ['prop_sink_06', 'prop_sink_05', 'prop_sink_02'], w: 1.2, d: 0.55 },
  towel:     { m: ['prop_towel_rail_01', 'v_res_mbtowelfld'], w: 0.6, d: 0.15 },
  candles:   { m: ['apa_mp_h_acc_candles_04', 'apa_mp_h_acc_candles_06'], w: 0.3, d: 0.3 }
};
// heading zox_shells : sens dans lequel l'objet REGARDE (0 = sud, 90 = est, 180 = nord, 270 = ouest)
const FACE = { s: 0, e: 90, n: 180, w: 270 };

/** Éléments demandés, lus dans le texte (demande + description passée par le modèle). */
function detect(text, type) {
  const t = norm(text);
  const has = (re) => re.test(t);
  let bedrooms = 0;
  if (has(/chambre|bedroom/)) {
    const m = t.match(/(\d)\s*(?:chambres|bedrooms)/);
    if (m) bedrooms = Number(m[1]);
    else if (/trois\s*chambres|three\s*bedrooms/.test(t)) bedrooms = 3;
    else if (/(deux|2)\s*chambres|seconde chambre|deuxieme chambre|2e chambre|autre chambre|chambre d'amis|chambres|(two|2)\s*bedrooms|second bedroom|guest (bed)?room|bedrooms/.test(t)) bedrooms = 2;
    else bedrooms = 1;
  }
  const UNSUPPORTED = {
    pool: /piscine|pool/, jacuzzi: /jacuzzi|\bspa\b|sauna|hammam/, terrace: /terrasse|balcon|jardin|patio|terrace|balcony|garden/,
    'home cinema': /home cinema|salle de cinema|cinema room/, gym: /salle de sport|fitness|musculation|\bgym\b/,
    garage: type === 'garage' ? /$^/ : /\bgarage\b/, lift: /ascenseur|elevator|\blift\b/, fireplace: /cheminee|fireplace/
  };
  return {
    kitchen: has(/cuisine|kitchen/),
    island: has(/\bilot|kitchen island/),
    dining: has(/salle a manger|dining|table a manger|coin repas|table de repas|dinner table/),
    living: has(/salon|living|sejour|canape|lounge|sofa|couch/),
    bedrooms,
    bathroom: has(/salle de bains?|salle d'eau|\bsdb\b|douche|baignoire|bathroom|toilettes|\bwc\b|shower|toilet/),
    italian: has(/italienne|walk-?in/),
    bathtub: has(/baignoire|bathtub/),
    office: type !== 'bureau' && type !== 'office' && has(/coin bureau|\bbureau\b|office|espace de travail|\bdesk\b|study/),
    mezzanine: has(/mezzanine|\betage\b|niveau superieur|second niveau|deuxieme niveau|duplex|\bloft\b|upper (floor|level)|upstairs/),
    rail: has(/rambarde|garde-corps|garde corps|railing|balustrade/),
    beams: has(/poutre|\bbeams?\b/),
    windows: has(/baies? vitree|fenetre|verriere|vitre|window|glazing/),
    high: has(/plafonds? hauts?|double hauteur|hauteur sous plafond|cathedrale|high ceilings?|double height|cathedral/),
    tv: has(/\btv\b|tele|television|ecran plat|flat screen/),
    concrete: has(/beton|concrete/),
    marble: has(/marbre|marble/),
    unsupported: Object.entries(UNSUPPORTED).filter(([, re]) => re.test(t)).map(([k]) => k)
  };
}

const isHome = (f) => !!(f.kitchen || f.bedrooms || f.bathroom || f.living || f.dining || f.mezzanine);

/** Plan complet (ou null si la demande ne décrit pas d'habitation : garage, labo… gardent la boîte simple). */
function plan(f, o) {
  if (!isHome(f)) return null;
  let W = Number(o.W); let D = Number(o.D); let H = Number(o.H) || 3.2;
  const notes = [];
  const mezz = !!f.mezzanine;
  const upperBed = mezz && f.bedrooms >= 2 ? 1 : 0;
  const upperOffice = mezz && f.office;
  const groundBeds = Math.max(0, f.bedrooms - upperBed);
  const rooms = [];
  if (f.bathroom) rooms.push('sdb');
  for (let i = 0; i < groundBeds; i++) rooms.push('chambre');

  if (mezz && H < 6.6) { notes.push(`height raised from ${H} to 6.6 m (mezzanine)`); H = 6.6; }
  else if (!mezz && f.high && H < 4.2) { notes.push(`height raised from ${H} to 4.2 m (high ceilings)`); H = 4.2; }
  const deckZ = mezz ? clamp(Math.round(H * 0.5 * 10) / 10, 3.0, 3.6) : 0;
  const SLAB = 0.25;
  const steps = mezz ? Math.ceil(deckZ / 0.18) : 0;
  const RUN = 0.28;
  const L = r2(steps * RUN);

  const needCol = rooms.length > 0 || mezz;
  const minD = Math.max(8, rooms.reduce((s, r) => s + (r === 'sdb' ? 3.6 : 4.0), 0));
  if (D < minD) { notes.push(`depth raised from ${D} to ${minD} m (requested rooms)`); D = minD; }
  const colW = needCol ? r2(clamp(W * 0.38, 4.2, 6)) : 0;
  const minOpen = Math.max(f.kitchen && (f.dining || f.living) ? 8 : 5.5, mezz ? L + 3 : 0);
  if (W - colW < minOpen) { const w2 = Math.ceil((colW + minOpen) * 10) / 10; notes.push(`width raised from ${W} to ${w2} m (rooms + stairs)`); W = w2; }

  const X0 = -W / 2; const X1 = W / 2; const Y0 = -D / 2; const Y1 = D / 2;
  const CX = needCol ? r2(X1 - colW) : X1;
  const groundTop = mezz ? r2(deckZ - SLAB) : H;
  let doorX = Number.isFinite(Number(o.doorX)) ? Number(o.doorX) : X0 + 1.5;
  const doorMax = (mezz ? CX - L : CX) - 1.0;
  if (doorX > doorMax || doorX < X0 + 0.9) doorX = X0 + 1.5;
  doorX = r2(doorX);

  const partitions = []; const windows = []; const decks = []; const stairs = []; const rails = [];
  const items = []; const props = []; const lights = []; const content = {};
  const occ = [];
  const add = (label, what) => { (content[label] = content[label] || []).push(what); };
  const hit = (a, b, m = 0) => a.x0 < b.x1 + m && a.x1 > b.x0 - m && a.y0 < b.y1 + m && a.y1 > b.y0 - m;
  const inside = (r, z) => r.x0 >= z.x0 - 1e-6 && r.x1 <= z.x1 + 1e-6 && r.y0 >= z.y0 - 1e-6 && r.y1 <= z.y1 + 1e-6;
  const free = (r, zone, level = 0) => inside(r, zone) && !occ.some((q) => q.level === level && hit(r, q, 0.03));
  const reserve = (r, level = 0) => occ.push({ ...r, level });
  const R = (x0, y0, x1, y1) => ({ x0: r2(Math.min(x0, x1)), y0: r2(Math.min(y0, y1)), x1: r2(Math.max(x0, x1)), y1: r2(Math.max(y0, y1)) });
  const item = (kind, r, extra = {}) => { items.push({ kind, ...r, z: 0, ...extra }); return r; };
  /** pose un prop natif : centre (x, y), surface z, regard face ('n','s','e','w') */
  const prop = (k, x, y, z, face) => { props.push({ m: P[k].m, x: r2(x), y: r2(y), z: r2(z), h: FACE[face] ?? 0 }); };
  /** empreinte au sol d'un prop selon son orientation */
  const foot = (k, face) => (face === 'e' || face === 'w' ? [P[k].d, P[k].w] : [P[k].w, P[k].d]);
  /** place un prop contre un mur / au plus près d'un point, sans chevauchement ; renvoie son rectangle */
  const placeProp = (k, face, px, py, zone, { z = 0, level = 0, clr = 0.35 } = {}) => {
    const [w, h] = foot(k, face);
    let best = null;
    for (let x = zone.x0 + w / 2; x <= zone.x1 - w / 2 + 1e-6; x += 0.1) {
      for (let y = zone.y0 + h / 2; y <= zone.y1 - h / 2 + 1e-6; y += 0.1) {
        const r = R(x - w / 2, y - h / 2, x + w / 2, y + h / 2);
        if (!free(r, zone, level)) continue;
        const d = Math.hypot(x - px, y - py);
        if (!best || d < best.d) best = { d, r, x, y };
      }
    }
    if (!best || best.d > 3.5) return null;
    reserve(R(best.r.x0 - clr, best.r.y0 - clr, best.r.x1 + clr, best.r.y1 + clr), level);
    prop(k, best.x, best.y, z, face);
    return best.r;
  };

  const DOOR_W = 1.1;     // ouverture des portes intérieures (vraies portes GTA de 0,85 à 1,05 m)
  const spots = [];       // spots encastrés (décor lumineux, sans lumière de jeu)
  const open = { x0: X0 + 0.02, y0: Y0 + 0.02, x1: CX - 0.1, y1: Y1 - 0.02 };
  reserve(R(doorX - 0.9, Y0, doorX + 0.9, Y0 + 1.9));      // arrivée du TP / porte d'entrée

  // --------------------------------------------------------------- colonne privée (rez) : SDB au sud, chambres au nord
  const roomRects = [];
  if (rooms.length) {
    const sdbD = f.bathroom ? r2(clamp(D * 0.36, 3.6, 4.4)) : 0;
    const bedD = groundBeds ? (D - sdbD) / groundBeds : 0;
    let y = Y0;
    rooms.forEach((k, i) => {
      const y1 = i === rooms.length - 1 ? Y1 : r2(y + (k === 'sdb' ? sdbD : bedD));
      roomRects.push({ kind: k, x0: CX, y0: y, x1: X1, y1 });
      y = y1;
    });
    const doors = roomRects.map((rm) => {
      let at = (rm.y0 + rm.y1) / 2;
      if (mezz) at = Math.max(at, Y0 + 2.3);   // l'escalier longe le mur sud côté séjour
      at = r2(clamp(at, rm.y0 + 0.8, rm.y1 - 0.8));
      reserve(R(CX - 1.2, at - 0.75, CX, at + 0.75));
      reserve(R(CX, at - 0.75, CX + 1.25, at + 0.75));     // débattement de la porte côté pièce
      return { at, width: DOOR_W };
    });
    partitions.push({ axis: 'y', pos: CX, from: Y0, to: Y1, z0: 0, z1: groundTop, doors });
    roomRects.slice(0, -1).forEach((rm) => partitions.push({ axis: 'x', pos: rm.y1, from: CX, to: X1, z0: 0, z1: groundTop, doors: [] }));
  }

  // --------------------------------------------------------------- mezzanine : dalle, escalier, garde-corps, pièces du haut
  let upperRooms = [];
  if (mezz) {
    decks.push({ x0: CX, y0: Y0, x1: X1, y1: Y1, z: deckZ, t: SLAB });
    const st = R(CX - L, Y0 + 0.05, CX, Y0 + 1.2);
    stairs.push({ ...st, z: deckZ, steps, dir: '+x', rail: 'n' });
    reserve(R(st.x0 - 1.0, st.y0, st.x1, st.y1 + 0.8));
    rails.push({ x0: CX, y0: r2(Y0 + 1.3), x1: CX, y1: Y1, z: deckZ });
    add('mezzanine', `slab at ${deckZ} m (${colW} x ${D} m)`);
    add('mezzanine', `floating-tread staircase (${steps} steps) with glass railing`);
    add('mezzanine', f.rail ? 'glass and steel railing' : 'glass railing');
    reserve(R(CX, Y0, CX + 1.4, Y0 + 1.8), 1);
    if (upperBed && upperOffice) {
      const ym = r2(Y0 + D * 0.45);
      partitions.push({ axis: 'x', pos: ym, from: CX, to: X1, z0: deckZ, z1: H, doors: [{ at: r2(CX + 1.0), width: DOOR_W }] });
      reserve(R(CX, ym - 1.25, CX + 1.8, ym + 1.25), 1);
      upperRooms = [{ kind: 'bureau', x0: CX, y0: Y0, x1: X1, y1: ym }, { kind: 'chambre', x0: CX, y0: ym, x1: X1, y1: Y1 }];
    } else if (upperBed) upperRooms = [{ kind: 'chambre', x0: CX, y0: Y0, x1: X1, y1: Y1 }];
    else if (upperOffice) upperRooms = [{ kind: 'bureau', x0: CX, y0: Y0, x1: X1, y1: Y1 }];
    else upperRooms = [{ kind: 'salon', x0: CX, y0: Y0, x1: X1, y1: Y1 }];
  }

  // --------------------------------------------------------------- séjour ouvert : cuisine (NO), salon (SO), salle à manger
  const openW = CX - X0;
  if (f.kitchen) {
    const len = r2(clamp(D * 0.4, 2.6, 4.4));
    const ctr = item('counter', R(X0, Y1 - 1.05 - len, X0 + 0.65, Y1 - 1.05), { back: 'w', uppers: true });
    reserve(R(X0, ctr.y0 - 0.1, X0 + 1.7, Y1));
    prop('fridge', X0 + 0.42, Y1 - 0.55, 0, 'e');
    prop('coffeeMac', X0 + 0.3, ctr.y0 + 0.35, 0.9, 'e');
    add('kitchen', 'marble worktop (sink, hob, wall units, hood)');
    add('kitchen', 'American-style fridge (props)');
    if (f.island || openW >= 7) {
      const il = Math.min(3.0, r2(openW * 0.3));
      const cyI = (ctr.y0 + ctr.y1) / 2;
      const isl = R(X0 + 1.85, cyI - 0.55, X0 + 1.85 + il, cyI + 0.55);
      if (free(isl, open)) {
        reserve(R(isl.x0 - 0.2, isl.y0 - 1.0, isl.x1 + 0.9, isl.y1 + 0.2));
        item('island', isl, {});
        [-1, 0, 1].forEach((k) => items.push({ kind: 'pendant', x: r2((isl.x0 + isl.x1) / 2 + k * il / 3), y: r2(cyI), z: 2.25 }));
        const n = Math.max(2, Math.floor(il / 0.7));
        for (let k = 0; k < n; k++) prop('stool', isl.x0 + (k + 0.5) * il / n, isl.y0 - 0.4, 0, 'n');
        prop('fruit', (isl.x0 + isl.x1) / 2, cyI, 0.95, 's');
        add('kitchen', `central island ${f.marble ? 'in marble' : 'with marble top'} (${il} m), ${n} stools, 3 pendants`);
      } else add('kitchen', 'island: not enough room');
    }
  }
  const upperLounge = upperRooms.some((u) => u.kind === 'salon');
  if (f.living || f.tv || !upperLounge) {
    // salon tourné vers le mur ouest (TV), au sud-ouest
    let cy = null; let grp = null;
    for (let c = Y0 + 3.8; c <= Y1 - 1.9; c += 0.1) {
      const g = R(X0 + 0.02, c - 1.9, X0 + 4.9, c + 1.9);
      if (free(g, open)) { cy = c; grp = g; break; }
    }
    if (grp) {
      reserve(grp);
      // mur d'accent : habillage bois à lames derrière la TV
      item('cladding', R(X0, cy - 2.0, X0 + 0.05, cy + 2.0), { z: 0, h: Math.min(H - 0.4, mezz ? 4.2 : H - 0.2) });
      prop('sideboard', X0 + 0.3, cy, 0, 'e');
      prop('tv', X0 + 0.12, cy, 1.05, 'e');
      for (const dy of [-0.75, 0.75]) prop('candles', X0 + 0.3, cy + dy, 0.62, 'e');
      prop('coffee', X0 + 2.5, cy, 0, 'e');
      prop('candles', X0 + 2.5, cy, 0.42, 's');
      prop('sofa', X0 + 4.2, cy, 0, 'w');
      prop('armchair', X0 + 2.4, cy - 1.45, 0, 'n');
      prop('armchair', X0 + 2.4, cy + 1.45, 0, 's');
      prop('sideTable', X0 + 4.25, cy - 1.45, 0, 'w');
      prop('tableLamp', X0 + 4.25, cy - 1.45, 0.55, 'w');
      prop('floorLamp', X0 + 4.35, cy + 1.55, 0, 'w');
      prop('plant', X0 + 0.4, cy - 1.65, 0, 'e');
      item('rug', R(X0 + 1.1, cy - 1.75, X0 + 4.8, cy + 1.75));
      add('living room', 'sofa, 2 armchairs, coffee table, side table + lamp, floor lamp, large rug (props)');
      add('living room', 'wood-slat accent wall, TV unit + flat screen (props)');
    } else {
      const s = placeProp('sofa', 'n', X0 + openW / 2, Y0 + 3, open, { clr: 0.9 });
      if (s) add('living room', 'sofa (props)');
    }
  }
  if (f.dining || f.kitchen) {
    const [tw, th] = foot('table', 's');
    let tb = null;
    const want = [X0 + openW * 0.58, (Y0 + Y1) / 2 + 0.4];
    let best = null;
    for (let x = open.x0 + tw / 2 + 1.1; x <= open.x1 - tw / 2 - 1.1; x += 0.1) {
      for (let y = open.y0 + th / 2 + 1.1; y <= open.y1 - th / 2 - 1.1; y += 0.1) {
        const r = R(x - tw / 2 - 1.05, y - th / 2 - 1.05, x + tw / 2 + 1.05, y + th / 2 + 1.05);
        if (!free(r, open)) continue;
        const d = Math.hypot(x - want[0], y - want[1]);
        if (!best || d < best.d) best = { d, x, y, r };
      }
    }
    if (best) {
      reserve(best.r);
      tb = best;
      prop('table', tb.x, tb.y, 0, 's');
      // chaises ÉCARTÉES de la table (table ovale native ≈ 2,4 x 1,2 m) : jamais dans le plateau
      for (const dx of [-0.65, 0.65]) { prop('chair', tb.x + dx, tb.y - 1.0, 0, 'n'); prop('chair', tb.x + dx, tb.y + 1.0, 0, 's'); }
      prop('chair', tb.x - 1.6, tb.y, 0, 'e'); prop('chair', tb.x + 1.6, tb.y, 0, 'w');
      prop('flowers', tb.x, tb.y, 0.76, 's');
      item('rug', R(tb.x - 2.0, tb.y - 1.5, tb.x + 2.0, tb.y + 1.5), { tone: 'clair' });
      items.push({ kind: 'pendant', x: r2(tb.x), y: r2(tb.y), z: 2.15, big: true });
      add('dining room', 'table + 6 designer chairs (props), rug, large chandelier');
    } else add('dining room', 'table: not enough room');
  }
  if (f.office && !upperOffice) {
    const d = placeProp('desk', 'n', X0 + openW * 0.7, Y0 + 0.5, open, { clr: 0.2 });
    if (d) { prop('officeChair', (d.x0 + d.x1) / 2, d.y1 + 0.5, 0, 's'); prop('laptop', (d.x0 + d.x1) / 2, (d.y0 + d.y1) / 2, 0.76, 'n'); add('office', 'desk, chair, computer (props)'); }
  }
  // plantes aux angles libres du séjour
  for (const [x, y] of [[X0 + 0.4, Y0 + 0.4], [CX - 0.5, Y1 - 0.5], [X0 + 0.4, (Y0 + Y1) / 2 - 0.4], [CX - 0.5, Y0 + 2.2]]) placeProp('plant', 's', x, y, open, { clr: 0.1 });

  // GALERIE DE CADRES sur la cloison sous la mezzanine (côté séjour), entre les portes
  if (rooms.length) {
    const doorsAt = partitions[0].doors.map((d) => [d.at - DOOR_W / 2 - 0.5, d.at + DOOR_W / 2 + 0.5]);
    // cadres MOYENS uniquement (≈ 1 m), espacés de 2,4 m : jamais de chevauchement (les grands modèles font ≈ 1,6 m)
    const ART = [['apa_mp_h_acc_artwallm_02', 'apa_mp_h_acc_artwallm_03'], ['apa_mp_h_acc_artwallm_03', 'apa_mp_h_acc_artwallm_04'], ['apa_mp_h_acc_artwallm_04', 'apa_mp_h_acc_artwallm_02']];
    let k = 0; let last = -1e9;
    for (let y = Y0 + (mezz ? 2.6 : 1.2); y <= Y1 - 0.9; y += 0.1) {
      if (y - last < 2.4 || doorsAt.some(([a, b]) => y > a - 0.2 && y < b + 0.2)) continue;
      last = y;
      props.push({ m: ART[k++ % ART.length], x: r2(CX - 0.105), y: r2(y), z: 1.45, h: FACE.w });
    }
    if (k) add('decor', `gallery of ${k} frames under the mezzanine`);
  }
  // ÉTAGÈRES MURALES garnies (livres, vases, bougies) sur le mur sud libre du séjour
  {
    const sx0 = doorX + 1.3; const sx1 = (mezz ? CX - L : CX) - 0.8;
    if (sx1 - sx0 >= 1.6) {
      const len = Math.min(3.2, sx1 - sx0); const cx = (sx0 + sx1) / 2;
      const DECO = [['vw_prop_book_stack_01a', 'vw_prop_book_stack_02a'], P.flowers.m, ['apa_mp_h_acc_vase_05', 'apa_mp_h_acc_vase_06'], ['vw_prop_book_stack_03b', 'vw_prop_book_stack_02c'], P.candles.m, ['apa_mp_h_acc_vase_06', 'apa_mp_h_acc_vase_05']];
      let n = 0;
      for (const zs of [1.25, 1.75, 2.25]) {
        item('shelf', R(cx - len / 2, Y0 + 0.02, cx + len / 2, Y0 + 0.3), { z: zs });
        for (let i = 0; i < 3; i++) props.push({ m: DECO[(n++) % DECO.length], x: r2(cx - len / 2 + (i + 0.5) * len / 3 + ((zs * 10) % 3 - 1) * 0.15), y: r2(Y0 + 0.17), z: r2(zs + 0.04), h: FACE.n });
      }
      reserve(R(cx - len / 2, Y0, cx + len / 2, Y0 + 0.35));
      add('decor', `filled wall shelves (${n} decor items)`);
    }
  }

  // --------------------------------------------------------------- pièces privées
  const furnishRoom = (rm, level, z) => {
    const zone = { x0: rm.x0 + 0.12, y0: rm.y0 + 0.1, x1: rm.x1 - 0.03, y1: rm.y1 - 0.1 };
    const cxr = (rm.x0 + rm.x1) / 2;
    const KL = { sdb: 'bathroom', chambre: 'bedroom', bureau: 'office' }; const label = level ? `${KL[rm.kind] || rm.kind} (mezzanine)` : (KL[rm.kind] || rm.kind);
    if (rm.kind === 'sdb') {
      const sh = R(rm.x1 - 1.9, rm.y0 + 0.03, rm.x1 - 0.03, rm.y0 + 1.6);
      reserve(sh, level);
      item('shower', sh, { z, glass: ['n'] });
      add('bathroom', f.italian ? 'walk-in shower (ultra-flat tray, glass screen, shower head)' : 'shower (glass screen)');
      if (f.bathtub) {
        const bt = R(rm.x1 - 1.8, rm.y1 - 0.95, rm.x1 - 0.05, rm.y1 - 0.12);
        if (free(bt, zone, level)) { reserve(R(bt.x0, bt.y0 - 0.5, bt.x1, bt.y1), level); item('bathtub', bt, { z }); add('bathroom', 'bathtub'); }
      }
      if (placeProp('sink', 'e', rm.x0 + 0.4, rm.y1 - 0.9, zone, { z, level, clr: 0.4 })) add('bathroom', 'double basin (props)');
      if (placeProp('toilet', 'n', rm.x0 + 1.6, rm.y0 + 0.4, zone, { z, level, clr: 0.3 })) add('bathroom', 'wall-hung toilet (props)');
      placeProp('towel', 'w', rm.x1 - 0.1, (rm.y0 + rm.y1) / 2, zone, { z: z + 0.9, level, clr: 0.05 });
      placeProp('plant', 's', rm.x1 - 0.4, rm.y1 - 0.4, zone, { z, level, clr: 0.05 });
    } else if (rm.kind === 'chambre') {
      // tête de lit contre le mur est (extérieur), lit centré dans la pièce
      const [bw] = foot('bed', 'w');
      const by = clamp((rm.y0 + rm.y1) / 2, rm.y0 + 1.6, rm.y1 - 1.6);
      const bed = R(rm.x1 - bw - 0.05, by - P.bed.w / 2, rm.x1 - 0.05, by + P.bed.w / 2);
      if (free(bed, zone, level)) {
        reserve(R(bed.x0 - 0.7, bed.y0, bed.x1, bed.y1), level);
        prop('bed', (bed.x0 + bed.x1) / 2, by, z, 'w');
        for (const sy of [bed.y0 - 0.35, bed.y1 + 0.35]) {
          const st = R(rm.x1 - 0.55, sy - 0.3, rm.x1 - 0.05, sy + 0.3);
          if (free(st, zone, level)) { reserve(st, level); prop('sideTable', rm.x1 - 0.3, sy, z, 'w'); prop('tableLamp', rm.x1 - 0.3, sy, z + 0.55, 'w'); }
        }
        add(label, 'double bed, bedside tables and lamps (props)');
      }
      if (placeProp('wardrobe', 's', rm.x0 + 1.9, rm.y1 - 0.4, zone, { z, level, clr: 0.5 }) || placeProp('dresser', 'n', rm.x0 + 1.9, rm.y0 + 0.35, zone, { z, level, clr: 0.5 })) add(label, 'wardrobe (props)');
      placeProp('armchair', 'e', rm.x0 + 0.9, rm.y0 + 0.7, zone, { z, level, clr: 0.3 });
      placeProp('plant', 's', rm.x0 + 0.5, rm.y1 - 0.5, zone, { z, level, clr: 0.05 });
      if (!level) prop('art', rm.x1 - 0.04, by, z + 1.5, 'w');
    } else if (rm.kind === 'bureau') {
      const d = placeProp('desk', 'w', rm.x1 - 0.5, (rm.y0 + rm.y1) / 2, zone, { z, level, clr: 0.2 });
      if (d) {
        prop('officeChair', d.x0 - 0.5, (d.y0 + d.y1) / 2, z, 'e');
        prop('laptop', (d.x0 + d.x1) / 2, (d.y0 + d.y1) / 2, z + 0.76, 'w');
        reserve(R(d.x0 - 1.0, d.y0, d.x0, d.y1), level);
        add(label, 'desk, executive chair, computer (props)');
      }
      if (placeProp('bookcase', 'n', cxr + 0.8, rm.y0 + 0.4, zone, { z, level, clr: 0.4 })) add(label, 'bookcase (props)');
      placeProp('plant', 's', rm.x1 - 0.4, rm.y0 + 0.4, zone, { z, level, clr: 0.05 });
    } else if (rm.kind === 'salon') {
      if (placeProp('sofa', 's', cxr + 0.4, rm.y1 - 0.7, zone, { z, level, clr: 0.6 })) add('mezzanine', 'lounge corner (props)');
      placeProp('coffee', 'n', cxr + 0.4, rm.y1 - 2.0, zone, { z, level, clr: 0.3 });
    }
  };
  roomRects.forEach((rm) => furnishRoom(rm, 0, 0));
  upperRooms.forEach((rm) => furnishRoom(rm, 1, deckZ));

  // --------------------------------------------------------------- fenêtres / baies
  const bigWin = f.windows || mezz || f.high;
  const winTop = mezz ? H - 0.9 : H - 0.45;
  if (bigWin) {
    const a0 = X0 + (f.kitchen ? 1.3 : 0.8); const a1 = CX - 0.5;
    if (a1 - a0 > 1.2) { windows.push({ wall: 'n', a0: r2(a0), a1: r2(a1), z0: 0.45, z1: r2(winTop) }); add('picture windows', `large picture window to the north (${r2(a1 - a0)} x ${r2(winTop - 0.45)} m)`); }
  }
  roomRects.forEach((rm) => {
    if (rm.kind === 'chambre' && rm === roomRects[roomRects.length - 1]) {
      windows.push({ wall: 'n', a0: r2(rm.x0 + 0.7), a1: r2(rm.x1 - 0.7), z0: 0.9, z1: r2(Math.min(groundTop - 0.3, 2.5)) });
      add('picture windows', 'bedroom window (north)');
    }
    if (rm.kind === 'sdb') windows.push({ wall: 's', a0: r2(rm.x0 + 0.6), a1: r2(rm.x1 - 2.1), z0: 1.7, z1: r2(Math.min(groundTop - 0.3, 2.4)) });
  });
  upperRooms.forEach((rm) => {
    if (rm.y1 - rm.y0 > 2.4) {
      windows.push({ wall: 'e', a0: r2(rm.y0 + 0.7), a1: r2(rm.y1 - 0.7), z0: r2(deckZ + 1.4), z1: r2(H - 0.6) });
      add('picture windows', `window ${({ sdb: 'bathroom', chambre: 'bedroom', bureau: 'office' })[rm.kind] || rm.kind} (mezzanine, east)`);
    }
  });

  // --------------------------------------------------------------- lumières
  const nx = Math.max(1, Math.round(openW / 4.5)); const ny = Math.max(1, Math.round(D / 4.5));
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) lights.push({ x: r2(X0 + (i + 0.5) * openW / nx), y: r2(Y0 + (j + 0.5) * D / ny), z: H });
  roomRects.forEach((rm) => lights.push({ x: r2((rm.x0 + rm.x1) / 2 - 0.3), y: r2((rm.y0 + rm.y1) / 2), z: groundTop }));
  upperRooms.forEach((rm) => lights.push({ x: r2((rm.x0 + rm.x1) / 2), y: r2((rm.y0 + rm.y1) / 2), z: H }));

  // spots encastrés : plafond haut du séjour, dessous de mezzanine (tous les ~1,8 m), pièces
  const grid = (x0, y0, x1, y1, z, step) => {
    const nx2 = Math.max(1, Math.round((x1 - x0) / step)); const ny2 = Math.max(1, Math.round((y1 - y0) / step));
    for (let i = 0; i < nx2; i++) for (let j = 0; j < ny2; j++) spots.push({ x: r2(x0 + (i + 0.5) * (x1 - x0) / nx2), y: r2(y0 + (j + 0.5) * (y1 - y0) / ny2), z: r2(z) });
  };
  grid(X0, Y0, CX, Y1, H, 2.6);
  if (needCol) grid(CX, Y0, X1, Y1, groundTop, 1.8);
  upperRooms.forEach((rm) => grid(rm.x0, rm.y0, rm.x1, rm.y1, H, 2.2));
  add('lighting', `${spots.length} recessed spots, pendants above the island and the table`);

  // VRAIES PORTES GTA (battantes, gérées par zox_shells : on les pousse) dans chaque ouverture de cloison
  // format zox_shells : { x charnière, y charnière, z sol, heading (le battant part dans cette direction) }
  const doors = [];
  for (const p of partitions) {
    for (const d of p.doors || []) {
      const a0 = d.at - d.width / 2 + 0.03;
      doors.push(p.axis === 'y' ? { x: r2(p.pos), y: r2(a0), z: r2(p.z0 || 0), h: 90 } : { x: r2(a0), y: r2(p.pos), z: r2(p.z0 || 0), h: 0 });
    }
  }
  if (doors.length) add('doors', `${doors.length} real swinging GTA doors`);

  if (f.beams) add('ceiling', 'exposed wooden beams');
  if (f.concrete) add('floors', 'polished concrete');

  return {
    W: r2(W), D: r2(D), H: r2(H), doorX, notes, content, props, doors,
    geom: { partitions, windows, decks, stairs, rails, items, lights, spots, beams: !!f.beams, floor: f.concrete ? 'beton' : null }
  };
}

/** Vraies portes GTA d'intérieur (zox_shells prend la 1re présente de 0,85 à 1,2 m de large). */
const DOOR_MODELS = ['v_ilev_mm_door', 'v_ilev_fh_door01', 'v_ilev_ph_gendoor004', 'v_ilev_ph_gendoor002', 'v_ilev_fh_frntdoor', 'zox_shell_door'];
function doorsLua(doors) {
  return doors.map((d) => `        { ${d.x.toFixed(3)}, ${d.y.toFixed(3)}, ${d.z.toFixed(3)}, ${d.h.toFixed(1)}, 1 },`).join('\n');
}

/** Bloc Lua props = { … } pour Config.Shells (modèles de secours en liste). */
function propsLua(props) {
  return props.map((p) => `        { { ${p.m.map((m) => `'${m}'`).join(', ')} }, ${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}, ${p.h.toFixed(1)} },`).join('\n');
}

/** Compte rendu : demandé → construit, et ce qui manque (le modèle doit le dire, pas l'inventer). */
function report(f, p) {
  const c = p ? p.content : {};
  const need = [];
  const chk = (want, label, ok) => { if (want) need.push(`${ok ? '✓' : '✗'} ${label}`); };
  const txt = JSON.stringify(c);
  chk(f.kitchen, 'kitchen', !!c.kitchen);
  chk(f.island, 'central island', /central island/.test(txt));
  chk(f.dining, 'dining room', /table \+ 6/.test(txt));
  chk(f.living, 'living room', !!c['living room'] || /lounge corner/.test(txt));
  chk(f.bedrooms > 0, `${f.bedrooms} bedroom(s)`, (txt.match(/double bed/g) || []).length >= f.bedrooms);
  chk(f.bathroom, 'bathroom', !!c.bathroom);
  chk(f.italian, 'walk-in shower', /walk-in shower/.test(txt));
  chk(f.bathtub, 'bathtub', /bathtub/.test(txt));
  chk(f.office, 'office', /desk, (executive )?chair/.test(txt));
  chk(f.mezzanine, 'mezzanine + stairs', /staircase/.test(txt));
  chk(f.rail, 'glass and steel railing', /railing/.test(txt));
  chk(f.beams, 'exposed beams', /beams/.test(txt));
  chk(f.windows, 'picture windows', !!c['picture windows']);
  chk(f.high, 'high ceilings', p && p.H >= 4.2);
  chk(f.concrete, 'polished concrete floor', /concrete/.test(txt));
  const missing = need.filter((l) => l.startsWith('✗')).map((l) => l.slice(2));
  return {
    lines: Object.entries(c).map(([k, v]) => `- ${k} : ${[...new Set(v)].join(', ')}`),
    check: need, missing: [...missing, ...f.unsupported.map((u) => `${u} (not handled by the shell generator)`)]
  };
}

module.exports = { detect, plan, report, propsLua, doorsLua, DOOR_MODELS, isHome, PROPS: P };
