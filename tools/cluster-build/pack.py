#!/usr/bin/env python3
"""Packs export_layers.js output into the car app's assets (native/ker-cluster/assets) and the PC preview's data.

  python3 tools/cluster-build/pack.py [OUT_DIR] [--etc2 PATH/TO/etc2_encode.py]

etc2_encode.py is cluster-render's encoder (robertnisipeanu/idrive-apps, native/cluster-render/tools/etc2_test,
GPL-3.0, used here as a build tool only; not shipped). Default: ../robertnisipeanu/idrive-apps next to this repo.
"""
import base64, gzip, json, os, subprocess, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
args = [a for a in sys.argv[1:] if not a.startswith('--')]
OUT = os.path.abspath(args[0]) if args else os.path.join(HERE, 'out')
ETC2 = os.path.join(ROOT, '..', 'robertnisipeanu', 'idrive-apps', 'native', 'cluster-render', 'tools', 'etc2_test', 'etc2_encode.py')
if '--etc2' in sys.argv: ETC2 = sys.argv[sys.argv.index('--etc2') + 1]
APP = os.path.join(ROOT, 'native', 'ker-cluster')
ASSETS = APP   # flat: the Store installs a component's files by name, no folders
PREV = os.path.join(HERE, 'preview-data')
os.makedirs(ASSETS, exist_ok=True); os.makedirs(PREV, exist_ok=True)

K = 0.4905
WIN = dict(x=550, y=214, w=506, h=304, c=15)   # must match fx.js (v5) and carplay-map's --rect


def load(n):
    return np.array(Image.open(os.path.join(OUT, n + '.png')).convert('RGBA'))


def alpha(n):
    return load(n)[..., 3].astype(np.float32) / 255.0


def win_poly(inset=0.0):
    x0, y0, x1, y1, c = WIN['x'], WIN['y'], WIN['x'] + WIN['w'], WIN['y'] + WIN['h'], WIN['c']
    pts = [(x0 + c, y0), (x1, y0), (x1, y1 - c / K), (x1 - c, y1), (x0, y1), (x0, y0 + c / K)]
    if not inset: return pts
    # convex polygon, clockwise on screen: move every edge inwards, intersect neighbours
    n = len(pts); lines = []
    for i in range(n):
        (ax, ay), (bx, by) = pts[i], pts[(i + 1) % n]
        dx, dy = bx - ax, by - ay; L = (dx * dx + dy * dy) ** .5; nx, ny = -dy / L, dx / L   # inward for clockwise (y down)
        lines.append(((ax + nx * inset, ay + ny * inset), (dx, dy)))
    out = []
    for i in range(n):
        (p1, d1), (p2, d2) = lines[i - 1], lines[i]
        den = d1[0] * d2[1] - d1[1] * d2[0]
        t = ((p2[0] - p1[0]) * d2[1] - (p2[1] - p1[1]) * d2[0]) / den
        out.append((p1[0] + d1[0] * t, p1[1] + d1[1] * t))
    return out


def poly_mask(pts, w=1920, h=720, ss=4):
    im = Image.new('L', (w * ss, h * ss), 0)
    ImageDraw.Draw(im).polygon([(x * ss, y * ss) for x, y in pts], fill=255)
    return np.array(im.resize((w, h), Image.BOX)).astype(np.float32) / 255.0


def etc2(rgba, name):
    """rgba (H, W, 4) uint8, W and H multiples of 4 -> assets/<name>.etc2, and the decoded picture for the preview."""
    h, w, _ = rgba.shape
    raw = os.path.join(OUT, name + '.rgba'); enc = os.path.join(ASSETS, name + '.etc2'); dec = os.path.join(OUT, name + '.dec.rgba')
    rgba.tofile(raw)
    subprocess.check_call([sys.executable, '-I', ETC2, 'encode', raw, str(w), str(h), enc])
    subprocess.check_call([sys.executable, '-I', ETC2, 'decode', enc, str(w), str(h), dec])
    d = np.fromfile(dec, np.uint8).reshape(h, w, 4)
    Image.fromarray(d).save(os.path.join(PREV, name + '.png'))
    print('  %s: %dx%d etc2rgba, %d bytes' % (name, w, h, os.path.getsize(enc)))
    return {'file': name + '.etc2', 'format': 'etc2rgba', 'w': w, 'h': h}


def raw8(arr, name, fmt):
    """uint8 (H, W, 4) rgba8 or (H, W) r8 -> assets/<name>.<fmt>.gz, and a PNG for the preview."""
    h, w = arr.shape[:2]
    with gzip.open(os.path.join(ASSETS, name + '.' + fmt + '.gz'), 'wb', 9) as f: f.write(arr.tobytes())
    Image.fromarray(arr if fmt == 'rgba8' else np.stack([arr] * 3 + [np.full_like(arr, 255)], -1)).save(os.path.join(PREV, name + '.png'))
    print('  %s: %dx%d %s' % (name, w, h, fmt))
    return {'file': name + '.' + fmt + '.gz', 'format': fmt, 'w': w, 'h': h}


def rect_of(x0, y0, x1, y1):
    x0 = int(np.floor(x0 / 4) * 4); y0 = int(np.floor(y0 / 4) * 4)
    w = int(np.ceil((x1 + 1 - x0) / 4) * 4); h = int(np.ceil((y1 + 1 - y0) / 4) * 4)
    return [x0, y0, min(w, 1920 - x0), min(h, 720 - y0)]


def bbox(a, thr=1 / 255.0):
    ys, xs = np.nonzero(a > thr)
    return xs.min(), ys.min(), xs.max(), ys.max()


def crop(a, r):
    return a[r[1]:r[1] + r[3], r[0]:r[0] + r[2]]


def u8(a):
    return np.clip(np.round(a * 255), 0, 255).astype(np.uint8)


def mean_rgb(n):
    a = load(n).astype(np.float32); w = a[..., 3] / 255.0
    return [round(float((a[..., i] * w).sum() / max(w.sum(), 1e-6)) / 255.0, 4) for i in range(3)]


exp = json.load(open(os.path.join(OUT, 'export.json')))
L = {'version': 1, 'K': K, 'window': WIN, 'windowPoly': [list(map(lambda v: round(v, 2), p)) for p in win_poly()], 'assets': {}, 'layers': {}}

print('base')
base = load('base')
hole = poly_mask(win_poly(1.6))
base[..., 3] = u8((base[..., 3] / 255.0) * (1 - hole))
base[..., :3] = (base[..., :3] * (1 - hole[..., None])).astype(np.uint8)
L['assets']['base'] = etc2(base, 'base')

# ---- plate (speed in comfort): fill, label glow, hatch highlight, ticks turning black; needle sweeps up the slant
PLATE_Y0, PLATE_STEP = 609.8, 63.105     # fill bottom, px per scale index (8 steps)
BAND_Y0, BAND_STEP = 569.8, 53.106
npl = alpha('needle_plate'); nb_pl = bbox(npl)
nbd = alpha('needle_band'); nb_bd = bbox(nbd)
def sweep(b, steps):
    dy = -8 * steps; dx = -K * dy
    return (min(b[0], b[0] + dx), min(b[1], b[1] + dy), max(b[2], b[2] + dx), max(b[3], b[3] + dy))
fill_p, glow_p, hh, ticks = alpha('m_plate_fill'), alpha('m_glow_plate'), alpha('m_hatch_hi'), alpha('m_plate_ticks')
hh = hh * (np.array(Image.fromarray(u8(fill_p)).filter(ImageFilter.MaxFilter(9))) / 255.0)   # inside the plate only
bbs = [bbox(fill_p), bbox(glow_p), bbox(ticks), sweep(nb_pl, PLATE_STEP)]
rp = rect_of(min(b[0] for b in bbs), min(b[1] for b in bbs), max(b[2] for b in bbs), max(b[3] for b in bbs))
print('plate rect', rp)
patch = crop(load('patch_plate'), rp).copy()
L['assets']['plate_patch'] = etc2(patch, 'plate_patch')
m = np.stack([crop(fill_p, rp), crop(glow_p, rp), crop(hh, rp), crop(ticks, rp)], -1)
L['assets']['plate_mask'] = raw8(u8(m), 'plate_mask', 'rgba8')

# ---- band (rpm in comfort)
fill_b, glow_b, above = alpha('m_band_fill'), alpha('m_glow_band'), alpha('above_needle_band')
bbs = [bbox(fill_b), bbox(glow_b), sweep(nb_bd, BAND_STEP)]
rb = rect_of(min(b[0] for b in bbs), min(b[1] for b in bbs), max(b[2] for b in bbs), max(b[3] for b in bbs))
print('band rect', rb)
L['assets']['band_patch'] = etc2(crop(load('patch_band'), rb).copy(), 'band_patch')
m = np.stack([crop(fill_b, rb), crop(glow_b, rb), crop(1 - above, rb), np.zeros((rb[3], rb[2]), np.float32)], -1)
L['assets']['band_mask'] = raw8(u8(m), 'band_mask', 'rgba8')

# ---- small gauges: engine temperature (left, design id "oil") and fuel (right)
fo, ff = alpha('m_oil_fill'), alpha('m_fuel_fill')
bbs = [bbox(fo), bbox(ff)]
rs = rect_of(min(b[0] for b in bbs), min(b[1] for b in bbs), max(b[2] for b in bbs), max(b[3] for b in bbs))
print('sub rect', rs)
fuel_zone = np.array(Image.fromarray(u8(ff)).filter(ImageFilter.MaxFilter(7))) / 255.0 > 0.01
po, pf = load('patch_oil'), load('patch_fuel')
ps = np.where(fuel_zone[..., None], pf, po)
L['assets']['sub_patch'] = etc2(crop(ps, rs).copy(), 'sub_patch')
m = np.stack([crop(np.maximum(fo, ff), rs), crop(fuel_zone.astype(np.float32), rs), np.zeros((rs[3], rs[2]), np.float32), np.zeros((rs[3], rs[2]), np.float32)], -1)
L['assets']['sub_mask'] = raw8(u8(m), 'sub_mask', 'rgba8')

# ---- needle sprites (one atlas)
P = load('needle_plate'); B = load('needle_band')
def cut(img, b):
    x0, y0, x1, y1 = b; x0 -= 2; y0 -= 2; x1 += 2; y1 += 2
    return img[y0:y1 + 1, x0:x1 + 1], [int(x0), int(y0), int(x1 - x0 + 1), int(y1 - y0 + 1)]
sp, rest_p = cut(P, nb_pl); sb, rest_b = cut(B, nb_bd)
aw = int(np.ceil(max(sp.shape[1], sb.shape[1]) / 4) * 4); ah = int(np.ceil((sp.shape[0] + sb.shape[0] + 4) / 4) * 4)
atlas = np.zeros((ah, aw, 4), np.uint8)
atlas[0:sp.shape[0], 0:sp.shape[1]] = sp
yb = sp.shape[0] + 2
atlas[yb:yb + sb.shape[0], 0:sb.shape[1]] = sb
L['assets']['needles'] = raw8(atlas, 'needles', 'rgba8')
cell = lambda x, y, w, h: [x / aw, y / ah, w / aw, h / ah]

L['layers'] = {
    'plate': {'rect': rp, 'y0': PLATE_Y0, 'step': PLATE_STEP, 'cap': 607.0, 'needleRest': rest_p, 'needleCell': cell(0, 0, sp.shape[1], sp.shape[0]),
              # fill gradient (fx.js fPl): t=0 at y0 -> t=1 at the needle
              'grad': [[0, '#860D0D', .95], [.5, '#9A1010', .62], [.88, '#F24A4A', .9], [1, '#FFC6C6', .95]],
              'glow': '#FF6A6A', 'glowR': 48, 'hatch': mean_rgb('m_hatch_hi'), 'hatchR': 55},
    'band': {'rect': rb, 'y0': BAND_Y0, 'step': BAND_STEP, 'cap': 567.0, 'needleRest': rest_b, 'needleCell': cell(0, yb, sb.shape[1], sb.shape[0]),
             'grad': [[0, '#0037B3', .95], [.5, '#0040CC', .62], [.88, '#5C93FF', .9], [1, '#D0DEFF', .95]],
             'glow': '#5C93FF', 'glowR': 48},
    'sub': {'rect': rs, 'y0': 599.78, 'y1': 449.84, 'grad': [[0, '#A8A8A8', 1], [1, '#FFFFFF', 1]]},
}

# ---- text: readouts as text layers (fonts: glyph bitmaps from the design font)
L['fonts'] = exp['fonts']
T = exp['text']
def trect(t, w, f):
    x = t['x'] - w / 2 if t['anchor'] == 'middle' else t['x']
    return [round(x), round(t['baseline'] - f['ascent']), w, f['line']]
L['text'] = {
    'speed': {'rect': trect(T['speed'], 330, exp['fonts']['speed']), 'align': 'center', 'color': T['speed']['fill'], 'font': 'speed'},
    'gear': {'rect': trect(T['gear'], 220, exp['fonts']['gear']), 'align': 'left', 'color': T['gear']['fill'], 'font': 'gear'},
    'mode': {'rect': trect(T['mode'], 360, exp['fonts']['mode']), 'align': 'center', 'color': T['mode']['fill'], 'font': 'mode'},
}
json.dump(L, open(os.path.join(APP, 'layout.json'), 'w'), indent=1)
print('wrote', os.path.join(APP, 'layout.json'))
