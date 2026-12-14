import { describe, expect, it } from 'vitest'
import { BUILTIN_TEMPLATES } from '../src/collab/templates.ts'
import { api, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'

const adm = (rig: Rig, token: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown) => api(rig, method, `/admin/v1/${path}`, { token, ...(body !== undefined ? { body } : {}) })

async function setup() {
  const rig = await startRig()
  const botToken = await rig.add('wang-pm', 'product', 'local', 'lilei')
  const admin = (await rig.m.adminTokens.create('lilei')).token
  const admin2 = (await rig.m.adminTokens.create('zhangsan')).token
  return { rig, botToken, admin, admin2 }
}

const flow = (over: Record<string, unknown> = {}): Record<string, any> => ({
  name: '资料流程',
  description: '先收集，再评审',
  steps: [
    { id: 'collect', title: '资料收集', role: 'dev', artifact: 'doc', required: true, gate: 'auto' },
    { id: 'review', title: '结论评审', role: 'review', artifact: 'doc', required: true, gate: 'human', after: ['collect'] }
  ],
  baseUpdatedAt: null,
  ...over
})

const listOf = async (rig: Rig, token: string) => ((await adm(rig, token, 'GET', 'task-templates')).body.templates as Array<Record<string, any>>)
const find = async (rig: Rig, token: string, id: string) => (await listOf(rig, token)).find(t => t.id === id)!

describe('GET /task-templates：内置四个 + 状态字段', () => {
  it('每个模板带 builtin / modified / enabled / usedBy / updatedAt / updatedBy；还给出能选的角色和产物类型', async () => {
    const { rig, admin } = await setup()
    const r = await adm(rig, admin, 'GET', 'task-templates')
    expect(r.status).toBe(200)
    expect(r.body.templates.map((t: { id: string }) => t.id)).toEqual(['b-feature', 'c-feature', 'bugfix', 'research'])
    for (const t of r.body.templates) expect(t).toMatchObject({ builtin: true, modified: false, enabled: true, usedBy: 0, updatedAt: null, updatedBy: null })
    expect(r.body.templates[0].steps.map((s: { id: string }) => s.id)).toEqual(['cases', 'tech', 'eval', 'dev'])
    expect(r.body.roles).toEqual(['requirement', 'design', 'dev', 'review'])
    expect(r.body.artifacts).toEqual(expect.arrayContaining(['doc', 'mr', 'plan']))
  })

  it('不是管理员不能看也不能改（bot 令牌、没有令牌：401 / 403）', async () => {
    const { rig, botToken, admin } = await setup()
    for (const token of [botToken, undefined]) {
      for (const [method, path] of [['GET', 'task-templates'], ['PUT', 'task-templates/my-flow'], ['POST', 'task-templates/bugfix/disable'], ['POST', 'task-templates/bugfix/restore'], ['DELETE', 'task-templates/my-flow']] as const) {
        const r = await api(rig, method, `/admin/v1/${path}`, { ...(token ? { token } : {}), ...(method === 'PUT' ? { body: flow() } : {}) })
        expect([401, 403], `${method} ${path}`).toContain(r.status)
      }
    }
    expect((await listOf(rig, admin)).length).toBe(4)
  })
})

describe('PUT /task-templates/:id：新建、保存、校验', () => {
  it('新建自建模板：出现在列表里（builtin=false，启用，谁什么时候建的）；总管能用它交计划', async () => {
    const { rig, admin } = await setup()
    const r = await adm(rig, admin, 'PUT', 'task-templates/doc-flow', flow({ create: true }))
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ ok: true, changed: true, created: true, template: { id: 'doc-flow', name: '资料流程', builtin: false, modified: false, enabled: true, usedBy: 0, updatedBy: 'lilei', description: '先收集，再评审' } })
    expect(r.body.template.updatedAt).toEqual(expect.any(String))
    expect((await listOf(rig, admin)).map(t => t.id)).toEqual(['b-feature', 'c-feature', 'bugfix', 'research', 'doc-flow'])
    const task = await rig.m.tasks.create({ title: '写个调研', lead: 'lead-1', createdBy: 'person:alice' })
    const planned = await rig.m.tasks.submitPlan('lead-1', { taskId: task.id, template: 'doc-flow', repos: [], steps: [{ stepId: 'collect', include: true }, { stepId: 'review', include: true }], summary: 's' })
    expect(planned.plan!.steps!.map(s => s.key)).toEqual(['collect', 'review'])
    expect((await find(rig, admin, 'doc-flow')).usedBy).toBe(1)
  })

  const bad: Array<[string, (b: Record<string, any>) => void, string]> = [
    ['编号大写', b => void (b.id = 'Doc-Flow'), 'id'],
    ['名称为空', b => void (b.name = '   '), 'name'],
    ['名称超过 40 字', b => void (b.name = '名'.repeat(41)), 'name'],
    ['步骤为空', b => void (b.steps = []), 'steps'],
    ['步骤超过 20 个', b => void (b.steps = Array.from({ length: 21 }, (_, i) => ({ id: `s${i}`, title: `步${i}`, role: 'dev', artifact: 'doc', required: true, gate: 'auto' }))), 'steps'],
    ['步骤编号重复', b => void (b.steps[1].id = 'collect'), 'steps.1.id'],
    ['要等的步骤不存在', b => void (b.steps[1].after = ['nope']), 'steps.1.after'],
    ['要等排在后面的步骤', b => void (b.steps[0].after = ['review']), 'steps.0.after'],
    ['角色不在目录里', b => void (b.steps[0].role = 'boss'), 'steps.0.role'],
    ['产物不是合法类型', b => void (b.steps[0].artifact = 'photo'), 'steps.0.artifact'],
    ['关卡不是 human / auto', b => void (b.steps[0].gate = 'manual'), 'steps.0.gate'],
    ['没有必需步骤', b => void b.steps.forEach((s: Record<string, unknown>) => (s.required = false)), 'steps'],
    ['按仓库拆的步骤产物不是 MR', b => void (b.steps[0].perRepo = true), 'steps.0.artifact']
  ]
  it.each(bad)('不合法被拒绝，并指出哪一处：%s', async (_name, mutate, path) => {
    const { rig, admin } = await setup()
    const body = flow()
    mutate(body)
    const id = path === 'id' ? 'Doc-Flow' : 'doc-flow'
    const r = await adm(rig, admin, 'PUT', `task-templates/${id}`, { ...body, id: undefined })
    expect(r.status, JSON.stringify(r.body)).toBe(400)
    expect(r.body.problems.map((p: { path: string }) => p.path)).toContain(path)
    expect((await listOf(rig, admin)).length).toBe(4) // 什么都没存
  })

  it('请求体里的编号和地址里的不一样：拒绝', async () => {
    const { rig, admin } = await setup()
    const r = await adm(rig, admin, 'PUT', 'task-templates/doc-flow', flow({ id: 'other-flow' }))
    expect(r.status).toBe(400)
    expect(r.body.problems[0].path).toBe('id')
  })

  it('名称、步骤名称里的控制字符和不可见字符被去掉；存下来的是干净的', async () => {
    const { rig, admin } = await setup()
    const body = flow({ name: '资\u200b料\n流\u202e程' })
    body.steps[0].title = '\u0000收\u00a0集'
    body.steps[1].title = '评\u200d审' // 零宽连接符留着（emoji 组合要用）
    const r = await adm(rig, admin, 'PUT', 'task-templates/doc-flow', body)
    expect(r.status).toBe(200)
    expect(r.body.template.name).toBe('资料流程')
    expect(r.body.template.steps[0].title).toBe('收 集') // 不换行空格变成普通空格，不是直接删掉
    expect(r.body.template.steps[1].title).toBe('评\u200d审')
  })

  it('没改什么再保存：changed=false，不写审计、不动修改时间', async () => {
    const { rig, admin } = await setup()
    const first = await adm(rig, admin, 'PUT', 'task-templates/doc-flow', flow())
    const again = await adm(rig, admin, 'PUT', 'task-templates/doc-flow', flow({ baseUpdatedAt: first.body.template.updatedAt }))
    expect(again.body).toMatchObject({ changed: false, created: false })
    expect(again.body.template.updatedAt).toBe(first.body.template.updatedAt)
    const rows = ((await rig.m.audit.read()) as unknown as Array<Record<string, any>>).filter(e => e.section === 'task-templates')
    expect(rows).toHaveLength(1)
  })
})

describe('409：两个人同时改，不互相覆盖', () => {
  it('B 先保存了，A 带着旧的 baseUpdatedAt 再保存 → 409，B 的修改还在', async () => {
    const { rig, admin, admin2 } = await setup()
    const created = await adm(rig, admin, 'PUT', 'task-templates/doc-flow', flow())
    const seen = created.body.template.updatedAt // A、B 都打开了编辑页，看到的是这个
    rig.clock.ms += 60_000
    const b = await adm(rig, admin2, 'PUT', 'task-templates/doc-flow', flow({ name: 'B 改的名字', baseUpdatedAt: seen }))
    expect(b.status).toBe(200)
    expect(b.body.template.updatedBy).toBe('zhangsan')
    const a = await adm(rig, admin, 'PUT', 'task-templates/doc-flow', flow({ name: 'A 改的名字', baseUpdatedAt: seen }))
    expect(a.status).toBe(409)
    expect(a.body.error).toBe('conflict')
    expect(a.body.message).toContain('别人')
    expect((await find(rig, admin, 'doc-flow')).name).toBe('B 改的名字')
    // 刷新后带新的时间再改就行
    const fresh = await adm(rig, admin, 'PUT', 'task-templates/doc-flow', flow({ name: 'A 改的名字', baseUpdatedAt: b.body.template.updatedAt }))
    expect(fresh.status).toBe(200)
  })

  it('已有的模板不带 baseUpdatedAt 也算对不上；新建时别人已经建了同编号 → 409；改的时候别人删了 → 409', async () => {
    const { rig, admin, admin2 } = await setup()
    await adm(rig, admin, 'PUT', 'task-templates/doc-flow', flow())
    const { baseUpdatedAt: _drop, ...noBase } = flow()
    expect((await adm(rig, admin2, 'PUT', 'task-templates/doc-flow', noBase)).status).toBe(409)
    expect((await adm(rig, admin2, 'PUT', 'task-templates/doc-flow', flow({ name: '又建一个' }))).status).toBe(409) // 新建（base=null）撞上已有的
    const seen = (await find(rig, admin, 'doc-flow')).updatedAt
    await adm(rig, admin2, 'DELETE', 'task-templates/doc-flow')
    expect((await adm(rig, admin, 'PUT', 'task-templates/doc-flow', flow({ baseUpdatedAt: seen }))).status).toBe(409)
  })

  it('内置模板没人动过：updatedAt 是 null，baseUpdatedAt 写 null 就能保存；保存后别人再拿 null 来存就 409', async () => {
    const { rig, admin, admin2 } = await setup()
    const b = (await find(rig, admin, 'bugfix')) as Record<string, any>
    const edit = (title: string, base: string | null) => ({ id: 'bugfix', name: b.name, steps: b.steps.map((s: Record<string, unknown>) => (s.id === 'analysis' ? { ...s, title } : s)), baseUpdatedAt: base })
    expect((await adm(rig, admin, 'PUT', 'task-templates/bugfix', edit('先定位一下', null))).status).toBe(200)
    expect((await adm(rig, admin2, 'PUT', 'task-templates/bugfix', edit('别人的改法', null))).status).toBe(409)
  })
})

describe('内置模板：能改、显示已修改、能恢复、不能删', () => {
  const edited = async (rig: Rig, admin: string) => {
    const b = await find(rig, admin, 'bugfix')
    const steps = b.steps.map((s: Record<string, unknown>) => (s.id === 'analysis' ? { ...s, title: '先定位一下', required: true } : s))
    return adm(rig, admin, 'PUT', 'task-templates/bugfix', { id: 'bugfix', name: 'Bug 修复（我们的）', steps, baseUpdatedAt: b.updatedAt, reason: '定位分析改成必需' })
  }

  it('改了以后 modified=true、builtin=true，总管用到的就是改过的版本', async () => {
    const { rig, admin } = await setup()
    const r = await edited(rig, admin)
    expect(r.status).toBe(200)
    expect(r.body.template).toMatchObject({ id: 'bugfix', builtin: true, modified: true, name: 'Bug 修复（我们的）', updatedBy: 'lilei' })
    const eff = (await rig.m.tasks.view('lead-1', (await rig.m.tasks.create({ title: 'x', lead: 'lead-1', createdBy: 'person:a' })).id)).templates!
    expect(eff.find(t => t.id === 'bugfix')!.steps[0]).toMatchObject({ title: '先定位一下', required: true })
  })

  it('恢复内置：内容回到内置的样子，modified=false；已经是内置的再恢复 = 什么都没发生', async () => {
    const { rig, admin } = await setup()
    await edited(rig, admin)
    const r = await adm(rig, admin, 'POST', 'task-templates/bugfix/restore', {})
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ ok: true, changed: true, template: { id: 'bugfix', modified: false, name: 'Bug 修复' } })
    const now = await find(rig, admin, 'bugfix')
    expect(JSON.stringify(now.steps)).toBe(JSON.stringify(BUILTIN_TEMPLATES.find(t => t.id === 'bugfix')!.steps))
    expect((await adm(rig, admin, 'POST', 'task-templates/bugfix/restore', {})).body.changed).toBe(false)
    expect((await adm(rig, admin, 'POST', 'task-templates/research/restore', {})).body.changed).toBe(false)
  })

  it('把改过的内容手工改回和内置一样，也算没有修改（modified=false）', async () => {
    const { rig, admin } = await setup()
    const first = await edited(rig, admin)
    const orig = BUILTIN_TEMPLATES.find(t => t.id === 'bugfix')!
    const back = await adm(rig, admin, 'PUT', 'task-templates/bugfix', { id: 'bugfix', name: orig.name, steps: orig.steps, baseUpdatedAt: first.body.template.updatedAt })
    expect(back.body.template).toMatchObject({ modified: false, builtin: true })
  })

  it('内置模板不能删（409）；自建模板不能「恢复内置」（409）；不存在的 404', async () => {
    const { rig, admin } = await setup()
    const del = await adm(rig, admin, 'DELETE', 'task-templates/b-feature')
    expect(del.status).toBe(409)
    expect(del.body.message).toContain('内置')
    expect((await listOf(rig, admin)).length).toBe(4)
    await adm(rig, admin, 'PUT', 'task-templates/doc-flow', flow())
    expect((await adm(rig, admin, 'POST', 'task-templates/doc-flow/restore', {})).status).toBe(409)
    expect((await adm(rig, admin, 'POST', 'task-templates/nope/restore', {})).status).toBe(404)
    expect((await adm(rig, admin, 'DELETE', 'task-templates/nope')).status).toBe(404)
    expect((await adm(rig, admin, 'POST', 'task-templates/nope/disable', {})).status).toBe(404)
  })
})

describe('启用 / 停用', () => {
  it('停用后：列表里 enabled=false；总管交计划选它 → TEMPLATE_DISABLED，task_get 的清单里没有它；启用后恢复', async () => {
    const { rig, admin } = await setup()
    const off = await adm(rig, admin, 'POST', 'task-templates/research/disable', {})
    expect(off.body).toMatchObject({ ok: true, changed: true, template: { id: 'research', enabled: false, builtin: true, modified: false, updatedBy: 'lilei' } })
    const task = await rig.m.tasks.create({ title: '调研', lead: 'lead-1', createdBy: 'person:alice' })
    const steps = [{ stepId: 'collect', include: true }, { stepId: 'analyze', include: true }, { stepId: 'conclude', include: true }]
    await expect(rig.m.tasks.submitPlan('lead-1', { taskId: task.id, template: 'research', repos: [], steps, summary: 's' })).rejects.toMatchObject({ code: 'TEMPLATE_DISABLED' })
    expect((await rig.m.tasks.view('lead-1', task.id)).templates!.map(t => t.id)).not.toContain('research')
    const on = await adm(rig, admin, 'POST', 'task-templates/research/enable', {})
    expect(on.body.template.enabled).toBe(true)
    expect((await rig.m.tasks.submitPlan('lead-1', { taskId: task.id, template: 'research', repos: [], steps, summary: 's' })).state).toBe('awaiting_confirm')
  })

  it('已经交了计划的任务，模板后来被停用：照常确认', async () => {
    const { rig, admin } = await setup()
    const task = await rig.m.tasks.create({ title: '调研', lead: 'lead-1', createdBy: 'person:alice' })
    const planned = await rig.m.tasks.submitPlan('lead-1', { taskId: task.id, template: 'research', repos: [], steps: [{ stepId: 'collect', include: true }, { stepId: 'analyze', include: true }, { stepId: 'conclude', include: true }], summary: 's' })
    await adm(rig, admin, 'POST', 'task-templates/research/disable', {})
    const confirmed = await rig.m.tasks.confirm(task.id, 'lilei', planned.plan!.hash!, { admin: true })
    expect(confirmed.state).toBe('running')
  })

  it('停用状态在编辑、恢复内置之后还保留；重复停用 changed=false', async () => {
    const { rig, admin } = await setup()
    await adm(rig, admin, 'POST', 'task-templates/bugfix/disable', {})
    expect((await adm(rig, admin, 'POST', 'task-templates/bugfix/disable', {})).body.changed).toBe(false)
    const b = await find(rig, admin, 'bugfix')
    const saved = await adm(rig, admin, 'PUT', 'task-templates/bugfix', { id: 'bugfix', name: '改名了', steps: b.steps, baseUpdatedAt: b.updatedAt })
    expect(saved.body.template).toMatchObject({ enabled: false, modified: true, name: '改名了' })
    const restored = await adm(rig, admin, 'POST', 'task-templates/bugfix/restore', {})
    expect(restored.body.template).toMatchObject({ enabled: false, modified: false, name: 'Bug 修复' })
  })

  it('自建模板也能停用、启用', async () => {
    const { rig, admin } = await setup()
    await adm(rig, admin, 'PUT', 'task-templates/doc-flow', flow())
    expect((await adm(rig, admin, 'POST', 'task-templates/doc-flow/disable', {})).body.template.enabled).toBe(false)
    expect((await adm(rig, admin, 'POST', 'task-templates/doc-flow/enable', {})).body.template.enabled).toBe(true)
  })
})

describe('删除自建模板', () => {
  it('有任务正在用也能删：计划里存着模板快照，任务照常往下走', async () => {
    const { rig, admin } = await setup()
    await adm(rig, admin, 'PUT', 'task-templates/doc-flow', flow())
    const task = await rig.m.tasks.create({ title: '写个调研', lead: 'lead-1', createdBy: 'person:alice' })
    const planned = await rig.m.tasks.submitPlan('lead-1', { taskId: task.id, template: 'doc-flow', repos: [], steps: [{ stepId: 'collect', include: true }, { stepId: 'review', include: true }], summary: 's' })
    expect((await find(rig, admin, 'doc-flow')).usedBy).toBe(1)
    const del = await adm(rig, admin, 'DELETE', 'task-templates/doc-flow')
    expect(del.body).toEqual({ ok: true, removed: 'doc-flow' })
    expect((await listOf(rig, admin)).map(t => t.id)).toEqual(['b-feature', 'c-feature', 'bugfix', 'research'])
    const detail = (await adm(rig, admin, 'GET', `tasks/${task.id}`)).body
    expect(detail.task.plan.snapshot).toMatchObject({ id: 'doc-flow', name: '资料流程' })
    expect((await rig.m.tasks.confirm(task.id, 'lilei', planned.plan!.hash!, { admin: true })).state).toBe('running')
    expect((await rig.m.tasks.children(task.id)).map(k => k.title)).toEqual(['资料收集', '结论评审'])
  })

  it('新任务不能再选已删除的模板（UNKNOWN_TEMPLATE）', async () => {
    const { rig, admin } = await setup()
    await adm(rig, admin, 'PUT', 'task-templates/doc-flow', flow())
    await adm(rig, admin, 'DELETE', 'task-templates/doc-flow')
    const task = await rig.m.tasks.create({ title: 'x', lead: 'lead-1', createdBy: 'person:alice' })
    await expect(rig.m.tasks.submitPlan('lead-1', { taskId: task.id, template: 'doc-flow', repos: [], steps: [{ stepId: 'collect', include: true }], summary: 's' })).rejects.toMatchObject({ code: 'UNKNOWN_TEMPLATE' })
  })
})

describe('审计：记改前改后的摘要和理由，不记正文', () => {
  it('每种改动一条 admin.settings.updated（section = task-templates）：操作人、动作、改前改后的名称 / 步骤数 / 是否启用 / 指纹、理由；没有步骤标题和说明', async () => {
    const { rig, admin } = await setup()
    const created = await adm(rig, admin, 'PUT', 'task-templates/doc-flow', flow({ name: '资料流程', description: '独特说明文字XYZ' }))
    const body = flow({ name: '资料流程二', description: '独特说明文字XYZ', baseUpdatedAt: created.body.template.updatedAt, reason: '加评审' })
    body.steps.push({ id: 'ship', title: '独特步骤名ABC', role: 'dev', artifact: 'doc', required: false, gate: 'auto' })
    await adm(rig, admin, 'PUT', 'task-templates/doc-flow', body)
    await adm(rig, admin, 'POST', 'task-templates/doc-flow/disable', { reason: '先停一下' })
    await adm(rig, admin, 'POST', 'task-templates/bugfix/disable', {})
    await adm(rig, admin, 'POST', 'task-templates/bugfix/enable', {})
    await adm(rig, admin, 'DELETE', 'task-templates/doc-flow')
    const rows = ((await rig.m.audit.read()) as unknown as Array<Record<string, any>>).filter(e => e.kind === 'admin.settings.updated' && e.section === 'task-templates')
    expect(rows.map(e => `${e.action}:${e.id}`)).toEqual(['create:doc-flow', 'save:doc-flow', 'disable:doc-flow', 'disable:bugfix', 'enable:bugfix', 'delete:doc-flow'])
    expect(rows[1]).toMatchObject({ admin: 'lilei', reason: '加评审', before: { name: '资料流程', steps: 2, enabled: true }, after: { name: '资料流程二', steps: 3, enabled: true } })
    expect(rows[1]!.before.digest).not.toBe(rows[1]!.after.digest)
    expect(rows[0]).toMatchObject({ before: null, after: { steps: 2 } })
    expect(rows[2]).toMatchObject({ reason: '先停一下', after: { enabled: false } })
    expect(rows[5]).toMatchObject({ after: null })
    const text = JSON.stringify(rows)
    for (const secret of ['独特说明文字XYZ', '独特步骤名ABC', '资料收集', '结论评审']) expect(text).not.toContain(secret)
  })

  it('理由超过 300 字被拒绝', async () => {
    const { rig, admin } = await setup()
    const r = await adm(rig, admin, 'PUT', 'task-templates/doc-flow', flow({ reason: '理'.repeat(301) }))
    expect(r.status).toBe(400)
  })
})

describe('新建 / 复制不会覆盖已有的模板：create=true 撞上已有编号 → 409 TEMPLATE_EXISTS', () => {
  const untouched = async (rig: Rig, admin: string, id: string) => JSON.stringify(await find(rig, admin, id))

  it('编号撞上没改过的内置模板：409，内置模板原样（内容、修改时间都没变）', async () => {
    const { rig, admin } = await setup()
    const before = await untouched(rig, admin, 'b-feature')
    const r = await adm(rig, admin, 'PUT', 'task-templates/b-feature', flow({ name: '想偷偷覆盖', create: true }))
    expect(r.status).toBe(409)
    expect(r.body.message).toContain('已经被占用')
    expect(await untouched(rig, admin, 'b-feature')).toBe(before)
    expect((await find(rig, admin, 'b-feature')).updatedAt).toBeNull()
  })

  it('编号撞上改过的内置模板：409，已经改好的内容还在', async () => {
    const { rig, admin } = await setup()
    const b = await find(rig, admin, 'bugfix')
    await adm(rig, admin, 'PUT', 'task-templates/bugfix', { id: 'bugfix', name: '我们改过的', steps: b.steps, baseUpdatedAt: null })
    const before = await untouched(rig, admin, 'bugfix')
    // 就算带的 baseUpdatedAt 正好对上，create=true 也不能当编辑
    const r = await adm(rig, admin, 'PUT', 'task-templates/bugfix', flow({ create: true, baseUpdatedAt: (await find(rig, admin, 'bugfix')).updatedAt }))
    expect(r.status).toBe(409)
    expect(await untouched(rig, admin, 'bugfix')).toBe(before)
  })

  it('编号撞上自建模板：409，自建模板原样', async () => {
    const { rig, admin } = await setup()
    await adm(rig, admin, 'PUT', 'task-templates/doc-flow', flow({ create: true }))
    const before = await untouched(rig, admin, 'doc-flow')
    const r = await adm(rig, admin, 'PUT', 'task-templates/doc-flow', flow({ name: '又来一个', create: true }))
    expect(r.status).toBe(409)
    expect(await untouched(rig, admin, 'doc-flow')).toBe(before)
  })

  it('编辑和新建各走各的：没撞上的编号 create=true 照常建；编辑已有的（不带 create）还是看 baseUpdatedAt；create 写成别的值 → 400', async () => {
    const { rig, admin } = await setup()
    expect((await adm(rig, admin, 'PUT', 'task-templates/fresh-flow', flow({ create: true }))).status).toBe(200)
    const cur = await find(rig, admin, 'fresh-flow')
    rig.clock.ms += 60_000 // 时间走了，旧的 updatedAt 才会和新的不一样
    expect((await adm(rig, admin, 'PUT', 'task-templates/fresh-flow', flow({ name: '改名', baseUpdatedAt: cur.updatedAt }))).status).toBe(200)
    expect((await adm(rig, admin, 'PUT', 'task-templates/fresh-flow', flow({ name: '改名二', baseUpdatedAt: cur.updatedAt }))).status).toBe(409) // 旧的时间
    expect((await adm(rig, admin, 'PUT', 'task-templates/other-flow', flow({ create: 'yes' }))).status).toBe(400)
  })
})
