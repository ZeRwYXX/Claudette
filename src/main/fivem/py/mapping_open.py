# ZOX DevStudio - MAPPING : ouvrir un batiment GTA (entree, fenetres...) par des rectangles
# Generalise _source/theatre_mod.py (Los Santos Theatre) :
#   1) modele .ydr du batiment : faces tranchees aux plans de l'ouverture puis supprimees (trou net, rien de rebouche)
#   2) collisions .ybn (coordonnees monde) : poly box decoupees autour de l'ouverture + triangles tranches
#   Les fichiers gardent leurs noms d'origine : streames, le jeu les charge a la place des originaux.
# blender -b --python mapping_open.py -- config.json
#   config : { src_dir, ydr, ybns: [...], entity: [x,y,z], rotation: [w,x,y,z] (optionnel),
#              openings: [{min: [x,y,z], max: [x,y,z]}] (coordonnees MONDE), out }
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from zoxcommon import *  # noqa

cfg = config()
SRC, OUT = cfg['src_dir'], cfg['out']
os.makedirs(OUT, exist_ok=True)
ENT = Vector(cfg.get('entity') or (0, 0, 0))
ROT = Quaternion(cfg['rotation']) if cfg.get('rotation') else Quaternion()
ENT_M = Matrix.Translation(ENT) @ ROT.to_matrix().to_4x4()
BOXES = [(tuple(map(float, o['min'])), tuple(map(float, o['max']))) for o in cfg['openings']]


def inside(c, box):
    return all(box[0][i] <= c[i] <= box[1][i] for i in range(3))


def slice_cut(ob, box, M):
    Mi = M.inverted()
    lo, hi = Vector(box[0]), Vector(box[1])
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bm.transform(M)
    for axis in range(3):
        for val in (lo[axis], hi[axis]):
            co = Vector((0, 0, 0)); co[axis] = val
            no = Vector((0, 0, 0)); no[axis] = 1.0
            near = [f for f in bm.faces if all(min(v.co[i] for v in f.verts) <= hi[i] + 0.01 and max(v.co[i] for v in f.verts) >= lo[i] - 0.01 for i in range(3))]
            if not near:
                continue
            geom = list({e for f in near for e in f.edges}) + near + list({v for f in near for v in f.verts})
            bmesh.ops.bisect_plane(bm, geom=geom, plane_co=co, plane_no=no)
    kill = [f for f in bm.faces if inside(f.calc_center_median(), box)]
    bmesh.ops.delete(bm, geom=kill, context='FACES')
    bm.transform(Mi)
    bm.to_mesh(ob.data)
    bm.free()
    return len(kill)


def split_poly_boxes(box):
    """boites primitives de collision qui touchent l'ouverture -> morceaux autour (cotes, linteau, allege)"""
    lo, hi = Vector(box[0]), Vector(box[1])
    n = 0
    for o in list(bpy.data.objects):
        if o.type != 'MESH' or str(o.sollum_type) != 'sollumz_bound_poly_box':
            continue
        M = o.matrix_world
        ws = [M @ v.co for v in o.data.vertices]
        mn = Vector([min(p[i] for p in ws) for i in range(3)])
        mx = Vector([max(p[i] for p in ws) for i in range(3)])
        if not all(mn[i] < hi[i] and mx[i] > lo[i] for i in range(3)):
            continue
        # axe le plus fin de la boite = epaisseur du mur ; on decoupe dans les deux autres
        thin = min(range(3), key=lambda i: mx[i] - mn[i])
        u = [i for i in range(3) if i != thin and i != 2][0] if thin != 2 else 0
        pieces = []
        a, b = Vector(mn), Vector(mx)
        if mn[u] < lo[u]:
            p1 = Vector(mx); p1[u] = lo[u]; pieces.append((Vector(mn), p1))
        if mx[u] > hi[u]:
            p0 = Vector(mn); p0[u] = hi[u]; pieces.append((p0, Vector(mx)))
        ua, ub = max(mn[u], lo[u]), min(mx[u], hi[u])
        if mx.z > hi.z:
            p0 = Vector(mn); p0[u] = ua; p0.z = hi.z
            p1 = Vector(mx); p1[u] = ub
            pieces.append((p0, p1))
        if mn.z < lo.z:
            p0 = Vector(mn); p0[u] = ua
            p1 = Vector(mx); p1[u] = ub; p1.z = lo.z
            pieces.append((p0, p1))
        Mi = M.inverted()
        for (pmn, pmx) in pieces:
            c = o.copy()
            c.data = o.data.copy()
            for col_ in o.users_collection:
                col_.objects.link(c)
            for v, w in zip(c.data.vertices, ws):
                t = [(w[i] - mn[i]) / max(mx[i] - mn[i], 1e-6) for i in range(3)]
                v.co = Mi @ Vector([pmn[i] + t[i] * (pmx[i] - pmn[i]) for i in range(3)])
        bpy.data.objects.remove(o)
        n += 1
    return n


def wipe():
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o)


def export_plain():
    bpy.ops.object.select_all(action='DESELECT')
    return bpy.ops.sollumz.export_assets(directory=OUT, direct_export=True, use_custom_settings=True,
                                         target_formats={'NATIVE'}, target_versions={'GEN8'}, limit_to_selected=False,
                                         export_ytyps=False, export_ymaps=False, export_ytds=False, apply_transforms=False)


report = {}
bounds = {}


def grow(key, p):
    b = bounds.setdefault(key, [[1e9, 1e9, 1e9], [-1e9, -1e9, -1e9]])
    for i in range(3):
        b[0][i] = min(b[0][i], p[i])
        b[1][i] = max(b[1][i], p[i])


# --- 1) modele du batiment
if cfg.get('ydr'):
    wipe()
    bpy.ops.sollumz.import_assets(directory=SRC, files=[{'name': cfg['ydr']}])
    n = 0
    for o in bpy.data.objects:
        if o.type == 'MESH':
            # limites du modele en coordonnees MONDE (renvoyees si l'ouverture ne touche rien)
            Mw = ENT_M @ o.matrix_world
            for v in o.data.vertices:
                grow(cfg['ydr'], Mw @ v.co)
            for box in BOXES:
                n += slice_cut(o, box, ENT_M @ o.matrix_world)
    export_plain()
    report[cfg['ydr']] = n
    print('MODELE', cfg['ydr'], n, 'faces retirees', flush=True)

# --- 2) collisions (deja en coordonnees monde)
for yb in cfg.get('ybns') or []:
    wipe()
    bpy.ops.sollumz.import_assets(directory=SRC, files=[{'name': yb}])
    n = 0
    for o in bpy.data.objects:
        if o.type == 'MESH':
            for v in o.data.vertices:
                grow(yb, o.matrix_world @ v.co)
    for box in BOXES:
        n += split_poly_boxes(box)
        for o in list(bpy.data.objects):
            if o.type == 'MESH' and str(o.sollum_type) == 'sollumz_bound_poly_triangle':
                n += slice_cut(o, box, o.matrix_world)
    export_plain()
    report[yb] = n
    print('COLLISION', yb, n, flush=True)

touched = [k for k, v in report.items() if v == 0]
result(ok=True, report=report, untouched=touched, files=sorted(os.listdir(OUT)),
       bounds={k: [[round(x, 2) for x in b[0]], [round(x, 2) for x in b[1]]] for k, b in bounds.items()},
       warning=('Aucune face retiree dans : ' + ', '.join(touched) + ' (ouverture mal placee ?)') if touched else '')
