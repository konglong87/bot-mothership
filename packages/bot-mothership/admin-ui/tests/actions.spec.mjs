import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { $, $$, byText, dialog, dialogCancel, dialogOk, lastAudit, pageText, posts, startEnv, type, waitFor } from './helpers.mjs'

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
const escape = () => $('.overlay').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))

describe('二次确认：吊销', () => {
  beforeEach(() => env.view('bots'))

  it('要原样输入 bot id 才能确认；输错、取消、Esc 都不会发出请求', async () => {
    byText('button', '吊销', rowOf('li-dev')).click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('不可恢复')
    expect(dialog().textContent).toContain('请输入「li-dev」确认')
    expect(dialogOk().disabled).toBe(true)

    type(field('__confirm'), 'li-de')
    expect(dialogOk().disabled).toBe(true)
    type(field('__confirm'), 'LI-DEV')
    expect(dialogOk().disabled).toBe(true)
    dialogOk().click()
    expect(dialog()).toBeTruthy()

    dialogCancel().click()
    await closed()
    byText('button', '吊销', rowOf('li-dev')).click()
    await waitFor(dialog)
    escape()
    await closed()

    expect(posts(env.fake)).toEqual([])
    expect(bot('li-dev').status).toBe('active')
  })

  it('输对 bot id 才能确认；成功后：令牌作废、列表刷新、提示、审计里记下管理员和理由', async () => {
    byText('button', '吊销', rowOf('li-dev')).click()
    await waitFor(dialog)
    type(field('reason'), '电脑丢了')
    type(field('__confirm'), 'li-dev')
    expect(dialogOk().disabled).toBe(false)
    dialogOk().click()
    await closed()

    expect(posts(env.fake)).toEqual(['/admin/v1/bots/li-dev/revoke'])
    expect(bot('li-dev').status).toBe('revoked')
    expect(toast()).toContain('已吊销 li-dev 的令牌')
    await waitFor(() => rowOf('li-dev').textContent.includes('已吊销'))
    expect($$('button', rowOf('li-dev'))).toHaveLength(0)
    expect(lastAudit(env.fake, 'admin.bot.revoke')).toMatchObject({ admin: 'demo-admin', botId: 'li-dev', reason: '电脑丢了' })
  })

  it('连点两次确认只发一次请求', async () => {
    byText('button', '吊销', rowOf('zhang-design')).click()
    await waitFor(dialog)
    type(field('__confirm'), 'zhang-design')
    dialogOk().click()
    dialogOk().click()
    await closed()
    expect(posts(env.fake)).toEqual(['/admin/v1/bots/zhang-design/revoke'])
  })

  it('接口拒绝时错误显示在弹窗里，弹窗不关，可以再试', async () => {
    byText('button', '吊销', rowOf('li-dev')).click()
    await waitFor(dialog)
    type(field('__confirm'), 'li-dev')
    env.fake.inject.failNext = { status: 409, error: 'conflict', message: '这个 bot 刚被别人处理过' }
    dialogOk().click()
    await waitFor(() => $('.form-error', dialog()).textContent.includes('刚被别人处理过'))
    expect(dialog()).toBeTruthy()
    expect(dialogOk().disabled).toBe(false)
    expect(bot('li-dev').status).toBe('active')
    dialogOk().click()
    await closed()
    expect(bot('li-dev').status).toBe('revoked')
  })
})

describe('二次确认：全局紧急停止', () => {
  beforeEach(() => env.view('kill'))

  it('要写理由，还要输入「全部停止」；缺一个都点不了', async () => {
    byText('button', '全局紧急停止…').click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('所有 bot 之间的消息')
    expect(dialog().textContent).toContain('请输入「全部停止」确认')
    expect(dialogOk().disabled).toBe(true)
    type(field('__confirm'), '全部停止')
    expect(dialogOk().disabled).toBe(true) // 没写理由
    type(field('reason'), '')
    type(field('__confirm'), '')
    type(field('reason'), '发现 bot 在反复转发')
    expect(dialogOk().disabled).toBe(true) // 没输确认文字
    type(field('__confirm'), '全部停止 ')
    expect(dialogOk().disabled).toBe(false) // 首尾空格不算
    type(field('__confirm'), '停止')
    expect(dialogOk().disabled).toBe(true)
    dialogCancel().click()
    await closed()
    expect(posts(env.fake)).toEqual([])
    expect(env.fake.state.kill.global).toBeNull()
  })

  it('停止生效：顶栏红条、导航红点、状态面板；恢复后全部消失，审计两条都记了管理员', async () => {
    byText('button', '全局紧急停止…').click()
    await waitFor(dialog)
    type(field('reason'), '发现 bot 在反复转发')
    type(field('__confirm'), '全部停止')
    dialogOk().click()
    await closed()

    expect(env.fake.state.kill.global).toMatchObject({ reason: '发现 bot 在反复转发', by: 'demo-admin' })
    await waitFor(() => $('.kill-status.on'))
    expect($('.kill-banner').textContent).toContain('全局停止')
    expect($('a[data-view="kill"] .nav-badge').textContent).toBe('!')
    expect(byText('button', '已在全局停止中').disabled).toBe(true)
    expect(lastAudit(env.fake, 'admin.kill')).toMatchObject({ admin: 'demo-admin', scope: 'global', on: true, reason: '发现 bot 在反复转发' })

    byText('button', '恢复', $('.kill-status')).click()
    await waitFor(dialog)
    expect(field('__confirm')).toBeNull() // 恢复不用输确认文字
    expect(field('reason').value).toBe('已排查，恢复')
    expect(dialogOk().disabled).toBe(false)
    dialogOk().click()
    await closed()
    await waitFor(() => $('.kill-status.off'))
    expect(env.fake.state.kill.global).toBeNull()
    expect($('.kill-banner')).toBeNull()
    expect(lastAudit(env.fake, 'admin.kill')).toMatchObject({ scope: 'global', on: false })
  })

  it('停某个 bot：要写理由；状态面板能看到，名录里那个 bot 标成「已紧急停止」；恢复后复原', async () => {
    $('#kill-bot').value = 'zhang-design'
    byText('button', '停止这个 bot…').click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('bot zhang-design')
    expect(field('__confirm')).toBeNull()
    expect(dialogOk().disabled).toBe(true)
    type(field('reason'), '行为异常')
    dialogOk().click()
    await closed()
    await waitFor(() => $('.kill-status.on'))
    expect($('.kill-status').textContent).toContain('zhang-design')
    expect($('.kill-status').textContent).toContain('行为异常')

    await env.view('bots')
    expect(rowOf('zhang-design').textContent).toContain('已紧急停止（按 bot）')
    expect(rowOf('li-dev').textContent).not.toContain('已紧急停止')

    await env.view('kill')
    byText('button', '恢复', $('.kill-status')).click()
    await waitFor(dialog)
    dialogOk().click()
    await closed()
    await env.view('bots')
    expect(rowOf('zhang-design').textContent).not.toContain('已紧急停止')
  })

  it('停某个人名下的全部 bot：名录里这个人的 bot 都标上（按人），别人的不受影响', async () => {
    $('#kill-owner').value = 'lilei'
    byText('button', '停止这个人的全部 bot…').click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('lilei 名下的全部 bot')
    type(field('reason'), '休假期间先停')
    dialogOk().click()
    await closed()
    expect(env.fake.state.kill.owners).toHaveLength(1)
    await env.view('bots')
    expect(rowOf('li-dev').textContent).toContain('已紧急停止（按人）')
    expect(rowOf('review-1').textContent).toContain('已紧急停止（按人）')
    expect(rowOf('wang-req').textContent).not.toContain('已紧急停止')
  })

  it('名录里每个 bot 的「紧急停止」按钮走同一个弹窗', async () => {
    await env.view('bots')
    byText('button', '紧急停止', rowOf('wang-req')).click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('bot wang-req')
    type(field('reason'), '测试')
    dialogOk().click()
    await closed()
    expect(env.fake.state.kill.bots.map(b => b.target)).toEqual(['wang-req'])
    await waitFor(() => rowOf('wang-req').textContent.includes('已紧急停止（按 bot）'))
  })
})

describe('bot 操作：停用 / 启用 / 释放租约', () => {
  beforeEach(() => env.view('bots'))

  it('停用再启用；理由可不填；都写审计', async () => {
    byText('button', '停用', rowOf('li-dev')).click()
    await waitFor(dialog)
    expect(dialogOk().disabled).toBe(false) // 理由可不填
    dialogOk().click()
    await closed()
    await waitFor(() => rowOf('li-dev').textContent.includes('已停用'))
    expect(lastAudit(env.fake, 'admin.bot.disable')).toMatchObject({ admin: 'demo-admin', botId: 'li-dev' })
    expect(lastAudit(env.fake, 'admin.bot.disable').reason).toBeUndefined()

    byText('button', '启用', rowOf('li-dev')).click()
    await waitFor(dialog)
    type(field('reason'), '误操作')
    dialogOk().click()
    await closed()
    await waitFor(() => !rowOf('li-dev').textContent.includes('已停用'))
    expect(bot('li-dev').status).toBe('active')
    expect(lastAudit(env.fake, 'admin.bot.enable')).toMatchObject({ botId: 'li-dev', reason: '误操作' })
  })

  it('强制释放租约：说明谁占着；释放后「释放租约」按钮消失', async () => {
    byText('button', '释放租约', rowOf('li-dev')).click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('mac-lilei')
    dialogOk().click()
    await closed()
    expect(bot('li-dev').lease).toBeNull()
    await waitFor(() => !byText('button', '释放租约', rowOf('li-dev')))
    expect(lastAudit(env.fake, 'admin.bot.lease.release')).toMatchObject({ botId: 'li-dev' })
  })
})

describe('待批准：设备码登录', () => {
  beforeEach(() => env.view('pending'))

  it('批准新 bot：id 预填，必须填主人；批准后当场注册，申请从列表消失，审计有记录', async () => {
    byText('button', '批准…', card('KQ7M-2XPD')).click()
    await waitFor(dialog)
    expect(field('botId').value).toBe('wang-dev')
    expect(field('owner').value).toBe('')
    expect(dialogOk().disabled).toBe(true) // 没填主人
    type(field('owner'), 'wangwu')
    expect(dialogOk().disabled).toBe(false)
    dialogOk().click()
    await closed()

    expect(bot('wang-dev')).toMatchObject({ owner: 'wangwu', role: 'frontend', trust: 'local', status: 'active', displayName: '王五的开发 bot' }) // 角色默认取申请里带来的
    expect(toast()).toContain('wang-dev 已注册')
    await waitFor(() => !card('KQ7M-2XPD'))
    expect(lastAudit(env.fake, 'admin.device.approve')).toMatchObject({ admin: 'demo-admin', userCode: 'KQ7M-2XPD', botId: 'wang-dev', owner: 'wangwu', replaced: false })
    expect(pageText()).not.toContain('KQ7M-2XPD')
  })

  it('批准的 id 已经存在：预填现有的主人 / 角色 / 信任，提示是「换发令牌」，成功提示说旧令牌作废', async () => {
    byText('button', '批准…', card('H4TN-9ZCA')).click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('批准 = 给它换发新令牌，旧令牌立即作废')
    expect(field('botId').value).toBe('li-dev')
    expect(field('owner').value).toBe('lilei')
    expect(field('role').value).toBe('backend')
    expect(field('trust').value).toBe('local')
    expect(byText('button', '批准并换发令牌', dialog())).toBeTruthy()
    dialogOk().click()
    await closed()
    expect(toast()).toContain('令牌已换发，旧令牌作废')
    expect(lastAudit(env.fake, 'admin.device.approve')).toMatchObject({ botId: 'li-dev', replaced: true })
  })

  it('规则不允许（评审只能是托管）：错误显示在弹窗里，改正后可以再批准', async () => {
    byText('button', '批准…', card('KQ7M-2XPD')).click()
    await waitFor(dialog)
    type(field('owner'), 'wangwu')
    type(field('role'), 'review')
    dialogOk().click()
    await waitFor(() => $('.form-error', dialog()).textContent.includes('审核'))
    expect(dialog()).toBeTruthy()
    expect(bot('wang-dev')).toBeUndefined()
    type(field('trust'), 'hosted')
    dialogOk().click()
    await closed()
    expect(bot('wang-dev')).toMatchObject({ role: 'review', trust: 'hosted' })
  })

  it('拒绝：理由可不填；申请消失，审计有记录；取消不会拒绝', async () => {
    byText('button', '拒绝…', card('KQ7M-2XPD')).click()
    await waitFor(dialog)
    dialogCancel().click()
    await closed()
    expect(posts(env.fake)).toEqual([])

    byText('button', '拒绝…', card('KQ7M-2XPD')).click()
    await waitFor(dialog)
    type(field('reason'), '不认识这个人')
    dialogOk().click()
    await closed()
    await waitFor(() => !card('KQ7M-2XPD'))
    expect(env.fake.state.devices.find(d => d.userCode === 'KQ7M-2XPD').status).toBe('denied')
    expect(lastAudit(env.fake, 'admin.device.deny')).toMatchObject({ admin: 'demo-admin', userCode: 'KQ7M-2XPD', reason: '不认识这个人' })
  })
})

describe('待批准：团队记忆提议', () => {
  beforeEach(() => env.view('pending'))

  it('批准：弹窗里再给你看一遍内容；批准后进入团队记忆，审批人是你', async () => {
    byText('button', '批准…', card('TMP-b1')).click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('发版前先跑一遍验收脚本')
    dialogOk().click()
    await closed()
    await waitFor(() => !card('TMP-b1'))
    expect(env.fake.state.entries.at(-1)).toMatchObject({ key: 'TM-5', op: 'add', text: '发版前先跑一遍验收脚本，并在群里说一声。', approvedBy: 'demo-admin', by: 'bot:li-dev' })
    expect(lastAudit(env.fake, 'admin.memory.approve')).toMatchObject({ admin: 'demo-admin', proposalId: 'TMP-b1' })
    await env.view('memory')
    expect(pageText()).toContain('发版前先跑一遍验收脚本')
    expect(pageText()).toContain('TM-5')
  })

  it('批准「修改」：团队记忆里原来那条被换成新的；批准「删除」：那条没了', async () => {
    byText('button', '批准…', card('TMP-b2')).click()
    await waitFor(dialog)
    dialogOk().click()
    await closed()
    await waitFor(() => !card('TMP-b2'))
    byText('button', '批准…', card('TMP-b3')).click()
    await waitFor(dialog)
    dialogOk().click()
    await closed()
    await waitFor(() => !card('TMP-b3'))
    await env.view('memory')
    const [current] = $$('section.panel')
    expect(current.textContent).toContain('版本-日期')
    expect(current.textContent).not.toContain('提交规范')
  })

  it('拒绝：必须写理由；拒绝后不进入团队记忆，理由记在审计里', async () => {
    byText('button', '拒绝…', card('TMP-b1')).click()
    await waitFor(dialog)
    expect(dialogOk().disabled).toBe(true)
    type(field('reason'), '太笼统')
    expect(dialogOk().disabled).toBe(false)
    dialogOk().click()
    await closed()
    await waitFor(() => !card('TMP-b1'))
    expect(env.fake.state.proposals.find(p => p.id === 'TMP-b1')).toMatchObject({ status: 'rejected', reason: '太笼统', decidedBy: 'demo-admin' })
    expect(env.fake.state.entries).toHaveLength(6)
    expect(lastAudit(env.fake, 'admin.memory.reject')).toMatchObject({ proposalId: 'TMP-b1', reason: '太笼统' })
  })

  it('刚被别人处理过：弹窗里提示，不重复生效', async () => {
    byText('button', '批准…', card('TMP-b1')).click()
    await waitFor(dialog)
    env.fake.state.proposals.find(p => p.id === 'TMP-b1').status = 'rejected'
    dialogOk().click()
    await waitFor(() => $('.form-error', dialog()).textContent.includes('已经处理过'))
    expect(env.fake.state.entries).toHaveLength(6)
  })
})

describe('待批准：不在审批人名单里的管理员', () => {
  it('批准 / 拒绝按钮灰掉并说明原因；设备码登录不受影响', async () => {
    await env.close()
    env = await startEnv({ fake: { approvers: [] } })
    await env.login()
    expect($('.topbar').textContent).not.toContain('记忆审批人')
    await env.view('pending')
    const c = card('TMP-b1')
    expect(byText('button', '批准…', c).disabled).toBe(true)
    expect(byText('button', '拒绝…', c).disabled).toBe(true)
    expect(c.textContent).toContain('你不在团队记忆审批人名单里')
    expect(byText('button', '批准…', card('KQ7M-2XPD')).disabled).toBe(false)
  })
})

describe('消息：看正文要填理由', () => {
  beforeEach(() => env.view('messages'))
  const msgRow = id => rows().find(tr => tr.textContent.includes(id))

  it('理由至少 2 个字才能看；看完正文显示在弹窗里，审计记下理由但不记正文', async () => {
    const m = env.fake.state.messages.find(x => x.body.includes('设计稿已出'))
    expect(pageText()).not.toContain('设计稿已出')
    byText('button', '看正文…', msgRow(m.id)).click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('会写进审计')
    expect(dialogOk().disabled).toBe(true)
    type(field('reason'), '卡')
    expect(dialogOk().disabled).toBe(true)
    type(field('reason'), '排查 REQ-0008 为什么卡住')
    dialogOk().click()
    await waitFor(() => $('.body-text'))
    expect($('.body-text').textContent).toBe(m.body)
    expect(dialog().textContent).toContain('已写入审计')

    const entry = lastAudit(env.fake, 'admin.body.viewed')
    expect(entry).toMatchObject({ admin: 'demo-admin', messageId: m.id, reason: '排查 REQ-0008 为什么卡住' })
    expect(JSON.stringify(entry)).not.toContain('设计稿已出')

    byText('button', '关闭', dialog()).click()
    await closed()
    expect(pageText()).not.toContain('设计稿已出') // 关掉就没了，列表里不留正文
  })

  it('每看一次写一条审计；取消不写', async () => {
    const m = env.fake.state.messages[3]
    for (let i = 0; i < 2; i++) {
      byText('button', '看正文…', msgRow(m.id)).click()
      await waitFor(dialog)
      type(field('reason'), `第 ${i + 1} 次查看`)
      dialogOk().click()
      await waitFor(() => $('.body-text'))
      byText('button', '关闭', dialog()).click()
      await closed()
    }
    byText('button', '看正文…', msgRow(m.id)).click()
    await waitFor(dialog)
    dialogCancel().click()
    await closed()
    expect(env.fake.state.audit.filter(e => e.kind === 'admin.body.viewed')).toHaveLength(2)
  })

  it('正文里的标签只当文字显示', async () => {
    const m = env.fake.state.messages.find(x => x.body.includes('<img'))
    byText('button', '看正文…', msgRow(m.id)).click()
    await waitFor(dialog)
    type(field('reason'), '检查')
    dialogOk().click()
    await waitFor(() => $('.body-text'))
    expect($$('img', dialog())).toHaveLength(0)
    expect($('.body-text').textContent).toContain('<img src=x onerror=alert(1)>')
  })
})

describe('死信和熔断', () => {
  beforeEach(() => env.view('dead'))

  it('重新投递：确认后这条回到队列，从死信列表消失，审计有记录', async () => {
    const [deadPanel] = $$('section.panel')
    const before = rows(deadPanel).length
    byText('button', '重新投递…', rows(deadPanel)[0]).click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('领取次数清零')
    dialogOk().click()
    await closed()
    await waitFor(() => rows($$('section.panel')[0]).length === before - 1)
    const redelivered = env.fake.state.messages.filter(m => m.status === 'pending' && m.attempts === 0 && m.lastError === null && m.workItem !== 'REQ-0010')
    expect(redelivered.length).toBeGreaterThan(0)
    expect(lastAudit(env.fake, 'admin.dead.redeliver')).toMatchObject({ admin: 'demo-admin' })
    expect(toast()).toContain('已放回队列')
  })

  it('重置熔断：确认后熔断消失', async () => {
    const breakerPanel = $$('section.panel')[1]
    byText('button', '重置熔断…', rows(breakerPanel)[0]).click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('先确认不是在死循环')
    dialogOk().click()
    await closed()
    await waitFor(() => $$('section.panel')[1].textContent.includes('没有熔断'))
    expect(env.fake.state.breakers).toHaveLength(0)
    expect(lastAudit(env.fake, 'admin.breaker.reset')).toMatchObject({ admin: 'demo-admin', workItem: 'REQ-0009' })
    await waitFor(() => $('a[data-view="dead"] .nav-badge').textContent === '2')
  })
})

describe('出错的时候', () => {
  /** 等登录后的后台请求（名录、角色……）都收完再注入失败，免得被它们抢走。 */
  const quiet = async () => {
    let n = -1
    while (n !== env.fake.requests.length) {
      n = env.fake.requests.length
      await new Promise(r => setTimeout(r, 40))
    }
  }

  it('页面加载失败：显示接口的中文说明和「重试」，重试后正常', async () => {
    await quiet()
    env.fake.inject.failNext = { status: 500, error: 'internal_error', message: '母舰出错了：数据库忙' }
    await env.view('handoffs')
    expect($('.error-panel').textContent).toContain('母舰出错了：数据库忙')
    byText('button', '重试', $('.error-panel')).click()
    await waitFor(() => $$('article.ho-group').length === 3)
    expect($('.error-panel')).toBeNull()
  })

  it('母舰断了：提示连不上，不是一片空白', async () => {
    await quiet()
    env.fake.inject.failNext = { drop: true }
    await env.view('memory')
    expect($('.error-panel').textContent).toContain('连不上母舰')
  })

  it('弹窗里的提示和列表加载互不干扰：操作失败后列表还在', async () => {
    await env.view('bots')
    byText('button', '停用', rowOf('li-dev')).click()
    await waitFor(dialog)
    env.fake.inject.failNext = { status: 403, error: 'forbidden', message: '没有权限停用这个 bot' }
    dialogOk().click()
    await waitFor(() => $('.form-error', dialog()).textContent.includes('没有权限'))
    escape()
    await closed()
    expect(rows()).toHaveLength(7)
  })
})
