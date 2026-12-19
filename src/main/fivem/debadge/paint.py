"""paint.py — Efface la zone d'un logo dans un ATLAS (logo mélangé à d'autres pièces) sans vider toute la texture.

Entrée : un .dds exporté par CodeWalker (DDSIO.GetDDSFile), lu par Pillow (BC1 à BC7).
  - chaque zone est peinte avec la couleur VOISINE dominante (sur une carte de normales : (128,128,255)) ;
  - flanc de pneu (« ring ») : le texte est courbe → on peint tout l'ANNEAU du flanc qui contient la zone,
    pas un rectangle ;
  - les mipmaps sont régénérés ; chaque niveau est encodé en DXT1 (opaque, si l'original était DXT1) ou DXT5
    avec Pillow, puis un en-tête DDS avec le bon nombre de mips est écrit. BC7 (que Pillow n'écrit pas) → DXT5.
Usage : python paint.py job.json     (job : {"in", "out", "zones": [[x1,y1,x2,y2] en pixels], "ring": bool, "kind"})
Sortie : une ligne JSON {"ok": true, "w", "h", "format", "levels"} ou {"ok": false, "error"}.
"""
import io
import json
import math
import struct
import sys
from collections import Counter

from PIL import Image


def dominant(img, box, pad):
    """Couleur dominante de l'anneau autour de la zone (pas la moyenne : un voisin coloré ne doit pas teinter le fond)."""
    w, h = img.size
    x1, y1, x2, y2 = box
    px = img.load()
    votes = Counter()
    sums = {}
    step = max(1, (2 * pad + (x2 - x1) + (y2 - y1)) // 400)
    for y in range(max(0, y1 - pad), min(h, y2 + pad), step):
        for x in range(max(0, x1 - pad), min(w, x2 + pad), step):
            if x1 <= x < x2 and y1 <= y < y2:
                continue
            c = px[x, y]
            k = (c[0] >> 4, c[1] >> 4, c[2] >> 4, c[3] >> 4)
            votes[k] += 1
            s = sums.setdefault(k, [0, 0, 0, 0])
            for i in range(4):
                s[i] += c[i]
    if not votes:
        return (0, 0, 0, 0)
    k, n = votes.most_common(1)[0]
    return tuple(round(v / n) for v in sums[k])


def paint_box(img, box, color):
    x1, y1, x2, y2 = box
    img.paste(Image.new("RGBA", (max(1, x2 - x1), max(1, y2 - y1)), color), (x1, y1))


def paint_ring(img, box, kind):
    """Anneau du flanc (centre de la texture) couvrant la zone du texte, peint en entier."""
    w, h = img.size
    cx, cy = w / 2.0, h / 2.0
    x1, y1, x2, y2 = box
    corners = [(x1, y1), (x2, y1), (x1, y2), (x2, y2), ((x1 + x2) / 2, y1), ((x1 + x2) / 2, y2), (x1, (y1 + y2) / 2), (x2, (y1 + y2) / 2)]
    ds = [math.hypot(x - cx, y - cy) for x, y in corners]
    # la zone contient-elle le centre ? alors l'anneau part du centre
    rmin = 0 if (x1 <= cx <= x2 and y1 <= cy <= y2) else min(ds)
    rmax = max(ds)
    pad = max(2, int(min(w, h) * 0.01))
    rmin = max(0, rmin - pad)
    rmax = rmax + pad
    # garde-fou : un anneau qui couvrirait plus de 60 % de la texture n'est pas un flanc → rectangle seulement
    if math.pi * (min(rmax, max(w, h)) ** 2 - rmin ** 2) > 0.6 * w * h:
        return False
    px = img.load()
    if kind == "normal":
        color = (128, 128, 255, 255)
    else:
        # couleur dominante juste à l'extérieur et à l'intérieur de l'anneau
        votes = Counter()
        sums = {}
        for a in range(0, 360, 2):
            for r in (rmin - pad, rmax + pad):
                if r <= 0:
                    continue
                x = int(cx + r * math.cos(math.radians(a)))
                y = int(cy + r * math.sin(math.radians(a)))
                if 0 <= x < w and 0 <= y < h:
                    c = px[x, y]
                    k = (c[0] >> 4, c[1] >> 4, c[2] >> 4, c[3] >> 4)
                    votes[k] += 1
                    s = sums.setdefault(k, [0, 0, 0, 0])
                    for i in range(4):
                        s[i] += c[i]
        if votes:
            k, n = votes.most_common(1)[0]
            color = tuple(round(v / n) for v in sums[k])
        else:
            color = px[0, 0]
    r2min, r2max = rmin * rmin, rmax * rmax
    for y in range(h):
        dy = (y - cy) ** 2
        if dy > r2max:
            continue
        for x in range(w):
            d = (x - cx) ** 2 + dy
            if r2min <= d <= r2max:
                px[x, y] = color
    return True


def encode_level(im, fmt):
    b = io.BytesIO()
    if fmt == "RGBA":
        im.save(b, "DDS")  # A8R8G8B8 non compressé (masques BGRA)
    else:
        im.save(b, "DDS", pixel_format=fmt)
    data = b.getvalue()
    off = 128 + (20 if data[84:88] == b"DX10" else 0)
    return data[:off], data[off:]


def main():
    job = json.load(open(sys.argv[1], encoding="utf-8"))
    src = Image.open(job["in"])
    src_fourcc = open(job["in"], "rb").read(88)[84:88]
    img = src.convert("RGBA")
    w, h = img.size
    kind = job.get("kind", "diffuse")
    for z in job.get("zones", []):
        box = [max(0, min(w, int(round(z[0])))), max(0, min(h, int(round(z[1])))), max(0, min(w, int(round(z[2])))), max(0, min(h, int(round(z[3]))))]
        if box[2] <= box[0] or box[3] <= box[1]:
            continue
        if job.get("ring") and paint_ring(img, box, kind):
            pass
        else:
            pad = max(3, int(min(w, h) * 0.02))
            color = (128, 128, 255, 255) if kind == "normal" else dominant(img, box, pad)
            paint_box(img, box, color)
    has_alpha = img.getextrema()[3][0] < 250
    if src_fourcc == b"\0\0\0\0":
        fmt = "RGBA"  # texture non compressée : on la garde non compressée (pas de perte, toutes tailles)
    else:
        fmt = "DXT1" if (src_fourcc == b"DXT1" and not has_alpha) else "DXT5"  # BC7 & co → DXT5
    # chaîne de mips régénérée (jusqu'à 4 px en DXT : taille de bloc ; jusqu'à 1 px en non compressé)
    stop = 1 if fmt == "RGBA" else 4
    levels = []
    cur = img
    lw, lh = w, h
    while True:
        levels.append(cur)
        if min(lw, lh) <= stop:
            break
        lw, lh = max(1, lw // 2), max(1, lh // 2)
        cur = img.resize((lw, lh), Image.LANCZOS)
    header = None
    body = []
    for lv in levels:
        hd, data = encode_level(lv, fmt)
        if header is None:
            header = bytearray(hd)
        body.append(data)
    # en-tête DDS : flag MIPMAPCOUNT + nombre de mips + caps COMPLEX|MIPMAP
    flags = struct.unpack_from("<I", header, 8)[0] | 0x20000
    struct.pack_into("<I", header, 8, flags)
    struct.pack_into("<I", header, 28, len(levels))
    if fmt == "RGBA":
        struct.pack_into("<I", header, 20, w * 4)  # pitch du niveau 0
    caps = struct.unpack_from("<I", header, 108)[0] | 0x400008 | 0x1000
    struct.pack_into("<I", header, 108, caps)
    with open(job["out"], "wb") as f:
        f.write(bytes(header))
        for d in body:
            f.write(d)
    # contrôle : le DDS écrit se relit
    chk = Image.open(job["out"])
    chk.load()
    print(json.dumps({"ok": True, "w": w, "h": h, "format": fmt, "levels": len(levels), "src": src_fourcc.decode("latin1")}))


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # noqa
        print(json.dumps({"ok": False, "error": f"{type(e).__name__}: {e}"}))
        sys.exit(1)
