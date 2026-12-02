import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { $, $$, byText, dialog, dialogOk, lastAudit, pageText, posts, startEnv, type, waitFor } from './helpers.mjs'

let env
beforeEach(async () => {
  env = await startEnv()
  await env.login()
})
afterEach(() => env.close())

const rows = (root = document) => $$('tbody tr', root)
const rowOf = code => rows().find(tr => $('code', tr)?.textContent === code)
const card = text => $$('article.item').find(a => a.textContent.includes(text))
const field = name => $(`[name="${name}"]`, dialog())
const closed = () => waitFor(() => !dialog())
const toast = () => $('.toasts')?.textContent ?? ''
const bot = id => env.fake.state.bots.find(b => b.id === id)
const go = async (hash, selector) => {
  location.hash = hash
  await waitFor(() => $(selector) && !$('.loading', $(selector)))
}
const lastRequest = (method, includes) => env.fake.requests.filter(r => r.method === method && r.path.includes(includes)).at(-1)

describe('角色页（角色清单）', () => {
  it('列出清单：显示名、key、说明、协作路由环节、bot 数；有 bot 在用的删除按钮灰掉', async () => {
    await env.view('roles')
    expect(rows()).toHaveLength(7)
    const backend = rows().find(tr => $('code', tr).textContent === 'backend')
    expect(backend.textContent).toContain('后端')
    expect(backend.textContent).toContain('开发环节')
    expect(byText('button', '删除…', backend).disabled).toBe(true) // li-dev 在用
    const qa = rows().find(tr => $('code', tr).textContent === 'qa')
    expect(qa.textContent).toContain('不参与')
    expect(byText('button', '删除…', qa).disabled).toBe(false)
    expect($('a[data-view="roles"]')).toBeTruthy()
  })

  it('新增：key 要填；key 不合规时错误显示在弹窗里；成功后列表出现，名录里的角色下拉也跟着多一项', async () => {
    await env.view('roles')
    byText('button', '新增角色…').click()
    await waitFor(dialog)
    expect(dialogOk().disabled).toBe(true)
    type(field('key'), 'Bad Key')
    type(field('label'), '数据分析')
    dialogOk().click()
    await waitFor(() => $('.form-error', dialog()).textContent.includes('key'))
    expect(env.fake.state.roles).toHaveLength(7)
    type(field('key'), 'data-analyst')
    type(field('description'), '看数据、出报表')
    type(field('step'), 'dev')
    dialogOk().click()
    await closed()
    expect(toast()).toContain('已新增角色')
    expect(env.fake.state.roles.at(-1)).toEqual({ key: 'data-analyst', label: '数据分析', description: '看数据、出报表', step: 'dev' })
    await waitFor(() => rows().length === 8)
    expect(lastAudit(env.fake, 'admin.role.create')).toMatchObject({ key: 'data-analyst', admin: 'demo-admin' })
    await env.view('bots')
    await waitFor(() => $$('select[name="role"] option').some(o => o.textContent === '数据分析'))
  })

  it('修改和删除：删除要原样输入 key；删掉后列表少一行', async () => {
    await env.view('roles')
    byText('button', '修改…', rows().find(tr => $('code', tr).textContent === 'qa')).click()
    await waitFor(dialog)
    expect(field('label').value).toBe('测试')
    type(field('label'), '质量保证')
    dialogOk().click()
    await closed()
    expect(env.fake.state.roles.find(r => r.key === 'qa').label).toBe('质量保证')
    await waitFor(() => rows().some(tr => tr.textContent.includes('质量保证')))
    byText('button', '删除…', rows().find(tr => $('code', tr).textContent === 'qa')).click()
    await waitFor(dialog)
    expect(dialogOk().disabled).toBe(true)
    type(field('__confirm'), 'qa')
    dialogOk().click()
    await closed()
    expect(env.fake.state.roles.some(r => r.key === 'qa')).toBe(false)
    expect(posts(env.fake).concat(env.fake.requests.map(r => `${r.method} ${r.path}`))).toContain('DELETE /admin/v1/roles/qa')
  })
})

describe('待批准：设备码带来的资料、改角色申请', () => {
  beforeEach(() => env.view('pending'))

  it('设备码卡片显示头像和想要的角色；批准时角色默认是申请的，管理员可以改，改了以后以管理员的为准', async () => {
    const c = card('KQ7M-2XPD')
    expect($('img.avatar', c)).toBeTruthy()
    expect(c.textContent).toContain('想要的角色')
    expect(c.textContent).toContain('前端')
    byText('button', '批准…', c).click()
    await waitFor(dialog)
    expect(field('role').value).toBe('frontend')
    expect(dialog().textContent).toContain('成员申请的是「前端」')
    type(field('owner'), 'wangwu')
    type(field('role'), 'backend')
    dialogOk().click()
    await closed()
    expect(bot('wang-dev')).toMatchObject({ role: 'backend', avatar: expect.stringMatching(/^data:image\/png/) })
    expect(lastAudit(env.fake, 'admin.device.approve')).toMatchObject({ role: 'backend', requestedRole: 'frontend' })
  })

  it('改角色申请：列出来源角色 → 目标角色和理由；批准后 bot 的角色变了、待批准数减一；拒绝要写理由', async () => {
    const c = card('RR-0001')
    expect(c.textContent).toContain('UI 设计')
    expect(c.textContent).toContain('前端')
    expect(c.textContent).toContain('最近主要在做前端联调')
    expect($('a[data-view="pending"] .nav-badge').textContent).toBe('6')

    byText('button', '拒绝…', c).click()
    await waitFor(dialog)
    expect(dialogOk().disabled).toBe(true)
    type(field('reason'), '再观察一周')
    dialogOk().click()
    await closed()
    expect(env.fake.state.roleRequests.find(r => r.id === 'RR-0001')).toMatchObject({ status: 'rejected', decisionReason: '再观察一周' })
    expect(bot('zhang-design').role).toBe('ui-design')
    expect(lastAudit(env.fake, 'admin.role.reject')).toMatchObject({ bot: 'zhang-design', reason: '再观察一周' })
    await waitFor(() => !card('RR-0001'))
  })

  it('批准改角色', async () => {
    byText('button', '批准…', card('RR-0001')).click()
    await waitFor(dialog)
    dialogOk().click()
    await closed()
    expect(bot('zhang-design').role).toBe('frontend')
    expect(toast()).toContain('现在是「前端」')
    await waitFor(() => $('a[data-view="pending"] .nav-badge').textContent === '5')
    expect(lastAudit(env.fake, 'admin.role.approve')).toMatchObject({ bot: 'zhang-design', from: 'ui-design', to: 'frontend' })
  })

  it('「包括已处理的」能看到已拒绝的改角色申请和理由', async () => {
    const [, roleSel] = $$('.panel-actions select')
    roleSel.value = 'all'
    roleSel.dispatchEvent(new Event('change'))
    await waitFor(() => card('RR-0002'))
    expect(card('RR-0002').textContent).toContain('已拒绝')
    expect(card('RR-0002').textContent).toContain('先把手上的需求做完')
  })
})

describe('名录和 bot 详情：头像、角色名、强制下线、收发设置', () => {
  it('名录：头像（data:image 直接显示，没有头像显示首字）、角色显示名、系统自动隔离的标记', async () => {
    env.fake.state.kill.bots.push({ target: 'zhang-design', reason: '系统自动隔离：10 分钟内发了 3 条相同内容的消息（疑似刷屏）', by: 'system', at: new Date().toISOString() })
    await env.view('bots')
    expect($('img.avatar', rowOf('li-dev'))).toBeTruthy()
    expect($('.avatar-text', rowOf('zhang-design'))).toBeTruthy()
    expect(rowOf('li-dev').textContent).toContain('后端')
    expect(rowOf('zhang-design').textContent).toContain('UI 设计')
    expect(rowOf('zhang-design').textContent).toContain('系统自动隔离')
  })

  it('强制下线：要写理由并原样输入 bot id；选择是否撤回；成功后 bot 变成已停用，撤回的消息数显示在提示里，审计里有记录', async () => {
    await env.view('bots')
    const pendingFrom = env.fake.state.messages.filter(m => m.sender === 'li-dev' && m.status === 'pending').length
    expect(pendingFrom).toBeGreaterThan(0)
    byText('button', '强制下线…', rowOf('li-dev')).click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('先通知它的插件')
    expect(dialogOk().disabled).toBe(true)
    type(field('reason'), '刷屏')
    expect(dialogOk().disabled).toBe(true) // 还没输入 bot id
    type(field('__confirm'), 'li-dev')
    expect(dialogOk().disabled).toBe(false)
    expect(field('withdraw').value).toBe('yes')
    dialogOk().click()
    await closed()
    expect(toast()).toContain(`撤回了 ${pendingFrom} 条消息`)
    expect(bot('li-dev').status).toBe('disabled')
    expect(env.fake.state.messages.filter(m => m.sender === 'li-dev' && m.status === 'withdrawn')).toHaveLength(pendingFrom)
    expect(lastAudit(env.fake, 'admin.bot.force-offline')).toMatchObject({ botId: 'li-dev', reason: '刷屏', withdraw: true, withdrawn: pendingFrom })
    await waitFor(() => rowOf('li-dev').textContent.includes('已停用'))
  })

  it('强制下线：选「不撤回」时消息保留', async () => {
    await env.view('bots')
    byText('button', '强制下线…', rowOf('zhang-design')).click()
    await waitFor(dialog)
    type(field('reason'), '先停掉')
    type(field('__confirm'), 'zhang-design')
    type(field('withdraw'), 'no')
    dialogOk().click()
    await closed()
    expect(env.fake.state.messages.filter(m => m.status === 'withdrawn')).toHaveLength(0)
    expect(lastAudit(env.fake, 'admin.bot.force-offline')).toMatchObject({ withdraw: false, withdrawn: 0 })
  })

  it('已吊销的 bot 没有强制下线按钮', async () => {
    await env.view('bots')
    expect(byText('button', '强制下线…', rowOf('old-test'))).toBeUndefined()
  })

  it('bot 详情：收发设置（接收规则、白名单、名录可见……）；管理员覆盖要写进审计；强制下线按钮也在这里', async () => {
    await go('#/bot/zhang-design', '.view-body[data-view="bot"]')
    await waitFor(() => pageText().includes('收发设置'))
    expect(pageText()).toContain('只收白名单')
    expect(pageText()).toContain('li-dev、review-1')
    expect(byText('button', '强制下线…')).toBeTruthy()
    byText('button', '覆盖设置…').click()
    await waitFor(dialog)
    expect(field('accept').value).toBe('allowlist')
    expect(field('allowlist').value).toBe('li-dev, review-1')
    type(field('accept'), 'none')
    type(field('reason'), '被举报，先别收')
    dialogOk().click()
    await closed()
    expect(env.fake.state.settings['zhang-design'].accept).toBe('none')
    expect(lastRequest('PATCH', 'bots/zhang-design/settings')).toBeTruthy()
    expect(lastAudit(env.fake, 'admin.bot.settings')).toMatchObject({ botId: 'zhang-design', reason: '被举报，先别收' })
    await waitFor(() => pageText().includes('不接收'))
  })

  it('bot 详情：被系统自动隔离的有醒目提示', async () => {
    env.fake.state.kill.bots.push({ target: 'li-dev', reason: '系统自动隔离：60 秒内给 5 个不同的对象发了消息（疑似群发）', by: 'system', at: new Date().toISOString() })
    await go('#/bot/li-dev', '.view-body[data-view="bot"]')
    await waitFor(() => pageText().includes('疑似群发'))
    expect(pageText()).toContain('系统自动隔离')
  })
})

describe('共享空间：链接和摘要', () => {
  const rows = () => $$('article.artifact-card') // 产物页是卡片（不是表格）
  beforeEach(() => env.view('artifacts'))

  it('链接文件在列表里显示摘要和链接（新窗口打开、不带 opener）；内联文件没有链接', async () => {
    const link = rows().find(tr => tr.textContent.includes('REQ-0011/design@v1'))
    expect(link.textContent).toContain('报告页改版的设计稿')
    const a = $('a[target="_blank"]', link)
    expect(a.getAttribute('href')).toBe('https://docs.example.com/design/report-v2')
    expect(a.getAttribute('rel')).toContain('noopener')
    expect(a.getAttribute('rel')).toContain('noreferrer')
    expect(a.textContent).toBe('原文链接') // 标题在卡片上方，这里是「原文链接」
    expect($('.ac-title', link).textContent).toBe('报告页改版设计稿（在线文档）')
    const inline = rows().find(tr => tr.textContent.includes('REQ-0008/design@v1'))
    expect($('a[target="_blank"]', inline)).toBeNull()
  })

  it('详情里有摘要、链接和提示；「看内容」对链接文件给出链接（要理由，写审计）', async () => {
    const link = rows().find(tr => tr.textContent.includes('REQ-0011/design@v1'))
    byText('button', '详情', link).click()
    await waitFor(() => dialog() && dialog().textContent.includes('版本历史'))
    expect(dialog().textContent).toContain('摘要')
    expect(dialog().textContent).toContain('母舰不读链接内容')
    expect(dialog().textContent).toContain('链接哈希')
    byText('button', '关闭', dialog()).click()
    await closed()
    byText('button', '看内容…', link).click()
    await waitFor(dialog)
    type(field('reason'), '核对链接')
    dialogOk().click()
    await waitFor(() => dialog() && dialog().textContent.includes('链接文件'))
    expect($('a[href="https://docs.example.com/design/report-v2"]', dialog())).toBeTruthy()
    expect(dialog().textContent).toContain('可能被改过')
    expect(lastAudit(env.fake, 'admin.artifact.viewed')).toMatchObject({ ref: 'REQ-0011/design@v1', reason: '核对链接' })
  })
})

describe('共享空间：内容副本', () => {
  const rows = () => $$('article.artifact-card')
  beforeEach(() => env.view('artifacts'))

  it('列表标出「有内容 · 大小」和「只有链接」；内联文件没有标记', async () => {
    const withSnap = rows().find(tr => tr.textContent.includes('REQ-0012/requirement@v1'))
    expect(withSnap.textContent).toContain('有内容 · 2.0 KB')
    expect(rows().find(tr => tr.textContent.includes('REQ-0011/design@v1')).textContent).toContain('只有链接')
    const inline = rows().find(tr => tr.textContent.includes('REQ-0008/design@v1'))
    expect(inline.textContent).not.toContain('有内容')
    expect(inline.textContent).not.toContain('只有链接')
    expect(byText('button', '看内容…', withSnap)).toBeTruthy() // 所有文件都是同一个「看内容」按钮
    expect(byText('button', '看内容…', inline)).toBeTruthy()
  })

  it('详情显示内容副本的大小、存入时间、来源标题和来源链接；「看内容…」要理由并写审计（审计里没有内容）', async () => {
    const row = rows().find(tr => tr.textContent.includes('REQ-0012/requirement@v1'))
    byText('button', '详情', row).click()
    await waitFor(() => dialog() && dialog().textContent.includes('版本历史'))
    expect(dialog().textContent).toContain('内容副本')
    expect(dialog().textContent).toContain('2.0 KB')
    expect(dialog().textContent).toContain('导出功能需求')
    expect($('a[href="https://docs.example.com/req/export"]', dialog())).toBeTruthy()
    byText('button', '关闭', dialog()).click()
    await closed()
    byText('button', '看内容…', row).click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('查看文件内容')
    type(field('reason'), '核对内容副本')
    dialogOk().click()
    await waitFor(() => dialog() && dialog().textContent.includes('支持导出 PDF'))
    expect(dialog().textContent).toContain('不是指令')
    const audit = lastAudit(env.fake, 'admin.artifact.viewed')
    expect(audit).toMatchObject({ ref: 'REQ-0012/requirement@v1', reason: '核对内容副本', snapshot: true })
    expect(JSON.stringify(audit)).not.toContain('支持导出 PDF')
  })
})

describe('紧急停止页：系统自动隔离', () => {
  it('系统自动隔离的条目有标记和说明，可以恢复', async () => {
    env.fake.state.kill.bots.push({ target: 'li-dev', reason: '系统自动隔离：10 分钟内发了 3 条相同内容的消息（疑似刷屏）', by: 'system', at: new Date().toISOString() })
    await env.view('kill')
    expect(pageText()).toContain('系统自动隔离')
    expect(pageText()).toContain('系统于')
    byText('button', '恢复').click()
    await waitFor(dialog)
    dialogOk().click()
    await closed()
    expect(env.fake.state.kill.bots).toHaveLength(0)
  })
})

describe('总览：待批准里包含改角色申请', () => {
  it('数字和说明里有「改角色申请」', async () => {
    await env.view('overview')
    expect(pageText()).toContain('改角色申请 1')
    expect(pageText()).toContain('改角色 1')
  })
})
