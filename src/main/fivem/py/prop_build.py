# ZOX DevStudio - PROPS : modele 3D (skp, obj, fbx, stl, glb/gltf, ply, dae, blend) -> props FiveM (.ydr + .ytyp)
# blender -b --python prop_build.py -- config.json
#   config : { src, name, out, tex, scale, collision: mesh|box|none, skppy, max_tex }
import os, sys, math, hashlib
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from zoxcommon import *  # noqa

cfg = config()
SRC, NAME, OUT, TEX = cfg['src'], cfg['name'], cfg['out'], cfg['tex']
SCALE = float(cfg.get('scale') or 1.0)
COL = cfg.get('collision', 'mesh')
os.makedirs(OUT, exist_ok=True)
os.makedirs(TEX, exist_ok=True)
clear()


# --------------------------------------------------------------------------- SketchUp -> OBJ (+ couleurs .mtl)
def skp_to_obj(src, skppy_dir, out_obj):
    sys.path.insert(0, skppy_dir)
    import skppy
    IN = 0.0254
    model = skppy.load(src)
    root = model.to_scene()

    def mat4(t):
        R = np.array(t[0:9], float).reshape(3, 3)
        M = np.eye(4)
        M[:3, :3] = R
        M[:3, 3] = t[9:12]
        s = t[12] if len(t) > 12 and t[12] else 1.0
        return M / s if s != 1.0 else M

    verts, faces, mats, fuvs = [], [], [], []
    clean = lambda s: ''.join(ch if ch.isalnum() or ch in '_-' else '_' for ch in str(s)) or 'default'

    def walk(node, M, inherited):
        # SketchUp : une face sans matiere prend celle du groupe / composant peint le plus proche
        here = node.material_name or inherited
        M2 = M @ mat4(node.transform)
        if node.mesh is not None:
            im = node.mesh.to_indexed(merge_vertices=True, triangulate=True)
            base = len(verts)
            for p in im.vertex_positions:
                q = M2 @ np.array([p[0], p[1], p[2], 1.0])
                verts.append(q[:3] * IN)
            uvl = getattr(im, 'face_uvs', None) or [None] * len(im.faces)
            for f, mn, uv in zip(im.faces, im.face_material_names, uvl):
                faces.append([base + i for i in f])
                mats.append(clean(mn or here or 'default'))
                # UV SketchUp en fractions de tuile (se repetent a chaque entier) : GTA repete aussi les textures
                fuvs.append(uv if uv is not None and len(uv) == len(f) else None)
        for c in node.children:
            walk(c, M2, here)

    walk(root, np.eye(4), None)

    # matieres : couleur + image de texture integree au .skp (extraite a cote de l'OBJ)
    info = {}
    for i, m in enumerate(getattr(model, 'materials', None) or []):
        try:
            col = (m.color.r / 255, m.color.g / 255, m.color.b / 255)
        except Exception:
            col = (0.75, 0.75, 0.75)
        img = None
        t = getattr(m, 'texture', None)
        data = getattr(t, 'data', None) if t is not None else None
        if data:
            ext = '.png' if data[:4] == b'\x89PNG' else '.jpg' if data[:2] == b'\xff\xd8' else '.bmp' if data[:2] == b'BM' \
                else '.tga' if (t.filename or '').lower().endswith('.tga') else os.path.splitext(t.filename or '')[1].lower() or '.png'
            img = os.path.join(os.path.dirname(out_obj), '%s_tex%d%s' % (NAME, i, ext))
            with open(img, 'wb') as fh:
                fh.write(data)
        info[clean(m.name)] = (col, img)

    used = sorted(set(mats))
    mtl = out_obj[:-4] + '.mtl'
    with open(mtl, 'w') as f:
        for n in used:
            col, img = info.get(n, ((0.75, 0.75, 0.75), None))
            f.write('newmtl %s\nKd %.4f %.4f %.4f\n' % (n, col[0], col[1], col[2]))
            if img:
                f.write('map_Kd %s\n' % os.path.basename(img))
            f.write('\n')
    textured = {n for n in used if info.get(n, (None, None))[1]}
    with open(out_obj, 'w') as f:
        f.write('mtllib %s\n' % os.path.basename(mtl))
        for v in verts:
            f.write('v %.5f %.5f %.5f\n' % tuple(v))
        vt = 0
        cur = None
        for fa, mn, uv in zip(faces, mats, fuvs):
            if mn != cur:
                f.write('usemtl %s\n' % mn)
                cur = mn
            if uv is not None and mn in textured:
                for u, v in uv:
                    f.write('vt %.6f %.6f\n' % (u, v))
                f.write('f ' + ' '.join('%d/%d' % (i + 1, vt + k + 1) for k, i in enumerate(fa)) + '\n')
                vt += len(fa)
            else:
                f.write('f ' + ' '.join(str(i + 1) for i in fa) + '\n')
    print('SKP', len(verts), 'sommets', len(faces), 'faces', len(used), 'materiaux,', len(textured), 'texture(s) image,',
          sum(1 for u, m in zip(fuvs, mats) if u is not None and m in textured), 'faces texturees', flush=True)
    return out_obj


ext = os.path.splitext(SRC)[1].lower()
src = SRC
if ext == '.skp':
    if not cfg.get('skppy') or not os.path.isdir(cfg['skppy']):
        fail('Lecteur SketchUp (skppy) introuvable')
    src = skp_to_obj(SRC, cfg['skppy'], os.path.join(TEX, NAME + '_src.obj'))
    ext = '.obj'

# --------------------------------------------------------------------------- import
try:
    if ext == '.obj':
        bpy.ops.wm.obj_import(filepath=src, forward_axis='Y', up_axis='Z')
    elif ext == '.stl':
        bpy.ops.wm.stl_import(filepath=src)
    elif ext == '.ply':
        bpy.ops.wm.ply_import(filepath=src)
    elif ext == '.fbx':
        bpy.ops.import_scene.fbx(filepath=src)
    elif ext in ('.glb', '.gltf'):
        bpy.ops.import_scene.gltf(filepath=src)
    elif ext == '.dae':
        bpy.ops.wm.collada_import(filepath=src)
    elif ext == '.blend':
        with bpy.data.libraries.load(src, link=False) as (data_from, data_to):
            data_to.objects = data_from.objects
        for o in data_to.objects:
            if o is not None:
                bpy.context.scene.collection.objects.link(o)
    else:
        fail('Format non supporte : %s (skp, obj, fbx, stl, glb, gltf, ply, dae, blend)' % ext)
except Exception as e:
    fail('Import impossible : %s' % e)

meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
if not meshes:
    fail('Aucun maillage dans le fichier')

# appliquer les transformations, joindre
for o in meshes:
    o.data = o.data.copy()
    o.data.transform(o.matrix_world)
    o.matrix_world = Matrix.Identity(4)
    o.parent = None
for o in list(bpy.context.scene.objects):
    if o.type != 'MESH':
        bpy.data.objects.remove(o)
model = join(meshes, NAME)
if SCALE != 1.0:
    lo0, hi0 = bbox([model])
    big0 = max(hi0 - lo0)
    if big0 * SCALE < 0.05 or big0 * SCALE > 300:
        # garde-fou : une echelle qui rend le props microscopique (ou geant) est ignoree
        print('ATTENTION : echelle x%g ignoree (le props ferait %.3f m) : taille d\'origine conservee' % (SCALE, big0 * SCALE), flush=True)
        SCALE = 1.0
    else:
        model.data.transform(Matrix.Scale(SCALE, 4))
        model.data.update()

# taille cible demandee (hauteur ou plus grande dimension, en metres), sinon garde-fou par type d'objet
AUTO = None
lo0, hi0 = bbox([model])
dims0 = hi0 - lo0
fit = 1.0
if float(cfg.get('height') or 0) > 0 and dims0.z > 1e-4:
    fit = float(cfg['height']) / dims0.z
elif float(cfg.get('size') or 0) > 0 and max(dims0) > 1e-4:
    fit = float(cfg['size']) / max(dims0)
elif cfg.get('expect') and dims0.z > 1e-4:
    ex = cfg['expect']
    if not (ex['min'] <= dims0.z <= ex['max']):
        fit = ex['typical'] / dims0.z
        AUTO = {'kind': ex['kind'], 'from': round(dims0.z, 2), 'to': ex['typical']}
        print('ECHELLE AUTO : %s de %.2f m de haut -> %.2f m (x%.3f)' % (ex['kind'], dims0.z, ex['typical'], fit), flush=True)
if abs(fit - 1.0) > 1e-6:
    model.data.transform(Matrix.Scale(fit, 4))
    model.data.update()
    SCALE = SCALE * fit

# origine : centre du dessous (le props se pose au sol)
lo, hi = bbox([model])
model.data.transform(Matrix.Translation(Vector((-(lo.x + hi.x) / 2, -(lo.y + hi.y) / 2, -lo.z))))
model.data.update()

# Allegement : fusion des faces coplanaires (SketchUp decoupe chaque surface plane en dizaines de triangles),
# puis reduction si le modele reste trop lourd (GTA : ~65 000 sommets max par geometrie).
def apply_mod(ob, md):
    bpy.context.view_layer.objects.active = ob
    with bpy.context.temp_override(object=ob, active_object=ob):
        bpy.ops.object.modifier_apply(modifier=md.name)

n0 = len(model.data.polygons)
if n0 > 4000:
    md = model.modifiers.new('plan', 'DECIMATE')
    md.decimate_type = 'DISSOLVE'
    md.angle_limit = math.radians(1.0)
    md.delimit = {'MATERIAL'}
    apply_mod(model, md)
    tri = model.modifiers.new('tri', 'TRIANGULATE')
    tri.quad_method, tri.ngon_method = 'BEAUTY', 'CLIP'
    apply_mod(model, tri)
    print('ALLEGEMENT faces coplanaires', n0, '->', len(model.data.polygons), flush=True)
# ~2,9 sommets exportes par triangle (normales par face) ; x2 si faces doublees -> rester sous 60 000 sommets
BUDGET = 9500 if (cfg.get('double_sided') is not False and os.path.splitext(SRC)[1].lower() in ('.skp', '.stl', '.ply', '.dae')) else 19000
if len(model.data.polygons) > BUDGET:
    md = model.modifiers.new('dec', 'DECIMATE')
    md.ratio = BUDGET / len(model.data.polygons)
    apply_mod(model, md)
    print('ALLEGEMENT reduction ->', len(model.data.polygons), flush=True)
model.data.update()

# Faces doublees : les modeles SketchUp (et souvent STL) ont des faces simple face mal orientees ;
# GTA n'affiche que le recto -> trous / props invisible. On ajoute le verso de chaque face.
DOUBLE = cfg.get('double_sided')
if DOUBLE is None:
    DOUBLE = os.path.splitext(SRC)[1].lower() in ('.skp', '.stl', '.ply', '.dae')
if DOUBLE:
    bm = bmesh.new()
    bm.from_mesh(model.data)
    orig = list(bm.faces)
    uv = bm.loops.layers.uv.active
    for f in orig:
        vs = [l.vert for l in f.loops][::-1]
        uvs = [tuple(l[uv].uv) for l in f.loops][::-1] if uv else None
        try:
            nf = bm.faces.new([bm.verts.new(v.co) for v in vs])
        except ValueError:
            continue
        nf.material_index = f.material_index
        if uv:
            for loop, t in zip(nf.loops, uvs):
                loop[uv].uv = t
    bm.to_mesh(model.data)
    bm.free()
    model.data.update()
    print('FACES DOUBLEES', len(orig), '->', len(model.data.polygons), flush=True)
lo, hi = bbox([model])
size = hi - lo
print('TAILLE (m)', tuple(round(v, 3) for v in size), 'faces', len(model.data.polygons), flush=True)
if max(size) > 60:
    print('ATTENTION : modele de plus de 60 m, verifie l\'echelle (cm/mm ?)', flush=True)
if max(size) < 0.02:
    print('ATTENTION : modele minuscule, verifie l\'echelle', flush=True)

# --------------------------------------------------------------------------- materiaux -> shaders Sollumz
def base_color(mat):
    if mat is None:
        return (0.75, 0.75, 0.75), None
    img = None
    col = tuple(mat.diffuse_color[:3])
    if mat.use_nodes and mat.node_tree:
        for n in mat.node_tree.nodes:
            if n.type == 'BSDF_PRINCIPLED':
                inp = n.inputs.get('Base Color')
                if inp is not None:
                    col = tuple(inp.default_value[:3])
                    for link in inp.links:
                        if link.from_node.type == 'TEX_IMAGE' and link.from_node.image:
                            img = link.from_node.image
            if n.type == 'TEX_IMAGE' and n.image and img is None:
                img = n.image
    return col, img


from collections import Counter as _C
_use = _C(p.material_index for p in model.data.polygons)
for i, slot in enumerate(model.material_slots or [None]):
    _m = slot.material if slot else None
    print('MATERIAU', i, _m.name if _m else None, 'faces', _use.get(i, 0), 'couleur', tuple(round(c, 3) for c in base_color(_m)[0]), flush=True)

new_mats = []
TEXTURED = 0
for i, slot in enumerate(model.material_slots or [None]):
    mat = slot.material if slot else None
    col, img = base_color(mat)
    key = '%s_m%d' % (NAME, i)
    dds = None
    if img is not None:
        try:
            img.reload()
            dds = image_to_dds(TEX, key, img, int(cfg.get('max_tex') or 1024))
            TEXTURED += 1
        except Exception as e:
            print('texture ignoree', img.name, e, flush=True)
    if dds is None:
        dds = solid_texture(TEX, key, col, 16)
    new_mats.append(sollumz_material(key, dds))

# remplacement slot par slot (materials.clear() remet tous les indices de faces a 0 -> une seule couleur en jeu)
if len(model.data.materials) == 0:
    model.data.materials.append(new_mats[0])
for i, m in enumerate(new_mats):
    model.data.materials[i] = m
_use2 = _C(p.material_index for p in model.data.polygons)
print('INDICES APRES', dict(_use2), flush=True)

drawable = to_drawable(model, NAME)

# --------------------------------------------------------------------------- collision
if COL != 'none':
    objs = []
    if COL == 'box' or len(model.data.polygons) > 20000:
        c = (lo + hi) / 2
        col_box(NAME + '_cbox', (c.x, c.y, c.z), (max(size.x, 0.05), max(size.y, 0.05), max(size.z, 0.05)), objs)
    else:
        objs.append(mesh_collision(model, NAME + '_cmesh'))
    comp = composite(objs)
    comp.name = NAME + '.col'
    comp.parent = drawable

lod = max(80.0, min(600.0, max(size) * 25))
make_ytyp(drawable, NAME, lod=lod, phys=COL != 'none')
files = export(OUT)
result(ok=True, name=NAME, size=[round(v, 3) for v in size], faces=len(model.data.polygons), materials=len(new_mats),
       textures=TEXTURED, collision=COL, files=files, scale=SCALE, auto=AUTO)
