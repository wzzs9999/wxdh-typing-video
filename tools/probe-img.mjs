// 图片流程探针：设置含图片的对话，扫描时间轴关键状态并截图（shots/）
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = process.env.BASE_URL || 'http://127.0.0.1:8123';
const outDir = path.resolve('shots');
fs.mkdirSync(outDir, { recursive: true });

const sample = [
  { id: 'd1', type: 'text', content: '在吗？', is_me: true, user_id: 'user-1' },
  { id: 'd2', type: 'image', image: 'static/app/images/album/album-cat.jpg', is_me: false, user_id: 'user-2' },
  { id: 'd3', type: 'image', image: 'static/app/images/album/album-coffee.jpg', is_me: true, user_id: 'user-1' },
  { id: 'd4', type: 'text', content: '晚上一起吃饭吧', is_me: true, user_id: 'user-1' }
];

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const ctxb = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
const page = await ctxb.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
await page.goto(BASE + '/index.html', { waitUntil: 'networkidle' });
await page.waitForTimeout(1000);
await page.evaluate(async (sample) => {
  const vm = window.WxTypingVideo._ctx.vm;
  vm.dialogs = sample;
  await new Promise((r) => vm.$nextTick(r));
}, sample);
await page.click('a[href="#tabContent3"]');
await page.waitForTimeout(300);

const info = await page.evaluate(() => {
  const T = window.WxTypingVideo;
  const tl = T.buildTimeline(window.WxTypingVideo._ctx.vm.dialogs, { mode: 'word', speed: 1, imgZoom: true });
  const marks = {};
  let seenViewer = false;
  const pick = (t, name) => { if (!(name in marks)) marks[name] = t; };
  for (let t = 0; t < tl.total; t += 10) {
    const s = tl.stateAt(t);
    if (s.panel > 0.95 && !('panelOpen' in marks)) pick(t, 'panelOpen');
    if (s.plusPressed === 'album') pick(t, 'albumPressed');
    if (s.gal > 0.99 && s.galSel < 0) pick(t, 'galOpen');
    if (s.galPressed) pick(t, 'galTap');
    if (s.gal > 0.99 && s.galSel >= 0 && !s.galPressed && !s.galSendPressed) pick(t, 'galSelected');
    if (s.galSendPressed) pick(t, 'galSend');
    if (s.gal > 0.2 && s.gal < 0.8 && s.galSel < 0) pick(t, 'galClosing');
    if (s.imgTap >= 0) pick(t, 'imgTap');
    if (s.viewer > 0.99) { seenViewer = true; pick(t, 'viewer'); }
    if (s.viewBackPressed) pick(t, 'viewBack');
    if (seenViewer && s.viewer > 0.2 && s.viewer < 0.8) pick(t, 'viewerClosing');
    if (s.visible >= 3 && s.kb > 0.99) pick(t, 'kbAfterImage');
  }
  window.__tl = tl;
  return { total: tl.total, marks, galItems: tl.galItems };
});
console.log('total', info.total, 'items', info.galItems.length);
console.log('marks', JSON.stringify(info.marks, null, 1));

const shoot = async (name, t) => {
  if (t == null) { console.log('skip', name); return; }
  await page.evaluate(async (t) => {
    const T = window.WxTypingVideo;
    T._ctx.timeline = window.__tl;
    T._ctx.original = T._ctx.vm.dialogs.slice();
    await T.applyState(window.__tl.stateAt(t));
    await new Promise((r) => setTimeout(r, 120));
  }, t);
  await page.waitForTimeout(150);
  const el = await page.$('#phone');
  const buf = await el.screenshot({ type: 'jpeg', quality: 80 });
  fs.writeFileSync(path.join(outDir, name + '.jpg'), buf);
  console.log('shot', name, 't=' + t);
};

await shoot('01-panel', info.marks.panelOpen);
await shoot('02-album-pressed', info.marks.albumPressed);
await shoot('03-gallery', info.marks.galOpen);
await shoot('04-gallery-tap', info.marks.galTap);
await shoot('05-gallery-selected', info.marks.galSelected);
await shoot('06-gallery-send', info.marks.galSend);
await shoot('07-gallery-closing', info.marks.galClosing);
await shoot('08-img-tap', info.marks.imgTap);
await shoot('09-viewer', info.marks.viewer);
await shoot('10-viewer-back', info.marks.viewBack);
await shoot('11-viewer-closing', info.marks.viewerClosing);
await shoot('12-kb-after-image', info.marks.kbAfterImage);
console.log('errs', errs.join(' | ') || 'none');
await browser.close();
