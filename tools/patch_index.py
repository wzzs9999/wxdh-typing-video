# -*- coding: utf-8 -*-
"""Patch index.html of wxdh: add typing-video css/js, panel tab, and phone overlay layer."""
import io, re, sys

path = 'index.html'
s = io.open(path, encoding='utf-8').read()
orig = s

def find_div_end(html, start_idx):
    """start_idx points at '<div' of the opening tag; return index right after its matching '</div>'."""
    i = start_idx
    depth = 0
    tag_re = re.compile(r'<(/?)div\b[^>]*?(/?)>', re.I)
    for m in tag_re.finditer(html, start_idx):
        closing, selfclose = m.group(1), m.group(2)
        if selfclose:
            continue
        if closing:
            depth -= 1
            if depth == 0:
                return m.end()
        else:
            depth += 1
    raise RuntimeError('no matching div')

# 1) head: css + localforage
if 'typing-video.css' not in s:
    s = s.replace('\t<link rel="stylesheet" href="static/app/css/wallet.css">',
                  '\t<link rel="stylesheet" href="static/app/css/wallet.css">\n\t<link rel="stylesheet" href="static/app/css/typing-video.css">', 1)
if 'localforage.min.js' not in s:
    s = s.replace('\t<script type="text/javascript" src="static/app/js/common.bundle.js"></script>',
                  '\t<script type="text/javascript" src="static/app/js/localforage.min.js"></script>\n\t<script type="text/javascript" src="static/app/js/common.bundle.js"></script>', 1)

# 2) tab li
if 'tabContent3' not in s:
    s = s.replace('<li><a data-tab href="#tabContent2">对话设置</a></li>',
                  '<li><a data-tab href="#tabContent2">对话设置</a></li>\n\t\t\t\t\t\t<li><a data-tab href="#tabContent3">打字动画</a></li>', 1)

# 3) tab pane after tabContent2 pane
if 'id="tabContent3"' not in s:
    m = re.search(r'<div class="tab-pane" id="tabContent2">', s)
    end = find_div_end(s, m.start())
    pane = u'''
						<div class="tab-pane" id="tabContent3">
							<div class="wx-tv-panel">
								<div class="wx-tv-title">输入法打字动画 / 视频导出</div>
								<p class="wx-tv-tip">按“对话设置”里的对话顺序自动演示：轮到你输入时弹出键盘 → 拼音逐键拼写（默认<b>连拼</b>：整词拼音连打、一次空格上屏一个词，也可切「逐字」）→ 点击发送 → 气泡出现；下一句仍是你的文字则键盘不收起直接继续打，下一句是对方则收起键盘。<br>图片消息：<b>你发的图片</b>会演示 点“+” → 功能面板 → 相册 → 点选图片 → 发送 → 图片气泡出现；<b>对方发的图片</b>出现后可按下方选项模拟点击放大查看再返回。按键拼写完全由消息文字自动生成。</p>
								<div class="wx-tv-row">
									<span class="wx-tv-label">拼写方式：</span>
									<select id="wxTvMode" class="form-control wx-tv-sel">
										<option value="word" selected>连拼（整词连打，一次空格上屏一个词）</option>
										<option value="char">逐字（每个字按一次空格）</option>
									</select>
								</div>
								<div class="wx-tv-row">
									<span class="wx-tv-label">打字速度：</span>
									<select id="wxTvSpeed" class="form-control wx-tv-sel">
										<option value="0.75">慢 0.75×</option>
										<option value="1" selected>正常 1×</option>
										<option value="1.5">快 1.5×</option>
										<option value="2">很快 2×</option>
										<option value="2.5">极快 2.5×</option>
									</select>
								</div>
								<div class="wx-tv-row">
									<span class="wx-tv-label">打字音效：</span>
									<select id="wxTvSfx" class="form-control wx-tv-sel">
										<option value="apple">苹果·标准（最接近 iOS 原生按键声）</option>
										<option value="apple-soft" selected>苹果·柔和（默认，比原生略闷）</option>
										<option value="apple-mute">苹果·沉闷（更闷、更低）</option>
										<option value="apple-deep">苹果·低沉（最闷）</option>
										<option value="mech">机械键盘（清脆“哒”声）</option>
										<option value="0">关（静音，导出无音轨）</option>
									</select>
								</div>
								<div class="wx-tv-row">
									<span class="wx-tv-label">对方图片点击放大：</span>
									<select id="wxTvImgZoom" class="form-control wx-tv-sel">
										<option value="1" selected>是（气泡出现后点击查看大图，再点返回）</option>
										<option value="0">否（对方图片直接显示，不放大）</option>
									</select>
								</div>
								<div class="wx-tv-row">
									<span class="wx-tv-label">帧率：</span>
									<select id="wxTvFps" class="form-control wx-tv-sel">
										<option value="15">15 fps（最快）</option>
										<option value="24">24 fps</option>
										<option value="30" selected>30 fps（流畅）</option>
									</select>
									<span class="wx-tv-label" style="margin-left:18px">分辨率：</span>
									<select id="wxTvRes" class="form-control wx-tv-sel">
										<option value="750x1624" selected>750 × 1624（推荐）</option>
										<option value="1124x2436">1124 × 2436（高清）</option>
									</select>
								</div>
								<div class="wx-tv-row wx-tv-actions">
									<button id="wxTvPreview" class="btn btn-primary" type="button">预览动画</button>
									<button id="wxTvExport" class="btn btn-success" type="button">导出 MP4</button>
									<button id="wxTvStop" class="btn btn-default" type="button" disabled>停止</button>
								</div>
								<div class="wx-tv-progress"><div id="wxTvBar" class="wx-tv-progress-bar"></div></div>
								<div id="wxTvStatus" class="wx-tv-status">就绪</div>
								<div id="wxTvResult" class="wx-tv-result"></div>
								<p class="wx-tv-note">说明：导出为逐帧渲染（html2canvas + WebCodecs），请使用新版 Chrome / Edge 打开；帧率越高、分辨率越大，导出越慢。</p>
							</div>
						</div>'''
    s = s[:end] + pane + s[end:]

# 4) overlay layer inside #phone (before its closing </div>)
if 'wx-tv-layer' not in s:
    m = re.search(r'<div id="phone" class="phone">', s)
    end = find_div_end(s, m.start())
    close_start = s.rfind('</div>', m.start(), end)
    layer = '\n\t\t\t\t\t\t\t<div id="wx-tv-layer" class="wx-tv-layer"></div>\n\t\t\t\t\t\t'
    s = s[:close_start] + layer + s[close_start:]

# 5) script before </body>
if 'typing-video.bundle.js' not in s:
    s = s.replace('</body>', '\t<script type="text/javascript" src="static/app/js/typing-video.bundle.js"></script>\n</body>', 1)

if s != orig:
    io.open(path, 'w', encoding='utf-8', newline='').write(s)
    print('patched index.html')
else:
    print('no change')
