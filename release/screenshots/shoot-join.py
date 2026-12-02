#!/usr/bin/env python3
"""截母舰的「加入」页（/join/<邀请码>）：同事点开邀请链接看到的三步图解页。浅色 + 深色。

用法：python3 release/screenshots/shoot-join.py <页面地址，如 http://127.0.0.1:18797/join/msi_…> [输出前缀]
需要先起一个母舰（临时数据库就行）并在后台生成一个邀请；脚本只读这一页，不接入任何东西。
默认输出：packages/bot-mothership/docs/screenshots/join-page(.png / -dark.png)
"""
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright

url = sys.argv[1]
prefix = sys.argv[2] if len(sys.argv) > 2 else str(Path(__file__).resolve().parents[2] / 'packages/bot-mothership/docs/screenshots/join-page')
with sync_playwright() as p:
    browser = p.chromium.launch()
    for scheme, suffix in (('light', ''), ('dark', '-dark')):
        ctx = browser.new_context(viewport={'width': 1000, 'height': 740}, color_scheme=scheme, locale='zh-CN')
        page = ctx.new_page()
        page.goto(url)
        page.wait_for_timeout(1500)
        page.screenshot(path=f'{prefix}{suffix}.png', full_page=True)
        print('✓', f'{prefix}{suffix}.png')
        ctx.close()
    browser.close()
