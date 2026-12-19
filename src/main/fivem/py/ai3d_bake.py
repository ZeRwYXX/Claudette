# Claudette - modelisation 3D par IA : maillage TripoSR (.ply a couleurs de sommets) -> modele propre texture (.glb)
# blender -b --python ai3d_bake.py -- config.json
#   config : { ply, out (.glb), tex_size: 1024, faces: 12000, height: m (0 = garder), turn: degres autour de Z }
#   Nettoyage (fusion, morceaux parasites, normales), reduction, orientation (face avant vers -Y = sud),
#   pose au sol centree, mise a l'echelle, depliage UV, cuisson des couleurs en texture, export glTF binaire.
import os, sys, math
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from zoxcommon import *  # noqa

cfg = config()
clear()
scene = bpy.context.scene
bpy.ops.wm.ply_import(filepath=cfg['ply'])
ob = bpy.context.selected_objects[0]
bpy.context.view_layer.objects.active = ob
me = ob.data
if not me.color_attributes:
    fail('le maillage IA n\'a pas de couleurs')
col_name = me.color_attributes[0].name

# --- nettoyage : fusion des sommets, suppression des morceaux parasites (< 3 % du total), normales vers l'exterieur
bm = bmesh.new()
bm.from_mesh(me)
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4)
bm.faces.index_update()
islands, seen = [], set()
for f in bm.faces:
    if f.index in seen:
        continue
    stack, isl = [f], []
    seen.add(f.index)
    while stack:
        g = stack.pop()
        isl.append(g)
        for e in g.edges:
            for h in e.link_faces:
                if h.index not in seen:
                    seen.add(h.index)
                    stack.append(h)
    islands.append(isl)
total = len(bm.faces)
drop = [f for isl in islands if len(isl) < total * 0.03 for f in isl]
if drop and len(drop) < total:
    bmesh.ops.delete(bm, geom=drop, context='FACES')
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
bm.to_mesh(me)
bm.free()

# --- reduction
target = int(cfg.get('faces', 12000))
if len(me.polygons) > target:
    md = ob.modifiers.new('dec', 'DECIMATE')
    md.ratio = max(0.02, target / len(me.polygons))
    bpy.ops.object.modifier_apply(modifier=md.name)
for p in me.polygons:
    p.use_smooth = True

# --- orientation (face avant du sujet vers -Y), pose au sol, echelle
turn = math.radians(float(cfg.get('turn', 90.0)))
ob.rotation_euler = (0, 0, turn)
bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
lo = Vector([min(v.co[i] for v in me.vertices) for i in range(3)])
hi = Vector([max(v.co[i] for v in me.vertices) for i in range(3)])
h = float(cfg.get('height') or 0)
k = h / max(hi.z - lo.z, 1e-6) if h > 0 else 1.0
for v in me.vertices:
    v.co = Vector(((v.co.x - (lo.x + hi.x) / 2) * k, (v.co.y - (lo.y + hi.y) / 2) * k, (v.co.z - lo.z) * k))
me.update()

# --- UV + cuisson des couleurs de sommets dans une texture
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.01)
bpy.ops.object.mode_set(mode='OBJECT')
S = int(cfg.get('tex_size', 1024))
img = bpy.data.images.new('ia_albedo', S, S, alpha=False)
mat_ = bpy.data.materials.new('ia_mat')
mat_.use_nodes = True
nt = mat_.node_tree
for n in list(nt.nodes):
    nt.nodes.remove(n)
outn = nt.nodes.new('ShaderNodeOutputMaterial')
emi = nt.nodes.new('ShaderNodeEmission')
vc = nt.nodes.new('ShaderNodeVertexColor')
vc.layer_name = col_name
nt.links.new(vc.outputs['Color'], emi.inputs['Color'])
nt.links.new(emi.outputs['Emission'], outn.inputs['Surface'])
texn = nt.nodes.new('ShaderNodeTexImage')
texn.image = img
nt.nodes.active = texn
me.materials.clear()
me.materials.append(mat_)
scene.render.engine = 'CYCLES'
scene.cycles.samples = 1
try:
    prefs = bpy.context.preferences.addons['cycles'].preferences
    for dev_type in ('OPTIX', 'CUDA'):
        try:
            prefs.compute_device_type = dev_type
            prefs.get_devices()
            if any(d.type == dev_type for d in prefs.devices):
                for d in prefs.devices:
                    d.use = True
                scene.cycles.device = 'GPU'
                break
        except Exception:
            pass
except Exception:
    pass
scene.render.bake.margin = 8
bpy.ops.object.select_all(action='DESELECT')
ob.select_set(True)
bpy.ops.object.bake(type='EMIT')
png = os.path.splitext(cfg['out'])[0] + '_albedo.png'
img.filepath_raw = png
img.file_format = 'PNG'
img.save()

# --- materiau final : couleur de base = texture cuite
for n in list(nt.nodes):
    nt.nodes.remove(n)
outn = nt.nodes.new('ShaderNodeOutputMaterial')
bsdf = nt.nodes.new('ShaderNodeBsdfPrincipled')
texn = nt.nodes.new('ShaderNodeTexImage')
texn.image = img
nt.links.new(texn.outputs['Color'], bsdf.inputs['Base Color'])
nt.links.new(bsdf.outputs['BSDF'], outn.inputs['Surface'])
bsdf.inputs['Roughness'].default_value = 0.6
for ca in list(me.color_attributes):
    me.color_attributes.remove(ca)
ob.name = 'ia_model'
bpy.ops.export_scene.gltf(filepath=cfg['out'], export_format='GLB', use_selection=True)
dims = [round(hi[i] - lo[i], 3) for i in range(3)]
result(ok=True, out=cfg['out'], texture=png, faces=len(me.polygons), size=[round(d * k, 3) for d in dims])
