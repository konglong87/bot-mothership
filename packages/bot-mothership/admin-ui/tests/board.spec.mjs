import { afterEach, describe, expect, it } from 'vitest'
import { views } from '../public/js/views/index.js'
import { $, $$, byText, dialog, dialogCancel, dialogOk, lastAudit, nodeFetch, startEnv, type, waitFor } from './helpers.mjs'

let env
afterEach(async () => {
  await env?.close()
  env = undefined
})

async function open(options = {}, hash) {
  env = await startEnv(options)
  await env.login()
  if (hash) {
    location.hash = hash
    await waitFor(() => $('.view-body[data-view="board"]') && !$('.loading', $('.view-body[data-view="board"]')))
  } else await env.view('board')
  // bot 显示名是登录后异步从名录读来的；等它到了、再手动刷一次（手动刷新会盖掉还在路上的静默刷新），以后读到的卡片才是稳定的
  await waitFor(() => env.app.ctx.hasBotName('li-dev'))
  await refresh()
}

const cards = root => $$('.board-card', root)
const col = stage => $(`.board-col[data-stage="${stage}"]`)
const cardOf = id => $(`.board-card[data-work-item="${id}"]`)
const ids = root => cards(root).map(c => c.dataset.workItem)
const count = stage => $('.board-count', col(stage)).textContent
const chip = status => $(`.board-chip[data-status="${status}"]`)
const chipCount = status => $('.board-chip-count', chip(status)).textContent
const pressed = () => $$('.board-chip').filter(c => c.getAttribute('aria-pressed') === 'true').map(c => c.dataset.status)
const text = el => el.textContent.replace(/\s+/g, ' ')
const cardsState = () => env.fake.state.workItems.cards
const refresh = async () => {
  $$('.btn').find(b => b.textContent === '刷新').click()
  await waitFor(() => !$('.loading'))
}

describe('看板：页面和导航', () => {
  it('导航里叫「看板」，排在「共享空间」前面', async () => {
    await open()
    const labels = $$('nav.nav a').map(a => a.firstChild.textContent)
    expect(labels.indexOf('看板')).toBeGreaterThan(-1)
    expect(labels.indexOf('看板')).toBe(labels.indexOf('共享空间') - 1)
    expect($('h1.view-title').textContent).toBe('看板')
    expect(views.find(v => v.id === 'board').autoRefresh).toBe(true)
  })

  it('九列：接单 / 需求 / 设计 / 开发 / 审核 / 合并部署 / 测试 / 完成 / 已上线，列头带计数；没有拖拽', async () => {
    await open()
    expect($$('.board-col').map(c => $('.bc-col-name', c).textContent)).toEqual(['接单', '需求', '设计', '开发', '审核', '合并部署', '测试', '完成', '已上线'])
    expect(['requirement', 'design', 'dev', 'review', 'merge_deploy', 'test', 'done'].map(count)).toEqual(['2', '4', '5', '2', '0', '0', '12']) // 需求列 3 张里有 1 张已取消，默认不显示
    expect($$('[draggable="true"]')).toHaveLength(0)
    expect(document.body.innerHTML).not.toMatch(/draggable|dragstart/)
  })

  it('每种状态都有卡片，左侧色条靠 kind-* 类：进行中 / 等人 / 等澄清 / 卡住 / 完成 / 失败 / 已取消', async () => {
    await open()
    expect(new Set(cards().map(c => c.dataset.kind)).has('cancelled')).toBe(false) // 已取消的默认不显示
    const box = $('#board-cancelled')
    box.checked = true
    box.dispatchEvent(new Event('change', { bubbles: true }))
    const kinds = new Set(cards().map(c => c.dataset.kind))
    expect([...kinds].sort()).toEqual(['active', 'cancelled', 'clarifying', 'done', 'failed', 'stuck', 'waiting_human'])
    for (const k of kinds) expect($$(`.board-card.kind-${k}`).length).toBeGreaterThan(0)
    expect($('.bc-status .badge', cardOf('REQ-0009')).textContent).toBe('卡住')
    expect($('.bc-status .badge', cardOf('REQ-0020')).textContent).toBe('失败')
    expect($('.bc-status .badge', cardOf('REQ-0021')).textContent).toBe('已取消')
    expect($('.bc-status .badge', cardOf('REQ-0013')).textContent).toBe('等澄清')
  })
})

describe('看板：卡片内容', () => {
  it('编号、标题、状态和阶段标签、承办 bot 与主人、卡点一行、时间', async () => {
    await open()
    const c = cardOf('REQ-0009')
    expect($('.bc-id code', c).textContent).toBe('REQ-0009')
    expect($('h3.bc-title', c).textContent).toBe('体征数据同步失败后的重试')
    expect($$('.bc-status .badge', c).map(b => b.textContent)).toEqual(['卡住', '开发'])
    expect(text($('.bc-who', c))).toBe('李雷的开发 bot · 主人 李雷')
    expect($('.bc-reason', c).textContent).toContain('bot 间往来被熔断')
    expect($('.bc-reason', c).getAttribute('title')).toContain('请你介入') // 一行放不下的整句在 title 里
    expect(text($('.bc-time', c))).toMatch(/^开始于 /)
  })

  it('进行中等列显示「开始于」，完成列显示「完成于」', async () => {
    await open()
    expect(text($('.bc-time', cardOf('REQ-0018')))).toMatch(/^开始于 /)
    expect(text($('.bc-time', cardOf('REQ-0101')))).toMatch(/^完成于 /)
  })

  it('manual 为真的卡带「人工处理」小标签，别的没有', async () => {
    await open()
    expect($$('.bc-status .badge', cardOf('REQ-0018')).map(b => b.textContent)).toContain('人工处理')
    expect(text(col('dev'))).toContain('人工处理')
    expect($$('.badge').filter(b => b.textContent === '人工处理')).toHaveLength(1)
  })

  it('离线的承办 bot 在卡上标出来', async () => {
    await open()
    expect($('.bc-offline', cardOf('REQ-0015')).textContent).toContain('离线')
    expect($('.bc-offline', cardOf('REQ-0009'))).toBeNull()
  })

  it('卡片的行是固定的：状态变了（等人 → 进行中）卡片的结构不变，没有按钮时也留着同样的行', async () => {
    await open()
    const shape = c => [...c.children].map(x => x.className)
    const before = shape(cardOf('REQ-0012'))
    expect(shape(cardOf('REQ-0016'))).toEqual(before)
    expect(shape(cardOf('REQ-0101'))).toEqual(before)
  })

  it('数据里的标签只当文字显示', async () => {
    await open()
    cardsState().find(c => c.workItem === 'REQ-0016').title = '<img src=x onerror=alert(1)>需求'
    await refresh()
    expect($('.bc-title', cardOf('REQ-0016')).textContent).toBe('<img src=x onerror=alert(1)>需求')
    expect($('img', cardOf('REQ-0016'))).toBeNull()
  })
})

describe('看板：搜索和筛选', () => {
  it('状态筛选条：全部 / 进行中 / 等人 / 等澄清 / 卡住 / 完成 / 失败 / 已取消，各带数量', async () => {
    await open()
    expect($$('.board-chip').map(c => c.firstChild.textContent.trim())).toEqual(['全部', '进行中', '等人', '等澄清', '卡住', '完成', '失败', '已取消'])
    expect(['', 'active', 'waiting_human', 'clarifying', 'stuck', 'done', 'failed', 'cancelled'].map(chipCount)).toEqual(['25', '4', '4', '1', '3', '12', '1', '1']) // 「全部」不含默认隐藏的已取消；「已取消」按钮上始终是真实数量
    expect(pressed()).toEqual([''])
  })

  it('点「等人」只留等人确认的卡，列头数量跟着变，没有符合的列显示提示；再点「全部」恢复', async () => {
    await open()
    chip('waiting_human').click()
    expect(pressed()).toEqual(['waiting_human'])
    expect(ids().sort()).toEqual(['BUG-3454', 'REQ-0008', 'REQ-0011', 'REQ-0012'])
    expect(['requirement', 'design', 'dev', 'review', 'done'].map(count)).toEqual(['1', '1', '1', '1', '0'])
    expect($('.board-empty', col('done')).textContent).toBe('没有符合筛选的卡片')
    chip('').click()
    expect(cards()).toHaveLength(23) // 完成列默认只显示 10 张；已取消的默认不显示
    expect(count('done')).toBe('12')
  })

  it('搜索：标题或编号，不分大小写', async () => {
    await open()
    type($('input[name="q"]'), 'req-0013')
    expect(ids()).toEqual(['REQ-0013'])
    type($('input[name="q"]'), '导出')
    expect(ids().sort()).toEqual(['REQ-0011', 'REQ-0012', 'REQ-0018', 'REQ-0102']) // REQ-0021 已取消，默认不显示
    type($('input[name="q"]'), '没有这个东西')
    expect(cards()).toHaveLength(0)
    expect($$('.board-empty')).toHaveLength(9)
    type($('input[name="q"]'), '')
    expect(cards().length).toBeGreaterThan(20)
  })

  it('承办 bot 筛选：下拉里是 bot 的显示名（id）；搜索和状态一起算，状态条上的数字按搜索 / bot 的结果重算', async () => {
    await open()
    const select = $('select[name="bot"]')
    expect([...select.options].map(o => o.value)).toEqual(['', 'li-dev', 'partner-x', 'review-1', 'wang-req', 'zhang-design'])
    expect(select.options[1].textContent).toBe('李雷的开发 bot（li-dev）')
    select.value = 'zhang-design'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    expect(new Set(cards().map(c => text($('.bc-who', c)).split(' · ')[0]))).toEqual(new Set(['张三的设计 bot']))
    expect(chipCount('')).toBe(String(cardsState().filter(c => c.assignee?.id === 'zhang-design').length)) // 状态条上的数字按全部符合的算，不受完成列折叠影响
    chip('stuck').click()
    expect(ids()).toEqual(['REQ-0014'])
    expect(chipCount('waiting_human')).toBe('1') // 张三的 bot：REQ-0011
    expect(chipCount('active')).toBe('1')
  })
})

describe('看板：确认按钮（复用共享空间的确认对话框和接口）', () => {
  it('只有 status.action.type 是 confirm 的卡带「确认…」；等人下合并命令那张没有', async () => {
    await open()
    const withButton = cards().filter(c => byText('button', '确认…', c))
    expect(withButton.map(c => c.dataset.workItem).sort()).toEqual(['BUG-3454', 'REQ-0011', 'REQ-0012'])
    expect(byText('button', '确认…', cardOf('REQ-0008'))).toBeUndefined()
    expect(cardOf('REQ-0008').dataset.kind).toBe('waiting_human')
  })

  it('点「确认…」弹出共享空间同一个确认对话框；确认后调同一个接口、写审计，卡片转成进行中，顶部「等你确认」的数字减一；不会同时打开详情', async () => {
    await open()
    expect($$('.status-bar a.chip').find(a => a.textContent.includes('等你确认')).textContent).toBe('3 个需求等你确认') // 只数待确认的草稿；等合并的另有芯片
    byText('button', '确认…', cardOf('REQ-0012')).click()
    await waitFor(() => dialog())
    expect($('h2', dialog()).textContent).toBe('确认 REQ-0012/requirement@v1')
    expect(dialog().textContent).toContain('admin.artifact.confirmed')
    expect($('textarea[name="reason"]', dialog())).toBeTruthy()
    type($('textarea[name="reason"]', dialog()), '已和产品对过')
    dialogOk().click()
    await waitFor(() => !dialog())
    expect(env.fake.requests.some(r => r.method === 'POST' && r.path.endsWith('/artifacts/REQ-0012/requirement/1/confirm'))).toBe(true)
    expect(env.fake.requests.some(r => r.path.includes('/work-items/REQ-0012'))).toBe(false) // 没有顺带打开详情
    expect(lastAudit(env.fake, 'admin.artifact.confirmed')).toMatchObject({ ref: 'REQ-0012/requirement@v1', reason: '已和产品对过' })
    await waitFor(() => cardOf('REQ-0012').dataset.kind === 'active')
    expect(byText('button', '确认…', cardOf('REQ-0012'))).toBeUndefined()
    await waitFor(() => $$('.status-bar a.chip').some(a => a.textContent === '2 个需求等你确认'))
  })

  it('取消不发请求；被别人先确认的 409 留在弹窗里显示', async () => {
    await open()
    byText('button', '确认…', cardOf('BUG-3454')).click()
    await waitFor(() => dialog())
    dialogCancel().click()
    await waitFor(() => !dialog())
    expect(env.fake.requests.some(r => r.method === 'POST' && r.path.includes('/confirm'))).toBe(false)

    byText('button', '确认…', cardOf('BUG-3454')).click()
    await waitFor(() => dialog())
    env.fake.state.artifacts.push({ ...env.fake.state.artifacts.find(a => a.ref === 'BUG-3454/plan@v1'), ref: 'BUG-3454/plan@v2', version: 2, status: 'confirmed', confirmedBy: 'lilei', confirmedAt: new Date().toISOString() })
    dialogOk().click()
    await waitFor(() => $('.form-error', dialog())?.textContent)
    expect($('.form-error', dialog()).textContent).toContain('已有更新的已确认版本')
    expect(dialog()).toBeTruthy()
    dialogCancel().click() // 关掉，别让弹窗计数漏到下一个用例
    await waitFor(() => !dialog())
  })
})

describe('看板：0.4.7 的卡片提示和顶部芯片', () => {
  it('等人下合并命令的卡：状态标签是「等人处理」，多一行提示（合并命令在命令行下），悬停有全文；等确认的卡标签仍是「等人确认」，没有提示行', async () => {
    await open()
    const merge = cardOf('REQ-0008')
    expect($('.bc-status .badge', merge).textContent).toBe('等人处理')
    expect($('.bc-hint', merge).textContent).toBe('合并命令只能在命令行下')
    expect($('.bc-hint', merge).getAttribute('title')).toContain('合并人名单里的人在命令行执行')
    expect($('.bc-status .badge', cardOf('REQ-0012')).textContent).toBe('等人确认')
    expect($('.bc-hint', cardOf('REQ-0012'))).toBeNull()
    expect($$('.bc-hint')).toHaveLength(1)
  })

  it('等人开下一棒的卡（开关关着、已确认还没有交接）：警告色（waiting_human），不是进行中的蓝色；提示去命令行开交接', async () => {
    await open()
    const target = cardsState().find(c => c.workItem === 'REQ-0016')
    target.status = { kind: 'waiting_human', label: '等人开下一棒', reason: '没有进行中的交接', since: target.status.since, action: null, waitingFor: 'route' }
    await refresh()
    const c = cardOf('REQ-0016')
    expect(c.dataset.kind).toBe('waiting_human')
    expect(c.classList.contains('kind-active')).toBe(false)
    expect($('.bc-status .badge', c).className).toContain('warn')
    expect($('.bc-status .badge', c).textContent).toBe('等人处理')
    expect(text($('.bc-reason', c))).toContain('等人开下一棒')
    expect($('.bc-hint', c).textContent).toContain('命令行开下一棒')
    expect(byText('button', '确认…', c)).toBeUndefined()
  })

  it('返工的卡醒目标出「返工 · 第 N 轮」；第 1 轮不标；详情里也写返工', async () => {
    await open()
    expect($('.bc-rework', cardOf('REQ-0020')).textContent).toBe('返工 · 第 3 轮')
    expect($('.bc-rework', cardOf('REQ-0012'))).toBeNull()
    expect(cardOf('REQ-0012').textContent).not.toContain('第 1 轮')
    $('.bc-title-btn', cardOf('REQ-0020')).click()
    await waitFor(() => dialog())
    expect(dialog().textContent).toContain('返工 · 第 3 轮')
    $$('button', dialog()).find(x => x.textContent === '关闭').click()
    await waitFor(() => !dialog())
  })

  it('顶部芯片：「N 个需求等你确认」只数待确认的草稿；等合并的另有「N 个等你下合并命令」，都指向看板的「等人」', async () => {
    env = await startEnv()
    await env.login()
    const chips = $$('.status-bar a.chip').map(a => a.textContent)
    expect(chips).toContain('3 个需求等你确认')
    expect(chips).toContain('1 个等你下合并命令')
    const merge = $$('.status-bar a.chip').find(a => a.textContent.includes('合并命令'))
    expect(merge.getAttribute('href')).toBe('#/board/waiting_human')
  })

  it('没有等合并的卡时不显示合并芯片', async () => {
    env = await startEnv()
    cardsState().find(c => c.workItem === 'REQ-0008').status = { kind: 'active', label: '已合并', reason: '', since: null, action: null, waitingFor: null }
    await env.login()
    expect($$('.status-bar a.chip').some(a => a.textContent.includes('合并命令'))).toBe(false)
  })
})

describe('看板：完成列折叠', () => {
  it('完成列默认只显示最近 10 张，其余折叠，可展开 / 收起；列头数量是全部', async () => {
    await open()
    const done = col('done')
    expect(count('done')).toBe('12')
    expect(cards(done)).toHaveLength(10)
    expect(ids(done)[0]).toBe('REQ-0101') // 最近完成的在前
    expect(ids(done)).not.toContain('REQ-0111')
    const more = byText('button', '展开其余 2 张', done)
    expect(more).toBeTruthy()
    more.click()
    expect(cards(col('done'))).toHaveLength(12)
    byText('button', '收起，只看最近 10 张', col('done')).click()
    expect(cards(col('done'))).toHaveLength(10)
  })

  it('不超过 10 张就没有展开按钮', async () => {
    await open()
    cardsState().splice(0, cardsState().length, ...cardsState().filter(c => c.stage !== 'done' || Number(c.workItem.slice(-2)) < 6))
    await refresh()
    expect($('.board-more', col('done'))).toBeNull()
  })
})

describe('看板：详情（infoDialog 里的时间线）', () => {
  it('点卡片打开详情：基本信息 + 时间线最近 5 条，更早的折叠；只有元数据没有正文', async () => {
    await open()
    $('.bc-title-btn', cardOf('REQ-0009')).click()
    await waitFor(() => dialog())
    expect(env.fake.requests.some(r => r.method === 'GET' && r.path.endsWith('/work-items/REQ-0009'))).toBe(true)
    expect($('h2', dialog()).textContent).toBe('REQ-0009 · 体征数据同步失败后的重试')
    const facts = text($('dl.facts', dialog()))
    expect(facts).toContain('开发') // 阶段
    expect(facts).toContain('bot 间往来被熔断')
    expect(facts).toContain('李雷的开发 bot（li-dev）')
    expect(facts).toContain('REQ-0009/design@v1(已确认)')
    expect(facts).toContain('H-0004')
    expect($('h3', dialog()).textContent).toBe('时间线（10 条，最新在前）')
    const recent = $$('ul.timeline > li', dialog()).filter(li => !li.closest('details'))
    expect(recent).toHaveLength(5)
    expect(text(recent[0])).toContain('熔断') // 最新的一条：breaker.open
    expect(text(recent[0])).toContain('母舰（系统）')
    const older = $('details', dialog())
    expect($('summary', older).textContent).toBe('更早的 5 条')
    expect($$('li', older)).toHaveLength(5)
    expect(older.open).toBe(false)
    expect(text($('.timeline', dialog()))).toContain('元数据，不含正文')
    expect($('.dialog', document).textContent).toContain('没有正文')
    $$('button', dialog()).find(b => b.textContent === '关闭').click()
    await waitFor(() => !dialog())
  })

  it('时间线不足 5 条时没有折叠区；接口 404（卡片刚被删）时提示错误、不弹窗', async () => {
    await open()
    $('.bc-title-btn', cardOf('REQ-0012')).click()
    await waitFor(() => dialog())
    expect($('details', dialog())).toBeNull()
    expect($$('ul.timeline > li', dialog())).toHaveLength(2)
    $$('button', dialog()).find(b => b.textContent === '关闭').click()
    await waitFor(() => !dialog())

    const i = cardsState().findIndex(c => c.workItem === 'REQ-0016')
    cardsState().splice(i, 1)
    $('.bc-title-btn', cardOf('REQ-0016')).click()
    await waitFor(() => $('.toast.bad'))
    expect($('.toast.bad').textContent).toContain('没有这个工作项')
    expect(dialog()).toBeNull()
  })
})

describe('看板：空状态和字段缺失兼容', () => {
  it('某一列没有卡片时有提示', async () => {
    await open()
    cardsState().splice(0, cardsState().length, ...cardsState().filter(c => c.stage !== 'requirement'))
    await refresh()
    expect(count('requirement')).toBe('0')
    expect($('.board-empty', col('requirement')).textContent).toBe('现在没有需求在「需求」阶段')
  })

  it('一张卡也没有时，显示带引导的空状态', async () => {
    await open()
    cardsState().splice(0)
    await refresh()
    expect($('.empty', $('.view-body')).textContent).toContain('还没有工作项')
    expect($('.empty-hint').textContent).toContain('共享空间')
    expect($('.board')).toBeNull()
  })

  it('字段缺失也不报错：没有标题 / 卡点 / 承办 bot / 时间；不认识的状态和阶段', async () => {
    await open()
    cardsState().push(
      { workItem: 'REQ-9001', stage: 'dev', status: { kind: 'active' } },
      { workItem: 'REQ-9002', stage: 'design', title: '没有承办人', status: { kind: 'stuck' }, assignee: null, updatedAt: new Date().toISOString() },
      { workItem: 'REQ-9003', stage: 'review', title: '新状态', status: { kind: 'paused', label: '暂停中' } },
      { workItem: 'REQ-9004', stage: 'qa', title: '新阶段', status: { kind: 'active' } }
    )
    await refresh()
    const bare = cardOf('REQ-9001')
    expect($('.bc-title', bare).textContent).toBe('REQ-9001') // 没有标题就是编号
    expect($('.bc-who', bare).textContent).toBe('未指派')
    expect($('.bc-reason', bare).textContent).toBe('')
    expect($('.bc-reason', cardOf('REQ-9002')).textContent).toBe('卡住了，原因接口没有给出')
    expect($('.bc-who', cardOf('REQ-9002')).textContent).toBe('未指派')
    expect($('.bc-status .badge', cardOf('REQ-0012')).textContent).toBe('等人确认')
    expect($('.bc-status .badge', cardOf('REQ-9003')).textContent).toBe('paused') // 不认识的状态原样显示
    expect($('.bc-reason', cardOf('REQ-9003')).textContent).toBe('暂停中')
    expect(cardOf('REQ-9004')).toBeNull() // 不认识的阶段不乱放
    expect($('.view-body').textContent).toContain('有 1 张卡片的阶段这个页面不认识')
    chip('active').click()
    expect(cardOf('REQ-9001')).toBeTruthy()
  })

  it('接口没有 pending.workItemsWaiting（旧后端）时不显示「等你确认」，别的芯片照常', async () => {
    const stripped = async (url, init) => {
      const res = await nodeFetch(url, init)
      if (!new URL(url).pathname.endsWith('/overview')) return res
      const body = await res.json()
      delete body.pending.workItemsWaiting
      return new Response(JSON.stringify(body), { status: res.status, headers: { 'content-type': 'application/json' } })
    }
    await open({ app: { fetchImpl: stripped } })
    expect($$('.status-bar a.chip').some(a => a.textContent.includes('等你确认'))).toBe(false)
    expect($$('.status-bar a.chip').some(a => a.textContent.includes('死信'))).toBe(true)
  })

  it('等你确认为 0 时也不显示', async () => {
    env = await startEnv()
    env.fake.state.workItems.cards.splice(0)
    await env.login()
    expect($$('.status-bar a.chip').some(a => a.textContent.includes('等你确认'))).toBe(false)
  })
})

describe('看板：顶部「需要处理」芯片和自动刷新', () => {
  it('点「N 个需求等你确认」跳到看板并筛「等人」', async () => {
    env = await startEnv()
    await env.login()
    const link = $$('.status-bar a.chip').find(a => a.textContent === '3 个需求等你确认')
    expect(link.getAttribute('href')).toBe('#/board/waiting_human')
    link.click()
    await waitFor(() => $('.board-chip') && !$('.loading'))
    expect(location.hash).toBe('#/board/waiting_human')
    expect(pressed()).toEqual(['waiting_human'])
    expect(ids().sort()).toEqual(['BUG-3454', 'REQ-0008', 'REQ-0011', 'REQ-0012'])
    expect($('a[data-view="board"]').getAttribute('aria-current')).toBe('page')
  })

  it('地址里的状态不认识就当「全部」', async () => {
    await open({}, '#/board/whatever')
    expect(pressed()).toEqual([''])
  })

  it('自动刷新：别处的变化自己冒出来，筛选和搜索保持不变，不闪「加载中」', async () => {
    await open({ app: { pollMs: 40 } })
    chip('stuck').click()
    type($('input[name="q"]'), 'REQ-00')
    expect(ids().sort()).toEqual(['REQ-0009', 'REQ-0014', 'REQ-0015'])
    cardsState().find(c => c.workItem === 'REQ-0014').status.kind = 'active'
    await waitFor(() => !cardOf('REQ-0014'))
    expect(pressed()).toEqual(['stuck'])
    expect($('input[name="q"]').value).toBe('REQ-00')
    expect(ids().sort()).toEqual(['REQ-0009', 'REQ-0015'])
  })

  it('手动点「刷新」重新读', async () => {
    await open()
    cardsState().find(c => c.workItem === 'REQ-0016').title = '改了名'
    await refresh()
    expect($('.bc-title', cardOf('REQ-0016')).textContent).toBe('改了名')
  })
})

describe('看板：来源上报的卡（0.7.0）', () => {
  const nowIso = () => new Date().toISOString()
  const reported = (workItem, over = {}) => ({
    workItem, project: 'src-auto-fix', title: `上报 ${workItem}`, stage: 'intake', status: { kind: 'active', label: '定位 · 进行中', reason: '自动修复报告', since: nowIso(), action: null, waitingFor: null },
    assignee: null, participants: [], round: 1, artifacts: {}, relay: null, handoff: null, updatedAt: nowIso(), manual: false,
    source: 'auto-fix', kind: 'bug', externalId: workItem, externalUrl: 'https://projex.example.com/x', adminUrl: null, repo: 'Server/example-app', reported: { stage: 'locate', state: 'in_progress', at: nowIso(), note: null, by: 'auto-fix' }, waitingOn: [], liveAt: null, liveBy: null, ...over
  })
  const pick = (selector, value) => {
    const el = $(selector)
    el.value = value
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }

  it('接单列有卡；卡上有来源标签；外部编号链接；已上线列有卡且默认收起', async () => {
    await open()
    cardsState().push(reported('BUG-1'), reported('BUG-2', { stage: 'live', liveAt: nowIso(), liveBy: 'alice', status: { kind: 'done', label: '已上线', reason: '', since: nowIso(), action: null, waitingFor: null } }))
    await refresh()
    expect(ids(col('intake'))).toEqual(['BUG-1'])
    expect(ids(col('live'))).toEqual(['BUG-2'])
    expect($('.bc-source', cardOf('BUG-1')).textContent).toBe('自动修复')
    expect($('a.bc-ext', cardOf('BUG-1')).textContent).toBe('外部链接') // 外部编号和工作项编号相同：只显示一个链接
    cardsState().push(reported('BUG-3', { externalId: 'BUG-77' }))
    await refresh()
    expect($('a.bc-ext', cardOf('BUG-3')).textContent).toBe('BUG-77')
    expect($('a.bc-ext', cardOf('BUG-3')).getAttribute('href')).toBe('https://projex.example.com/x')
    expect(col('live').classList.contains('collapsed')).toBe(true)
  })

  it('来源 / 仓库 / 类型筛选；「我是」+「只看等我处理」只留等我的，等我的卡高亮', async () => {
    await open()
    cardsState().push(reported('BUG-1', { waitingOn: ['alice'], status: { kind: 'waiting_human', label: '待确认 · 等人', reason: '', since: nowIso(), action: null, waitingFor: 'human' } }), reported('REQ-1', { source: 'wish', kind: 'requirement', repo: 'Web/web-app' }), reported('BUG-4'))
    await refresh()
    pick('#board-source', 'wish')
    await waitFor(() => ids().includes('REQ-1') && !ids().includes('BUG-1'))
    pick('#board-source', '')
    pick('#board-repo', 'Web/web-app')
    await waitFor(() => ids().includes('REQ-1') && !ids().includes('BUG-4'))
    pick('#board-repo', '')
    pick('#board-type', 'requirement')
    await waitFor(() => !ids().includes('BUG-1') && ids().includes('REQ-1'))
    pick('#board-type', '')
    expect($('#board-me').value).toBe('alice')
    const mine = $('#board-mine')
    mine.checked = true
    mine.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => ids().length === 1)
    expect(ids()).toEqual(['BUG-1'])
    expect(cardOf('BUG-1').classList.contains('waiting-me')).toBe(true)
    expect($('.bc-me', cardOf('BUG-1')).textContent).toBe('等你')
  })
})

describe('服务页和标上线按钮（0.7.0）', () => {
  it('服务页：离线的排最前并有提示', async () => {
    await open()
    env.fake.state.serviceHealth = [
      { service: 'merge-bot', instance: 'merge-1', role: 'merge', version: '0.7.0', state: 'ok', online: true, lastBeatAt: new Date().toISOString(), repos: ['Toy/relay-toy'] },
      { service: 'test-bot', instance: 'test-1', role: 'test', version: '0.7.0', state: 'ok', online: false, lastBeatAt: new Date(Date.now() - 600_000).toISOString(), repos: [] }
    ]
    await env.view('services')
    await waitFor(() => $('.view-body[data-view="services"] table.data'))
    expect(text($('.view-body[data-view="services"]'))).toContain('1 个服务离线')
    expect($$('.view-body[data-view="services"] tbody tr')).toHaveLength(2)
  })

  it('完成列的卡片详情里有标上线按钮；标了以后卡片进上线列', async () => {
    await open()
    cardsState().push({
      workItem: 'BUG-9', project: 'p', title: '测试通过的', stage: 'done', status: { kind: 'done', label: '测试环境已验收', reason: '', since: new Date().toISOString(), action: null, waitingFor: null },
      assignee: null, participants: [], round: 1, artifacts: {}, relay: null, handoff: null, updatedAt: new Date().toISOString(), manual: false, source: 'auto-fix', kind: 'bug', externalId: null, externalUrl: null, adminUrl: null, repo: 'R', reported: null, waitingOn: [], liveAt: null, liveBy: null
    })
    await refresh()
    cardOf('BUG-9').click()
    await waitFor(() => byText('button', '标已上线…'))
    byText('button', '标已上线…').click()
    await waitFor(() => $$('.overlay .dialog').length >= 2)
    $('button[type="submit"]', $$('.overlay .dialog').at(-1)).click()
    await waitFor(() => cardsState().find(c => c.workItem === 'BUG-9').stage === 'live')
  })

  it('详情里的截图：点「查看」用带令牌的请求取回图片，内嵌显示（data: 地址，令牌不进地址）', async () => {
    await open()
    cardsState().push({
      workItem: 'BUG-8', project: 'p', title: '有截图的', stage: 'done', status: { kind: 'done', label: '测试环境已验收', reason: '', since: new Date().toISOString(), action: null, waitingFor: null },
      assignee: null, participants: [], round: 1, artifacts: {}, relay: null, handoff: null, updatedAt: new Date().toISOString(), manual: false, source: 'auto-fix', kind: 'bug', externalId: null, externalUrl: null, adminUrl: null, repo: 'R', reported: null, waitingOn: [], liveAt: null, liveBy: null
    })
    env.fake.state.attachments = { 'BUG-8': [{ id: 'att_0123456789abcdef', name: 'step1.png', contentType: 'image/png', bytes: 2048, at: new Date().toISOString() }] }
    const asked = []
    env.app.ctx.api.blob = async path => {
      asked.push(path)
      return new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' })
    }
    await refresh()
    cardOf('BUG-8').click()
    await waitFor(() => byText('button', '查看'))
    byText('button', '查看').click()
    await waitFor(() => $('img.att-img'))
    expect(asked).toEqual(['attachments/att_0123456789abcdef'])
    expect($('img.att-img').getAttribute('src')).toMatch(/^data:image\/png/)
  })
})
