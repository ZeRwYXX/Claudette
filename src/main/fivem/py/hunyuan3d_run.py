# Claudette - modelisation 3D par IA (haute qualite) : image -> modele 3D texture (.glb) avec Hunyuan3D-2 (Tencent)
# <env>\python.exe hunyuan3d_run.py config.json
#   config : { repo: dossier Hunyuan3D-2, image: png (detoure ou non), out: .glb, texture: true,
#              steps: 5, octree: 380, faces: 40000, seed: 1234, model: "tencent/Hunyuan3D-2", shape: "hunyuan3d-dit-v2-0-turbo" }
# Sorties : lignes "ETAPE ..." (avancement) puis "RESULT {json}".
# 12 Go de carte graphique : forme puis texture, l'une APRES l'autre (memoire liberee entre les deux).
import json, os, sys, time, gc

cfg = json.load(open(sys.argv[1], encoding='utf-8-sig'))


def step(t):
    print('ETAPE ' + t, flush=True)


def result(**kw):
    print('RESULT ' + json.dumps(kw), flush=True)


t0 = time.time()
try:
    sys.path.insert(0, cfg['repo'])
    import torch
    from PIL import Image
    device = 'cuda' if torch.cuda.is_available() else 'cpu'
    model = cfg.get('model') or 'tencent/Hunyuan3D-2'

    img = Image.open(cfg['image'])
    if img.mode != 'RGBA' or img.getextrema()[3][0] == 255:
        step('Detourage de l objet principal')
        from hy3dgen.rembg import BackgroundRemover
        img = BackgroundRemover()(img.convert('RGB'))
    img = img.convert('RGBA')

    step('Chargement du modele de forme')
    from hy3dgen.shapegen import Hunyuan3DDiTFlowMatchingPipeline, FloaterRemover, DegenerateFaceRemover, FaceReducer
    shape = Hunyuan3DDiTFlowMatchingPipeline.from_pretrained(model, subfolder=cfg.get('shape') or 'hunyuan3d-dit-v2-0-turbo', use_safetensors=True, device=device)
    try:
        shape.enable_flashvdm()
    except Exception:
        pass
    step('Modelisation de la forme')
    gen = torch.Generator(device=device).manual_seed(int(cfg.get('seed') or 1234))
    mesh = shape(image=img, num_inference_steps=int(cfg.get('steps') or 5), octree_resolution=int(cfg.get('octree') or 380),
                 num_chunks=20000, generator=gen, output_type='trimesh')[0]
    del shape
    gc.collect()
    if device == 'cuda':
        torch.cuda.empty_cache()

    step('Nettoyage du maillage')
    mesh = FloaterRemover()(mesh)
    mesh = DegenerateFaceRemover()(mesh)
    mesh = FaceReducer()(mesh, max_facenum=int(cfg.get('faces') or 40000))

    textured = False
    tex_error = ''
    if cfg.get('texture', True) and device == 'cuda':
        try:
            step('Chargement du modele de texture')
            from hy3dgen.texgen import Hunyuan3DPaintPipeline
            paint = Hunyuan3DPaintPipeline.from_pretrained(model, subfolder=cfg.get('paint') or 'hunyuan3d-paint-v2-0-turbo')
            try:
                paint.enable_model_cpu_offload()
            except Exception:
                pass
            step('Peinture de la texture (vues multiples)')
            mesh = paint(mesh, image=img)
            textured = True
            del paint
        except Exception as e:  # forme quand meme livree, sans texture
            tex_error = str(e)[-400:]
        gc.collect()
        torch.cuda.empty_cache()

    step('Export du modele')
    os.makedirs(os.path.dirname(os.path.abspath(cfg['out'])), exist_ok=True)
    mesh.export(cfg['out'])
    faces = int(len(mesh.faces)) if hasattr(mesh, 'faces') else 0
    result(ok=True, out=cfg['out'], faces=faces, textured=textured, tex_error=tex_error, device=device, seconds=round(time.time() - t0))
except Exception as e:
    import traceback
    traceback.print_exc()
    result(ok=False, error=str(e)[-600:])
    sys.exit(1)
