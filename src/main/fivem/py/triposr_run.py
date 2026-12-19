# Claudette - modelisation 3D par IA : image (fond transparent) -> maillage colore (.ply) avec TripoSR (MIT)
# <venv>\python.exe triposr_run.py config.json
#   config : { src: dossier TripoSR-main, weights: dossier (config.yaml + model.ckpt), image: png RGBA, out: .ply, resolution: 256 }
# Sorties : lignes "ETAPE ..." (avancement) puis "RESULT {json}".
import json, os, sys, time, types, inspect

cfg = json.load(open(sys.argv[1], encoding='utf-8'))


def step(t):
    print('ETAPE ' + t, flush=True)


def result(**kw):
    print('RESULT ' + json.dumps(kw), flush=True)


try:
    import numpy as np
    import torch
    from PIL import Image
    from skimage import measure

    # --- remplacements sans compilation : torchmcubes (extension CUDA) -> scikit-image ; rembg -> inutile (image deja detouree)
    def _mc(vol, thr):
        v = vol.detach().float().cpu().numpy()
        if not (v.min() < thr < v.max()):
            raise RuntimeError('aucune surface trouvee : objet non reconnu dans l\'image')
        verts, faces, _n, _ = measure.marching_cubes(v, thr)
        verts = np.ascontiguousarray(verts[:, ::-1])          # meme convention que torchmcubes (x = dernier axe)
        return torch.from_numpy(verts.astype(np.float32)), torch.from_numpy(faces.astype(np.int64))
    m = types.ModuleType('torchmcubes'); m.marching_cubes = _mc; sys.modules['torchmcubes'] = m
    r = types.ModuleType('rembg'); r.new_session = lambda *a, **k: None; r.remove = lambda img, *a, **k: img; sys.modules['rembg'] = r

    sys.path.insert(0, cfg['src'])
    from tsr.system import TSR
    from tsr.utils import resize_foreground

    dev = 'cuda:0' if torch.cuda.is_available() else 'cpu'
    step('chargement du modele TripoSR (%s)' % ('carte graphique' if dev != 'cpu' else 'processeur, plus lent'))
    t0 = time.time()
    model = TSR.from_pretrained(cfg['weights'], config_name='config.yaml', weight_name='model.ckpt')
    model.renderer.set_chunk_size(8192 if dev != 'cpu' else 2048)
    model.to(dev)

    img = Image.open(cfg['image']).convert('RGBA')
    img = resize_foreground(img, 0.85)
    a = np.asarray(img).astype(np.float32) / 255.0
    a = a[:, :, :3] * a[:, :, 3:4] + (1 - a[:, :, 3:4]) * 0.5
    img = Image.fromarray((a * 255.0).astype(np.uint8))

    step('reconstruction 3D')
    with torch.no_grad():
        codes = model([img], device=dev)
        step('extraction du maillage')
        params = inspect.signature(model.extract_mesh).parameters
        kw = {'resolution': int(cfg.get('resolution', 256))}
        if 'has_vertex_color' in params:
            kw['has_vertex_color'] = True
        mesh = model.extract_mesh(codes, **kw)[0]
    os.makedirs(os.path.dirname(cfg['out']) or '.', exist_ok=True)
    mesh.export(cfg['out'])
    result(ok=True, out=cfg['out'], vertices=int(len(mesh.vertices)), faces=int(len(mesh.faces)), device=dev, seconds=round(time.time() - t0))
except Exception as e:  # erreur lisible pour l'agent
    import traceback
    traceback.print_exc()
    result(ok=False, error='%s: %s' % (type(e).__name__, e))
    sys.exit(1)
