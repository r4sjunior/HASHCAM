#!/usr/bin/env python3
"""
ASCII: transforma imagem, vídeo ou webcam em arte ASCII em tempo real.

Layout:
    em cima, esquerda -> vídeo com alvos de movimento e o hash de cada localização de pixel
    em cima, centro   -> a arte ASCII (cada caractere escolhido pela FORMA, não só pelo brilho)
    em cima, direita  -> mosaico de caixas de vídeo: juntas formam o quadro, cada uma com um efeito
    embaixo           -> o código Python que gera cada quadro rodando + o texto ASCII cru no stdout

Ao abrir: detecta a fonte (webcam, vídeo ou imagem) e reconstrói a arte caractere por
caractere enquanto os outros painéis passam pelo bootloader.

Uso:
    python ascii_split.py                      (escolhe arquivo; cancelar = webcam)
    python ascii_split.py foto.jpg
    python ascii_split.py video.mp4
    python ascii_split.py 0                    (webcam)
    python ascii_split.py 0 --nao-gravar       (sem a gravação automática)
    python ascii_split.py video.mp4 --out saida.mp4    (renderiza 1 min sem janela, 60 fps reais)
    python ascii_split.py foto.png  --out saida.png

Ao abrir, o app cria gravacoes/<data>_<hora>_<tipo>_<nome>/ e grava AUTOMATICAMENTE o
primeiro minuto (desde o boot) na versão vertical, 60 fps, H.264:
    gravacao_01_9x16_60fps.mp4      -> 1080x1920, painéis reorganizados na vertical
    + info.txt (dados da sessão) e hashes.txt (todos os hashes de movimento)
A intensidade começa baixa (18%) e sobe sozinha até 100% em 30 s.
Tecla v grava mais 1 minuto (gravacao_02...). --duracao muda o tempo.

Teclas:
    espaço pausa | + / - densidade | c modo de cor | i inverter | b fundo colorido
    e realce de bordas | g brilho (bloom) | r reiniciar boot | v gravar mais 1 min
    s salvar print | q / Esc sair

Dependências: pip install opencv-python numpy pillow
"""
import argparse
import collections
import hashlib
import inspect
import keyword
import math
import os
import re
import sys
import time
import unicodedata

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

CHARS = "".join(chr(i) for i in range(32, 127))  # todos os 95 ASCII imprimíveis
SUB_H, SUB_W = 3, 2       # cada célula é analisada em 3x2 sub-blocos (a forma do glifo)
Q = 7                     # níveis por sub-bloco -> 7^6 = 117.649 formas possíveis
POW = Q ** np.arange(SUB_H * SUB_W - 1, -1, -1)
MODES = ["cor", "matrix", "papel", "ambar"]
IMG_EXT = {".png", ".jpg", ".jpeg", ".bmp", ".webp", ".tif", ".tiff", ".gif"}
RNG = np.random.default_rng()

FONT_CANDIDATES = [
    r"C:\Windows\Fonts\consola.ttf",
    r"C:\Windows\Fonts\CascadiaMono.ttf",
    r"C:\Windows\Fonts\cour.ttf",
    "/System/Library/Fonts/Menlo.ttc",
    "/System/Library/Fonts/Monaco.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
    "/usr/share/fonts/TTF/DejaVuSansMono.ttf",
]


def find_font():
    for f in FONT_CANDIDATES:
        if os.path.exists(f):
            return f
    sys.exit("Nenhuma fonte monoespaçada encontrada. Ajuste FONT_CANDIDATES.")


def to_ascii(s):
    return unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode()


# ================================================================ glifos

class Atlas:
    """Rasteriza os 95 caracteres numa grade fixa e desenha grades de texto com numpy."""

    def __init__(self, font_path, size):
        font = ImageFont.truetype(font_path, size)
        asc, desc = font.getmetrics()
        self.cw = max(2, int(round(font.getlength("M"))))
        self.ch = asc + desc
        g = np.zeros((len(CHARS), self.ch, self.cw), np.float32)
        for i, c in enumerate(CHARS):
            im = Image.new("L", (self.cw, self.ch), 0)
            ImageDraw.Draw(im).text((0, 0), c, font=font, fill=255)
            g[i] = np.asarray(im, np.float32) / 255.0
        self.glyphs = g
        self.glyphs8 = (g * 255).astype(np.uint8)

    def render(self, idx, fg, bg=None):
        """idx: (R,C) índices de caractere; fg/bg: (R,C,3) cores BGR 0..1. Tudo em uint8 (rápido)."""
        R, C = idx.shape
        H, W = R * self.ch, C * self.cw
        m = cv2.cvtColor(self.glyphs8[idx].transpose(0, 2, 1, 3).reshape(H, W), cv2.COLOR_GRAY2BGR)
        fg8 = cv2.resize(np.clip(fg * 255, 0, 255).astype(np.uint8), (W, H), interpolation=cv2.INTER_NEAREST)
        out = cv2.multiply(fg8, m, scale=1 / 255)
        if bg is not None:
            bg8 = cv2.resize(np.clip(bg * 255, 0, 255).astype(np.uint8), (W, H), interpolation=cv2.INTER_NEAREST)
            out = cv2.add(out, cv2.multiply(bg8, 255 - m, scale=1 / 255))
        return out


def build_lut(glyphs):
    """Para cada uma das 7^6 formas possíveis de célula, o caractere mais parecido."""
    vec = np.stack([
        cv2.resize(g, (SUB_W, SUB_H), interpolation=cv2.INTER_AREA).reshape(-1) for g in glyphs
    ])
    vec /= max(vec.max(), 1e-6)
    feat = np.concatenate([vec, vec.mean(1, keepdims=True) * 2.5], 1)  # tom médio pesa mais
    grid = np.indices((Q,) * (SUB_H * SUB_W)).reshape(SUB_H * SUB_W, -1).T.astype(np.float32) / (Q - 1)
    gfeat = np.concatenate([grid, grid.mean(1, keepdims=True) * 2.5], 1)
    lut = np.empty(len(grid), np.int32)
    for s in range(0, len(grid), 16384):
        d = ((gfeat[s:s + 16384, None, :] - feat[None]) ** 2).sum(-1)
        lut[s:s + 16384] = d.argmin(1)
    return lut


class Stopwatch:
    def __init__(self):
        self.t = time.perf_counter()
        self.laps = []

    def lap(self, name):
        now = time.perf_counter()
        self.laps.append((name, (now - self.t) * 1000.0))
        self.t = now


class Engine:
    def __init__(self, font_path, size):
        self.font_path = font_path
        self.clahe = cv2.createCLAHE(clipLimit=2.2, tileGridSize=(8, 8))
        self.mode = 0
        self.invert = False
        self.cell_bg = False
        self.edges = True
        self.glow = True
        self.gamma = 0.9
        self.intensity = 1.0  # 0..1: começa baixa e sobe até 100% em 30 s
        self.heat = None      # mapa de movimento (acende as células)
        self.reveal = None    # função do boot (revela caractere por caractere)
        self._cache = {}
        self.set_size(size)

    def set_size(self, size):
        self.size = int(np.clip(size, 5, 28))
        if self.size not in self._cache:
            atlas = Atlas(self.font_path, self.size)
            self._cache[self.size] = (atlas, build_lut(atlas.glyphs))
        self.atlas, self.lut = self._cache[self.size]

    def grid_for(self, src_w, src_h, box_w, box_h):
        s = min(box_w / src_w, box_h / src_h)
        cols = max(4, int(src_w * s) // self.atlas.cw)
        rows = max(4, int(src_h * s) // self.atlas.ch)
        return cols, rows


# ================================================================ o coração (aparece na tela)

def ascii_frame(frame, eng, cols, rows):
    sw = Stopwatch()
    # 1. reduz o quadro: cada célula vira 3x2 amostras (a forma)
    img = cv2.resize(frame, (cols * SUB_W, rows * SUB_H), interpolation=cv2.INTER_AREA)
    sw.lap("amostrar")
    # 2. luminância com contraste local (CLAHE) para não perder detalhe
    lum = eng.clahe.apply(cv2.cvtColor(img, cv2.COLOR_BGR2LAB)[..., 0])
    if eng.edges:
        blur = cv2.GaussianBlur(lum, (0, 0), 1.2)
        lum = cv2.addWeighted(lum, 1.6, blur, -0.6, 0)  # unsharp mask
    lum = lum.astype(np.float32) / 255.0
    sw.lap("luminancia")
    # 3. separa em células (rows, cols, 6) e quantiza cada sub-bloco
    sub = lum.reshape(rows, SUB_H, cols, SUB_W).transpose(0, 2, 1, 3)
    sub = sub.reshape(rows, cols, SUB_H * SUB_W)
    if eng.invert != (MODES[eng.mode] == "papel"):
        sub = 1.0 - sub
    q = np.clip(sub ** eng.gamma * (Q - 1) + 0.5, 0, Q - 1).astype(np.int32)
    sw.lap("quantizar")
    # 4. tabela pré-calculada: forma -> caractere mais parecido
    idx = eng.lut[(q * POW).sum(-1)]
    sw.lap("casar glifos")
    # 5. cor de cada célula
    fg, bg = colorize(img, sub.mean(-1), eng, cols, rows)
    k = eng.intensity  # intensidade: pouca cor e pouco brilho no começo, 100% em 30 s
    fg = fg * k + fg.mean(-1, keepdims=True) * (1.0 - k) * 0.55
    sw.lap("colorir")
    # 6. onde há movimento, as células acendem
    if eng.heat is not None:
        h = cv2.resize(eng.heat, (cols, rows), interpolation=cv2.INTER_AREA)[..., None]
        fg = fg * (1.0 - 0.7 * h) + np.array([1.0, 1.0, 0.75], np.float32) * 0.7 * h
    sw.lap("movimento")
    # 7. boot: a imagem é reconstruída caractere por caractere
    if eng.reveal is not None:
        idx, fg = eng.reveal(idx, fg)
    # 8. desenha os caracteres
    art = eng.atlas.render(idx, fg, bg)
    sw.lap("rasterizar")
    # 9. brilho de fósforo (bloom) + aberração cromática + scanlines
    if eng.glow and MODES[eng.mode] != "papel":
        art = bloom(art, eng.intensity)
    sw.lap("bloom")
    return art, idx, sw


def colorize(img, tone, eng, cols, rows):
    mode = MODES[eng.mode]
    if mode == "cor":
        c = cv2.resize(img, (cols, rows), interpolation=cv2.INTER_AREA)
        hsv = cv2.cvtColor(c, cv2.COLOR_BGR2HSV).astype(np.float32)
        hsv[..., 1] = np.clip(hsv[..., 1] * 1.35, 0, 255)
        hsv[..., 2] = 255.0 * (0.25 + 0.75 * np.sqrt(hsv[..., 2] / 255.0))
        fg = cv2.cvtColor(hsv.astype(np.uint8), cv2.COLOR_HSV2BGR).astype(np.float32) / 255.0
        return fg, (fg * 0.16 if eng.cell_bg else None)
    t = (0.45 + 0.55 * tone)[..., None].astype(np.float32)
    if mode == "matrix":
        fg = t * np.array([0.45, 1.0, 0.35], np.float32)
        return fg, (np.zeros_like(fg) + [0.0, 0.05, 0.0]) if eng.cell_bg else None
    if mode == "ambar":
        fg = t * np.array([0.15, 0.68, 1.0], np.float32)
        return fg, (np.zeros_like(fg) + [0.0, 0.03, 0.07]) if eng.cell_bg else None
    fg = np.zeros((rows, cols, 3), np.float32) + [0.12, 0.10, 0.09]  # papel
    bg = np.zeros((rows, cols, 3), np.float32) + [0.86, 0.93, 0.95]
    return fg, bg


def bloom(art, k=1.0):
    h, w = art.shape[:2]
    small = cv2.resize(art, (max(1, w // 3), max(1, h // 3)), interpolation=cv2.INTER_AREA)
    glow = cv2.resize(cv2.GaussianBlur(small, (0, 0), 2.2), (w, h), interpolation=cv2.INTER_LINEAR)
    out = cv2.addWeighted(art, 1.0, glow, 0.9 * k, 0)
    if k > 0.5:
        out[..., 2] = np.roll(out[..., 2], 1, axis=1)   # vermelho desliza para a direita
        out[..., 0] = np.roll(out[..., 0], -1, axis=1)  # azul para a esquerda
    out[2::4] = out[2::4] >> 1 | out[2::4] >> 2      # scanlines (~75%)
    return out


# ================================================================ texto em grade

PALETTE = {
    "text": (0.86, 0.86, 0.84), "kw": (0.95, 0.55, 0.78), "str": (0.55, 0.85, 0.70),
    "num": (0.98, 0.70, 0.55), "com": (0.55, 0.52, 0.45), "fn": (0.98, 0.82, 0.45),
    "gutter": (0.45, 0.42, 0.38), "time": (0.35, 0.85, 1.0), "hdr": (0.20, 0.20, 0.18),
}
GREEN = (0.45, 1.0, 0.55)
DIM_GREEN = (0.25, 0.6, 0.32)
CYAN = (1.0, 0.85, 0.35)
TOKEN_RE = re.compile(r"(#.*$)|(\"[^\"]*\"|'[^']*')|(\b\d+\.?\d*\b)|([A-Za-z_]\w*)(?=\()|([A-Za-z_]\w*)")


def highlight(line):
    cols = np.tile(np.array(PALETTE["text"], np.float32), (max(1, len(line)), 1))
    for m in TOKEN_RE.finditer(line):
        if m.group(1):
            kind = "com"
        elif m.group(2):
            kind = "str"
        elif m.group(3):
            kind = "num"
        elif m.group(4):
            kind = "fn"
        elif keyword.iskeyword(m.group(5)):
            kind = "kw"
        else:
            continue
        cols[m.start():m.end()] = PALETTE[kind]
    return cols


class TextGrid:
    def __init__(self, rows, cols, bg):
        self.rows, self.cols = max(1, rows), max(1, cols)
        self.idx = np.zeros((self.rows, self.cols), np.int32)
        self.fg = np.zeros((self.rows, self.cols, 3), np.float32)
        self.bg = np.zeros((self.rows, self.cols, 3), np.float32) + bg

    def put(self, r, c, text, color, bg=None):
        if not 0 <= r < self.rows:
            return
        if bg is not None:
            self.bg[r, :] = bg
        b = np.frombuffer(to_ascii(text).encode("ascii", "replace"), np.uint8).astype(np.int32) - 32
        b[(b < 0) | (b >= len(CHARS))] = 0
        n = min(len(b), self.cols - c)
        if n <= 0 or c < 0:
            return
        self.idx[r, c:c + n] = b[:n]
        self.fg[r, c:c + n] = color[:n] if isinstance(color, np.ndarray) else color

    def render(self, atlas):
        return atlas.render(self.idx, self.fg, self.bg)


def boot_lines(script, t, typing=0.22):
    """script: [(tempo, texto ou função(t))] -> linhas visíveis em t, com efeito de digitação."""
    out = []
    for ts, txt in script:
        if ts > t:
            break
        s = txt(t) if callable(txt) else txt
        k = (t - ts) / typing
        if k < 1:
            s = s[:int(len(s) * k)] + "_"
        out.append(s)
    if out and int(t * 3) % 2 == 0 and not out[-1].endswith("_"):
        out[-1] += "_"
    return out


def bar(a, b, width=16, unit=""):
    def f(t):
        p = float(np.clip((t - a) / (b - a), 0, 1))
        n = int(p * width)
        return "[" + "#" * n + "." * (width - n) + f"] {int(p * 100):3d}%{unit}"
    return f


def hexdump_line(seed):
    r = np.random.default_rng(seed)
    addr = int(r.integers(0, 0xFFFF)) * 16
    return f"{addr:06X}  " + " ".join(f"{int(x):02X}" for x in r.integers(0, 256, 6))


def paste(dst, src, x, y):
    h = min(src.shape[0], dst.shape[0] - y)
    w = min(src.shape[1], dst.shape[1] - x)
    if h > 0 and w > 0:
        dst[y:y + h, x:x + w] = src[:h, :w]


# ================================================================ movimento (painel esquerdo)

class Motion:
    W = 320

    def __init__(self):
        self.reset()

    def reset(self):
        self.bg = None
        self.heat = None
        self.targets = []
        self.next_id = 1
        self.log = collections.deque(maxlen=80)
        self.all_log = []   # histórico completo (vai para hashes.txt da sessão)
        self.frame_no = 0
        self.size = (1, 1)
        self.amount = 0.0

    def update(self, frame):
        h, w = frame.shape[:2]
        sw = self.W
        sh = max(8, int(h * sw / w))
        s = w / sw
        g = cv2.cvtColor(cv2.resize(frame, (sw, sh), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
        g = cv2.GaussianBlur(g, (5, 5), 0)
        if self.bg is None or self.bg.shape != g.shape:
            self.bg = g.astype(np.float32)
            self.heat = np.zeros(g.shape, np.float32)
        diff = cv2.absdiff(g, cv2.convertScaleAbs(self.bg))
        cv2.accumulateWeighted(g, self.bg, 0.08)
        _, m = cv2.threshold(diff, 22, 255, cv2.THRESH_BINARY)
        m = cv2.dilate(m, None, iterations=3)
        self.heat = np.maximum(self.heat * 0.86, m.astype(np.float32) / 255.0)
        self.amount = float((m > 0).mean())
        cnts, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        boxes = sorted((cv2.boundingRect(c) for c in cnts if cv2.contourArea(c) > 40),
                       key=lambda b: -b[2] * b[3])[:6]
        dets = [((x + bw / 2) * s, (y + bh / 2) * s, bw * s, bh * s) for x, y, bw, bh in boxes]
        kind = "MOV"
        if not dets:  # nada se mexe: varre os pontos de maior detalhe
            pts = cv2.goodFeaturesToTrack(g, 12, 0.05, 25)
            if pts is not None and len(pts):
                k = self.frame_no // 24
                dets = [(*(pts[(k + j) % len(pts)][0] * s), 36 * s, 36 * s) for j in range(min(3, len(pts)))]
                kind = "SCAN"
        self._match(dets, kind, w, h)
        self.frame_no += 1
        self.size = (w, h)

    def _match(self, dets, kind, w, h):
        new = []
        for cx, cy, bw, bh in dets:
            best, bd = None, 1e9
            for t in self.targets:
                if any(t is n for n in new):
                    continue
                d = math.hypot(t["cx"] - cx, t["cy"] - cy)
                if d < bd:
                    best, bd = t, d
            if best is not None and bd < max(60, 0.15 * w):
                for k, v in (("cx", cx), ("cy", cy), ("bw", bw), ("bh", bh)):
                    best[k] += (v - best[k]) * 0.35
                best["age"] += 1
                t = best
            else:
                t = dict(id=self.next_id, cx=cx, cy=cy, bw=bw, bh=bh, age=0)
                self.next_id += 1
            t["kind"] = kind
            ix, iy = int(np.clip(t["cx"], 0, w - 1)), int(np.clip(t["cy"], 0, h - 1))
            t["hash"] = hashlib.sha1(f"{ix}:{iy}:{self.frame_no}".encode()).hexdigest()[:10]
            t["addr"] = iy * w + ix
            if t["age"] == 0 or self.frame_no % 8 == 0:
                self.log.append(f"{kind[0]} T{t['id'] % 100:02d} {t['hash']} 0x{t['addr']:07X} {ix:4d},{iy:4d}")
                if len(self.all_log) < 200000:
                    self.all_log.append(f"{self.frame_no}\t{kind}\tT{t['id']}\t{t['hash']}\t0x{t['addr']:07X}\t{ix}\t{iy}")
            new.append(t)
        self.targets = new


# ================================================================ mosaico de efeitos (painel direito)

BAYER = (np.array([[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]], np.float32) + 0.5) * 16


def _gray(t):
    return cv2.cvtColor(t, cv2.COLOR_BGR2GRAY)


def fx_thermal(t, k):
    return cv2.applyColorMap(cv2.equalizeHist(_gray(t)), cv2.COLORMAP_INFERNO)


def fx_edges(t, k):
    e = cv2.dilate(cv2.Canny(_gray(t), 60, 140), None)
    out = (t * 0.18).astype(np.uint8)
    out[e > 0] = (255, 235, 90)
    return out


def fx_pixel(t, k):
    h, w = t.shape[:2]
    s = cv2.resize(t, (max(1, w // 7), max(1, h // 7)), interpolation=cv2.INTER_AREA)
    return cv2.resize(s, (w, h), interpolation=cv2.INTER_NEAREST)


def fx_rgbsplit(t, k):
    d = 3 + int(3 * math.sin(k * 3))
    b, g, r = cv2.split(t)
    return cv2.merge([np.roll(b, -d, 1), g, np.roll(r, d, 1)])


def fx_dither(t, k):
    g = _gray(t).astype(np.float32)
    h, w = g.shape
    th = np.tile(BAYER, (h // 4 + 1, w // 4 + 1))[:h, :w]
    on = g > th
    out = np.zeros_like(t)
    out[on] = (200, 90, 255)
    out[~on] = (40, 10, 30)
    return out


def fx_night(t, k):
    g = cv2.equalizeHist(_gray(t)).astype(np.float32)
    g += RNG.normal(0, 14, g.shape)
    g = np.clip(g, 0, 255)
    out = cv2.merge([g * 0.25, g, g * 0.35]).astype(np.uint8)
    out[::2] = out[::2] // 2 + out[::2] // 4
    return out


def fx_poster(t, k):
    hsv = cv2.cvtColor(t, cv2.COLOR_BGR2HSV)
    hsv[..., 1] = np.clip(hsv[..., 1].astype(np.int32) * 2, 0, 255).astype(np.uint8)
    out = cv2.cvtColor(hsv, cv2.COLOR_HSV2BGR)
    return (out // 64) * 64 + 32


def fx_emboss(t, k):
    kern = np.array([[-2, -1, 0], [-1, 1, 1], [0, 1, 2]], np.float32)
    e = cv2.filter2D(_gray(t), -1, kern, delta=40)
    return cv2.merge([e, e, np.clip(e.astype(np.int32) + 30, 0, 255).astype(np.uint8)])


def fx_invert(t, k):
    return 255 - t


def fx_glitch(t, k):
    out = t.copy()
    h, w = t.shape[:2]
    r = np.random.default_rng(int(k * 12))
    for _ in range(6):
        y = int(r.integers(0, h))
        hh = int(r.integers(2, max(3, h // 6)))
        out[y:y + hh] = np.roll(out[y:y + hh], int(r.integers(-w // 4, w // 4)), axis=1)
    out[..., int(k * 4) % 3] = 255 - out[..., int(k * 4) % 3] // 2
    return out


def fx_duotone(t, k):
    g = _gray(t).astype(np.float32)[..., None] / 255.0
    a = np.array([90, 20, 40], np.float32)
    b = np.array([120, 230, 255], np.float32)
    return (a + (b - a) * g).astype(np.uint8)


def fx_ascii(t, k, eng=None):
    h, w = t.shape[:2]
    cols, rows = max(2, w // eng.atlas.cw), max(2, h // eng.atlas.ch)
    art, _, _ = ascii_frame(t, eng, cols, rows)
    out = np.zeros_like(t)
    paste(out, art, (w - art.shape[1]) // 2, (h - art.shape[0]) // 2)
    return out


FX = [("termico", fx_thermal), ("bordas", fx_edges), ("pixel", fx_pixel), ("rgb split", fx_rgbsplit),
      ("dither", fx_dither), ("noturno", fx_night), ("poster", fx_poster), ("relevo", fx_emboss),
      ("ascii", fx_ascii), ("negativo", fx_invert), ("glitch", fx_glitch), ("duotone", fx_duotone)]


class Mosaic:
    COLS, ROWS = 3, 4
    GAP = 3

    def __init__(self, font):
        self.mini = Engine(font, 6)
        self.mini.glow = False
        self.mini.mode = 0

    def layout(self, fw, fh, w, h):
        mw = w - 12
        mh = int(mw * fh / fw)
        if mh > h:
            mh = h
            mw = int(mh * fw / fh)
        return mw, mh

    def draw(self, frame, mw, mh, t, on_times, k=1.0):
        """Corta o quadro em 3x4 caixas; cada caixa recebe um efeito, juntas formam a imagem."""
        out = np.zeros((mh, mw, 3), np.uint8)
        full = cv2.resize(frame, (mw, mh), interpolation=cv2.INTER_AREA)
        n = self.COLS * self.ROWS
        shift = int(t / 4.0)                      # os efeitos giram entre as caixas a cada 4 s
        phase = t / 4.0 - shift
        xs = np.linspace(0, mw, self.COLS + 1).astype(int)
        ys = np.linspace(0, mh, self.ROWS + 1).astype(int)
        labels = []
        for i in range(n):
            r, c = divmod(i, self.COLS)
            x0, x1 = xs[c] + (self.GAP if c else 0), xs[c + 1]
            y0, y1 = ys[r] + (self.GAP if r else 0), ys[r + 1]
            if x1 - x0 < 4 or y1 - y0 < 4:
                continue
            name, fn = FX[(i + shift) % len(FX)]
            on = on_times[i] if on_times else -1
            if t < on:  # ainda inicializando
                tile = (RNG.integers(0, 40, (y1 - y0, x1 - x0, 1)) * np.array([0.6, 1.0, 0.7])).astype(np.uint8)
                cv2.putText(tile, "init", (4, (y1 - y0) // 2), cv2.FONT_HERSHEY_PLAIN, 0.8, (80, 160, 90), 1)
                out[y0:y1, x0:x1] = tile
                continue
            crop = full[y0:y1, x0:x1]
            tile = fn(crop, t, eng=self.mini) if fn is fx_ascii else fn(crop, t)
            if k < 1.0:  # intensidade baixa: o efeito aparece sobre a imagem apagada
                base = cv2.cvtColor(cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY), cv2.COLOR_GRAY2BGR) // 3
                tile = cv2.addWeighted(base, 1.0 - k, tile, k, 0)
            flash = max(0.0, 1.0 - (t - on) / 0.35) if on >= 0 else 0.0
            if phase < 0.06:  # troca de efeito: lampejo curto
                flash = max(flash, 0.5)
            if flash > 0:
                tile = cv2.addWeighted(tile, 1 - flash, np.full_like(tile, 255), flash, 0)
            out[y0:y1, x0:x1] = tile
            cv2.rectangle(out, (x0, y0), (x1 - 1, y1 - 1), (70, 70, 70), 1)
            labels.append((x0, y0, f"{i + 1:02d} {name}"))
        for x0, y0, s in labels:
            (tw, th), _ = cv2.getTextSize(s, cv2.FONT_HERSHEY_PLAIN, 0.75, 1)
            cv2.rectangle(out, (x0 + 1, y0 + 1), (x0 + tw + 5, y0 + th + 6), (0, 0, 0), -1)
            cv2.putText(out, s, (x0 + 3, y0 + th + 3), cv2.FONT_HERSHEY_PLAIN, 0.75, (120, 255, 160), 1, cv2.LINE_AA)
        return out


# ================================================================ painel do código (embaixo)

class CodePanel:
    def __init__(self, font_path, code_size, stream_size):
        self.code_atlas = Atlas(font_path, code_size)
        self.stream_atlas = Atlas(font_path, stream_size)
        src = inspect.getsource(ascii_frame).expandtabs(4).splitlines()
        self.lines = [to_ascii(l) for l in src]
        self.colors = [highlight(l) for l in self.lines]
        self.stage_lines = [i for i, l in enumerate(self.lines) if "sw.lap(" in l]
        self.total_chars = sum(len(l) + 1 for l in self.lines)
        self.stream = collections.deque(maxlen=400)
        self.stream_ptr = 0

    def feed(self, idx, n):
        rows = idx.shape[0]
        for _ in range(n):
            r = self.stream_ptr % rows
            self.stream.append("".join(CHARS[i] for i in idx[r]))
            self.stream_ptr += 1

    def draw(self, w, h, sw, info, t, boot_p=None, boot_out=None):
        out = np.zeros((h, w, 3), np.uint8)
        left_w = int(w * 0.60)
        a = self.code_atlas
        rows, cols = h // a.ch, left_w // a.cw
        g = TextGrid(rows, cols, (0.055, 0.05, 0.045))
        body = rows - 4
        hdr = " >>> ascii_frame()   " + info.get("hashline", "")
        g.put(0, 0, hdr[:cols].ljust(cols), PALETTE["fn"], bg=PALETTE["hdr"])

        if boot_p is not None:  # boot: o código vai sendo digitado
            left = int(boot_p * self.total_chars)
            vis = []
            for li, line in enumerate(self.lines):
                if left <= 0:
                    break
                vis.append((li, line[:left]))
                left -= len(line) + 1
            scroll = max(0, len(vis) - body)
            for r, (li, line) in enumerate(vis[scroll:scroll + body]):
                g.put(r + 1, 0, f"  {li + 1:3d} | ", PALETTE["gutter"])
                g.put(r + 1, 8, line, self.colors[li])
                if li == vis[-1][0] and int(t * 6) % 2 == 0:
                    g.put(r + 1, 8 + len(line), "_", GREEN)
            g.put(rows - 3, 0, "-" * cols, PALETTE["gutter"])
            g.put(rows - 2, 1, f"compilando ascii_frame() ... {int(boot_p * 100):3d}%", PALETTE["num"])
        else:  # estágio ativo avança no tempo, como um depurador andando pelo código
            active = int(t * 5) % len(self.stage_lines)
            lap_ms = dict(sw.laps) if sw else {}
            start = self.stage_lines[active - 1] + 1 if active > 0 else 1
            end = self.stage_lines[active]
            scroll = max(0, min(end - body // 2, len(self.lines) - body))
            for r in range(body):
                li = scroll + r
                if li >= len(self.lines):
                    break
                line = self.lines[li]
                bgc = None
                if start <= li <= end:
                    bgc = (0.10, 0.11, 0.17) if li != end else (0.16, 0.19, 0.30)
                gut = ("->" if li == end else "  ") + f"{li + 1:3d} | "
                g.put(r + 1, 0, gut, PALETTE["time"] if li == end else PALETTE["gutter"], bg=bgc)
                g.put(r + 1, len(gut), line, self.colors[li])
                if li in self.stage_lines:
                    name = re.search(r'lap\("([^"]+)"', line).group(1)
                    if name in lap_ms:
                        g.put(r + 1, len(gut) + len(line), f"  # {lap_ms[name]:6.2f} ms", PALETTE["time"])
            total = sum(lap_ms.values())
            y = rows - 3
            g.put(y, 0, "-" * cols, PALETTE["gutter"])
            g.put(y + 1, 1, f"cols, rows = {info['cols']}, {info['rows']}   celulas = {info['cols'] * info['rows']:,}"
                            f"   fonte = {info['size']}px   modo = '{info['mode']}'", PALETTE["text"])
            g.put(y + 2, 1, f"quadro = {info['frame']}   fps = {info['fps']:5.1f}   ascii_frame = {total:6.2f} ms"
                            f"   alvos = {info['targets']}   intensidade = {info['intensity'] * 100:3.0f}%"
                            f"   {'[PAUSADO]' if info['paused'] else ''}",
                  PALETTE["num"])
        paste(out, g.render(a), 0, 0)

        # stdout: o texto ASCII cru saindo linha por linha (ou o log do boot)
        s = self.stream_atlas
        srows, scols = h // s.ch, (w - left_w - 2) // s.cw
        sg = TextGrid(srows, scols, (0.02, 0.025, 0.02))
        sg.put(0, 0, " stdout  (print do quadro em texto)".ljust(scols), (0.4, 0.9, 0.5), bg=(0.06, 0.12, 0.07))
        if boot_out is not None:
            for r, line in enumerate(boot_out[-(srows - 1):]):
                sg.put(r + 1, 1, line, GREEN)
        else:
            lines = list(self.stream)[-(srows - 1):]
            for r, line in enumerate(lines):
                off = max(0, (len(line) - scols) // 2)
                fade = 0.35 + 0.65 * (r + 1) / len(lines)
                col = (0.75, 1.0, 0.75) if r == len(lines) - 1 else (0.35 * fade, 0.9 * fade, 0.45 * fade)
                sg.put(r + 1, 0, line[off:off + scols], col)
        paste(out, sg.render(s), left_w + 2, 0)
        out[:, left_w:left_w + 2] = (60, 60, 60)
        return out


# ================================================================ entrada

def imread_any(path):
    data = np.fromfile(path, np.uint8)  # funciona com acentos no caminho (Windows)
    return cv2.imdecode(data, cv2.IMREAD_COLOR) if data.size else None


class Source:
    def __init__(self, arg):
        self.still = None
        self.cap = None
        if arg.isdigit():
            self.kind, self.name = "webcam", f"webcam #{arg}"
            self.cap = cv2.VideoCapture(int(arg), cv2.CAP_DSHOW) if os.name == "nt" else cv2.VideoCapture(int(arg))
            if not self.cap.isOpened():
                self.cap = cv2.VideoCapture(int(arg))
        else:
            if not os.path.exists(arg):
                sys.exit(f"Arquivo não encontrado: {arg}")
            self.name = os.path.basename(arg)
            if os.path.splitext(arg)[1].lower() in IMG_EXT:
                self.still = imread_any(arg)
            self.kind = "imagem" if self.still is not None else "video"
            if self.still is None:
                self.cap = cv2.VideoCapture(arg)
        if self.still is None and (self.cap is None or not self.cap.isOpened()):
            sys.exit(f"Não consegui abrir: {arg}")
        self.fps, self.count = 30.0, 1
        if self.cap is not None:
            self.fps = self.cap.get(cv2.CAP_PROP_FPS) or 30.0
            if not 1 <= self.fps <= 240:
                self.fps = 30.0
            self.count = int(self.cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        self.last = self.still
        for _ in range(40):  # a webcam às vezes demora a entregar o 1º quadro
            if self.read() is not None:
                break
            time.sleep(0.05)
        if self.last is None:
            sys.exit(f"A fonte não entregou nenhuma imagem: {arg}")
        self.h, self.w = self.last.shape[:2]

    def describe(self):
        if self.kind == "video":
            return f"VIDEO  {self.w}x{self.h}  {self.fps:.1f} fps  {self.count} quadros"
        if self.kind == "webcam":
            return f"WEBCAM {self.w}x{self.h}  ao vivo"
        return f"IMAGEM {self.w}x{self.h}"

    def read(self):
        if self.still is not None:
            return self.still
        ok, f = self.cap.read()
        if not ok and self.count > 0:  # fim do vídeo: volta ao início
            self.cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
            ok, f = self.cap.read()
        if ok and f is not None:
            self.last = f
        return self.last


def pick_file():
    try:
        import tkinter as tk
        from tkinter import filedialog
        root = tk.Tk()
        root.withdraw()
        p = filedialog.askopenfilename(title="Escolha uma imagem ou vídeo (cancelar = webcam)", filetypes=[
            ("Imagem ou vídeo", "*.png *.jpg *.jpeg *.bmp *.webp *.gif *.mp4 *.mov *.avi *.mkv *.webm"),
            ("Todos", "*.*")])
        root.destroy()
        return p or None
    except Exception:
        return None


def screen_size():
    try:
        import tkinter as tk
        r = tk.Tk()
        r.withdraw()
        s = r.winfo_screenwidth(), r.winfo_screenheight()
        r.destroy()
        return s
    except Exception:
        return 1600, 900


# ================================================================ o app

HELP = ("[espaco] pausa  [+/-] densidade  [c] cor  [i] inverter  [b] fundo  [e] bordas  [g] brilho"
        "  [r] reboot  [v] gravar 1min  [s] salvar  [q] sair")


class App:
    DETECT_END = 1.7     # tela de detecção da fonte
    REVEAL_END = 6.2     # fim da reconstrução caractere por caractere
    LEFT_LIVE = 3.8      # painel de movimento entra no ar
    BOOT_END = 6.6

    def __init__(self, src, eng, W, H, font):
        self.src, self.eng, self.W, self.H = src, eng, W, H
        self.top_h = int(H * 0.62)
        self.side_w = int(W * 0.21)
        self.bar_h = 20
        self.cx0 = self.side_w + 2
        self.cw = W - 2 * self.side_w - 4
        code_px = int(np.clip(H / 60, 11, 17))
        self.panel = CodePanel(font, code_px, max(8, code_px - 4))
        self.small = self.panel.stream_atlas
        self.big = Atlas(font, int(np.clip(H / 48, 13, 22)))
        self.motion = Motion()
        self.mosaic = Mosaic(font)
        self.state = dict(paused=False, frame=0, fps=0.0)
        self.last_sw = None
        self.score = None
        self.restart()

    # ------------------------------------------------ boot
    def restart(self, t0=None):
        self.t0 = time.perf_counter() if t0 is None else t0
        self.vt = None
        self.motion.reset()
        self.score = None
        s = self.src
        a = self.eng.atlas
        self.detect_script = [
            (0.00, "> sondando fontes de entrada..."),
            (0.30, "  /dev/video0 ........ " + ("ENCONTRADA" if s.kind == "webcam" else "--")),
            (0.55, "  arquivo ............ " + (s.name if s.kind != "webcam" else "--")),
            (0.85, "  tipo detectado ..... " + s.kind.upper()),
            (1.10, "  " + s.describe()),
            (1.40, "> iniciando reconstrucao ASCII"),
        ]
        self.left_script = [
            (0.00, "VISION BIOS v2.6  MOTION//TRACK"),
            (0.15, "build 2026.12  sha1 core"),
            (0.40, f"CPU ...... numpy {np.__version__}"),
            (0.55, f"GPU ...... opencv {cv2.__version__}"),
            (0.70, "MEM "), (0.70, bar(0.7, 1.6, 14, "")),
            (1.70, f"SRC ...... {s.kind.upper()} {s.w}x{s.h}"),
            (1.90, "load motion.sys ....... OK"),
            (2.10, "load sha1_hash.drv .... OK"),
            (2.30, "bg model acc=0.08 ..... OK"),
            (2.50, "thresh 22 dilate x3 ... OK"),
        ] + [(2.65 + i * 0.12, hexdump_line(i)) for i in range(6)] + [
            (3.50, "calibrando fundo"), (3.50, bar(3.5, 3.8, 14)),
            (3.85, ">> TRACKING ONLINE"),
        ]
        self.right_script = [
            (0.00, "FX BIOS v1.9  MOSAIC//FX"),
            (0.20, f"grade {Mosaic.COLS}x{Mosaic.ROWS} = {Mosaic.COLS * Mosaic.ROWS} caixas"),
        ] + [(0.5 + i * 0.16, f"init fx:{name:<10}..... OK") for i, (name, _) in enumerate(FX)] + [
            (2.5, "composite bus ......... OK"),
            (2.7, "ligando caixas"), (2.7, bar(2.7, 6.0, 14)),
            (6.05, ">> MOSAICO ONLINE"),
        ]
        n = Mosaic.COLS * Mosaic.ROWS
        order = RNG.permutation(n)
        self.tile_on = [0.0] * n
        for k, i in enumerate(order):
            self.tile_on[i] = 2.7 + k * (3.3 / n)
        self.stdout_script = [
            (0.0, "[boot] sistema iniciando"),
            (0.3, f"[boot] atlas: {len(CHARS)} glifos {a.cw}x{a.ch}px"),
            (0.6, f"[boot] LUT: {Q ** 6:,} formas -> glifo"),
            (0.9, f"[boot] fonte: {s.kind} ({s.name})"),
            (1.7, lambda t: f"[boot] reconstruindo {int(100 * self.reveal_p(t)):3d}%"),
            (6.2, "[boot] pronto."),
        ]

    RAMP = 30.0          # segundos até a intensidade chegar a 100%
    I0 = 0.18            # intensidade inicial

    def intensity(self, t):
        x = float(np.clip(t / self.RAMP, 0, 1))
        return self.I0 + (1 - self.I0) * x * x * (3 - 2 * x)   # subida suave (smoothstep)

    def encode_hash(self, frame, t):
        """Hash sha1 de cada quadro; o atual vai sendo 'codificado' caractere por caractere."""
        if not hasattr(self, "hashes"):
            self.hashes = collections.deque(maxlen=24)
            self.cur_hash, self.hash_t = None, 0.0
        if self.cur_hash is None or t - self.hash_t > 0.9:
            tiny = cv2.resize(frame, (24, 16), interpolation=cv2.INTER_AREA)
            if self.cur_hash:
                self.hashes.append(self.cur_hash)
            self.cur_hash = hashlib.sha1(tiny.tobytes() + str(self.state["frame"]).encode()).hexdigest()
            self.hash_t = t
        p = min(1.0, (t - self.hash_t) / 0.7)
        n = int(len(self.cur_hash) * p)
        noise = "".join("0123456789abcdef"[i] for i in RNG.integers(0, 16, len(self.cur_hash) - n))
        self.hash_now = self.cur_hash[:n] + noise
        self.hash_done = n

    def hash_line(self, width):
        prev = "  ".join(list(self.hashes)[::-1])
        return (f"sha1 {self.hash_now}  <<  {prev}")[:width * 3]

    def clock(self):
        return self.vt if self.vt is not None else time.perf_counter() - self.t0

    def reveal_p(self, t):
        return float(np.clip((t - self.DETECT_END) / (self.REVEAL_END - self.DETECT_END), 0, 1))

    def make_reveal(self, p):
        def reveal(idx, fg):
            R, C = idx.shape
            if self.score is None or self.score.shape != (R, C):
                sc = (np.arange(R)[:, None] / R) * 0.82 + (np.arange(C)[None] / C) * 0.06 \
                     + RNG.random((R, C)) * 0.12
                self.score = sc / sc.max()
            s = self.score
            shown = s < p
            front = (~shown) & (s < p + 0.035)
            idx = np.where(shown, idx, 0)
            idx = np.where(front, RNG.integers(1, len(CHARS), idx.shape), idx)
            ghost = (~shown) & (~front) & (RNG.random(idx.shape) < 0.015)   # chuvisco antes da varredura
            idx = np.where(ghost, RNG.integers(1, len(CHARS), idx.shape), idx)
            fg = np.array(fg, np.float32, copy=True)
            fresh = shown & (s > p - 0.06)
            fg[fresh] = fg[fresh] * 0.4 + 0.6
            fg[front] = (1.0, 1.0, 0.8)
            fg[ghost] = (0.15, 0.35, 0.2)
            return idx, fg
        return reveal

    # ------------------------------------------------ painéis
    def draw_center(self, frame, t, booting):
        w, h = self.cw, self.top_h
        out = np.zeros((h, w, 3), np.uint8)
        if MODES[self.eng.mode] == "papel":
            out[:] = (242, 237, 219)
        if booting and t < self.DETECT_END:  # tela de detecção da fonte
            b = self.big
            rows, cols = h // b.ch, w // b.cw
            g = TextGrid(rows, cols, (0, 0, 0))
            lines = boot_lines(self.detect_script, t)
            spin = "|/-\\"[int(t * 10) % 4]
            y0 = rows // 2 - 4
            x0 = max(1, cols // 2 - 26)
            g.put(y0 - 2, x0, f"[{spin}] DETECTANDO FONTE", CYAN)
            for r, line in enumerate(lines):
                g.put(y0 + r, x0, line, GREEN)
            return g.render(b), None, None
        p = self.reveal_p(t) if booting else 1.0
        self.eng.reveal = self.make_reveal(p) if p < 1.0 else None
        self.eng.heat = self.motion.heat
        cols, rows = self.eng.grid_for(frame.shape[1], frame.shape[0], w - 8, h - 8)
        art, idx, sw = ascii_frame(frame, self.eng, cols, rows)
        self.eng.reveal = None
        ax, ay = (w - art.shape[1]) // 2, (h - art.shape[0]) // 2
        paste(out, art, ax, ay)
        self.art_box = (ax, ay, art.shape[1], art.shape[0])
        return out, idx, sw

    def side_header(self, out, title, live):
        g = TextGrid(1, out.shape[1] // self.small.cw, (0.06, 0.12, 0.07))
        g.put(0, 1, title + ("  [ON]" if live else "  [BOOT]"), GREEN if live else CYAN)
        paste(out, g.render(self.small), 0, 0)
        return self.small.ch + 4

    def text_area(self, out, y, lines, color=GREEN, title=None):
        h = out.shape[0] - y
        rows, cols = h // self.small.ch, out.shape[1] // self.small.cw
        if rows <= 0:
            return
        g = TextGrid(rows, cols, (0.015, 0.02, 0.015))
        r0 = 0
        if title:
            g.put(0, 0, title.ljust(cols), DIM_GREEN, bg=(0.04, 0.07, 0.05))
            r0 = 1
        for r, line in enumerate(lines[-(rows - r0):]):
            col = color(r) if callable(color) else color
            g.put(r + r0, 1, line, col)
        paste(out, g.render(self.small), 0, y)

    def draw_left(self, frame, t, booting):
        w, h = self.side_w, self.top_h
        out = np.zeros((h, w, 3), np.uint8)
        live = (not booting) or t >= self.LEFT_LIVE
        y = self.side_header(out, "MOTION // TRACK", live)
        fh, fw = frame.shape[:2]
        vw = w - 12
        vh = int(vw * fh / fw)
        if vh > int(h * 0.55):
            vh = int(h * 0.55)
            vw = int(vh * fw / fh)
        x0 = (w - vw) // 2
        if live:
            v = cv2.resize(frame, (vw, vh), interpolation=cv2.INTER_AREA)
            gry = cv2.cvtColor(v, cv2.COLOR_BGR2GRAY)
            v = cv2.merge([cv2.convertScaleAbs(gry, alpha=k) for k in (0.55, 0.9, 0.6)])
            if self.motion.heat is not None:  # mapa de calor do movimento por cima
                ht8 = cv2.resize((self.motion.heat * 255).astype(np.uint8), (vw, vh))
                hc = cv2.applyColorMap(ht8, cv2.COLORMAP_HOT)
                a3 = cv2.cvtColor(cv2.convertScaleAbs(ht8, alpha=0.65 * self.eng.intensity),
                                  cv2.COLOR_GRAY2BGR)
                v = cv2.add(cv2.multiply(v, 255 - a3, scale=1 / 255), cv2.multiply(hc, a3, scale=1 / 255))
            if booting:
                v = cv2.convertScaleAbs(v, alpha=float(np.clip((t - self.LEFT_LIVE) / 0.5, 0, 1)))
            v[::3] = v[::3] // 2 + v[::3] // 4
            self.draw_targets(v, fw)
        else:
            v = (RNG.integers(0, 70, (vh, vw, 1)) * np.array([0.5, 1.0, 0.6])).astype(np.uint8)
            msg = "SEM SINAL" if int(t * 2) % 2 == 0 else "AGUARDANDO"
            (tw, th), _ = cv2.getTextSize(msg, cv2.FONT_HERSHEY_PLAIN, 1.2, 1)
            cv2.putText(v, msg, ((vw - tw) // 2, (vh + th) // 2), cv2.FONT_HERSHEY_PLAIN, 1.2, (120, 255, 150), 1)
        paste(out, v, x0, y)
        cv2.rectangle(out, (x0 - 1, y - 1), (x0 + vw, y + vh), (60, 120, 70), 1)
        ty = y + vh + 6
        if booting and t < self.LEFT_LIVE + 0.6:
            self.text_area(out, ty, boot_lines(self.left_script, t))
        else:
            m = self.motion
            info = [f"alvos {len(m.targets)}  movimento {m.amount * 100:5.1f}%",
                    f"quadro {m.frame_no}  sha1(x:y:quadro)", ""]
            n = len(m.log)
            self.text_area(out, ty, info + list(m.log),
                           color=lambda r: GREEN if r < 2 else (0.3 + 0.6 * r / max(1, n), 0.9, 0.6),
                           title=" T  ID HASH       ENDERECO    X    Y")
        return out

    def draw_targets(self, v, fw):
        vh, vw = v.shape[:2]
        s = vw / fw
        for tg in self.motion.targets:
            cx, cy = int(tg["cx"] * s), int(tg["cy"] * s)
            hw, hh = max(8, int(tg["bw"] * s / 2)), max(8, int(tg["bh"] * s / 2))
            col = (90, 255, 130) if tg["kind"] == "MOV" else (60, 200, 255)
            dim = tuple(c // 4 for c in col)
            cv2.line(v, (cx, 0), (cx, vh), dim, 1)
            cv2.line(v, (0, cy), (vw, cy), dim, 1)
            L = max(4, min(hw, hh) // 2)
            for sx in (-1, 1):
                for sy in (-1, 1):
                    px, py = cx + sx * hw, cy + sy * hh
                    cv2.line(v, (px, py), (px - sx * L, py), col, 1)
                    cv2.line(v, (px, py), (px, py - sy * L), col, 1)
            cv2.circle(v, (cx, cy), 3, col, 1)
            cv2.line(v, (cx - 6, cy), (cx - 3, cy), col, 1)
            cv2.line(v, (cx + 3, cy), (cx + 6, cy), col, 1)
            ix, iy = int(tg["cx"]), int(tg["cy"])
            top = f"T{tg['id'] % 100:02d} #{tg['hash'][:8]}"
            bot = f"{ix},{iy}"
            ly = max(10, cy - hh - 4)
            lx = int(np.clip(cx - hw, 1, max(1, vw - 90)))
            cv2.putText(v, top, (lx, ly), cv2.FONT_HERSHEY_PLAIN, 0.75, col, 1, cv2.LINE_AA)
            cv2.putText(v, bot, (lx, min(vh - 3, cy + hh + 11)), cv2.FONT_HERSHEY_PLAIN, 0.7, col, 1,
                        cv2.LINE_AA)

    def draw_right(self, frame, t, booting):
        w, h = self.side_w, self.top_h
        out = np.zeros((h, w, 3), np.uint8)
        live = (not booting) or t >= 6.05
        y = self.side_header(out, "MOSAIC // FX", live)
        fh, fw = frame.shape[:2]
        mw, mh = self.mosaic.layout(fw, fh, w, int(h * 0.68))
        tile_on = self.tile_on if booting else None
        mos = self.mosaic.draw(frame, mw, mh, t, tile_on, self.eng.intensity)
        x0 = (w - mw) // 2
        paste(out, mos, x0, y)
        ty = y + mh + 6
        if booting:
            self.text_area(out, ty, boot_lines(self.right_script, t))
        else:
            self.draw_hist(out, frame, ty, t)
        return out

    def draw_hist(self, out, frame, y, t):
        h, w = out.shape[0] - y, out.shape[1]
        if h < 30:
            return
        hh = min(70, h // 2)
        small = cv2.resize(frame, (160, 90), interpolation=cv2.INTER_AREA)
        for ch, col in enumerate([(255, 120, 60), (90, 255, 110), (80, 90, 255)]):
            hist = cv2.calcHist([small], [ch], None, [64], [0, 256]).ravel()
            hist = hist / max(hist.max(), 1)
            pts = np.stack([np.linspace(6, w - 6, 64), y + hh - hist * (hh - 6)], 1).astype(np.int32)
            cv2.polylines(out, [pts], False, col, 1, cv2.LINE_AA)
        cv2.rectangle(out, (4, y), (w - 5, y + hh), (50, 70, 55), 1)
        nxt = 4.0 - (t % 4.0)
        shift = int(t / 4.0)
        lines = [f"histograma RGB   proximo giro {nxt:3.1f}s"] + [
            f"{i + 1:02d} {FX[(i + shift) % len(FX)][0]:<10}" + (
                f" {i + 2:02d} {FX[(i + 1 + shift) % len(FX)][0]}" if i + 1 < len(FX) else "")
            for i in range(0, len(FX), 2)]
        self.text_area(out, y + hh + 4, lines, color=DIM_GREEN)

    # ------------------------------------------------ quadro completo
    def compose(self, frame):
        W, H = self.W, self.H
        t = self.clock()
        booting = t < self.BOOT_END
        canvas = np.zeros((H, W, 3), np.uint8)
        self.motion.update(frame)
        self.eng.intensity = self.intensity(t)
        self.encode_hash(frame, t)

        self.art_box = None
        center, idx, sw = self.draw_center(frame, t, booting)
        if sw is not None:
            self.last_sw = sw
        left, right = self.draw_left(frame, t, booting), self.draw_right(frame, t, booting)
        self.parts = dict(left=left, center=center, right=right)
        paste(canvas, left, 0, 0)
        paste(canvas, center, self.cx0, 0)
        paste(canvas, right, W - self.side_w, 0)
        canvas[:self.top_h, self.side_w:self.side_w + 2] = (70, 70, 70)
        canvas[:self.top_h, W - self.side_w - 2:W - self.side_w] = (70, 70, 70)

        if idx is not None and not self.state["paused"]:
            self.panel.feed(idx, 3)
        ec = self.eng
        cols, rows = ec.grid_for(frame.shape[1], frame.shape[0], self.cw - 8, self.top_h - 8)
        info = dict(cols=cols, rows=rows, size=ec.size, mode=MODES[ec.mode], frame=self.state["frame"],
                    fps=self.state["fps"], paused=self.state["paused"], targets=len(self.motion.targets),
                    hashline=self.hash_line(70), intensity=self.eng.intensity)
        canvas[self.top_h:self.top_h + 2] = (90, 90, 90)
        # o painel de código é redesenhado em quadros alternados (texto não precisa de 30 fps)
        self.tick = getattr(self, "tick", 0) + 1
        if booting or self.tick % 2 == 0 or getattr(self, "code_img", None) is None:
            boot_p = float(np.clip(t / 5.0, 0, 1)) if booting else None
            boot_out = boot_lines(self.stdout_script, t) if booting else None
            self.code_img = self.panel.draw(W, H - self.top_h - 2 - self.bar_h, self.last_sw, info, t,
                                            boot_p, boot_out)
        paste(canvas, self.code_img, 0, self.top_h + 2)
        cv2.putText(canvas, HELP, (8, H - 6), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (150, 150, 150), 1, cv2.LINE_AA)
        return canvas, center

    # ------------------------------------------------ versão vertical 9:16
    def snapshot(self):
        """Estado do quadro atual para montar a versão 9:16 em outra thread."""
        return dict(parts=self.parts, code=self.code_img, art_box=self.art_box, hash_done=self.hash_done,
                    hash_now=self.hash_now, hashes=list(self.hashes), clock=self.clock(),
                    intensity=self.eng.intensity)

    def vertical(self, snap=None, VW=1080, VH=1920):
        """Reorganiza os painéis já desenhados: arte em cima, movimento + mosaico no meio, código embaixo."""
        S = snap or self.snapshot()
        p = S["parts"]
        out = np.zeros((VH, VW, 3), np.uint8)
        head, foot, gap = 64, 40, 4

        def fit(img, w, h):
            s = min(w / img.shape[1], h / img.shape[0])
            size = (max(1, int(img.shape[1] * s)), max(1, int(img.shape[0] * s)))
            return cv2.resize(img, size, interpolation=cv2.INTER_AREA if s < 1 else cv2.INTER_CUBIC)

        left_w = int(self.W * 0.60)
        code = S["code"][:, :left_w]
        code = fit(code, VW, VH)
        side_w = VW // 2 - gap // 2
        side_h = int(self.top_h * side_w / self.side_w)
        box_h = VH - head - foot - side_h - code.shape[0] - 3 * gap
        if box_h < 560:  # vídeo em pé: encolhe os painéis laterais para a arte caber
            side_h -= 560 - box_h
            box_h = 560

        # cabeçalho
        # cabeçalho: o hash do quadro sendo codificado + os anteriores correndo
        out[:head] = (14, 18, 14)
        done, cur = S["hash_done"], S["hash_now"]
        x = 20
        cv2.putText(out, "sha1", (x, 30), cv2.FONT_HERSHEY_PLAIN, 1.4, (90, 160, 100), 1, cv2.LINE_AA)
        x += 62
        for i, ch in enumerate(cur):
            col = (130, 255, 160) if i < done else (60, 110, 70)
            if i == done:
                col = (255, 255, 255)
            cv2.putText(out, ch, (x + i * 23, 32), cv2.FONT_HERSHEY_DUPLEX, 0.82, col, 1, cv2.LINE_AA)
        prev = "  ".join(S["hashes"][::-1])
        if prev:
            off = int(S["clock"] * 40) % (len(prev) * 9 + VW)
            cv2.putText(out, prev, (VW - off, 55), cv2.FONT_HERSHEY_PLAIN, 1.0, (70, 120, 80), 1, cv2.LINE_AA)
        out[head - 2:head] = (60, 120, 70)

        # arte (recortada sem as bordas pretas)
        art = p["center"]
        if S["art_box"]:
            x, y, w, h = S["art_box"]
            art = art[y:y + h, x:x + w]
        a = fit(art, VW, box_h)
        y0 = head + gap
        paste(out, a, (VW - a.shape[1]) // 2, y0 + (box_h - a.shape[0]) // 2)

        # movimento | mosaico
        y1 = y0 + box_h + gap
        for i, k in enumerate(("left", "right")):
            s = fit(p[k], side_w, side_h)
            paste(out, s, i * (side_w + gap) + (side_w - s.shape[1]) // 2, y1)
        out[y1:y1 + side_h, side_w:side_w + gap] = (70, 70, 70)

        # código
        y2 = y1 + side_h + gap
        out[y2 - gap:y2] = (90, 90, 90)
        paste(out, code, 0, y2)
        k = S["intensity"]
        cv2.putText(out, f"intensidade {k * 100:3.0f}%", (24, VH - 13), cv2.FONT_HERSHEY_PLAIN, 1.5,
                    (120, 120, 120), 1, cv2.LINE_AA)
        bx0, bx1 = 250, VW - 24
        cv2.rectangle(out, (bx0, VH - 26), (bx1, VH - 14), (60, 60, 60), 1)
        cv2.rectangle(out, (bx0 + 2, VH - 24), (bx0 + 2 + int((bx1 - bx0 - 4) * k), VH - 16), (90, 220, 120), -1)
        return out


# ================================================================ gravação (9:16)

SESSION = {}


def new_session_dir(src):
    """Cria (uma vez por execução) gravacoes/<data>_<hora>_<fonte>/ ao lado do script, com info.txt."""
    if "dir" in SESSION:
        return SESSION["dir"]
    root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "gravacoes")
    slug = re.sub(r"[^A-Za-z0-9]+", "-", to_ascii(os.path.splitext(src.name)[0])).strip("-")[:40] or "fonte"
    d = os.path.join(root, f"{time.strftime('%Y-%m-%d_%H-%M-%S')}_{src.kind}_{slug}")
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, "info.txt"), "w", encoding="utf-8") as f:
        f.write(f"inicio: {time.strftime('%Y-%m-%d %H:%M:%S')}\n"
                f"fonte: {src.kind} ({src.name})\n"
                f"{src.describe()}\n"
                f"saida: 9:16 (1080x1920), 60 fps, H.264\n")
    SESSION["dir"] = d
    print("pasta da sessão:", d, flush=True)
    return d


def save_hash_log(app):
    if "dir" not in SESSION:
        return
    with open(os.path.join(SESSION["dir"], "hashes.txt"), "w", encoding="utf-8") as f:
        f.write("quadro\ttipo\talvo\tsha1\tendereco\tx\ty\n")
        f.write("\n".join(app.motion.all_log))


def find_ffmpeg():
    import shutil
    return shutil.which("ffmpeg")


def pick_encoder(ff):
    """h264_nvenc (GPU NVIDIA) se funcionar; senão libx264 na CPU."""
    import subprocess
    if "enc" not in SESSION:
        ok = subprocess.run([ff, "-v", "error", "-f", "lavfi", "-i", "color=s=256x256:d=0.1", "-c:v", "h264_nvenc",
                             "-f", "null", "-"], capture_output=True).returncode == 0
        SESSION["enc"] = (["-c:v", "h264_nvenc", "-preset", "p5", "-rc", "vbr", "-cq", "19", "-b:v", "0"] if ok
                          else ["-c:v", "libx264", "-preset", "veryfast", "-crf", "19"])
    return SESSION["enc"]


class Recorder:
    """Grava `seconds` segundos SÓ na versão 9:16 (1080x1920), direto no ffmpeg:
    os quadros vão por pipe, cada um com o horário real de chegada, e o ffmpeg entrega
    o arquivo a 60 fps em H.264 (na GPU NVIDIA quando houver). Sem ffmpeg: .avi MJPG."""

    OUT_FPS = 60
    VW, VH = 1080, 1920

    def __init__(self, app, seconds=60, fps=None, base=None):
        """fps=None: ao vivo (tempo real). fps=60: offline, quadro a quadro."""
        import queue
        import subprocess
        import threading
        self.app, self.seconds = app, seconds
        self.realtime = fps is None
        self.fps = fps or 30
        if base is None:
            d = new_session_dir(app.src)
            n = 1
            while os.path.exists(os.path.join(d, f"gravacao_{n:02d}_9x16_60fps.mp4")):
                n += 1
            base = os.path.join(d, f"gravacao_{n:02d}")
        self.final = base + "_9x16_60fps.mp4"
        self.total = int(seconds * self.fps)
        self.n = 0
        ff = find_ffmpeg()
        self.proc = self.writer = None
        if ff:
            timing = ["-use_wallclock_as_timestamps", "1"] if self.realtime else ["-r", str(self.fps)]
            cmd = [ff, "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgr24",
                   "-s", f"{self.VW}x{self.VH}", *timing, "-i", "-",
                   "-vf", f"fps={self.OUT_FPS}", *pick_encoder(ff), "-pix_fmt", "yuv420p",
                   "-movflags", "+faststart", self.final]
            self.proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
        else:
            self.final = base + "_9x16.avi"
            self.writer = cv2.VideoWriter(self.final, cv2.VideoWriter_fourcc(*"MJPG"), self.fps,
                                          (self.VW, self.VH))
        self.q = queue.Queue(maxsize=4)
        self.thread = threading.Thread(target=self._writer, daemon=True)
        self.thread.start()
        self.t0 = time.perf_counter()
        print(f"gravando {seconds:g}s -> {self.final}", flush=True)

    def _writer(self):
        """Monta a versão 9:16 e entrega ao ffmpeg, numa thread própria (não trava a janela)."""
        while True:
            snap = self.q.get()
            if snap is None:
                break
            img = self.app.vertical(snap)
            try:
                if self.proc:
                    self.proc.stdin.write(img.tobytes())
                else:
                    self.writer.write(img)
            except (BrokenPipeError, OSError):
                break

    @property
    def done(self):
        if self.realtime:
            return time.perf_counter() - self.t0 >= self.seconds
        return self.n >= self.total

    def remaining(self):
        if self.realtime:
            return max(0.0, self.seconds - (time.perf_counter() - self.t0))
        return max(0.0, self.seconds - self.n / self.fps)

    def add(self, canvas=None):
        if self.done:
            return
        self.q.put(self.app.snapshot())
        self.n += 1

    def close(self, wait=True):
        self.q.put(None)
        self.thread.join()
        if self.proc:
            self.proc.stdin.close()
            self.proc.wait()
        else:
            self.writer.release()
        print("salvo:", self.final, flush=True)


# ================================================================ main

def export(app, src, out, seconds=60):
    ext = os.path.splitext(out)[1].lower()
    if src.still is not None and ext in IMG_EXT:
        for i in range(30):  # simula o tempo até depois do boot
            app.vt = App.BOOT_END + 2 + i / 30
            app.state["frame"] = i
            canvas, _ = app.compose(src.still)
        out_v = os.path.splitext(out)[0] + "_9x16" + ext
        cv2.imencode(ext, app.vertical())[1].tofile(out_v)
        print("salvo:", out_v)
        return
    # vídeo: renderiza `seconds` segundos (com o boot) nos dois formatos, quadro a quadro, sem perder nada
    fps = 60  # offline: 60 quadros distintos por segundo
    rec = Recorder(app, seconds, fps, base=os.path.splitext(out)[0])
    step = src.fps / fps if src.kind == "video" else 1.0
    pos = 0.0
    frame = src.read()
    for i in range(rec.total):
        pos += step
        while src.kind == "video" and pos >= 1.0:  # acompanha o fps do vídeo de origem
            frame = src.read()
            pos -= 1.0
        if src.kind == "webcam":
            frame = src.read()
        app.vt = i / fps
        app.state.update(frame=i, fps=fps)
        canvas, _ = app.compose(frame)
        rec.add(canvas)
        if i % 60 == 0:
            print(f"\r{i}/{rec.total} quadros", end="", flush=True)
    print()
    rec.close(wait=True)
    print("(sem áudio)")


def main():
    ap = argparse.ArgumentParser(description="Imagem/vídeo -> ASCII com o código rodando embaixo")
    ap.add_argument("entrada", nargs="?", help="imagem, vídeo ou índice da webcam (0)")
    ap.add_argument("--size", help="tamanho da janela, ex.: 1600x900")
    ap.add_argument("--fonte", type=int, default=7, help="tamanho da fonte da arte (menor = mais detalhe)")
    ap.add_argument("--modo", choices=MODES, default="cor")
    ap.add_argument("--out", help="exporta para .mp4 (vídeo) ou .png (imagem) em vez de abrir janela;"
                                  " grava só a versão _9x16")
    ap.add_argument("--nao-gravar", action="store_true",
                    help="não grava automaticamente (por padrão grava 1 min desde a inicialização)")
    ap.add_argument("--gravar", action="store_true", help=argparse.SUPPRESS)
    ap.add_argument("--duracao", type=float, default=60, help="segundos de gravação (padrão 60)")
    a = ap.parse_args()

    arg = a.entrada or pick_file() or "0"   # sem arquivo: tenta a webcam
    if a.size:
        W, H = map(int, a.size.lower().split("x"))
    else:
        sw, sh = screen_size()
        W, H = int(sw * 0.94) // 2 * 2, int(sh * 0.86) // 2 * 2

    font = find_font()
    print("preparando glifos e tabela de formas...", flush=True)
    eng = Engine(font, a.fonte)
    eng.mode = MODES.index(a.modo)
    src = Source(arg)
    app = App(src, eng, W, H, font)

    if a.out:
        export(app, src, a.out, a.duracao)
        return

    win = f"ASCII - {src.name}"
    cv2.namedWindow(win, cv2.WINDOW_AUTOSIZE)
    st = app.state
    frame = src.read()
    t_prev = time.perf_counter()
    delay = 1.0 / src.fps
    shot = 0
    app.restart()
    new_session_dir(src)                       # pasta da sessão criada já na inicialização
    rec = None if a.nao_gravar else Recorder(app, a.duracao)   # grava desde o boot
    saved_until = 0.0
    while True:
        t0 = time.perf_counter()
        if not st["paused"] and src.still is None:
            frame = src.read()
            st["frame"] += 1
        canvas, center = app.compose(frame)
        shown = canvas
        if rec is not None:
            rec.add(canvas)   # o que vai para o arquivo não leva o selo REC
            shown = canvas.copy()
            left = rec.remaining()
            on = int(time.time() * 2) % 2 == 0
            label = f"REC {int(left) // 60:02d}:{int(left) % 60:02d}"
            (tw, _), _ = cv2.getTextSize(label, cv2.FONT_HERSHEY_SIMPLEX, 0.55, 1)
            x = W - tw - 16
            cv2.rectangle(shown, (x - 26, H - 22), (W - 6, H - 2), (0, 0, 0), -1)
            if on:
                cv2.circle(shown, (x - 12, H - 12), 6, (40, 40, 255), -1)
            cv2.putText(shown, label, (x, H - 6), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (80, 80, 255), 1, cv2.LINE_AA)
            if rec.done:
                rec.close()
                save_hash_log(app)
                rec = None
                saved_until = time.time() + 5
        elif time.time() < saved_until:
            shown = canvas.copy()
            msg = "SALVO: 9:16 (60 fps)"
            (tw, _), _ = cv2.getTextSize(msg, cv2.FONT_HERSHEY_SIMPLEX, 0.55, 1)
            cv2.rectangle(shown, (W - tw - 22, H - 22), (W - 6, H - 2), (0, 0, 0), -1)
            cv2.putText(shown, msg, (W - tw - 14, H - 6), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (120, 255, 150), 1,
                        cv2.LINE_AA)
        cv2.imshow(win, shown)

        now = time.perf_counter()
        st["fps"] = 0.9 * st["fps"] + 0.1 * (1.0 / max(now - t_prev, 1e-6))
        t_prev = now
        wait = max(1, int((delay - (now - t0)) * 1000)) if src.kind == "video" else 1
        k = cv2.waitKey(wait) & 0xFF
        if k in (ord("q"), 27):
            break
        if st["frame"] > 5 and cv2.getWindowProperty(win, cv2.WND_PROP_VISIBLE) < 1:
            break
        if k == ord(" "):
            st["paused"] = not st["paused"]
        elif k in (ord("+"), ord("=")):
            eng.set_size(eng.size - 1)   # fonte menor = mais caracteres = mais detalhe
        elif k in (ord("-"), ord("_")):
            eng.set_size(eng.size + 1)
        elif k == ord("c"):
            eng.mode = (eng.mode + 1) % len(MODES)
        elif k == ord("i"):
            eng.invert = not eng.invert
        elif k == ord("b"):
            eng.cell_bg = not eng.cell_bg
        elif k == ord("e"):
            eng.edges = not eng.edges
        elif k == ord("g"):
            eng.glow = not eng.glow
        elif k == ord("r"):
            app.restart()
        elif k == ord("v"):
            if rec is None:
                rec = Recorder(app, a.duracao)
            else:  # apertar de novo encerra antes do tempo
                rec.close()
                rec = None
        elif k == ord("s"):
            shot += 1
            base = os.path.join(new_session_dir(src), f"print_{time.strftime('%H%M%S')}_{shot}")
            cv2.imencode(".png", canvas)[1].tofile(base + "_tela.png")
            cv2.imencode(".png", center)[1].tofile(base + "_arte.png")
            print("salvo:", base + "_tela.png /", base + "_arte.png", flush=True)
    cv2.destroyAllWindows()
    if rec is not None:  # fechou no meio da gravação: salva o que já foi gravado
        print("fechando: salvando o que já foi gravado...", flush=True)
        rec.close(wait=True)
    save_hash_log(app)


if __name__ == "__main__":
    main()
