// 端到端自测：预览 / 停止 / 完整预览 / 导出 MP4
// 用法：先 `python -m http.server 8123`，再 `node tools/e2e.mjs`
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = process.env.BASE_URL || 'http://127.0.0.1:8123';
const outDemo = path.resolve('demo/demo.mp4');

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
  { id: 'd6', type: 'text', content: '那七点见', is_me: true, user_id: 'user-1' }
];
await page.evaluate(async (sample) => {
  const vm = window.WxTypingVideo._ctx.vm;
  vm.dialogs = sample;
  await new Promise((r) => vm.$nextTick(r));
}, sample);
await page.click('a[href="#tabContent3"]');

const snap = () => page.evaluate(() => {
  const c = window.WxTypingVideo._ctx;
  return {
    busy: c.busy,
    dialogs: c.vm.dialogs.map((d) => d.id),
    kbH: parseFloat(c.els.kb.style.height),
    status: document.getElementById('wxTvStatus').textContent,
    stopDisabled: document.getElementById('wxTvStop').disabled
  };
});

// 0) 时间轴检查：你一句我一句时收起键盘；你连续发时保持键盘
const tlChk = await page.evaluate(() => {
  const T = window.WxTypingVideo;
  const tl = T.buildTimeline(window.WxTypingVideo._ctx.vm.dialogs);
  let shows = 0, hides = 0, prev = 0, lastVis = 0;
  const kbAfter = {};
  for (let t = 0; t < tl.total; t += 10) {
    const s = tl.stateAt(t);
    if (s.kb >= 0.5 && prev < 0.5) shows++;
    if (s.kb < 0.5 && prev >= 0.5) hides++;
    prev = s.kb;
    if (s.visible !== lastVis) {
      // 气泡出现 600ms 后的键盘状态（0=已收起，1=保持弹起）
      kbAfter[s.visible] = +tl.stateAt(Math.min(tl.total - 1, t + 600)).kb.toFixed(2);
      lastVis = s.visible;
    }
  }
  return { shows, hides, kbAfter, endKb: tl.stateAt(tl.total - 1).kb, total: tl.total };
});
ok(tlChk.shows === 3 && tlChk.hides === 3, '键盘弹起/收起次数 = 3/3 (shows=' + tlChk.shows + ', hides=' + tlChk.hides + ')');
ok(tlChk.kbAfter[1] === 0, '我发完第 1 句、下一句是对方 → 键盘收起 (kb=' + tlChk.kbAfter[1] + ')');
ok(tlChk.kbAfter[3] === 1, '我发完第 3 句、下一句还是我 → 键盘保持 (kb=' + tlChk.kbAfter[3] + ')');
ok(tlChk.kbAfter[4] === 0, '我发完第 4 句、下一句是对方 → 键盘收起 (kb=' + tlChk.kbAfter[4] + ')');
ok(tlChk.kbAfter[6] === 0, '最后一句发完 → 键盘收起 (kb=' + tlChk.kbAfter[6] + ')');
ok(tlChk.endKb === 0, '结束时键盘收起 (endKb=' + tlChk.endKb + ')');

// 1) 预览 → 中途停止
await page.click('#wxTvPreview');
await page.waitForTimeout(1300);
let s = await snap();
ok(s.busy === 'preview', '预览运行中');
ok(s.kbH > 700, '键盘已弹起 (kbH=' + s.kbH + ')');
await page.click('#wxTvStop');
await page.waitForTimeout(700);
s = await snap();
ok(s.busy === null, '停止后空闲');
ok(s.dialogs.join(',') === 'd1,d2,d3,d4,d5,d6', '停止后对话列表已还原: ' + s.dialogs.join(','));
ok(s.kbH === 102, '停止后键盘收起 (kbH=' + s.kbH + ')');
ok(s.stopDisabled === true, '停止按钮已禁用');

// 2) 预览到结束
await page.click('#wxTvPreview');
await page.waitForTimeout(24000);
s = await snap();
ok(s.busy === null, '完整预览结束');
ok(s.dialogs.join(',') === 'd1,d2,d3,d4,d5,d6', '预览结束后对话列表已还原');

// 3) 导出 MP4
await page.selectOption('#wxTvFps', '24');
await page.selectOption('#wxTvRes', '750x1624');
const t0 = Date.now();
const dlPromise = page.waitForEvent('download', { timeout: 300000 });
await page.click('#wxTvExport');
const dl = await dlPromise;
const ms = Date.now() - t0;
fs.mkdirSync(path.dirname(outDemo), { recursive: true });
await dl.saveAs(outDemo);
s = await snap();
ok(fs.statSync(outDemo).size > 20000, 'MP4 已生成: ' + dl.suggestedFilename() + ' ' + fs.statSync(outDemo).size + ' bytes, 用时 ' + (ms / 1000).toFixed(1) + 's');
ok(s.busy === null, '导出后空闲');
ok(s.dialogs.join(',') === 'd1,d2,d3,d4,d5,d6', '导出后对话列表已还原');
ok(/导出完成/.test(s.status), '状态: ' + s.status);
ok(errs.length === 0, '无页面错误' + (errs.length ? ' -> ' + errs.join(' | ') : ''));
await browser.close();
