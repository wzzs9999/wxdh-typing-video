// 把相册示例图 PNG 压缩为 JPEG（900px 宽，quality 0.82），减小仓库体积
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const dir = path.resolve('static/app/images/album');
const files = fs.readdirSync(dir).filter((f) => /\.png$/i.test(f));
if (!files.length) { console.log('no png to convert'); process.exit(0); }
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const page = await browser.newPage();
for (const f of files) {
  const dataUrl = 'data:image/png;base64,' + fs.readFileSync(path.join(dir, f)).toString('base64');
  const out = await page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const W = Math.min(900, img.naturalWidth);
    const H = Math.round((img.naturalHeight * W) / img.naturalWidth);
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    c.getContext('2d').drawImage(img, 0, 0, W, H);
    return { url: c.toDataURL('image/jpeg', 0.82), W, H };
  }, dataUrl);
  const jpg = path.join(dir, f.replace(/\.png$/i, '.jpg'));
  fs.writeFileSync(jpg, Buffer.from(out.url.split(',')[1], 'base64'));
  fs.unlinkSync(path.join(dir, f));
  console.log(f, '->', path.basename(jpg), out.W + 'x' + out.H, (fs.statSync(jpg).size / 1024).toFixed(0) + 'KB');
}
await browser.close();
