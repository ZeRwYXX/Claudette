# Outils communs des shells ZOX : DDS DXT1 (BC1) vectorise + bruits tuilables (numpy)
import os, struct
import numpy as np


def dxt1_level(img):
    h, w, _ = img.shape
    b = img.reshape(h // 4, 4, w // 4, 4, 3).transpose(0, 2, 1, 3, 4).reshape(-1, 16, 3)
    mean = b.mean(axis=1, keepdims=True)
    c = b - mean
    cov = np.einsum('nij,nik->njk', c, c)
    v = np.ones((b.shape[0], 3)) / np.sqrt(3)
    for _ in range(4):
        v = np.einsum('njk,nk->nj', cov, v)
        v /= np.linalg.norm(v, axis=1, keepdims=True) + 1e-9
    t = np.einsum('nij,nj->ni', c, v)
    lo, hi = t.min(axis=1), t.max(axis=1)
    inset = (hi - lo) / 16
    e0 = np.clip(mean[:, 0] + v * (hi - inset)[:, None], 0, 1)
    e1 = np.clip(mean[:, 0] + v * (lo + inset)[:, None], 0, 1)

    def q565(e):
        r = np.round(e[:, 0] * 31).astype(np.uint32)
        g = np.round(e[:, 1] * 63).astype(np.uint32)
        bb = np.round(e[:, 2] * 31).astype(np.uint32)
        return (r << 11) | (g << 5) | bb

    def dq(cv):
        return np.stack([((cv >> 11) & 31) / 31, ((cv >> 5) & 63) / 63, (cv & 31) / 31], axis=1)

    c0, c1 = q565(e0), q565(e1)
    swap = c0 < c1
    c0, c1 = np.where(swap, c1, c0), np.where(swap, c0, c1)
    same = c0 == c1
    p0, p1 = dq(c0), dq(c1)
    pal = np.stack([p0, p1, (2 * p0 + p1) / 3, (p0 + 2 * p1) / 3], axis=1)
    d = ((b[:, :, None, :] - pal[:, None, :, :]) ** 2).sum(axis=3)
    idx = d.argmin(axis=2).astype(np.uint32)
    idx[same] = 0
    bits = (idx << (2 * np.arange(16, dtype=np.uint32))).sum(axis=1).astype(np.uint32)
    out = np.zeros(b.shape[0], dtype=[('c0', '<u2'), ('c1', '<u2'), ('i', '<u4')])
    out['c0'], out['c1'], out['i'] = c0, c1, bits
    return out.tobytes()


def save_dxt1(out_dir, name, img):
    """img : (n, n, 3) float 0..1, ligne 0 = haut de l'image ; n puissance de 2, carre"""
    img = np.clip(np.asarray(img, dtype=np.float64)[..., :3], 0, 1)
    n = img.shape[0]
    levels = [img]
    while levels[-1].shape[0] > 4:
        a = levels[-1]
        levels.append((a[0::2, 0::2] + a[1::2, 0::2] + a[0::2, 1::2] + a[1::2, 1::2]) / 4)
    head = struct.pack('<4s7I44x', b'DDS ', 124, 0x1 | 0x2 | 0x4 | 0x1000 | 0x20000 | 0x80000, n, n, (n // 4) ** 2 * 8, 0, len(levels))
    pf = struct.pack('<2I4s5I', 32, 0x4, b'DXT1', 0, 0, 0, 0, 0)
    caps = struct.pack('<4I4x', 0x1000 | 0x400000 | 0x8, 0, 0, 0)
    with open(os.path.join(out_dir, name + '.dds'), 'wb') as f:
        f.write(head + pf + caps)
        for lv in levels:
            f.write(dxt1_level(lv))
    print('DDS', name, n)


def save_argb(out_dir, name, rgba):
    """DDS A8R8G8B8 non compresse + mips (textures avec transparence : verre)"""
    rgba = np.clip(np.asarray(rgba, dtype=np.float64), 0, 1)
    n = rgba.shape[0]
    levels = [rgba]
    while levels[-1].shape[0] > 4:
        a = levels[-1]
        levels.append((a[0::2, 0::2] + a[1::2, 0::2] + a[0::2, 1::2] + a[1::2, 1::2]) / 4)
    head = struct.pack('<4s7I44x', b'DDS ', 124, 0x1 | 0x2 | 0x4 | 0x8 | 0x1000 | 0x20000, n, n, n * 4, 0, len(levels))
    pf = struct.pack('<2I4s5I', 32, 0x41, b'\0\0\0\0', 32, 0x00FF0000, 0x0000FF00, 0x000000FF, 0xFF000000)
    caps = struct.pack('<4I4x', 0x1000 | 0x400000 | 0x8, 0, 0, 0)
    with open(os.path.join(out_dir, name + '.dds'), 'wb') as f:
        f.write(head + pf + caps)
        for lv in levels:
            f.write((lv * 255 + 0.5).astype(np.uint8)[..., [2, 1, 0, 3]].tobytes())
    print('DDS', name, n, 'ARGB')


def noise(n, scale, seed):
    """bruit tuilable 0..1 (bruit blanc filtre en frequence)"""
    w = np.random.default_rng(seed).standard_normal((n, n))
    f = np.fft.fftfreq(n)
    fx, fy = np.meshgrid(f, f)
    v = np.real(np.fft.ifft2(np.fft.fft2(w) * np.exp(-(fx ** 2 + fy ** 2) * (n / scale) ** 2)))
    v -= v.min()
    return v / max(v.max(), 1e-6)


def fbm(n, scales, weights, seed=0):
    v = sum(noise(n, s, seed + i) * w for i, (s, w) in enumerate(zip(scales, weights)))
    v -= v.min()
    return v / max(v.max(), 1e-6)


def col(hexc):
    return np.array([int(hexc[i:i + 2], 16) / 255 for i in (1, 3, 5)])


def lerp_col(v, c0, c1):
    return col(c0) + (col(c1) - col(c0)) * v[..., None]


def normal_from_height(hgt, strength=4.0):
    """normal map (convention DirectX, Y vers le bas) depuis une hauteur tuilable"""
    dx = (np.roll(hgt, -1, axis=1) - np.roll(hgt, 1, axis=1)) * strength
    dy = (np.roll(hgt, -1, axis=0) - np.roll(hgt, 1, axis=0)) * strength
    nz = np.ones_like(hgt)
    l = np.sqrt(dx * dx + dy * dy + nz * nz)
    return np.dstack([(-dx / l) * 0.5 + 0.5, (dy / l) * 0.5 + 0.5, (nz / l) * 0.5 + 0.5])
