import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { copyId } from '../public/js/views/task-templates.js'
import { layoutFlow } from '../public/js/views/task-template-flow.js'
import { checkDraft, diffDrafts, toDraft } from '../public/js/views/task-template-model.js'
import { $, $$, byText, dialog, dialogOk, startEnv, type, waitFor } from './helpers.mjs'

let env
beforeEach(async () => {
  env = await startEnv()
  await env.login()
})
afterEach(() => env.close())

const toast = () => $('.toasts')?.textContent ?? ''
const puts = () => env.fake.requests.filter(r => r.method === 'PUT' && r.path.includes('/task-templates/')).map(r => ({ ...r, body: JSON.parse(r.body) }))
const calls = (method, part) => env.fake.requests.filter(r => r.method === method && r.path.includes(part))
const card = id => $(`.tpl-card[data-template="${id}"]`)
const rows = () => $$('.tpl-step')
const bar = () => $('.save-dock') // 和设置页（1.1.3）同一个保存栏
const saveBtn = () => $('[data-act="save"]', bar())
const api = () => env.app.ctx.api

async function openList() {
  await env.view('task-templates')
  await waitFor(() => $$('.tpl-card').length > 0)
}
/** 切到 #/task-templates/<编号>（页面的 data-view 还是 task-templates，所以不用 env.view）。 */
async function goto(path) {
  env.app.navigate(path)
  await waitFor(() => $('.view-body[data-view="task-templates"]') && !$('.loading', $('.view-body[data-view="task-templates"]')))
}
async function openEditor(id) {
  await goto(`task-templates/${id}`)
  await waitFor(() => $('.tpl-edit .tpl-step'))
}
const visible = el => el && !el.hidden

describe('流程模板页：列表', () => {
  it('每个模板一张卡片：名称、编号、步骤数、启用 / 内置标签、用过几次、还没人改过、一行小流程图；右上角有「新建模板」', async () => {
    await openList()
    expect($$('.tpl-card').map(c => c.dataset.template)).toEqual(['b-feature', 'c-feature', 'bugfix', 'research'])
    const b = card('b-feature')
    const text = b.textContent
    for (const s of ['B 端需求', 'b-feature', '内置', '启用中', '4 个步骤', '用过 3 次', '还没人改过']) expect(text).toContain(s)
    expect(card('c-feature').textContent).toContain('还没用过')
    const steps = $$('.tpl-mini-step', b).map(x => x.textContent)
    expect(steps.slice(0, 3)).toEqual(['测试用例', '技术方案', '方案评审'])
    expect($('.tpl-mini-fork', b).textContent).toContain('仓库 A') // 按仓库拆的步骤画成分叉
    expect($$('.tpl-mini-fork .tpl-mini-step', b)).toHaveLength(2)
    expect($$('.tpl-mini-step.human', b)).toHaveLength(2) // 技术方案、方案评审是人工关卡
    expect($('.page-head-actions a', document).textContent).toBe('新建模板')
    expect($('.page-head-actions a', document).getAttribute('href')).toBe('#/task-templates/new')
  })

  it('卡片上的按钮：内置模板有 编辑 / 复制 / 停用，没有删除、也没有恢复内置（没改过）', async () => {
    await openList()
    const labels = $$('.tpl-actions > *', card('b-feature')).map(x => x.textContent)
    expect(labels).toEqual(['编辑', '复制…', '停用…'])
    expect($('.tpl-actions a', card('b-feature')).getAttribute('href')).toBe('#/task-templates/b-feature')
  })

  it('小数字：模板数、启用中、已停用、内置里改过的', async () => {
    await openList()
    const tiles = $$('.stat-tile').map(t => t.textContent)
    expect(tiles).toEqual(['4模板', '4启用中', '0已停用', '0内置里改过的'])
  })

  it('停用：弹确认（说明影响），确认后卡片变灰、标签变「已停用」、按钮变「启用」；再启用回来', async () => {
    await openList()
    byText('button', '停用…', card('research')).click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('已经在跑的任务')
    type($('textarea[name="reason"]', dialog()), '先不用')
    dialogOk().click()
    await waitFor(() => card('research').classList.contains('off'))
    expect(calls('POST', '/task-templates/research/disable')[0].body).toBe(JSON.stringify({ reason: '先不用' }))
    expect(card('research').textContent).toContain('已停用')
    expect(byText('button', '启用', card('research'))).toBeTruthy()
    expect($$('.stat-tile').map(t => t.textContent)).toContain('1已停用')
    byText('button', '启用', card('research')).click()
    await waitFor(dialog)
    dialogOk().click()
    await waitFor(() => !card('research').classList.contains('off'))
    expect(card('research').textContent).toContain('启用中')
  })

  it('复制：编号自动填好、名称带「副本」，确认后建出新的自建模板并跳到编辑页；自建模板有删除，没有恢复内置', async () => {
    await openList()
    byText('button', '复制…', card('b-feature')).click()
    await waitFor(dialog)
    expect($('input[name="id"]', dialog()).value).toBe('b-feature-copy')
    expect($('input[name="name"]', dialog()).value).toBe('B 端需求 副本')
    dialogOk().click()
    await waitFor(() => puts().length === 1)
    expect(puts()[0].path).toContain('/task-templates/b-feature-copy')
    expect(puts()[0].body).toMatchObject({ name: 'B 端需求 副本', baseUpdatedAt: null, create: true })
    expect(puts()[0].body.steps).toHaveLength(4)
    await waitFor(() => location.hash === '#/task-templates/b-feature-copy')
    await waitFor(() => $('.tpl-edit .tpl-step'))
    expect($('#tpl-id').value).toBe('b-feature-copy')
    await openList()
    expect(card('b-feature-copy').textContent).toContain('自建')
    expect($$('.tpl-actions > *', card('b-feature-copy')).map(x => x.textContent)).toEqual(['编辑', '复制…', '停用…', '删除…'])
  })

  it('复制时把编号改成已有的（内置、自建都一样）：弹窗里说编号被占用，什么都不覆盖', async () => {
    await api().put('task-templates/my-flow', { name: '我的流程', steps: [{ id: 'a', title: '资料', role: 'dev', artifact: 'doc', required: true, gate: 'auto' }], baseUpdatedAt: null, create: true })
    await openList()
    for (const taken of ['research', 'my-flow']) {
      byText('button', '复制…', card('bugfix')).click()
      await waitFor(dialog)
      type($('input[name="id"]', dialog()), taken)
      dialogOk().click()
      await waitFor(() => $('.form-error', dialog()).textContent.includes('已经被占用'))
      dialog().querySelector('button[type="button"]').click()
      await waitFor(() => !dialog())
    }
    expect(puts().filter(p => p.path.includes('/research') || p.body.name?.includes('副本'))).toHaveLength(0) // 一个请求都没发出去
    const t = (await api().get('task-templates')).templates
    expect(t.find(x => x.id === 'research').updatedAt).toBeNull()
    expect(t.find(x => x.id === 'my-flow').name).toBe('我的流程')
  })

  it('复制时编号留空：自动生成；编号不合法：弹窗里报错，不建', async () => {
    await openList()
    byText('button', '复制…', card('bugfix')).click()
    await waitFor(dialog)
    type($('input[name="id"]', dialog()), 'Bad ID')
    dialogOk().click()
    await waitFor(() => $('.form-error', dialog()).textContent.includes('编号'))
    expect(dialog()).toBeTruthy()
    type($('input[name="id"]', dialog()), '')
    dialogOk().click()
    await waitFor(() => puts().length === 2)
    expect(puts().at(-1).path).toContain('/task-templates/bugfix-copy')
  })

  it('删除自建模板：要输入编号确认；内置模板没有删除', async () => {
    await api().put('task-templates/my-flow', { name: '我的流程', steps: [{ id: 'a', title: '资料', role: 'dev', artifact: 'doc', required: true, gate: 'auto' }], baseUpdatedAt: null })
    await openList()
    expect(card('my-flow')).toBeTruthy()
    byText('button', '删除…', card('my-flow')).click()
    await waitFor(dialog)
    expect(dialogOk().disabled).toBe(true)
    type($('input[name="__confirm"]', dialog()), 'my-flow')
    dialogOk().click()
    await waitFor(() => !card('my-flow'))
    expect(calls('DELETE', '/task-templates/my-flow')).toHaveLength(1)
  })

  it('恢复内置：改过的内置模板才有这个按钮；确认后内容回到内置、「已修改」标签消失', async () => {
    const t = (await api().get('task-templates')).templates.find(x => x.id === 'bugfix')
    await api().put('task-templates/bugfix', { ...t, name: 'Bug 修复（改了）', baseUpdatedAt: t.updatedAt })
    await openList()
    expect(card('bugfix').textContent).toContain('已修改')
    expect(card('bugfix').textContent).toContain('Bug 修复（改了）')
    expect(card('bugfix').textContent).toContain('最近由 demo-admin')
    byText('button', '恢复内置…', card('bugfix')).click()
    await waitFor(dialog)
    dialogOk().click()
    await waitFor(() => card('bugfix').textContent.includes('Bug 修复') && !card('bugfix').textContent.includes('已修改'))
    expect(card('bugfix').textContent).not.toContain('改了')
    expect(byText('button', '恢复内置…', card('bugfix'))).toBeFalsy()
  })

  it('名称里的标签只当文字显示', async () => {
    await api().put('task-templates/xss-flow', { name: '<img src=x onerror=alert(1)>', steps: [{ id: 'a', title: '<b>粗</b>', role: 'dev', artifact: 'doc', required: true, gate: 'auto' }], baseUpdatedAt: null })
    await openList()
    expect($('img', card('xss-flow'))).toBeNull()
    expect(card('xss-flow').textContent).toContain('<img src=x')
    expect($('b', card('xss-flow'))).toBeNull()
  })

  it('copyId：不和现有的重复，也不超过 40 个字符', () => {
    expect(copyId('a-flow', new Set())).toBe('a-flow-copy')
    expect(copyId('a-flow', new Set(['a-flow-copy']))).toBe('a-flow-copy-2')
    expect(copyId('x'.repeat(40), new Set()).length).toBe(40)
  })
})

describe('流程模板页：编辑页', () => {
  it('打开内置模板：名称、说明、步骤一行一行；编号不能改；每行有 角色 / 产物 / 必需 / 关卡 / 按仓库拆 / 要等；没改动时没有保存栏', async () => {
    await openEditor('b-feature')
    expect($('#tpl-name').value).toBe('B 端需求')
    expect($('#tpl-id').value).toBe('b-feature')
    expect($('#tpl-id').hasAttribute('readonly')).toBe(true)
    expect(rows()).toHaveLength(4)
    const dev = rows()[3]
    expect($('[data-field="title"]', dev).value).toBe('按仓库开发')
    expect($('[data-field="id"]', dev).value).toBe('dev')
    expect($('[data-field="role"]', dev).value).toBe('dev')
    expect($('[data-field="artifact"]', dev).value).toBe('mr')
    expect($('[data-field="required"]', dev).checked).toBe(true)
    expect($('[data-field="perRepo"]', dev).checked).toBe(true)
    expect($('.seg-btn[aria-checked="true"]', dev).textContent).toBe('自动')
    expect($$('.seg-btn[aria-checked="true"]', rows()[1]).map(b => b.textContent)).toEqual(['人工确认'])
    expect($$('input[type="checkbox"][data-target]', dev).filter(c => c.checked)).toHaveLength(3) // 要等：测试用例、技术方案、方案评审
    expect(visible(bar())).toBe(false)
    expect($('.tpl-layout').children).toHaveLength(2) // 左：表单；右：流程图
  })

  it('右边的流程图：按「要等」分层；按仓库拆的步骤展开成两路；人工关卡有菱形', async () => {
    await openEditor('b-feature')
    const g = $('.tpl-graph')
    expect($$('.tpl-g-node', g).map(n => n.dataset.key)).toEqual(['cases', 'tech', 'eval', 'dev@示例仓库 A', 'dev@示例仓库 B'])
    expect($$('.tpl-g-node.human', g).map(n => n.dataset.step)).toEqual(['tech', 'eval'])
    expect($$('.tpl-g-diamond', g)).toHaveLength(2)
    expect($$('.tpl-g-edge', g)).toHaveLength(7) // eval←tech 1 条，每个仓库的开发各等 cases / tech / eval 3 条
    expect(g.textContent).toContain('技术方案')
  })

  it('改了步骤名称：流程图马上跟着变；保存栏出现「改了 1 项」', async () => {
    await openEditor('b-feature')
    type($('[data-field="title"]', rows()[1]), '架构方案')
    expect($('.tpl-graph').textContent).toContain('架构方案')
    expect($('.tpl-graph').textContent).not.toContain('技术方案')
    expect(visible(bar())).toBe(true)
    expect($('.save-count', bar()).textContent).toBe('改了 1 项')
    // 别的步骤「要等」里的名字也跟着变
    expect(rows()[2].textContent).toContain('架构方案')
  })

  it('「要等」只能选前面的步骤：第一步没有可选的，第三步只有前两步', async () => {
    await openEditor('b-feature')
    expect(rows()[0].textContent).toContain('第一步，没有可等的步骤')
    expect($$('input[data-target]', rows()[0])).toHaveLength(0)
    expect($$('input[data-target]', rows()[2])).toHaveLength(2)
    expect($$('.tpl-after label', rows()[2]).map(l => l.textContent)).toEqual(['测试用例', '技术方案'])
    expect($$('input[data-target]', rows()[3])).toHaveLength(3)
    // 勾上「测试用例」：流程图多一条线
    const before = $$('.tpl-g-edge').length
    $('input[data-target]', rows()[2]).click()
    expect($$('.tpl-g-edge').length).toBe(before + 1)
  })

  it('下移 / 上移换顺序：没有牵连别的步骤时不打扰', async () => {
    await openEditor('b-feature')
    byText('button', '↓', rows()[0]).click() // 测试用例 下移一位：它和技术方案都没有要等的
    expect(rows().map(r => $('[data-field="id"]', r).value)).toEqual(['tech', 'cases', 'eval', 'dev'])
    expect(toast()).toBe('')
    expect($('.save-count', bar()).textContent).toBe('改了 1 项')
    expect($('[data-act="up"]', rows()[0]).disabled).toBe(true) // 第一行不能再上移
    expect($('[data-act="down"]', rows()[3]).disabled).toBe(true) // 最后一行不能再下移
    byText('button', '↑', rows()[1]).click()
    expect(rows().map(r => $('[data-field="id"]', r).value)).toEqual(['cases', 'tech', 'eval', 'dev'])
    expect(visible(bar())).toBe(false) // 换回来了，等于没改
  })

  it('换顺序后「要等」不再指向前面的步骤：自动去掉并提示，那一行不会留着看不见的错误', async () => {
    await openEditor('b-feature')
    byText('button', '↑', rows()[2]).click() // 方案评审（要等技术方案）上移到技术方案前面
    expect(rows().map(r => $('[data-field="id"]', r).value)).toEqual(['cases', 'eval', 'tech', 'dev'])
    await waitFor(() => toast().includes('已经去掉'))
    expect($$('input[data-target]', rows()[1]).filter(c => c.checked)).toHaveLength(0)
    expect($$('.tpl-step.invalid')).toHaveLength(0)
  })

  it('拖动换顺序：拖第一步的手柄，放到第三行上面', async () => {
    await openEditor('b-feature')
    const handle = $('.tpl-handle', rows()[0])
    handle.dispatchEvent(new Event('dragstart', { bubbles: true }))
    rows()[2].dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true }))
    rows()[2].dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }))
    handle.dispatchEvent(new Event('dragend', { bubbles: true }))
    expect(rows().map(r => $('[data-field="id"]', r).value)).toEqual(['tech', 'cases', 'eval', 'dev'])
    expect(visible(bar())).toBe(true)
    expect($('.save-count', bar()).textContent).toBe('改了 1 项')
  })

  it('加一步 / 删除这一步；删掉被别人要等的步骤，别人那条「要等」一起去掉；最后一步不能删', async () => {
    await openEditor('b-feature')
    byText('button', '＋ 加一步').click()
    expect(rows()).toHaveLength(5)
    expect($('[data-field="id"]', rows()[4]).value).toBe('step-5')
    expect(document.activeElement).toBe($('[data-field="title"]', rows()[4]))
    $('[data-act="delete"]', rows()[1]).click() // 删掉「技术方案」
    expect(rows().map(r => $('[data-field="id"]', r).value)).toEqual(['cases', 'eval', 'dev', 'step-5'])
    expect($$('input[data-target]', rows()[1]).filter(c => c.checked)).toHaveLength(0) // 方案评审原来要等技术方案
    expect($$('input[data-target]', rows()[2]).filter(c => c.checked)).toHaveLength(2) // 开发原来等 3 个，剩 2 个
    while (rows().length > 1) $('[data-act="delete"]', rows()[0]).click()
    expect($('[data-act="delete"]', rows()[0]).disabled).toBe(true)
  })

  it('标红：哪一行不合法，就在那一行下面说明；还有错误不能保存', async () => {
    await openEditor('b-feature')
    type($('[data-field="title"]', rows()[0]), '')
    expect(rows()[0].querySelector('.tpl-step-error').textContent).toContain('步骤名称不能为空')
    expect(rows()[0].classList.contains('invalid')).toBe(true)
    expect($('[data-field="title"]', rows()[0]).getAttribute('aria-invalid')).toBe('true')
    expect(rows()[1].querySelector('.tpl-step-error').textContent).toBe('')
    expect(saveBtn().disabled).toBe(true)
    expect($('.tpl-bar-msg', bar()).textContent).toContain('不合法')
    type($('[data-field="title"]', rows()[0]), '测试用例')
    expect(saveBtn().disabled).toBe(true) // 没有别的改动，所以灰着
    expect($$('.tpl-step.invalid')).toHaveLength(0)
  })

  it('各条规则都会标红：按仓库拆的产物必须是 MR、至少一个必需步骤、重复的编号、名称太长', async () => {
    await openEditor('research')
    const perRepo = $('[data-field="perRepo"]', rows()[0])
    perRepo.click()
    expect(rows()[0].querySelector('.tpl-step-error').textContent).toContain('必须是 MR')
    perRepo.click()
    for (const r of rows()) {
      const c = $('[data-field="required"]', r)
      if (c.checked) c.click()
    }
    expect($('[data-error="steps"]').textContent).toContain('至少要有一个必需步骤')
    $('[data-field="required"]', rows()[0]).click()
    type($('[data-field="id"]', rows()[1]), 'collect')
    expect(rows()[1].querySelector('.tpl-step-error').textContent).toContain('步骤编号重复')
    type($('#tpl-name'), '名'.repeat(41))
    expect($('[data-error="name"]').textContent).toContain('最多 40')
    expect(saveBtn().disabled).toBe(true)
  })

  it('保存：先弹确认框列出改前 → 改后；确认后才提交（带 baseUpdatedAt 和理由），保存栏收起', async () => {
    await openEditor('bugfix')
    type($('#tpl-name'), 'Bug 修复（我们的）')
    $('[data-field="required"]', rows()[0]).click()
    expect($('.save-count', bar()).textContent).toBe('改了 2 项')
    type($('input[name="reason"]', bar()), '定位分析改成必需')
    saveBtn().click()
    await waitFor(dialog)
    const text = dialog().textContent
    for (const s of ['模板名称', 'Bug 修复', '→', 'Bug 修复（我们的）', '「定位分析」 的必需', '可选', '必需']) expect(text).toContain(s)
    expect(puts()).toHaveLength(0) // 还没提交
    dialogOk().click()
    await waitFor(() => puts().length === 1)
    expect(puts()[0].body).toMatchObject({ id: 'bugfix', name: 'Bug 修复（我们的）', baseUpdatedAt: null, reason: '定位分析改成必需' })
    expect(puts()[0].body.steps[0]).toMatchObject({ id: 'analysis', required: true })
    expect(toast()).toContain('已保存')
    await waitFor(() => !visible(bar()))
    expect($('#tpl-name').value).toBe('Bug 修复（我们的）')
    expect($('.tpl-edit-meta').textContent).toContain('已修改')
    expect($('.tpl-edit-meta').textContent).toContain('demo-admin')
  })

  it('409：别人刚改过 → 提示「别人刚改过，请刷新再改」，不覆盖；点刷新载入别人的版本', async () => {
    await openEditor('bugfix')
    type($('#tpl-name'), '我改的名字')
    const t = (await api().get('task-templates')).templates.find(x => x.id === 'bugfix')
    await api().put('task-templates/bugfix', { ...t, name: '别人改的名字', baseUpdatedAt: null })
    saveBtn().click()
    await waitFor(dialog)
    dialogOk().click()
    await waitFor(() => $('.form-error', dialog()).textContent.includes('别人刚改过，请刷新再改'))
    dialog().querySelector('button[type="button"]').click() // 取消
    await waitFor(() => !dialog())
    expect($('.save-result', bar()).textContent).toContain('别人刚改过，请刷新再改')
    expect((await api().get('task-templates')).templates.find(x => x.id === 'bugfix').name).toBe('别人改的名字') // 没被覆盖
    const refresh = byText('button', '刷新', bar())
    expect(visible(refresh)).toBe(true)
    refresh.click()
    await waitFor(() => $('#tpl-name')?.value === '别人改的名字')
    expect(visible(bar())).toBe(false)
  })

  it('服务端报的问题也标回对应的行（前端没拦住时）；再改一下，旧的提示就清掉', async () => {
    await openEditor('research')
    type($('#tpl-name'), '改个名字')
    env.fake.inject.failNext = { status: 400, error: 'bad_request', message: '模板不合法：服务端说这里不行', problems: [{ path: 'steps.1.title', message: '服务端说这里不行' }] }
    saveBtn().click()
    await waitFor(dialog)
    dialogOk().click()
    await waitFor(() => $('.form-error', dialog()).textContent.includes('服务端说这里不行'))
    dialog().querySelector('button[type="button"]').click()
    await waitFor(() => !dialog())
    expect(rows()[1].querySelector('.tpl-step-error').textContent).toBe('服务端说这里不行')
    expect(rows()[1].classList.contains('invalid')).toBe(true)
    expect(saveBtn().disabled).toBe(true)
    type($('#tpl-name'), '再改一下')
    expect(rows()[1].querySelector('.tpl-step-error').textContent).toBe('')
    expect(saveBtn().disabled).toBe(false)
  })

  it('撤销：确认后回到打开时的样子，保存栏收起', async () => {
    await openEditor('research')
    type($('#tpl-name'), '乱改一气')
    byText('button', '＋ 加一步').click()
    expect(rows()).toHaveLength(4)
    byText('button', '撤销', bar()).click()
    await waitFor(dialog)
    dialogOk().click()
    await waitFor(() => rows().length === 3)
    expect($('#tpl-name').value).toBe('调研评估')
    expect(visible(bar())).toBe(false)
    expect(puts()).toHaveLength(0)
  })

  it('有没保存的修改时点「返回列表」：先问，放弃才离开', async () => {
    await openEditor('research')
    type($('#tpl-name'), '乱改')
    byText('a', '← 返回列表').click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('没保存')
    dialogOk().click()
    await waitFor(() => location.hash === '#/task-templates')
  })

  it('新建：先空白，不满屏红字；编号不合法标红；填好保存 → 建出来并跳到它的编辑页', async () => {
    await goto('task-templates/new')
    await waitFor(() => $('.tpl-edit .tpl-step'))
    expect($('#tpl-id').hasAttribute('readonly')).toBe(false)
    expect($$('.tpl-error').every(e => e.textContent === '')).toBe(true)
    expect(visible(bar())).toBe(false)
    type($('#tpl-id'), 'Bad_ID')
    expect($('[data-error="id"]').textContent).toContain('小写字母')
    type($('#tpl-id'), 'new-flow')
    type($('#tpl-name'), '新流程')
    type($('[data-field="title"]', rows()[0]), '第一步')
    expect($('[data-error="id"]').textContent).toBe('')
    expect(saveBtn().disabled).toBe(false)
    saveBtn().click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('new-flow')
    dialogOk().click()
    await waitFor(() => puts().length === 1)
    expect(puts()[0].path).toContain('/task-templates/new-flow')
    expect(puts()[0].body).toMatchObject({ name: '新流程', baseUpdatedAt: null, create: true })
    await waitFor(() => location.hash === '#/task-templates/new-flow')
    await waitFor(() => $('#tpl-id')?.value === 'new-flow' && $('#tpl-id').hasAttribute('readonly'))
  })

  it('新建页：编号撞上已有的模板（内置没改过的也算）→ 标红「编号已经被占用」，保存按钮灰着，不发请求', async () => {
    await goto('task-templates/new')
    await waitFor(() => $('.tpl-edit .tpl-step'))
    type($('#tpl-name'), '想覆盖内置的')
    type($('[data-field="title"]', rows()[0]), '第一步')
    type($('#tpl-id'), 'b-feature')
    expect($('[data-error="id"]').textContent).toContain('已经被占用')
    expect(saveBtn().disabled).toBe(true)
    type($('#tpl-id'), 'b-feature-2')
    expect($('[data-error="id"]').textContent).toBe('')
    expect(saveBtn().disabled).toBe(false)
    expect(puts()).toHaveLength(0)
  })

  it('步骤最多 20 个：到了就不能再加；模板不存在时给一句话和返回链接', async () => {
    await openEditor('research')
    for (let i = 0; i < 17; i++) byText('button', '＋ 加一步').click()
    expect(rows()).toHaveLength(20)
    expect(byText('button', '＋ 加一步').disabled).toBe(true)
    expect($('.panel-actions', $('.tpl-steps-panel')).textContent).toBe('20 / 20')
    await goto('task-templates/ghost')
    await waitFor(() => $('.error-panel'))
    expect($('.error-panel').textContent).toContain('没有流程模板「ghost」')
  })

  it('步骤名里的标签只当文字（编辑框里是原文，流程图里不会变成 HTML）', async () => {
    await api().put('task-templates/xss-flow', { name: 'x', steps: [{ id: 'a', title: '<img src=x onerror=alert(1)>', role: 'dev', artifact: 'doc', required: true, gate: 'auto' }], baseUpdatedAt: null })
    await openEditor('xss-flow')
    expect($('[data-field="title"]', rows()[0]).value).toContain('<img')
    expect($('img')).toBeNull()
  })
})

describe('窄屏、暗色靠样式', () => {
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../public/style.css'), 'utf8')
  it('窄屏（900 以下）：左右两栏改成上下排，保存栏、步骤行都能折行；颜色全用变量（暗色自动跟）', () => {
    const tail = css.slice(css.indexOf('流程模板（1.2.0）'))
    expect(tail).toMatch(/@media \(max-width: 900px\) \{\s*\.tpl-layout \{\s*grid-template-columns: 1fr;/)
    expect(tail).toMatch(/\.tpl-step-head \{[^}]*flex-wrap: wrap;/)
    expect(tail).not.toContain('.tpl-savebar') // 保存栏用设置页的 .save-dock / .save-bar，不另写一套
    expect(css).toMatch(/\.save-dock \{[^}]*position: sticky;[^}]*bottom: 0;/)
    expect(tail).not.toMatch(/#[0-9a-fA-F]{3,8}\b/) // 没有写死的颜色
  })
})

describe('排版和对比（纯函数）', () => {
  const S = (id, o = {}) => ({ id, title: id, role: 'dev', artifact: 'doc', required: true, gate: 'auto', ...o })
  it('layoutFlow：没有要等的在第一层，要等别人的在别人下一层；同层并排', () => {
    const g = layoutFlow([S('a'), S('b'), S('c', { after: ['a', 'b'] }), S('d', { after: ['c'] })])
    const at = id => g.nodes.find(n => n.key === id)
    expect([at('a').layer, at('b').layer, at('c').layer, at('d').layer]).toEqual([0, 0, 1, 2])
    expect(at('a').y).toBe(at('b').y)
    expect(at('a').x).not.toBe(at('b').x)
    expect(at('c').y).toBeGreaterThan(at('a').y)
    expect(g.edges).toEqual([{ from: 'a', to: 'c' }, { from: 'b', to: 'c' }, { from: 'c', to: 'd' }])
  })
  it('layoutFlow：按仓库拆的步骤变两个节点；两个按仓库拆的步骤连同一个仓库那一路，不交叉；普通步骤连到每一路', () => {
    const g = layoutFlow([S('a'), S('dev', { perRepo: true, artifact: 'mr', after: ['a'] }), S('test', { perRepo: true, artifact: 'mr', after: ['dev'] }), S('done', { after: ['test'] })], ['R1', 'R2'])
    expect(g.nodes.map(n => n.key)).toEqual(['a', 'dev@R1', 'dev@R2', 'test@R1', 'test@R2', 'done'])
    expect(g.edges).toContainEqual({ from: 'dev@R1', to: 'test@R1' })
    expect(g.edges).toContainEqual({ from: 'dev@R2', to: 'test@R2' })
    expect(g.edges).not.toContainEqual({ from: 'dev@R1', to: 'test@R2' })
    expect(g.edges).toContainEqual({ from: 'test@R1', to: 'done' })
    expect(g.edges).toContainEqual({ from: 'test@R2', to: 'done' })
    expect(g.edges).toContainEqual({ from: 'a', to: 'dev@R2' })
  })
  it('checkDraft 和服务端一样的规则', () => {
    const d = toDraft({ id: 'x1', name: '流程', steps: [S('a'), S('b', { after: ['a'], perRepo: true })] })
    expect(checkDraft(d).map(p => p.path)).toEqual(['steps.1.artifact'])
    d.steps[0].after = ['b']
    expect(checkDraft(d).map(p => p.path)).toEqual(['steps.0.after', 'steps.1.artifact'])
    expect(checkDraft({ ...d, id: 'A' }).map(p => p.path)[0]).toBe('id')
  })
  it('diffDrafts：只列真的变了的：改名、改角色、新增、删除、换顺序', () => {
    const a = toDraft({ id: 'x1', name: '流程', steps: [S('a'), S('b'), S('c')] })
    const b = JSON.parse(JSON.stringify(a))
    expect(diffDrafts(a, b)).toEqual([])
    b.name = '新流程'
    b.steps[0].role = 'review'
    b.steps.splice(1, 1)
    b.steps.push({ uid: 'z', id: 'd', title: '新步骤', role: 'dev', artifact: 'doc', required: false, gate: 'human', perRepo: false, after: [] })
    b.steps.reverse()
    const d = diffDrafts(a, b)
    const labels = d.map(i => i.label)
    expect(labels).toContain('模板名称')
    expect(labels).toContain('步骤「a」 的角色')
    expect(labels).toContain('新增步骤「新步骤」')
    expect(labels).toContain('删除步骤「b」')
    expect(labels).toContain('步骤顺序')
    expect(d.find(i => i.label === '步骤「a」 的角色')).toMatchObject({ before: '开发', after: '审核' })
  })
})
