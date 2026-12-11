/**
 * 侧栏导航的图标：每个页面一个 24×24 的线条图标，手写 inline SVG，不引入图标库、不加载任何外部文件（页面的内容安全策略也不允许）。
 * 只用描边（颜色跟着文字走，`currentColor`），所以浅色、暗色、选中态都不用另配。新页面没登记图标也行，会用一个小圆点兜底。
 * 每一项是一串 SVG 子元素：[标签名, 属性]。
 */
const SVG_NS = 'http://www.w3.org/2000/svg'

const p = d => ['path', { d }]
const rect = (x, y, w, h, r = 2) => ['rect', { x, y, width: w, height: h, rx: r }]
const circle = (cx, cy, r) => ['circle', { cx, cy, r }]

/** 页面 id → 图标。风格：2px 描边、圆头圆角，大小 24。 */
export const NAV_ICONS = {
  // 总览：四宫格
  overview: [rect(3, 3, 7.5, 7.5), rect(13.5, 3, 7.5, 7.5), rect(3, 13.5, 7.5, 7.5), rect(13.5, 13.5, 7.5, 7.5)],
  // 看板：三列卡片
  board: [rect(3, 3.5, 5.5, 17), rect(9.5, 3.5, 5.5, 11), rect(16, 3.5, 5, 14)],
  // 任务：带分支的树（一个父任务拆出两个子任务）
  tasks: [circle(6, 5, 2), circle(18, 12, 2), circle(18, 19, 2), p('M6 7v10.5a1.5 1.5 0 0 0 1.5 1.5H16M6 12h10')],
  // 流程模板：三步流程
  'task-templates': [rect(3, 4, 7, 5, 1.5), rect(14, 4, 7, 5, 1.5), rect(8.5, 15, 7, 5, 1.5), p('M10 6.5h4M17.5 9v3H12v3M6.5 9v3H12')],
  // 共享空间：文件夹
  artifacts: [p('M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2.5h7.5A2.5 2.5 0 0 1 21 10v7.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z')],
  // 待处理关卡：盾牌加对勾
  gates: [p('M12 3 4.5 6v5.5c0 4.5 3.1 8 7.5 9.5 4.4-1.5 7.5-5 7.5-9.5V6z'), p('m8.8 12 2.3 2.3 4.2-4.6')],
  // 接力实况：心电波
  'relay-live': [p('M3 12h4l2.5-6.5 4 13L16 12h5')],
  // 服务：服务器加信号点
  services: [rect(3, 4, 18, 6), rect(3, 14, 18, 6), circle(7, 7, 0.6), circle(7, 17, 0.6)],
  // 接力设置：滑块
  relay: [p('M4 7h9M17 7h3M4 17h3M11 17h9'), circle(15, 7, 2), circle(9, 17, 2)],
  // 仓库交付设置：卡片加对勾
  'delivery-cards': [rect(3, 5, 18, 14, 2.5), p('M3 10h18'), p('m8 15 2 2 4-4')],
  // 交接：双向箭头
  handoffs: [p('M4 8h14l-3.5-3.5M20 16H6l3.5 3.5')],
  // 对话：气泡
  conversations: [p('M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 3.5V16A2.5 2.5 0 0 1 4 13.5z')],
  // 消息：信封
  messages: [rect(3, 5.5, 18, 13, 2.5), p('m3.8 7.5 8.2 6 8.2-6')],
  // bot 名录：机器人头
  bots: [rect(4, 8, 16, 11, 3), p('M12 4.5V8M9 13.5v1M15 13.5v1'), circle(12, 3.8, 0.4)],
  // 角色：标签
  roles: [p('M3.5 12.2V5.5A2 2 0 0 1 5.5 3.5h6.7a2 2 0 0 1 1.4.6l7 7a2 2 0 0 1 0 2.8l-6.7 6.7a2 2 0 0 1-2.8 0l-7-7a2 2 0 0 1-.6-1.4z'), circle(8.3, 8.3, 1.1)],
  // 待批准：时钟加勾
  pending: [circle(12, 12, 9), p('M12 7v5l3 2')],
  // 收件箱：收件托盘
  inbox: [p('M3.5 13.5 6 5.5A2 2 0 0 1 7.9 4h8.2A2 2 0 0 1 18 5.5l2.5 8M3.5 13.5V18a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-4.5h-5.2a3.3 3.3 0 0 1-6.6 0z')],
  // 周知：喇叭
  broadcasts: [p('M4 10v4a1 1 0 0 0 1 1h3l6 4.5V4.5L8 9H5a1 1 0 0 0-1 1z'), p('M18 9a4.5 4.5 0 0 1 0 6')],
  // 提示词记录：引号气泡
  prompts: [rect(3.5, 4, 17, 13, 2.5), p('M8 20.5h8M9 9.5h2v2.2H9zM13.5 9.5h2v2.2h-2z')],
  // 团队记忆：书
  memory: [p('M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5z'), p('M5 19.5A1.5 1.5 0 0 0 6.5 21H19v-3'), p('M9 7.5h6')],
  // 死信和熔断：警示三角
  dead: [p('M12 4 2.8 19.5h18.4z'), p('M12 10v4.5M12 17.2v.1')],
  // 审计：清单
  audit: [rect(5, 3.5, 14, 17, 2.5), p('M9 8.5h6M9 12.5h6M9 16.5h3.5')],
  // 紧急停止：电源
  kill: [p('M12 3.5v8'), p('M7 6.6a7.5 7.5 0 1 0 10 0')],
  // 设置：滑杆齿轮（用旋钮）
  settings: [circle(12, 12, 3), p('M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M18.4 5.6l-1.8 1.8M7.4 16.6l-1.8 1.8')]
}

/** 导航条目的图标（SVG 元素，对读屏隐藏：条目的文字就是名字）。没登记的页面用一个小圆点。 */
export function navIcon(id) {
  const svg = document.createElementNS(SVG_NS, 'svg')
  for (const [k, v] of Object.entries({ class: 'nav-icon', viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.9, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(k, String(v))
  for (const [tag, attrs] of NAV_ICONS[id] ?? [circle(12, 12, 2.2)]) {
    const el = document.createElementNS(SVG_NS, tag)
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v))
    svg.append(el)
  }
  return svg
}
