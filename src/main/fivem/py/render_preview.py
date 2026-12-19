# ZOX DevStudio - apercu d'un .ydr (rendu Workbench, vue 3/4) : blender -b --python render_preview.py -- config.json
#   config : { dir, name, out_png, size }
import os, sys, math
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from zoxcommon import *  # noqa

cfg = config()
clear()
bpy.ops.sollumz.import_assets(directory=cfg['dir'], files=[{'name': cfg['name'] + '.ydr'}])
meshes = [o for o in bpy.data.objects if o.type == 'MESH' and 'drawable_model' in str(o.sollum_type)]
if not meshes:
    fail('Aucun modele dans le .ydr')
for o in bpy.data.objects:
    if o.type == 'MESH' and o not in meshes:
        o.hide_render = True
lo, hi = bbox(meshes)
c = (lo + hi) / 2
r = max((hi - lo).length / 2, 0.05)
scene = bpy.context.scene
cam_d = bpy.data.cameras.new('cam')
cam_d.lens = 50
cam = bpy.data.objects.new('cam', cam_d)
scene.collection.objects.link(cam)
d = r / math.tan(math.atan(36 / (2 * cam_d.lens))) * 1.35
yaw, pitch = math.radians(35), math.radians(22)
cam.location = c + Vector((math.sin(yaw) * math.cos(pitch), -math.cos(yaw) * math.cos(pitch), math.sin(pitch))) * d
cam.rotation_euler = (c - cam.location).to_track_quat('-Z', 'Y').to_euler()
scene.camera = cam
scene.render.engine = 'BLENDER_WORKBENCH'
scene.display.shading.light = 'STUDIO'
scene.display.shading.color_type = 'TEXTURE'
scene.display.shading.show_backface_culling = True   # comme en jeu : seules les faces recto sont visibles
scene.render.film_transparent = False
scene.world = bpy.data.worlds.new('w') if not scene.world else scene.world
scene.render.resolution_x = scene.render.resolution_y = int(cfg.get('size', 640))
scene.render.filepath = cfg['out_png']
bpy.ops.render.render(write_still=True)
result(ok=True, png=cfg['out_png'], size=[round(v, 3) for v in (hi - lo)])
