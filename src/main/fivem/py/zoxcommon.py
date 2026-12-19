# ZOX DevStudio - outils Blender + Sollumz communs (props, shells, mapping)
# Execute DANS Blender : blender -b --python <script>.py -- <config.json>
import sys, os, json, importlib, math
import bpy, bmesh, addon_utils
from mathutils import Vector, Matrix, Quaternion

SZ = 'bl_ext.user_default.sollumz'
addon_utils.enable(SZ, default_set=True)
props = importlib.import_module(SZ + '.sollumz_properties')
shm = importlib.import_module(SZ + '.ydr.shader_materials')
dh = importlib.import_module(SZ + '.tools.drawablehelper')
bh = importlib.import_module(SZ + '.tools.boundhelper')
cm = importlib.import_module(SZ + '.ybn.collision_materials')
SollumType, LightType = props.SollumType, props.LightType

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import zoxdds  # noqa: E402
import numpy as np  # noqa: E402


def config():
    with open(sys.argv[sys.argv.index('--') + 1], encoding='utf-8') as f:
        return json.load(f)


def result(**kw):
    print('RESULT ' + json.dumps(kw, ensure_ascii=False), flush=True)


def fail(msg):
    result(ok=False, error=msg)
    sys.exit(1)


def clear():
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o)
    for m in list(bpy.data.meshes):
        bpy.data.meshes.remove(m)


# --------------------------------------------------------------------------- textures
def pow2(n, lo=16, hi=1024):
    p = lo
    while p < n and p < hi:
        p *= 2
    return p


def solid_texture(tex_dir, name, rgb, size=16, grain=0.0, seed=1):
    img = np.ones((size, size, 3)) * np.array(rgb)[None, None, :]
    if grain:
        img = img * (1 - grain / 2 + grain * zoxdds.noise(size, size / 3, seed)[..., None])
    zoxdds.save_dxt1(tex_dir, name, np.clip(img, 0, 1))
    return os.path.join(tex_dir, name + '.dds')


def image_to_dds(tex_dir, name, image, max_size=1024):
    """image Blender (n'importe quelle taille) -> DDS carre puissance de 2"""
    w, h = image.size
    if not w or not h:
        return None
    px = np.array(image.pixels[:], dtype=np.float32).reshape(h, w, image.channels)[::-1]
    n = pow2(max(w, h), 16, max_size)
    ys = (np.arange(n) * h / n).astype(int)
    xs = (np.arange(n) * w / n).astype(int)
    sq = px[ys][:, xs]
    rgb = sq[..., :3] if sq.shape[2] >= 3 else np.repeat(sq[..., :1], 3, axis=2)
    if sq.shape[2] == 4 and sq[..., 3].min() < 0.95:
        zoxdds.save_argb(tex_dir, name, sq)
    else:
        zoxdds.save_dxt1(tex_dir, name, rgb)
    return os.path.join(tex_dir, name + '.dds')


def theme_texture(tex_dir, name, base_hex, var_hex=None, scale=24, size=256, tiles=0, seed=3):
    """texture procedurale tuilable : bruit fbm + carrelage / lames optionnels"""
    v = zoxdds.fbm(size, [scale, scale / 3, scale / 9], [0.6, 0.3, 0.1], seed)
    img = zoxdds.lerp_col(v, base_hex, var_hex or base_hex)
    if tiles:
        g = np.zeros((size, size))
        step = size // tiles
        g[::step, :] = 1
        g[:, ::step] = 1
        img = img * (1 - 0.35 * g[..., None])
    zoxdds.save_dxt1(tex_dir, name, img)
    return os.path.join(tex_dir, name + '.dds')


def sollumz_material(name, dds, shader='default.sps', emissive=None):
    m = shm.create_shader(shader)
    m.name = name
    img = bpy.data.images.load(dds, check_existing=True)
    img.name = os.path.splitext(os.path.basename(dds))[0]
    node = m.node_tree.nodes['DiffuseSampler']
    node.image = img
    node.texture_properties.embedded = True
    if emissive is not None and 'emissiveMultiplier' in m.node_tree.nodes:
        m.node_tree.nodes['emissiveMultiplier'].set_float(emissive)
    return m


# --------------------------------------------------------------------------- maillages
def finalize_mesh(ob):
    """jeu d'UV unique 'UVMap 0' + couleurs 'Color 0' / 'Color 1' blanches (attendus par les shaders Sollumz)"""
    me = ob.data
    if not me.uv_layers:
        box_uv(ob)
    while len(me.uv_layers) > 1:
        me.uv_layers.remove(me.uv_layers[-1])
    me.uv_layers[0].name = 'UVMap 0'
    for ca in list(me.color_attributes):
        me.color_attributes.remove(ca)
    for cname in ('Color 0', 'Color 1'):
        ca = me.color_attributes.new(cname, 'BYTE_COLOR', 'CORNER')
        for d in ca.data:
            d.color_srgb = (1, 1, 1, 1)


def box_uv(ob, size=1.0):
    """projection cubique (metres) pour les modeles sans UV (STL, PLY...)"""
    me = ob.data
    bm = bmesh.new()
    bm.from_mesh(me)
    uv = bm.loops.layers.uv.new('UVMap')
    for f in bm.faces:
        n = f.normal
        ax = max(range(3), key=lambda i: abs(n[i]))
        a, b = [i for i in range(3) if i != ax]
        for loop in f.loops:
            co = loop.vert.co
            loop[uv].uv = (co[a] / size, co[b] / size)
    bm.to_mesh(me)
    bm.free()


def join(objs, name):
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    ob = bpy.context.view_layer.objects.active
    ob.name = name
    return ob


def to_drawable(ob, name):
    finalize_mesh(ob)
    d = dh.convert_objs_to_single_drawable([ob])
    d.name = name
    return d


# --------------------------------------------------------------------------- collisions
def col_box(name, c, s, objs, mat_index=1):
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co = Vector((c[0] + v.co.x * s[0], c[1] + v.co.y * s[1], c[2] + v.co.z * s[2]))
    bm.to_mesh(me)
    bm.free()
    me.materials.append(cm.create_collision_material_from_index(mat_index))
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    objs.append(ob)
    return ob


def composite(objs):
    return bh.convert_objs_to_single_composite(objs, SollumType.BOUND_GEOMETRYBVH, 'General (Default)')


def mesh_collision(src, name, max_faces=2500):
    """collision fidele au modele : copie du maillage, decimee si trop lourde"""
    ob = src.copy()
    ob.data = src.data.copy()
    ob.name = name
    bpy.context.scene.collection.objects.link(ob)
    for mod in list(ob.modifiers):
        ob.modifiers.remove(mod)
    n = len(ob.data.polygons)
    if n > max_faces:
        md = ob.modifiers.new('dec', 'DECIMATE')
        md.ratio = max(0.02, max_faces / n)
        bpy.context.view_layer.objects.active = ob
        with bpy.context.temp_override(object=ob, active_object=ob):
            bpy.ops.object.modifier_apply(modifier=md.name)
    ob.data.materials.clear()
    ob.data.materials.append(cm.create_collision_material_from_index(1))
    for p in ob.data.polygons:
        p.material_index = 0
    return ob


# --------------------------------------------------------------------------- lumieres
def add_light(parent, loc, color=(1.0, 0.95, 0.88), intensity=2.0, falloff=8.0):
    ld = bpy.data.lights.new('zlight', 'POINT')
    ld.sollum_type = LightType.POINT
    lo = bpy.data.objects.new('zlight', ld)
    lo.sollum_type = SollumType.LIGHT
    bpy.context.scene.collection.objects.link(lo)
    lo.parent = parent
    lo.location = loc
    ld.color = color
    lp = ld.light_properties
    lp.intensity = intensity
    lp.falloff = falloff
    lp.falloff_exponent = 6.0
    lp.corona_size = 0.0
    lp.volume_intensity = 0.0
    lp.volume_outer_intensity = 0.0
    lp.volume_size_scale = 0.0
    ld.light_flags.total = '0'
    ld.time_flags.total = str(0xFFFFFF)
    lp.time_flags = 0xFFFFFF


# --------------------------------------------------------------------------- ytyp + export
def make_ytyp(drawable, name, lod=200.0, phys=True):
    scene = bpy.context.scene
    bpy.ops.sollumz.createytyp()
    ytyp = scene.ytyps[scene.ytyp_index]
    ytyp.name = name
    bpy.ops.object.select_all(action='DESELECT')
    drawable.select_set(True)
    bpy.context.view_layer.objects.active = drawable
    bpy.ops.sollumz.createarchetypefromselected()
    arch = ytyp.archetypes[0]
    arch.lod_dist = lod
    arch.hd_texture_dist = min(lod, 80.0)
    if phys:
        arch.physics_dictionary = name   # sans lui le jeu ignore la collision embarquee du ydr
    return arch


def export(out, ytyp=True):
    os.makedirs(out, exist_ok=True)
    bpy.ops.object.select_all(action='DESELECT')
    r = bpy.ops.sollumz.export_assets(
        directory=out, direct_export=True, use_custom_settings=True,
        target_formats={'NATIVE'}, target_versions={'GEN8'},
        limit_to_selected=False, export_ytyps=ytyp, export_ytyps_include='ALL',
        export_ymaps=False, export_ytds=False, apply_transforms=False,
    )
    files = sorted(os.listdir(out))
    print('EXPORT', r, files, flush=True)
    return files


def bbox(objs):
    """boite englobante calculee sur les VRAIS sommets (o.bound_box est un cache, faux apres data.transform)"""
    pts = []
    for o in objs:
        if o.type == 'MESH' and len(o.data.vertices):
            M = o.matrix_world
            pts.extend(M @ v.co for v in o.data.vertices)
        else:
            pts.extend(o.matrix_world @ Vector(c) for c in o.bound_box)
    lo = Vector([min(p[i] for p in pts) for i in range(3)])
    hi = Vector([max(p[i] for p in pts) for i in range(3)])
    return lo, hi
