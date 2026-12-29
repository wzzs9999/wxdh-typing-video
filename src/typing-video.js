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
  last: {}
};

/* =====================================================================
 * 时间轴
 * ===================================================================== */
function buildTimeline(srcDialogs, opts) {
  const mode = opts && opts.mode === 'char' ? 'char' : 'word';
  const speed = opts && +opts.speed > 0 ? +opts.speed : 1;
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
  let t = dur(500, 200);
  let kb = 0;
  const push = (arr, tt, v) => arr.push({ t: tt, v });

  for (let i = 0; i < src.length; i++) {
    const d = src[i];
    const isMeText = d && d.type === 'text' && !!d.is_me;
    if (!isMeText) {
      // 对方消息 / 时间 / 语音 / 红包 / 转账 / 图片：直接出现
      t += dur(420, 180);
      push(viss, t, i + 1);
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

  function kbAt(tt) {
    let v = 0;
    for (let i = 0; i < kbSegs.length; i++) {
      const seg = kbSegs[i];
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
    const kbv = kbAt(tt);
    let pressed = null;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (tt >= k.t0 && tt < k.t1) {
        pressed = k.key;
        break;
      }
      if (k.t0 > tt) break;
    }
    let sendPressed = false;
    for (let i = 0; i < sends.length; i++) {
      if (tt >= sends[i].t0 && tt < sends[i].t1) {
        sendPressed = true;
        break;
      }
    }
    const ii = lastLE(inputs, tt);
    const ci = lastLE(comps, tt);
    const di = lastLE(candss, tt);
    const vi = lastLE(viss, tt);
    return {
      t: tt,
      kb: kbv,
      pressed: pressed,
      sendPressed: sendPressed,
      input: ii >= 0 ? inputs[ii].v : '',
      comp: ci >= 0 ? comps[ci].v : '',
      cands: di >= 0 ? candss[di].v : [],
      visible: vi >= 0 ? viss[vi].v : 0
    };
  }

  return { src: src, total: total, stateAt: stateAt };
}

function idleState() {
  return { t: 0, kb: 0, pressed: null, sendPressed: false, input: '', comp: '', cands: [], visible: null };
}

/* =====================================================================
 * 渲染：把状态写进 DOM
 * ===================================================================== */
async function applyState(st) {
  const els = ctx.els;
  const last = ctx.last;

  // ---- 键盘高度 / 聊天区底部
  const kbH = KB_CLOSED + (KB_OPEN - KB_CLOSED) * st.kb;
  els.kb.style.height = kbH.toFixed(2) + 'px';
  els.kb.classList.toggle('closed', st.kb < 0.005);
  els.body.style.bottom = (INPUT_H + kbH).toFixed(2) + 'px';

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

  els.body.scrollTop = els.body.scrollHeight;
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

  ctx.els = {
    layer: layer,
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
    keyMap: keyMap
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
  return {
    mode: m ? m.value : 'word',
    speed: sp ? parseFloat(sp.value) || 1 : 1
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
  const tl = buildTimeline(ctx.vm.dialogs, getOptions());
  ctx.timeline = tl;
  ctx.original = ctx.vm.dialogs.slice();
  ctx.busy = 'preview';
  ctx.stopPreview = false;
  ctx.aborted = false;
  ctx.last.visible = null;
  setButtons();
  setStatus('预览中… 共 ' + (tl.total / 1000).toFixed(1) + ' 秒');
  const start = performance.now();
  const loop = async () => {
    if (ctx.stopPreview || ctx.busy !== 'preview') {
      await finishRun();
      return;
    }
    const t = performance.now() - start;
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

  const tl = buildTimeline(ctx.vm.dialogs, getOptions());
  ctx.timeline = tl;
  ctx.original = ctx.vm.dialogs.slice();
  ctx.busy = 'export';
  ctx.aborted = false;
  ctx.stopPreview = false;
  ctx.last.visible = null;
  setButtons();
  setProgress(0, '准备导出…');

  const total = Math.max(1, Math.ceil((tl.total / 1000) * fps));
  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: codecInfo.mux, width: W, height: H, frameRate: fps },
    fastStart: 'in-memory'
  });
  let encErr = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => { encErr = e; }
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
      if (encErr) throw encErr;
      muxer.finalize();
      const blob = new Blob([muxer.target.buffer], { type: 'video/mp4' });
      showResult(blob, W, H, fps, codecInfo.label, total);
      setProgress(1, '导出完成：' + total + ' 帧 · ' + (blob.size / 1048576).toFixed(2) + ' MB · ' + codecInfo.label);
    }
  } catch (e) {
    console.error(e);
    alert('导出失败：' + ((e && e.message) || e));
    setStatus('导出失败');
  } finally {
    try { if (encoder.state !== 'closed') encoder.close(); } catch (e) { /* ignore */ }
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

export { buildTimeline, applyState, runPreview, runExport, ctx as _ctx };
