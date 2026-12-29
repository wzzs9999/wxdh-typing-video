// Build script: 1) generate pinyin -> candidate chars map from pinyin-pro dict
//               2) bundle src/typing-video.js into static/app/js/typing-video.bundle.js
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { pinyin } from 'pinyin-pro';

const root = path.dirname(fileURLToPath(import.meta.url));

// ---------- 1. candidate data ----------
const TONE = {
  'ā': 'a', 'á': 'a', 'ǎ': 'a', 'à': 'a', 'ē': 'e', 'é': 'e', 'ě': 'e', 'è': 'e',
  'ī': 'i', 'í': 'i', 'ǐ': 'i', 'ì': 'i', 'ō': 'o', 'ó': 'o', 'ǒ': 'o', 'ò': 'o',
  'ū': 'u', 'ú': 'u', 'ǔ': 'u', 'ù': 'u', 'ǖ': 'v', 'ǘ': 'v', 'ǚ': 'v', 'ǜ': 'v',
  'ü': 'v', 'ń': 'n', 'ň': 'n', 'ǹ': 'n', 'ḿ': 'm'
};
const strip = (s) => Array.from(s).map((c) => TONE[c] || c).join('');

const dict1Path = path.join(root, 'node_modules/pinyin-pro/dist/esm/data/dict1.mjs');
const { default: DICT1 } = await import('file://' + dict1Path.replace(/\\/g, '/'));
const numberDict = DICT1.NumberDICT || [];

// 用 pinyin-pro 的常用词词典统计字频，让候选词优先出现常用字
const freq = {};
for (const f of ['dict2', 'dict3', 'dict4']) {
  const p = path.join(root, `node_modules/pinyin-pro/dist/esm/data/${f}.mjs`);
  const { default: D } = await import('file://' + p.replace(/\\/g, '/'));
  for (const w of Object.keys(D)) {
    for (const ch of w) freq[ch] = (freq[ch] || 0) + 1;
  }
}

const CAP = 10;
const buckets = {};
for (let code = 0; code < numberDict.length; code++) {
  const py = numberDict[code];
  if (!py) continue;
  const ch = String.fromCharCode(code);
  if (!freq[ch]) continue; // 只保留在常用词中出现过的字，避免候选里出现生僻字
  const first = py.split(' ')[0];
  const syl = strip(first).toLowerCase();
  if (!/^[a-z]{1,6}$/.test(syl)) continue;
  (buckets[syl] || (buckets[syl] = [])).push(ch);
}
const compact = {};
for (const k of Object.keys(buckets).sort()) {
  const list = buckets[k].slice().sort((a, b) => (freq[b] || 0) - (freq[a] || 0) || a.charCodeAt(0) - b.charCodeAt(0));
  compact[k] = list.slice(0, CAP).join('');
}
fs.writeFileSync(path.join(root, 'src/cand-data.json'), JSON.stringify(compact));
console.log('cand-data syllables:', Object.keys(compact).length, 'bytes:', fs.statSync(path.join(root, 'src/cand-data.json')).size);

// ---------- 1b. word candidates (连拼模式) ----------
// 来源：jieba 词频词典（.cache/jieba-dict.txt，取高频 2~4 字词），转成无调拼音 -> 候选词
const wordDataPath = path.join(root, 'src/word-data.json');
const jiebaPath = path.join(root, '.cache/jieba-dict.txt');
if (fs.existsSync(jiebaPath)) {
  const CJK_WORD = /^[\u4e00-\u9fff]{2,4}$/;
  const list = [];
  for (const line of fs.readFileSync(jiebaPath, 'utf8').split('\n')) {
    const parts = line.split(' ');
    if (parts.length < 2) continue;
    const w = parts[0];
    const f = parseInt(parts[1], 10) || 0;
    if (!CJK_WORD.test(w) || f < 30) continue;
    list.push([w, f]);
  }
  list.sort((a, b) => b[1] - a[1]);
  const map = {};
  let n = 0;
  for (const [w] of list) {
    if (n >= 30000) break;
    let arr;
    try {
      arr = pinyin(w, { toneType: 'none', type: 'array' });
    } catch (e) {
      continue;
    }
    const py = arr.join('').replace(/ü/g, 'v').toLowerCase();
    if (!/^[a-z]{2,12}$/.test(py)) continue;
    const b = map[py] || (map[py] = []);
    if (b.length < 4 && !b.includes(w)) {
      b.push(w);
      n++;
    }
  }
  fs.writeFileSync(wordDataPath, JSON.stringify(map));
  console.log('word-data keys:', Object.keys(map).length, 'words:', n, 'bytes:', fs.statSync(wordDataPath).size);
} else if (!fs.existsSync(wordDataPath)) {
  fs.writeFileSync(wordDataPath, '{}');
  console.warn('word-data.json 缺失且未找到 .cache/jieba-dict.txt，连拼候选词将只有目标词本身');
}

// ---------- 2. bundle ----------
const out = path.join(root, 'static/app/js/typing-video.bundle.js');
const res = await esbuild.build({
  entryPoints: [path.join(root, 'src/typing-video.js')],
  bundle: true,
  format: 'iife',
  globalName: 'WxTypingVideo',
  outfile: out,
  minify: true,
  target: ['chrome100', 'edge100'],
  loader: { '.json': 'json' },
  legalComments: 'none',
  logLevel: 'info'
});
console.log('bundle bytes:', fs.statSync(out).size);
