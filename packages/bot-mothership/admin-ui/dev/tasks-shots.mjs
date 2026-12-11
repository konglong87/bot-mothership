/**
 * 给「任务」「流程模板」两个页面截图：本机起一个只带示例数据的小页面（真样式、真页面代码、假接口），用 playwright-core + 本机 Chrome 拍亮色、暗色、窄屏各一张。
 * 页面还没挂进后台菜单时也能看；挂进去以后用真后台截图就行。不是后台的依赖：自己装好 playwright-core 和 Chrome（PLAYWRIGHT_CORE 指到 playwright-core 目录，CHROME 指到浏览器可执行文件）。
 *
 *   node dev/tasks-shots.mjs --out ./shots
 */
import { mkdir, readFile } from 'node:fs/promises'
import http from 'node:http'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const args = process.argv.slice(2)
const out = args[args.indexOf('--out') + 1]
if (!out || !args.includes('--out')) {
  console.error('用法：node tasks-shots.mjs --out <目录>')
  process.exit(2)
}
const PUBLIC = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public')
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' }

const plan = {
  template: 'b-feature',
  repos: ['group/api', 'group/web'],
  summary: '导出接口放在 api 仓库，页面按钮放在 web 仓库；先写测试用例和技术方案，方案评审通过再开发。',
  steps: [
    { key: 'cases', title: '测试用例', role: 'dev', artifact: 'doc', gate: 'auto' },
    { key: 'tech', title: '技术方案', role: 'design', artifact: 'plan', gate: 'human' },
    { key: 'eval', title: '方案评审', role: 'review', artifact: 'doc', gate: 'human' },
    { key: 'dev@group/api', title: '按仓库开发', role: 'dev', artifact: 'mr', gate: 'auto', repo: 'group/api' },
    { key: 'dev@group/web', title: '按仓库开发', role: 'dev', artifact: 'mr', gate: 'auto', repo: 'group/web' }
  ]
}
const task = (id, title, state, template, done, total) => ({ id, parentId: null, title, template, leadBot: 'lead-1', state, plan, brief: '', progress: { done, total, label: `${done} / ${total} 个子任务完成` } })
const tasks = [task('T-0003', '订单页支持批量导出', 'awaiting_confirm', 'b-feature', 0, 0), task('T-0002', '登录页偶发白屏', 'running', 'bugfix', 1, 2), task('T-0001', '导出报表', 'running', 'b-feature', 3, 5), task('T-0004', '竞品调研', 'done', 'research', 3, 3), task('T-0005', '旧接口下线', 'cancelled', 'b-feature', 0, 0)]
const kid = (id, title, state, o = {}) => ({ id, title, state, repo: null, gate: 'auto', waitingGate: false, stuck: false, after: [], handoff: null, artifactRef: null, artifact: 'doc', ...o })
const detail = {
  task: { ...tasks[2], brief: '# 目标\n用户能导出报表（CSV）。\n\n# 拆成了什么\nB 端流程，两个仓库：api 出接口，web 加按钮。\n\n# 现在的状态\n测试用例、技术方案已完成；方案评审等人放行。\n\n# 还没解决的问题\n导出行数上限要不要限制？已问人。' },
  progress: tasks[2].progress,
  children: [
    kid('T-0001.1', '测试用例', 'done', { handoff: { id: 'HO-1', state: 'in_progress', assignee: 'bot:dev-1' }, artifactRef: 'T-0001.1/doc@v2' }),
    kid('T-0001.2', '技术方案', 'done', { artifact: 'plan', gate: 'human', handoff: { id: 'HO-2', state: 'in_progress', assignee: 'bot:des-1' }, artifactRef: 'T-0001.2/plan@v1' }),
    kid('T-0001.3', '方案评审', 'running', { gate: 'human', waitingGate: true, handoff: { id: 'HO-3', state: 'in_progress', assignee: 'bot:rev-1' }, artifactRef: 'T-0001.3/doc@v2' }),
    kid('T-0001.4', '按仓库开发', 'planning', { repo: 'group/api', artifact: 'mr', after: ['T-0001.3'] }),
    kid('T-0001.5', '按仓库开发', 'planning', { repo: 'group/web', artifact: 'mr', after: ['T-0001.3'] })
  ],
  events: [
    { id: 1, kind: 'child_done', data: { child: 'T-0001.1' }, at: '2026-12-11T01:00:00Z' },
    { id: 2, kind: 'plan_rejected', data: { reason: '漏了 web 仓库' }, at: '2026-12-11T01:30:00Z' },
    { id: 3, kind: 'child_done', data: { child: 'T-0001.2' }, at: '2026-12-11T02:00:00Z' },
    { id: 4, kind: 'gate_waiting', data: { child: 'T-0001.3' }, at: '2026-12-11T02:10:00Z' },
    { id: 5, kind: 'ask', data: { child: 'T-0001.2', from: 'des-1' }, at: '2026-12-11T02:20:00Z' }
  ]
}
const stepsOf = (id, title, role, artifact, required, gate, extra = {}) => ({ id, title, role, artifact, required, gate, ...extra })
const templates = [
  { id: 'b-feature', name: 'B 端需求', steps: [stepsOf('cases', '测试用例', 'dev', 'doc', true, 'auto'), stepsOf('tech', '技术方案', 'design', 'plan', true, 'human'), stepsOf('eval', '方案评审', 'review', 'doc', true, 'human', { after: ['tech'] }), stepsOf('dev', '按仓库开发', 'dev', 'mr', true, 'auto', { perRepo: true, after: ['cases', 'tech', 'eval'] })] },
  { id: 'c-feature', name: 'C 端需求', steps: [stepsOf('cases', '测试用例', 'dev', 'doc', true, 'auto'), stepsOf('tech', '技术方案', 'design', 'plan', true, 'human'), stepsOf('ui', '界面审查', 'design', 'doc', true, 'human', { after: ['tech'] }), stepsOf('eval', '方案评审', 'review', 'doc', true, 'human', { after: ['tech', 'ui'] }), stepsOf('dev', '按仓库开发', 'dev', 'mr', true, 'auto', { perRepo: true, after: ['cases', 'tech', 'ui', 'eval'] })] },
  { id: 'bugfix', name: 'Bug 修复', steps: [stepsOf('analysis', '定位分析', 'dev', 'doc', false, 'auto'), stepsOf('fix', '按仓库修复', 'dev', 'mr', true, 'auto', { perRepo: true, after: ['analysis'] })] },
  { id: 'research', name: '调研评估', steps: [stepsOf('collect', '资料收集', 'dev', 'doc', true, 'auto'), stepsOf('analyze', '分析评估', 'design', 'doc', true, 'auto', { after: ['collect'] }), stepsOf('conclude', '结论评审', 'review', 'doc', true, 'human', { after: ['analyze'] })] }
]

const harnessJs = `
import { openDialog } from './js/ui.js'
const fx = ${JSON.stringify({ tasks, detail, templates })}
const view = new URLSearchParams(location.search).get('view') || 'tasks'
const mod = await import(view === 'templates' ? './js/views/task-templates.js' : './js/views/tasks.js')
const ctx = { openDialog, toast() {}, refreshOverview() {}, api: { get: async p => (p.startsWith('tasks/') ? fx.detail : p.startsWith('tasks') ? { tasks: fx.tasks } : { templates: fx.templates }), post: async () => ({}) } }
const host = document.createElement('div')
host.className = 'view-body'
document.getElementById('view').append(host)
mod.default.mount(ctx, host)
if (new URLSearchParams(location.search).get('detail')) {
  const t = Date.now()
  const iv = setInterval(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent === '详情' && x.closest('tr')?.textContent.includes('T-0001')); if (b) { clearInterval(iv); b.click() } else if (Date.now() - t > 3000) clearInterval(iv) }, 50)
}
`
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><link rel="stylesheet" href="/admin/style.css"></head><body><div id="app"><div class="content"><main class="main" id="view"></main></div></div><script type="module" src="/admin/harness.js"></script></body></html>`

const server = http.createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname
  if (path === '/') return void res.writeHead(200, { 'content-type': MIME['.html'] }).end(html)
  if (path === '/admin/harness.js') return void res.writeHead(200, { 'content-type': MIME['.js'] }).end(harnessJs)
  const file = join(PUBLIC, path.replace(/^\/admin\//, ''))
  if (!file.startsWith(PUBLIC)) return void res.writeHead(403).end()
  try {
    const body = await readFile(file)
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' }).end(body)
  } catch {
    res.writeHead(404).end()
  }
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}`

const core = process.env.PLAYWRIGHT_CORE ? pathToFileURL(join(process.env.PLAYWRIGHT_CORE, 'index.js')).href : 'playwright-core'
const mod = await import(core)
const chromium = mod.chromium ?? mod.default.chromium
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true })
try {
  await mkdir(out, { recursive: true })
  const shots = [
    ['tasks', 'light', { width: 1280, height: 1100 }, 'light'],
    ['tasks', 'dark', { width: 1280, height: 1100 }, 'dark'],
    ['tasks', 'narrow', { width: 390, height: 1400 }, 'light'],
    ['templates', 'light', { width: 1280, height: 1100 }, 'light'],
    ['templates', 'dark', { width: 1280, height: 1100 }, 'dark'],
    ['templates', 'narrow', { width: 390, height: 1400 }, 'light']
  ]
  for (const [view, name, viewport, scheme] of shots) {
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, locale: 'zh-CN', colorScheme: scheme, reducedMotion: 'reduce' })
    const page = await ctx.newPage()
    await page.goto(`${base}/?view=${view}${view === 'tasks' ? '&detail=1' : ''}`)
    await page.waitForSelector('table.data')
    if (view === 'tasks') await page.waitForSelector('.task-brief')
    await page.waitForTimeout(300)
    const file = join(out, `${view === 'tasks' ? 'tasks' : 'templates'}-${name}.png`)
    await page.screenshot({ path: file, fullPage: true })
    console.log('已存', file)
    await ctx.close()
  }
} finally {
  await browser.close()
  server.close()
}
