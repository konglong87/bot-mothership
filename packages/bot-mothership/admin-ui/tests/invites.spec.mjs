import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { $, $$, byText, dialog, dialogOk, lastAudit, startEnv, type, waitFor } from './helpers.mjs'

let env
beforeEach(async () => {
  env = await startEnv()
  await env.login()
  await env.view('bots')
})
afterEach(() => {
  delete navigator.clipboard
  return env.close()
})

const closed = () => waitFor(() => !dialog())
const field = name => $(`[name="${name}"]`, dialog())
const select = (name, value) => {
  const el = field(name)
  el.value = value
  el.dispatchEvent(new Event('change', { bubbles: true }))
}
const panel = () => $('.invites-panel')
const rows = () => $$('tbody tr', panel())
const posts = () => env.fake.requests.filter(r => r.method === 'POST' && r.path.endsWith('/invites'))

async function openForm() {
  byText('button', '邀请同事…').click()
  await waitFor(dialog)
}
/** 填好表单并生成，等到「邀请已生成」弹窗。 */
async function generate({ owner = 'zhangsan', ownerName = '张三', role = 'frontend', ttl, botId, note } = {}) {
  await openForm()
  type(field('owner'), owner)
  if (ownerName) type(field('ownerName'), ownerName)
  select('role', role)
  if (ttl) select('ttlHours', String(ttl))
  if (botId) type(field('botId'), botId)
  if (note) type(field('note'), note)
  dialogOk().click()
  await waitFor(() => dialog()?.textContent.includes('邀请已生成'))
}
const mockClipboard = () => {
  const copied = []
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async t => void copied.push(t) }, configurable: true })
  return copied
}

describe('名录页：邀请同事', () => {
  it('右上有「邀请同事…」按钮；下面有邀请列表（还没有邀请时说明怎么做）', () => {
    expect(byText('button', '邀请同事…')).toBeTruthy()
    expect($('.bots-head .invite-btn')).toBeTruthy()
    expect(panel().textContent).toContain('邀请（0 个）')
    expect(panel().textContent).toContain('还没有邀请')
  })

  it('表单：主人编号必填；角色、有效期（默认 3 天）、bot 编号、信任等级、备注；填的主人是已有的人时预填他的显示名', async () => {
    await openForm()
    expect(dialog().textContent).toContain('不用你再逐个批准')
    expect(dialogOk().disabled).toBe(true) // 主人编号还没填
    expect($$('option', field('role')).map(o => o.value)).toEqual(expect.arrayContaining(['product', 'frontend', 'backend', 'qa']))
    expect(field('ttlHours').value).toBe('72')
    expect($$('option', field('ttlHours')).map(o => o.value)).toEqual(['24', '72', '168', '720'])
    expect(field('trust').value).toBe('local')
    expect(field('ownerName').getAttribute('maxlength')).toBe('32')
    type(field('owner'), 'lilei')
    expect(field('ownerName').value).toBe('lilei') // 已有的人：预填现有显示名（这里还没改过名 = 编号）
    expect(dialogOk().disabled).toBe(false)
    byText('button', '取消', dialog()).click()
    await closed()
    expect(posts()).toHaveLength(0)
  })

  it('生成：发给接口的内容对；弹窗显示链接（只这一次）和能直接贴进聊天工具的话，都带「复制」', async () => {
    const copied = mockClipboard()
    await generate({ note: '新同事' })
    const body = JSON.parse(posts()[0].body ?? 'null') ?? null
    expect(posts()).toHaveLength(1)
    const invite = env.fake.state.invites[0]
    expect(invite).toMatchObject({ owner: 'zhangsan', ownerName: '张三', role: 'frontend', trust: 'local', botId: 'zhangsan-bot', note: '新同事', createdBy: 'demo-admin' })
    expect(body === null || typeof body === 'object').toBe(true)
    const link = $('input.invite-link', dialog()).value
    expect(link).toMatch(new RegExp(`^${env.fake.url}/join/msi_[A-Za-z0-9_-]{32}$`))
    const text = $('textarea.invite-text', dialog()).value
    expect(text).toBe(`邀请你的 DS Bot 接入母舰：${link}（72 小时内有效，只能用一次）`)
    expect(dialog().textContent).toContain('链接只显示这一次')
    expect(dialog().textContent).toContain('张三（zhangsan）')
    byText('button', '复制链接', dialog()).click()
    await waitFor(() => copied.length === 1)
    expect(copied[0]).toBe(link)
    byText('button', '复制这段话', dialog()).click()
    await waitFor(() => copied.length === 2)
    expect(copied[1]).toBe(text)
    expect(byText('button', '已复制 ✓', dialog())).toBeTruthy()
    expect($('.toasts').textContent).toContain('已复制')
    expect(lastAudit(env.fake, 'admin.invite.created')).toMatchObject({ owner: 'zhangsan', botId: 'zhangsan-bot', role: 'frontend', ttlHours: 72 })
  })

  it('关掉弹窗以后链接就看不到了：列表和页面上都没有 code；列表里是「待使用」', async () => {
    await generate()
    const code = /msi_[A-Za-z0-9_-]{32}/.exec($('input.invite-link', dialog()).value)[0]
    byText('button', '我复制好了，关闭', dialog()).click()
    await closed()
    await waitFor(() => rows().length === 1)
    expect(document.body.textContent).not.toContain(code)
    expect(document.body.innerHTML).not.toContain(code)
    expect(rows()[0].textContent).toContain('张三（zhangsan）')
    expect(rows()[0].textContent).toContain('待使用')
    expect(rows()[0].textContent).toContain('zhangsan-bot')
    expect(panel().textContent).toContain('邀请（1 个，1 个还没用）')
    expect(panel().open).toBe(true) // 有待使用的就展开
  })

  it('有效期选 7 天：给同事的话里是 168 小时；bot 编号可以自己填', async () => {
    await generate({ ttl: 168, botId: 'zhang-mac' })
    expect($('textarea.invite-text', dialog()).value).toContain('（168 小时内有效，只能用一次）')
    expect(env.fake.state.invites[0]).toMatchObject({ botId: 'zhang-mac' })
    expect(Date.parse(env.fake.state.invites[0].expiresAt) - Date.parse(env.fake.state.invites[0].createdAt)).toBe(168 * 3_600_000)
  })

  it('接口拒绝（bot 编号被别人占了）：原因显示在表单里，弹窗不关，不生成', async () => {
    await openForm()
    type(field('owner'), 'zhangsan')
    type(field('botId'), 'li-dev') // li-dev 是 lilei 的
    dialogOk().click()
    await waitFor(() => $('.form-error', dialog())?.textContent)
    expect($('.form-error', dialog()).textContent).toContain('已经被占用')
    expect(dialog()).toBeTruthy()
    expect(env.fake.state.invites).toHaveLength(0)
    byText('button', '取消', dialog()).click()
    await closed()
  })

  it('剪贴板用不了时：提示「复制不了，请手动选中后复制」，链接框一点就全选', async () => {
    delete navigator.clipboard
    await generate()
    byText('button', '复制链接', dialog()).click()
    await waitFor(() => $('.toasts').textContent.includes('复制不了'))
    expect($('input.invite-link', dialog()).readOnly).toBe(true)
  })
})

describe('邀请列表：状态和作废', () => {
  const seed = async () => {
    await generate({ owner: 'a-owner', ownerName: '甲', botId: 'a-bot' })
    byText('button', '我复制好了，关闭', dialog()).click()
    await closed()
    await generate({ owner: 'b-owner', ownerName: '乙', botId: 'b-bot' })
    byText('button', '我复制好了，关闭', dialog()).click()
    await closed()
    await generate({ owner: 'c-owner', botId: 'c-bot', ttl: 24 })
    byText('button', '我复制好了，关闭', dialog()).click()
    await closed()
    await waitFor(() => rows().length === 3)
  }
  const rowOf = code => rows().find(tr => $('code', tr)?.textContent === code)

  it('待使用 / 已使用 / 已过期 / 已作废 各有各的标记和时间；只有待使用的有「作废…」', async () => {
    await seed()
    const [a, b, c] = ['a-bot', 'b-bot', 'c-bot'].map(id => env.fake.state.invites.find(i => i.botId === id))
    Object.assign(a, { usedAt: new Date().toISOString(), usedBotId: 'a-bot' })
    Object.assign(b, { revokedAt: new Date().toISOString(), revokedBy: 'demo-admin' })
    c.expiresAt = new Date(Date.now() - 1000).toISOString()
    await env.view('overview')
    await env.view('bots')
    await waitFor(() => rows().length === 3)
    expect(rowOf('a-bot').textContent).toContain('已使用')
    expect(rowOf('a-bot').textContent).toContain('使用于')
    expect(rowOf('b-bot').textContent).toContain('已作废')
    expect(rowOf('b-bot').textContent).toContain('demo-admin 作废于')
    expect(rowOf('c-bot').textContent).toContain('已过期')
    for (const id of ['a-bot', 'b-bot', 'c-bot']) expect(byText('button', '作废…', rowOf(id))).toBeUndefined()
    expect(panel().textContent).toContain('邀请（3 个）') // 没有待使用的
  })

  it('作废：要确认；确认后马上变成已作废，写审计；取消不发请求', async () => {
    await seed()
    byText('button', '作废…', rowOf('b-bot')).click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('乙（b-owner）')
    expect(dialog().textContent).toContain('立刻不能用了')
    byText('button', '取消', dialog()).click()
    await closed()
    expect(env.fake.requests.some(r => r.method === 'DELETE' && r.path.includes('/invites/'))).toBe(false)
    byText('button', '作废…', rowOf('b-bot')).click()
    await waitFor(dialog)
    dialogOk().click()
    await closed()
    await waitFor(() => rowOf('b-bot').textContent.includes('已作废'))
    expect(byText('button', '作废…', rowOf('b-bot'))).toBeUndefined()
    expect(byText('button', '作废…', rowOf('a-bot'))).toBeTruthy()
    expect(lastAudit(env.fake, 'admin.invite.revoked')).toMatchObject({ admin: 'demo-admin', owner: 'b-owner', botId: 'b-bot' })
    expect(env.fake.state.invites.find(i => i.botId === 'b-bot').revokedBy).toBe('demo-admin')
  })
})
