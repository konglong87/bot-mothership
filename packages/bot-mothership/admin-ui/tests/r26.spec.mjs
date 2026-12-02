import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { $, $$, byText, dialog, dialogOk, lastAudit, startEnv, type, waitFor } from './helpers.mjs'

let env
afterEach(() => {
  delete navigator.clipboard
  return env.close()
})

const card = text => $$('article.item').find(a => a.textContent.includes(text))
const field = name => $(`[name="${name}"]`, dialog())
const closed = () => waitFor(() => !dialog())
const toast = () => $('.toasts')?.textContent ?? ''
const bot = id => env.fake.state.bots.find(b => b.id === id)
const device = code => env.fake.state.devices.find(d => d.userCode === code)
const approvePosts = () => env.fake.requests.filter(r => r.method === 'POST' && r.path.includes('/approve'))
const bodyOf = r => JSON.parse(r.body)

describe('待批准：加入申请卡片', () => {
  beforeEach(async () => {
    env = await startEnv({ fake: { applications: true } })
    await env.login()
    await env.view('pending')
    await waitFor(() => card('ZQ4R-7KMD'))
  })

  it('每个申请显示：申请人、电脑名、bot 名字、想要的角色、来自（直接申请 / 哪个群邀请）、来源、申请时间；老的设备码登录卡片还是原来的样子', () => {
    const zhao = card('ZQ4R-7KMD')
    expect(zhao.textContent).toContain('赵六')
    expect(zhao.textContent).toContain('赵六的 MacBook Pro')
    expect(zhao.textContent).toContain('赵六的助手')
    expect(zhao.textContent).toContain('前端')
    expect(zhao.textContent).toContain('直接申请（没有邀请）')
    expect(zhao.textContent).toContain('dsh-mothership-plugin 0.4.0 · 192.168.1.23')
    expect(zhao.textContent).toContain('申请于')
    expect($('.badge', zhao).textContent).toBe('申请加入')
    const alice = card('CJ9W-3NBX')
    expect(alice.textContent).toContain('没选（先按默认角色）')
    const sun = card('MV6T-2PQE')
    expect(sun.textContent).toContain('群邀请 INV-demo01（后端组新同事）')
    expect($('.badge', sun).textContent).toBe('群邀请')
    expect(sun.textContent).toContain('没填') // 电脑名没填
    // 老的设备码登录（mode = cli）还是原来的卡片：显示名、想要的 id、「批准…」
    expect(byText('button', '批准…', card('KQ7M-2XPD'))).toBeTruthy()
    expect(card('KQ7M-2XPD').textContent).toContain('想要的 id')
    expect($('.apply-plan', card('KQ7M-2XPD'))).toBeNull()
  })

  it('批准后会建什么写在卡片上：英文名 → 小写连字符编号；中文名 → 短编号 m-xxxx；bot 编号 = <编号>-bot', () => {
    const alice = $('.apply-plan', card('CJ9W-3NBX')).textContent
    expect(alice).toContain('Alice Smith（alice-smith）')
    expect(alice).toContain('alice-smith-bot')
    const zhao = $('.apply-plan', card('ZQ4R-7KMD')).textContent
    expect(zhao).toMatch(/赵六（m-[0-9a-z]{4}）/)
    expect(zhao).toMatch(/m-[0-9a-z]{4}-bot/)
    expect(zhao).toContain('角色「前端」')
  })

  it('一键「批准」：不弹窗，直接用建议的编号、显示名、bot 编号、角色批准（信任等级本地）；bot 和人当场建好，卡片消失，有提示和审计', async () => {
    byText('button', '批准', card('CJ9W-3NBX')).click()
    await waitFor(() => bot('alice-smith-bot'))
    expect(dialog()).toBeNull()
    const sent = bodyOf(approvePosts().at(-1))
    expect(sent).toMatchObject({ botId: 'alice-smith-bot', owner: 'alice-smith', ownerName: 'Alice Smith', trust: 'local' })
    expect(typeof sent.role).toBe('string')
    expect(bot('alice-smith-bot')).toMatchObject({ owner: 'alice-smith', status: 'active', displayName: 'Alice 的 DS Bot' })
    await waitFor(() => !card('CJ9W-3NBX'))
    expect(toast()).toContain('alice-smith-bot 已注册')
    expect(lastAudit(env.fake, 'admin.device.approve')).toMatchObject({ userCode: 'CJ9W-3NBX', botId: 'alice-smith-bot', owner: 'alice-smith', ownerName: 'Alice Smith' })
  })

  it('一键批准用申请里想要的角色（赵六想当前端）；中文名的人显示名是「赵六」', async () => {
    const plan = $('.apply-plan', card('ZQ4R-7KMD')).textContent
    const owner = /（(m-[0-9a-z]{4})）/.exec(plan)[1]
    byText('button', '批准', card('ZQ4R-7KMD')).click()
    await waitFor(() => bot(`${owner}-bot`))
    expect(bot(`${owner}-bot`)).toMatchObject({ role: 'frontend', owner })
    const sent = bodyOf(approvePosts().at(-1))
    expect(sent).toMatchObject({ owner, ownerName: '赵六', role: 'frontend' })
  })

  it('「改一改再批准…」：弹窗里都预填好了（bot id、主人编号、显示名、角色），可以改；改了以后按改的批准', async () => {
    byText('button', '改一改再批准…', card('CJ9W-3NBX')).click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('批准加入申请 CJ9W-3NBX')
    expect(dialog().textContent).toContain('不用他再做什么')
    expect(field('botId').value).toBe('alice-smith-bot')
    expect(field('owner').value).toBe('alice-smith')
    expect(field('ownerName').value).toBe('Alice Smith')
    expect(field('trust').value).toBe('local')
    expect(typeof field('role').value).toBe('string')
    expect(field('role').value).not.toBe('')
    expect(dialogOk().disabled).toBe(false) // 不用再填什么，直接点批准就行
    type(field('owner'), 'alice')
    type(field('botId'), 'alice-bot')
    type(field('ownerName'), 'Alice')
    dialogOk().click()
    await closed()
    expect(bot('alice-bot')).toMatchObject({ owner: 'alice' })
    expect(bodyOf(approvePosts().at(-1))).toMatchObject({ botId: 'alice-bot', owner: 'alice', ownerName: 'Alice' })
    await waitFor(() => !card('CJ9W-3NBX'))
  })

  it('已经有同名的人：卡片上提醒（可能是同一个人换电脑），一键批准还是按建议的新编号；改一改里可以填他原来的编号', async () => {
    byText('button', '批准', card('ZQ4R-7KMD')).click()
    await waitFor(() => !card('ZQ4R-7KMD'))
    const first = bodyOf(approvePosts().at(-1)).owner
    env.fake.state.devices.push({ ...device('CJ9W-3NBX'), userCode: 'DD1D-1111', applicantName: '赵六', displayName: '赵六的第二台', machine: '赵六的台式机', status: 'pending' })
    await env.view('overview')
    await env.view('pending')
    await waitFor(() => card('DD1D-1111'))
    const plan = $('.apply-plan', card('DD1D-1111')).textContent
    expect(plan).toContain(`已经有同名的人（编号 ${first}）`)
    expect(plan).toContain('改一改再批准')
    expect(plan).not.toMatch(new RegExp(`赵六（${first}）`)) // 建议的是新编号
  })

  it('拒绝：理由可不填；理由带给申请人；已处理的在「包括已处理的」里看得到理由；来自群邀请的拒绝以后名额还回去', async () => {
    const invite = () => env.fake.state.invites.find(i => i.id === 'INV-demo01')
    expect(invite().useCount).toBe(2)
    byText('button', '拒绝…', card('MV6T-2PQE')).click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('拒绝加入申请 MV6T-2PQE')
    expect(dialog().textContent).toContain('显示你写的理由')
    type(field('reason'), '不是后端组的')
    dialogOk().click()
    await closed()
    await waitFor(() => !card('MV6T-2PQE'))
    expect(device('MV6T-2PQE')).toMatchObject({ status: 'denied', denyReason: '不是后端组的' })
    expect(lastAudit(env.fake, 'admin.device.deny')).toMatchObject({ userCode: 'MV6T-2PQE', reason: '不是后端组的', invite: 'INV-demo01' })
    expect(invite().useCount).toBe(1) // 名额还回去
    expect(invite().uses.map(u => u.personName)).toEqual(['钱八'])
    const select = $('select[aria-label="显示哪些"]')
    select.value = 'all'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => card('HD8A-5RYU'))
    expect(card('HD8A-5RYU').textContent).toContain('拒绝理由')
    expect(card('HD8A-5RYU').textContent).toContain('不认识你，请先联系李雷')
    expect(byText('button', '批准', card('HD8A-5RYU'))).toBeUndefined() // 处理过的没有按钮
    // 不写理由也行
    byText('button', '拒绝…', card('CJ9W-3NBX')).click()
    await waitFor(dialog)
    dialogOk().click()
    await closed()
    await waitFor(() => device('CJ9W-3NBX').status === 'denied')
    expect(device('CJ9W-3NBX').denyReason).toBeNull()
  })

  it('一键批准被拒（规则不允许）时：提示里写原因，卡片还在，可以改一改再批准', async () => {
    device('CJ9W-3NBX').role = 'review' // 申请审核角色：本地 bot 不能担任
    await env.view('overview')
    await env.view('pending')
    await waitFor(() => card('CJ9W-3NBX'))
    byText('button', '批准', card('CJ9W-3NBX')).click()
    await waitFor(() => toast().includes('审核'))
    expect(bot('alice-smith-bot')).toBeUndefined()
    expect(card('CJ9W-3NBX')).toBeTruthy()
    byText('button', '改一改再批准…', card('CJ9W-3NBX')).click()
    await waitFor(dialog)
    type(field('trust'), 'hosted')
    dialogOk().click()
    await closed()
    expect(bot('alice-smith-bot')).toMatchObject({ role: 'review', trust: 'hosted' })
  })
})

describe('邀请同事…：多人邀请', () => {
  const openForm = async () => {
    byText('button', '邀请同事…').click()
    await waitFor(dialog)
  }
  const select = (name, value) => {
    const el = field(name)
    el.value = value
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }
  const hiddenOf = name => field(name).closest('.field').hidden
  const inviteBodies = () => env.fake.requests.filter(r => r.method === 'POST' && r.path.endsWith('/invites')).map(bodyOf)
  const mockClipboard = () => {
    const copied = []
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async t => void copied.push(t) }, configurable: true })
    return copied
  }

  beforeEach(async () => {
    env = await startEnv()
    await env.login()
    await env.view('bots')
  })

  it('选「一群人」：主人编号、显示名、bot 编号藏起来（也不再必填），出现「最多几个人」（默认 5）；选回「一个人」又出现', async () => {
    await openForm()
    expect(field('kind').value).toBe('one')
    expect(hiddenOf('maxUses')).toBe(true)
    expect(hiddenOf('owner')).toBe(false)
    expect(dialogOk().disabled).toBe(true) // 一个人：主人编号必填
    select('kind', 'group')
    expect(hiddenOf('maxUses')).toBe(false)
    expect(field('maxUses').value).toBe('5')
    for (const name of ['owner', 'ownerName', 'botId']) expect(hiddenOf(name), name).toBe(true)
    expect(dialogOk().disabled).toBe(false) // 不用填主人编号了
    type(field('maxUses'), '')
    expect(dialogOk().disabled).toBe(true) // 最多几个人必填
    type(field('maxUses'), '8')
    expect(dialogOk().disabled).toBe(false)
    select('kind', 'one')
    expect(hiddenOf('owner')).toBe(false)
    expect(hiddenOf('maxUses')).toBe(true)
    expect(dialogOk().disabled).toBe(true)
  })

  it('生成多人邀请：请求里有 maxUses、没有 owner / botId；弹窗说「最多 N 个人可以用」，给同事的话也一样；列表里是「多人邀请（最多 N 人）」「已用 0 / N」', async () => {
    const copied = mockClipboard()
    await openForm()
    select('kind', 'group')
    type(field('maxUses'), '8')
    select('role', 'frontend')
    type(field('note'), '前端组')
    dialogOk().click()
    await waitFor(() => dialog()?.textContent.includes('邀请已生成'))
    expect(inviteBodies()).toEqual([{ maxUses: 8, role: 'frontend', ttlHours: 72, trust: 'local', note: '前端组' }])
    const link = $('input.invite-link', dialog()).value
    expect($('textarea.invite-text', dialog()).value).toBe(`邀请你的 DS Bot 接入母舰：${link}（72 小时内有效，最多 8 人可以用）`)
    expect(dialog().textContent).toContain('最多 8 个人可以用')
    expect(dialog().textContent).toContain('贴到群里就行')
    expect(dialog().textContent).toContain('不用你再批准')
    byText('button', '复制这段话', dialog()).click()
    await waitFor(() => copied.length === 1)
    byText('button', '我复制好了，关闭', dialog()).click()
    await closed()
    await waitFor(() => $$('.invites-panel tbody tr').length === 1)
    const row = $('.invites-panel tbody tr')
    expect(row.textContent).toContain('多人邀请（最多 8 人）')
    expect(row.textContent).toContain('已用 0 / 8')
    expect(row.textContent).toContain('前端组')
    expect(row.textContent).toContain('待使用')
    expect(row.textContent).not.toContain('要批准')
    expect(lastAudit(env.fake, 'admin.invite.created')).toMatchObject({ maxUses: 8, role: 'frontend' })
  })

  it('「要你批准」：请求里 requireApproval: true；给同事的话和弹窗里说清楚接入前要管理员批准；列表有「要批准」标记；一次性邀请也能要批准', async () => {
    await openForm()
    select('kind', 'group')
    select('requireApproval', 'yes')
    dialogOk().click()
    await waitFor(() => dialog()?.textContent.includes('邀请已生成'))
    expect(inviteBodies()[0]).toMatchObject({ maxUses: 5, requireApproval: true })
    expect($('textarea.invite-text', dialog()).value).toContain('（72 小时内有效，最多 5 人可以用，用了以后要管理员批准）')
    expect(dialog().textContent).toContain('你批准了他才接入')
    byText('button', '我复制好了，关闭', dialog()).click()
    await closed()
    await waitFor(() => $$('.invites-panel tbody tr').length === 1)
    expect($('.invites-panel tbody tr').textContent).toContain('要批准')

    await openForm()
    type(field('owner'), 'zhangsan')
    select('requireApproval', 'yes')
    dialogOk().click()
    await waitFor(() => dialog()?.textContent.includes('邀请已生成'))
    expect(inviteBodies()[1]).toMatchObject({ owner: 'zhangsan', requireApproval: true })
    expect(inviteBodies()[1].maxUses).toBeUndefined()
    expect($('textarea.invite-text', dialog()).value).toContain('（72 小时内有效，只能用一次，接入前要管理员批准）')
  })

  it('不选「要你批准」：请求里没有 requireApproval（一次性邀请的请求和以前一模一样）', async () => {
    await openForm()
    type(field('owner'), 'zhangsan')
    dialogOk().click()
    await waitFor(() => dialog()?.textContent.includes('邀请已生成'))
    expect(inviteBodies()[0]).toMatchObject({ owner: 'zhangsan', role: expect.any(String), ttlHours: 72, trust: 'local' })
    expect(Object.keys(inviteBodies()[0])).not.toContain('requireApproval')
    expect(Object.keys(inviteBodies()[0])).not.toContain('maxUses')
  })

  it('最多几个人不合法（接口拒绝）：原因显示在表单里，弹窗不关', async () => {
    await openForm()
    select('kind', 'group')
    type(field('maxUses'), '500')
    dialogOk().click()
    await waitFor(() => $('.form-error', dialog())?.textContent)
    expect($('.form-error', dialog()).textContent).toContain('1～100')
    expect(env.fake.state.invites).toHaveLength(0)
  })
})

describe('邀请列表：多人邀请的使用情况', () => {
  beforeEach(async () => {
    env = await startEnv({ fake: { applications: true } })
    await env.login()
    await env.view('bots')
    await waitFor(() => $$('.invites-panel tbody tr').length === 1)
  })

  it('显示已用 / 上限、要批准标记、每个人（填的名字 + 接入的 bot，等批准的标「等你批准」）', () => {
    const row = $('.invites-panel tbody tr')
    expect(row.textContent).toContain('多人邀请（最多 5 人）')
    expect(row.textContent).toContain('已用 2 / 5')
    expect(row.textContent).toContain('要批准')
    expect(row.textContent).toContain('后端组新同事')
    const uses = $$('.invite-uses li', row)
    expect(uses).toHaveLength(2)
    expect(uses[0].textContent).toContain('钱八')
    expect($('code', uses[0]).textContent).toBe('qian-bot')
    expect(uses[1].textContent).toContain('孙七')
    expect(uses[1].textContent).toContain('等你批准')
    expect($('.invites-panel').open).toBe(true)
  })

  it('作废：提示说已经用掉的名额不受影响；作废后状态变成已作废', async () => {
    byText('button', '作废…', $('.invites-panel tbody tr')).click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('作废邀请：多人邀请（最多 5 人）')
    expect(dialog().textContent).toContain('已经用掉的 2 个名额不受影响')
    dialogOk().click()
    await closed()
    await waitFor(() => $('.invites-panel tbody tr').textContent.includes('已作废'))
    expect(lastAudit(env.fake, 'admin.invite.revoked')).toMatchObject({ invite: 'INV-demo01', maxUses: 5, useCount: 2 })
  })

  it('名额用满了：状态是「已使用」、时间写「用满于」，没有作废按钮', async () => {
    const inv = env.fake.state.invites[0]
    inv.useCount = 5
    await env.view('overview')
    await env.view('bots')
    await waitFor(() => $$('.invites-panel tbody tr').length === 1)
    const row = $('.invites-panel tbody tr')
    expect(row.textContent).toContain('已使用')
    expect(row.textContent).toContain('用满于')
    expect(byText('button', '作废…', row)).toBeUndefined()
  })
})
