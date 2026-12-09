import { afterEach, describe, expect, it } from 'vitest'
import { views } from '../public/js/views/index.js'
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
const field = name => $(`[name="${name}"]`, dialog())

describe('导航和顶部芯片', () => {
  it('「待处理关卡」「接力设置」在协作组里；待确认的关卡数显示在导航徽标和顶部芯片上', async () => {
    await open('overview')
    const labels = $$('nav.nav a').map(a => a.firstChild.textContent)
    expect(labels).toEqual(expect.arrayContaining(['待处理关卡', '接力设置']))
    expect(views.find(v => v.id === 'gates').badge).toBe('gates')
    await waitFor(() => $('a[data-view="gates"] .nav-badge')?.textContent === '1')
    expect($$('.status-bar .chip').map(c => c.textContent)).toContain('1 个关卡等你确认')
  })

  it('没有待处理的关卡：没有芯片，徽标不显示', async () => {
    await open('overview', {})
    expect($('a[data-view="gates"] .nav-badge').hidden).toBe(true)
    expect($$('.status-bar .chip').map(c => c.textContent).join()).not.toContain('关卡')
  })
})

describe('待处理关卡页', () => {
  it('列出待确认的关卡（编号、种类、工作项、仓库和 MR、提交、依据）和最近处理过的', async () => {
    await open('gates')
    const pending = $$('.panel')[0]
    expect($$('tbody tr', pending)).toHaveLength(1)
    const row = $('tbody tr', pending).textContent
    for (const s of ['GT-REQ-0030-1', '合并关卡', 'REQ-0030', 'Toy/relay-toy', 'MR !204', 'a1b2c3d4', 'REQ-0030/review@v1']) expect(row).toContain(s)
    const recent = $$('.panel')[1]
    expect($('tbody tr', recent).textContent).toContain('部署关卡')
    expect($('tbody tr', recent).textContent).toContain('自动')
  })

  it('确认：弹窗说明后果，理由可不填；确认后这一行消失，写审计', async () => {
    await open('gates')
    byText('button', '确认…').click()
    await waitFor(dialog)
    expect(dialog().textContent).toContain('dev-test')
    dialogOk().click()
    await closed()
    await waitFor(() => $('.empty', $$('.panel')[0]))
    expect($('.empty', $$('.panel')[0]).textContent).toContain('没有待处理的关卡')
    expect(lastAudit(env.fake, 'admin.gate.approve')).toMatchObject({ gateId: 'GT-REQ-0030-1' })
    expect(env.fake.state.gates[0].state).toBe('confirmed')
  })

  it('驳回：必须写理由；驳回后交给负责人', async () => {
    await open('gates')
    byText('button', '驳回…').click()
    await waitFor(dialog)
    dialogOk().click()
    await new Promise(r => setTimeout(r, 30))
    expect(dialog()).toBeTruthy() // 没写理由，弹窗不关
    expect(env.fake.state.gates[0].state).toBe('pending')
    type(field('reason'), '这周不合并')
    dialogOk().click()
    await closed()
    expect(env.fake.state.gates[0]).toMatchObject({ state: 'rejected', reason: '这周不合并' })
    expect(lastAudit(env.fake, 'admin.gate.reject')).toMatchObject({ reason: '这周不合并' })
  })
})

describe('看板：接力的卡', () => {
  it('合并部署列和测试列有卡；关卡卡带「确认关卡…」，卡上标出具体哪一步', async () => {
    await open('board')
    await waitFor(() => $('.board-card[data-work-item="REQ-0030"]'))
    const col = stage => $(`.board-col[data-stage="${stage}"]`)
    expect($$('.board-col').map(c => $('.bc-col-name', c).textContent)).toEqual(['接单', '需求', '设计', '开发', '审核', '合并部署', '测试', '完成', '已上线'])
    const gateCard = $('.board-card[data-work-item="REQ-0030"]', col('merge_deploy'))
    expect(gateCard.textContent).toContain('合并关卡待确认')
    expect(gateCard.textContent).toContain('等人处理') // 状态标签：等人但不是「确认草稿」
    expect(byText('button', '确认关卡…', gateCard)).toBeTruthy()
    const testCard = $('.board-card[data-work-item="REQ-0031"]', col('test'))
    expect(testCard.textContent).toContain('测试中')
    expect(byText('button', '确认关卡…', testCard)).toBeUndefined() // 没有关卡，不出按钮
    byText('button', '确认关卡…', gateCard).click()
    await waitFor(dialog)
    dialogOk().click()
    await closed()
    await waitFor(() => env.fake.state.gates[0].state === 'confirmed')
  })
})

describe('接力设置页', () => {
  const card = repo => $(`.relay-repo[data-repo="${repo}"]`)
  const input = (repo, key) => $(`[name="${key}"]`, card(repo))

  it('一个仓库一张卡：开关、测试分支、环境、两个关卡、两个轮数；配置文件里的标「已启用」', async () => {
    await open('relay')
    const c = card('Toy/relay-toy')
    expect(c.textContent).toContain('已启用')
    expect(input('Toy/relay-toy', 'enabled').checked).toBe(true)
    expect(input('Toy/relay-toy', 'testBranch').value).toBe('dev-test')
    expect(input('Toy/relay-toy', 'env').value).toBe('test')
    expect(input('Toy/relay-toy', 'gateMerge').value).toBe('human')
    expect(input('Toy/relay-toy', 'gateDeploy').value).toBe('auto')
    expect(input('Toy/relay-toy', 'roundsTest').value).toBe('3')
    expect(input('Toy/relay-toy', 'roundsReview').value).toBe('')
  })

  it('改了点保存：马上生效、写审计、卡上标「后台改过」；生产环境名页面就拦住', async () => {
    await open('relay')
    type(input('Toy/relay-toy', 'env'), 'prod')
    byText('button', '保存', card('Toy/relay-toy')).click()
    await waitFor(() => $('.form-error', card('Toy/relay-toy')).textContent.includes('生产环境'))
    expect(env.fake.state.relayRepos['Toy/relay-toy'].source).toBe('config')
    type(input('Toy/relay-toy', 'env'), 'staging')
    input('Toy/relay-toy', 'gateMerge').value = 'auto'
    type(input('Toy/relay-toy', 'roundsTest'), '2')
    type(input('Toy/relay-toy', 'reason'), '先放开合并')
    byText('button', '保存', card('Toy/relay-toy')).click()
    await waitFor(() => env.fake.state.relayRepos['Toy/relay-toy'].source === 'admin')
    expect(env.fake.state.relayRepos['Toy/relay-toy']).toMatchObject({ env: 'staging', gates: { merge: 'auto', deploy: 'auto' }, rounds: { test: 2 } })
    expect(lastAudit(env.fake, 'admin.relay.update')).toMatchObject({ repo: 'Toy/relay-toy', reason: '先放开合并' })
    await waitFor(() => card('Toy/relay-toy').textContent.includes('后台改过'))
  })

  it('添加仓库（默认不启用）；恢复默认', async () => {
    await open('relay')
    type($('#relay-add-repo'), 'group/example-app')
    byText('button', '添加').click()
    await waitFor(() => card('group/example-app'))
    expect(card('group/example-app').textContent).toContain('未启用')
    expect(input('group/example-app', 'enabled').checked).toBe(false)
    byText('button', '恢复默认', card('group/example-app')).click()
    await waitFor(dialog)
    dialogOk().click()
    await closed()
    await waitFor(() => !card('group/example-app'))
    expect(lastAudit(env.fake, 'admin.relay.reset')).toMatchObject({ repo: 'group/example-app' })
  })

  it('没有任何仓库：空状态引导先添加', async () => {
    await open('relay', {})
    expect($('.empty').textContent).toContain('还没有设置过任何仓库')
  })
})

describe('接力设置页：超时秒数的精度说明（9.7 ⑦）', () => {
  it('页面上写明超时扫描每 5 秒一次、精度约 5 秒', async () => {
    await open('relay')
    expect(pageText()).toContain('每 5 秒')
    expect(pageText()).toContain('精度约 5 秒')
    expect($('[name="routedTimeoutSec"]')).toBeTruthy()
  })
})
