# ZOX DevStudio - diagnostic d'un props (.ydr) : taille reelle, faces inversees, materiaux, textures, collision
# blender -b --python prop_check.py -- config.json   ->  config : { dir, name, out_png }
import os, sys, math
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from zoxcommon import *  # noqa

cfg = config()
clear()
try:
    bpy.ops.sollumz.import_assets(directory=cfg['dir'], files=[{'name': cfg['name'] + '.ydr'}])
except Exception as e:
    fail('Import du .ydr impossible : %s' % e)

models = [o for o in bpy.data.objects if o.type == 'MESH' and 'drawable_model' in str(o.sollum_type)]
bounds = [o for o in bpy.data.objects if 'bound' in str(o.sollum_type)]
issues = []
if not models:
    fail('Le .ydr ne contient aucun modele visible (drawable_model)')

verts = sum(len(o.data.vertices) for o in models)
faces = sum(len(o.data.polygons) for o in models)
lo, hi = bbox(models)
size = hi - lo
if max(size) < 0.05:
    issues.append('MODELE MICROSCOPIQUE : %.3f m de cote au plus -> invisible en jeu (echelle appliquee par erreur). Regenerer SANS scale.' % max(size))
if max(size) > 200:
    issues.append('MODELE GEANT : %.0f m -> echelle fausse (unites en cm/mm ?). Regenerer avec scale 0.01 ou 0.001.' % max(size))
if lo.z < -0.05 or abs((lo.x + hi.x) / 2) > max(size) or abs((lo.y + hi.y) / 2) > max(size):
    issues.append('Origine decalee : le modele est loin du point de pose (centre %.2f, %.2f, bas %.2f).' % ((lo.x + hi.x) / 2, (lo.y + hi.y) / 2, lo.z))

out = inw = 0
for o in models:
    me = o.data
    c = sum((v.co for v in me.vertices), Vector()) / max(1, len(me.vertices))
    for p in me.polygons:
        d = (p.center - c).dot(p.normal)
        out += d > 0
        inw += d < 0
ratio = inw / max(1, out + inw)
if 0.25 < ratio < 0.48:
    issues.append('%d %% des faces sont orientees vers l\'interieur (sans verso) : trous / parties invisibles en jeu. Regenerer (faces doublees automatiques pour .skp/.stl).' % round(ratio * 100))

mats = []
for o in models:
    for m in o.data.materials:
        sh = getattr(getattr(m, 'shader_properties', None), 'filename', '?')
        imgs = [n.image for n in (m.node_tree.nodes if m.node_tree else []) if n.type == 'TEX_IMAGE' and n.image]
        mats.append('%s (%s, %s)' % (m.name, sh, ', '.join('%s %dx%d' % (i.name, i.size[0], i.size[1]) for i in imgs) or 'sans texture'))
        if not imgs:
            issues.append('Materiau %s sans texture : peut apparaitre noir/invisible.' % m.name)
if verts > 65000:
    issues.append('%d sommets : tres lourd, risque de non-affichage (limite ~65 000 par geometrie). Simplifier le modele.' % verts)

# apercu (culling actif comme en jeu)
png = cfg.get('out_png')
if png:
    for o in bpy.data.objects:
        if o.type == 'MESH' and o not in models:
            o.hide_render = True
    c = (lo + hi) / 2
    r = max((hi - lo).length / 2, 0.01)
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    bpy.context.scene.collection.objects.link(cam)
    d = r * 3.2
    cam.location = c + Vector((math.sin(0.6) * 0.92, -math.cos(0.6) * 0.92, 0.4)) * d
    cam.rotation_euler = (c - cam.location).to_track_quat('-Z', 'Y').to_euler()
    sc = bpy.context.scene
    sc.camera = cam
    sc.render.engine = 'BLENDER_WORKBENCH'
    sc.display.shading.color_type = 'TEXTURE'
    sc.display.shading.show_backface_culling = True
    sc.render.resolution_x = sc.render.resolution_y = 420
    sc.render.filepath = png
    bpy.ops.render.render(write_still=True)

result(ok=True, size=[round(v, 3) for v in size], verts=verts, faces=faces, inward=round(ratio, 2),
       materials=mats, bounds=len(bounds), issues=issues)
