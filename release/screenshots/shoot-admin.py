#!/usr/bin/env python3
"""重新截管理页面的 README 截图（演示数据，浅色 + 深色）。

用法：python3 release/screenshots/shoot-admin.py [输出目录，默认 packages/bot-mothership/docs/screenshots]
需要：python3 + playwright（pip install playwright && playwright install chromium）和 Node ≥ 22。
做的事：起 admin-ui/dev/fake-admin.mjs（带示例数据、只监听 127.0.0.1），用无头 Chromium 登录后逐页截图。
演示数据里没有真实人名、公司名和链接（链接都是 docs.example.com）。
"""
import json, os, subprocess, sys, time, signal, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'packages' / 'bot-mothership' / 'docs' / 'screenshots'
PORT, TOKEN = 18791, 'demo-token-for-screenshots'
OUT.mkdir(parents=True, exist_ok=True)

# 页面 -> (文件名, 要先做的事)。每页拍浅色和深色两张：<名字>.png、<名字>-dark.png
def seats_flat(page):  page.get_by_role('button', name='平铺').click()
def seats_group(page): page.get_by_role('button', name='按职能').click()
def settings_scroll(page): page.evaluate("document.querySelector('input[name=dailyDefault]').closest('section').scrollIntoView({block: 'start'})")  # 拉到「派单与唤醒预算」那一块（下面接着是提示词记录、主人的显示名）
def invite_form(page):
    page.get_by_role('button', name='邀请同事…').click()
    page.wait_for_selector('.overlay .dialog')
    page.fill('.overlay .dialog input[name=owner]', 'chenqi'); page.fill('.overlay .dialog input[name=ownerName]', '陈七')
    page.select_option('.overlay .dialog select[name=role]', index=1)  # 角色是必填的，选第一个
def invite_link(page):
    invite_form(page)
    page.get_by_role('button', name='生成邀请').click()
    page.wait_for_selector('text=邀请已生成', timeout=8000)
def group_form(page):
    page.get_by_role('button', name='邀请同事…').click()
    page.wait_for_selector('.overlay .dialog')
    page.select_option('.overlay .dialog select[name=kind]', 'group')
    page.select_option('.overlay .dialog select[name=role]', index=3)
    page.select_option('.overlay .dialog select[name=requireApproval]', 'yes')
def pending_apply(page): page.evaluate("document.querySelector('.apply-card').scrollIntoView({block: 'start'}); window.scrollBy(0, -90)")  # 拉到第一张加入申请卡片
def invites_list(page): page.evaluate("document.querySelector('.invites-panel').scrollIntoView({block: 'center'})")
SEAT_SHOTS = [
    ('admin-seats-flat',    'bots',                seats_flat),
    ('admin-seats-grouped', 'bots',                seats_group),
]
SHOTS = [
    ('admin-overview',      'overview',            None),
    ('admin-shared-space',  'artifacts',           None),
    ('admin-board',         'board',               None),
    ('admin-broadcast',     'broadcasts',          None),
    ('admin-inbox',         'inbox',               None),
    ('admin-settings',      'settings',            settings_scroll),
    ('admin-bot-detail',    'bot/li-dev',          None),
    ('admin-invite-form',   'bots',                invite_form),
    ('admin-invite-link',   'bots',                invite_link),
    ('admin-pending-apply', 'pending',             pending_apply),
    ('admin-invite-group',  'bots',                group_form),
    ('admin-invites-list',  'bots',                invites_list),
]

server = subprocess.Popen(['node', str(ROOT / 'packages/bot-mothership/admin-ui/dev/fake-admin.mjs'), '--seats', '--applications', '--port', str(PORT), '--token', TOKEN],
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
try:
    for _ in range(40):
        try:
            urllib.request.urlopen(f'http://127.0.0.1:{PORT}/admin/', timeout=1); break
        except Exception:
            time.sleep(0.25)
    with sync_playwright() as p:
        browser = p.chromium.launch()
        def api(method, path, body=None):
            req = urllib.request.Request(f'http://127.0.0.1:{PORT}/admin/v1/{path}', method=method, data=json.dumps(body).encode() if body is not None else None,
                                         headers={'authorization': f'Bearer {TOKEN}', 'content-type': 'application/json'})
            return json.load(urllib.request.urlopen(req, timeout=5))

        def run(shots):
            for scheme, suffix in (('light', ''), ('dark', '-dark')):
                ctx = browser.new_context(viewport={'width': 1280, 'height': 860}, color_scheme=scheme, locale='zh-CN')
                page = ctx.new_page()
                page.goto(f'http://127.0.0.1:{PORT}/admin/')
                page.fill('#token', TOKEN)
                page.locator('form button[type=submit], form button.primary').first.click()
                page.wait_for_selector('nav, .nav, [role=navigation]', timeout=10000)
                page.mouse.move(1, 1)  # 鼠标挪到角落：别停在座位 / 卡片上，免得拍进悬停浮层
                for name, route, prep in shots:
                    page.evaluate("h => { location.hash = h }", f'#/{route}')
                    page.wait_for_timeout(700)
                    if prep:
                        prep(page); page.wait_for_timeout(500)
                    page.screenshot(path=str(OUT / f'{name}{suffix}.png'))
                    print('✓', f'{name}{suffix}.png')
                    page.evaluate("document.querySelectorAll('.overlay').forEach(e => e.remove()); document.querySelectorAll('.toasts').forEach(e => e.replaceChildren())")  # 关掉拍下来的弹窗，免得挡住下一张
                ctx.close()

        for pid, name in (('lilei', '李雷'), ('zhangsan', '张三'), ('wangwu', '王五'), ('acme', 'ACME 合作方')):  # 演示用的主人显示名：页面上显示「显示名（编号）」
            api('PATCH', f'people/{pid}', {'displayName': name})

        run(SEAT_SHOTS)  # 演示数据里有两个被紧急停止的 bot：座位视图要拍到它们的状态
        for k in api('GET', 'overview')['kill']['bots']:
            api('POST', 'kill', {'scope': 'bot', 'target': k['target'], 'on': False, 'reason': '截图前恢复'})
        run(SHOTS)  # 其余页面不要顶部的红色横幅
        browser.close()
finally:
    try: os.killpg(server.pid, signal.SIGTERM)
    except Exception: pass
