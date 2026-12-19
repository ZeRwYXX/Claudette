# Claudette - modelisation procedurale dans Blender a partir d'un script ecrit par l'agent (cotes d'un plan, objet simple)
# blender -b --factory-startup --python blender_model.py -- config.json
#   config : { script: fichier .py (code bpy de l'agent), out: .glb, blend: .blend, preview: .png }
#   Scene vide -> execution du script -> verification -> export glTF binaire + fichier .blend + rendu d'apercu.
import json, math, os, sys, traceback
import bpy
from mathutils import Vector


def result(**kw):
    print('RESULT ' + json.dumps(kw, ensure_ascii=False), flush=True)


cfg = json.load(open(sys.argv[sys.argv.index('--') + 1], encoding='utf-8'))
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.unit_settings.system = 'METRIC'


# ---- fonctions pretes (robustes, toutes versions de Blender) : l'agent n'a pas a manipuler bmesh / operateurs
import bmesh


def _obj(x):
    """Accepte un objet ou son nom."""
    if isinstance(x, str):
        ob = bpy.data.objects.get(x)
        if ob is None:
            raise ValueError("objet '%s' introuvable (existants : %s)" % (x, ', '.join(o.name for o in bpy.data.objects)))
        return ob
    return x


def _rgba(c):
    c = tuple(c or (0.6, 0.6, 0.6))
    return c + (1.0,) * (4 - len(c)) if len(c) < 4 else c[:4]


def _link(name, me, mat=None):
    ob = bpy.data.objects.new(name, me)
    scene.collection.objects.link(ob)
    if mat is not None:
        ob.data.materials.append(mat)
    return ob


def material(name, rgba=(0.6, 0.6, 0.6, 1.0), rough=0.7, metal=0.0):
    """Materiau simple (couleur RGBA 0-1). Accepte aussi material(objet, "nom", couleur) : cree ET applique."""
    if isinstance(rgba, str) and (not isinstance(name, str) or bpy.data.objects.get(name)):
        target = _obj(name)
        m = material(rgba, rough if isinstance(rough, (list, tuple)) else (0.6, 0.6, 0.6))
        target.data.materials.clear()
        target.data.materials.append(m)
        return m
    m = bpy.data.materials.new(name)
    rgba = _rgba(rgba)
    m.diffuse_color = rgba
    m.use_nodes = True
    b = m.node_tree.nodes.get('Principled BSDF')
    if b:
        b.inputs['Base Color'].default_value = rgba
        b.inputs['Roughness'].default_value = rough
        b.inputs['Metallic'].default_value = metal
    return m


def box(name, size, loc=(0, 0, 0), rot=(0, 0, 0), mat=None):
    """Pave : size=(x, y, z) en metres, loc = centre, rot en degres."""
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts)
    bm.to_mesh(me)
    bm.free()
    ob = _link(name, me, mat)
    ob.location = loc
    ob.rotation_euler = [math.radians(a) for a in rot]
    return ob


def cylinder(name, radius, depth, loc=(0, 0, 0), rot=(0, 0, 0), segments=48, mat=None):
    """Cylindre d'axe Z (rot=(90,0,0) pour le coucher face a l'avant -Y)."""
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=segments, radius1=radius, radius2=radius, depth=depth)
    bm.to_mesh(me)
    bm.free()
    ob = _link(name, me, mat)
    ob.location = loc
    ob.rotation_euler = [math.radians(a) for a in rot]
    return ob


def hull(name, points, mat=None):
    """Volume convexe passant par une liste de points (x, y, z) : trapezes, pavillons, caissons inclines."""
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    for p in points:
        bm.verts.new(Vector(p))
    bmesh.ops.convex_hull(bm, input=bm.verts)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    return _link(name, me, mat)


def frustum(name, bottom, top, height, loc=(0, 0, 0), shift=(0, 0), mat=None):
    """Tronc de pyramide : bottom=(largeur, profondeur) en bas, top=(l, p) en haut, shift=(dx, dy) du haut."""
    bx, by = bottom[0] / 2, bottom[1] / 2
    tx, ty = top[0] / 2, top[1] / 2
    pts = [(-bx, -by, 0), (bx, -by, 0), (bx, by, 0), (-bx, by, 0)]
    pts += [(shift[0] - tx, shift[1] - ty, height), (shift[0] + tx, shift[1] - ty, height), (shift[0] + tx, shift[1] + ty, height), (shift[0] - tx, shift[1] + ty, height)]
    ob = hull(name, pts, mat)
    ob.location = loc
    return ob


def _apply(ob, mod):
    ctx = bpy.context
    ctx.view_layer.update()
    with ctx.temp_override(object=ob, active_object=ob, selected_objects=[ob], selected_editable_objects=[ob]):
        bpy.ops.object.modifier_apply(modifier=mod.name)


def _tool(tool, rest):
    """cut(cible, "box", taille, position, rotation) : forme creee a la volee."""
    if isinstance(tool, str) and bpy.data.objects.get(tool) is None and tool in ('box', 'cube', 'cylinder', 'cylindre') and rest:
        if tool in ('box', 'cube'):
            return box('outil', rest[0], *(rest[1:3]))
        r = rest[0]
        return cylinder('outil', r[0] if isinstance(r, (list, tuple)) else r, r[1] if isinstance(r, (list, tuple)) else 0.1, *(rest[1:3]))
    return _obj(tool)


def cut(target, tool, *rest, keep=False):
    """Decoupe tool dans target (Boolean difference), puis supprime tool (sauf keep=True)."""
    target = _obj(target)
    if rest and isinstance(rest[0], bool):
        keep, rest = rest[0], ()
    tool = _tool(tool, rest)
    m = target.modifiers.new('decoupe', 'BOOLEAN')
    m.operation = 'DIFFERENCE'
    m.object = tool
    try:
        m.solver = 'EXACT'
    except Exception:
        pass
    _apply(target, m)
    if not keep:
        bpy.data.objects.remove(tool, do_unlink=True)
    return target


def union(target, tool, *rest):
    """Fusionne tool dans target (Boolean union)."""
    target = _obj(target)
    tool = _tool(tool, rest)
    m = target.modifiers.new('union', 'BOOLEAN')
    m.operation = 'UNION'
    m.object = tool
    _apply(target, m)
    bpy.data.objects.remove(tool, do_unlink=True)
    return target


def hollow(ob, thickness):
    """Evide un volume ferme : parois de l'epaisseur donnee, vers l'interieur."""
    ob = _obj(ob)
    m = ob.modifiers.new('parois', 'SOLIDIFY')
    m.thickness = thickness
    m.offset = -1.0
    _apply(ob, m)
    return ob


def bevel(ob, width=0.003, segments=2):
    """Arrondit les aretes (jamais bloquant)."""
    try:
        ob = _obj(ob)
        m = ob.modifiers.new('arrondi', 'BEVEL')
        m.width = width
        m.segments = segments
        m.limit_method = 'ANGLE'
        _apply(ob, m)
    except Exception as e:
        print('ATTENTION bevel ignore : %s' % e, flush=True)
    return ob


def move(ob, loc=None, rot=None):
    ob = _obj(ob)
    if loc is not None:
        ob.location = loc
    if rot is not None:
        ob.rotation_euler = [math.radians(a) for a in rot]
    return ob


HELPERS = dict(material=material, box=box, cylinder=cylinder, hull=hull, frustum=frustum, cut=cut, union=union,
               hollow=hollow, bevel=bevel, move=move, bmesh=bmesh)

code = open(cfg['script'], encoding='utf-8').read()
# API renommees dans Blender 4.x / 5.x : on corrige les ecritures courantes des modeles
import re
if bpy.app.version >= (4, 5, 0):
    code = re.sub(r"(solver\s*=\s*)['\"]FAST['\"]", r"\1'FLOAT'", code)
code = re.sub(r"(?m)^(\s*)[^\n#]*\.use_auto_smooth\s*=.*$", r"\1pass  # use_auto_smooth retire de Blender 4.1+", code)
code = code.replace('shade_smooth(use_auto_smooth=True)', 'shade_smooth()')
# export / sauvegarde : faits ensuite par l'outil (chemins et options gérés ici)
code = re.sub(r"(?m)^(\s*)bpy\.ops\.(export_scene|wm\.save_as_mainfile|wm\.save_mainfile)\.?[\w]*\(.*$", r"\1pass  # export fait par Claudette", code)
try:
    exec(compile(code, cfg['script'], 'exec'), {'bpy': bpy, 'math': math, 'Vector': Vector, '__name__': '__main__', **HELPERS})
except Exception:
    tb = traceback.format_exc().strip().splitlines()
    result(ok=False, error='erreur dans le script (Blender %s) : ' % bpy.app.version_string + ' | '.join(tb[-4:])[:1500]
           + ' -- Relance blender_model avec le script complet en utilisant SEULEMENT les fonctions pretes (box, cylinder, frustum, hull, cut, union, hollow, bevel, material, move) : pas de bpy.ops ni de bmesh.')
    sys.exit(1)

meshes = [o for o in scene.objects if o.type == 'MESH']
if not meshes:
    result(ok=False, error="le script n'a cree aucun objet maillage (mesh)")
    sys.exit(1)

bpy.context.view_layer.update()
lo = Vector((1e9, 1e9, 1e9))
hi = Vector((-1e9, -1e9, -1e9))
faces = 0
for o in meshes:
    for c in o.bound_box:
        w = o.matrix_world @ Vector(c)
        lo = Vector((min(lo.x, w.x), min(lo.y, w.y), min(lo.z, w.z)))
        hi = Vector((max(hi.x, w.x), max(hi.y, w.y), max(hi.z, w.z)))
    dg = o.evaluated_get(bpy.context.evaluated_depsgraph_get())
    faces += len(dg.to_mesh().polygons)
    dg.to_mesh_clear()
size = hi - lo

os.makedirs(os.path.dirname(cfg['out']), exist_ok=True)
bpy.ops.export_scene.gltf(filepath=cfg['out'], export_format='GLB', export_apply=True)
bpy.ops.wm.save_as_mainfile(filepath=cfg['blend'])

# apercu : vue de 3/4 avant, eclairage studio, rendu Workbench (rapide, sans carte graphique)
preview = cfg.get('preview')
if preview:
    try:
        center = (lo + hi) / 2
        radius = max(size.length / 2, 0.05)
        cam_data = bpy.data.cameras.new('apercu')
        cam_data.lens = 50
        cam = bpy.data.objects.new('apercu', cam_data)
        scene.collection.objects.link(cam)
        direction = Vector((0.85, -1.25, 0.7)).normalized()
        cam.location = center + direction * radius * 3.4
        cam.rotation_euler = (center - cam.location).to_track_quat('-Z', 'Y').to_euler()
        cam_data.clip_end = radius * 50
        scene.camera = cam
        scene.render.engine = 'BLENDER_WORKBENCH'
        shading = scene.display.shading
        shading.light = 'STUDIO'
        shading.color_type = 'MATERIAL'
        shading.show_cavity = True
        shading.show_shadows = True
        scene.render.resolution_x = 960
        scene.render.resolution_y = 720
        scene.render.film_transparent = False
        world = bpy.data.worlds.new('fond')
        world.color = (0.16, 0.16, 0.15)
        scene.world = world
        scene.render.filepath = preview
        bpy.ops.render.render(write_still=True)
    except Exception as e:  # l'apercu est un plus : jamais bloquant
        preview = None
        print('ATTENTION apercu impossible : %s' % e, flush=True)

result(ok=True, out=cfg['out'], blend=cfg['blend'], preview=preview, faces=faces, objects=len(meshes),
       size=[round(size.x, 4), round(size.y, 4), round(size.z, 4)])
