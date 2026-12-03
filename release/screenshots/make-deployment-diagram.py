#!/usr/bin/env python3
"""生成 README 里的「部署架构图」（SVG，中英文 × 浅色 / 深色，共 4 张）。

用法：python3 release/screenshots/make-deployment-diagram.py [输出目录，默认 docs/images]
纯 Python，不需要额外依赖。图里没有任何真实地址或人名（域名是 example.com）。
"""
import sys
from pathlib import Path

OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[2] / 'docs' / 'images'
OUT.mkdir(parents=True, exist_ok=True)

THEMES = {
    'light': dict(panel='#f6f8fa', text='#1f2328', muted='#656d76', node='#ffffff', stroke='#d0d7de', accent='#2563eb', accentbg='#eef6ff', warn='#c2410c', warnbg='#fff1e6', ok='#1a7f37', okbg='#e8f5ec'),
    'dark':  dict(panel='#161b22', text='#e6edf3', muted='#8b949e', node='#0d1117', stroke='#30363d', accent='#58a6ff', accentbg='#0f1b2d', warn='#f0883e', warnbg='#2a1a0d', ok='#3fb950', okbg='#0f2417'),
}

TEXT = {
    'zh': dict(
        alt='部署架构：成员和管理员通过 HTTPS 反向代理访问团队服务器上的母舰，数据在一个数据卷里，定期备份',
        members='成员的电脑（每人一台）', dsh='DeepSeek Harness（DSH）', dsbot='DS Bot（ds-bot）',
        plugin='dsh-plugin-mothership', plugin_sub='接收门铃 · 同步团队记忆',
        admin='管理员', admin_box='浏览器打开 /admin/', admin_sub='管理员令牌 · 可选：管理面板插件',
        review='审核服务（可选）', review_sub='服务令牌 mss_ 写审核结论',
        proxy='反向代理', proxy_lines=['Nginx / Caddy', '域名 + HTTPS', '转发 Host', 'X-Forwarded-Proto', '关闭缓冲（SSE）'],
        l1a='HTTPS', l1b='MCP · REST', l1c='SSE 门铃', l2a='HTTPS', l2b='/admin/', l3a='HTTPS', l3b='MCP · REST',
        http='http',
        server='团队服务器（内网 / VPN，防火墙只放行团队网络）',
        hub='bot-mothership', hub_sub='Docker 或 Node ≥ 22.19，监听 127.0.0.1:18700',
        chips=['/mcp · MCP', '/v1 · REST', '/v1/push · SSE 门铃', '/admin/ · 管理后台'],
        vol='数据卷 /data/.bot-mothership/', vol1='mothership.db（SQLite · WAL）  artifacts/', vol2='audit.jsonl  config.json',
        backup='备份（每天）', backup_sub='SQLite 在线备份 + artifacts / audit / config',
        note1='单机试用：不用代理，直接访问 http://127.0.0.1:18700。',
        note2='母舰本身没有 TLS：给本机以外的人用，必须走 HTTPS 反向代理，防火墙只放行团队网络。',
    ),
    'en': dict(
        alt='Deployment: members and the administrator reach the mothership on the team server through an HTTPS reverse proxy; data lives in one volume and is backed up regularly',
        members="Members' computers", dsh='DeepSeek Harness (DSH)', dsbot='DS Bot (ds-bot)',
        plugin='dsh-plugin-mothership', plugin_sub='doorbell · team memory sync',
        admin='Administrator', admin_box='Browser opens /admin/', admin_sub='admin token · optional plugin',
        review='Review service (optional)', review_sub='token mss_ writes verdicts',
        proxy='Reverse proxy', proxy_lines=['Nginx / Caddy', 'domain + HTTPS', 'forward Host', 'X-Forwarded-Proto', 'buffering off (SSE)'],
        l1a='HTTPS', l1b='MCP · REST', l1c='SSE doorbell', l2a='HTTPS', l2b='/admin/', l3a='HTTPS', l3b='MCP · REST',
        http='http',
        server='Team server (intranet / VPN, firewall-limited)',
        hub='bot-mothership', hub_sub='Docker or Node ≥ 22.19, listens on 127.0.0.1:18700',
        chips=['/mcp · MCP', '/v1 · REST', '/v1/push · SSE doorbell', '/admin/ · admin pages'],
        vol='Data volume /data/.bot-mothership/', vol1='mothership.db (SQLite · WAL)  artifacts/', vol2='audit.jsonl  config.json',
        backup='Backup (daily)', backup_sub='SQLite online backup + artifacts / audit / config',
        note1='Trying it on one machine: no proxy needed, use http://127.0.0.1:18700 directly.',
        note2='No TLS in the mothership itself: beyond the local machine use an HTTPS reverse proxy; firewall: team network only.',
    ),
}


def esc(s: str) -> str:
    return s.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


def build(lang: str, theme: str) -> str:
    c, t = THEMES[theme], TEXT[lang]
    o: list[str] = []
    add = o.append

    def rect(x, y, w, h, fill, stroke, rx=12, sw=1.5, dash=False):
        add(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"' + (' stroke-dasharray="6 5"' if dash else '') + '/>')

    def text(x, y, s, size=14, fill=None, weight=400, anchor='start'):
        add(f'<text x="{x}" y="{y}" font-size="{size}" font-weight="{weight}" fill="{fill or c["text"]}" text-anchor="{anchor}">{esc(s)}</text>')

    def arrow(x1, y1, x2, y2, color, both=False, dash=False, sw=2.2):
        ms = f' marker-start="url(#s-{color[1:]})"' if both else ''
        add(f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{color}" stroke-width="{sw}" marker-end="url(#a-{color[1:]})"{ms}' + (' stroke-dasharray="5 4"' if dash else '') + '/>')

    W, H = 960, 580
    add(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" font-family=\'-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif\' role="img" aria-label="{esc(t["alt"])}"><title>{esc(t["alt"])}</title>')
    add('<defs>')
    for col in (c['accent'], c['warn'], c['ok'], c['muted']):
        k = col[1:]
        add(f'<marker id="a-{k}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="{col}"/></marker>')
        add(f'<marker id="s-{k}" viewBox="0 0 10 10" refX="1" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M10 0L0 5L10 10z" fill="{col}"/></marker>')
    add('</defs>')
    add(f'<rect x="0" y="0" width="{W}" height="{H}" rx="16" fill="{c["panel"]}"/>')

    # 左：成员
    rect(16, 24, 230, 246, c['node'], c['stroke'])
    text(36, 52, t['members'], 14, c['muted'], 600)
    for i, label in enumerate((t['dsh'], t['dsbot'])):
        y = 68 + i * 54
        rect(36, y, 190, 42, c['panel'], c['stroke'], 10)
        text(131, y + 26, label, 13, c['text'], 600, 'middle')
    rect(36, 176, 190, 56, c['accentbg'], c['accent'], 10, 2)
    text(131, 198, t['plugin'], 13.5, c['accent'], 700, 'middle')
    text(131, 218, t['plugin_sub'], 11.5, c['muted'], 400, 'middle')
    # 小箭头把三个盒子串起来
    for y1, y2 in ((110, 122), (164, 176)):
        add(f'<line x1="131" y1="{y1}" x2="131" y2="{y2}" stroke="{c["stroke"]}" stroke-width="2"/>')

    # 左：管理员
    rect(16, 288, 230, 118, c['node'], c['stroke'])
    text(36, 316, t['admin'], 14, c['muted'], 600)
    rect(36, 328, 190, 66, c['okbg'], c['ok'], 10, 2)
    text(131, 352, t['admin_box'], 14, c['ok'], 700, 'middle')
    text(131, 374, t['admin_sub'], 11, c['muted'], 400, 'middle')

    # 左：审核服务
    rect(16, 424, 230, 84, c['node'], c['stroke'], 12, 1.5, True)
    text(36, 452, t['review'], 14, c['muted'], 600)
    text(36, 480, t['review_sub'], 12.5, c['text'])

    # 中：反向代理
    px, py, pw, ph = 340, 150, 142, 330
    rect(px, py, pw, ph, c['warnbg'], c['warn'], 14, 2)
    text(px + pw / 2, py + 34, t['proxy'], 15, c['warn'], 700, 'middle')
    for i, line in enumerate(t['proxy_lines']):
        text(px + pw / 2, py + 76 + i * 30, line, 11.5, c['text'], 600 if i < 2 else 400, 'middle')

    # 左 → 代理
    arrow(246, 140, px - 2, 140, c['warn'], True)
    text(293, 112, t['l1a'], 12, c['warn'], 700, 'middle')
    text(293, 126, t['l1b'], 11, c['warn'], 400, 'middle')
    text(293, 160, t['l1c'], 11, c['warn'], 400, 'middle')
    arrow(246, 366, px - 2, 366, c['warn'], True)
    text(293, 350, t['l2a'], 12, c['warn'], 700, 'middle')
    text(293, 383, t['l2b'], 11, c['warn'], 400, 'middle')
    arrow(246, 466, px - 2, 466, c['warn'], True)
    text(293, 450, t['l3a'], 12, c['warn'], 700, 'middle')
    text(293, 483, t['l3b'], 11, c['warn'], 400, 'middle')

    # 右：团队服务器
    sx, sw_ = 536, 408
    rect(sx, 24, sw_, 484, c['node'], c['stroke'], 14, 2, True)
    text(sx + 20, 52, t['server'], 13.5, c['muted'], 600)
    bx, bw = sx + 20, sw_ - 40
    rect(bx, 70, bw, 170, c['accentbg'], c['accent'], 12, 2)
    text(bx + 16, 98, t['hub'], 16, c['accent'], 700)
    text(bx + 16, 120, t['hub_sub'], 12, c['muted'])
    chip_w = (bw - 16 * 2 - 10) / 2
    for i, label in enumerate(t['chips']):
        cx = bx + 16 + (i % 2) * (chip_w + 10)
        cy = 138 + (i // 2) * 44
        rect(cx, cy, chip_w, 34, c['node'], c['accent'], 8, 1.2)
        text(cx + chip_w / 2, cy + 22, label, 12.5, c['text'], 600, 'middle')
    # 代理 → 母舰
    arrow(px + pw + 2, 140, bx - 2, 140, c['warn'])
    text((px + pw + bx) / 2, 126, t['http'], 11, c['warn'], 600, 'middle')

    # 数据卷
    rect(bx, 276, bw, 104, c['node'], c['stroke'], 12, 1.8)
    text(bx + 16, 304, t['vol'], 14, c['text'], 700)
    text(bx + 16, 330, t['vol1'], 12.5, c['text'])
    text(bx + 16, 354, t['vol2'], 12.5, c['text'])
    arrow(bx + bw / 2, 240, bx + bw / 2, 276, c['accent'], True)

    # 备份
    rect(bx, 420, bw, 62, c['okbg'], c['ok'], 12, 2)
    text(bx + 16, 446, t['backup'], 14, c['ok'], 700)
    text(bx + 16, 468, t['backup_sub'], 12, c['muted'])
    arrow(bx + bw / 2, 380, bx + bw / 2, 420, c['ok'], False, True)

    # 底部说明
    rect(16, 524, 928, 44, c['node'], c['stroke'], 10, 1.2)
    text(34, 543, t['note1'], 12.5, c['text'])
    text(34, 560, t['note2'], 12.5, c['muted'])
    add('</svg>')
    return ''.join(o)


for lang in ('zh', 'en'):
    for theme in ('light', 'dark'):
        name = f'deployment-{lang}' + ('-dark' if theme == 'dark' else '') + '.svg'
        (OUT / name).write_text(build(lang, theme), encoding='utf-8')
        print('写出', OUT / name)
