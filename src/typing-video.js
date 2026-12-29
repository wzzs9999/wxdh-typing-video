/* =====================================================================
 * wxdh-typing-video —— 在 wxdh（微信对话生成器）基础上增加的
 *   1) 输入法打字流程动画：弹起键盘 → 拼音逐键拼写 → 候选词 → 空格上屏
 *      → 点击发送 → 气泡出现 → 收起键盘
 *   2) 逐帧渲染导出 MP4（html2canvas + WebCodecs）
 *
 * 设计要点：整段动画是“时间 t 的纯函数” stateAt(t)，
 *   预览 = requestAnimationFrame 按真实时间取状态；
 *   导出 = 按固定帧间隔取状态，逐帧截图编码，因此视频时长与帧率严格一致。
 * ===================================================================== */
import html2canvas from 'html2canvas';
import { pinyin } from 'pinyin-pro';
import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import candData from './cand-data.json';
import wordData from './word-data.json';

const PHONE_W = 1125;
const PHONE_H = 2436;
const INPUT_H = 167;   // 输入栏高度
const KB_OPEN = 840;   // 键盘完全展开高度（含候选栏 132 + 按键 606 + 底部 102）
const KB_CLOSED = 102; // 键盘收起时只露出底部 home 条
const PANEL_H = 840;   // “+” 功能面板高度（与键盘同高）

/* 相册里内置的示例照片（对话里出现的图片会排在最前面） */
const GAL_SAMPLES = [
  'static/app/images/album/album-coffee.jpg',
  'static/app/images/album/album-cat.jpg',
  'static/app/images/album/album-city.jpg',
  'static/app/images/album/album-hotpot.jpg',
  'static/app/images/album/album-sakura.jpg',
  'static/app/images/album/album-cake.jpg'
];

/* ---------------- 拼音 / 候选词 ---------------- */
const REV = {};
for (const k in candData) REV[k] = Array.from(candData[k]);

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

function syllableOf(ch) {
  if (!CJK_RE.test(ch)) return null;
  let arr;
  try {
    arr = pinyin(ch, { toneType: 'none', type: 'array' });
  } catch (e) {
    return null;
  }
  let py = ((arr && arr[0]) || '').toLowerCase();
  py = py.replace(/ü/g, 'v').replace(/[^a-z]/g, '');
  return py || null;
}

/* ---------------- 分词 / 连拼（按词输入） ---------------- */
const WORD_EXACT = wordData || {};
const WORD_PREFIX = {};
for (const py in WORD_EXACT) {
  const words = WORD_EXACT[py];
  for (let l = 1; l < py.length; l++) {
    const pref = py.slice(0, l);
    const b = WORD_PREFIX[pref] || (WORD_PREFIX[pref] = []);
    for (let i = 0; i < words.length && b.length < 8; i++) {
      if (!b.includes(words[i])) b.push(words[i]);
    }
  }
}

function wordPinyin(word) {
  let arr;
  try {
    arr = pinyin(word, { toneType: 'none', type: 'array' });
  } catch (e) {
    return null;
  }
  const py = (arr || []).join('').replace(/ü/g, 'v').toLowerCase();
  return /^[a-z]+$/.test(py) ? py : null;
}

function makeSeg(ch) {
  return { text: ch, py: syllableOf(ch), word: false };
}

// 把一段文字切成“输入单元”：连拼模式按词（如 晚上 / 一起），逐字模式按单字
function segmentText(text, mode) {
  const chars = Array.from(text);
  if (mode !== 'word') return chars.map(makeSeg);
  let pieces;
  try {
    const seg = new Intl.Segmenter('zh-Hans', { granularity: 'word' });
    pieces = Array.from(seg.segment(text), (s) => s.segment);
  } catch (e) {
    pieces = chars;
  }
  const out = [];
  for (let pi = 0; pi < pieces.length; pi++) {
    const piece = pieces[pi];
    const cs = Array.from(piece);
    const allCjk = cs.length > 0 && cs.every((c) => CJK_RE.test(c));
    if (allCjk && cs.length > 1) {
      const py = wordPinyin(piece);
      if (py && py.length <= 12) {
        out.push({ text: piece, py: py, word: true });
        continue;
      }
      // 过长的词按 2 字一组拆开连拼
      for (let i = 0; i < cs.length; i += 2) {
        const sub = cs.slice(i, i + 2).join('');
        const spy = sub.length > 1 ? wordPinyin(sub) : syllableOf(sub);
        if (spy && spy.length <= 12) out.push({ text: sub, py: spy, word: sub.length > 1 });
        else cs.slice(i, i + 2).forEach((c) => out.push(makeSeg(c)));
      }
      continue;
    }
    cs.forEach((c) => out.push(makeSeg(c)));
  }
  return out;
}

// 候选词：连拼模式按词给候选（输入中按前缀给词，打完时目标词排第一）
function candsFor(comp, seg, mode) {
  const out = [];
  const add = (x) => {
    if (x && !out.includes(x)) out.push(x);
  };
  if (mode === 'word' && seg.word) {
    if (comp === seg.py) {
      add(seg.text);
      (WORD_EXACT[comp] || []).forEach(add);
    } else {
      (WORD_PREFIX[comp] || []).forEach(add);
      if (!out.length) (REV[comp] || []).forEach(add);
    }
    return out.slice(0, 4);
  }
  if (comp === seg.py) add(seg.text);
  (REV[comp] || []).forEach(add);
  return out.slice(0, 5);
}

/* ---------------- 常量：键盘布局 ---------------- */
const ROWS = [
  { cls: 'r1', keys: ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'] },
  { cls: 'r2', keys: ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'] },
  {
    cls: 'r3',
    keys: [
      { k: 'shift', label: '⇧', cls: 'wx-tv-key special w2' },
      'z', 'x', 'c', 'v', 'b', 'n', 'm',
      { k: 'del', label: '⌫', cls: 'wx-tv-key special w2' }
    ]
  },
  {
    cls: 'r4',
    keys: [
      { k: 'num', label: '123', cls: 'wx-tv-key special w3' },
      { k: 'emoji', label: '☺', cls: 'wx-tv-key special w2' },
      { k: 'space', label: '', cls: 'wx-tv-key' },
      { k: 'return', label: '换行', cls: 'wx-tv-key w4' }
    ]
  }
];

/* =====================================================================
 * 打字音效：离线合成“哒”的按键声（不依赖任何音频素材）
 *   预览：Web Audio 播放；导出：同一份 PCM 经 WebCodecs AudioEncoder 编码后写进 MP4
 * ===================================================================== */
const SFX_SR = 48000;
const SFX_VARIANTS = 8;

// 苹果 iOS 键盘风格：按 iOS 系统“正常按键”音效（keyboard_press_normal）的实测包络与频谱拟合。
// 基础配方：约 450Hz 快速衰减主体（τ≈3.2ms）+ 330~430Hz 慢衰减尾音（τ≈25ms，约 -20dB）+ 900Hz 轻泛音，
// 输出端低通、无噪声起音。下面 4 档只调整音高、泛音强度与低通截止，得到从“接近原生”到“很闷”的备选音色
const APPLE_STYLES = {
  // 标准：最接近 iOS 原生（频谱重心约 505Hz）
  'apple': { f1: 451, fs1: 360, fs2: 426, f4: 900, f5: 918, A4: 0.14, A5: 0.24, Aslow: 0.16, Tslow: 24.9, fOut: 2120, peak: 0.5 },
  // 柔和：比原生略闷（重心约 420Hz）
  'apple-soft': { f1: 430, fs1: 335, fs2: 395, f4: 820, f5: 860, A4: 0.09, A5: 0.12, Aslow: 0.17, Tslow: 28, fOut: 1300, peak: 0.5 },
  // 沉闷：明显更闷、更低（重心约 390Hz）
  'apple-mute': { f1: 410, fs1: 320, fs2: 380, f4: 780, f5: 820, A4: 0.07, A5: 0.10, Aslow: 0.18, Tslow: 30, fOut: 1100, peak: 0.5 },
  // 低沉：最闷（重心约 375Hz）
  'apple-deep': { f1: 400, fs1: 315, fs2: 370, f4: 760, f5: 800, A4: 0.05, A5: 0.07, Aslow: 0.19, Tslow: 30, fOut: 1000, peak: 0.5 }
};

function synthClickApple(seed, opt) {
  let x = seed >>> 0;
  const rng = () => {
    x = (x * 1664525 + 1013904223) >>> 0;
    return x / 4294967296;
  };
  const P = (opt && opt.params) || APPLE_STYLES.apple;
  const pitch = (opt && opt.pitch) || 1;
  const jit = (base, spread) => (base + (rng() - 0.5) * spread) * pitch;
  const f1 = jit(P.f1, 24);
  const fs1 = jit(P.fs1, 16);
  const fs2 = jit(P.fs2, 18);
  const f4 = jit(P.f4, 40);
  const f5 = jit(P.f5, 40);
  const len = Math.round(SFX_SR * 0.16);
  const out = new Float32Array(len);
  const att = Math.round(SFX_SR * 0.00136 * (0.9 + rng() * 0.2));
  const aOut = 1 - Math.exp((-2 * Math.PI * P.fOut) / SFX_SR);
  let y = 0, peak = 0;
  for (let i = 0; i < len; i++) {
    const t = i / SFX_SR;
    const a = i < att ? 0.5 - 0.5 * Math.cos((Math.PI * i) / att) : 1;
    const fast = Math.sin(2 * Math.PI * f1 * t) * Math.exp(-t / 0.0032);
    const slow =
      (0.8 * Math.sin(2 * Math.PI * fs1 * t) + 0.2 * Math.sin(2 * Math.PI * fs2 * t)) *
      Math.exp(-t / (P.Tslow / 1000)) * P.Aslow;
    const sec =
      Math.sin(2 * Math.PI * f4 * t) * Math.exp(-t / 0.0048) * P.A4 +
      Math.sin(2 * Math.PI * f5 * t) * Math.exp(-t / 0.006) * P.A5;
    y += aOut * (a * (fast + slow + sec) - y);
    out[i] = y;
  }
  // 末尾 30ms 淡出，避免截断声
  const fade = Math.round(SFX_SR * 0.03);
  for (let i = 0; i < fade; i++) out[len - 1 - i] *= i / fade;
  for (let i = 0; i < len; i++) {
    const av = Math.abs(out[i]);
    if (av > peak) peak = av;
  }
  const norm = peak > 0 ? P.peak / peak : 0;
  for (let i = 0; i < len; i++) out[i] *= norm;
  return out;
}

// 机械键盘风格：清脆的“哒”（高频带通噪声 + 低频键帽音）
function synthClick(seed, opt) {
  let x = seed >>> 0;
  const rng = () => {
    x = (x * 1664525 + 1013904223) >>> 0;
    return x / 4294967296;
  };
  const pitch = (opt && opt.pitch) || 1;
  const fc = (1900 + rng() * 700) * pitch; // 噪声带通中心频率（决定“哒”的清脆度）
  const fb = (150 + rng() * 40) * pitch;   // 低频“键帽”音
  const len = Math.round(SFX_SR * 0.07);
  const out = new Float32Array(len);
  const f = 2 * Math.sin((Math.PI * fc) / SFX_SR);
  const q = 1 / 1.4;
  const att = Math.round(SFX_SR * 0.0008);
  let low = 0, band = 0, peak = 0;
  for (let i = 0; i < len; i++) {
    const t = i / SFX_SR;
    const n = rng() * 2 - 1;
    // Chamberlin 状态变量带通滤波
    low += f * band;
    const high = n - low - q * band;
    band += f * high;
    const envN = Math.exp(-t / 0.010);
    const envB = Math.exp(-t / 0.020);
    const a = i < att ? i / att : 1;
    const v = (band * 0.55 * envN + Math.sin(2 * Math.PI * fb * t) * 0.5 * envB) * a;
    out[i] = v;
    const av = Math.abs(v);
    if (av > peak) peak = av;
  }
  const norm = peak > 0 ? 0.8 / peak : 0;
  for (let i = 0; i < len; i++) out[i] *= norm;
  return out;
}

// 预生成几种略有差异的按键声：apple* = 苹果风格各档位，mech = 机械键盘（清脆）
const SFX_DEFAULT = 'apple-soft';
const SFX_BANK = (function () {
  const make = (fn, spacePitch, params) => {
    const letters = [], spaces = [];
    for (let i = 0; i < SFX_VARIANTS; i++) letters.push(fn(1000 + i * 7919, { pitch: 1, params: params }));
    for (let i = 0; i < 3; i++) spaces.push(fn(5000 + i * 104729, { pitch: spacePitch, params: params }));
    return { letters: letters, spaces: spaces };
  };
  const bank = {};
  Object.keys(APPLE_STYLES).forEach((k) => {
    bank[k] = make(synthClickApple, 0.86, APPLE_STYLES[k]);
  });
  bank.mech = make(synthClick, 0.82);
  return bank;
})();

function sfxBankOf(style) {
  return SFX_BANK[style] || SFX_BANK[SFX_DEFAULT];
}

function sfxVariantFor(ev, idx, style) {
  const bank = sfxBankOf(style);
  if (ev.key === 'space') return bank.spaces[idx % bank.spaces.length];
  return bank.letters[idx % bank.letters.length];
}

// 导出用：把整段按键声按时间混成一条单声道 PCM（48kHz）
function renderSfxPcm(keys, totalMs, style) {
  const n = Math.max(1, Math.ceil((totalMs / 1000) * SFX_SR));
  const buf = new Float32Array(n);
  for (let i = 0; i < keys.length; i++) {
    const ev = keys[i];
    if (!ev || ev.t0 == null) continue;
    const clip = sfxVariantFor(ev, i, style);
    const off = Math.round((ev.t0 / 1000) * SFX_SR);
    const g = ev.key === 'space' ? 0.78 : 0.68;
    for (let j = 0; j < clip.length; j++) {
      const k = off + j;
      if (k >= n) break;
      buf[k] += clip[j] * g;
    }
  }
  for (let i = 0; i < n; i++) {
    const v = buf[i];
    if (v > 0.98) buf[i] = 0.98;
    else if (v < -0.98) buf[i] = -0.98;
  }
  return buf;
}

// 预览用：Web Audio 播放
function getAudioCtx(style) {
  const key = SFX_BANK[style] ? style : SFX_DEFAULT;
  if (!ctx.audio) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
      ctx.audio = new AC();
      ctx.audioMaster = ctx.audio.createGain();
      ctx.audioMaster.gain.value = 0.75;
      ctx.audioMaster.connect(ctx.audio.destination);
      ctx.audioBufs = {};
    } catch (e) {
      ctx.audio = null;
      return null;
    }
  }
  if (!ctx.audioBufs[key]) {
    const toBuf = (arr) => {
      const b = ctx.audio.createBuffer(1, arr.length, SFX_SR);
      b.getChannelData(0).set(arr);
      return b;
    };
    const bank = SFX_BANK[key];
    ctx.audioBufs[key] = {
      letters: bank.letters.map(toBuf),
      spaces: bank.spaces.map(toBuf)
    };
  }
  if (ctx.audio.state === 'suspended') {
    try { ctx.audio.resume(); } catch (e) { /* ignore */ }
  }
  return ctx.audio;
}

function playKeySound(ev, idx, style) {
  const ac = ctx.audio;
  if (!ac || !ctx.audioBufs) return;
  const bank = ctx.audioBufs[SFX_BANK[style] ? style : SFX_DEFAULT];
  if (!bank) return;
  const list = ev.key === 'space' ? bank.spaces : bank.letters;
  const b = list[idx % list.length];
  if (!b) return;
  try {
    const src = ac.createBufferSource();
    src.buffer = b;
    const g = ac.createGain();
    g.gain.value = ev.key === 'space' ? 1.0 : 0.85;
    src.connect(g);
    g.connect(ctx.audioMaster);
    src.start();
    ctx.sfxPlayed = (ctx.sfxPlayed || 0) + 1;
  } catch (e) { /* ignore */ }
}

/* ---------------- 运行时上下文 ---------------- */
const ctx = {
  vm: null,
  phone: null,
  els: null,
  timeline: null,
  original: null,
  busy: null,
  aborted: false,
  stopPreview: false,
  raf: 0,
  last: {},
  audio: null,
  audioMaster: null,
  audioBufs: null,
  sfxPlayed: 0
};

/* =====================================================================
 * 时间轴
 * ===================================================================== */
function buildTimeline(srcDialogs, opts) {
  const mode = opts && opts.mode === 'char' ? 'char' : 'word';
  const speed = opts && +opts.speed > 0 ? +opts.speed : 1;
  const imgZoom = !(opts && opts.imgZoom === false);
  const k = 1 / speed;
  // 打字节奏按倍速缩放（带下限，避免高倍速下按键在视频里一闪而过）
  const dur = (ms, min) => Math.max(min || 0, Math.round(ms * k));
  const pressDur = dur(95, 55);
  const src = srcDialogs.map((d) => Object.assign({}, d));
  const kbSegs = [];  // {t0,t1,from,to}
  const keys = [];    // {t0,t1,key}
  const inputs = [];  // {t,v}
  const comps = [];   // {t,v}
  const candss = [];  // {t,v:[...]}
  const viss = [];    // {t,v:count}
  const sends = [];   // {t0,t1}
  const panels = [];  // 功能面板开合 {t0,t1,from,to}
  const plusP = [];   // “+” / “相册”图标按压 {t0,t1,k}
  const gals = [];    // 相册层开合 {t0,t1,from,to}
  const galSels = []; // 相册选中格 {t,v}
  const galTaps = []; // 相册格子按压 {t0,t1,idx}
  const galSends = [];// 相册右上“发送”按压 {t0,t1}
  const views = [];   // 大图查看层开合 {t0,t1,from,to}
  const viewImgs = [];// 大图查看的图片 {t,v}
  const viewBacks = [];// 大图“返回”按压 {t0,t1}
  const imgTaps = []; // 对方图片气泡按压 {t0,t1,idx}
  let t = dur(500, 200);
  let kb = 0;
  let panel = 0;
  let gal = 0;
  let viewer = 0;
  const push = (arr, tt, v) => arr.push({ t: tt, v });

  // 相册内容：对话里出现过的图片（去重，排最前）+ 内置示例照片补足
  const galItems = [];
  for (let i = 0; i < src.length; i++) {
    const im = src[i] && src[i].type === 'image' && src[i].image;
    if (im && !galItems.includes(im)) galItems.push(im);
  }
  const galNeed = Math.max(8, galItems.length);
  for (let i = 0; i < GAL_SAMPLES.length && galItems.length < galNeed; i++) {
    if (!galItems.includes(GAL_SAMPLES[i])) galItems.push(GAL_SAMPLES[i]);
  }
  if (galItems.length > 12) galItems.length = 12;
  const galIndexOf = (im) => {
    let idx = galItems.indexOf(im);
    if (idx < 0) {
      // 对话里图片超过 12 张时，用当前这张替换最后一格，保证能选中
      galItems[galItems.length - 1] = im;
      idx = galItems.length - 1;
    }
    return idx;
  };

  for (let i = 0; i < src.length; i++) {
    const d = src[i];
    const isMeText = d && d.type === 'text' && !!d.is_me;
    const isImage = !!(d && d.type === 'image' && d.image);

    // ---- 我发送图片：点“+” → 功能面板上滑 → 点“相册” → 相册滑入 → 点选图片
    //      → 点“发送” → 相册滑出 / 面板收起 → 图片气泡出现 ----
    if (isImage && d.is_me) {
      if (kb > 0) {
        // 键盘还开着的话先收起，再点“+”
        t += dur(160, 80);
        const hm0 = dur(220, 120);
        kbSegs.push({ t0: t, t1: t + hm0, from: kb, to: 0 });
        kb = 0;
        t += hm0 + dur(240, 120);
      }
      const gi = galIndexOf(d.image);
      // 1) 点“+”
      t += dur(260, 120);
      plusP.push({ t0: t, t1: t + dur(110, 70), k: 'plus' });
      t += dur(110, 70);
      // 2) 功能面板上滑
      const pIn = dur(260, 150);
      panels.push({ t0: t, t1: t + pIn, from: 0, to: 1 });
      panel = 1;
      t += pIn + dur(380, 160);
      // 3) 点“相册”图标
      plusP.push({ t0: t, t1: t + dur(120, 70), k: 'album' });
      t += dur(120, 70);
      // 4) 相册层滑入
      const gIn = dur(280, 160);
      gals.push({ t0: t, t1: t + gIn, from: 0, to: 1 });
      gal = 1;
      t += gIn + dur(480, 200);
      // 5) 点选目标图片（按下即出现选中标记）
      galTaps.push({ t0: t, t1: t + dur(130, 70), idx: gi });
      push(galSels, t + dur(70, 40), gi);
      t += dur(130, 70) + dur(430, 180);
      // 6) 点“发送”
      galSends.push({ t0: t, t1: t + dur(120, 70) });
      t += dur(120, 70);
      // 7) 相册滑出、面板收起，同时图片气泡出现
      const gOut = dur(240, 140);
      gals.push({ t0: t, t1: t + gOut, from: 1, to: 0 });
      gal = 0;
      t += Math.round(gOut * 0.55);
      push(viss, t, i + 1);
      push(galSels, t, -1);
      const pOut = dur(220, 130);
      panels.push({ t0: t, t1: t + pOut, from: 1, to: 0 });
      panel = 0;
      t += pOut + dur(420, 180);
      continue;
    }

    if (!isMeText) {
      // 对方消息 / 时间 / 语音 / 红包 / 转账 / 图片：直接出现
      t += dur(420, 180);
      push(viss, t, i + 1);
      // 对方图片：按选项模拟“点击图片 → 查看大图 → 点返回”
      if (isImage && imgZoom) {
        t += dur(560, 220);
        imgTaps.push({ t0: t, t1: t + dur(140, 80), idx: i });
        t += dur(140, 80);
        const vIn = dur(260, 150);
        push(viewImgs, t, d.image);
        views.push({ t0: t, t1: t + vIn, from: 0, to: 1 });
        viewer = 1;
        t += vIn + dur(1400, 650);
        viewBacks.push({ t0: t, t1: t + dur(120, 70) });
        t += dur(120, 70);
        const vOut = dur(240, 140);
        views.push({ t0: t, t1: t + vOut, from: 1, to: 0 });
        viewer = 0;
        t += vOut + dur(380, 160);
        push(viewImgs, t, '');
      }
      continue;
    }

    const text = String(d.content == null ? '' : d.content);
    // 1) 弹出键盘：键盘未弹起时才弹（连续输出时键盘已经在上面，不会重复弹）
    if (kb < 1) {
      const showMs = dur(260, 140);
      kbSegs.push({ t0: t, t1: t + showMs, from: kb, to: 1 });
      kb = 1;
      t += showMs + dur(200, 80);
    } else {
      t += dur(130, 60);
    }

    let input = '';
    let comp = '';
    const segs = segmentText(text, mode);
    for (let si = 0; si < segs.length; si++) {
      const seg = segs[si];
      if (seg.py) {
        // 逐字母敲击拼音（逐字模式 = 1 个音节；连拼模式 = 一个词的多个音节连写）
        for (let li = 0; li < seg.py.length; li++) {
          const letter = seg.py[li];
          keys.push({ t0: t, t1: t + pressDur, key: letter });
          comp += letter;
          push(comps, t, comp);
          push(candss, t, candsFor(comp, seg, mode));
          t += pressDur + dur(58, 20);
        }
        t += dur(230, 70);
        // 2) 空格选词上屏（逐字模式一次一个字，连拼模式一次一个词）
        keys.push({ t0: t, t1: t + pressDur, key: 'space' });
        input += seg.text;
        push(inputs, t + 22, input);
        push(comps, t + 22, '');
        push(candss, t + 22, []);
        comp = '';
        t += pressDur + dur(135, 50);
      } else if (/[a-zA-Z]/.test(seg.text)) {
        keys.push({ t0: t, t1: t + pressDur, key: seg.text.toLowerCase() });
        input += seg.text;
        push(inputs, t + 22, input);
        t += pressDur + dur(95, 25);
      } else {
        // 标点 / 数字 / emoji 直接上屏
        t += dur(75, 30);
        input += seg.text;
        push(inputs, t, input);
        t += dur(55, 20);
      }
    }

    // 3) 点击发送
    t += dur(320, 150);
    const sendMs = dur(110, 70);
    sends.push({ t0: t, t1: t + sendMs });
    t += sendMs;
    push(viss, t, i + 1);
    push(inputs, t, '');

    // 4) 是否收起键盘：下一句还是“我发的文字” -> 保持键盘，直接继续打拼音；
    //    下一句是对方消息 / 其它类型 / 没有下一句 -> 收起键盘
    const next = src[i + 1];
    const nextIsMyText = !!(next && next.type === 'text' && next.is_me);
    if (nextIsMyText) {
      t += dur(460, 200); // 连续输出：键盘不收起
    } else {
      t += dur(280, 100);
      const hideMs = dur(240, 130);
      kbSegs.push({ t0: t, t1: t + hideMs, from: kb, to: 0 });
      kb = 0;
      t += hideMs + dur(340, 150);
    }
  }

  const total = t + dur(300, 150);

  // 分段动画求值（缓出）：0..1 的开合、键盘高度等都用它
  function animAt(segs, tt) {
    let v = 0;
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      if (tt >= seg.t1) {
        v = seg.to;
        continue;
      }
      if (tt >= seg.t0) {
        const p = (tt - seg.t0) / (seg.t1 - seg.t0);
        const e = 1 - Math.pow(1 - p, 3);
        return seg.from + (seg.to - seg.from) * e;
      }
      break;
    }
    return v;
  }

  function hitAt(arr, tt) {
    for (let i = 0; i < arr.length; i++) {
      if (tt >= arr[i].t0 && tt < arr[i].t1) return arr[i];
      if (arr[i].t0 > tt) break;
    }
    return null;
  }

  function lastLE(arr, tt) {
    let lo = 0, hi = arr.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid].t <= tt) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  }

  function stateAt(tt) {
    const kbv = animAt(kbSegs, tt);
    const kHit = hitAt(keys, tt);
    const sHit = hitAt(sends, tt);
    const ii = lastLE(inputs, tt);
    const ci = lastLE(comps, tt);
    const di = lastLE(candss, tt);
    const vi = lastLE(viss, tt);
    const gsi = lastLE(galSels, tt);
    const vim = lastLE(viewImgs, tt);
    const gHit = hitAt(galTaps, tt);
    const tHit = hitAt(imgTaps, tt);
    const plusHit = hitAt(plusP, tt);
    return {
      t: tt,
      kb: kbv,
      pressed: kHit ? kHit.key : null,
      sendPressed: !!sHit,
      input: ii >= 0 ? inputs[ii].v : '',
      comp: ci >= 0 ? comps[ci].v : '',
      cands: di >= 0 ? candss[di].v : [],
      visible: vi >= 0 ? viss[vi].v : 0,
      panel: animAt(panels, tt),
      plusPressed: plusHit ? plusHit.k : '',
      gal: animAt(gals, tt),
      galItems: galItems,
      galSel: gsi >= 0 ? galSels[gsi].v : -1,
      galPressed: !!gHit,
      galTapIdx: gHit ? gHit.idx : -1,
      galSendPressed: !!hitAt(galSends, tt),
      viewer: animAt(views, tt),
      viewerImg: vim >= 0 ? viewImgs[vim].v : '',
      viewBackPressed: !!hitAt(viewBacks, tt),
      imgTap: tHit ? tHit.idx : -1
    };
  }

  return { src: src, total: total, stateAt: stateAt, galItems: galItems, keys: keys };
}

function idleState() {
  return {
    t: 0, kb: 0, pressed: null, sendPressed: false, input: '', comp: '', cands: [], visible: null,
    panel: 0, plusPressed: '', gal: 0, galItems: [], galSel: -1, galPressed: false, galTapIdx: -1,
    galSendPressed: false, viewer: 0, viewerImg: '', viewBackPressed: false, imgTap: -1
  };
}

/* =====================================================================
 * 渲染：把状态写进 DOM
 * ===================================================================== */
async function applyState(st) {
  const els = ctx.els;
  const last = ctx.last;

  // ---- 键盘高度 / 功能面板 / 聊天区底部
  const kbH = KB_CLOSED + (KB_OPEN - KB_CLOSED) * st.kb;
  const panelV = st.panel || 0;
  const regionH = Math.max(kbH, PANEL_H * panelV);
  els.kb.style.height = kbH.toFixed(2) + 'px';
  els.kb.classList.toggle('closed', st.kb < 0.005);
  els.bar.style.paddingBottom = Math.max(0, regionH - kbH).toFixed(2) + 'px';
  els.panel.style.transform = 'translateY(' + ((1 - panelV) * PANEL_H).toFixed(2) + 'px)';
  els.panel.style.visibility = panelV > 0.001 ? 'visible' : 'hidden';
  els.body.style.bottom = (INPUT_H + regionH).toFixed(2) + 'px';

  // ---- 输入框文字
  if (last.input !== st.input) {
    last.input = st.input;
    els.txt.textContent = st.input;
    const need = els.inputInner.scrollWidth - els.inputBox.clientWidth + 34;
    els.inputInner.style.transform = need > 0 ? 'translateX(' + (-need) + 'px)' : 'none';
  }

  // ---- 光标
  const showCaret = st.kb > 0.9 && !st.sendPressed;
  if (last.caret !== showCaret) {
    last.caret = showCaret;
    els.caret.style.display = showCaret ? 'block' : 'none';
  }
  if (showCaret) {
    const blink = (st.t % 1000) < 560 ? '1' : '0';
    if (last.blink !== blink) {
      last.blink = blink;
      els.caret.style.opacity = blink;
    }
  }

  // ---- 发送按钮 / 更多按钮 / 回车键文字
  const hasText = st.input.length > 0;
  if (last.hasText !== hasText) {
    last.hasText = hasText;
    els.send.classList.toggle('show', hasText);
    els.more.style.display = hasText ? 'none' : 'block';
    els.ret.textContent = hasText ? '发送' : '换行';
    els.ret.classList.toggle('send', hasText);
  }
  if (last.sendPressed !== st.sendPressed) {
    last.sendPressed = st.sendPressed;
    els.send.classList.toggle('pressed', st.sendPressed);
    els.ret.classList.toggle('pressed', st.sendPressed);
  }

  // ---- 候选栏
  const ckey = st.comp + '|' + st.cands.join('');
  if (last.ckey !== ckey) {
    last.ckey = ckey;
    els.pinyin.textContent = st.comp;
    els.pinyin.classList.toggle('empty', !st.comp);
    els.cands.innerHTML = '';
    for (let i = 0; i < st.cands.length; i++) {
      const d = document.createElement('div');
      d.className = 'wx-tv-canditem' + (i === 0 ? ' first' : '');
      d.textContent = st.cands[i];
      els.cands.appendChild(d);
    }
  }

  // ---- 按下的键 + 按键气泡
  if (last.pressed !== st.pressed) {
    last.pressed = st.pressed;
    if (last.pressedEl) {
      last.pressedEl.classList.remove('pressed');
      last.pressedEl = null;
    }
    if (st.pressed && els.keyMap[st.pressed]) {
      const el = els.keyMap[st.pressed];
      el.classList.add('pressed');
      last.pressedEl = el;
      const isLetter = st.pressed.length === 1;
      if (isLetter || st.pressed === 'space') {
        els.popup.textContent = isLetter ? st.pressed : '空格';
        els.popup.style.fontSize = isLetter ? '' : '40px';
        els.popup.style.left = (el.offsetLeft + el.offsetWidth / 2 - 63) + 'px';
        els.popup.style.top = (el.offsetTop - 150 + 8) + 'px';
        els.popup.style.display = 'flex';
      } else {
        els.popup.style.display = 'none';
      }
    } else {
      els.popup.style.display = 'none';
    }
  }

  // ---- 对话气泡（逐步出现）
  if (st.visible !== null && st.visible !== last.visible) {
    last.visible = st.visible;
    ctx.vm.dialogs = st.visible <= 0 ? [] : ctx.timeline.src.slice(0, st.visible);
    await new Promise((r) => ctx.vm.$nextTick(r));
  }

  // ---- “+ / 相册”图标按压态
  if (last.plusPressed !== st.plusPressed) {
    last.plusPressed = st.plusPressed;
    els.more.classList.toggle('pressed', st.plusPressed === 'plus');
    els.albumItem.classList.toggle('pressed', st.plusPressed === 'album');
  }

  // ---- 相册网格（图片列表变化时重建）
  const gkey = st.galItems.join('|');
  if (last.galKey !== gkey) {
    last.galKey = gkey;
    last.galCells = [];
    els.galGrid.innerHTML = '';
    for (let i = 0; i < st.galItems.length; i++) {
      const cell = h('div', 'wx-tv-gal-cell');
      const im = h('img');
      im.src = st.galItems[i];
      cell.appendChild(im);
      cell.appendChild(h('i', 'wx-tv-gal-check', '✓'));
      els.galGrid.appendChild(cell);
      last.galCells.push(cell);
    }
    last.selKey = null;
  }
  if (last.gal !== st.gal) {
    last.gal = st.gal;
    els.gallery.style.transform = 'translateY(' + ((1 - st.gal) * 100).toFixed(3) + '%)';
    els.gallery.style.visibility = st.gal > 0.001 ? 'visible' : 'hidden';
  }
  const selKey = st.galSel + '|' + (st.galPressed ? 1 : 0) + '|' + st.galTapIdx;
  if (last.selKey !== selKey) {
    last.selKey = selKey;
    const cells = last.galCells || [];
    for (let i = 0; i < cells.length; i++) {
      cells[i].classList.toggle('selected', i === st.galSel);
      cells[i].classList.toggle('pressed', st.galPressed && i === st.galTapIdx);
    }
    els.galSend.classList.toggle('ready', st.galSel >= 0);
    els.galSend.textContent = st.galSel >= 0 ? '发送(1)' : '发送';
  }
  if (last.galSendPressed !== st.galSendPressed) {
    last.galSendPressed = st.galSendPressed;
    els.galSend.classList.toggle('pressed', st.galSendPressed);
  }

  // ---- 大图查看层
  if (last.viewerImg !== st.viewerImg) {
    last.viewerImg = st.viewerImg;
    if (st.viewerImg) {
      els.viewImg.src = st.viewerImg;
      await waitImage(els.viewImg);
    } else {
      els.viewImg.removeAttribute('src');
    }
  }
  if (last.viewer !== st.viewer) {
    last.viewer = st.viewer;
    els.viewer.style.opacity = st.viewer.toFixed(3);
    els.viewer.style.visibility = st.viewer > 0.001 ? 'visible' : 'hidden';
  }
  if (last.viewBackPressed !== st.viewBackPressed) {
    last.viewBackPressed = st.viewBackPressed;
    els.viewBack.classList.toggle('pressed', st.viewBackPressed);
  }

  // ---- 被点击的图片气泡（按压变暗）
  if (last.imgTap !== st.imgTap) {
    last.imgTap = st.imgTap;
    if (last.imgTapEl) {
      last.imgTapEl.classList.remove('wx-tv-tap');
      last.imgTapEl = null;
    }
    if (st.imgTap >= 0 && ctx.timeline) {
      const boxes = els.body.querySelectorAll('.wechat-dialog-image');
      let k = -1;
      for (let i = 0; i < ctx.timeline.src.length; i++) {
        if (ctx.timeline.src[i].type !== 'image') continue;
        k++;
        if (i === st.imgTap) {
          if (boxes[k]) {
            boxes[k].classList.add('wx-tv-tap');
            last.imgTapEl = boxes[k];
          }
          break;
        }
      }
    }
  }

  els.body.scrollTop = els.body.scrollHeight;
}

function waitImage(img) {
  return new Promise((resolve) => {
    if (img.complete && img.naturalWidth > 0) {
      resolve();
      return;
    }
    let done = false;
    const fin = () => {
      if (done) return;
      done = true;
      clearTimeout(tm);
      img.removeEventListener('load', fin);
      img.removeEventListener('error', fin);
      resolve();
    };
    const tm = setTimeout(fin, 1500);
    img.addEventListener('load', fin);
    img.addEventListener('error', fin);
  });
}

/* =====================================================================
 * 构建浮层 DOM
 * ===================================================================== */
function h(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function buildLayer() {
  const layer = document.getElementById('wx-tv-layer');
  layer.innerHTML = '';

  const bar = h('div', 'wx-tv-bottombar');

  // ---------- 输入栏 ----------
  const ib = h('div', 'wx-tv-inputbar');
  const voice = h('div', 'wechat-bottom-icon wechat-voice-icon', '语音');
  const inputBox = h('div', 'wx-tv-input');
  const inputInner = h('span', 'wx-tv-input-inner');
  const txt = h('span', 'wx-tv-input-txt');
  const caret = h('i', 'wx-tv-caret');
  inputInner.appendChild(txt);
  inputInner.appendChild(caret);
  inputBox.appendChild(inputInner);
  const emoji = h('div', 'wechat-bottom-icon wechat-emoji-icon', '表情');
  const send = h('div', 'wx-tv-sendbtn', '发送');
  const more = h('div', 'wechat-bottom-icon wechat-more-icon', '更多功能');
  ib.appendChild(voice);
  ib.appendChild(inputBox);
  ib.appendChild(emoji);
  ib.appendChild(send);
  ib.appendChild(more);

  // ---------- 键盘 ----------
  const kb = h('div', 'wx-tv-kb closed');
  const kbInner = h('div', 'wx-tv-kb-inner');

  const cand = h('div', 'wx-tv-cand');
  const py = h('span', 'wx-tv-pinyin empty');
  const cands = h('div', 'wx-tv-cands');
  cand.appendChild(py);
  cand.appendChild(cands);

  const keysWrap = h('div', 'wx-tv-keys');
  const keyMap = {};
  ROWS.forEach((row) => {
    const rowEl = h('div', 'wx-tv-krow ' + row.cls);
    row.keys.forEach((item) => {
      let el, key;
      if (typeof item === 'string') {
        key = item;
        el = h('div', 'wx-tv-key', item);
      } else {
        key = item.k;
        el = h('div', item.cls, item.label);
        if (key === 'return') el.id = 'wx-tv-ret';
      }
      el.setAttribute('data-key', key);
      keyMap[key] = el;
      rowEl.appendChild(el);
    });
    keysWrap.appendChild(rowEl);
  });

  const home = h('div', 'wx-tv-home');
  home.appendChild(h('i'));

  const popup = h('div', 'wx-tv-popup');
  kbInner.appendChild(cand);
  kbInner.appendChild(keysWrap);
  kbInner.appendChild(home);
  kbInner.appendChild(popup);
  kb.appendChild(kbInner);

  bar.appendChild(ib);
  bar.appendChild(kb);
  layer.appendChild(bar);

  // ---------- “+” 功能面板 ----------
  const panel = h('div', 'wx-tv-pluspanel');
  const plusGrid = h('div', 'wx-tv-plusgrid');
  const PLUS_ITEMS = [
    { k: 'album', emoji: '🖼️', label: '相册' },
    { k: 'camera', emoji: '📷', label: '拍摄' },
    { k: 'video', emoji: '📹', label: '视频通话' },
    { k: 'location', emoji: '📍', label: '位置' },
    { k: 'redpacket', emoji: '🧧', label: '红包' },
    { k: 'transfer', emoji: '💸', label: '转账' },
    { k: 'voice', emoji: '🎤', label: '语音输入' },
    { k: 'fav', emoji: '⭐', label: '我的收藏' }
  ];
  let albumItem = null;
  PLUS_ITEMS.forEach((it) => {
    const cell = h('div', 'wx-tv-plusitem');
    cell.setAttribute('data-k', it.k);
    cell.appendChild(h('div', 'wx-tv-plusicon', it.emoji));
    cell.appendChild(h('div', 'wx-tv-pluslabel', it.label));
    plusGrid.appendChild(cell);
    if (it.k === 'album') albumItem = cell;
  });
  panel.appendChild(plusGrid);
  const pPHome = h('div', 'wx-tv-plus-home');
  pPHome.appendChild(h('i'));
  panel.appendChild(pPHome);
  layer.appendChild(panel);

  // ---------- 相册 ----------
  const gallery = h('div', 'wx-tv-gallery');
  const galTop = h('div', 'wx-tv-gal-top');
  const galCancel = h('div', 'wx-tv-gal-cancel', '取消');
  const galTitle = h('div', 'wx-tv-gal-title', '相册');
  const galSend = h('div', 'wx-tv-gal-send', '发送');
  galTop.appendChild(galCancel);
  galTop.appendChild(galTitle);
  galTop.appendChild(galSend);
  const galGrid = h('div', 'wx-tv-gal-grid');
  const galHome = h('div', 'wx-tv-home wx-tv-gal-home');
  galHome.appendChild(h('i'));
  gallery.appendChild(galTop);
  gallery.appendChild(galGrid);
  gallery.appendChild(galHome);
  layer.appendChild(gallery);

  // ---------- 大图查看 ----------
  const viewer = h('div', 'wx-tv-viewer');
  const viewTop = h('div', 'wx-tv-view-top');
  const viewBack = h('div', 'wx-tv-view-back');
  viewBack.appendChild(h('span', 'wx-tv-view-arrow', '‹'));
  viewBack.appendChild(h('span', 'wx-tv-view-backtxt', '返回'));
  const viewMore = h('div', 'wx-tv-view-more', '···');
  viewTop.appendChild(viewBack);
  viewTop.appendChild(viewMore);
  const viewBody = h('div', 'wx-tv-view-body');
  const viewImg = h('img', 'wx-tv-view-img');
  viewBody.appendChild(viewImg);
  const viewHome = h('div', 'wx-tv-home wx-tv-view-home');
  viewHome.appendChild(h('i'));
  viewer.appendChild(viewTop);
  viewer.appendChild(viewBody);
  viewer.appendChild(viewHome);
  layer.appendChild(viewer);

  ctx.els = {
    layer: layer,
    bar: bar,
    kb: kb,
    kbInner: kbInner,
    body: ctx.phone.querySelector('.phone-body'),
    inputBox: inputBox,
    inputInner: inputInner,
    txt: txt,
    caret: caret,
    send: send,
    more: more,
    ret: keyMap.return,
    pinyin: py,
    cands: cands,
    popup: popup,
    keyMap: keyMap,
    panel: panel,
    albumItem: albumItem,
    gallery: gallery,
    galGrid: galGrid,
    galSend: galSend,
    viewer: viewer,
    viewImg: viewImg,
    viewBack: viewBack
  };
}

/* =====================================================================
 * 面板 UI
 * ===================================================================== */
function byId(id) {
  return document.getElementById(id);
}

function getOptions() {
  const m = byId('wxTvMode');
  const sp = byId('wxTvSpeed');
  const iz = byId('wxTvImgZoom');
  const sf = byId('wxTvSfx');
  let sfx = SFX_DEFAULT;
  if (sf) {
    const v = sf.value;
    sfx = v === '0' ? '' : (SFX_BANK[v] ? v : SFX_DEFAULT);
  }
  return {
    mode: m ? m.value : 'word',
    speed: sp ? parseFloat(sp.value) || 1 : 1,
    imgZoom: iz ? iz.value !== '0' : true,
    sfx: sfx
  };
}

function setStatus(text) {
  const el = byId('wxTvStatus');
  if (el) el.textContent = text;
}

function setProgress(frac, text) {
  const bar = byId('wxTvBar');
  if (bar) bar.style.width = Math.max(0, Math.min(1, frac)) * 100 + '%';
  if (text != null) setStatus(text);
}

function setButtons() {
  const busy = !!ctx.busy;
  const p = byId('wxTvPreview'), e = byId('wxTvExport'), s = byId('wxTvStop');
  if (p) p.disabled = busy;
  if (e) e.disabled = busy;
  if (s) s.disabled = !busy;
}

function bindPanel() {
  const p = byId('wxTvPreview'), e = byId('wxTvExport'), s = byId('wxTvStop');
  if (!p || !e || !s) return;
  p.addEventListener('click', runPreview);
  e.addEventListener('click', runExport);
  s.addEventListener('click', () => {
    ctx.aborted = true;
    ctx.stopPreview = true;
    setStatus('正在停止…');
  });
  setButtons();
}

/* =====================================================================
 * 预览
 * ===================================================================== */
async function finishRun() {
  cancelAnimationFrame(ctx.raf);
  ctx.busy = null;
  ctx.last.visible = null;
  if (ctx.vm && ctx.original) {
    ctx.vm.dialogs = ctx.original;
    ctx.original = null;
    await new Promise((r) => ctx.vm.$nextTick(r));
  }
  ctx.last.input = undefined;
  await applyState(idleState());
  setButtons();
  setProgress(0, '就绪');
}

async function runPreview() {
  if (ctx.busy) return;
  const opts = getOptions();
  const tl = buildTimeline(ctx.vm.dialogs, opts);
  ctx.timeline = tl;
  ctx.original = ctx.vm.dialogs.slice();
  ctx.busy = 'preview';
  ctx.stopPreview = false;
  ctx.aborted = false;
  ctx.last.visible = null;
  setButtons();
  // 打字音效：按时间轴里的按键事件逐个播放
  ctx.sfxPlayed = 0;
  const keys = tl.keys || [];
  let ki = 0;
  const sfx = opts.sfx ? getAudioCtx(opts.sfx) : null;
  setStatus('预览中… 共 ' + (tl.total / 1000).toFixed(1) + ' 秒');
  const start = performance.now();
  const loop = async () => {
    if (ctx.stopPreview || ctx.busy !== 'preview') {
      await finishRun();
      return;
    }
    const t = performance.now() - start;
    if (sfx) {
      while (ki < keys.length && keys[ki].t0 <= t) {
        playKeySound(keys[ki], ki, opts.sfx);
        ki++;
      }
    }
    if (t >= tl.total) {
      await finishRun();
      return;
    }
    await applyState(tl.stateAt(t));
    setProgress(t / tl.total, '预览中… ' + (t / 1000).toFixed(1) + 's / ' + (tl.total / 1000).toFixed(1) + 's');
    ctx.raf = requestAnimationFrame(loop);
  };
  ctx.raf = requestAnimationFrame(loop);
}

/* =====================================================================
 * 导出 MP4
 * ===================================================================== */
const CODECS = [
  { codec: 'avc1.42002A', mux: 'avc', label: 'H.264' },
  { codec: 'avc1.4D002A', mux: 'avc', label: 'H.264' },
  { codec: 'avc1.640032', mux: 'avc', label: 'H.264' },
  { codec: 'avc1.420032', mux: 'avc', label: 'H.264' },
  { codec: 'vp09.00.10.08', mux: 'vp9', label: 'VP9' }
];

const AUDIO_CODECS = [
  { codec: 'mp4a.40.2', mux: 'aac', label: 'AAC' },
  { codec: 'opus', mux: 'opus', label: 'Opus' }
];

async function pickAudioCodec() {
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') return null;
  for (let i = 0; i < AUDIO_CODECS.length; i++) {
    const c = AUDIO_CODECS[i];
    try {
      const s = await AudioEncoder.isConfigSupported({
        codec: c.codec,
        sampleRate: SFX_SR,
        numberOfChannels: 1,
        bitrate: 128000
      });
      if (s && s.supported) return c;
    } catch (e) { /* try next */ }
  }
  return null;
}

async function pickCodec(W, H, fps, bitrate) {
  if (typeof VideoEncoder === 'undefined') return null;
  for (let i = 0; i < CODECS.length; i++) {
    const c = CODECS[i];
    try {
      const s = await VideoEncoder.isConfigSupported({
        codec: c.codec,
        width: W,
        height: H,
        bitrate: bitrate,
        framerate: fps
      });
      if (s && s.supported) return c;
    } catch (e) { /* try next */ }
  }
  return null;
}

async function capturePhone() {
  const c = ctx.phone.cloneNode(true);
  c.removeAttribute('id');
  c.classList.add('iPhoneX');
  document.body.appendChild(c);
  const b = c.querySelector('.phone-body');
  if (b) b.scrollTop = ctx.els.body.scrollTop;
  // 空 src 的图片会让 html2canvas 反复加载失败，这里补一张透明图
  c.querySelectorAll('img').forEach((im) => {
    if (!im.getAttribute('src')) im.setAttribute('src', 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7');
  });
  try {
    return await html2canvas(c, {
      scale: 1,
      backgroundColor: '#ededed',
      logging: false,
      useCORS: true
    });
  } finally {
    if (c.parentNode) c.parentNode.removeChild(c);
  }
}

function showResult(blob, W, H, fps, label, frames) {
  const url = URL.createObjectURL(blob);
  const name = 'wxchat-typing-' + W + 'x' + H + '-' + fps + 'fps.mp4';
  const box = byId('wxTvResult');
  if (box) {
    box.innerHTML = '';
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.textContent = '下载视频（' + (blob.size / 1048576).toFixed(2) + ' MB · ' + label + ' · ' + frames + ' 帧）';
    box.appendChild(a);
    a.click();
  }
}

async function runExport() {
  if (ctx.busy) return;
  if (typeof VideoEncoder === 'undefined') {
    alert('当前浏览器不支持 WebCodecs 视频编码，请使用新版 Chrome / Edge 打开本页面。');
    return;
  }
  const fps = parseInt(byId('wxTvFps').value, 10) || 24;
  const wh = byId('wxTvRes').value.split('x').map(Number);
  const W = wh[0], H = wh[1];
  const bitrate = W >= 1000 ? 8000000 : 4500000;

  const codecInfo = await pickCodec(W, H, fps, bitrate);
  if (!codecInfo) {
    alert('没有可用的视频编码器（H.264 / VP9 均不可用）。请使用新版 Chrome / Edge 打开本页面。');
    return;
  }

  const opts = getOptions();
  const tl = buildTimeline(ctx.vm.dialogs, opts);
  ctx.timeline = tl;
  ctx.original = ctx.vm.dialogs.slice();
  ctx.busy = 'export';
  ctx.aborted = false;
  ctx.stopPreview = false;
  ctx.last.visible = null;
  setButtons();
  setProgress(0, '准备导出…');

  // 打字音效：开启且浏览器支持音频编码时，把按键声 PCM 编成 AAC / Opus 一起封装
  let audioInfo = opts.sfx ? await pickAudioCodec() : null;
  let encErr = null;
  let audioEncoder = null;
  if (audioInfo) {
    try {
      audioEncoder = new AudioEncoder({
        output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
        error: (e) => { encErr = encErr || e; }
      });
      audioEncoder.configure({
        codec: audioInfo.codec,
        sampleRate: SFX_SR,
        numberOfChannels: 1,
        bitrate: 128000
      });
    } catch (e) {
      console.error(e);
      audioEncoder = null;
      audioInfo = null;
    }
  }

  const total = Math.max(1, Math.ceil((tl.total / 1000) * fps));
  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: codecInfo.mux, width: W, height: H, frameRate: fps },
    audio: audioInfo
      ? { codec: audioInfo.mux, numberOfChannels: 1, sampleRate: SFX_SR }
      : undefined,
    fastStart: 'in-memory'
  });
  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => { encErr = encErr || e; }
  });
  const encCfg = {
    codec: codecInfo.codec,
    width: W,
    height: H,
    bitrate: bitrate,
    framerate: fps
  };
  if (codecInfo.mux === 'avc') encCfg.avc = { format: 'avc' };
  encoder.configure(encCfg);

  // 先把整段按键声按 1 秒一块送进音频编码器（时间戳为整秒，逐帧渲染期间并行编码）
  if (audioEncoder) {
    try {
      const pcm = renderSfxPcm(tl.keys || [], tl.total, opts.sfx);
      const CHUNK = SFX_SR;
      for (let off = 0; off < pcm.length; off += CHUNK) {
        const len = Math.min(CHUNK, pcm.length - off);
        const ad = new AudioData({
          format: 'f32-planar',
          sampleRate: SFX_SR,
          numberOfFrames: len,
          numberOfChannels: 1,
          timestamp: Math.round((off / SFX_SR) * 1e6),
          data: pcm.subarray(off, off + len)
        });
        audioEncoder.encode(ad);
        ad.close();
      }
    } catch (e) {
      console.error(e);
      encErr = encErr || e;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d', { alpha: false });

  let aborted = false;
  try {
    const t0 = performance.now();
    for (let i = 0; i < total; i++) {
      if (ctx.aborted || encErr) {
        aborted = true;
        break;
      }
      const t = Math.min(tl.total, (i * 1000) / fps);
      await applyState(tl.stateAt(t));
      const shot = await capturePhone();
      g.fillStyle = '#ededed';
      g.fillRect(0, 0, W, H);
      g.drawImage(shot, 0, 0, PHONE_W, PHONE_H, 0, 0, W, H);

      const vf = new VideoFrame(canvas, {
        timestamp: Math.round((i * 1e6) / fps),
        duration: Math.round(1e6 / fps)
      });
      encoder.encode(vf, { keyFrame: i % (fps * 2) === 0 });
      vf.close();

      // 编码队列反压
      let guard = 0;
      while (encoder.encodeQueueSize > 6 && guard++ < 200) {
        await new Promise((r) => setTimeout(r, 6));
      }

      if (i % 2 === 0 || i === total - 1) {
        const elapsed = (performance.now() - t0) / 1000;
        const per = elapsed / (i + 1);
        const remain = Math.max(0, per * (total - i - 1));
        setProgress((i + 1) / total, '渲染中 ' + (i + 1) + '/' + total + ' 帧 · 已用 ' + elapsed.toFixed(0) + 's · 预计剩余 ' + remain.toFixed(0) + 's');
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    if (!aborted) {
      await encoder.flush();
      if (audioEncoder) await audioEncoder.flush();
      if (encErr) throw encErr;
      muxer.finalize();
      const blob = new Blob([muxer.target.buffer], { type: 'video/mp4' });
      const label = codecInfo.label + (audioEncoder ? ' + ' + audioInfo.label + ' 音效' : '');
      showResult(blob, W, H, fps, label, total);
      setProgress(1, '导出完成：' + total + ' 帧 · ' + (blob.size / 1048576).toFixed(2) + ' MB · ' + label);
    }
  } catch (e) {
    console.error(e);
    alert('导出失败：' + ((e && e.message) || e));
    setStatus('导出失败');
  } finally {
    try { if (encoder.state !== 'closed') encoder.close(); } catch (e) { /* ignore */ }
    try { if (audioEncoder && audioEncoder.state !== 'closed') audioEncoder.close(); } catch (e) { /* ignore */ }
    if (!aborted) {
      ctx.last.visible = null;
      if (ctx.vm && ctx.original) {
        ctx.vm.dialogs = ctx.original;
        ctx.original = null;
        await new Promise((r) => ctx.vm.$nextTick(r));
      }
      ctx.last.input = undefined;
      ctx.busy = null;
      await applyState(idleState());
      setButtons();
    } else {
      await finishRun();
    }
  }
}

/* =====================================================================
 * 启动
 * ===================================================================== */
function boot() {
  const vmEl = byId('vueApp');
  const vm = vmEl && vmEl.__vue__;
  const phone = byId('phone');
  if (!vm || !phone || !byId('wx-tv-layer')) {
    setTimeout(boot, 120);
    return;
  }
  ctx.vm = vm;
  ctx.phone = phone;
  buildLayer();
  phone.classList.add('wx-tv-on');
  bindPanel();
  ctx.last = {};
  applyState(idleState());
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => setTimeout(boot, 80));
} else {
  setTimeout(boot, 80);
}

export { buildTimeline, applyState, runPreview, runExport, capturePhone as _capturePhone, SFX_BANK as _sfxBank, ctx as _ctx };
