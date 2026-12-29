// 端到端自测：时间轴（文字 / 图片 / 相册 / 点击放大）/ 预览 / 停止 / 完整预览 / 导出 MP4
// 用法：先 `python -m http.server 8123`，再 `node tools/e2e.mjs`
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = process.env.BASE_URL || 'http://127.0.0.1:8123';
const outDemo = path.resolve('demo/demo.mp4');
const IMG_CAT = 'static/app/images/album/album-cat.jpg';
const IMG_COFFEE = 'static/app/images/album/album-coffee.jpg';

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const ctxb = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
const page = await ctxb.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
page.on('dialog', async (d) => { errs.push('dialog: ' + d.message()); await d.dismiss(); });

const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) process.exitCode = 1; };

await page.goto(BASE + '/index.html', { waitUntil: 'networkidle' });
await page.waitForTimeout(900);

const sample = [
  { id: 'd1', type: 'text', content: '在吗？', is_me: true, user_id: 'user-1' },
  { id: 'd2', type: 'text', content: '在的，怎么了', is_me: false, user_id: 'user-2' },
  { id: 'd3', type: 'text', content: '晚上一起吃饭吧', is_me: true, user_id: 'user-1' },
  { id: 'd4', type: 'text', content: '我请客', is_me: true, user_id: 'user-1' },
  { id: 'd5', type: 'text', content: '好呀', is_me: false, user_id: 'user-2' },
  { id: 'd6', type: 'image', image: IMG_CAT, is_me: false, user_id: 'user-2' },
  { id: 'd7', type: 'image', image: IMG_COFFEE, is_me: true, user_id: 'user-1' },
  { id: 'd8', type: 'text', content: '那七点见', is_me: true, user_id: 'user-1' }
];
await page.evaluate(async (sample) => {
  const vm = window.WxTypingVideo._ctx.vm;
  vm.dialogs = sample;
  await new Promise((r) => vm.$nextTick(r));
}, sample);
await page.click('a[href="#tabContent3"]');
await page.selectOption('#wxTvImgZoom', '1');

const snap = () => page.evaluate(() => {
  const c = window.WxTypingVideo._ctx;
  return {
    busy: c.busy,
    dialogs: c.vm.dialogs.map((d) => d.id),
    kbH: parseFloat(c.els.kb.style.height),
    galVis: c.els.gallery.style.visibility,
    viewVis: c.els.viewer.style.visibility,
    sfxPlayed: c.sfxPlayed,
    status: document.getElementById('wxTvStatus').textContent,
    stopDisabled: document.getElementById('wxTvStop').disabled
  };
});
const waitIdle = async (timeout) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const b = await page.evaluate(() => window.WxTypingVideo._ctx.busy);
    if (!b) return true;
    await page.waitForTimeout(400);
  }
  return false;
};

// 0) 时间轴检查（放大开 / 关两种选项）
const tlChk = await page.evaluate(() => {
  const T = window.WxTypingVideo;
  const dialogs = T._ctx.vm.dialogs;
  const scan = (opts) => {
    const tl = T.buildTimeline(dialogs, opts);
    const r = {
      total: tl.total, shows: 0, hides: 0, galOpens: 0, galCloses: 0, viewOpens: 0, viewCloses: 0,
      kbAfter: {}, kbAtImage: [], galSel: -1, galItems: tl.galItems.slice(), galIdxCoffee: tl.galItems.indexOf('static/app/images/album/album-coffee.jpg'),
      viewImgWhileOpen: '', endViewerImg: '?', maxViewer: 0, kbDuringGallery: 0, galClosedBeforeD7: false, maxGal: 0
    };
    let prevKb = 0, prevGal = 0, prevView = 0, lastVis = 0, sawGalOpen = false, sawViewOpen = false, viewClosed = false;
    for (let t = 0; t < tl.total; t += 10) {
      const s = tl.stateAt(t);
      if (s.kb >= 0.5 && prevKb < 0.5) r.shows++;
      if (s.kb < 0.5 && prevKb >= 0.5) r.hides++;
      prevKb = s.kb;
      if (s.gal >= 0.5 && prevGal < 0.5) { r.galOpens++; sawGalOpen = true; }
      if (s.gal < 0.5 && prevGal >= 0.5) r.galCloses++;
      if (sawGalOpen && s.gal < 0.5 && s.visible >= 7) r.galClosedBeforeD7 = true;
      prevGal = s.gal;
      if (s.gal > 0.99) r.kbDuringGallery = Math.max(r.kbDuringGallery, s.kb);
      r.maxGal = Math.max(r.maxGal, s.gal);
      if (s.galSel >= 0) r.galSel = s.galSel;
      if (s.viewer >= 0.5 && prevView < 0.5) { r.viewOpens++; sawViewOpen = true; }
      if (s.viewer < 0.5 && prevView >= 0.5) { r.viewCloses++; viewClosed = true; }
      prevView = s.viewer;
      r.maxViewer = Math.max(r.maxViewer, s.viewer);
      if (s.viewer > 0.99) r.viewImgWhileOpen = s.viewerImg;
      if (s.visible !== lastVis) {
        r.kbAfter[s.visible] = +tl.stateAt(Math.min(tl.total - 1, t + 600)).kb.toFixed(2);
        if (s.visible === 6 || s.visible === 7) r.kbAtImage.push(s.visible + ':' + tl.stateAt(Math.min(tl.total - 1, t + 600)).kb.toFixed(2));
        lastVis = s.visible;
      }
    }
    r.keys = tl.keys.length;
    r.spaces = tl.keys.filter((k) => k.key === 'space').length;
    r.endKb = tl.stateAt(tl.total - 1).kb;
    r.endViewerImg = tl.stateAt(tl.total - 1).viewerImg;
    r.endGal = tl.stateAt(tl.total - 1).gal;
    r.endViewer = tl.stateAt(tl.total - 1).viewer;
    return r;
  };
  return { on: scan({ mode: 'word', speed: 1, imgZoom: true }), off: scan({ mode: 'word', speed: 1, imgZoom: false }) };
});
const A = tlChk.on, B = tlChk.off;
console.log('   时间轴总时长(1×): ' + (A.total / 1000).toFixed(1) + 's；相册图数: ' + A.galItems.length);
ok(A.shows === 3 && A.hides === 3, '键盘弹起/收起次数 = 3/3 (shows=' + A.shows + ', hides=' + A.hides + ')');
ok(A.kbAfter[1] === 0, '我发完第 1 句、下一句是对方 → 键盘收起 (kb=' + A.kbAfter[1] + ')');
ok(A.kbAfter[3] === 1, '我发完第 3 句、下一句还是我 → 键盘保持 (kb=' + A.kbAfter[3] + ')');
ok(A.kbAfter[4] === 0, '我发完第 4 句、下一句是对方 → 键盘收起 (kb=' + A.kbAfter[4] + ')');
ok(A.kbAfter[6] === 0, '对方图片出现后键盘保持收起 (kb=' + A.kbAfter[6] + ')');
ok(A.kbAfter[7] === 0, '我发完图片后键盘保持收起 (kb=' + A.kbAfter[7] + ')');
ok(A.kbAfter[8] === 0, '最后一句发完 → 键盘收起 (kb=' + A.kbAfter[8] + ')');
ok(A.kbDuringGallery === 0, '相册打开期间键盘未弹起 (kb=' + A.kbDuringGallery + ')');
ok(A.keys > 20 && A.spaces > 0, '时间轴含按键事件（供音效使用）: ' + A.keys + ' 次按键，其中空格 ' + A.spaces + ' 次');
ok(A.endKb === 0 && A.endGal === 0 && A.endViewer === 0, '结束时键盘/相册/大图都已关闭');
ok(A.galOpens === 1 && A.galCloses === 1, '我发送图片 → 相册打开 1 次、关闭 1 次 (' + A.galOpens + '/' + A.galCloses + ')');
ok(A.galIdxCoffee >= 0 && A.galSel === A.galIdxCoffee, '相册中选中了要发送的图片 (选中格=' + A.galSel + ', 目标格=' + A.galIdxCoffee + ')');
ok(A.galClosedBeforeD7, '点击发送后相册关闭，图片气泡出现');
ok(A.viewOpens === 1 && A.viewCloses === 1, '对方图片（放大=是）→ 大图查看打开 1 次、关闭 1 次 (' + A.viewOpens + '/' + A.viewCloses + ')');
ok(A.viewImgWhileOpen === IMG_CAT, '大图查看显示的是对方发的那张图 (' + A.viewImgWhileOpen + ')');
ok(A.endViewerImg === '', '大图关闭后清空查看图片 (endViewerImg=' + JSON.stringify(A.endViewerImg) + ')');
ok(B.galOpens === 1 && B.galCloses === 1, '放大=否时相册流程不受影响 (opens=' + B.galOpens + ')');
ok(B.maxViewer === 0 && B.viewOpens === 0, '放大=否时对方图片不放大 (maxViewer=' + B.maxViewer + ')');
ok((await page.evaluate(() => document.getElementById('wxTvSfx').value)) === 'apple-mute', '默认音效为苹果·沉闷 (apple-mute)');
const sfxChk = await page.evaluate(() => {
  const bank = window.WxTypingVideo._sfxBank;
  const hiRatio = (a) => {
    let total = 0, hi = 0;
    for (let f = 20; f <= 9000; f += 50) {
      let re = 0, im = 0;
      for (let i = 0; i < a.length; i++) { const ang = (2 * Math.PI * f * i) / 48000; re += a[i] * Math.cos(ang); im += a[i] * Math.sin(ang); }
      const p = re * re + im * im; total += p; if (f >= 3000) hi += p;
    }
    return hi / total;
  };
  const styles = ['apple', 'apple-soft', 'apple-mute', 'apple-deep'];
  const out = { mech: hiRatio(bank.mech.letters[0]), variants: styles.map((k) => (bank[k] ? bank[k].letters.length + '/' + bank[k].spaces.length : 'missing')) };
  styles.forEach((k) => { out[k] = bank[k] ? hiRatio(bank[k].letters[0]) : 1; });
  return out;
});
ok(sfxChk.variants.join(',') === '8/3,8/3,8/3,8/3', '四档苹果音色均已生成 (字母/空格变体 ' + sfxChk.variants.join(' ') + ')');
ok(sfxChk.apple < sfxChk.mech * 0.5 && sfxChk['apple-mute'] < sfxChk['apple-soft'] && sfxChk['apple-soft'] < sfxChk.apple, '苹果风格按键声高频占比明显低于机械键盘，且档位越闷高频越低 (apple=' + (sfxChk.apple * 100).toFixed(1) + '%, soft=' + (sfxChk['apple-soft'] * 100).toFixed(1) + '%, mute=' + (sfxChk['apple-mute'] * 100).toFixed(1) + '%, mech=' + (sfxChk.mech * 100).toFixed(1) + '%)');

// 1) 预览 → 中途停止
await page.click('#wxTvPreview');
await page.waitForTimeout(1300);
let s = await snap();
ok(s.busy === 'preview', '预览运行中');
ok(s.kbH > 700, '键盘已弹起 (kbH=' + s.kbH + ')');
ok(s.sfxPlayed > 0, '预览时按键音效已触发 (sfxPlayed=' + s.sfxPlayed + ')');
await page.click('#wxTvStop');
await page.waitForTimeout(800);
s = await snap();
ok(s.busy === null, '停止后空闲');
ok(s.dialogs.join(',') === 'd1,d2,d3,d4,d5,d6,d7,d8', '停止后对话列表已还原: ' + s.dialogs.join(','));
ok(s.kbH === 102, '停止后键盘收起 (kbH=' + s.kbH + ')');
ok(s.galVis === 'hidden' && s.viewVis === 'hidden', '停止后相册/大图都隐藏');
ok(s.stopDisabled === true, '停止按钮已禁用');

// 2) 预览到结束（实时等待）
await page.click('#wxTvPreview');
const pvDone = await waitIdle(A.total + 12000);
s = await snap();
ok(pvDone && s.busy === null, '完整预览结束（约 ' + (A.total / 1000).toFixed(0) + 's）');
ok(s.dialogs.join(',') === 'd1,d2,d3,d4,d5,d6,d7,d8', '预览结束后对话列表已还原');
ok(s.kbH === 102 && s.galVis === 'hidden' && s.viewVis === 'hidden', '预览结束后界面已复位');

// 3) 导出 MP4
await page.selectOption('#wxTvFps', '24');
await page.selectOption('#wxTvRes', '750x1624');
const t0 = Date.now();
const dlPromise = page.waitForEvent('download', { timeout: 420000 });
await page.click('#wxTvExport');
const dl = await dlPromise;
const ms = Date.now() - t0;
fs.mkdirSync(path.dirname(outDemo), { recursive: true });
await dl.saveAs(outDemo);
s = await snap();
ok(fs.statSync(outDemo).size > 20000, 'MP4 已生成: ' + dl.suggestedFilename() + ' ' + fs.statSync(outDemo).size + ' bytes, 用时 ' + (ms / 1000).toFixed(1) + 's');
ok(s.busy === null, '导出后空闲');
ok(s.dialogs.join(',') === 'd1,d2,d3,d4,d5,d6,d7,d8', '导出后对话列表已还原');
ok(/导出完成/.test(s.status), '状态: ' + s.status);
// 4) 校验导出的 MP4 可播放、时长与分辨率与时间轴一致
const b64 = fs.readFileSync(outDemo).toString('base64');
const meta = await page.evaluate(async (b64) => {
  const v = document.createElement('video');
  v.muted = true;
  v.preload = 'metadata';
  v.src = 'data:video/mp4;base64,' + b64;
  await new Promise((res) => { v.onloadedmetadata = res; v.onerror = res; setTimeout(res, 6000); });
  return { dur: v.duration, w: v.videoWidth, h: v.videoHeight, err: v.error ? v.error.message : '' };
}, b64);
ok(meta.w === 750 && meta.h === 1624, 'MP4 分辨率 750x1624 (' + meta.w + 'x' + meta.h + ')');
ok(Math.abs(meta.dur - A.total / 1000) < 0.35, 'MP4 时长与时间轴一致: ' + meta.dur.toFixed(2) + 's / ' + (A.total / 1000).toFixed(2) + 's' + (meta.err ? ' err=' + meta.err : ''));
const mp4txt = fs.readFileSync(outDemo).toString('latin1');
ok(mp4txt.includes('soun') && (mp4txt.includes('mp4a') || mp4txt.includes('Opus')), 'MP4 含音频轨 (soun=' + mp4txt.includes('soun') + ', mp4a=' + mp4txt.includes('mp4a') + ')');
ok(/音效/.test(s.status), '导出状态包含音轨信息: ' + s.status);
const audio = await page.evaluate(async (b64) => {
  try {
    const ac = new AudioContext();
    const ab = await (await fetch('data:video/mp4;base64,' + b64)).arrayBuffer();
    const ad = await ac.decodeAudioData(ab);
    const ch = ad.getChannelData(0);
    let peak = 0, loud = 0;
    for (let i = 0; i < ch.length; i++) { const a = Math.abs(ch[i]); if (a > peak) peak = a; if (a > 0.05) loud++; }
    await ac.close();
    return { dur: ad.duration, sr: ad.sampleRate, ch: ad.numberOfChannels, peak: peak, loud: loud };
  } catch (e) { return { err: String((e && e.message) || e) }; }
}, b64);
ok(!audio.err && Math.abs(audio.dur - A.total / 1000) < 0.3, '音轨可解码且时长与视频一致: ' + (audio.err || audio.dur.toFixed(2) + 's / ' + (A.total / 1000).toFixed(2) + 's'));
ok(audio.peak > 0.1 && audio.loud > 1000, '音轨含按键声 (peak=' + (audio.peak || 0).toFixed(2) + ', 有声采样=' + audio.loud + ')');

// 5) 关闭音效 → 导出应无音轨（用 1 条短消息快速验证）
await page.evaluate(async () => {
  const vm = window.WxTypingVideo._ctx.vm;
  vm.dialogs = [{ id: 's1', type: 'text', content: '在吗', is_me: true, user_id: 'user-1' }];
  await new Promise((r) => vm.$nextTick(r));
});
await page.selectOption('#wxTvSfx', '0');
await page.selectOption('#wxTvFps', '15');
const dl2P = page.waitForEvent('download', { timeout: 180000 });
await page.click('#wxTvExport');
const dl2 = await dl2P;
const outOff = path.resolve('shots/sfx-off.mp4');
fs.mkdirSync(path.dirname(outOff), { recursive: true });
await dl2.saveAs(outOff);
const offTxt = fs.readFileSync(outOff).toString('latin1');
ok(!offTxt.includes('soun') && fs.statSync(outOff).size > 5000, '关闭音效后导出无音轨 (' + fs.statSync(outOff).size + ' bytes)');
await page.selectOption('#wxTvSfx', 'apple-mute');
s = await snap();
ok(s.busy === null && s.dialogs.join(',') === 's1', '第二次导出后状态正常');
ok(errs.length === 0, '无页面错误' + (errs.length ? ' -> ' + errs.join(' | ') : ''));
await browser.close();
