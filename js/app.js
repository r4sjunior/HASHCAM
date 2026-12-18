'use strict';
/* ASCII SPLIT (web) - app: fonte (câmera/arquivo), layout, boot, painéis, gravação e controles. */

const $ = id => document.getElementById(id);
const P = {   // paleta do painel de código (RGB 0..1)
  text: [0.84, 0.86, 0.86], kw: [0.78, 0.55, 0.95], str: [0.70, 0.85, 0.55], num: [0.55, 0.70, 0.98],
  com: [0.45, 0.52, 0.55], fn: [0.45, 0.82, 0.98], gutter: [0.38, 0.42, 0.45], time: [1.0, 0.85, 0.35],
  hdr: [0.18, 0.20, 0.20],
};
const GREEN = [0.55, 1.0, 0.45], DIM_GREEN = [0.32, 0.6, 0.25], CYAN = [0.35, 0.85, 1.0];

// ================================================================ texto

const MEASURE = makeCanvas().getContext('2d');
function cellW(px) { MEASURE.font = monoFont(px); return MEASURE.measureText('M').width; }

const TOKEN_RE = /(\/\/.*$)|("[^"]*"|'[^']*'|`[^`]*`)|(\b\d+\.?\d*\b)|([A-Za-z_$][\w$]*)(?=\()|([A-Za-z_$][\w$]*)/g;
const JS_KW = new Set('const let var if else for while return function new of in true false null this'.split(' '));
function highlight(line) {
  const segs = [];
  let last = 0;
  for (const m of line.matchAll(TOKEN_RE)) {
    const kind = m[1] ? 'com' : m[2] ? 'str' : m[3] ? 'num' : m[4] ? 'fn' : JS_KW.has(m[5]) ? 'kw' : null;
    if (!kind) continue;
    if (m.index > last) segs.push([last, line.slice(last, m.index), P.text]);
    segs.push([m.index, m[0], P[kind]]);
    last = m.index + m[0].length;
  }
  if (last < line.length) segs.push([last, line.slice(last), P.text]);
  return segs;
}

function bootLines(script, t, typing = 0.22) {
  /* script: [[tempo, texto ou função(t)]] -> linhas visíveis em t, com efeito de digitação. */
  const out = [];
  for (const [ts, txt] of script) {
    if (ts > t) break;
    let s = typeof txt === 'function' ? txt(t) : txt;
    const k = (t - ts) / typing;
    if (k < 1) s = s.slice(0, Math.floor(s.length * k)) + '_';
    out.push(s);
  }
  if (out.length && Math.floor(t * 3) % 2 === 0 && !out[out.length - 1].endsWith('_')) out[out.length - 1] += '_';
  return out;
}
function bar(a, b, width = 16) {
  return t => {
    const p = clamp((t - a) / (b - a), 0, 1), n = Math.floor(p * width);
    return '[' + '#'.repeat(n) + '.'.repeat(width - n) + '] ' + String(Math.floor(p * 100)).padStart(3) + '%';
  };
}
function hexdumpLine(seed) {
  const r = mulberry(seed * 7919 + 1), hx = (v, n) => v.toString(16).toUpperCase().padStart(n, '0');
  return hx(Math.floor(r() * 0xFFFF) * 16, 6) + '  ' + Array.from({ length: 6 }, () => hx(Math.floor(r() * 256), 2)).join(' ');
}

/** caixa de texto com fundo, título opcional e as últimas linhas que couberem */
function textArea(x, X, Y, w, h, lines, color, title, fs) {
  const lh = Math.round(fs * 1.28), rows = Math.floor(h / lh);
  if (rows <= 0) return;
  x.save();
  x.beginPath(); x.rect(X, Y, w, h); x.clip();
  x.fillStyle = 'rgb(4,5,4)'; x.fillRect(X, Y, w, h);
  x.font = monoFont(fs); x.textBaseline = 'top';
  let r0 = 0;
  if (title) {
    x.fillStyle = 'rgb(10,18,12)'; x.fillRect(X, Y, w, lh);
    x.fillStyle = css(DIM_GREEN); x.fillText(title, X + 2, Y + 1);
    r0 = 1;
  }
  const vis = lines.slice(-(rows - r0));
  vis.forEach((line, r) => {
    x.fillStyle = css(typeof color === 'function' ? color(r, vis.length) : color);
    x.fillText(line, X + 6, Y + (r + r0) * lh + 1);
  });
  x.restore();
}

// ================================================================ painel do código (embaixo)

class CodePanel {
  constructor() {
    this.lines = asciiFrame.toString().split('\n');
    this.segs = this.lines.map(highlight);
    this.stageLines = this.lines.map((l, i) => (l.includes('sw.lap(') ? i : -1)).filter(i => i >= 0);
    this.totalChars = this.lines.reduce((a, l) => a + l.length + 1, 0);
    this.stream = [];
    this.ptr = 0;
    this.cv = makeCanvas();
    this.ctx = this.cv.getContext('2d');
  }
  feed(idx, cols, rows, n) {
    for (let k = 0; k < n; k++) {
      const r = this.ptr % rows;
      let s = '';
      for (let c = 0; c < cols; c++) s += CHARS[idx[r * cols + c]];
      this.stream.push(s);
      this.ptr++;
    }
    if (this.stream.length > 400) this.stream.splice(0, this.stream.length - 400);
  }
  draw(w, h, sw, info, t, bootP, bootOut, fs) {
    const cv = this.cv, x = this.ctx;
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    x.fillStyle = '#000'; x.fillRect(0, 0, w, h);
    const leftW = Math.floor(w * (info.portrait ? 0.68 : 0.6)), cw = cellW(fs), lh = Math.round(fs * 1.3);
    const rows = Math.floor(h / lh), cols = Math.floor(leftW / cw), body = rows - 4;
    x.save(); x.beginPath(); x.rect(0, 0, leftW, h); x.clip();
    x.fillStyle = 'rgb(14,13,11)'; x.fillRect(0, 0, leftW, h);
    x.font = monoFont(fs); x.textBaseline = 'top';
    const row = (r, bg) => { if (bg) { x.fillStyle = css(bg); x.fillRect(0, r * lh, leftW, lh); } };
    const put = (r, c, s, col) => { x.fillStyle = css(col); x.fillText(s, c * cw, r * lh + 2); };
    const putSegs = (r, c0, segs, maxc) => {
      for (const [c, s, col] of segs) { if (c0 + c >= maxc) break; put(r, c0 + c, s.slice(0, maxc - c0 - c), col); }
    };
    row(0, P.hdr);
    put(0, 0, (' >>> asciiFrame()   ' + (info.hashline || '')).slice(0, cols), P.fn);
    if (bootP != null) {   // boot: o código vai sendo digitado
      let left = Math.floor(bootP * this.totalChars);
      const vis = [];
      for (let li = 0; li < this.lines.length && left > 0; li++) {
        vis.push([li, this.lines[li].slice(0, left)]);
        left -= this.lines[li].length + 1;
      }
      const scroll = Math.max(0, vis.length - body);
      vis.slice(scroll, scroll + body).forEach(([li, line], r) => {
        put(r + 1, 0, `  ${String(li + 1).padStart(3)} | `, P.gutter);
        putSegs(r + 1, 8, this.segs[li].map(([c, s, col]) => [c, s.slice(0, Math.max(0, line.length - c)), col]), cols);
        if (li === vis[vis.length - 1][0] && Math.floor(t * 6) % 2 === 0) put(r + 1, 8 + line.length, '_', GREEN);
      });
      put(rows - 3, 0, '-'.repeat(cols), P.gutter);
      put(rows - 2, 1, `compilando asciiFrame() ... ${String(Math.floor(bootP * 100)).padStart(3)}%`, P.num);
    } else {   // estágio ativo avança no tempo, como um depurador andando pelo código
      const active = Math.floor(t * 5) % this.stageLines.length;
      const lap = Object.fromEntries(sw ? sw.laps : []);
      const start = active > 0 ? this.stageLines[active - 1] + 1 : 1, end = this.stageLines[active];
      const scroll = Math.max(0, Math.min(end - (body >> 1), this.lines.length - body));
      for (let r = 0; r < body; r++) {
        const li = scroll + r;
        if (li >= this.lines.length) break;
        const line = this.lines[li];
        if (li >= start && li <= end) row(r + 1, li === end ? [0.16, 0.19, 0.30] : [0.10, 0.11, 0.17]);
        const gut = (li === end ? '->' : '  ') + String(li + 1).padStart(3) + ' | ';
        put(r + 1, 0, gut, li === end ? P.time : P.gutter);
        putSegs(r + 1, gut.length, this.segs[li], cols);
        const m = line.match(/lap\("([^"]+)"/);
        if (m && lap[m[1]] != null) put(r + 1, gut.length + line.length, `  // ${lap[m[1]].toFixed(2).padStart(6)} ms`, P.time);
      }
      const total = Object.values(lap).reduce((a, b) => a + b, 0);
      put(rows - 3, 0, '-'.repeat(cols), P.gutter);
      const narrow = cols < 90;
      put(rows - 2, 1, narrow
        ? `cols, rows = ${info.cols}, ${info.rows}  fonte = ${info.size}px  modo = '${info.mode}'`
        : `cols, rows = ${info.cols}, ${info.rows}   celulas = ${(info.cols * info.rows).toLocaleString('en')}   fonte = ${info.size}px   modo = '${info.mode}'`, P.text);
      put(rows - 1, 1, narrow
        ? `fps ${info.fps.toFixed(1)}  frame ${total.toFixed(1)}ms  alvos ${info.targets}  int ${Math.round(info.intensity * 100)}%${info.paused ? '  [PAUSADO]' : ''}`
        : `quadro = ${info.frame}   fps = ${info.fps.toFixed(1).padStart(5)}   asciiFrame = ${total.toFixed(2).padStart(6)} ms   alvos = ${info.targets}   intensidade = ${String(Math.round(info.intensity * 100)).padStart(3)}%${info.paused ? '   [PAUSADO]' : ''}`, P.num);
    }
    x.restore();

    // stdout: o texto ASCII cru saindo linha por linha (ou o log do boot)
    const sfs = Math.max(7, fs - 4), slh = Math.round(sfs * 1.25), scw = cellW(sfs);
    const sx = leftW + 2, swd = w - sx, srows = Math.floor(h / slh), scols = Math.floor(swd / scw);
    x.save(); x.beginPath(); x.rect(sx, 0, swd, h); x.clip();
    x.fillStyle = 'rgb(5,6,5)'; x.fillRect(sx, 0, swd, h);
    x.fillStyle = 'rgb(18,31,15)'; x.fillRect(sx, 0, swd, slh);
    x.font = monoFont(sfs); x.textBaseline = 'top';
    x.fillStyle = 'rgb(128,230,102)'; x.fillText(' stdout  (print do quadro em texto)', sx, 1);
    if (bootOut) {
      x.fillStyle = css(GREEN);
      bootOut.slice(-(srows - 1)).forEach((l, r) => x.fillText(l, sx + scw, (r + 1) * slh + 1));
    } else {
      const lines = this.stream.slice(-(srows - 1));
      lines.forEach((line, r) => {
        const off = Math.max(0, (line.length - scols) >> 1), fd = 0.35 + 0.65 * (r + 1) / lines.length;
        x.fillStyle = r === lines.length - 1 ? 'rgb(190,255,190)' : css([0.45 * fd, 0.9 * fd, 0.35 * fd]);
        x.fillText(line.slice(off, off + scols), sx, (r + 1) * slh + 1);
      });
    }
    x.restore();
    x.fillStyle = 'rgb(60,60,60)'; x.fillRect(leftW, 0, 2, h);
    return cv;
  }
}

// ================================================================ fonte de imagem

const FC = makeCanvas(), FCX = ctx2d(FC);   // quadro atual, no máximo 640 px
const src = { kind: null, name: '', el: null, stream: null, facing: 'user', mirror: false, w: 0, h: 0, url: null };

function describeSrc() {
  if (src.kind === 'video') return `VIDEO  ${src.w}x${src.h}  ${src.el.duration ? src.el.duration.toFixed(1) + ' s' : ''}`;
  if (src.kind === 'webcam') return `WEBCAM ${src.w}x${src.h}  ao vivo`;
  return `IMAGEM ${src.w}x${src.h}`;
}

function stopSource() {
  if (src.stream) src.stream.getTracks().forEach(t => t.stop());
  if (src.el && src.el.pause) src.el.pause();
  if (src.url) URL.revokeObjectURL(src.url);
  Object.assign(src, { stream: null, el: null, url: null });
}

async function openCamera(facing) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Este navegador não liberou a câmera. Abra pelo endereço https:// (GitHub Pages) ou em localhost.');
  stopSource();
  const v = { width: { ideal: 1280 }, height: { ideal: 720 } };
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...v, facingMode: { exact: facing } } }); }
  catch (e) { stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...v, facingMode: { ideal: facing } } }); }
  const el = document.createElement('video');
  el.muted = true; el.playsInline = true; el.setAttribute('playsinline', ''); el.srcObject = stream;
  await el.play();
  await waitFrame(el);
  const fm = stream.getVideoTracks()[0]?.getSettings?.().facingMode;
  Object.assign(src, { kind: 'webcam', name: 'webcam #0', el, stream, facing, mirror: fm ? fm === 'user' : facing === 'user' });
}

async function openFile(file) {
  stopSource();
  const url = URL.createObjectURL(file);
  if (file.type.startsWith('image/')) {
    const im = new Image();
    im.src = url;
    await im.decode();
    Object.assign(src, { kind: 'imagem', name: file.name, el: im, url, mirror: false });
  } else {
    const el = document.createElement('video');
    el.muted = true; el.loop = true; el.playsInline = true; el.setAttribute('playsinline', ''); el.src = url;
    await el.play();
    await waitFrame(el);
    Object.assign(src, { kind: 'video', name: file.name, el, url, mirror: false });
  }
}

function waitFrame(el) {
  return new Promise((res, rej) => {
    const t0 = performance.now();
    (function poll() {
      if (el.videoWidth && el.readyState >= 2) return res();
      if (performance.now() - t0 > 8000) return rej(new Error('A fonte não entregou nenhuma imagem.'));
      setTimeout(poll, 50);
    })();
  });
}

function grab() {
  const el = src.el;
  if (!el) return false;
  const w = src.kind === 'imagem' ? el.naturalWidth : el.videoWidth, h = src.kind === 'imagem' ? el.naturalHeight : el.videoHeight;
  if (!w || !h) return false;
  src.w = w; src.h = h;
  const s = Math.min(1, 640 / Math.max(w, h)), fw = Math.round(w * s), fh = Math.round(h * s);
  if (FC.width !== fw || FC.height !== fh) { FC.width = fw; FC.height = fh; }
  FCX.save();
  if (src.mirror) { FCX.translate(fw, 0); FCX.scale(-1, 1); }
  FCX.imageSmoothingQuality = 'low';
  FCX.drawImage(el, 0, 0, fw, fh);
  FCX.restore();
  return true;
}

// ================================================================ o app

const DETECT_END = 1.7, REVEAL_END = 6.2, LEFT_LIVE = 3.8, BOOT_END = 6.6, RAMP = 30, I0 = 0.18;
const view = $('view'), V = view.getContext('2d');
const S = {
  running: false, paused: false, frame: 0, fps: 0, tPrev: 0, t0: 0, tick: 0,
  portrait: true, W: 720, H: 1280, L: null, lockLayout: false,
  lastSw: null, score: null, codeImg: null, hashes: [], curHash: null, hashT: 0, hashNow: '', hashDone: 0,
};
const eng = new Engine(+localStorage.getItem('as_size') || 8);
eng.mode = Math.max(0, MODES.indexOf(localStorage.getItem('as_mode') || 'cor'));
const motion = new Motion();
let mosaic = null, panel = null;

function setupLayout() {
  if (S.lockLayout) return;
  const portrait = innerWidth <= innerHeight * 1.15;
  const [W, H] = portrait ? [720, 1280] : [1280, 720];
  S.portrait = portrait; S.W = W; S.H = H;
  if (view.width !== W || view.height !== H) { view.width = W; view.height = H; }
  if (portrait) {
    const head = 44, foot = 26, gap = 4, codeH = 300, sideH = 352;
    const artH = H - head - foot - codeH - sideH - 3 * gap, sy = head + gap + artH + gap, half = (W - gap) / 2;
    S.L = {
      head: { x: 0, y: 0, w: W, h: head }, art: { x: 0, y: head + gap, w: W, h: artH },
      left: { x: 0, y: sy, w: half, h: sideH }, right: { x: half + gap, y: sy, w: half, h: sideH },
      code: { x: 0, y: sy + sideH + gap, w: W, h: codeH }, foot: { x: 0, y: H - foot, w: W, h: foot },
      fs: { code: 13, small: 10, big: 17 },
    };
  } else {
    const top = Math.round(H * 0.62), side = Math.round(W * 0.21), foot = 20;
    S.L = {
      head: null, art: { x: side + 2, y: 0, w: W - 2 * side - 4, h: top },
      left: { x: 0, y: 0, w: side, h: top }, right: { x: W - side, y: 0, w: side, h: top },
      code: { x: 0, y: top + 2, w: W, h: H - top - 2 - foot }, foot: { x: 0, y: H - foot, w: W, h: foot },
      fs: { code: 12, small: 10, big: 18 },
    };
  }
  S.codeImg = null;
}

function clock() { return (performance.now() - S.t0) / 1000; }
function intensity(t) { const x = clamp(t / RAMP, 0, 1); return I0 + (1 - I0) * x * x * (3 - 2 * x); }
function revealP(t) { return clamp((t - DETECT_END) / (REVEAL_END - DETECT_END), 0, 1); }

function restart() {
  S.t0 = performance.now();
  motion.reset();
  S.score = null; S.hashes = []; S.curHash = null;
  const a = eng.atlas, kindUp = src.kind.toUpperCase();
  S.detect = [
    [0.00, '> sondando fontes de entrada...'],
    [0.30, '  /dev/video0 ........ ' + (src.kind === 'webcam' ? 'ENCONTRADA' : '--')],
    [0.55, '  arquivo ............ ' + (src.kind !== 'webcam' ? src.name.slice(0, 28) : '--')],
    [0.85, '  tipo detectado ..... ' + kindUp],
    [1.10, '  ' + describeSrc()],
    [1.40, '> iniciando reconstrucao ASCII'],
  ];
  S.leftScript = [
    [0.00, 'VISION BIOS v2.6  MOTION//TRACK'],
    [0.15, 'build 2026.12  sha1 core'],
    [0.40, `CPU ...... ${navigator.hardwareConcurrency || '?'} nucleos`],
    [0.55, 'GPU ...... canvas 2d'],
    [0.70, 'MEM '], [0.70, bar(0.7, 1.6, 14)],
    [1.70, `SRC ...... ${kindUp} ${src.w}x${src.h}`],
    [1.90, 'load motion.sys ....... OK'],
    [2.10, 'load sha1_hash.drv .... OK'],
    [2.30, 'bg model acc=0.08 ..... OK'],
    [2.50, 'thresh 22 dilate x2 ... OK'],
    ...Array.from({ length: 6 }, (_, i) => [2.65 + i * 0.12, hexdumpLine(i)]),
    [3.50, 'calibrando fundo'], [3.50, bar(3.5, 3.8, 14)],
    [3.85, '>> TRACKING ONLINE'],
  ];
  S.rightScript = [
    [0.00, 'FX BIOS v1.9  MOSAIC//FX'],
    [0.20, 'grade 3x4 = 12 caixas'],
    ...FX.map(([name], i) => [0.5 + i * 0.16, `init fx:${name.padEnd(10)}..... OK`]),
    [2.5, 'composite bus ......... OK'],
    [2.7, 'ligando caixas'], [2.7, bar(2.7, 6.0, 14)],
    [6.05, '>> MOSAICO ONLINE'],
  ];
  const order = [...Array(12).keys()].sort(() => rnd() - 0.5);
  S.tileOn = Array(12).fill(0);
  order.forEach((i, k) => { S.tileOn[i] = 2.7 + k * (3.3 / 12); });
  S.stdoutScript = [
    [0.0, '[boot] sistema iniciando'],
    [0.3, `[boot] atlas: ${CHARS.length} glifos ${a.cw}x${a.ch}px`],
    [0.6, `[boot] LUT: ${(Q ** 6).toLocaleString('en')} formas -> glifo`],
    [0.9, `[boot] fonte: ${src.kind} (${src.name.slice(0, 24)})`],
    [1.7, t => `[boot] reconstruindo ${String(Math.floor(100 * revealP(t))).padStart(3)}%`],
    [6.2, '[boot] pronto.'],
  ];
}

function makeReveal(p) {
  return (idx, fg, cols, rows) => {
    const n = cols * rows;
    if (!S.score || S.score.length !== n) {
      const sc = new Float32Array(n);
      let mx = 0;
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        const v = r / rows * 0.82 + c / cols * 0.06 + rnd() * 0.12;
        sc[r * cols + c] = v; if (v > mx) mx = v;
      }
      for (let i = 0; i < n; i++) sc[i] /= mx;
      S.score = sc;
    }
    const s = S.score, out = new Uint8Array(n), f = Float32Array.from(fg);
    for (let i = 0; i < n; i++) {
      const shown = s[i] < p, front = !shown && s[i] < p + 0.035;
      const ghost = !shown && !front && rnd() < 0.015;   // chuvisco antes da varredura
      out[i] = shown ? idx[i] : (front || ghost) ? 1 + Math.floor(rnd() * 94) : 0;
      const o = i * 3;
      if (shown && s[i] > p - 0.06) { f[o] = f[o] * 0.4 + 0.6; f[o + 1] = f[o + 1] * 0.4 + 0.6; f[o + 2] = f[o + 2] * 0.4 + 0.6; }
      if (front) { f[o] = 0.8; f[o + 1] = 1; f[o + 2] = 1; }
      if (ghost) { f[o] = 0.2; f[o + 1] = 0.35; f[o + 2] = 0.15; }
    }
    return [out, f];
  };
}

const TINY = makeCanvas(24, 16), TINYX = ctx2d(TINY);
function encodeHash(t) {
  /* hash sha1 de cada quadro; o atual vai sendo "codificado" caractere por caractere */
  if (!S.curHash || t - S.hashT > 0.9) {
    TINYX.drawImage(FC, 0, 0, 24, 16);
    const px = TINYX.getImageData(0, 0, 24, 16).data, fr = TE.encode(String(S.frame));
    const b = new Uint8Array(px.length + fr.length);
    b.set(px); b.set(fr, px.length);
    if (S.curHash) { S.hashes.push(S.curHash); if (S.hashes.length > 24) S.hashes.shift(); }
    S.curHash = sha1(b); S.hashT = t;
  }
  const p = Math.min(1, (t - S.hashT) / 0.7), n = Math.floor(S.curHash.length * p);
  let noise = '';
  for (let i = n; i < S.curHash.length; i++) noise += '0123456789abcdef'[Math.floor(rnd() * 16)];
  S.hashNow = S.curHash.slice(0, n) + noise; S.hashDone = n;
}

// ------------------------------------------------ painéis

const ART_BOX = { cols: 0, rows: 0 };
function drawCenter(R, t, booting) {
  const x = V;
  x.fillStyle = MODES[eng.mode] === 'papel' ? 'rgb(242,237,219)' : '#000';
  x.fillRect(R.x, R.y, R.w, R.h);
  S.artRect = null;
  if (booting && t < DETECT_END) {   // tela de detecção da fonte
    const fs = S.L.fs.big, lh = Math.round(fs * 1.3), cw = cellW(fs);
    const lines = bootLines(S.detect, t), spin = '|/-\\'[Math.floor(t * 10) % 4];
    const x0 = R.x + Math.max(8, R.w / 2 - 26 * cw), y0 = R.y + R.h / 2 - 4 * lh;
    x.fillStyle = '#000'; x.fillRect(R.x, R.y, R.w, R.h);
    x.font = monoFont(fs); x.textBaseline = 'top';
    x.fillStyle = css(CYAN); x.fillText(`[${spin}] DETECTANDO FONTE`, x0, y0 - 2 * lh);
    x.fillStyle = css(GREEN);
    lines.forEach((l, r) => x.fillText(l, x0, y0 + r * lh));
    return null;
  }
  const p = booting ? revealP(t) : 1;
  eng.reveal = p < 1 ? makeReveal(p) : null;
  eng.heat = motion.heat;
  const [cols, rows] = eng.gridFor(FC.width, FC.height, R.w - 8, R.h - 8);
  const { art, idx, sw } = asciiFrame(FC, eng, cols, rows);
  eng.reveal = null;
  Object.assign(ART_BOX, { cols, rows });
  const ax = R.x + ((R.w - art.width) >> 1), ay = R.y + ((R.h - art.height) >> 1);
  x.drawImage(art, ax, ay);
  S.artRect = { x: ax, y: ay, w: art.width, h: art.height };
  return { idx, sw, cols, rows };
}

function sideHeader(R, title, live) {
  const fs = S.L.fs.small, h = Math.round(fs * 1.5);
  V.fillStyle = 'rgb(18,31,15)'; V.fillRect(R.x, R.y, R.w, h);
  V.font = monoFont(fs); V.textBaseline = 'middle';
  V.fillStyle = css(live ? GREEN : CYAN);
  V.fillText(' ' + title + (live ? '  [ON]' : '  [BOOT]'), R.x + 2, R.y + h / 2 + 1);
  return R.y + h + 4;
}

const PREV = makeCanvas(), PREVX = ctx2d(PREV);
function drawLeft(R, t, booting) {
  V.fillStyle = '#000'; V.fillRect(R.x, R.y, R.w, R.h);
  const live = !booting || t >= LEFT_LIVE;
  const y = sideHeader(R, 'MOTION // TRACK', live);
  let vw = R.w - 12, vh = Math.floor(vw * FC.height / FC.width);
  if (vh > R.h * 0.55) { vh = Math.floor(R.h * 0.55); vw = Math.floor(vh * FC.width / FC.height); }
  const x0 = R.x + ((R.w - vw) >> 1);
  if (PREV.width !== vw || PREV.height !== vh) { PREV.width = vw; PREV.height = vh; }
  if (live) {
    PREVX.drawImage(FC, 0, 0, vw, vh);
    const im = PREVX.getImageData(0, 0, vw, vh), d = im.data, H = motion.heat;
    const fadeIn = booting ? clamp((t - LEFT_LIVE) / 0.5, 0, 1) : 1, ka = 0.65 * eng.intensity;
    for (let yy = 0; yy < vh; yy++) {
      const scan = yy % 3 === 0 ? 0.75 : 1, hy = H ? Math.min(H.h - 1, Math.floor(yy * H.h / vh)) : 0;
      for (let xx = 0; xx < vw; xx++) {
        const i = (yy * vw + xx) * 4, g = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
        let r = g * 0.6, gg = g * 0.9, b = g * 0.55;
        if (H) {   // mapa de calor do movimento por cima
          const hv = H.data[hy * H.w + Math.min(H.w - 1, Math.floor(xx * H.w / vw))];
          if (hv > 0.01) {
            const a = hv * ka, hr = clamp(hv * 3, 0, 1) * 255, hg = clamp(hv * 3 - 1, 0, 1) * 255, hb = clamp(hv * 3 - 2, 0, 1) * 255;
            r = r * (1 - a) + hr * a; gg = gg * (1 - a) + hg * a; b = b * (1 - a) + hb * a;
          }
        }
        const k = scan * fadeIn;
        d[i] = r * k; d[i + 1] = gg * k; d[i + 2] = b * k;
      }
    }
    PREVX.putImageData(im, 0, 0);
    V.drawImage(PREV, x0, y);
    drawTargets(x0, y, vw, vh);
  } else {
    const im = PREVX.createImageData(vw, vh), d = im.data;
    for (let i = 0; i < d.length; i += 4) { const v = rnd() * 70; d[i] = v * 0.6; d[i + 1] = v; d[i + 2] = v * 0.5; d[i + 3] = 255; }
    PREVX.putImageData(im, 0, 0);
    V.drawImage(PREV, x0, y);
    V.font = monoFont(14, true); V.textAlign = 'center'; V.textBaseline = 'middle'; V.fillStyle = 'rgb(150,255,120)';
    V.fillText(Math.floor(t * 2) % 2 ? 'AGUARDANDO' : 'SEM SINAL', x0 + vw / 2, y + vh / 2);
    V.textAlign = 'left';
  }
  V.strokeStyle = 'rgb(70,120,60)'; V.lineWidth = 1; V.strokeRect(x0 - 0.5, y - 0.5, vw + 1, vh + 1);
  const ty = y + vh + 6, fs = S.L.fs.small;
  if (booting && t < LEFT_LIVE + 0.6) textArea(V, R.x, ty, R.w, R.y + R.h - ty, bootLines(S.leftScript, t), GREEN, null, fs);
  else {
    const m = motion;
    const info = [`alvos ${m.targets.length}  movimento ${(m.amount * 100).toFixed(1).padStart(5)}%`, `quadro ${m.frameNo}  sha1(x:y:quadro)`, ''];
    textArea(V, R.x, ty, R.w, R.y + R.h - ty, info.concat(m.log),
      (r, n) => (r < 2 ? GREEN : [0.6, 0.9, 0.3 + 0.6 * r / Math.max(1, n)]), ' T  ID HASH       ENDERECO    X    Y', fs);
  }
}

function drawTargets(X, Y, vw, vh) {
  const s = vw / FC.width, x = V;
  x.save(); x.beginPath(); x.rect(X, Y, vw, vh); x.clip();
  x.lineWidth = 1; x.font = monoFont(10); x.textBaseline = 'alphabetic';
  for (const tg of motion.targets) {
    const cx = X + tg.cx * s, cy = Y + tg.cy * s, hw = Math.max(8, tg.bw * s / 2), hh = Math.max(8, tg.bh * s / 2);
    const col = tg.kind === 'MOV' ? [130, 255, 90] : [255, 200, 60], c = `rgb(${col})`, dim = `rgb(${col.map(v => v >> 2)})`;
    x.strokeStyle = dim;
    x.beginPath(); x.moveTo(cx, Y); x.lineTo(cx, Y + vh); x.moveTo(X, cy); x.lineTo(X + vw, cy); x.stroke();
    x.strokeStyle = c;
    const L = Math.max(4, Math.min(hw, hh) / 2);
    x.beginPath();
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
      const px = cx + sx * hw, py = cy + sy * hh;
      x.moveTo(px - sx * L, py); x.lineTo(px, py); x.lineTo(px, py - sy * L);
    }
    x.moveTo(cx - 6, cy); x.lineTo(cx - 3, cy); x.moveTo(cx + 3, cy); x.lineTo(cx + 6, cy);
    x.stroke();
    x.beginPath(); x.arc(cx, cy, 3, 0, 7); x.stroke();
    x.fillStyle = c;
    const lx = clamp(cx - hw, X + 1, X + Math.max(1, vw - 96));
    x.fillText(`T${String(tg.id % 100).padStart(2, '0')} #${tg.hash.slice(0, 8)}`, lx, Math.max(Y + 10, cy - hh - 4));
    x.fillText(`${tg.cx | 0},${tg.cy | 0}`, lx, Math.min(Y + vh - 3, cy + hh + 11));
  }
  x.restore();
}

const HIST = makeCanvas(160, 90), HISTX = ctx2d(HIST);
function drawRight(R, t, booting) {
  V.fillStyle = '#000'; V.fillRect(R.x, R.y, R.w, R.h);
  const live = !booting || t >= 6.05;
  const y = sideHeader(R, 'MOSAIC // FX', live);
  const [mw, mh] = mosaic.layout(FC.width, FC.height, R.w, Math.floor(R.h * 0.68));
  // o mosaico é redesenhado em quadros alternados com o painel de código (divide o custo)
  const fresh = S.tick % 2 === 1 || mosaic.cv.width !== mw || mosaic.cv.height !== mh;
  const mos = fresh ? mosaic.draw(FC, mw, mh, t, booting ? S.tileOn : null, eng.intensity) : mosaic.cv;
  V.drawImage(mos, R.x + ((R.w - mw) >> 1), y);
  const ty = y + mh + 6, fs = S.L.fs.small;
  if (booting) { textArea(V, R.x, ty, R.w, R.y + R.h - ty, bootLines(S.rightScript, t), GREEN, null, fs); return; }
  const h = R.y + R.h - ty;
  if (h < 30) return;
  const hh = Math.min(70, h >> 1);
  HISTX.drawImage(FC, 0, 0, 160, 90);
  const d = HISTX.getImageData(0, 0, 160, 90).data;
  [[255, 90, 80], [110, 255, 90], [60, 120, 255]].forEach((col, ch) => {
    const hist = new Float32Array(64);
    for (let i = ch; i < d.length; i += 4) hist[d[i] >> 2]++;
    const mx = Math.max(1, ...hist);
    V.strokeStyle = `rgb(${col})`; V.lineWidth = 1; V.beginPath();
    for (let b = 0; b < 64; b++) {
      const px = R.x + 6 + b * (R.w - 12) / 63, py = ty + hh - hist[b] / mx * (hh - 6);
      b ? V.lineTo(px, py) : V.moveTo(px, py);
    }
    V.stroke();
  });
  V.strokeStyle = 'rgb(55,70,50)'; V.strokeRect(R.x + 4.5, ty + 0.5, R.w - 9, hh);
  const shift = Math.floor(t / 4), lines = [`histograma RGB   proximo giro ${(4 - t % 4).toFixed(1)}s`];
  for (let i = 0; i < FX.length; i += 2)
    lines.push(`${String(i + 1).padStart(2, '0')} ${FX[(i + shift) % FX.length][0].padEnd(10)} ${String(i + 2).padStart(2, '0')} ${FX[(i + 1 + shift) % FX.length][0]}`);
  textArea(V, R.x, ty + hh + 4, R.w, h - hh - 4, lines, DIM_GREEN, null, fs);
}

function drawHead(R, t, x = V) {
  if (!R) return;
  x.fillStyle = 'rgb(14,18,14)'; x.fillRect(R.x, R.y, R.w, R.h);
  x.textBaseline = 'alphabetic';
  x.font = monoFont(13); x.fillStyle = 'rgb(100,160,90)'; x.fillText('sha1', 14, 25);
  x.font = monoFont(19, true);
  const cw = 15;
  for (let i = 0; i < S.hashNow.length; i++) {
    x.fillStyle = i === S.hashDone ? '#fff' : i < S.hashDone ? 'rgb(160,255,130)' : 'rgb(70,110,60)';
    x.fillText(S.hashNow[i], 62 + i * cw, 27);
  }
  const prev = S.hashes.slice().reverse().join('  ');
  if (prev) {
    x.font = monoFont(10); x.fillStyle = 'rgb(80,120,70)';
    const len = prev.length * 6 + R.w, off = (t * 40) % len;
    x.fillText(prev, R.w - off, 40);
  }
  x.fillStyle = 'rgb(70,120,60)'; x.fillRect(R.x, R.y + R.h - 2, R.w, 2);
}

function drawFoot(R, x = V) {
  const k = eng.intensity;
  x.fillStyle = '#000'; x.fillRect(R.x, R.y, R.w, R.h);
  x.font = monoFont(R.h > 22 ? 13 : 11); x.textBaseline = 'middle'; x.fillStyle = 'rgb(130,130,130)';
  x.fillText(`intensidade ${String(Math.round(k * 100)).padStart(3)}%`, R.x + 14, R.y + R.h / 2);
  const bx0 = R.x + 170, bx1 = R.x + R.w - 16, by = R.y + R.h / 2 - 5;
  x.strokeStyle = 'rgb(60,60,60)'; x.strokeRect(bx0 + 0.5, by + 0.5, bx1 - bx0, 10);
  x.fillStyle = 'rgb(120,220,90)'; x.fillRect(bx0 + 2, by + 2, (bx1 - bx0 - 3) * k, 7);
}

// ------------------------------------------------ quadro completo

function compose() {
  const t = clock(), booting = t < BOOT_END, L = S.L;
  motion.update(FC);
  eng.intensity = intensity(t);
  encodeHash(t);
  V.fillStyle = 'rgb(70,70,70)'; V.fillRect(0, 0, S.W, S.H);   // cor das divisórias
  const c = drawCenter(L.art, t, booting);
  if (c) S.lastSw = c.sw;
  drawLeft(L.left, t, booting);
  drawRight(L.right, t, booting);
  drawHead(L.head, t);
  if (c && !S.paused) panel.feed(c.idx, c.cols, c.rows, 3);
  const [cols, rows] = eng.gridFor(FC.width, FC.height, L.art.w - 8, L.art.h - 8);
  const info = {
    cols, rows, size: eng.size, mode: MODES[eng.mode], frame: S.frame, fps: S.fps, paused: S.paused,
    targets: motion.targets.length, intensity: eng.intensity, portrait: S.portrait,
    hashline: S.portrait ? '' : `sha1 ${S.hashNow}  <<  ${S.hashes.slice().reverse().join('  ')}`,
  };
  S.tick++;
  // o painel de código é redesenhado em quadros alternados (texto não precisa de 30 fps)
  if (S.tick % 2 === 0 || !S.codeImg) {
    S.codeImg = panel.draw(L.code.w, L.code.h, S.lastSw, info, t,
      booting ? clamp(t / 5, 0, 1) : null, booting ? bootLines(S.stdoutScript, t) : null, L.fs.code);
  }
  V.drawImage(S.codeImg, L.code.x, L.code.y);
  drawFoot(L.foot);
}

function loop() {
  requestAnimationFrame(loop);
  if (!S.running) return;
  if (!S.paused && src.kind !== 'imagem') { grab(); S.frame++; }
  compose();
  const now = performance.now();
  S.fps = 0.9 * S.fps + 0.1 * (1000 / Math.max(1, now - S.tPrev));
  S.tPrev = now;
  if (rec && rec.kind === 'mr') vertical();   // MediaRecorder lê o canvas 9:16 direto
  feedRec();
}

// ================================================================ versão vertical 9:16 (o que é salvo)

// Vídeo e foto saem SEMPRE em 9:16, como no Python. Em pé a tela já é 9:16; deitado, os painéis
// já desenhados são reorganizados: arte em cima, movimento | mosaico no meio, código embaixo.
const VW = 720, VH = 1280;
const VC = makeCanvas(VW, VH), VX = VC.getContext('2d');
function vertical() {
  if (S.portrait) { VX.drawImage(view, 0, 0, VW, VH); return VC; }
  const L = S.L, t = clock(), head = 44, foot = 26, gap = 4;
  const fit = (w, h, bw, bh) => { const s = Math.min(bw / w, bh / h); return [Math.round(w * s), Math.round(h * s)]; };
  VX.imageSmoothingEnabled = true; VX.imageSmoothingQuality = 'low';
  VX.fillStyle = 'rgb(70,70,70)'; VX.fillRect(0, 0, VW, VH);
  // código: só a parte do código (sem o stdout), na largura toda
  const codeW = Math.floor(L.code.w * 0.6), codeH = Math.round(L.code.h * VW / codeW);
  const sideW = (VW - gap) / 2;
  let sideH = Math.round(L.left.h * sideW / L.left.w);
  let boxH = VH - head - foot - codeH - sideH - 3 * gap;
  if (boxH < 440) { sideH -= 440 - boxH; boxH = 440; }   // a arte sempre ganha espaço
  drawHead({ x: 0, y: 0, w: VW, h: head }, t, VX);
  // arte (recortada sem as bordas)
  const y0 = head + gap;
  VX.fillStyle = MODES[eng.mode] === 'papel' ? 'rgb(242,237,219)' : '#000'; VX.fillRect(0, y0, VW, boxH);
  const a = S.artRect || L.art, [aw, ah] = fit(a.w, a.h, VW, boxH);
  VX.drawImage(view, a.x, a.y, a.w, a.h, (VW - aw) >> 1, y0 + ((boxH - ah) >> 1), aw, ah);
  // movimento | mosaico
  const y1 = y0 + boxH + gap;
  [L.left, L.right].forEach((r, i) => {
    const [w, h] = fit(r.w, r.h, sideW, sideH), x0 = i * (sideW + gap);
    VX.fillStyle = '#000'; VX.fillRect(x0, y1, sideW, sideH);
    VX.drawImage(view, r.x, r.y, r.w, r.h, x0 + ((sideW - w) >> 1), y1, w, h);
  });
  // código
  const y2 = y1 + sideH + gap;
  VX.fillStyle = 'rgb(90,90,90)'; VX.fillRect(0, y2 - gap, VW, gap);
  VX.drawImage(view, L.code.x, L.code.y, codeW, L.code.h, 0, y2, VW, codeH);
  VX.fillStyle = '#000'; VX.fillRect(0, y2 + codeH, VW, VH - foot - y2 - codeH);
  drawFoot({ x: 0, y: VH - foot, w: VW, h: foot }, VX);
  return VC;
}

// ================================================================ gravação (WebCodecs + mp4-muxer)

const REC_FPS = 30;
// O vídeo salvo tem que ficar abaixo de 10 MB: 60 s x 1,1 Mbps ~ 8,3 MB (folga para o contêiner MP4).
const REC_MAX_MB = 10, REC_BITRATE = 1.1e6;
let rec = null, recSeconds = 60;
const AVC = {};   // configuração do codificador por tamanho, verificada uma vez (a checagem é lenta)
function pickAvc(W, H) {
  const key = W + 'x' + H;
  if (!AVC[key]) AVC[key] = (async () => {
    if (!window.VideoEncoder || !window.Mp4Muxer) return null;
    for (const codec of ['avc1.640028', 'avc1.4d0028', 'avc1.42002a', 'avc1.42001f']) {
      // taxa constante primeiro (o tamanho final fica previsível); senão, variável com a mesma meta
      for (const bitrateMode of ['constant', 'variable']) {
        const cfg = { codec, width: W, height: H, bitrate: REC_BITRATE, bitrateMode, framerate: REC_FPS, avc: { format: 'avc' } };
        try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return cfg; } catch (e) { /* próximo */ }
      }
    }
    return null;
  })();
  return AVC[key];
}
async function startRec() {
  if (rec) return;
  rec = { kind: 'wait' };
  const W = VW, H = VH, cfg = await pickAvc(W, H);   // sempre 9:16
  if (cfg) {
    const muxer = new Mp4Muxer.Muxer({
      target: new Mp4Muxer.ArrayBufferTarget(), video: { codec: 'avc', width: W, height: H, frameRate: REC_FPS },
      fastStart: 'in-memory', firstTimestampBehavior: 'offset',
    });
    let failed = null;
    const enc = new VideoEncoder({ output: (ch, meta) => muxer.addVideoChunk(ch, meta), error: e => { failed = e; } });
    enc.configure(cfg);
    rec = { kind: 'wc', t0: performance.now(), muxer, enc, n: 0, last: -1, key: 0, get failed() { return failed; } };
  } else if (window.MediaRecorder) {
    const mime = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'].find(m => MediaRecorder.isTypeSupported(m)) || '';
    const chunks = [], mr = new MediaRecorder(VC.captureStream(REC_FPS), { mimeType: mime || undefined, videoBitsPerSecond: REC_BITRATE });
    mr.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    mr.onstop = () => { const type = mr.mimeType || mime || 'video/webm'; showResult(new Blob(chunks, { type }), type.includes('mp4') ? 'mp4' : 'webm'); };
    mr.start(1000);
    rec = { kind: 'mr', t0: performance.now(), mr };
  } else { rec = null; toast('Este navegador não grava vídeo.'); return; }
  $('bRec').classList.add('on');
  tickRec();
}
function feedRec() {
  const r = rec;
  if (!r || r.kind !== 'wc') return;
  // cada quadro leva o horário real em que foi desenhado (vaga de 1/30 s); se o aparelho
  // atrasar, vagas ficam vazias mas o vídeo mantém o tempo real
  const slot = Math.floor((performance.now() - r.t0) / 1000 * REC_FPS);
  if (slot <= r.last || slot >= recSeconds * REC_FPS || r.enc.encodeQueueSize >= 6) return;
  const key = r.last < 0 || slot - r.key >= REC_FPS * 2;   // quadro-chave a cada 2 s (economiza bits)
  const f = new VideoFrame(vertical(), { timestamp: Math.round(slot * 1e6 / REC_FPS), duration: Math.round(1e6 / REC_FPS) });
  r.enc.encode(f, { keyFrame: key });
  f.close();
  if (key) r.key = slot;
  r.last = slot;
  r.n++;
}
function tickRec() {
  if (!rec) return;
  const el = (performance.now() - rec.t0) / 1000, left = Math.max(0, Math.ceil(recSeconds - el));
  $('bRec').textContent = `■ ${String(left / 60 | 0).padStart(2, '0')}:${String(left % 60).padStart(2, '0')}`;
  if (el >= recSeconds) { stopRec(); return; }
  setTimeout(tickRec, 200);
}
async function stopRec() {
  const r = rec;
  if (!r || r.kind === 'wait') return;
  rec = null;
  $('bRec').classList.remove('on');
  $('bRec').textContent = '● REC';
  if (navigator.vibrate) navigator.vibrate([30, 60, 30]);
  if (r.kind === 'mr') r.mr.stop();
  else {
    toast('salvando vídeo...');
    try {
      await r.enc.flush(); r.enc.close();
      if (r.failed) throw r.failed;
      r.muxer.finalize();
      showResult(new Blob([r.muxer.target.buffer], { type: 'video/mp4' }), 'mp4');
    } catch (e) { toast('Falha ao salvar o vídeo (' + (e.message || e) + ').'); }
  }
}

// ================================================================ resultado (vídeo / foto)

const stamp = () => {
  const d = new Date(), p = v => String(v).padStart(2, '0');
  return `ascii_split_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};
let result = null;
function showResult(blob, ext) {
  if (result) URL.revokeObjectURL(result.url);
  result = { blob, ext, url: URL.createObjectURL(blob), name: `${stamp()}.${ext}` };
  const box = $('sheetMedia');
  box.innerHTML = '';
  const el = ext === 'png'
    ? Object.assign(new Image(), { src: result.url, alt: 'Captura' })
    : Object.assign(document.createElement('video'), { src: result.url, muted: true, loop: true, autoplay: true, playsInline: true, controls: true });
  box.appendChild(el);
  $('sheetInfo').textContent = `${result.name}  ·  ${(blob.size / 1048576).toFixed(1)} MB`;
  $('sheet').hidden = false;
  if (ext !== 'png' && blob.size > REC_MAX_MB * 1048576) toast(`atenção: o vídeo passou de ${REC_MAX_MB} MB neste aparelho`);
}
async function saveResult() {
  if (!result) return;
  const file = new File([result.blob], result.name, { type: result.blob.type });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'ASCII SPLIT' }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = Object.assign(document.createElement('a'), { href: result.url, download: result.name });
  document.body.appendChild(a); a.click(); a.remove();
}
function snapshot() {
  vertical().toBlob(b => b && showResult(b, 'png'), 'image/png');   // print também em 9:16
  const f = $('flash');
  f.style.transition = 'none'; f.style.opacity = 0.8;
  requestAnimationFrame(() => { f.style.transition = 'opacity .3s'; f.style.opacity = 0; });
  if (navigator.vibrate) navigator.vibrate(25);
}

// ================================================================ controles

let toastT = 0;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toastT);
  toastT = setTimeout(() => { el.hidden = true; }, 2200);
}
function syncButtons() {
  $('bMode').textContent = MODES[eng.mode].toUpperCase();
  $('bInv').classList.toggle('on', eng.invert);
  $('bBg').classList.toggle('on', eng.cellBg);
  $('bEdge').classList.toggle('on', eng.edges);
  $('bGlow').classList.toggle('on', eng.glow);
  $('bPause').classList.toggle('on', S.paused);
  $('bPause').textContent = S.paused ? '▶' : 'II';
  $('bCam').textContent = src.kind === 'webcam' ? 'CAM ⟲' : 'CAM';
  localStorage.setItem('as_mode', MODES[eng.mode]);
  localStorage.setItem('as_size', eng.size);
}
const ACTIONS = {
  mode: () => { eng.mode = (eng.mode + 1) % MODES.length; toast('modo: ' + MODES[eng.mode]); },
  denser: () => { eng.setSize(eng.size - 1); toast(`fonte ${eng.size}px (mais detalhe)`); },
  looser: () => { eng.setSize(eng.size + 1); toast(`fonte ${eng.size}px`); },
  invert: () => { eng.invert = !eng.invert; },
  bg: () => { eng.cellBg = !eng.cellBg; },
  edges: () => { eng.edges = !eng.edges; },
  glow: () => { eng.glow = !eng.glow; },
  pause: () => {
    S.paused = !S.paused;
    if (src.kind === 'video') S.paused ? src.el.pause() : src.el.play();
  },
  reboot: () => restart(),
  rec: () => (rec ? (rec.kind === 'wait' ? null : stopRec()) : startRec()),
  shot: () => snapshot(),
  cam: async () => {
    if (rec) { toast('pare a gravação antes de trocar a câmera'); return; }
    const facing = src.kind === 'webcam' ? (src.facing === 'user' ? 'environment' : 'user') : src.facing;
    try { await openCamera(facing); grab(); restart(); } catch (e) { toast(e.message || 'câmera indisponível'); }
  },
  file: () => { if (rec) { toast('pare a gravação antes de trocar a fonte'); return; } $('file').click(); },
  full: () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(() => toast('tela cheia indisponível aqui'));
  },
};
document.querySelectorAll('[data-a]').forEach(b => b.addEventListener('click', async () => {
  await ACTIONS[b.dataset.a]();
  syncButtons();
}));
$('file').addEventListener('change', async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    if (!S.running) await begin(() => openFile(f));
    else { await openFile(f); grab(); restart(); syncButtons(); }
  } catch (err) { toast('Não consegui abrir: ' + (err.message || f.name)); }
});
const KEYS = { ' ': 'pause', '+': 'denser', '=': 'denser', '-': 'looser', '_': 'looser', c: 'mode', i: 'invert', b: 'bg', e: 'edges', g: 'glow', r: 'reboot', v: 'rec', s: 'shot', f: 'full' };
addEventListener('keydown', async e => {
  if (!S.running || e.ctrlKey || e.metaKey || e.altKey) return;
  const a = KEYS[e.key];
  if (!a) return;
  e.preventDefault();
  await ACTIONS[a]();
  syncButtons();
});
// pinça na tela: abrir os dedos = mais detalhe
let pinch = null;
view.addEventListener('touchstart', e => { if (e.touches.length === 2) pinch = { d: touchDist(e), size: eng.size }; }, { passive: true });
view.addEventListener('touchmove', e => {
  if (!pinch || e.touches.length !== 2) return;
  const s = Math.round(pinch.size * pinch.d / touchDist(e));
  if (s !== eng.size) { eng.setSize(s); syncButtons(); toast(`fonte ${eng.size}px`); }
}, { passive: true });
view.addEventListener('touchend', () => { pinch = null; });
function touchDist(e) { const [a, b] = e.touches; return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1; }

$('sheetSave').onclick = saveResult;
$('sheetClose').onclick = () => { $('sheet').hidden = true; };
addEventListener('resize', setupLayout);
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.running) keepAwake(); });

let wake = null;
async function keepAwake() { try { wake = await navigator.wakeLock?.request('screen'); } catch (e) { /* sem wake lock */ } }

// ================================================================ início

$('autoRec').checked = localStorage.getItem('as_autorec') !== '0';
$('autoRec').onchange = e => localStorage.setItem('as_autorec', e.target.checked ? '1' : '0');
$('startCam').onclick = () => begin(() => openCamera('user'));
$('startBack').onclick = () => begin(() => openCamera('environment'));
$('startFile').onclick = () => $('file').click();

async function begin(open) {
  const st = $('startMsg');
  st.textContent = 'preparando glifos e tabela de formas...';
  await new Promise(r => setTimeout(r, 30));
  try {
    if (!LUT) buildLut();
    if (!mosaic) { mosaic = new Mosaic(); panel = new CodePanel(); }
    st.textContent = 'abrindo a fonte...';
    await open();
  } catch (e) {
    st.textContent = e.name === 'NotAllowedError' ? 'Permissão da câmera negada. Libere nas configurações do navegador.' : (e.message || String(e));
    return;
  }
  grab();
  setupLayout();
  if ($('autoRec').checked) { st.textContent = 'preparando a gravação...'; await pickAvc(VW, VH); }
  $('start').hidden = true;
  restart();
  S.running = true; S.tPrev = performance.now();
  syncButtons();
  keepAwake();
  if ($('autoRec').checked) startRec();   // grava 1 min desde o boot, como na versão Python
}

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
requestAnimationFrame(loop);
