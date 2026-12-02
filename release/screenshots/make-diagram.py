#!/usr/bin/env python3
"""生成 README 里的「传话员 vs 指导员」对照图（SVG，中英文 × 浅色 / 深色，共 4 张）。

用法：python3 release/screenshots/make-diagram.py [输出目录，默认 docs/images]
纯 Python，不需要额外依赖。图里没有任何真实数据。
"""
import sys
from pathlib import Path

OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[2] / 'docs' / 'images'
OUT.mkdir(parents=True, exist_ok=True)

THEMES = {
    'light': dict(panel='#f6f8fa', panel2='#eef6ff', text='#1f2328', muted='#656d76', node='#ffffff', stroke='#d0d7de', accent='#2563eb', warn='#c2410c', warnbg='#fff1e6', ok='#1a7f37', okbg='#e8f5ec'),
    'dark':  dict(panel='#161b22', panel2='#0f1b2d', text='#e6edf3', muted='#8b949e', node='#0d1117', stroke='#30363d', accent='#58a6ff', warn='#f0883e', warnbg='#2a1a0d', ok='#3fb950', okbg='#0f2417'),
}
TEXT = {
    'zh': dict(t1='以前：人是 AI 之间的传话员', t2='现在：人是 AI 的指导员，bot 之间直接对话',
               ai_a='张三的 AI', ai_b='李四的 AI', pa='张三', pb='李四', copy='复制', paste='粘贴、发送', paste2='再粘贴给自己的 AI',
               loop='产出，再复制一轮……', hub='bot-mothership', hub_sub='消息 · 交接 · 共享文件 · 团队记忆',
               guide='指导', admin='管理员', gate='审批 · 确认 · 刹车', bot_a='张三的 bot', bot_b='李四的 bot', font='-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif'),
    'en': dict(t1='Before: people carry messages between AIs', t2='Now: people direct their AI; bots talk to each other',
               ai_a="Zhang San's AI", ai_b="Li Si's AI", pa='Zhang San', pb='Li Si', copy='copy', paste='paste, send', paste2='paste into their own AI',
               loop='output, copy again…', hub='bot-mothership', hub_sub='messages · handoffs · shared files · team memory',
               guide='direct', admin='Admin', gate='approve · confirm · brake', bot_a="Zhang San's bot", bot_b="Li Si's bot", font='-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif'),
}

def build(lang, theme):
    c, t = THEMES[theme], TEXT[lang]
    def box(x, y, w, h, label, stroke=None, fill=None, sub=None):
        s = f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="12" fill="{fill or c["node"]}" stroke="{stroke or c["stroke"]}" stroke-width="2"/>'
        if sub:
            return s + f'<text x="{x + w/2}" y="{y + h/2 - 4}" text-anchor="middle" font-size="18" font-weight="600" fill="{c["text"]}">{label}</text><text x="{x + w/2}" y="{y + h/2 + 18}" text-anchor="middle" font-size="12.5" fill="{c["muted"]}">{sub}</text>'
        return s + f'<text x="{x + w/2}" y="{y + h/2 + 6}" text-anchor="middle" font-size="17" font-weight="600" fill="{c["text"]}">{label}</text>'
    def person(cx, cy, label, color, bg):
        return (f'<circle cx="{cx}" cy="{cy}" r="31" fill="{bg}" stroke="{color}" stroke-width="2.5"/>'
                f'<circle cx="{cx}" cy="{cy-8}" r="8" fill="{color}"/><path d="M{cx-15} {cy+17} a15 13 0 0 1 30 0z" fill="{color}"/>'
                f'<text x="{cx}" y="{cy+52}" text-anchor="middle" font-size="14" font-weight="600" fill="{c["text"]}">{label}</text>')
    def arrow(x1, y1, x2, y2, color, label=None, lx=None, ly=None, both=False, dash=False):
        d = ' stroke-dasharray="6 5"' if dash else ''
        s = f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{color}" stroke-width="2.5"{d} marker-end="url(#a-{color[1:]})"' + (f' marker-start="url(#s-{color[1:]})"' if both else '') + '/>'
        if label:
            s += f'<text x="{lx if lx is not None else (x1+x2)/2}" y="{ly if ly is not None else min(y1,y2)-8}" text-anchor="middle" font-size="13" fill="{color}" font-weight="600">{label}</text>'
        return s
    markers = ''.join(f'<marker id="a-{col[1:]}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="{col}"/></marker><marker id="s-{col[1:]}" viewBox="0 0 10 10" refX="1" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M10 0L0 5L10 10z" fill="{col}"/></marker>' for col in {c['warn'], c['accent'], c['ok']})
    p = []
    # 上半：以前
    p.append(f'<rect x="12" y="12" width="936" height="232" rx="16" fill="{c["panel"]}" stroke="{c["stroke"]}"/>')
    p.append(f'<text x="40" y="50" font-size="19" font-weight="700" fill="{c["warn"]}">{t["t1"]}</text>')
    p.append(box(40, 112, 150, 58, t['ai_a']))
    p.append(arrow(194, 141, 262, 141, c['warn'], t['copy'], 228, 128))
    p.append(person(295, 141, t['pa'], c['warn'], c['warnbg']))
    p.append(arrow(330, 141, 500, 141, c['warn'], t['paste'], 415, 128))
    p.append(person(535, 141, t['pb'], c['warn'], c['warnbg']))
    p.append(arrow(570, 141, 738, 141, c['warn'], t['paste2'], 654, 128))
    p.append(box(742, 112, 150, 58, t['ai_b']))
    p.append(f'<path d="M817 176 C817 232 115 232 115 176" fill="none" stroke="{c["warn"]}" stroke-width="2.5" stroke-dasharray="6 5" marker-end="url(#a-{c["warn"][1:]})"/>')
    p.append(f'<text x="420" y="199" text-anchor="middle" font-size="13" fill="{c["warn"]}" font-weight="600">{t["loop"]}</text>')
    # 下半：现在
    p.append(f'<rect x="12" y="264" width="936" height="284" rx="16" fill="{c["panel2"]}" stroke="{c["stroke"]}"/>')
    p.append(f'<text x="40" y="302" font-size="19" font-weight="700" fill="{c["ok"]}">{t["t2"]}</text>')
    p.append(person(115, 358, t['pa'], c['ok'], c['okbg']))
    p.append(person(817, 358, t['pb'], c['ok'], c['okbg']))
    p.append(person(480, 358, t['admin'], c['accent'], c['panel']))
    p.append(arrow(115, 418, 115, 452, c['ok'], t['guide'], 150, 440))
    p.append(arrow(817, 418, 817, 452, c['ok'], t['guide'], 852, 440))
    p.append(box(40, 456, 150, 58, t['bot_a']))
    p.append(box(742, 456, 150, 58, t['bot_b']))
    p.append(box(310, 446, 340, 76, t['hub'], stroke=c['accent'], sub=t['hub_sub']))
    p.append(arrow(194, 485, 306, 485, c['accent'], None, both=True))
    p.append(arrow(654, 485, 738, 485, c['accent'], None, both=True))
    p.append(arrow(480, 396, 480, 442, c['accent'], t['gate'], 480, 420) if False else f'<line x1="480" y1="418" x2="480" y2="442" stroke="{c["accent"]}" stroke-width="2.5" marker-end="url(#a-{c["accent"][1:]})"/>')
    p.append(f'<text x="562" y="436" font-size="13" fill="{c["accent"]}" font-weight="600">{t["gate"]}</text>')
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 560" width="960" height="560" font-family=\'{t["font"]}\' role="img" aria-label="{t["t1"]} / {t["t2"]}">'
            f'<title>{t["t1"]} / {t["t2"]}</title><defs>{markers}</defs>' + ''.join(p) + '</svg>')

for lang in TEXT:
    for theme in THEMES:
        suffix = '' if theme == 'light' else '-dark'
        (OUT / f'people-direct-ai-{lang}{suffix}.svg').write_text(build(lang, theme), encoding='utf-8')
        print('✓', f'people-direct-ai-{lang}{suffix}.svg')
