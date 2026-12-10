import { afterEach, describe, expect, it } from 'vitest'
import { groupArtifacts } from '../public/js/views/artifacts.js'
import { $, $$, byText, startEnv, waitFor } from './helpers.mjs'

let env
afterEach(async () => {
  await env?.close()
  env = undefined
})

const text = el => el.textContent.replace(/\s+/g, ' ').trim()
const groups = () => $$('section.ar-group')
const groupOf = id => groups().find(g => g.dataset.workItem === id)
const rowsOf = id => $$(':scope > .ar-timeline > .ar-row', groupOf(id))
const olderRowsOf = id => $$('.ar-older .ar-row', groupOf(id))
const rowOf = ref => $$('.ar-row').find(r => r.dataset.ref === ref)

async function open({ artifactsView = null, fake = {} } = {}) {
  env = await startEnv({ artifactsView, fake: { artifactsDemo: true, ...fake } })
  await env.login()
  await env.view('artifacts')
}

describe('共享空间列表：按工作项分组的紧凑列表（默认）', () => {
  it('默认是列表：按工作项分组，没有卡片', async () => {
    await open()
    expect($('.ar-groups.list')).toBeTruthy()
    expect($$('article.artifact-card')).toHaveLength(0)
    expect(groups().length).toBeGreaterThan(3)
    expect(text($('.ar-group-head', groupOf('REQ-0031')))).toContain('REQ-0031')
    expect(text($('.ar-group-head', groupOf('REQ-0031')))).toContain('9 个文件') // 6 个最新 + 3 个旧版本
    expect($('.view-switch .primary').textContent).toBe('列表')
  })

  it('组内按接力顺序排成时间线：资料 → MR → 审核 → 合并 → 部署 → 测试，同一类只显示最新版本', async () => {
    await open()
    const rows = rowsOf('REQ-0031')
    expect(rows.map(r => $('.ar-type', r).textContent)).toEqual(['资料', 'MR', '审核结论', '合并记录', '部署记录', '测试结论'])
    expect(rows.map(r => $('.ar-ver', r).textContent)).toEqual(['v1', 'v2', 'v2', 'v1', 'v2', 'v1'])
    // 需求类：REQ-0008 的需求有 v1（旧版本）和 v2，只有 v2 在时间线上
    expect(rowsOf('REQ-0008').map(r => r.dataset.ref)).toEqual(['REQ-0008/requirement@v2', 'REQ-0008/design@v1', 'REQ-0008/mr@v1', 'REQ-0008/review@v1'])
  })

  it('旧版本折叠在「旧版本（N）」里（内容还在页面上，点开就能看）', async () => {
    await open()
    const details = $('details.ar-older', groupOf('REQ-0031'))
    expect(details.open).toBe(false)
    expect($('summary', details).textContent).toBe('旧版本（3）')
    expect(olderRowsOf('REQ-0031').map(r => r.dataset.ref).sort()).toEqual(['REQ-0031/deploy@v1', 'REQ-0031/mr@v1', 'REQ-0031/review@v1'])
    expect($('details.ar-older', groupOf('REQ-0012'))).toBeNull() // 没有旧版本就没有这一栏
    expect(rowOf('REQ-0008/requirement@v1').classList.contains('old')).toBe(true)
  })

  it('一行一个产物：图标、类型、版本、作者、时间、状态、一句话摘要、操作；机器产物是作者旁边的小图标，不再有「机器产物」标签', async () => {
    await open()
    const mr = rowOf('REQ-0031/mr@v2')
    expect($('.ar-dot', mr).textContent).toBe('🔀')
    expect($('.ar-type', mr).textContent).toBe('MR')
    expect($('.ar-author', mr).textContent).toContain('李雷的开发 bot')
    expect($('.ar-author .machine-icon', mr).getAttribute('title')).toContain('机器产物')
    expect($('.ar-time time', mr)).toBeTruthy()
    expect($('.ar-state', mr)).toBeNull() // 机器产物的草稿没有状态标签
    expect(mr.textContent).not.toContain('机器产物（')
    expect($('.ar-summary', mr).textContent).toBe('MR !210 空数据也能导出，补了单测')
    expect($$('button', mr).map(b => b.textContent)).toEqual(['详情', '看内容…'])
    const req = rowOf('REQ-0012/requirement@v1')
    expect($('.ar-state .badge', req).textContent).toBe('待确认')
    expect($('.machine-icon', req)).toBeNull()
    expect($$('button', req).map(b => b.textContent)).toEqual(['确认…', '详情', '看内容…'])
    expect($('.ar-summary', rowOf('DOC-2b8e5d44/doc@v1')).textContent).toBe('竞品的导出功能对比表。')
  })

  it('机器产物的行带结论标签（来自列表接口的 verdict）：通过 / 失败 / 已合并 / 部署成功；MR 和资料没有；卡片上也有', async () => {
    await open()
    const verdict = ref => $('.ar-verdict .badge', rowOf(ref))?.textContent
    expect(verdict('REQ-0031/test@v1')).toBe('失败')
    expect($('.ar-verdict .badge', rowOf('REQ-0031/test@v1')).classList.contains('bad')).toBe(true)
    expect(verdict('REQ-0031/deploy@v2')).toBe('部署成功')
    expect(verdict('REQ-0031/deploy@v1')).toBe('部署失败') // 旧版本也有
    expect(verdict('REQ-0031/merge@v1')).toBe('已合并')
    expect(verdict('REQ-0031/review@v2')).toBe('审核通过')
    expect(verdict('REQ-0031/review@v1')).toBe('要修改')
    expect(verdict('REQ-0031/mr@v2')).toBeUndefined()
    expect(verdict('REQ-0031/doc@v1')).toBeUndefined()
    byText('.view-switch button', '卡片').click()
    await waitFor(() => $$('article.artifact-card').length > 0)
    const card = ref => $$('article.artifact-card').find(c => $('.ac-foot code', c).textContent === ref)
    expect($$('.ac-badges .badge', card('REQ-0031/test@v1')).map(b => b.textContent)).toEqual(['测试结论', '失败'])
    expect($$('.ac-badges .badge', card('REQ-0031/mr@v2')).map(b => b.textContent)).toEqual(['MR'])
  })

  it('类型按钮带每类数量：点一下只留这一类（数量不变），再点「全部」回来', async () => {
    await open()
    const chip = t => $(`.type-chip[data-type="${t}"]`)
    expect(text($('.type-chip[data-type=""]'))).toBe('全部 20'.replace(' ', ''))
    expect(text(chip('test'))).toBe('测试结论1')
    expect(text(chip('mr'))).toBe('MR3') // REQ-0008 一个，REQ-0031 两个版本
    expect(chip('plan')).toBeTruthy()
    chip('test').click()
    await waitFor(() => groups().length === 1)
    expect(groups()[0].dataset.workItem).toBe('REQ-0031')
    expect(rowsOf('REQ-0031')).toHaveLength(1)
    expect(text(chip('mr'))).toBe('MR3')
    expect(chip('test').getAttribute('aria-pressed')).toBe('true')
    $('.type-chip[data-type=""]').click()
    await waitFor(() => groups().length > 3)
  })

  it('保留按工作项搜索：搜了以后类型按钮的数量按搜出来的这批算', async () => {
    await open()
    $('input[name="workItem"]').value = 'REQ-0031'
    $('.filter-bar button[type="submit"]').click()
    await waitFor(() => groups().length === 1)
    expect(text($('.type-chip[data-type=""]'))).toBe('全部9')
    expect($('.type-chip[data-type="requirement"]')).toBeNull() // 这批里没有需求类
    expect($('select[name="type"]')).toBeNull() // 类型已经不是下拉框了
  })

  it('没有符合条件的文件：空状态；类型按钮选中的类型即使这批里没有也保留，点「全部」回来', async () => {
    await open()
    $('.type-chip[data-type="test"]').click()
    await waitFor(() => groups().length === 1)
    $('input[name="workItem"]').value = 'REQ-0008'
    $('.filter-bar button[type="submit"]').click()
    await waitFor(() => $('.empty'))
    expect($('.empty').textContent).toContain('没有符合条件的文件')
    expect($('.type-chip[data-type="test"]').getAttribute('aria-pressed')).toBe('true')
  })

  it('列表和卡片可以切换：选择记在本机浏览器，卡片也按工作项分组、旧版本折叠；回到列表还是原来的筛选', async () => {
    await open()
    byText('.view-switch button', '卡片').click()
    await waitFor(() => $$('article.artifact-card').length > 0)
    expect($('.ar-groups.cards')).toBeTruthy()
    expect(window.localStorage.getItem('mothership-admin-artifacts-view')).toBe('cards')
    expect($$(':scope > .artifact-cards > .artifact-card', groupOf('REQ-0031')).map(c => $('.ac-foot code', c).textContent)).toEqual([
      'REQ-0031/doc@v1', 'REQ-0031/mr@v2', 'REQ-0031/review@v2', 'REQ-0031/merge@v1', 'REQ-0031/deploy@v2', 'REQ-0031/test@v1'
    ])
    expect($$('details.ar-older article.artifact-card', groupOf('REQ-0031'))).toHaveLength(3)
    // 重新打开页面：记住了卡片
    await env.view('overview')
    await env.view('artifacts')
    expect($('.ar-groups.cards')).toBeTruthy()
    byText('.view-switch button', '列表').click()
    await waitFor(() => $('.ar-groups.list'))
    expect(window.localStorage.getItem('mothership-admin-artifacts-view')).toBe('list')
  })
})

describe('groupArtifacts（分组和排序）', () => {
  const a = (workItem, type, version, createdAt) => ({ workItem, type, version, createdAt })
  it('最近有动静的工作项在前；组内接力顺序；同类取最大版本，其余是旧版本；不认识的类型排最后', () => {
    const g = groupArtifacts([
      a('B', 'test', 1, '2026-12-01T01:00:00Z'),
      a('A', 'doc', 1, '2026-12-01T03:00:00Z'),
      a('B', 'mr', 1, '2026-12-01T00:00:00Z'),
      a('B', 'mr', 3, '2026-12-01T00:30:00Z'),
      a('B', 'mr', 2, '2026-12-01T00:10:00Z'),
      a('B', 'weird', 1, '2026-12-01T00:05:00Z')
    ])
    expect(g.map(x => x.workItem)).toEqual(['A', 'B'])
    expect(g[1].latest.map(x => `${x.type}${x.version}`)).toEqual(['mr3', 'test1', 'weird1'])
    expect(g[1].older.map(x => `${x.type}${x.version}`)).toEqual(['mr2', 'mr1'])
  })
})
