#!/usr/bin/env python3
"""截成员那一侧（DS Bot 里的对话）的 README 截图。

用法：python3 release/screenshots/shoot-member-chat.py <DS Bot 网页地址（带 token）> <输出前缀>
例：  python3 release/screenshots/shoot-member-chat.py 'http://127.0.0.1:3942/?token=…' packages/dsh-plugin-mothership/docs/screenshots/member-chat
地址来自 3 成员验收环境（见公司仓库的 accept/，假模型）；运行前先让别的成员的 bot 给这个成员分享一个文件、发一条通知。
输出 <前缀>.png 和 <前缀>-dark.png（浅色 / 深色）。
"""
import sys
from playwright.sync_api import sync_playwright

url, prefix = sys.argv[1], sys.argv[2]
with sync_playwright() as p:
    browser = p.chromium.launch()
    for scheme, suffix in (('light', ''), ('dark', '-dark')):
        ctx = browser.new_context(viewport={'width': 820, 'height': 880}, color_scheme=scheme, locale='zh-CN')
        page = ctx.new_page()
        page.goto(url)
        page.wait_for_timeout(1500)
        page.wait_for_timeout(1500)  # 默认就是这个 bot 的对话，不用点
        page.screenshot(path=f'{prefix}{suffix}.png')
        print('✓', f'{prefix}{suffix}.png')
        ctx.close()
    browser.close()
