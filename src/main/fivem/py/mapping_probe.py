# ZOX DevStudio - MAPPING : SONDE d'un batiment GTA (ou sont les murs ?)
# Le long d'une ligne horizontale passant par un point (coordonnees MONDE), liste les positions des surfaces du modele
# entre deux hauteurs : ce sont les murs / facades a traverser pour faire une ouverture.
# blender -b --python mapping_probe.py -- config.json
#   config : { src_dir, ydr, entity: [x,y,z], rotation?: [w,x,y,z], at: [x,y,z], axis: 'x'|'y', half: 2.0, zmin, zmax }
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from zoxcommon import *  # noqa

cfg = config()
ENT = Vector(cfg.get('entity') or (0, 0, 0))
ROT = Quaternion(cfg['rotation']) if cfg.get('rotation') else Quaternion()
M0 = Matrix.Translation(ENT) @ ROT.to_matrix().to_4x4()
AT = Vector(cfg['at'])
AX = 0 if cfg.get('axis', 'x') == 'x' else 1     # axe parcouru
OTHER = 1 - AX                                     # axe fixe (la ligne passe a AT[OTHER] +/- half)
HALF = float(cfg.get('half', 2.0))
ZMIN, ZMAX = float(cfg.get('zmin', AT.z - 0.5)), float(cfg.get('zmax', AT.z + 2.5))

for o in list(bpy.data.objects):
    bpy.data.objects.remove(o)
bpy.ops.sollumz.import_assets(directory=cfg['src_dir'], files=[{'name': cfg['ydr']}])
vals = []
lo = [1e9, 1e9, 1e9]
hi = [-1e9, -1e9, -1e9]
for o in bpy.data.objects:
    if o.type != 'MESH':
        continue
    M = M0 @ o.matrix_world
    for v in o.data.vertices:
        w = M @ v.co
        for i in range(3):
            lo[i] = min(lo[i], w[i]); hi[i] = max(hi[i], w[i])
        if abs(w[OTHER] - AT[OTHER]) <= HALF and ZMIN <= w.z <= ZMAX:
            vals.append(w[AX])
vals.sort()
# regroupement : surfaces a moins de 0.6 m = un meme mur (epaisseur + details de facade)
walls = []
for x in vals:
    if walls and x - walls[-1][1] <= 0.6:
        walls[-1][1] = x
        walls[-1][2] += 1
    else:
        walls.append([x, x, 1])
walls = [[round(a, 2), round(b, 2), n] for a, b, n in walls if n >= 4]
result(ok=True, walls=walls, bounds=[[round(x, 2) for x in lo], [round(x, 2) for x in hi]], axis='xy'[AX])
