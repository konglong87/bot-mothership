import { afterEach, describe, expect, it } from 'vitest'
import { scopeChips, scopeEditor, scopeIsGlobal, scopeText } from '../public/js/scope.js'
import { setRoleCatalog } from '../public/js/labels.js'
import { $, $$, byText, dialog, dialogOk, lastAudit, pageText, startEnv, type, waitFor } from './helpers.mjs'

let env
afterEach(async () => {
  await env?.close()
  env = undefined
})

const open = async (id, fake = { relay: true }) => {
  env = await startEnv({ fake })
  await env.login()
  await env.view(id)
}
const closed = () => waitFor(() => !dialog())
const rowOf = key => $$('tbody tr').find(tr => tr.querySelector('code')?.textContent === key && tr.closest('.panel')?.querySelector('h2')?.textContent.startsWith('当前生效'))
const box = (name, value, root = dialog()) => $$(`input[name="${name}"]`, root).find(i => i.value === value)
const toggle = input => {
  input.checked = !input.checked
  input.dispatchEvent(new Event('change', { bubbles: true }))
}
const chips = el => $$('.scope-chip', el).map(c => c.textContent)

describe('范围小组件', () => {
  it('scopeChips：全队一枚绿的；限了的按「仓库 / 端 / 角色」各一枚', () => {
    setRoleCatalog([{ key: 'dev', label: '开发', description: '', step: 'dev' }])
    expect(chips(scopeChips(null))).toEqual(['全队'])
    expect(chips(scopeChips({}))).toEqual(['全队'])
    expect(chips(scopeChips({ repos: ['g/a', 'g/b'], tags: ['backend', 'ios'], roles: ['dev'] }))).toEqual(['仓库g/a', '仓库g/b', '端后端', '端ios', '角色开发'])
    expect(scopeText({ repos: ['g/a'], roles: ['dev'] })).toBe('仓库 g/a · 角色 开发')
    expect(scopeIsGlobal({ repos: [] })).toBe(true)
  })

  it('scopeEditor：默认勾「全队」，三组收起来；取消后选仓库 / 端 / 角色，value() 给出整理好的范围；全不选 = 全队', () => {
    setRoleCatalog([{ key: 'dev', label: '开发', description: '', step: 'dev' }, { key: 'review', label: '评审', description: '', step: 'review' }])
    const ed = scopeEditor({ value: null, options: { repos: ['g/a', 'g/b'], tags: ['ios'] } })
    document.body.append(ed.el)
    expect(ed.value()).toBeNull()
    expect($('.scope-groups', ed.el).hidden).toBe(true)
    toggle($('input[name="scope-global"]', ed.el))
    expect($('.scope-groups', ed.el).hidden).toBe(false)
    expect(ed.value()).toBeNull() // 取消了全队但什么都没选，还是全队
    toggle(box('scope-repos', 'g/b', ed.el))
    toggle(box('scope-tags', 'web', ed.el))
    toggle(box('scope-tags', 'ios', ed.el)) // 接力设置里已有的标签也列出来
    toggle(box('scope-roles', 'dev', ed.el))
    expect(ed.value()).toEqual({ repos: ['g/b'], tags: ['web', 'ios'], roles: ['dev'] })
    toggle($('input[name="scope-global"]', ed.el))
    expect(ed.value()).toBeNull()
  })

  it('scopeEditor：已有范围预先勾好；自己写的仓库 / 标签加进来就是选中的，不合规的当场提示', () => {
    const ed = scopeEditor({ value: { repos: ['g/x'], tags: ['backend'] }, options: { repos: ['g/a'] } })
    document.body.append(ed.el)
    expect($('input[name="scope-global"]', ed.el).checked).toBe(false)
    expect(ed.value()).toEqual({ repos: ['g/x'], tags: ['backend'] }) // g/x 不在可选项里也会列出来
    const addRepo = $$('.chip-add-input', ed.el)[0]
    type(addRepo, '../x')
    byText('button', '加仓库', ed.el).click()
    expect($$('.chip-error', ed.el)[0].textContent).toContain('仓库名')
    type(addRepo, 'g/new')
    byText('button', '加仓库', ed.el).click()
    expect(ed.value().repos).toEqual(['g/x', 'g/new'])
    const addTag = $$('.chip-add-input', ed.el)[1]
    type(addTag, 'Bad Tag')
    byText('button', '加标签', ed.el).click()
    expect($$('.chip-error', ed.el)[1].textContent).toContain('标签')
    type(addTag, 'IOS')
    byText('button', '加标签', ed.el).click() // 自动转小写
    expect(ed.value().tags).toEqual(['backend', 'ios'])
  })
})

describe('团队记忆页：适用范围', () => {
  it('每一条带范围小标签（全队 / 角色 / 仓库 + 角色），变更历史里也有', async () => {
    await open('memory')
    expect(chips(rowOf('TM-1'))).toEqual(['全队'])
    expect(chips(rowOf('TM-2')).join()).toContain('角色')
    expect(chips(rowOf('TM-3'))).toEqual(expect.arrayContaining(['仓库Toy/relay-toy', '仓库Toy/web-admin']))
    expect(chips(rowOf('TM-3')).join()).toContain('角色')
    const history = $$('section.panel')[1]
    expect($$('.timeline-item', history).some(li => li.textContent.includes('范围：'))).toBe(true) // 改范围的那次：「范围：旧 → 新」
  })

  it('按范围筛选：分段按钮 全部 / 全队 / 仓库 / 端 / 角色；选仓库、角色再出第二个下拉；条数跟着变', async () => {
    await open('memory')
    const seg = k => $(`button[data-seg="scope"][data-value="${k}"]`)
    expect($$('button[data-seg="scope"]').map(b => b.textContent)).toEqual(['全部', '全队', '仓库', '端', '角色'])
    expect($('select[aria-label="具体的仓库 / 端 / 角色"]')).toBeNull()
    seg('global').click()
    await waitFor(() => !rowOf('TM-3'))
    expect(rowOf('TM-1')).toBeTruthy()
    expect($('section.panel h2').textContent).toContain('1 / 3 条')
    seg('repo').click()
    await waitFor(() => rowOf('TM-3') && !rowOf('TM-1'))
    const sel = $('select[aria-label="具体的仓库 / 端 / 角色"]')
    expect([...sel.options].map(o => o.textContent)).toEqual(expect.arrayContaining(['全部仓库', 'Toy/web-admin']))
    sel.value = 'Toy/web-admin'
    sel.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => rowOf('TM-3') && !rowOf('TM-1'))
    seg('role').click()
    await waitFor(() => rowOf('TM-2') && rowOf('TM-3') && !rowOf('TM-1'))
    seg('').click()
    await waitFor(() => rowOf('TM-1'))
  })

  it('改范围：弹窗预填现在的范围；改窄以后保存 → 新增一条 replace（新序号），写审计，列表上马上变', async () => {
    await open('memory')
    byText('button', '改范围…', rowOf('TM-3')).click()
    await waitFor(dialog)
    expect(box('scope-repos', 'Toy/relay-toy').checked).toBe(true)
    expect(box('scope-repos', 'Toy/web-admin').checked).toBe(true)
    toggle(box('scope-repos', 'Toy/web-admin'))
    dialogOk().click()
    await closed()
    const last = env.fake.state.entries.at(-1)
    expect(last).toMatchObject({ op: 'replace', key: 'TM-3', scope: { repos: ['Toy/relay-toy'], roles: ['review'] } })
    expect(lastAudit(env.fake, 'admin.memory.scope')).toMatchObject({ key: 'TM-3' })
    await waitFor(() => chips(rowOf('TM-3')).join().includes('Toy/relay-toy') && !chips(rowOf('TM-3')).join().includes('web-admin'))
  })

  it('改成全队：勾回「全队」保存，scope 是 null', async () => {
    await open('memory')
    byText('button', '改范围…', rowOf('TM-2')).click()
    await waitFor(dialog)
    toggle($('input[name="scope-global"]', dialog()))
    dialogOk().click()
    await closed()
    expect(env.fake.state.entries.at(-1)).toMatchObject({ key: 'TM-2', scope: null })
    await waitFor(() => chips(rowOf('TM-2')).join() === '全队')
  })

  it('不在审批人名单里：「改范围…」是灰的，说明原因', async () => {
    await open('memory', { approvers: ['someone-else'] })
    const b = byText('button', '改范围…', rowOf('TM-1'))
    expect(b.disabled).toBe(true)
    expect(b.title).toContain('审批人')
  })
})

describe('待批准：团队记忆提议的范围', () => {
  const card = id => $$('article.item').find(a => a.querySelector('.item-head code')?.textContent === id)

  it('提议卡片显示适用范围（删除没有）；批准的弹窗里可以改范围再批准，不改就原样', async () => {
    await open('pending')
    expect(chips(card('TMP-b1'))).toEqual(['仓库Toy/web-admin'])
    expect(card('TMP-b3').querySelector('.scope-line')).toBeNull()

    byText('button', '批准…', card('TMP-b1')).click()
    await waitFor(dialog)
    expect(box('scope-repos', 'Toy/web-admin').checked).toBe(true)
    toggle(box('scope-roles', 'frontend'))
    dialogOk().click()
    await closed()
    expect(env.fake.state.entries.at(-1)).toMatchObject({ op: 'add', text: expect.stringContaining('验收脚本'), scope: { repos: ['Toy/web-admin'], roles: ['frontend'] } })
    expect(lastAudit(env.fake, 'admin.memory.approve')).toMatchObject({ proposalId: 'TMP-b1', scope: { repos: ['Toy/web-admin'], roles: ['frontend'] } })

    await waitFor(() => card('TMP-b2'))
    byText('button', '批准…', card('TMP-b2')).click()
    await waitFor(dialog)
    dialogOk().click() // 不改
    await closed()
    expect(env.fake.state.entries.at(-1)).toMatchObject({ key: 'TM-2', scope: { roles: ['ui-design'] } })
  })

  it('批准「删除」：弹窗里没有范围编辑器', async () => {
    await open('pending')
    byText('button', '批准…', card('TMP-b3')).click()
    await waitFor(dialog)
    expect($('.scope-editor', dialog())).toBeNull()
    expect(dialog().textContent).toContain('删掉')
  })
})

describe('接力设置：仓库的「端」标签', () => {
  const card = repo => $(`.relay-repo[data-repo="${repo}"]`)

  it('常用标签一点就选，自己写的也行；保存后进库，去掉全部标签就清空', async () => {
    await open('relay')
    const c = card('Toy/relay-toy')
    expect($$('.relay-tags .chip-check input', c).map(i => i.checked)).toEqual([false, false, false, false])
    toggle($('input[value="backend"]', c))
    toggle($('input[value="web"]', c))
    type($('.chip-add-input', c), 'ios')
    byText('button', '加标签', c).click()
    byText('button', '保存', c).click()
    await waitFor(() => env.fake.state.relayRepos['Toy/relay-toy'].tags)
    expect(env.fake.state.relayRepos['Toy/relay-toy'].tags).toEqual(['backend', 'web', 'ios'])
    await waitFor(() => $('.relay-repo[data-repo="Toy/relay-toy"] input[value="ios"]')?.checked)
    for (const i of $$('.relay-tags .chip-check input', card('Toy/relay-toy'))) if (i.checked) toggle(i)
    byText('button', '保存', card('Toy/relay-toy')).click()
    await waitFor(() => env.fake.state.relayRepos['Toy/relay-toy'].tags === undefined)
  })

  it('标签不合规：页面当场提示，不提交', async () => {
    await open('relay')
    const c = card('Toy/relay-toy')
    type($('.chip-add-input', c), 'Not OK')
    byText('button', '加标签', c).click()
    expect($('.chip-error', c).textContent).toContain('小写')
    expect(env.fake.state.relayRepos['Toy/relay-toy'].tags).toBeUndefined()
  })
})

describe('bot 详情：负责的仓库', () => {
  const open2 = async () => {
    env = await startEnv({ fake: {} })
    await env.login()
    location.hash = '#/bot/li-dev'
    await waitFor(() => $('.view-body[data-view="bot"] .bot-repos') || $('.view-body[data-view="bot"] .bot-repo-add'))
  }
  const repoRow = repo => $(`.bot-repo[data-repo="${repo}"]`)

  it('列出自动推的（灰）、手动加的；「现在适用」一行；加、排除、恢复、去掉都马上生效并写审计', async () => {
    await open2()
    expect(pageText()).toContain('负责的仓库')
    expect(repoRow('Toy/web-admin').classList.contains('added')).toBe(true)
    expect($('.bot-repos-now').textContent).toContain('Toy/web-admin')

    type($('input[name="bot-repo"]'), 'Toy/new-repo')
    byText('button', '加一个仓库').click()
    await waitFor(() => repoRow('Toy/new-repo'))
    expect(env.fake.state.botRepos['li-dev']).toMatchObject({ 'Toy/new-repo': 'add' })
    expect(lastAudit(env.fake, 'admin.bot.repos')).toMatchObject({ bot: 'li-dev', repo: 'Toy/new-repo', mode: 'add' })

    // 假数据里 li-dev 的看板卡片带仓库时会出现「自动」行；这里只检查手动的：去掉
    byText('button', '去掉', repoRow('Toy/new-repo')).click()
    await waitFor(() => !repoRow('Toy/new-repo'))
    expect(env.fake.state.botRepos['li-dev']['Toy/new-repo']).toBeUndefined()
  })

  it('排除一个仓库：灰字加删除线，「现在适用」里没了；恢复后回来', async () => {
    await open2()
    env.fake.state.botRepos['li-dev']['Toy/web-admin'] = 'exclude'
    await env.view('overview')
    location.hash = '#/bot/li-dev'
    await waitFor(() => repoRow('Toy/web-admin')?.classList.contains('excluded'))
    expect($('.bot-repos-now').textContent).not.toContain('Toy/web-admin')
    byText('button', '恢复', repoRow('Toy/web-admin')).click()
    await waitFor(() => !env.fake.state.botRepos['li-dev']['Toy/web-admin'])
    await waitFor(() => repoRow('Toy/web-admin') === null || !repoRow('Toy/web-admin').classList.contains('excluded'))
  })

  it('仓库名不合规：当场提示，不提交', async () => {
    await open2()
    type($('input[name="bot-repo"]'), '../x')
    byText('button', '加一个仓库').click()
    expect($('.bot-repo-add + .form-error').textContent).toContain('仓库名')
    expect(env.fake.requests.some(r => r.method === 'PUT')).toBe(false)
  })
})

describe('交接页：附上的团队记忆', () => {
  it('领取时母舰附过记忆的交接，在行里显示「附了 N 条记忆，已读 M 条」；没附过的没有', async () => {
    env = await startEnv({ fake: {} })
    await env.login()
    await env.view('handoffs')
    const tags = $$('.ho-memories')
    expect(tags).toHaveLength(1)
    expect(tags[0].textContent).toBe('附了 2 条记忆，已读 1 条')
    expect(tags[0].title).toContain('TM-2')
    expect($$('.ho-row').length).toBeGreaterThan(1)
  })
})

describe('团队记忆页：1.1 新版式（页头、小数字、时间线、空状态）', () => {
  it('页头 + 顶部三个数字：生效中、待批准（点了跳到待批准页）、本周变更', async () => {
    await open('memory')
    expect($('.page-head .page-title').textContent).toBe('团队记忆')
    expect(byText('button', '刷新', $('.page-head-actions'))).toBeTruthy()
    const tiles = $$('.stat-tile').map(t => [$('.stat-label', t).textContent, $('.stat-value', t).textContent, t.getAttribute('href')])
    expect(tiles.map(t => t[0])).toEqual(['生效中', '待批准', '本周变更'])
    expect(tiles[0][1]).toBe('3')
    expect(tiles[1][1]).toMatch(/^\d+$/)
    expect(tiles[1][2]).toBe('#/pending')
    expect(tiles[2][1]).toMatch(/^\d+$/)
  })

  it('每条一行：编号、标题、范围标签、谁什么时候改的；行尾「改范围…」（现在没有删除按钮）', async () => {
    await open('memory')
    const row = rowOf('TM-3')
    expect($$('td', row).map(td => td.getAttribute('data-label'))).toEqual(['编号', '标题', '范围', '谁、什么时候改的', '操作'])
    expect(byText('button', '改范围…', row)).toBeTruthy()
    expect(byText('button', '删除', row)).toBeFalsy()
  })

  it('变更历史是时间线：新增、修改、删除各一个图标，只写摘要（谁、什么时候、改了什么）', async () => {
    await open('memory')
    const items = $$('.timeline-item')
    expect(items).toHaveLength(6)
    expect([...new Set(items.map(li => li.dataset.op))].sort()).toEqual(['add', 'remove', 'replace'])
    expect($('.timeline-item.remove .timeline-icon').getAttribute('aria-label')).toBe('删除')
    expect($('.timeline-item.add .timeline-text').textContent).toMatch(/新增 TM-\d+「/)
    expect($('.timeline-item.replace .timeline-text').textContent).toMatch(/修改 TM-\d+「/)
    expect($$('th').map(t => t.textContent)).not.toContain('内容') // 历史里不再有「内容」列
  })

  it('空状态：图标 + 一句说明 + 去做什么的按钮（去「待批准」）', async () => {
    await open('memory')
    env.fake.state.entries.splice(0)
    await env.view('memory')
    await waitFor(() => $('.empty-card'))
    expect($('.empty-card').textContent).toContain('还没有团队记忆')
    expect($('.empty-card svg')).toBeTruthy()
    expect($('.empty-card a.btn').getAttribute('href')).toBe('#/pending')
  })
})
