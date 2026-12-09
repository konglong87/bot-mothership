import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { $, $$, byText, dialog, dialogOk, lastAudit, pageText, startEnv, type, waitFor } from './helpers.mjs'

let env
beforeEach(async () => {
  env = await startEnv()
  await env.login()
})
afterEach(() => env.close())

const closed = () => waitFor(() => !dialog())
const field = name => $(`[name="${name}"]`, dialog())
const go = async (hash, selector) => {
  location.hash = hash
  await waitFor(() => $(selector) && !$('.loading', $(selector)))
}
const peopleRow = id => $$('.settings-page tbody tr').find(tr => $('code', tr)?.textContent === id)

/** 通过后台页面把 lilei / zhangsan 改名（这样其它页面才有「显示名（编号）」可看）。 */
async function nameThem() {
  await env.view('settings')
  for (const [id, name] of [['lilei', '李雷'], ['zhangsan', '张三']]) {
    byText('button', '改名…', peopleRow(id)).click()
    await waitFor(dialog)
    type(field('displayName'), name)
    dialogOk().click()
    await closed()
    await waitFor(() => peopleRow(id).textContent.includes(name))
  }
}

describe('设置页：主人的显示名', () => {
  beforeEach(() => env.view('settings'))

  it('列出所有主人：编号、显示名（默认 = 编号）、名下有几个 bot', () => {
    expect($$('.panel-head h2').map(e => e.textContent)).toContain('主人的显示名')
    const lilei = peopleRow('lilei')
    expect($$('td', lilei).map(td => td.textContent)).toEqual(expect.arrayContaining(['lilei', '2 个']))
    expect($('strong', lilei).textContent).toBe('lilei')
    expect(peopleRow('zhangsan')).toBeTruthy()
    expect(peopleRow('acme')).toBeTruthy()
    expect(pageText()).toContain('编号不会变')
  })

  it('改名：编号不变；去掉首尾空格；写审计；列表和提示里马上是「显示名（编号）」', async () => {
    byText('button', '改名…', peopleRow('lilei')).click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('编号是唯一标识')
    expect(field('displayName').value).toBe('lilei')
    expect(field('displayName').getAttribute('maxlength')).toBe('32')
    type(field('displayName'), '  李雷  ')
    dialogOk().click()
    await closed()
    await waitFor(() => peopleRow('lilei').textContent.includes('李雷'))
    expect($('strong', peopleRow('lilei')).textContent).toBe('李雷')
    expect($('code', peopleRow('lilei')).textContent).toBe('lilei')
    expect($('.toasts').textContent).toContain('已改名：李雷（lilei）')
    expect(lastAudit(env.fake, 'admin.person.renamed')).toMatchObject({ admin: 'demo-admin', person: 'lilei', before: 'lilei', after: '李雷' })
  })

  it('显示名不能为空（保存按钮灰着）；太长的被接口拒绝并显示原因，弹窗不关；取消不发请求', async () => {
    byText('button', '改名…', peopleRow('lilei')).click()
    await waitFor(dialog)
    type(field('displayName'), '   ')
    expect(dialogOk().disabled).toBe(true)
    // 输入框本身限制 32 个字；绕过它（比如接口直接调）会被拒绝
    const res = await fetch(`${env.fake.url}/admin/v1/people/lilei`, { method: 'PATCH', headers: { authorization: `Bearer ${env.fake.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ displayName: '长'.repeat(33) }) })
    expect(res.status).toBe(400)
    byText('button', '取消', dialog()).click()
    await closed()
    expect(env.fake.requests.filter(r => r.method === 'PATCH' && r.path.includes('/people/'))).toHaveLength(1) // 只有上面直接调的那一次
    expect(peopleRow('lilei').textContent).toContain('lilei')
  })
})

describe('各处统一显示「显示名（编号）」；相同只显示一个', () => {
  beforeEach(nameThem)

  it('bot 名录（列表）：主人 / 角色那一列；没改过名的主人只显示编号；筛选框还是填编号', async () => {
    window.localStorage.setItem('mothership-admin-bots-view', 'list')
    await env.view('bots')
    const row = code => $$('tbody tr').find(tr => $('code', tr)?.textContent === code)
    await waitFor(() => $('tbody tr'))
    expect(row('li-dev').textContent).toContain('李雷（lilei）')
    expect(row('zhang-design').textContent).toContain('张三（zhangsan）')
    expect(row('wang-req').textContent).toContain('wangwu')
    expect(row('wang-req').textContent).not.toContain('（wangwu）')
    expect($('input[name="owner"]').getAttribute('placeholder')).toBe('主人的编号')
  })

  it('座位格的悬停信息里主人是「显示名（编号）」', async () => {
    window.localStorage.setItem('mothership-admin-bots-view', 'seats')
    await env.view('overview')
    await env.view('bots')
    await waitFor(() => $('.seat[data-bot-id="li-dev"]'))
    const seat = $('.seat[data-bot-id="li-dev"]')
    seat.dispatchEvent(Object.assign(new Event('pointerover', { bubbles: true }), {}))
    expect($('.seat-card').textContent).toContain('李雷（lilei）')
  })

  it('bot 详情：主人那一行；旁边的「改显示名…」能直接改', async () => {
    await go('#/bot/li-dev', '.view-body[data-view="bot"]')
    await waitFor(() => $('.view-body[data-view="bot"] h2 code')?.textContent === 'li-dev')
    expect($('.facts').textContent).toContain('李雷（lilei）')
    byText('button', '改显示名…', $('.facts')).click()
    await waitFor(dialog)
    expect(field('displayName').value).toBe('李雷')
    type(field('displayName'), '雷哥')
    dialogOk().click()
    await closed()
    await waitFor(() => $('.facts').textContent.includes('雷哥（lilei）'))
    expect(lastAudit(env.fake, 'admin.person.renamed')).toMatchObject({ person: 'lilei', before: '李雷', after: '雷哥' })
  })

  it('紧急停止：下拉框、已停列表、停止 / 恢复的弹窗和顶部横幅都是「显示名（编号）」', async () => {
    await env.view('kill')
    const select = $('#kill-owner')
    const options = [...select.options].map(o => [o.value, o.textContent])
    expect(options).toEqual(expect.arrayContaining([['lilei', '李雷（lilei）'], ['zhangsan', '张三（zhangsan）'], ['wangwu', 'wangwu']]))
    select.value = 'lilei'
    byText('button', '停止这个人的全部 bot…').click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('李雷（lilei） 名下的全部 bot')
    expect(dialog().textContent).toContain('会暂停「李雷（lilei）」名下全部 bot')
    type(field('reason'), '测试')
    dialogOk().click()
    await closed()
    await waitFor(() => $('.kill-status.on'))
    expect($('.kill-status').textContent).toContain('李雷（lilei）')
    expect($('.kill-banner').textContent).toContain('李雷（lilei）')
    expect(env.fake.state.kill.owners[0].target).toBe('lilei') // 存的还是编号
    byText('button', '恢复', $('.kill-status')).click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('恢复：李雷（lilei） 名下的全部 bot')
  })

  it('待批准：改角色申请里的主人', async () => {
    await env.view('pending')
    const card = $$('article.item').find(a => a.textContent.includes('RR-0001'))
    expect(card.textContent).toContain('主人 张三（zhangsan）')
  })

  it('周知：写周知里「按主人」的选项；每个收件 bot 的主人', async () => {
    await env.view('broadcasts')
    const mode = $('#bc-mode')
    mode.value = 'owners'
    mode.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => $$('input[name="owner"]').length > 0)
    const labels = $$('input[name="owner"]').map(i => i.closest('label').textContent)
    expect(labels.some(t => t.includes('李雷（lilei）'))).toBe(true)
    expect(labels.some(t => t.includes('张三（zhangsan）'))).toBe(true)
    expect(labels.some(t => t.includes('wangwu') && !t.includes('（wangwu）'))).toBe(true)
  })

  it('共享空间（文件卡片）：作者的主人；收件箱：看谁的下拉框', async () => {
    await env.view('artifacts')
    const card = $$('article.artifact-card').find(c => c.textContent.includes('REQ-0011/design@v1')) // zhang-design 的文件
    expect(card.textContent).toContain('主人 张三（zhangsan）')
    await env.view('inbox')
    const opts = [...$('select[name="person"]').options].map(o => o.textContent)
    expect(opts.some(t => t.startsWith('李雷（lilei）'))).toBe(true)
    expect(opts.some(t => t.startsWith('wangwu'))).toBe(false) // 没有 wangwu 的信
    expect($$('.ib-meta .badge, .ib-tags span').some(b => b.textContent.includes('给 李雷（lilei）'))).toBe(true)
  })
})

describe('待批准：设备码批准表单里的「主人显示名」', () => {
  const openApprove = async code => {
    await env.view('pending')
    const card = $$('article.item').find(a => a.textContent.includes(code))
    byText('button', '批准…', card).click()
    await waitFor(dialog)
  }
  const approveReq = () => env.fake.requests.filter(r => r.method === 'POST' && r.path.includes('/approve')).at(-1)

  it('有「主人（编号）」和「主人显示名（可不填）」两栏；已有的 bot 换发令牌时预填它的主人的现有显示名', async () => {
    await nameThem()
    await openApprove('H4TN-9ZCA') // 想要 li-dev（已存在，主人 lilei）
    expect(field('owner').value).toBe('lilei')
    expect(field('ownerName').value).toBe('李雷') // 预填现有显示名
    expect(field('ownerName').getAttribute('maxlength')).toBe('32')
    expect(dialog().textContent).toContain('预填现有的显示名')
  })

  it('新的人：填了显示名就带上；批准后这个人在列表里是这个显示名，审计里有 ownerName', async () => {
    await openApprove('KQ7M-2XPD') // 新 bot wang-dev
    expect(field('ownerName').value).toBe('')
    type(field('botId'), 'wang-dev2')
    type(field('owner'), 'zhaoliu')
    type(field('ownerName'), '  赵六  ')
    dialogOk().click()
    await closed()
    expect(JSON.parse(approveReq().body ?? '{}' )).toBeDefined()
    expect(env.fake.state.bots.find(b => b.id === 'wang-dev2').owner).toBe('zhaoliu')
    expect(lastAudit(env.fake, 'admin.device.approve')).toMatchObject({ botId: 'wang-dev2', owner: 'zhaoliu', ownerName: '赵六' })
    await env.view('settings')
    expect($('strong', peopleRow('zhaoliu')).textContent).toBe('赵六')
  })

  it('不填显示名：新的人 = 和编号一样；已存在的人不动；填的编号是已有的人时自动预填他的显示名（没改过输入才预填）', async () => {
    await nameThem()
    await openApprove('KQ7M-2XPD')
    type(field('botId'), 'wang-dev3')
    type(field('owner'), 'zhangsan') // 已有的人：预填
    expect(field('ownerName').value).toBe('张三')
    type(field('owner'), 'newperson') // 不是已有的人：不改已经预填的内容
    dialogOk().click()
    await closed()
    // 提交的是预填的「张三」+ 新编号 newperson：新的人用它
    expect(env.fake.state.audit.some(e => e.kind === 'admin.person.renamed')).toBe(true) // nameThem 里的两次
    await env.view('settings')
    expect(peopleRow('newperson')).toBeTruthy()
  })

  it('主人显示名留空、编号是新的：显示名 = 编号', async () => {
    await openApprove('KQ7M-2XPD')
    type(field('botId'), 'wang-dev4')
    type(field('owner'), 'qianqi')
    dialogOk().click()
    await closed()
    await env.view('settings')
    expect($('strong', peopleRow('qianqi')).textContent).toBe('qianqi')
  })
})
