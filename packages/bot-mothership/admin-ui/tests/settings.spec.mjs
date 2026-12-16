import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { $, $$, byText, dialog, dialogOk, lastAudit, pageText, startEnv, type, waitFor } from './helpers.mjs'

/**
 * 1.1.2 设置页重构：分 4 组、每项一行、统一的保存栏（改了 N 项 · 理由 · 撤销 · 保存）、
 * 保存前确认「改前 → 改后」、部分失败逐项标红、搜索、恢复默认、窄屏。
 */
let env
beforeEach(async () => {
  env = await startEnv()
  await env.login()
  await env.view('settings')
})
afterEach(() => env.close())

const rowOf = key => $(`.setting-row[data-key="${key}"]`)
const input = key => $(`input[name="${key}"]`)
const edit = (key, value) => type(input(key), String(value))
const flip = key => {
  const box = input(key)
  box.checked = !box.checked
  box.dispatchEvent(new Event('change', { bubbles: true }))
}
const pick = (key, value) => $(`.segmented[data-key="${key}"] .seg-btn[data-value="${value}"]`).click()
const picked = key => $(`.segmented[data-key="${key}"] [aria-checked="true"]`).dataset.value
const navItem = group => $(`.settings-nav [data-group="${group}"]`)
const pane = group => $(`.settings-pane[data-pane="${group}"]`)
const bar = () => $('.save-bar')
const saveButton = () => byText('button', '保存', bar())
const undoButton = () => byText('button', '撤销', bar())
const countText = () => $('.save-count', bar()).textContent
const closed = () => waitFor(() => !dialog())
const patches = () => env.fake.requests.filter(r => r.method === 'PATCH' && r.path.includes('/settings/')).map(r => ({ path: r.path.split('/admin/v1/')[1], body: typeof r.body === 'string' ? JSON.parse(r.body) : r.body }))
const resets = () => env.fake.requests.filter(r => r.method === 'POST' && r.path.endsWith('/reset') && r.path.includes('/settings/'))
const visibleRows = () => $$('.setting-row').filter(r => !r.closest('[hidden]') && !r.hidden)
const search = text => type($('#settings-search'), text)
const confirmSave = async () => {
  saveButton().click()
  await waitFor(dialog)
}

describe('设置页 1.1.2：分组', () => {
  it('左边是 4 个分组的小目录（团队 / 唤醒与发送 / 隐私与记录 / 其他入口），默认显示「团队」，点哪个显示哪个', () => {
    const items = $$('.settings-nav [data-group]')
    expect(items.map(i => i.textContent.replace(/\d+$/, ''))).toEqual(['团队', '唤醒与发送', '隐私与记录', '其他入口'])
    expect($('.settings-nav').getAttribute('role')).toBe('tablist')
    expect(navItem('team').getAttribute('aria-selected')).toBe('true')
    expect(pane('team').hidden).toBe(false)
    for (const g of ['send', 'privacy', 'links']) expect(pane(g).hidden).toBe(true)
    navItem('send').click()
    expect(pane('send').hidden).toBe(false)
    expect(pane('team').hidden).toBe(true)
    expect(navItem('send').getAttribute('aria-selected')).toBe('true')
    expect(navItem('team').getAttribute('aria-selected')).toBe('false')
  })

  it('每一组里有哪些项：团队 4 项 + 主人显示名；唤醒与发送 9 项；隐私与记录 7 项；其他入口只有两个链接', () => {
    const keys = g => $$('.setting-row', pane(g)).map(r => r.dataset.key)
    expect(keys('team')).toEqual(['name', 'sameOwnerPolicy', 'sameOwnerMax', 'directory'])
    expect($$('tbody tr', pane('team')).length).toBeGreaterThan(0) // 主人的显示名
    expect(keys('send')).toEqual(['dailyDefault', 'rate.perMinute', 'rate.perDay', 'breaker.windowMinutes', 'breaker.maxMessages', 'quarantine.repeatCount', 'quarantine.repeatWindowMinutes', 'quarantine.fanoutCount', 'quarantine.fanoutWindowSeconds'])
    expect(keys('privacy')).toEqual(['enabled', 'retentionDays', 'aiReplies', 'aiRetentionDays', 'segmentGapMinutes', 'reasonOptional', 'enabled'])
    expect($$('.setting-row', pane('links'))).toHaveLength(0)
    const links = $$('a', pane('links'))
    expect(links.map(a => [$('strong', a).textContent, a.getAttribute('href')])).toEqual([['接力设置', '#/relay'], ['仓库交付设置', '#/delivery-cards']])
  })

  it('旧的「每张卡片一个标题」不见了；卡片自己的保存按钮和理由框都去掉了，只有页面底部一条保存栏', () => {
    expect($$('.panel-head h2')).toHaveLength(0)
    expect($$('.setting-row')).toHaveLength(20)
    expect(byText('button', '保存', $('.settings-main'))).toBeUndefined()
    expect($$('input[name="reason"]')).toHaveLength(1)
    expect(bar().hidden).toBe(true) // 没改动时不显示
  })

  it('每一项一行：左边名称加一句说明，右边是控件；控件按类型选（数字=带单位的输入框，是/否=开关，几个固定选项=分段按钮，名字=文字框）', () => {
    for (const row of $$('.setting-row')) {
      expect($('.set-name', row).textContent.length).toBeGreaterThan(0)
      expect($('.set-desc', row).textContent.length).toBeGreaterThan(5)
    }
    expect(input('rate.perDay').type).toBe('text')
    expect(rowOf('rate.perDay').textContent).toContain('条')
    expect(rowOf('quarantine.fanoutWindowSeconds').textContent).toContain('秒')
    expect(input('enabled').type).toBe('checkbox')
    expect(input('enabled').getAttribute('role')).toBe('switch')
    expect(input('reasonOptional').getAttribute('role')).toBe('switch')
    expect($$('.seg-btn', rowOf('sameOwnerPolicy')).map(b => b.textContent)).toEqual(['自动批准', '管理员审批'])
    expect($$('.seg-btn', rowOf('directory')).map(b => b.textContent)).toEqual(['团队可见', '只给同角色', '隐藏'])
    expect(picked('sameOwnerPolicy')).toBe('auto')
    expect(picked('directory')).toBe('team')
    expect(input('name').type).toBe('text')
    // 名称都是标签，点名称就聚焦控件
    for (const key of ['name', 'sameOwnerMax', 'dailyDefault', 'rate.perDay', 'enabled', 'retentionDays', 'reasonOptional']) expect($(`label[for="${input(key).id}"]`)).toBeTruthy()
    expect(rowOf('rate.perDay').textContent).toContain('默认 500 条 · 范围 1～100000')
  })

  it('品牌名这一项的说明：改完约半分钟内各成员插件跟着变，或者点面板刷新（不再说要重启）', () => {
    const desc = $('.set-desc', rowOf('name')).textContent
    expect(desc).toContain('改完约半分钟内各成员插件跟着变，或者点面板刷新')
    expect(pageText()).not.toContain('改完要重启')
  })

  it('每个卡片有一句按当前值写的摘要；页头有说明和「修改历史」', () => {
    navItem('send').click()
    expect($('.setting-group[data-card="breaker"] .setting-summary').textContent).toContain('10 分钟内互发超过 20 条消息就熔断')
    expect($('.setting-group[data-card="quarantine"] .setting-summary').textContent).toContain('60 秒内发给了 5 个不同的对象')
    expect($('.setting-group[data-card="rate"] .setting-summary').textContent).toContain('每分钟最多发 20 条、每天最多发 500 条')
    expect(pageText()).toContain('马上生效，不用改配置文件、不用重启')
    expect(pageText()).toContain('还没有人改过')
    expect($('.page-head-actions a').textContent).toBe('修改历史')
  })
})

describe('设置页 1.1.2：搜索', () => {
  it('按名称过滤：只留命中的项，命中的高亮，其他项和没命中的分组都收起；目录上显示每组命中几项', () => {
    search('被唤醒')
    expect(visibleRows().map(r => r.dataset.key)).toEqual(['dailyDefault'])
    expect(rowOf('dailyDefault').classList.contains('hit')).toBe(true)
    expect($('mark', rowOf('dailyDefault')).textContent).toBe('被唤醒')
    expect(pane('send').hidden).toBe(false)
    expect(pane('team').hidden).toBe(true)
    expect(navItem('send').textContent).toContain('1')
    expect(navItem('team').textContent).not.toMatch(/\d/)
  })

  it('也按说明过滤，跨分组一起找；第一个命中的会滚动到那里', () => {
    const scrolled = []
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function scroll() {
      scrolled.push(this)
    }
    try {
      search('刷屏')
      const keys = visibleRows().map(r => r.dataset.key)
      expect(keys).toContain('quarantine.repeatCount')
      expect(keys).not.toContain('rate.perDay')
      expect(scrolled[0]).toBe(rowOf(keys[0]))
      search('保留')
      expect(visibleRows().map(r => r.dataset.key)).toContain('retentionDays')
      expect(pane('privacy').hidden).toBe(false)
      expect(pane('send').hidden).toBe(true)
    } finally {
      Element.prototype.scrollIntoView = original
    }
  })

  it('什么都没命中：显示一句「没有找到」；清掉搜索框回到原来的分组，所有项又出来', () => {
    navItem('privacy').click()
    search('这个词不存在')
    expect(visibleRows()).toHaveLength(0)
    expect($('.settings-empty').hidden).toBe(false)
    expect($('.settings-empty').textContent).toContain('没有找到')
    search('')
    expect($('.settings-empty').hidden).toBe(true)
    expect(pane('privacy').hidden).toBe(false)
    expect(pane('team').hidden).toBe(true)
    expect(visibleRows().map(r => r.dataset.key)).toEqual(['enabled', 'retentionDays', 'aiReplies', 'aiRetentionDays', 'segmentGapMinutes', 'reasonOptional', 'enabled'])
    expect($$('mark')).toHaveLength(0)
  })

  it('搜索不影响已经改了还没保存的值', () => {
    navItem('send').click()
    edit('rate.perDay', 600)
    search('唤醒')
    search('')
    expect(input('rate.perDay').value).toBe('600')
    expect(countText()).toContain('1')
  })
})

describe('设置页 1.1.2：改动计数、撤销', () => {
  it('每改一项，保存栏的「改了 N 项」就加一；改回原值就不算；改过的行标「未保存」', () => {
    expect(bar().hidden).toBe(true)
    navItem('send').click()
    edit('rate.perDay', 600)
    expect(bar().hidden).toBe(false)
    expect(countText()).toBe('改了 1 项')
    expect(rowOf('rate.perDay').classList.contains('dirty')).toBe(true)
    expect($('.dirty-tag', rowOf('rate.perDay')).textContent).toBe('未保存')
    flip('enabled')
    pick('directory', 'role')
    expect(countText()).toBe('改了 3 项')
    expect($('.save-bar input[name="reason"]')).toBeTruthy()
    edit('rate.perDay', 500)
    expect(countText()).toBe('改了 2 项')
    expect(rowOf('rate.perDay').classList.contains('dirty')).toBe(false)
    pick('directory', 'team')
    flip('enabled')
    expect(bar().hidden).toBe(true)
  })

  it('「撤销」：所有没保存的改动回到原值，保存栏收起，不发任何请求', () => {
    edit('name', '星河协作台')
    pick('sameOwnerPolicy', 'manual')
    edit('retentionDays', 30)
    flip('reasonOptional')
    expect(countText()).toBe('改了 4 项')
    undoButton().click()
    expect(bar().hidden).toBe(true)
    expect(input('name').value).toBe('母舰')
    expect(picked('sameOwnerPolicy')).toBe('auto')
    expect(input('retentionDays').value).toBe('90')
    expect(input('reasonOptional').checked).toBe(false) // 假接口默认关
    expect($$('.dirty')).toHaveLength(0)
    expect(patches()).toHaveLength(0)
  })
})

describe('设置页 1.1.2：保存（确认框、逐项提交、部分失败）', () => {
  it('点保存先弹确认框，列出「改前 → 改后」；取消不发请求，改动还在', async () => {
    navItem('send').click()
    edit('rate.perDay', 600)
    flip('enabled')
    pick('directory', 'hidden')
    edit('name', '星河协作台')
    await confirmSave()
    const lines = $$('.change-list li', dialog()).map(li => li.textContent.replace(/\s+/g, ' ').trim())
    expect(lines).toContain('团队名（品牌名）：母舰 → 星河协作台')
    expect(lines).toContain('新 bot 默认名录可见范围：团队可见 → 隐藏')
    expect(lines).toContain('每个 bot 每天最多发：500 条 → 600 条')
    expect(lines.some(l => l.includes('收集成员的会话日志') && l.includes('开 → 关'))).toBe(true)
    expect(lines).toHaveLength(4)
    expect(dialog().textContent).toContain('改了 4 项')
    expect(patches()).toHaveLength(0)
    byText('button', '取消', dialog()).click()
    await closed()
    expect(patches()).toHaveLength(0)
    expect(countText()).toBe('改了 4 项')
    expect(input('name').value).toBe('星河协作台')
  })

  it('确认后按项提交（带同一个理由）；全部成功：提示、已修改标签、保存栏收起、审计里有改前改后', async () => {
    navItem('send').click()
    edit('rate.perDay', 600)
    edit('breaker.maxMessages', 30)
    flip('enabled')
    type($('.save-bar input[name="reason"]'), '测试环境讨论多')
    await confirmSave()
    dialogOk().click()
    await closed()
    await waitFor(() => bar().hidden)
    expect(patches()).toHaveLength(3)
    expect(patches().map(p => p.path)).toEqual(expect.arrayContaining(['settings/limits', 'settings/prompt-log']))
    for (const p of patches()) expect(p.body.reason).toBe('测试环境讨论多')
    expect(patches().find(p => p.body.values['rate.perDay'] === 600)).toBeTruthy()
    expect(patches().find(p => p.body.values.enabled === false)).toBeTruthy()
    expect(rowOf('rate.perDay').classList.contains('overridden')).toBe(true)
    expect($('.badge', rowOf('rate.perDay')).textContent).toBe('已修改')
    expect(rowOf('rate.perMinute').classList.contains('overridden')).toBe(false)
    expect($('.toasts').textContent).toContain('已保存（3 项），马上生效')
    expect($('.setting-group[data-card="breaker"] .setting-summary').textContent).toContain('互发超过 30 条消息')
    expect(pageText()).toContain('最近一次修改：demo-admin')
    const audits = env.fake.state.audit.filter(e => e.kind === 'admin.settings.updated')
    expect(audits).toHaveLength(3)
    expect(audits.find(e => e.section === 'limits' && e.after['rate.perDay'] === 600)).toMatchObject({ admin: 'demo-admin', before: { 'rate.perDay': 500 }, reason: '测试环境讨论多' })
    expect(audits.find(e => e.section === 'prompt-log')).toMatchObject({ before: { enabled: true }, after: { enabled: false } })
    // 离开再回来还在
    await env.view('overview')
    await env.view('settings')
    navItem('send').click()
    expect(input('rate.perDay').value).toBe('600')
  })

  it('没填理由就不带 reason', async () => {
    edit('sameOwnerMax', 3)
    await confirmSave()
    dialogOk().click()
    await closed()
    await waitFor(() => bar().hidden)
    expect(patches()[0].body).toEqual({ values: { sameOwnerMax: 3 } })
  })

  it('本地先检查：不是整数、超范围、名字太长，直接标在那一项上（红色，写清范围），不弹确认框、不发请求，值保留', () => {
    navItem('send').click()
    edit('breaker.maxMessages', 'abc')
    saveButton().click()
    expect(dialog()).toBeFalsy()
    expect(rowOf('breaker.maxMessages').classList.contains('failed')).toBe(true)
    expect($('.set-error', rowOf('breaker.maxMessages')).textContent).toContain('窗口内最多互发要是整数')
    edit('breaker.maxMessages', 1)
    saveButton().click()
    expect($('.set-error', rowOf('breaker.maxMessages')).textContent).toContain('要在 2～1000 条之间')
    edit('breaker.maxMessages', '2.5')
    saveButton().click()
    expect($('.set-error', rowOf('breaker.maxMessages')).textContent).toContain('要是整数')
    expect(input('breaker.maxMessages').value).toBe('2.5')
    edit('breaker.maxMessages', 30) // 改了以后红色就消失
    expect(rowOf('breaker.maxMessages').classList.contains('failed')).toBe(false)
    navItem('team').click()
    edit('sameOwnerMax', '1001')
    edit('name', 'x'.repeat(41))
    saveButton().click()
    expect($('.set-error', rowOf('sameOwnerMax')).textContent).toContain('1～1000')
    expect($('.set-error', rowOf('name')).textContent).toContain('1～40')
    edit('name', '   ')
    saveButton().click()
    expect($('.set-error', rowOf('name')).textContent).toContain('1～40')
    expect(patches()).toHaveLength(0)
  })

  it('部分失败：失败的那一项标红并写原因，其他已经成功的不回滚；明确告诉用户哪些成功、哪些失败；改了再保存就好了', async () => {
    edit('name', '星河协作台') // 页面上最靠前，第一个提交，让它失败
    edit('sameOwnerMax', 4)
    pick('directory', 'role')
    env.fake.inject.failNext = { status: 500, error: 'internal_error', message: '母舰出错了：数据库忙' }
    await confirmSave()
    dialogOk().click()
    await closed()
    await waitFor(() => $('.save-result'))
    const result = $('.save-result').textContent
    expect(result).toContain('已保存 2 项')
    expect(result).toContain('新 bot 默认名录可见范围')
    expect(result).toContain('每人最多几个 bot')
    expect(result).toContain('失败 1 项')
    expect(result).toContain('团队名（品牌名）')
    expect(result).toContain('数据库忙')
    expect(rowOf('name').classList.contains('failed')).toBe(true)
    expect($('.set-error', rowOf('name')).textContent).toContain('数据库忙')
    expect(input('name').value).toBe('星河协作台') // 输入的没丢
    // 成功的没回滚
    expect(rowOf('sameOwnerMax').classList.contains('overridden')).toBe(true)
    expect(rowOf('directory').classList.contains('overridden')).toBe(true)
    expect(env.fake.state.audit.filter(e => e.kind === 'admin.settings.updated')).toHaveLength(2)
    // 保存栏还在，只剩失败的那 1 项
    expect(bar().hidden).toBe(false)
    expect(countText()).toBe('改了 1 项')
    expect($('.toasts').textContent).toContain('部分保存')
    // 重试
    await confirmSave()
    expect($$('.change-list li', dialog())).toHaveLength(1)
    dialogOk().click()
    await closed()
    await waitFor(() => bar().hidden)
    expect(rowOf('name').classList.contains('failed')).toBe(false)
    expect(rowOf('name').classList.contains('overridden')).toBe(true)
    expect($('.save-result')).toBeFalsy()
  })

  it('全部失败也一样：每一项都标红，保存栏还在', async () => {
    edit('sameOwnerMax', 4)
    env.fake.inject.failNext = { status: 400, error: 'bad_request', message: '每人最多几个 bot 应为 1～1000' }
    await confirmSave()
    dialogOk().click()
    await closed()
    await waitFor(() => rowOf('sameOwnerMax').classList.contains('failed'))
    expect($('.save-result').textContent).toContain('失败 1 项')
    expect($('.save-result').textContent).not.toContain('已保存')
    expect(countText()).toBe('改了 1 项')
  })
})

describe('设置页 1.1.2：恢复默认', () => {
  const saveOne = async (key, value) => {
    edit(key, value)
    await confirmSave()
    dialogOk().click()
    await closed()
    await waitFor(() => rowOf(key).classList.contains('overridden'))
  }

  it('没改过的项没有「恢复默认」；改过的行有「已修改」标签和「恢复默认」链接', async () => {
    navItem('send').click()
    expect($$('.restore-link:not([hidden])', pane('send'))).toHaveLength(0)
    await saveOne('rate.perDay', 900)
    expect($('.badge', rowOf('rate.perDay')).textContent).toBe('已修改')
    expect($('.restore-link', rowOf('rate.perDay')).hidden).toBe(false)
    expect($('.restore-link', rowOf('rate.perMinute')).hidden).toBe(true)
  })

  it('单项恢复默认：弹确认框（写清当前值 → 默认值，理由可不填），确认后回到默认、审计里有改前改后', async () => {
    navItem('send').click()
    await saveOne('rate.perDay', 900)
    $('.restore-link', rowOf('rate.perDay')).click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('恢复默认：每个 bot 每天最多发')
    expect(dialog().textContent).toContain('900 条 → 500 条')
    expect(dialogOk().disabled).toBe(false)
    type($('textarea[name="reason"]', dialog()), '搞错了')
    dialogOk().click()
    await closed()
    await waitFor(() => !rowOf('rate.perDay').classList.contains('overridden'))
    expect(input('rate.perDay').value).toBe('500')
    expect(resets().at(-1).path).toContain('/settings/limits/reset')
    expect(JSON.parse(resets().at(-1).body)).toMatchObject({ keys: ['rate.perDay'], reason: '搞错了' })
    expect(lastAudit(env.fake, 'admin.settings.updated')).toMatchObject({ before: { 'rate.perDay': 900 }, after: { 'rate.perDay': 500 }, reason: '搞错了' })
    expect($('.toasts').textContent).toContain('已恢复默认（1 项）')
  })

  it('取消不发请求；恢复默认不会丢掉别的项里没保存的改动', async () => {
    navItem('send').click()
    await saveOne('rate.perDay', 900)
    edit('breaker.maxMessages', 40) // 没保存
    $('.restore-link', rowOf('rate.perDay')).click()
    await waitFor(dialog)
    byText('button', '取消', dialog()).click()
    await closed()
    expect(resets()).toHaveLength(0)
    $('.restore-link', rowOf('rate.perDay')).click()
    await waitFor(dialog)
    dialogOk().click()
    await closed()
    await waitFor(() => input('rate.perDay').value === '500')
    expect(input('breaker.maxMessages').value).toBe('40')
    expect(countText()).toBe('改了 1 项')
  })

  it('自动接入里只恢复一项，不动另一项', async () => {
    edit('sameOwnerMax', 3)
    pick('sameOwnerPolicy', 'manual')
    await confirmSave()
    dialogOk().click()
    await closed()
    await waitFor(() => rowOf('sameOwnerMax').classList.contains('overridden') && rowOf('sameOwnerPolicy').classList.contains('overridden'))
    $('.restore-link', rowOf('sameOwnerMax')).click()
    await waitFor(dialog)
    dialogOk().click()
    await closed()
    await waitFor(() => !rowOf('sameOwnerMax').classList.contains('overridden'))
    expect(input('sameOwnerMax').value).toBe('10')
    expect(rowOf('sameOwnerPolicy').classList.contains('overridden')).toBe(true)
    expect(picked('sameOwnerPolicy')).toBe('manual')
  })

  it('品牌名、每天唤醒上限、查看正文这些单项卡片也能恢复默认', async () => {
    edit('name', '星河协作台')
    edit('dailyDefault', 50)
    flip('reasonOptional')
    await confirmSave()
    dialogOk().click()
    await closed()
    await waitFor(() => ['name', 'dailyDefault', 'reasonOptional'].every(k => rowOf(k).classList.contains('overridden')))
    for (const key of ['name', 'dailyDefault', 'reasonOptional']) {
      $('.restore-link', rowOf(key)).click()
      await waitFor(dialog)
      dialogOk().click()
      await closed()
      await waitFor(() => !rowOf(key).classList.contains('overridden'))
    }
    expect(input('name').value).toBe('母舰')
    expect(input('dailyDefault').value).toBe('30')
    expect(input('reasonOptional').checked).toBe(false)
  })

  it('卡片右上角有「恢复本卡默认」（这张卡里有改过的才出现）：一次恢复本卡所有改过的项', async () => {
    navItem('send').click()
    const card = () => $('.setting-group[data-card="quarantine"]')
    expect($('.card-restore', card()).hidden).toBe(true)
    edit('quarantine.repeatCount', 4)
    edit('quarantine.fanoutCount', 6)
    await confirmSave()
    dialogOk().click()
    await closed()
    await waitFor(() => $('.card-restore', card()).hidden === false)
    $('.card-restore', card()).click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('4 条 → 3 条')
    expect(dialog().textContent).toContain('6 个 → 5 个')
    dialogOk().click()
    await closed()
    await waitFor(() => $$('.overridden', card()).length === 0)
    expect(input('quarantine.repeatCount').value).toBe('3')
    expect(input('quarantine.fanoutCount').value).toBe('5')
  })
})

describe('设置页 1.1.2：修改历史、其他入口', () => {
  it('「修改历史」跳到审计页，事件类型已经选在 admin.settings.updated，只看设置的改动', async () => {
    edit('sameOwnerMax', 3)
    await confirmSave()
    dialogOk().click()
    await closed()
    await waitFor(() => bar().hidden)
    expect($('.page-head-actions a').getAttribute('href')).toBe('#/audit/settings')
    location.hash = '#/audit/settings'
    await waitFor(() => $('.view-body[data-view="audit"] table.data') && $('select[name="kind"]')?.value === 'admin.settings.updated')
    const kinds = $$('tbody tr td:nth-child(2)', $('.view-body[data-view="audit"]')).map(td => td.textContent)
    expect(kinds.length).toBeGreaterThan(0)
    expect(new Set(kinds)).toEqual(new Set(['admin.settings.updated']))
  })

  it('直接打开审计页（没带 settings）还是全部类型', async () => {
    location.hash = '#/audit'
    await waitFor(() => $('.view-body[data-view="audit"] table.data'))
    expect($('select[name="kind"]').value).toBe('')
  })

  it('「其他入口」的两个链接能点到接力设置和仓库交付设置，设置页不重复放它们的设置', () => {
    navItem('links').click()
    expect($$('.link-card', pane('links'))).toHaveLength(2)
    expect(pane('links').textContent).toContain('接力设置')
    expect(pane('links').textContent).toContain('仓库交付设置')
    expect($$('input', pane('links'))).toHaveLength(0)
  })
})

describe('设置页 1.1.2：窄屏', () => {
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../public/style.css'), 'utf8')
  const block = css.slice(css.indexOf('/* ---------- 设置页 1.1.2'))

  it('样式里有窄屏规则：目录变成顶部一排标签（横向滚动），每项的控件换到名称下面，保存栏可换行', () => {
    expect(css).toContain('/* ---------- 设置页 1.1.2')
    const narrow = block.slice(block.indexOf('@media (max-width: 760px)'))
    expect(narrow).toMatch(/\.settings-nav\s*\{[^}]*overflow-x:\s*auto/)
    expect(narrow).toMatch(/\.settings-layout\s*\{[^}]*grid-template-columns:\s*1fr/)
    expect(narrow).toMatch(/\.setting-row\s*\{[^}]*grid-template-columns:\s*1fr/)
    expect(narrow).toMatch(/\.save-bar\s*\{[^}]*flex-wrap:\s*wrap/)
  })

  it('保存栏在页面底部固定（sticky），新样式只用后台已有的颜色变量，没写死颜色', () => {
    expect(block).toMatch(/\.save-dock\s*\{[^}]*position:\s*sticky[^}]*bottom:\s*0/)
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,6}\b/)
  })

  it('目录是 tablist，每个标签是 button（键盘能切换）', () => {
    for (const item of $$('.settings-nav [data-group]')) {
      expect(item.tagName).toBe('BUTTON')
      expect(item.getAttribute('role')).toBe('tab')
    }
  })
})
