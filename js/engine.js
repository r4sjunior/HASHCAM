'use strict';
/* ASCII SPLIT (web) - motor: glifos, tabela de formas, arte ASCII, movimento, mosaico de efeitos.
   Port do python/ascii_split.py. Todas as cores aqui são RGB (no Python eram BGR). */

const CHARS = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join('');
const SUB_H = 3, SUB_W = 2;      // cada célula é analisada em 3x2 sub-blocos (a forma do glifo)
const Q = 7;                     // níveis por sub-bloco -> 7^6 = 117.649 formas possíveis
const MODES = ['cor', 'matrix', 'papel', 'ambar'];
const FONT_STACK = 'ui-monospace, Menlo, Consolas, "Roboto Mono", "Droid Sans Mono", "DejaVu Sans Mono", "Courier New", monospace';
const monoFont = (px, bold) => `${bold ? 'bold ' : ''}${px}px ${FONT_STACK}`;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const rnd = Math.random;
const css = (c, a) => a == null
  ? `rgb(${c[0] * 255 | 0},${c[1] * 255 | 0},${c[2] * 255 | 0})`
  : `rgba(${c[0] * 255 | 0},${c[1] * 255 | 0},${c[2] * 255 | 0},${a})`;

function makeCanvas(w = 1, h = 1) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}
function ctx2d(c) { return c.getContext('2d', { willReadFrequently: true }); }

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ================================================================ sha1 (síncrono, para os hashes na tela)
function sha1(bytes) {
  const l = bytes.length, nb = (((l + 8) >> 6) + 1) * 16, w = new Int32Array(nb);
  for (let i = 0; i < l; i++) w[i >> 2] |= bytes[i] << (24 - (i & 3) * 8);
  w[l >> 2] |= 0x80 << (24 - (l & 3) * 8);
  w[nb - 1] = l * 8;
  let h0 = 0x67452301, h1 = 0xEFCDAB89 | 0, h2 = 0x98BADCFE | 0, h3 = 0x10325476, h4 = 0xC3D2E1F0 | 0;
  const W = new Int32Array(80);
  for (let i = 0; i < nb; i += 16) {
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let j = 0; j < 80; j++) {
      if (j < 16) W[j] = w[i + j];
      else { const x = W[j - 3] ^ W[j - 8] ^ W[j - 14] ^ W[j - 16]; W[j] = (x << 1) | (x >>> 31); }
      let f;
      if (j < 20) f = ((b & c) | (~b & d)) + 0x5A827999;
      else if (j < 40) f = (b ^ c ^ d) + 0x6ED9EBA1;
      else if (j < 60) f = ((b & c) | (b & d) | (c & d)) + 0x8F1BBCDC;
      else f = (b ^ c ^ d) + 0xCA62C1D6;
      const t = (((a << 5) | (a >>> 27)) + f + e + W[j]) | 0;
      e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = t;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0; h4 = (h4 + e) | 0;
  }
  return [h0, h1, h2, h3, h4].map(x => (x >>> 0).toString(16).padStart(8, '0')).join('');
}
const TE = new TextEncoder();
const sha1s = s => sha1(TE.encode(s));

// ================================================================ glifos

class Atlas {
  /** Rasteriza os 95 caracteres numa grade fixa; render() desenha grades de texto pixel a pixel. */
  constructor(size) {
    const c = makeCanvas(), x = ctx2d(c);
    x.font = monoFont(size);
    const m = x.measureText('Mg|');
    const asc = Math.ceil(m.fontBoundingBoxAscent || size * 0.8);
    const desc = Math.ceil(m.fontBoundingBoxDescent || size * 0.22);
    this.size = size;
    this.cw = Math.max(2, Math.round(x.measureText('M').width));
    this.ch = Math.max(3, asc + desc);
    const n = CHARS.length;
    c.width = this.cw * n; c.height = this.ch;
    x.font = monoFont(size); x.fillStyle = '#fff'; x.textBaseline = 'alphabetic';
    for (let i = 0; i < n; i++) x.fillText(CHARS[i], i * this.cw, asc);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    const { cw, ch } = this;
    this.g8 = new Uint8Array(n * ch * cw);     // [glifo][y][x] = cobertura 0..255
    for (let i = 0; i < n; i++)
      for (let y = 0; y < ch; y++)
        for (let xx = 0; xx < cw; xx++)
          this.g8[(i * ch + y) * cw + xx] = d[(y * c.width + i * cw + xx) * 4 + 3];
    this.cv = makeCanvas();
    this.ctx = ctx2d(this.cv);
  }

  /** idx: índices de caractere; fg/bg: cores RGB 0..1 por célula (bg pode ser null). Devolve um canvas. */
  render(idx, fg, bg, cols, rows) {
    const { cw, ch, g8 } = this, W = cols * cw, H = rows * ch;
    if (this.cv.width !== W || this.cv.height !== H || !this.u32) {
      this.cv.width = W; this.cv.height = H;
      this.img = this.ctx.createImageData(W, H);
      this.u32 = new Uint32Array(this.img.data.buffer);
    }
    const u = this.u32, gl = ch * cw, K = 1 / 255;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const k = r * cols + c, f = k * 3;
        const fr = clamp(fg[f] * 255, 0, 255), fgg = clamp(fg[f + 1] * 255, 0, 255), fb = clamp(fg[f + 2] * 255, 0, 255);
        let br = 0, bgg = 0, bb = 0;
        if (bg) { br = clamp(bg[f] * 255, 0, 255); bgg = clamp(bg[f + 1] * 255, 0, 255); bb = clamp(bg[f + 2] * 255, 0, 255); }
        const onPx = (0xff000000 | (fb << 16) | (fgg << 8) | fr) >>> 0;     // pixel todo aceso
        const offPx = (0xff000000 | (bb << 16) | (bgg << 8) | br) >>> 0;   // pixel todo apagado
        let o = r * ch * W + c * cw, gi = idx[k] * gl;
        for (let y = 0; y < ch; y++, o += W) {
          for (let x = 0; x < cw; x++, gi++) {
            const m = g8[gi];
            if (m === 0) u[o + x] = offPx;
            else if (m === 255) u[o + x] = onPx;
            else {
              const a = m * K, b = 1 - a;
              u[o + x] = 0xff000000 | (((fb * a + bb * b) | 0) << 16) | (((fgg * a + bgg * b) | 0) << 8) | ((fr * a + br * b) | 0);
            }
          }
        }
      }
    }
    this.ctx.putImageData(this.img, 0, 0);
    return this.cv;
  }
}

let LUT = null;
/** Para cada uma das 7^6 formas possíveis de célula, o caractere mais parecido (calculado uma vez). */
function buildLut() {
  const a = new Atlas(18), { cw, ch, g8 } = a, n = CHARS.length;
  const vec = new Float32Array(n * 6);
  let mx = 1e-6;
  for (let i = 0; i < n; i++)
    for (let sy = 0; sy < SUB_H; sy++)
      for (let sx = 0; sx < SUB_W; sx++) {
        const y0 = Math.floor(sy * ch / SUB_H), y1 = Math.floor((sy + 1) * ch / SUB_H);
        const x0 = Math.floor(sx * cw / SUB_W), x1 = Math.floor((sx + 1) * cw / SUB_W);
        let s = 0, cnt = 0;
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { s += g8[(i * ch + y) * cw + x]; cnt++; }
        const v = s / Math.max(1, cnt) / 255;
        vec[i * 6 + sy * SUB_W + sx] = v;
        if (v > mx) mx = v;
      }
  const F = new Float32Array(n * 7), FF = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let m = 0, ss = 0;
    for (let k = 0; k < 6; k++) { const v = vec[i * 6 + k] / mx; F[i * 7 + k] = v; m += v; ss += v * v; }
    F[i * 7 + 6] = m / 6 * 2.5;                   // tom médio pesa mais
    FF[i] = ss + F[i * 7 + 6] ** 2;
  }
  const N = Q ** 6, lut = new Uint8Array(N), g = new Float32Array(7);
  for (let code = 0; code < N; code++) {
    let c = code, m = 0;
    for (let k = 5; k >= 0; k--) { const v = (c % Q) / (Q - 1); g[k] = v; m += v; c = (c / Q) | 0; }
    g[6] = m / 6 * 2.5;
    let best = 0, bd = 1e9;
    for (let i = 0; i < n; i++) {
      const o = i * 7;
      const d = FF[i] - 2 * (g[0] * F[o] + g[1] * F[o + 1] + g[2] * F[o + 2] + g[3] * F[o + 3]
        + g[4] * F[o + 4] + g[5] * F[o + 5] + g[6] * F[o + 6]);
      if (d < bd) { bd = d; best = i; }
    }
    lut[code] = best;
  }
  LUT = lut;
  return lut;
}

class Stopwatch {
  constructor() { this.t = performance.now(); this.laps = []; }
  lap(name) { const now = performance.now(); this.laps.push([name, now - this.t]); this.t = now; }
}

class Engine {
  constructor(size) {
    this.mode = 0; this.invert = false; this.cellBg = false; this.edges = true; this.glow = true;
    this.gamma = 0.9;
    this.intensity = 1.0;   // 0..1: começa baixa e sobe até 100% em 30 s
    this.heat = null;       // mapa de movimento (acende as células)
    this.reveal = null;     // função do boot (revela caractere por caractere)
    this.cache = {};
    this.setSize(size);
  }
  setSize(s) {
    this.size = clamp(Math.round(s), 5, 28);
    this.atlas = this.cache[this.size] || (this.cache[this.size] = new Atlas(this.size));
  }
  gridFor(sw, sh, bw, bh) {
    const s = Math.min(bw / sw, bh / sh);
    return [Math.max(4, Math.floor(sw * s / this.atlas.cw)), Math.max(4, Math.floor(sh * s / this.atlas.ch))];
  }
}

// ================================================================ o coração (aparece na tela)

function asciiFrame(frame, eng, cols, rows) {
  const sw = new Stopwatch();
  // 1. reduz o quadro: cada célula vira 3x2 amostras (a forma)
  const img = sample(frame, cols * SUB_W, rows * SUB_H);
  sw.lap("amostrar");
  // 2. luminância com contraste local para não perder detalhe
  let lum = equalize(luminance(img));
  if (eng.edges) lum = unsharp(lum, img.width, img.height, 1.6);
  sw.lap("luminancia");
  // 3. separa em células (rows, cols, 6) e quantiza cada sub-bloco
  const inverter = eng.invert !== (MODES[eng.mode] === "papel");
  const { shape, tone } = quantize(lum, cols, rows, eng.gamma, inverter);
  sw.lap("quantizar");
  // 4. tabela pré-calculada: forma -> caractere mais parecido
  let idx = shape.map(s => LUT[s]);
  sw.lap("casar glifos");
  // 5. cor de cada célula
  let { fg, bg } = colorize(img, tone, eng, cols, rows);
  fade(fg, eng.intensity);  // pouca cor no começo, 100% em 30 s
  sw.lap("colorir");
  // 6. onde há movimento, as células acendem
  if (eng.heat) heatUp(fg, eng.heat, cols, rows);
  sw.lap("movimento");
  // 7. boot: a imagem é reconstruída caractere por caractere
  if (eng.reveal) [idx, fg] = eng.reveal(idx, fg, cols, rows);
  // 8. desenha os caracteres
  const art = eng.atlas.render(idx, fg, bg, cols, rows);
  sw.lap("rasterizar");
  // 9. brilho de fósforo (bloom) + scanlines
  if (eng.glow && MODES[eng.mode] !== "papel") bloom(art, eng.intensity);
  sw.lap("bloom");
  return { art, idx, sw };
}

// ---------------------------------------------------------------- etapas do asciiFrame

const SAMP = makeCanvas(), SAMP_CTX = ctx2d(SAMP);
const HALVES = [];
function sample(frame, w, h) {
  if (SAMP.width !== w || SAMP.height !== h) { SAMP.width = w; SAMP.height = h; }
  // reduções grandes em metades sucessivas: cada passo bilinear de 2x é uma média 2x2
  // (sem serrilhado e bem mais barato que a qualidade "high" do canvas)
  let src = frame, k = 0;
  while (src.width > w * 2 && src.height > h * 2) {
    const c = HALVES[k] || (HALVES[k] = makeCanvas()), x = c.getContext('2d');
    const hw = Math.max(w, src.width >> 1), hh = Math.max(h, src.height >> 1);
    if (c.width !== hw || c.height !== hh) { c.width = hw; c.height = hh; }
    x.imageSmoothingQuality = 'low';
    x.drawImage(src, 0, 0, hw, hh);
    src = c; k++;
  }
  SAMP_CTX.imageSmoothingQuality = 'low';
  SAMP_CTX.drawImage(src, 0, 0, w, h);
  return SAMP_CTX.getImageData(0, 0, w, h);
}

function luminance(img) {
  const d = img.data, n = img.width * img.height, L = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) L[i] = (0.2126 * d[j] + 0.7152 * d[j + 1] + 0.0722 * d[j + 2]) / 255;
  return L;
}

/** contraste local "CLAHE-lite": histograma com limite de corte, misturado à imagem original */
function equalize(L) {
  const B = 64, hist = new Float32Array(B), n = L.length;
  for (let i = 0; i < n; i++) hist[Math.min(B - 1, L[i] * B | 0)]++;
  const lim = 2.2 * n / B;
  let excess = 0;
  for (let b = 0; b < B; b++) if (hist[b] > lim) { excess += hist[b] - lim; hist[b] = lim; }
  const cdf = new Float32Array(B);
  let acc = 0;
  for (let b = 0; b < B; b++) { acc += hist[b] + excess / B; cdf[b] = acc / n; }
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = 0.65 * cdf[Math.min(B - 1, L[i] * B | 0)] + 0.35 * L[i];
  return out;
}

function unsharp(L, w, h, amt) {
  const tmp = new Float32Array(L.length), bl = new Float32Array(L.length);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) tmp[o + x] = (L[o + Math.max(0, x - 1)] + L[o + x] + L[o + Math.min(w - 1, x + 1)]) / 3;
  }
  for (let y = 0; y < h; y++) {
    const a = Math.max(0, y - 1) * w, b = y * w, c = Math.min(h - 1, y + 1) * w;
    for (let x = 0; x < w; x++) bl[b + x] = (tmp[a + x] + tmp[b + x] + tmp[c + x]) / 3;
  }
  for (let i = 0; i < L.length; i++) bl[i] = clamp(L[i] * amt - bl[i] * (amt - 1), 0, 1);
  return bl;
}

const GAMMA_LUT = { g: null, t: null };
function quantize(L, cols, rows, gamma, inverter) {
  if (GAMMA_LUT.g !== gamma) {
    GAMMA_LUT.g = gamma;
    GAMMA_LUT.t = new Uint8Array(256).map((_, i) => Math.min(Q - 1, Math.floor((i / 255) ** gamma * (Q - 1) + 0.5)));
  }
  const gl = GAMMA_LUT.t, W = cols * SUB_W, n = cols * rows;
  const shape = new Uint32Array(n), tone = new Float32Array(n);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      let code = 0, t = 0;
      for (let sy = 0; sy < SUB_H; sy++)
        for (let sx = 0; sx < SUB_W; sx++) {
          let v = L[(r * SUB_H + sy) * W + c * SUB_W + sx];
          if (inverter) v = 1 - v;
          t += v;
          code = code * Q + gl[v * 255 | 0];
        }
      shape[r * cols + c] = code;
      tone[r * cols + c] = t / 6;
    }
  return { shape, tone };
}

function rgb2hsv(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) {
    if (mx === r) h = ((g - b) / d + 6) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
  }
  return [h, mx ? d / mx : 0, mx];
}
function hsv2rgb(h, s, v, out, o) {
  const c = v * s, x = c * (1 - Math.abs(h % 2 - 1)), m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 1) { r = c; g = x; } else if (h < 2) { r = x; g = c; } else if (h < 3) { g = c; b = x; }
  else if (h < 4) { g = x; b = c; } else if (h < 5) { r = x; b = c; } else { r = c; b = x; }
  out[o] = r + m; out[o + 1] = g + m; out[o + 2] = b + m;
}

function colorize(img, tone, eng, cols, rows) {
  const mode = MODES[eng.mode], n = cols * rows, fg = new Float32Array(n * 3);
  let bg = null;
  if (mode === 'cor') {
    const d = img.data, W = img.width;
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        let R = 0, G = 0, B = 0;
        for (let sy = 0; sy < SUB_H; sy++)
          for (let sx = 0; sx < SUB_W; sx++) {
            const j = ((r * SUB_H + sy) * W + c * SUB_W + sx) * 4;
            R += d[j]; G += d[j + 1]; B += d[j + 2];
          }
        const [h, s, v] = rgb2hsv(R / 1530, G / 1530, B / 1530);
        hsv2rgb(h, Math.min(1, s * 1.35), 0.25 + 0.75 * Math.sqrt(v), fg, (r * cols + c) * 3);
      }
    if (eng.cellBg) bg = fg.map(v => v * 0.16);
    return { fg, bg };
  }
  if (mode === 'papel') {
    bg = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      fg[i * 3] = 0.09; fg[i * 3 + 1] = 0.10; fg[i * 3 + 2] = 0.12;
      bg[i * 3] = 0.95; bg[i * 3 + 1] = 0.93; bg[i * 3 + 2] = 0.86;
    }
    return { fg, bg };
  }
  const tint = mode === 'matrix' ? [0.35, 1.0, 0.45] : [1.0, 0.68, 0.15];
  const back = mode === 'matrix' ? [0, 0.05, 0] : [0.07, 0.03, 0];
  for (let i = 0; i < n; i++) {
    const t = 0.45 + 0.55 * tone[i];
    fg[i * 3] = t * tint[0]; fg[i * 3 + 1] = t * tint[1]; fg[i * 3 + 2] = t * tint[2];
  }
  if (eng.cellBg) { bg = new Float32Array(n * 3); for (let i = 0; i < n * 3; i++) bg[i] = back[i % 3]; }
  return { fg, bg };
}

function fade(fg, k) {
  if (k >= 1) return;
  for (let i = 0; i < fg.length; i += 3) {
    const m = (fg[i] + fg[i + 1] + fg[i + 2]) / 3 * (1 - k) * 0.55;
    fg[i] = fg[i] * k + m; fg[i + 1] = fg[i + 1] * k + m; fg[i + 2] = fg[i + 2] * k + m;
  }
}

function heatUp(fg, heat, cols, rows) {
  const { data, w, h } = heat;
  for (let r = 0; r < rows; r++) {
    const y0 = Math.floor(r * h / rows), y1 = Math.max(y0 + 1, Math.floor((r + 1) * h / rows));
    for (let c = 0; c < cols; c++) {
      const x0 = Math.floor(c * w / cols), x1 = Math.max(x0 + 1, Math.floor((c + 1) * w / cols));
      let s = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) s += data[y * w + x];
      const v = 0.7 * s / ((y1 - y0) * (x1 - x0));
      if (v < 0.01) continue;
      const o = (r * cols + c) * 3;
      fg[o] = fg[o] * (1 - v) + 0.75 * v; fg[o + 1] = fg[o + 1] * (1 - v) + v; fg[o + 2] = fg[o + 2] * (1 - v) + v;
    }
  }
}

const G1 = makeCanvas(), G1C = G1.getContext('2d'), G2 = makeCanvas(), G2C = G2.getContext('2d');
let SCAN_PAT = null;
function bloom(cv, k) {
  const w = cv.width, h = cv.height, x = cv.getContext('2d');
  const w1 = Math.max(1, w / 3 | 0), h1 = Math.max(1, h / 3 | 0), w2 = Math.max(1, w / 9 | 0), h2 = Math.max(1, h / 9 | 0);
  if (G1.width !== w1 || G1.height !== h1) { G1.width = w1; G1.height = h1; }
  if (G2.width !== w2 || G2.height !== h2) { G2.width = w2; G2.height = h2; }
  G1C.imageSmoothingQuality = 'low'; G1C.drawImage(cv, 0, 0, w1, h1);
  G2C.imageSmoothingQuality = 'low'; G2C.drawImage(G1, 0, 0, w2, h2);
  x.save();
  x.imageSmoothingEnabled = true;
  x.globalCompositeOperation = 'lighter';
  x.globalAlpha = 0.45 * k; x.drawImage(G1, 0, 0, w, h);
  x.globalAlpha = 0.5 * k; x.drawImage(G2, 0, 0, w, h);
  if (k > 0.5) {   // aberração cromática: um fantasma deslocado de cada lado
    x.globalAlpha = 0.16 * (k - 0.5) * 2;
    x.globalCompositeOperation = 'lighter';
    x.drawImage(cv, 1, 0); x.drawImage(cv, -1, 0);
  }
  if (!SCAN_PAT) {
    const p = makeCanvas(1, 4), pc = p.getContext('2d');
    pc.fillStyle = 'rgba(0,0,0,0.3)'; pc.fillRect(0, 2, 1, 1);
    SCAN_PAT = x.createPattern(p, 'repeat');
  }
  x.globalCompositeOperation = 'source-over'; x.globalAlpha = 1;
  x.fillStyle = SCAN_PAT; x.fillRect(0, 0, w, h);   // scanlines
  x.restore();
}

// ================================================================ movimento (painel esquerdo)

class Motion {
  constructor() { this.W = 160; this.cv = makeCanvas(); this.ctx = ctx2d(this.cv); this.reset(); }
  reset() {
    this.bg = null; this.heat = null; this.targets = []; this.nextId = 1;
    this.log = []; this.frameNo = 0; this.amount = 0; this.size = [1, 1];
  }
  update(frame) {
    const w = frame.width, h = frame.height, sw = this.W, sh = Math.max(8, Math.round(h * sw / w)), s = w / sw;
    if (this.cv.width !== sw || this.cv.height !== sh) { this.cv.width = sw; this.cv.height = sh; }
    this.ctx.drawImage(frame, 0, 0, sw, sh);
    const d = this.ctx.getImageData(0, 0, sw, sh).data, n = sw * sh;
    if (!this.g0 || this.g0.length !== n) { this.g0 = new Float32Array(n); this.gt = new Float32Array(n); this.g = new Float32Array(n); }
    const g0 = this.g0, gt = this.gt, g = this.g;
    for (let i = 0, j = 0; i < n; i++, j += 4) g0[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
    for (let y = 0; y < sh; y++) {                   // borrão 3x3 (separável)
      const o = y * sw;
      gt[o] = (g0[o] + g0[o + 1]) / 2; gt[o + sw - 1] = (g0[o + sw - 1] + g0[o + sw - 2]) / 2;
      for (let x = 1; x < sw - 1; x++) gt[o + x] = (g0[o + x - 1] + g0[o + x] + g0[o + x + 1]) / 3;
    }
    for (let x = 0; x < sw; x++) { g[x] = (gt[x] + gt[x + sw]) / 2; g[n - sw + x] = (gt[n - sw + x] + gt[n - 2 * sw + x]) / 2; }
    for (let i = sw; i < n - sw; i++) g[i] = (gt[i - sw] + gt[i] + gt[i + sw]) / 3;
    if (!this.bg || this.bg.length !== n) {
      this.bg = Float32Array.from(g);
      this.heat = { data: new Float32Array(n), w: sw, h: sh };
    }
    let m = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      m[i] = Math.abs(g[i] - Math.round(this.bg[i])) > 22 ? 1 : 0;
      this.bg[i] += (g[i] - this.bg[i]) * 0.08;
    }
    m = dilate(dilate(m, sw, sh), sw, sh);
    const hd = this.heat.data;
    let on = 0;
    for (let i = 0; i < n; i++) { hd[i] = Math.max(hd[i] * 0.86, m[i]); on += m[i]; }
    this.amount = on / n;
    let dets = blobs(m, sw, sh).slice(0, 6).map(b => [(b.x + b.w / 2) * s, (b.y + b.h / 2) * s, b.w * s, b.h * s]);
    let kind = 'MOV';
    if (!dets.length) {   // nada se mexe: varre os pontos de maior detalhe
      const pts = corners(g, sw, sh);
      if (pts.length) {
        const k = Math.floor(this.frameNo / 24);
        dets = [];
        for (let j = 0; j < Math.min(3, pts.length); j++) {
          const p = pts[(k + j) % pts.length];
          dets.push([p[0] * s, p[1] * s, 18 * s, 18 * s]);
        }
        kind = 'SCAN';
      }
    }
    this.match(dets, kind, w, h);
    this.frameNo++;
    this.size = [w, h];
  }
  match(dets, kind, w, h) {
    const fresh = [];
    for (const [cx, cy, bw, bh] of dets) {
      let best = null, bd = 1e9;
      for (const t of this.targets) {
        if (fresh.includes(t)) continue;
        const dd = Math.hypot(t.cx - cx, t.cy - cy);
        if (dd < bd) { best = t; bd = dd; }
      }
      let t;
      if (best && bd < Math.max(60 * w / 640, 0.15 * w)) {
        best.cx += (cx - best.cx) * 0.35; best.cy += (cy - best.cy) * 0.35;
        best.bw += (bw - best.bw) * 0.35; best.bh += (bh - best.bh) * 0.35;
        best.age++;
        t = best;
      } else {
        t = { id: this.nextId++, cx, cy, bw, bh, age: 0 };
      }
      t.kind = kind;
      const ix = clamp(t.cx | 0, 0, w - 1), iy = clamp(t.cy | 0, 0, h - 1);
      t.hash = sha1s(`${ix}:${iy}:${this.frameNo}`).slice(0, 10);
      t.addr = iy * w + ix;
      if (t.age === 0 || this.frameNo % 8 === 0) {
        this.log.push(`${kind[0]} T${String(t.id % 100).padStart(2, '0')} ${t.hash} 0x${t.addr.toString(16).toUpperCase().padStart(7, '0')} ${String(ix).padStart(4)},${String(iy).padStart(4)}`);
        if (this.log.length > 80) this.log.shift();
      }
      fresh.push(t);
    }
    this.targets = fresh;
  }
}

function dilate(m, w, h) {
  const t = new Uint8Array(m.length), o = new Uint8Array(m.length);
  for (let y = 0; y < h; y++) {
    const r = y * w;
    for (let x = 0; x < w; x++) t[r + x] = m[r + x] | (x > 0 ? m[r + x - 1] : 0) | (x < w - 1 ? m[r + x + 1] : 0);
  }
  for (let y = 0; y < h; y++) {
    const r = y * w;
    for (let x = 0; x < w; x++) o[r + x] = t[r + x] | (y > 0 ? t[r + x - w] : 0) | (y < h - 1 ? t[r + x + w] : 0);
  }
  return o;
}

/** componentes conectados da máscara -> caixas, das maiores para as menores */
function blobs(m, w, h) {
  const lab = new Uint8Array(m.length), stack = new Int32Array(m.length), out = [];
  for (let i = 0; i < m.length; i++) {
    if (!m[i] || lab[i]) continue;
    let sp = 0, cnt = 0, x0 = w, y0 = h, x1 = 0, y1 = 0;
    stack[sp++] = i; lab[i] = 1;
    while (sp) {
      const p = stack[--sp], x = p % w, y = (p / w) | 0;
      cnt++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && m[p - 1] && !lab[p - 1]) { lab[p - 1] = 1; stack[sp++] = p - 1; }
      if (x < w - 1 && m[p + 1] && !lab[p + 1]) { lab[p + 1] = 1; stack[sp++] = p + 1; }
      if (y > 0 && m[p - w] && !lab[p - w]) { lab[p - w] = 1; stack[sp++] = p - w; }
      if (y < h - 1 && m[p + w] && !lab[p + w]) { lab[p + w] = 1; stack[sp++] = p + w; }
    }
    if (cnt > 12) out.push({ x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 });
  }
  return out.sort((a, b) => b.w * b.h - a.w * a.h);
}

/** pontos de maior detalhe (blocos com mais gradiente) */
function corners(g, w, h) {
  const B = 12, pts = [];
  for (let by = 0; by + B <= h; by += B)
    for (let bx = 0; bx + B <= w; bx += B) {
      let s = 0, best = 0, px = bx, py = by;
      for (let y = by + 1; y < by + B - 1; y++)
        for (let x = bx + 1; x < bx + B - 1; x++) {
          const gx = g[y * w + x + 1] - g[y * w + x - 1], gy = g[(y + 1) * w + x] - g[(y - 1) * w + x];
          const v = Math.min(Math.abs(gx), Math.abs(gy));   // cantos: gradiente forte nos dois eixos
          s += v;
          if (v > best) { best = v; px = x; py = y; }
        }
      if (s > 40) pts.push([px, py, s]);
    }
  return pts.sort((a, b) => b[2] - a[2]).slice(0, 12);
}

// ================================================================ mosaico de efeitos (painel direito)

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(v => (v + 0.5) * 16);
const INFERNO = (() => {
  const st = [[0, 0, 4], [40, 11, 84], [101, 21, 110], [159, 42, 99], [212, 72, 66], [245, 125, 21], [250, 193, 39], [252, 255, 164]];
  const t = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const p = i / 255 * (st.length - 1), a = Math.floor(p), b = Math.min(st.length - 1, a + 1), f = p - a;
    for (let c = 0; c < 3; c++) t[i * 3 + c] = st[a][c] + (st[b][c] - st[a][c]) * f;
  }
  return t;
})();

function tileGray(S, W, x0, y0, x1, y1, eq) {
  const tw = x1 - x0, th = y1 - y0, g = new Uint8Array(tw * th);
  for (let y = 0; y < th; y++)
    for (let x = 0; x < tw; x++) {
      const j = ((y + y0) * W + x + x0) * 4;
      g[y * tw + x] = (S[j] * 77 + S[j + 1] * 150 + S[j + 2] * 29) >> 8;
    }
  if (eq) {
    const hist = new Uint32Array(256);
    for (let i = 0; i < g.length; i++) hist[g[i]]++;
    const map = new Uint8Array(256);
    let acc = 0;
    for (let i = 0; i < 256; i++) { acc += hist[i]; map[i] = acc * 255 / g.length; }
    for (let i = 0; i < g.length; i++) g[i] = map[g[i]];
  }
  return g;
}
function each(W, x0, y0, x1, y1, fn) {
  for (let y = y0; y < y1; y++) for (let x = x0, i = (y * W + x0) * 4; x < x1; x++, i += 4) fn(i, x - x0, y - y0);
}
function put(O, i, r, g, b) { O[i] = r; O[i + 1] = g; O[i + 2] = b; O[i + 3] = 255; }

const FX = [
  ['termico', (S, O, W, x0, y0, x1, y1) => {
    const g = tileGray(S, W, x0, y0, x1, y1, true), tw = x1 - x0;
    each(W, x0, y0, x1, y1, (i, x, y) => { const v = g[y * tw + x] * 3; put(O, i, INFERNO[v], INFERNO[v + 1], INFERNO[v + 2]); });
  }],
  ['bordas', (S, O, W, x0, y0, x1, y1) => {
    const g = tileGray(S, W, x0, y0, x1, y1), tw = x1 - x0, th = y1 - y0;
    each(W, x0, y0, x1, y1, (i, x, y) => {
      const xa = Math.max(0, x - 1), xb = Math.min(tw - 1, x + 1), ya = Math.max(0, y - 1), yb = Math.min(th - 1, y + 1);
      const gx = g[y * tw + xb] - g[y * tw + xa], gy = g[yb * tw + x] - g[ya * tw + x];
      if (Math.abs(gx) + Math.abs(gy) > 70) put(O, i, 90, 235, 255);
      else put(O, i, S[i] * 0.18, S[i + 1] * 0.18, S[i + 2] * 0.18);
    });
  }],
  ['pixel', (S, O, W, x0, y0, x1, y1) => {
    const B = 7;
    for (let by = y0; by < y1; by += B)
      for (let bx = x0; bx < x1; bx += B) {
        const ex = Math.min(x1, bx + B), ey = Math.min(y1, by + B);
        let r = 0, g = 0, b = 0, n = 0;
        each(W, bx, by, ex, ey, i => { r += S[i]; g += S[i + 1]; b += S[i + 2]; n++; });
        each(W, bx, by, ex, ey, i => put(O, i, r / n, g / n, b / n));
      }
  }],
  ['rgb split', (S, O, W, x0, y0, x1, y1, k) => {
    const d = 3 + Math.round(3 * Math.sin(k * 3)), tw = x1 - x0;
    each(W, x0, y0, x1, y1, (i, x, y) => {
      const yy = (y + y0) * W;
      const ir = (yy + x0 + ((x - d) % tw + tw) % tw) * 4, ib = (yy + x0 + (x + d) % tw) * 4;
      put(O, i, S[ir], S[i + 1], S[ib + 2]);
    });
  }],
  ['dither', (S, O, W, x0, y0, x1, y1) => {
    each(W, x0, y0, x1, y1, (i, x, y) => {
      const v = (S[i] * 77 + S[i + 1] * 150 + S[i + 2] * 29) >> 8;
      if (v > BAYER[(y & 3) * 4 + (x & 3)]) put(O, i, 255, 90, 200); else put(O, i, 30, 10, 40);
    });
  }],
  ['noturno', (S, O, W, x0, y0, x1, y1) => {
    const g = tileGray(S, W, x0, y0, x1, y1, true), tw = x1 - x0;
    each(W, x0, y0, x1, y1, (i, x, y) => {
      let v = clamp(g[y * tw + x] + (rnd() + rnd() - 1) * 24, 0, 255);
      if (!(y & 1)) v *= 0.75;
      put(O, i, v * 0.35, v, v * 0.25);
    });
  }],
  ['poster', (S, O, W, x0, y0, x1, y1) => {
    each(W, x0, y0, x1, y1, i => {
      const m = (S[i] + S[i + 1] + S[i + 2]) / 3, q = v => (clamp(m + (v - m) * 2, 0, 255) >> 6) * 64 + 32;
      put(O, i, q(S[i]), q(S[i + 1]), q(S[i + 2]));
    });
  }],
  ['relevo', (S, O, W, x0, y0, x1, y1) => {
    const g = tileGray(S, W, x0, y0, x1, y1), tw = x1 - x0, th = y1 - y0;
    const at = (x, y) => g[clamp(y, 0, th - 1) * tw + clamp(x, 0, tw - 1)];
    each(W, x0, y0, x1, y1, (i, x, y) => {
      const e = clamp(-2 * at(x - 1, y - 1) - at(x, y - 1) - at(x - 1, y) + at(x, y) + at(x + 1, y) + at(x, y + 1)
        + 2 * at(x + 1, y + 1) + 40, 0, 255);
      put(O, i, Math.min(255, e + 30), e, e);
    });
  }],
  ['ascii', null],          // desenhado depois, com o motor mini
  ['negativo', (S, O, W, x0, y0, x1, y1) => {
    each(W, x0, y0, x1, y1, i => put(O, i, 255 - S[i], 255 - S[i + 1], 255 - S[i + 2]));
  }],
  ['glitch', (S, O, W, x0, y0, x1, y1, k) => {
    const tw = x1 - x0, th = y1 - y0, r = mulberry(Math.floor(k * 12));
    const shift = new Int32Array(th);
    for (let b = 0; b < 6; b++) {
      const y = Math.floor(r() * th), hh = 2 + Math.floor(r() * Math.max(1, th / 6 - 2)), dx = Math.floor((r() - 0.5) * tw / 2);
      for (let yy = y; yy < Math.min(th, y + hh); yy++) shift[yy] += dx;
    }
    const ch = [2, 1, 0][Math.floor(k * 4) % 3];
    each(W, x0, y0, x1, y1, (i, x, y) => {
      const j = ((y + y0) * W + x0 + (((x - shift[y]) % tw) + tw) % tw) * 4;
      put(O, i, S[j], S[j + 1], S[j + 2]);
      O[i + ch] = 255 - (O[i + ch] >> 1);
    });
  }],
  ['duotone', (S, O, W, x0, y0, x1, y1) => {
    each(W, x0, y0, x1, y1, i => {
      const g = ((S[i] * 77 + S[i + 1] * 150 + S[i + 2] * 29) >> 8) / 255;
      put(O, i, 40 + 215 * g, 20 + 210 * g, 90 + 30 * g);
    });
  }],
];

class Mosaic {
  constructor() {
    this.COLS = 3; this.ROWS = 4; this.GAP = 3;
    this.mini = new Engine(6); this.mini.glow = false;
    this.cv = makeCanvas(); this.ctx = ctx2d(this.cv);
    this.src = makeCanvas(); this.sctx = ctx2d(this.src);
    this.tile = makeCanvas(); this.tctx = ctx2d(this.tile);
  }
  layout(fw, fh, w, h) {
    let mw = w - 12, mh = Math.floor(mw * fh / fw);
    if (mh > h) { mh = h; mw = Math.floor(mh * fw / fh); }
    return [Math.max(12, mw), Math.max(12, mh)];
  }
  /** Corta o quadro em 3x4 caixas; cada caixa recebe um efeito, juntas formam a imagem. */
  draw(frame, mw, mh, t, onTimes, k) {
    for (const c of [this.cv, this.src]) if (c.width !== mw || c.height !== mh) { c.width = mw; c.height = mh; }
    this.sctx.imageSmoothingQuality = 'low';
    this.sctx.drawImage(frame, 0, 0, mw, mh);
    const S = this.sctx.getImageData(0, 0, mw, mh).data;
    const outImg = this.ctx.createImageData(mw, mh), O = outImg.data;
    const n = this.COLS * this.ROWS, shift = Math.floor(t / 4), phase = t / 4 - shift;
    const xs = [...Array(this.COLS + 1)].map((_, i) => Math.floor(i * mw / this.COLS));
    const ys = [...Array(this.ROWS + 1)].map((_, i) => Math.floor(i * mh / this.ROWS));
    const tiles = [];
    for (let i = 0; i < n; i++) {
      const r = Math.floor(i / this.COLS), c = i % this.COLS;
      const x0 = xs[c] + (c ? this.GAP : 0), x1 = xs[c + 1], y0 = ys[r] + (r ? this.GAP : 0), y1 = ys[r + 1];
      if (x1 - x0 < 4 || y1 - y0 < 4) continue;
      const [name, fn] = FX[(i + shift) % FX.length];
      const on = onTimes ? onTimes[i] : -1;
      const tile = { i, name, x0, y0, x1, y1, init: t < on, ascii: !fn };
      tiles.push(tile);
      if (tile.init) {   // ainda inicializando: chuvisco
        each(mw, x0, y0, x1, y1, ii => { const v = rnd() * 40; put(O, ii, v * 0.7, v, v * 0.6); });
        continue;
      }
      if (fn) fn(S, O, mw, x0, y0, x1, y1, t);
      else each(mw, x0, y0, x1, y1, ii => put(O, ii, 0, 0, 0));
      let flash = on >= 0 ? Math.max(0, 1 - (t - on) / 0.35) : 0;
      if (phase < 0.06) flash = Math.max(flash, 0.5);   // troca de efeito: lampejo curto
      tile.flash = flash;
      if (fn && (k < 1 || flash > 0)) {   // intensidade baixa: o efeito aparece sobre a imagem apagada
        const kb = (1 - k) * (1 - flash) / 3, kt = k * (1 - flash), add = 255 * flash;
        for (let y = y0; y < y1; y++) {
          for (let ii = (y * mw + x0) * 4, end = (y * mw + x1) * 4; ii < end; ii += 4) {
            const base = ((S[ii] * 77 + S[ii + 1] * 150 + S[ii + 2] * 29) >> 8) * kb + add;
            O[ii] = base + O[ii] * kt; O[ii + 1] = base + O[ii + 1] * kt; O[ii + 2] = base + O[ii + 2] * kt;
          }
        }
      }
    }
    const x = this.ctx;
    x.putImageData(outImg, 0, 0);
    for (const tl of tiles) {
      const tw = tl.x1 - tl.x0, th = tl.y1 - tl.y0;
      if (tl.init) {
        x.font = monoFont(10); x.fillStyle = 'rgb(90,160,80)'; x.textBaseline = 'middle';
        x.fillText('init', tl.x0 + 4, tl.y0 + th / 2);
        continue;
      }
      if (tl.ascii) {
        if (this.tile.width !== tw || this.tile.height !== th) { this.tile.width = tw; this.tile.height = th; }
        this.tctx.drawImage(this.src, tl.x0, tl.y0, tw, th, 0, 0, tw, th);
        const m = this.mini, cols = Math.max(2, Math.floor(tw / m.atlas.cw)), rows = Math.max(2, Math.floor(th / m.atlas.ch));
        const { art } = asciiFrame(this.tile, m, cols, rows);
        x.save(); x.beginPath(); x.rect(tl.x0, tl.y0, tw, th); x.clip();
        x.globalAlpha = Math.max(0.15, k);
        x.drawImage(art, tl.x0 + ((tw - art.width) >> 1), tl.y0 + ((th - art.height) >> 1));
        if (tl.flash > 0) { x.globalAlpha = tl.flash; x.fillStyle = '#fff'; x.fillRect(tl.x0, tl.y0, tw, th); }
        x.restore();
      }
      x.strokeStyle = 'rgb(70,70,70)'; x.lineWidth = 1;
      x.strokeRect(tl.x0 + 0.5, tl.y0 + 0.5, tw - 1, th - 1);
    }
    x.font = monoFont(10); x.textBaseline = 'top';
    for (const tl of tiles) {
      if (tl.init) continue;
      const s = `${String(tl.i + 1).padStart(2, '0')} ${tl.name}`, tw = x.measureText(s).width;
      x.fillStyle = '#000'; x.fillRect(tl.x0 + 1, tl.y0 + 1, tw + 5, 13);
      x.fillStyle = 'rgb(160,255,120)'; x.fillText(s, tl.x0 + 3, tl.y0 + 2);
    }
    return this.cv;
  }
}
