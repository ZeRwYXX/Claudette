# ZOX DevStudio - SHELL : interieur sur mesure (garage, maison, appartement, labo, bureau...) -> .ydr + .ytyp + _col.ybn
# blender -b --python shell_build.py -- config.json
#   config : { name, out, tex, type, W, D, H, door: {x}, partitions: [{axis, pos, from, to, z0, z1, doors: [{at, width}]}],
#              world: [x, y, z], colors: {floor, wall, ...}, textures: {...},
#              plan: { windows, decks, stairs, rails, items, lights, beams, floor }   (plan auto : shellplan.js),
#              preview: chemin du PNG de controle (optionnel) }
#   Repere : origine = centre du sol ; porte d'entree sur le mur SUD (y = -D/2) ; +Y = fond (nord), +X = est.
#   Ce script ne construit QUE la structure et les elements fixes (cuisine, ilot, douche, baignoire) :
#   le mobilier est en props GTA natifs poses par zox_shells (collisions natives).
import os, sys, math
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from zoxcommon import *  # noqa

cfg = config()
NAME, OUT, TEX = cfg['name'], cfg['out'], cfg['tex']
TYPE = cfg.get('type', 'appartement')
W, D, H = float(cfg.get('W', 12)), float(cfg.get('D', 10)), float(cfg.get('H', 3.2))
X0, X1, Y0, Y1 = -W / 2, W / 2, -D / 2, D / 2
DOOR_X = float((cfg.get('door') or {}).get('x', 0.0))
DOOR_X = max(X0 + 0.8, min(X1 - 0.8, DOOR_X))
WORLD = Vector(cfg.get('world') or (0, 0, -60))
CENTER = Vector((0, 0, H / 2))
PLAN = cfg.get('plan') or {}
os.makedirs(OUT, exist_ok=True)
os.makedirs(TEX, exist_ok=True)
clear()
scene = bpy.context.scene

# --------------------------------------------------------------------------- themes (textures procedurales)
THEMES = {
    'garage':      dict(floor=('#7c7c7a', '#5c5c5a', 4), wall=('#cfcfca', '#b9b9b3', 0), base=('#2e2f33', '#25262a', 0), accent=('#e0b020', '#c99a12', 0), ceiling=('#8c8c8a', '#7a7a78', 0)),
    'maison':      dict(floor=('#8f5d38', '#6b4426', 8), wall=('#f0eee9', '#e6e3dc', 0), base=('#2b2b2d', '#222224', 0), accent=('#3a3a3d', '#2e2e31', 0), ceiling=('#f7f6f2', '#efede8', 0)),
    'appartement': dict(floor=('#bc9b7a', '#a07f60', 8), wall=('#f1efea', '#e6e3dc', 0), base=('#ffffff', '#efefef', 0), accent=('#8d8d8d', '#7a7a7a', 0), ceiling=('#fafafa', '#f0f0f0', 0)),
    'labo':        dict(floor=('#e7eaed', '#d1d6da', 8), wall=('#f3f6f8', '#e5eaee', 0), base=('#9aa4ad', '#88939c', 0), accent=('#28b8d8', '#1d9fbd', 0), ceiling=('#eaeef1', '#dde3e7', 0)),
    'bureau':      dict(floor=('#4b5662', '#3c4651', 0), wall=('#edebe7', '#e1ded8', 0), base=('#3a3d42', '#2f3236', 0), accent=('#d97757', '#c4643f', 0), ceiling=('#f1f1f1', '#e6e6e6', 0)),
    'entrepot':    dict(floor=('#6f6f6b', '#575753', 2), wall=('#a7a9ab', '#8f9193', 0), base=('#3d3f42', '#323437', 0), accent=('#e86a1c', '#c9560f', 0), ceiling=('#77797b', '#66686a', 0)),
}
theme = dict(THEMES.get(TYPE, THEMES['appartement']))
if PLAN.get('floor') == 'beton':
    theme['floor'] = ('#a4a39f', '#8b8a86', 0)
for k, v in (cfg.get('colors') or {}).items():
    if k in theme and isinstance(v, str) and v.startswith('#'):
        theme[k] = (v, v, theme[k][2])

MATS = {}
for key, (c0, c1, tiles) in theme.items():
    dds = theme_texture(TEX, '%s_%s' % (NAME, key), c0, c1, scale=28, size=256, tiles=tiles, seed=len(key))
    MATS[key] = sollumz_material('%s_%s' % (NAME, key), dds)
# textures fournies (generees par l'IA : generate_texture, ou photos) : remplacent les textures procedurales
for key, png in (cfg.get('textures') or {}).items():
    if key in ('floor', 'wall', 'base', 'accent', 'ceiling', 'door', 'metal', 'marble', 'wood') and isinstance(png, str) and os.path.isfile(png):
        try:
            img = bpy.data.images.load(png, check_existing=False)
            dds = image_to_dds(TEX, '%s_%s' % (NAME, key), img, 1024)
            MATS[key] = sollumz_material('%s_%s' % (NAME, key), dds)
            print('TEXTURE %s <- %s' % (key, os.path.basename(png)), flush=True)
        except Exception as e:  # texture illisible : on garde la procedurale
            print('ATTENTION texture %s ignoree : %s' % (key, e), flush=True)
MATS['metal'] = MATS.get('metal') or sollumz_material(NAME + '_metal', theme_texture(TEX, NAME + '_metal', '#5a5f66', '#474b51', size=64))
MATS['door'] = MATS.get('door') or sollumz_material(NAME + '_door', theme_texture(TEX, NAME + '_door', '#6b4a32' if TYPE in ('maison', 'appartement') else '#59606a', '#523825' if TYPE in ('maison', 'appartement') else '#4a5058', size=128))
MATS['led'] = sollumz_material(NAME + '_led', solid_texture(TEX, NAME + '_led', (1.0, 0.97, 0.9), 16), 'emissive.sps', 2.5)

# materiaux des elements fixes (crees seulement s'ils servent)
EXTRA = {
    'marble': lambda n: theme_texture(TEX, n, '#e4e2dd', '#bdbab3', scale=9, size=256, seed=7),
    'wood':   lambda n: theme_texture(TEX, n, '#7a5233', '#5a3a22', scale=40, size=256, seed=5),
    'black':  lambda n: theme_texture(TEX, n, '#2a2b2f', '#222327', scale=20, size=64, seed=2),
    'chrome': lambda n: theme_texture(TEX, n, '#c9cdd2', '#9aa0a8', scale=6, size=64, seed=4),
    'white':  lambda n: theme_texture(TEX, n, '#f2f1ee', '#e3e2de', scale=20, size=64, seed=6),
    'glass':  lambda n: theme_texture(TEX, n, '#cfdbe2', '#b7c7d1', scale=6, size=64, seed=8),
    'rug':    lambda n: theme_texture(TEX, n, '#8c867b', '#6f695f', scale=60, size=128, seed=9),
    'rug2':   lambda n: theme_texture(TEX, n, '#d8d0c2', '#c4baa8', scale=60, size=128, seed=10),
    'oak':    lambda n: theme_texture(TEX, n, '#b07a48', '#8e5e34', scale=40, size=256, seed=11),
    'brass':  lambda n: theme_texture(TEX, n, '#b8954f', '#8f7036', scale=6, size=64, seed=12),
    'shade':  lambda n: theme_texture(TEX, n, '#efe9de', '#e0d8ca', scale=30, size=64, seed=13),
    'slat':   lambda n: theme_texture(TEX, n, '#6b4a2e', '#4e341f', scale=40, size=256, seed=14),
}
EMISSIVE = {'sky': ((0.80, 0.88, 0.97), 1.6), 'water': ((0.62, 0.80, 0.90), 0.6), 'spot': ((1.0, 0.93, 0.80), 3.0)}


def mat(key):
    if key.startswith('skin_'):      # peau exterieure : meme materiau, objet a part (masque dans l'apercu)
        return mat(key[5:])
    if key not in MATS:
        n = '%s_%s' % (NAME, key)
        if key in EMISSIVE:
            rgb, mult = EMISSIVE[key]
            MATS[key] = sollumz_material(n, solid_texture(TEX, n, rgb, 16), 'emissive.sps', mult)
        else:
            MATS[key] = sollumz_material(n, EXTRA.get(key, EXTRA['white'])(n))
    return MATS[key]


# --------------------------------------------------------------------------- geometrie
parts = {}
COLS = []      # (centre, taille) des collisions, coordonnees locales


def bm_for(key):
    if key not in parts:
        parts[key] = bmesh.new()
        parts[key].loops.layers.uv.new('UVMap')
    return parts[key]


def quad(key, pts, uvs, facing=None):
    bm = bm_for(key)
    pts = [Vector(p) for p in pts]
    n = (pts[1] - pts[0]).cross(pts[2] - pts[0])
    want = Vector(facing) if facing is not None else (CENTER - sum(pts, Vector()) / 4)
    if n.dot(want) < 0:
        pts, uvs = pts[::-1], uvs[::-1]
    f = bm.faces.new([bm.verts.new(p) for p in pts])
    uv = bm.loops.layers.uv.active
    for loop, t in zip(f.loops, uvs):
        loop[uv].uv = t


def wall_strip(key, a, b, z0, z1, tile, facing=None, u0=0.0):
    L = (Vector(b) - Vector(a)).length
    pts = [(a[0], a[1], z0), (b[0], b[1], z0), (b[0], b[1], z1), (a[0], a[1], z1)]
    uvs = [(u0 / tile, z0 / tile), ((u0 + L) / tile, z0 / tile), ((u0 + L) / tile, z1 / tile), (u0 / tile, z1 / tile)]
    quad(key, pts, uvs, facing)


def box(key, c, s, tile=1.0, top=True, bottom=False):
    cx, cy, cz = c
    sx, sy, sz = s[0] / 2, s[1] / 2, s[2] / 2
    if s[0] < 1e-4 or s[1] < 1e-4 or s[2] < 1e-4:
        return
    v = lambda dx, dy, dz: (cx + dx * sx, cy + dy * sy, cz + dz * sz)
    faces = [
        ((0, 0, 1), [v(-1, -1, 1), v(1, -1, 1), v(1, 1, 1), v(-1, 1, 1)], s[0], s[1], top),
        ((0, 0, -1), [v(-1, -1, -1), v(1, -1, -1), v(1, 1, -1), v(-1, 1, -1)], s[0], s[1], bottom),
        ((0, -1, 0), [v(-1, -1, -1), v(1, -1, -1), v(1, -1, 1), v(-1, -1, 1)], s[0], s[2], True),
        ((0, 1, 0), [v(-1, 1, -1), v(1, 1, -1), v(1, 1, 1), v(-1, 1, 1)], s[0], s[2], True),
        ((-1, 0, 0), [v(-1, -1, -1), v(-1, 1, -1), v(-1, 1, 1), v(-1, -1, 1)], s[1], s[2], True),
        ((1, 0, 0), [v(1, -1, -1), v(1, 1, -1), v(1, 1, 1), v(1, -1, 1)], s[1], s[2], True),
    ]
    for n, pts, u, w, keep in faces:
        if keep:
            quad(key, pts, [(0, 0), (u / tile, 0), (u / tile, w / tile), (0, w / tile)], facing=n)


def rbox(key, r, z0, z1, tile=1.0, top=True, bottom=False, col=False):
    """pave a partir d'un rectangle (x0, y0, x1, y1) et d'une plage z"""
    x0, y0, x1, y1 = r
    c, s = ((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2), (x1 - x0, y1 - y0, z1 - z0)
    box(key, c, s, tile, top, bottom)
    if col:
        COLS.append((c, s))


def face_out(key, pts, center):
    """quad oriente vers l'exterieur d'un volume de centre 'center'"""
    c = sum((Vector(p) for p in pts), Vector()) / 4
    quad(key, pts, [(0, 0), (1, 0), (1, 1), (0, 1)], facing=tuple(c - Vector(center)))


def sloped_beam(key, x0, z0, x1, z1, yc, w, h):
    """poutre inclinee (limon d'escalier) le long de x, de (x0, z0) a (x1, z1), epaisseur verticale h, largeur w"""
    ya, yb = yc - w / 2, yc + w / 2
    P_ = lambda x, y, z: (x, y, z)
    c = ((x0 + x1) / 2, yc, (z0 + z1) / 2 - h / 2)
    tl0, tl1, bl0, bl1 = (x0, z0), (x1, z1), (x0, z0 - h), (x1, z1 - h)
    face_out(key, [P_(x0, ya, z0), P_(x1, ya, z1), P_(x1, yb, z1), P_(x0, yb, z0)], c)          # dessus
    face_out(key, [P_(x0, ya, z0 - h), P_(x1, ya, z1 - h), P_(x1, yb, z1 - h), P_(x0, yb, z0 - h)], c)   # dessous
    for y in (ya, yb):
        face_out(key, [P_(x0, y, z0 - h), P_(x1, y, z1 - h), P_(x1, y, z1), P_(x0, y, z0)], c)   # flancs
    for x, z in ((x0, z0), (x1, z1)):
        face_out(key, [P_(x, ya, z - h), P_(x, yb, z - h), P_(x, yb, z), P_(x, ya, z)], c)      # bouts


def prism(key, cx, cy, z0, z1, r, n=12, top=True, bottom=True):
    """cylindre a n pans (abat-jour, poteau rond)"""
    pts = [(cx + r * math.cos(2 * math.pi * i / n), cy + r * math.sin(2 * math.pi * i / n)) for i in range(n)]
    c = (cx, cy, (z0 + z1) / 2)
    for i in range(n):
        a, b = pts[i], pts[(i + 1) % n]
        face_out(key, [(a[0], a[1], z0), (b[0], b[1], z0), (b[0], b[1], z1), (a[0], a[1], z1)], c)
    bm = bm_for(key)
    uv = bm.loops.layers.uv.active
    for z, want, keep in ((z1, 1, top), (z0, -1, bottom)):
        if not keep:
            continue
        vs = [bm.verts.new((p[0], p[1], z)) for p in pts]
        f = bm.faces.new(vs if want > 0 else vs[::-1])
        for loop in f.loops:
            loop[uv].uv = (0.5, 0.5)


def band(r, back, d0, d1):
    """bande parallele au mur 'back', de d0 a d1 metres du mur"""
    x0, y0, x1, y1 = r
    return {'w': (x0 + d0, y0, x0 + d1, y1), 'e': (x1 - d1, y0, x1 - d0, y1),
            's': (x0, y0 + d0, x1, y0 + d1), 'n': (x0, y1 - d1, x1, y1 - d0)}[back]


def along(r, back, a0, a1):
    """portion (fractions 0..1) le long du mur 'back'"""
    x0, y0, x1, y1 = r
    if back in ('w', 'e'):
        L = y1 - y0
        return (x0, y0 + L * a0, x1, y0 + L * a1)
    L = x1 - x0
    return (x0 + L * a0, y0, x0 + L * a1, y1)


def inset(r, m):
    return (r[0] + m, r[1] + m, r[2] - m, r[3] - m)


BASE_H, ACC_H = 0.12, 0.04 if TYPE in ('maison', 'appartement', 'bureau') else 0.08
if TYPE in ('garage', 'entrepot', 'labo'):
    BASE_H = 1.1
ZW = BASE_H + ACC_H

# sol / plafond
quad('floor', [(X0, Y0, 0), (X1, Y0, 0), (X1, Y1, 0), (X0, Y1, 0)], [(X0 / 4, Y0 / 4), (X1 / 4, Y0 / 4), (X1 / 4, Y1 / 4), (X0 / 4, Y1 / 4)], facing=(0, 0, 1))
quad('ceiling', [(X0, Y0, H), (X1, Y0, H), (X1, Y1, H), (X0, Y1, H)], [(X0 / 4, Y0 / 4), (X1 / 4, Y0 / 4), (X1 / 4, Y1 / 4), (X0 / 4, Y1 / 4)], facing=(0, 0, -1))

# --------------------------------------------------------------------------- murs exterieurs (avec baies)
OUTN = {'s': (0, -1), 'n': (0, 1), 'e': (1, 0), 'w': (-1, 0)}
SKIN = 0.25     # peau exterieure : si la camera passe le mur, elle voit un mur, pas le vide


def side_pt(side, t):
    return {'s': (t, Y0), 'n': (t, Y1), 'e': (X1, t), 'w': (X0, t)}[side]


def side_range(side):
    return (X0, X1) if side in ('s', 'n') else (Y0, Y1)


def PT(side, t, z, d):
    x, y = side_pt(side, t)
    n = OUTN[side]
    return (x + n[0] * d, y + n[1] * d, z)


def window(side, a0, a1, z0, z1):
    """baie : fond lumineux (ciel), tableau (appui, linteau, joues), meneaux"""
    R = SKIN
    inward = (-OUTN[side][0], -OUTN[side][1], 0)
    uv = [(0, 0), (1, 0), (1, 1), (0, 1)]
    quad('sky', [PT(side, a0, z0, R), PT(side, a1, z0, R), PT(side, a1, z1, R), PT(side, a0, z1, R)], uv, facing=inward)
    mat('sky')
    quad('base', [PT(side, a0, z0, 0), PT(side, a1, z0, 0), PT(side, a1, z0, R), PT(side, a0, z0, R)], uv, facing=(0, 0, 1))
    quad('wall', [PT(side, a0, z1, 0), PT(side, a1, z1, 0), PT(side, a1, z1, R), PT(side, a0, z1, R)], uv, facing=(0, 0, -1))
    tdir = (1, 0, 0) if side in ('s', 'n') else (0, 1, 0)
    quad('wall', [PT(side, a0, z0, 0), PT(side, a0, z1, 0), PT(side, a0, z1, R), PT(side, a0, z0, R)], uv, facing=tdir)
    quad('wall', [PT(side, a1, z0, 0), PT(side, a1, z1, 0), PT(side, a1, z1, R), PT(side, a1, z0, R)], uv, facing=tuple(-v for v in tdir))
    n = max(1, round((a1 - a0) / 1.6))
    thin = (0.06, 0.08) if side in ('s', 'n') else (0.08, 0.06)
    for k in range(1, n):
        t = a0 + (a1 - a0) * k / n
        p = PT(side, t, (z0 + z1) / 2, R - 0.05)
        box('black', p, (thin[0], thin[1], z1 - z0), 1.0)
    if z1 - z0 > 3.0:   # traverse sur les grandes hauteurs
        zt = z0 + 2.4
        p0, p1 = PT(side, a0, zt, R - 0.05), PT(side, a1, zt, R - 0.05)
        c = ((p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, zt)
        size = (abs(p1[0] - p0[0]) or 0.08, abs(p1[1] - p0[1]) or 0.08, 0.06)
        box('black', c, size, 1.0)
    mat('black')


WINDOWS = PLAN.get('windows') or []
for side in ('s', 'e', 'n', 'w'):
    t0, t1 = side_range(side)
    a, b = side_pt(side, t0), side_pt(side, t1)
    wall_strip('base', a, b, 0.0, BASE_H, 2.0)
    wall_strip('accent', a, b, BASE_H, ZW, 2.0)
    cur = t0
    for w in sorted([w for w in WINDOWS if w.get('wall') == side], key=lambda w: float(w['a0'])):
        a0, a1 = max(t0 + 0.1, float(w['a0'])), min(t1 - 0.1, float(w['a1']))
        z0, z1 = max(ZW + 0.05, float(w['z0'])), min(H - 0.1, float(w['z1']))
        if a1 - a0 < 0.4 or z1 - z0 < 0.4 or a0 < cur:
            continue
        wall_strip('wall', side_pt(side, cur), side_pt(side, a0), ZW, H, 3.0, u0=cur - t0)
        wall_strip('wall', side_pt(side, a0), side_pt(side, a1), ZW, z0, 3.0, u0=a0 - t0)
        wall_strip('wall', side_pt(side, a0), side_pt(side, a1), z1, H, 3.0, u0=a0 - t0)
        window(side, a0, a1, z0, z1)
        cur = a1
    wall_strip('wall', side_pt(side, cur), side_pt(side, t1), ZW, H, 3.0, u0=cur - t0)
    # peau exterieure (face vers l'exterieur)
    out = (OUTN[side][0], OUTN[side][1], 0)
    quad('skin_wall', [PT(side, t0 - SKIN, 0, SKIN), PT(side, t1 + SKIN, 0, SKIN), PT(side, t1 + SKIN, H + SKIN, SKIN), PT(side, t0 - SKIN, H + SKIN, SKIN)],
         [(0, 0), ((t1 - t0) / 3, 0), ((t1 - t0) / 3, H / 3), (0, H / 3)], facing=out)
# toit exterieur
quad('skin_ceiling', [(X0 - SKIN, Y0 - SKIN, H + SKIN), (X1 + SKIN, Y0 - SKIN, H + SKIN), (X1 + SKIN, Y1 + SKIN, H + SKIN), (X0 - SKIN, Y1 + SKIN, H + SKIN)],
     [(0, 0), (W / 4, 0), (W / 4, D / 4), (0, D / 4)], facing=(0, 0, 1))

# porte d'entree (decor, mur sud) + cadre + bandeau lumineux
DW, DH = 1.0, 2.2
quad('door', [(DOOR_X - DW / 2, Y0 + 0.03, 0.0), (DOOR_X + DW / 2, Y0 + 0.03, 0.0), (DOOR_X + DW / 2, Y0 + 0.03, DH), (DOOR_X - DW / 2, Y0 + 0.03, DH)],
     [(0, 0), (1, 0), (1, 2.2), (0, 2.2)], facing=(0, 1, 0))
for sx in (-1, 1):
    box('metal', (DOOR_X + sx * (DW / 2 + 0.05), Y0 + 0.05, DH / 2), (0.08, 0.1, DH), 1.0)
box('metal', (DOOR_X, Y0 + 0.05, DH + 0.04), (DW + 0.18, 0.1, 0.08), 1.0)
box('metal', (DOOR_X + 0.36, Y0 + 0.09, 1.05), (0.14, 0.05, 0.04), 1.0)
box('led', (DOOR_X, Y0 + 0.06, DH + 0.3), (0.4, 0.06, 0.12), 1.0)

# --------------------------------------------------------------------------- cloisons (avec ouvertures + chambranles)
T = 0.15
DOOR_OPEN_H = 2.25
for p in cfg.get('partitions') or []:
    axis = p.get('axis', 'x')
    pos = float(p['pos'])
    z0 = float(p.get('z0', 0.0))
    z1 = float(p.get('z1', H))
    a0 = float(p.get('from', X0 if axis == 'x' else Y0))
    a1 = float(p.get('to', X1 if axis == 'x' else Y1))
    cuts = sorted([(float(d['at']) - float(d.get('width', 1.0)) / 2, float(d['at']) + float(d.get('width', 1.0)) / 2) for d in p.get('doors') or []])
    pieces, cur = [], a0
    top = z1 < H - 0.01

    def seg(s0, s1, za, zb, key='wall'):
        if s1 - s0 < 0.02 or zb - za < 0.02:
            return
        c = (s0 + s1) / 2
        if axis == 'x':
            rbox(key, (s0, pos - T / 2, s1, pos + T / 2), za, zb, 3.0, top=top, col=True)
        else:
            rbox(key, (pos - T / 2, s0, pos + T / 2, s1), za, zb, 3.0, top=top, col=True)

    for c0, c1 in cuts:
        if c0 > cur:
            pieces.append((cur, c0))
        if z1 - z0 > DOOR_OPEN_H + 0.02:
            seg(c0, c1, z0 + DOOR_OPEN_H, z1)          # linteau
        # chambranles (deux faces)
        for e0, e1 in ((c0 - 0.06, c0), (c1, c1 + 0.06)):
            if axis == 'x':
                rbox('accent', (e0, pos - T / 2 - 0.02, e1, pos + T / 2 + 0.02), z0, z0 + DOOR_OPEN_H, 1.0)
            else:
                rbox('accent', (pos - T / 2 - 0.02, e0, pos + T / 2 + 0.02, e1), z0, z0 + DOOR_OPEN_H, 1.0)
        if axis == 'x':
            rbox('accent', (c0 - 0.06, pos - T / 2 - 0.02, c1 + 0.06, pos + T / 2 + 0.02), z0 + DOOR_OPEN_H, z0 + DOOR_OPEN_H + 0.06, 1.0)
        else:
            rbox('accent', (pos - T / 2 - 0.02, c0 - 0.06, pos + T / 2 + 0.02, c1 + 0.06), z0 + DOOR_OPEN_H, z0 + DOOR_OPEN_H + 0.06, 1.0)
        cur = max(cur, c1)
    if cur < a1:
        pieces.append((cur, a1))
    for s0, s1 in pieces:
        seg(s0, s1, z0, z1)
        # plinthe des deux cotes
        if axis == 'x':
            rbox('base', (s0, pos - T / 2 - 0.012, s1, pos + T / 2 + 0.012), z0, z0 + 0.1, 2.0)
        else:
            rbox('base', (pos - T / 2 - 0.012, s0, pos + T / 2 + 0.012, s1), z0, z0 + 0.1, 2.0)

# --------------------------------------------------------------------------- mezzanine : dalle, escalier, garde-corps
for dk in PLAN.get('decks') or []:
    x0, y0, x1, y1, z, t = float(dk['x0']), float(dk['y0']), float(dk['x1']), float(dk['y1']), float(dk['z']), float(dk.get('t', 0.25))
    quad('floor', [(x0, y0, z), (x1, y0, z), (x1, y1, z), (x0, y1, z)], [(x0 / 4, y0 / 4), (x1 / 4, y0 / 4), (x1 / 4, y1 / 4), (x0 / 4, y1 / 4)], facing=(0, 0, 1))
    # dessous de la mezzanine en lames de bois (comme un plafond bois), chant epais en bois
    quad('oak', [(x0, y0, z - t), (x1, y0, z - t), (x1, y1, z - t), (x0, y1, z - t)], [(x0 / 0.9, y0 / 3), (x1 / 0.9, y0 / 3), (x1 / 0.9, y1 / 3), (x0 / 0.9, y1 / 3)], facing=(0, 0, -1))
    rbox('wood', (x0 - 0.04, y0, x0, y1), z - t - 0.12, z, 1.0, top=False, bottom=True)
    mat('oak')
    COLS.append((((x0 + x1) / 2, (y0 + y1) / 2, z - t / 2), (x1 - x0, y1 - y0, t)))
    mat('wood')


def glass_rail(x0, y0, x1, y1, zb, col=True):
    """garde-corps : panneau verre + main courante + poteaux acier"""
    vertical = abs(x1 - x0) < 1e-6
    if vertical:
        y0, y1 = sorted((y0, y1))
        rbox('glass', (x0 - 0.015, y0, x0 + 0.015, y1), zb + 0.06, zb + 1.0, 1.0)
        rbox('chrome', (x0 - 0.035, y0, x0 + 0.035, y1), zb + 1.0, zb + 1.06, 1.0)
        n = max(2, int((y1 - y0) / 1.2) + 1)
        for k in range(n):
            y = y0 + (y1 - y0) * k / (n - 1)
            rbox('chrome', (x0 - 0.03, y - 0.03, x0 + 0.03, y + 0.03), zb, zb + 1.0, 1.0)
        if col:
            COLS.append(((x0, (y0 + y1) / 2, zb + 0.55), (0.1, y1 - y0, 1.1)))
    else:
        x0, x1 = sorted((x0, x1))
        rbox('glass', (x0, y0 - 0.015, x1, y0 + 0.015), zb + 0.06, zb + 1.0, 1.0)
        rbox('chrome', (x0, y0 - 0.035, x1, y0 + 0.035), zb + 1.0, zb + 1.06, 1.0)
        n = max(2, int((x1 - x0) / 1.2) + 1)
        for k in range(n):
            x = x0 + (x1 - x0) * k / (n - 1)
            rbox('chrome', (x - 0.03, y0 - 0.03, x + 0.03, y0 + 0.03), zb, zb + 1.0, 1.0)
        if col:
            COLS.append((((x0 + x1) / 2, y0, zb + 0.55), (x1 - x0, 0.1, 1.1)))
    mat('glass'); mat('chrome')


for rl in PLAN.get('rails') or []:
    glass_rail(float(rl['x0']), float(rl['y0']), float(rl['x1']), float(rl['y1']), float(rl['z']))

for st in PLAN.get('stairs') or []:
    x0, y0, x1, y1, Z, n = float(st['x0']), float(st['y0']), float(st['x1']), float(st['y1']), float(st['z']), int(st['steps'])
    run = (x1 - x0) / n
    rise = Z / n
    for i in range(n):
        a, b = x0 + i * run, x0 + (i + 1) * run
        top_z = (i + 1) * rise
        # marche : plateau chene epais (8 cm) avec leger nez de marche, posee sur deux limons acier
        rbox('oak', (a - 0.03, y0 + 0.02, b, y1 - 0.02), top_z - 0.08, top_z, 1.0, bottom=True)
        # collision pleine (marche franchissable, la camera ne passe pas dessous)
        COLS.append((((a + b) / 2, (y0 + y1) / 2, top_z / 2), (b - a, y1 - y0, top_z)))
    # deux limons acier inclines sous les marches (pas de dents de scie)
    for yc in (y0 + 0.12, y1 - 0.12):
        sloped_beam('black', x0, rise - 0.08, x1, Z - 0.08, yc, 0.05, 0.22)
    # garde-corps cote ouvert (nord) : poteaux acier, verre incline entre poteaux, main courante inclinee
    yr = y1 + 0.03
    np_ = max(2, n // 3)
    posts = [x0 + run * 0.5 + (x1 - x0 - run) * k / np_ for k in range(np_ + 1)]
    ztop = lambda x: max(rise, min(Z, (x - x0) / run * rise)) + 0.95
    for px in posts:
        zb = min(Z, (math.floor((px - x0) / run) + 1) * rise) - 0.08     # dessous de la marche traversee
        rbox('black', (px - 0.025, yr - 0.025, px + 0.025, yr + 0.025), zb, ztop(px), 1.0)
    for pa, pb in zip(posts[:-1], posts[1:]):
        za, zb_ = ztop(pa) - 0.85, ztop(pb) - 0.85
        for dy, face in ((-0.008, (0, -1, 0)), (0.008, (0, 1, 0))):
            quad('glass', [(pa + 0.03, yr + dy, za), (pb - 0.03, yr + dy, zb_), (pb - 0.03, yr + dy, zb_ + 0.75), (pa + 0.03, yr + dy, za + 0.75)],
                 [(0, 0), (1, 0), (1, 1), (0, 1)], facing=face)
    sloped_beam('black', posts[0] - 0.05, ztop(posts[0]) + 0.04, posts[-1] + 0.05, ztop(posts[-1]) + 0.04, yr, 0.05, 0.05)
    mat('oak'); mat('glass'); mat('black')

# --------------------------------------------------------------------------- poutres apparentes
if PLAN.get('beams'):
    nb = max(2, int(D / 2.6))
    for k in range(nb):
        y = Y0 + (k + 0.5) * D / nb
        rbox('wood', (X0, y - 0.13, X1, y + 0.13), H - 0.34, H - 0.005, 1.0, top=False, bottom=True)
    mat('wood')

# --------------------------------------------------------------------------- elements fixes
LIGHTS = []    # (x, y, z, couleur, intensite, portee)
WARM, NEUTRAL = (1.0, 0.85, 0.68), (1.0, 0.96, 0.9)
for it in PLAN.get('items') or []:
    k = it.get('kind')
    z = float(it.get('z', 0.0))
    if k == 'pendant':
        # suspension : fil fin, abat-jour rond (laiton, ou grand tambour en tissu au-dessus de la table), ampoule
        x, y, zp = float(it['x']), float(it['y']), float(it['z'])
        big = bool(it.get('big'))
        r_, hh = (0.42, 0.32) if big else (0.17, 0.26)
        top_ = H if not PLAN.get('decks') else H
        rbox('black', (x - 0.004, y - 0.004, x + 0.004, y + 0.004), zp + hh, top_, 1.0, top=False)
        prism('black', x, y, top_ - 0.03, top_, 0.06, 10, top=False)                     # rosace
        prism('shade' if big else 'brass', x, y, zp, zp + hh, r_, 16, top=True, bottom=False)
        prism('spot', x, y, zp + 0.02, zp + 0.03, r_ * 0.8, 16, top=False, bottom=True)  # diffuseur lumineux
        LIGHTS.append((x, y, zp - 0.2, WARM, 1.5 if big else 1.1, 5.5 if big else 4.0))
        mat('black'); mat('shade'); mat('brass'); mat('spot')
        continue
    r = (float(it['x0']), float(it['y0']), float(it['x1']), float(it['y1']))
    back = it.get('back', 'w')
    if k == 'counter':
        rbox('black', band(r, back, 0, 0.6), z, z + 0.86, 1.0, col=False)
        rbox('marble', band(r, back, 0, 0.65), z + 0.86, z + 0.9, 1.2)
        COLS.append((((r[0] + r[2]) / 2, (r[1] + r[3]) / 2, z + 0.45), (r[2] - r[0], r[3] - r[1], 0.9)))
        rbox('marble', band(r, back, 0, 0.015), z + 0.9, z + 1.5, 1.2, top=True)                  # credence
        rbox('chrome', band(along(r, back, 0.62, 0.82), back, 0.12, 0.5), z + 0.9, z + 0.905, 1.0)  # evier
        rbox('black', band(along(r, back, 0.18, 0.4), back, 0.08, 0.56), z + 0.9, z + 0.91, 1.0)    # plaque
        if H >= 2.7:
            zt = min(z + 2.3, H - 0.15)
            for a0, a1 in ((0.0, 0.14), (0.44, 1.0)):
                rbox('wood', band(along(r, back, a0, a1), back, 0, 0.36), z + 1.55, zt, 1.0, bottom=True)
            rbox('chrome', band(along(r, back, 0.17, 0.41), back, 0, 0.5), z + 1.72, z + 1.92, 1.0, bottom=True)   # hotte
            rbox('chrome', band(along(r, back, 0.25, 0.33), back, 0, 0.26), z + 1.92, zt, 1.0)
            rbox('led', band(along(r, back, 0.44, 1.0), back, 0.05, 0.3), z + 1.54, z + 1.55, 1.0, top=False, bottom=True)
        mat('black'); mat('marble'); mat('chrome'); mat('wood')
    elif k == 'island':
        rbox('black', inset(r, 0.08), z, z + 0.88, 1.0)
        rbox('marble', r, z + 0.88, z + 0.94, 1.2, bottom=True)
        COLS.append((((r[0] + r[2]) / 2, (r[1] + r[3]) / 2, z + 0.47), (r[2] - r[0], r[3] - r[1], 0.94)))
        mat('black'); mat('marble')
    elif k == 'shower':
        rbox('marble', r, z, z + 0.025, 1.2)                                         # receveur extra-plat
        x0, y0, x1, y1 = r
        rbox('marble', (x1 - 0.02, y0, x1, y1), z, z + 2.3, 1.2)                     # parement mur est
        rbox('marble', (x0, y0, x1, y0 + 0.02), z, z + 2.3, 1.2)                     # parement mur sud
        rbox('black', (x0 + 0.2, (y0 + y1) / 2 - 0.02, x1 - 0.2, (y0 + y1) / 2 + 0.02), z + 0.025, z + 0.028, 1.0)   # caniveau
        L = x1 - x0
        if 'n' in (it.get('glass') or []):
            rbox('glass', (x1 - L * 0.62, y1 - 0.015, x1, y1 + 0.015), z + 0.025, z + 2.05, 1.0)
            rbox('chrome', (x1 - L * 0.62, y1 - 0.025, x1, y1 + 0.025), z + 2.05, z + 2.08, 1.0)
            COLS.append(((x1 - L * 0.31, y1, z + 1.0), (L * 0.62, 0.05, 2.0)))
        hx, hy = x1 - 0.45, (y0 + y1) / 2
        rbox('chrome', (hx - 0.15, hy - 0.15, hx + 0.15, hy + 0.15), z + 2.1, z + 2.12, 1.0, bottom=True)   # pomme de pluie
        rbox('chrome', (hx, hy - 0.015, x1 - 0.02, hy + 0.015), z + 2.12, z + 2.15, 1.0)
        rbox('chrome', (x1 - 0.06, hy - 0.04, x1 - 0.02, hy + 0.04), z + 1.0, z + 1.15, 1.0)              # mitigeur
        mat('marble'); mat('glass'); mat('chrome'); mat('black')
    elif k == 'bathtub':
        rbox('white', r, z, z + 0.56, 1.0)
        quad('water', [(r[0] + 0.1, r[1] + 0.1, z + 0.565), (r[2] - 0.1, r[1] + 0.1, z + 0.565), (r[2] - 0.1, r[3] - 0.1, z + 0.565), (r[0] + 0.1, r[3] - 0.1, z + 0.565)],
             [(0, 0), (1, 0), (1, 1), (0, 1)], facing=(0, 0, 1))
        cx_ = (r[0] + r[2]) / 2
        rbox('chrome', (r[2] - 0.12, (r[1] + r[3]) / 2 - 0.03, r[2] - 0.06, (r[1] + r[3]) / 2 + 0.03), z + 0.56, z + 0.8, 1.0)
        COLS.append((((r[0] + r[2]) / 2, (r[1] + r[3]) / 2, z + 0.28), (r[2] - r[0], r[3] - r[1], 0.56)))
        mat('white'); mat('water'); mat('chrome')
    elif k == 'rug':
        key = 'rug2' if it.get('tone') == 'clair' else 'rug'
        rbox(key, r, z, z + 0.012, 1.0)
        mat(key)
    elif k == 'cladding':
        # mur d'accent : panneau sombre + lames de bois verticales (comme les references), contre le mur
        hz = float(it.get('h', 3.0))
        x0, y0, x1, y1 = r
        vertical_y = (y1 - y0) > (x1 - x0)
        rbox('slat', r, z, z + hz, 1.0)
        L_ = (y1 - y0) if vertical_y else (x1 - x0)
        n_ = int(L_ / 0.12)
        for i in range(n_):
            a = (y0 if vertical_y else x0) + (i + 0.25) * L_ / n_
            b = a + L_ / n_ * 0.55
            rr = (x1, a, x1 + 0.035, b) if vertical_y else (a, y1, b, y1 + 0.035)
            rbox('wood', rr, z, z + hz, 1.0)
        rbox('spot', (x1, y0, x1 + 0.05, y1) if vertical_y else (x0, y1, x1, y1 + 0.05), z + hz, z + hz + 0.02, 1.0, top=False, bottom=True)  # bandeau LED
        mat('slat'); mat('wood'); mat('spot')
    elif k == 'shelf':
        # etagere murale flottante en bois (les objets deco sont des props poses dessus)
        rbox('wood', r, z, z + 0.04, 1.0, bottom=True)
        mat('wood')

# --------------------------------------------------------------------------- eclairage
if PLAN.get('lights'):
    # lumieres du jeu (sans neon visible) + spots encastres ronds (decor lumineux)
    for L_ in PLAN['lights']:
        x, y, zc = float(L_['x']), float(L_['y']), float(L_['z'])
        LIGHTS.append((x, y, zc - 0.45, NEUTRAL, 1.6, max(6.0, min(10.0, zc * 1.6))))
    for S_ in PLAN.get('spots') or []:
        x, y, zc = float(S_['x']), float(S_['y']), float(S_['z'])
        prism('black', x, y, zc - 0.012, zc - 0.002, 0.075, 12, top=False, bottom=True)
        prism('spot', x, y, zc - 0.014, zc - 0.012, 0.05, 12, top=False, bottom=True)
    mat('spot'); mat('black')
else:
    nx, ny = max(1, round(W / 5)), max(1, round(D / 5))
    for i in range(nx):
        for j in range(ny):
            x = X0 + (i + 0.5) * W / nx
            y = Y0 + (j + 0.5) * D / ny
            box('led', (x, y, H - 0.02), (1.2, 0.3, 0.04), 1.0, top=False, bottom=True)
            LIGHTS.append((x, y, H - 0.4, (1.0, 0.95, 0.88), 2.0, max(6.0, min(12.0, max(W / nx, D / ny) * 1.6))))

# --------------------------------------------------------------------------- modele
models = []
for key, bm in parts.items():
    me = bpy.data.meshes.new('%s_%s' % (NAME, key))
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.0001)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat(key))
    ob = bpy.data.objects.new('%s_%s' % (NAME, key), me)
    scene.collection.objects.link(ob)
    models.append(ob)

# apercu de controle AVANT fusion : peau exterieure / toit masques, faces arriere masquees comme en jeu
PREVIEW = cfg.get('preview')
if PREVIEW:
    for ob in models:
        ob.hide_render = ob.name.startswith('%s_skin_' % NAME)
    try:
        cam_d = bpy.data.cameras.new('cam')
        cam_d.lens = 28
        cam = bpy.data.objects.new('cam', cam_d)
        scene.collection.objects.link(cam)
        dist = max(W, D) * 1.15 + H
        yaw, pitch = math.radians(20), math.radians(58)
        c = Vector((0, 0, H * 0.3))
        cam.location = c + Vector((math.sin(yaw) * math.cos(pitch), -math.cos(yaw) * math.cos(pitch), math.sin(pitch))) * dist
        cam.rotation_euler = (c - cam.location).to_track_quat('-Z', 'Y').to_euler()
        scene.camera = cam
        scene.render.engine = 'BLENDER_WORKBENCH'
        scene.display.shading.light = 'STUDIO'
        scene.display.shading.color_type = 'TEXTURE'
        scene.display.shading.show_backface_culling = True
        scene.render.resolution_x, scene.render.resolution_y = 960, 720
        scene.render.filepath = PREVIEW
        bpy.ops.render.render(write_still=True)
        bpy.data.objects.remove(cam)
    except Exception as e:
        print('ATTENTION apercu : %s' % e, flush=True)
    for ob in models:
        ob.hide_render = False

model = join(models, NAME)
drawable = to_drawable(model, NAME)


# --------------------------------------------------------------------------- collisions
def collisions(prefix, offset=Vector((0, 0, 0))):
    objs = []
    o = offset
    CT = 0.35
    IN = 0.06     # murs de collision legerement EN AVANT des murs visibles : la camera ne les traverse pas
    col_box(prefix + 'floor', (o.x, o.y, o.z - CT / 2), (W + 2 * CT, D + 2 * CT, CT), objs)
    col_box(prefix + 'ceil', (o.x, o.y, o.z + H - IN + CT / 2), (W + 2 * CT, D + 2 * CT, CT), objs)
    col_box(prefix + 'n', (o.x, o.y + Y1 - IN + CT / 2, o.z + H / 2), (W + 2 * CT, CT, H), objs)
    col_box(prefix + 's', (o.x, o.y + Y0 + IN - CT / 2, o.z + H / 2), (W + 2 * CT, CT, H), objs)
    col_box(prefix + 'e', (o.x + X1 - IN + CT / 2, o.y, o.z + H / 2), (CT, D, H), objs)
    col_box(prefix + 'w', (o.x + X0 + IN - CT / 2, o.y, o.z + H / 2), (CT, D, H), objs)
    for k, (c, s) in enumerate(COLS):
        col_box(prefix + 'p%d' % k, (o.x + c[0], o.y + c[1], o.z + c[2]), s, objs)
    return composite(objs)


emb = collisions('c_')
emb.name = NAME + '.col'
emb.parent = drawable
static = collisions('s_', WORLD)     # collision de carte (.ybn) en coordonnees monde : c'est elle qui tient le joueur
static.name = NAME + '_col'

for (x, y, z, color, intensity, falloff) in LIGHTS[:40]:
    add_light(drawable, (x, y, z), color=color, intensity=intensity, falloff=falloff)

make_ytyp(drawable, NAME, lod=300.0, phys=True)
files = export(OUT)
result(ok=True, name=NAME, type=TYPE, size=[W, D, H], door=[DOOR_X, Y0], partitions=len(cfg.get('partitions') or []),
       lights=len(LIGHTS[:40]), fixtures=len(PLAN.get('items') or []), collisions=len(COLS) + 6,
       preview=PREVIEW if PREVIEW and os.path.isfile(PREVIEW) else None, files=files)
