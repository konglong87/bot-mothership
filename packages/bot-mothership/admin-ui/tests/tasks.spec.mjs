import { afterEach, describe, expect, it, vi } from 'vitest'
import taskTemplates from '../public/js/views/task-templates.js'
import tasks from '../public/js/views/tasks.js'
import { openDialog } from '../public/js/ui.js'
import { $, $$, byText, dialog, dialogOk, type, waitFor } from './helpers.mjs'

const plan = {
  template: 'b-feature',
  repos: ['group/api', 'group/web'],
  summary: '导出接口 + 页面按钮',
  hash: 'abc123def4567890',
  steps: [
    { key: 'cases', stepId: 'cases', title: '测试用例', role: 'dev', artifact: 'doc', gate: 'auto', after: [] },
    { key: 'tech', stepId: 'tech', title: '技术方案', role: 'design', artifact: 'plan', gate: 'human', after: [] },
    { key: 'dev@group/api', stepId: 'dev', title: '按仓库开发', role: 'dev', artifact: 'mr', gate: 'auto', repo: 'group/api', after: ['cases', 'tech'] }
  ]
}
const T1 = { id: 'T-0001', parentId: null, title: '导出报表', template: 'b-feature', leadBot: 'lead-1', state: 'awaiting_confirm', plan, brief: '', progress: { done: 0, total: 0, label: '0 / 0 个子任务完成' } }
const T2 = { id: 'T-0002', parentId: null, title: '修登录', template: 'bugfix', leadBot: 'lead-1', state: 'running', plan: null, brief: '', progress: { done: 1, total: 2, label: '1 / 2 个子任务完成' } }
const kid = over => ({ id: 'T-0002.1', title: '定位分析', state: 'running', repo: null, stepKey: 'analysis', role: 'dev', artifact: 'doc', gate: 'human', waitingGate: false, stuck: false, after: [], handoff: { id: 'HO-1', state: 'in_progress', assignee: 'bot:dev-1' }, artifactRef: null, ...over })
const detail2 = {
  task: { ...T2, brief: '# 目标\n修好登录' },
  progress: { done: 1, total: 3, label: '1 / 3 个子任务完成' },
  children: [kid({ state: 'done', artifactRef: 'T-0002.1/doc@v2', gate: 'auto' }), kid({ id: 'T-0002.2', title: '评审', artifact: 'doc', waitingGate: true, artifactRef: 'T-0002.2/doc@v2' }), kid({ id: 'T-0002.3', title: '方案', artifact: 'plan', waitingGate: true, artifactRef: 'T-0002.3/plan@v1' })],
  events: [{ id: 1, taskId: 'T-0002', kind: 'child_done', data: { child: 'T-0002.1' }, at: '2026-12-11T01:00:00Z', seen: false }, { id: 2, taskId: 'T-0002', kind: 'plan_rejected', data: { reason: '漏了仓库' }, at: '2026-12-11T02:00:00Z', seen: true }]
}

function makeCtx(over = {}) {
  const calls = []
  const api = {
    get: vi.fn(async path => {
      if (path.startsWith('tasks/T-0001')) return { task: T1, children: [], progress: T1.progress, events: [] }
      if (path.startsWith('tasks/T-0002')) return detail2
      if (path.startsWith('tasks')) return { tasks: [T1, T2] }
      if (path === 'task-templates') return over.templates ?? { templates: [] }
      throw new Error(`unexpected ${path}`)
    }),
    post: vi.fn(async (path, body) => (calls.push([path, body]), { ok: true }))
  }
  return { ctx: { api, openDialog, toast: vi.fn(), refreshOverview: vi.fn() }, calls }
}

afterEach(() => {
  document.body.replaceChildren()
})

async function mountTasks() {
  const env = makeCtx()
  const host = document.createElement('div')
  document.body.append(host)
  tasks.mount(env.ctx, host)
  await waitFor(() => $('table.data', host))
  return { ...env, host }
}

describe('任务页', () => {
  it('列表：每个父任务一行，带流程、状态、n / m 进度、总管；空进度显示 —', async () => {
    const { host } = await mountTasks()
    const rows = $$('tbody tr', host)
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toContain('T-0001')
    expect(rows[0].textContent).toContain('导出报表')
    expect(rows[0].textContent).toContain('等人确认计划')
    expect(rows[0].textContent).toContain('—')
    expect(rows[1].textContent).toContain('1 / 2')
    expect(rows[1].textContent).toContain('lead-1')
    expect($('progress', rows[1]).getAttribute('value')).toBe('1')
  })

  it('只有等确认的任务有「确认计划」和「驳回」', async () => {
    const { host } = await mountTasks()
    const rows = $$('tbody tr', host)
    expect(byText('button', '确认计划…', rows[0])).toBeTruthy()
    expect(byText('button', '驳回…', rows[0])).toBeTruthy()
    expect(byText('button', '确认计划…', rows[1])).toBeFalsy()
  })

  it('确认计划：弹窗里列出每一步和人工关卡；点确认才 POST', async () => {
    const { host, calls, ctx } = await mountTasks()
    byText('button', '确认计划…', host).click()
    await waitFor(dialog)
    const text = dialog().textContent
    for (const s of ['b-feature', 'group/api', '导出接口 + 页面按钮', '测试用例', '技术方案', '人工关卡', '按仓库开发（group/api）']) expect(text).toContain(s)
    expect(calls).toHaveLength(0)
    dialogOk().click()
    await waitFor(() => calls.length === 1)
    expect(calls[0]).toEqual(['tasks/T-0001/confirm', { planHash: 'abc123def4567890' }]) // 确认的是人看到的那一版
    await waitFor(() => ctx.toast.mock.calls.length > 0)
  })

  it('驳回必须写理由：不写不发请求；写了把理由原样带上', async () => {
    const { host, calls } = await mountTasks()
    byText('button', '驳回…', host).click()
    await waitFor(dialog)
    dialogOk().click()
    await new Promise(r => setTimeout(r, 50))
    expect(calls).toHaveLength(0)
    expect(dialog()).toBeTruthy() // 弹窗还在
    type($('textarea[name="reason"]', dialog()), '漏了 app 仓库')
    dialogOk().click()
    await waitFor(() => calls.length === 1)
    expect(calls[0]).toEqual(['tasks/T-0001/reject', { reason: '漏了 app 仓库' }])
  })

  it('详情：子任务（状态、承办、关卡、产物）、简报、事件（驳回理由）', async () => {
    const { host } = await mountTasks()
    byText('button', '详情', $$('tbody tr', host)[1]).click()
    await waitFor(() => $('.task-brief', host))
    const text = host.textContent
    for (const s of ['T-0002.1', '定位分析', 'bot:dev-1', 'T-0002.1/doc@v2', '1 / 3 个子任务完成', '# 目标', '子任务完成', '计划被驳回', '理由：漏了仓库']) expect(text).toContain(s)
    expect($$('.task-detail tbody tr', host)).toHaveLength(3)
  })

  it('人工关卡：doc 产物有「放行关卡」按钮（点了才 POST）；plan 产物提示去「文件」页确认', async () => {
    const { host, calls } = await mountTasks()
    byText('button', '详情', $$('tbody tr', host)[1]).click()
    await waitFor(() => $('.task-brief', host))
    const rows = $$('.task-detail tbody tr', host)
    expect(byText('button', '放行关卡…', rows[1])).toBeTruthy()
    expect(byText('button', '放行关卡…', rows[2])).toBeFalsy()
    expect(rows[2].textContent).toContain('在「文件」页确认这份方案')
    expect(byText('button', '放行关卡…', rows[0])).toBeFalsy()
    byText('button', '放行关卡…', rows[1]).click()
    await waitFor(dialog)
    dialogOk().click()
    await waitFor(() => calls.length === 1)
    expect(calls[0]).toEqual(['tasks/T-0002/gates/T-0002.2/confirm', {}])
  })

  it('失败或被取消的子任务有「重试…」：点了才 POST 到 children/:id/retry', async () => {
    const { ctx, calls } = makeCtx()
    const d = { ...detail2, children: [kid({ id: 'T-0002.1', state: 'failed' }), kid({ id: 'T-0002.2', title: '评审', state: 'cancelled' }), kid({ id: 'T-0002.3', state: 'running' })] }
    const orig = ctx.api.get
    ctx.api.get = async p => (p.startsWith('tasks/T-0002') ? d : orig(p))
    const host = document.createElement('div')
    document.body.append(host)
    tasks.mount(ctx, host)
    await waitFor(() => $('table.data', host))
    byText('button', '详情', $$('tbody tr', host)[1]).click()
    await waitFor(() => $('.task-brief', host))
    const rows = $$('.task-detail tbody tr', host)
    expect(byText('button', '重试…', rows[0])).toBeTruthy()
    expect(byText('button', '重试…', rows[1])).toBeTruthy()
    expect(byText('button', '重试…', rows[2])).toBeFalsy()
    byText('button', '重试…', rows[1]).click()
    await waitFor(dialog)
    dialogOk().click()
    await waitFor(() => calls.length === 1)
    expect(calls[0]).toEqual(['tasks/T-0002/children/T-0002.2/retry', {}])
  })

  it('没有任务时给一句引导', async () => {
    const { ctx } = makeCtx()
    ctx.api.get = async () => ({ tasks: [] })
    const host = document.createElement('div')
    document.body.append(host)
    tasks.mount(ctx, host)
    await waitFor(() => $('.empty', host))
    expect(host.textContent).toContain('还没有任务')
  })

  it('任务名里的标签只当文字显示（不会变成 HTML）', async () => {
    const { ctx } = makeCtx()
    ctx.api.get = async () => ({ tasks: [{ ...T2, title: '<img src=x onerror=alert(1)>' }] })
    const host = document.createElement('div')
    document.body.append(host)
    tasks.mount(ctx, host)
    await waitFor(() => $('table.data', host))
    expect($('img', host)).toBeNull()
    expect(host.textContent).toContain('<img src=x')
  })
})

describe('流程模板页', () => {
  it('只读：列出每个模板的步骤、角色、产物、必需、关卡、按仓库拆、要等谁', async () => {
    const templates = [{ id: 'b-feature', name: 'B 端需求', steps: [{ id: 'tech', title: '技术方案', role: 'design', artifact: 'plan', required: true, gate: 'human' }, { id: 'dev', title: '按仓库开发', role: 'dev', artifact: 'mr', required: true, gate: 'auto', perRepo: true, after: ['tech'] }, { id: 'opt', title: '可选步骤', role: 'dev', artifact: 'doc', required: false, gate: 'auto' }] }]
    const { ctx } = makeCtx({ templates: { templates } })
    const host = document.createElement('div')
    document.body.append(host)
    taskTemplates.mount(ctx, host)
    await waitFor(() => $('table.data', host))
    const text = host.textContent
    for (const s of ['B 端需求', 'b-feature', '技术方案', '设计', '方案', '人工确认', '按仓库', '要等', '可选']) expect(text).toContain(s)
    const dev = $$('tbody tr', host)[1]
    expect(dev.textContent).toContain('技术方案') // 要等：技术方案
    expect($$('button', host)).toHaveLength(0) // 只读：没有任何按钮
  })
  it('没有模板：给一句话', async () => {
    const { ctx } = makeCtx()
    const host = document.createElement('div')
    document.body.append(host)
    taskTemplates.mount(ctx, host)
    await waitFor(() => $('.empty', host))
    expect(host.textContent).toContain('没有流程模板')
  })
})
