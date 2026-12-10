import { afterEach, describe, expect, it } from 'vitest'
import { checkForm } from '../public/js/views/delivery-cards.js'
import { $, $$, byText, dialog, dialogOk, lastAudit, startEnv, type, waitFor } from './helpers.mjs'

let env
afterEach(async () => {
  await env?.close()
  env = undefined
})

const REPO = 'acme/demo-app'
const hashOf = repo => `#/delivery-cards/${encodeURIComponent(repo)}`

/** 打开「仓库交付设置」页；repo 给了就直接展开这个仓库。 */
const open = async (repo, fake = { cards: true }) => {
  env = await startEnv({ fake })
  await env.login()
  if (!repo) return env.view('delivery-cards')
  location.hash = hashOf(repo)
  await waitFor(() => $(`.dc-repo[data-repo="${repo}"]`))
}
const detail = () => $('.dc-repo')
const posted = path => env.fake.requests.filter(r => r.method === 'POST' && r.path.endsWith(path))
const rows = () => env.fake.state.deliveryCards

describe('列表', () => {
  it('在「协作」组里，紧挨着「接力设置」后面；每个仓库一行：生效版本、草稿状态和挡路项数、负责人', async () => {
    await open()
    const labels = $$('nav.nav a').map(a => a.firstChild.textContent)
    expect(labels.indexOf('仓库交付设置')).toBe(labels.indexOf('接力设置') + 1)
    const trs = $$('tbody tr')
    expect(trs).toHaveLength(2)
    const demo = trs.find(t => t.textContent.includes(REPO)).textContent
    for (const s of ['r3 ✓', 'r4', '待确认', 'alice']) expect(demo).toContain(s)
    const shop = trs.find(t => t.textContent.includes('acme/shop-web')).textContent
    for (const s of ['校验没过', '挡路 1 项']) expect(shop).toContain(s)
    expect($(`a[href="${hashOf(REPO)}"]`)).toBeTruthy()
    expect(byText('button', '新建卡')).toBeTruthy()
    expect(byText('button', '从 JSON 导入')).toBeTruthy()
  })

  it('一张卡都没有：空状态引导新建或导入', async () => {
    await open(null, {})
    expect($('.empty').textContent).toContain('还没有交付卡')
  })
})

describe('一个仓库', () => {
  it('地址带仓库名就展开它：逐字段对比、来源（含人的原话）、逐条校验（✓ / ⚠）、历史版本', async () => {
    await open(REPO)
    const t = detail().textContent
    for (const s of ['已生效 r3', '草稿 r4', '负责人 alice', '流水线编号', '123456', '123457', '来源：交付助手', '指示人 alice', '「流水线换成 123457」', '历史版本（3）']) expect(t).toContain(s)
    expect($$('.dc-check', detail()).map(c => c.querySelector('.dc-check-mark').textContent)).toEqual(['✓', '✓', '⚠'])
    expect($('.dc-diff tbody tr[data-field="testBranch"]', detail())).toBeNull() // 没变的字段不进对比
  })

  it('高风险改动（流水线换了）标红并写明「高风险改动」', async () => {
    await open(REPO)
    const risk = $('tr.dc-risk[data-field="deploy.pipelineId"]', detail())
    expect(risk).toBeTruthy()
    expect(risk.textContent).toContain('高风险改动')
    expect($('.dc-before', risk).textContent).toBe('123456')
    expect($('.dc-after', risk).textContent).toContain('123457')
  })

  it('校验中：提示正在校验，不给确认按钮；校验没过：不能确认，但能驳回和重新校验', async () => {
    await open(REPO)
    rows()[REPO].find(r => r.rev === 4).status = 'checking'
    byText('button', '刷新', detail()).click()
    await waitFor(() => detail().textContent.includes('正在校验'))
    expect(byText('button', '确认生效', detail())).toBeUndefined()
    rows()[REPO].find(r => r.rev === 4).status = 'failed'
    byText('button', '刷新', detail()).click()
    await waitFor(() => byText('button', '重新校验', detail()))
    expect(byText('button', '确认生效', detail())).toBeUndefined()
    expect(byText('button', '驳回', detail())).toBeTruthy()
  })

  it('新流水线：确认要把编号再输入一遍；没填 / 填错不提交，填对带上 ackPipelineId', async () => {
    await open(REPO)
    expect($('[name="ackPipelineId"]', detail())).toBeTruthy()
    expect(detail().textContent).toContain('新流水线')
    type($('[name="reason"]', detail()), '已电话联系过 alice')
    byText('button', '确认生效', detail()).click()
    await waitFor(() => $('.form-error', detail()).textContent.includes('再输入一遍'))
    type($('[name="ackPipelineId"]', detail()), '999')
    byText('button', '确认生效', detail()).click()
    await waitFor(() => $('.form-error', detail()).textContent.includes('再输入一遍'))
    expect(posted('/confirm')).toHaveLength(0)
    type($('[name="ackPipelineId"]', detail()), '123457')
    byText('button', '确认生效', detail()).click()
    await waitFor(() => rows()[REPO].find(r => r.rev === 4).status === 'active')
    expect(JSON.parse(posted('/confirm')[0].body)).toMatchObject({ repo: REPO, rev: 4, ackPipelineId: '123457' })
    expect(lastAudit(env.fake, 'card.confirm')).toMatchObject({ rev: 4, ackPipelineId: '123457' })
    await waitFor(() => detail().textContent.includes('已生效 r4'))
  })

  it('代负责人确认：理由至少 5 个字，不够就不提交；够了带上理由', async () => {
    await open(REPO)
    type($('[name="ackPipelineId"]', detail()), '123457')
    type($('[name="reason"]', detail()), '电话')
    byText('button', '确认生效', detail()).click()
    await waitFor(() => $('.form-error', detail()).textContent.includes('至少 5 个字'))
    expect(posted('/confirm')).toHaveLength(0)
    type($('[name="reason"]', detail()), '电话里 alice 同意了')
    byText('button', '确认生效', detail()).click()
    await waitFor(() => posted('/confirm').length === 1)
    expect(JSON.parse(posted('/confirm')[0].body)).toMatchObject({ reason: '电话里 alice 同意了' })
  })

  it('驳回要理由；重新校验后变成「校验中」', async () => {
    await open(REPO)
    byText('button', '驳回', detail()).click()
    await waitFor(() => $('.form-error', detail()).textContent.includes('驳回要写理由'))
    expect(posted('/reject')).toHaveLength(0)
    type($('[name="reason"]', detail()), '流水线不对')
    byText('button', '驳回', detail()).click()
    await waitFor(() => rows()[REPO].find(r => r.rev === 4).status === 'rejected')
    expect(lastAudit(env.fake, 'card.reject')).toMatchObject({ reason: '流水线不对' })
  })

  it('重新校验', async () => {
    await open('acme/shop-web')
    byText('button', '重新校验', detail()).click()
    await waitFor(() => rows()['acme/shop-web'][0].status === 'checking')
    await waitFor(() => detail().textContent.includes('正在校验'))
  })

  it('回到上一版：要理由；回滚后的卡带「回滚」来源', async () => {
    await open(REPO)
    byText('button', '回到上一版 r1', detail()).click()
    await waitFor(dialog)
    expect(dialogOk().disabled).toBe(true) // 没写理由
    type($('[name="reason"]', dialog()), '新流水线跑不通')
    dialogOk().click()
    await waitFor(() => !dialog())
    expect(JSON.parse(posted('/rollback')[0].body)).toMatchObject({ repo: REPO, toRev: 1, reason: '新流水线跑不通' })
    await waitFor(() => detail().textContent.includes('已生效 r5'))
  })

  it('回滚后在线校验没过：标红提示', async () => {
    await open(REPO)
    rows()[REPO].find(r => r.status === 'active').meta.postCheckFailed = true
    byText('button', '刷新', detail()).click()
    await waitFor(() => $('.dc-alert', detail())?.textContent.includes('在线校验没过'))
  })
})

describe('表单', () => {
  const fill = (name, value) => type($(`.dc-form [name="${name}"]`), value)
  const submit = () => byText('button', '提交草稿', $('.dc-form')).click()

  it('浏览器端先检查：测试分支是 main 就不提交；环境像正式环境、网址不是 http(s) 也拦住', async () => {
    await open()
    byText('button', '新建卡').click()
    fill('repo', 'acme/demo-app')
    fill('testBranch', 'main')
    fill('env', 'prod')
    fill('pipelineId', '123456')
    fill('baseUrl', 'ftp://test.example.com')
    submit()
    await waitFor(() => $('[data-error="testBranch"]').textContent.includes('正式分支'))
    expect($('[data-error="env"]').textContent).toContain('正式环境')
    expect($('[data-error="test.baseUrl"]').textContent).toContain('http(s)')
    expect(posted('/drafts')).toHaveLength(0)
    expect(checkForm({ repo: 'a/b', testBranch: 'dev-test', env: 'acme-test', kind: 'flow', pipelineId: '123456', sourceUrl: '', baseUrl: 'https://test.example.com' })['deploy.sourceUrl']).toContain('代码源地址')
    expect(checkForm({ repo: 'a/b', testBranch: 'release/1.0', env: 'acme-test', kind: 'command', commandName: 'deploy-demo', baseUrl: 'https://test.example.com' }).testBranch).toContain('正式分支')
  })

  it('新建：填对就提交（可空项不带），提交后展开这个仓库', async () => {
    await open()
    byText('button', '新建卡').click()
    fill('repo', 'acme/new-app')
    fill('testBranch', 'dev-test')
    fill('env', 'acme-test')
    fill('pipelineId', '123456')
    fill('sourceUrl', 'https://codeup.example.com/acme/new-app.git')
    fill('baseUrl', 'https://test.example.com')
    submit()
    await waitFor(() => posted('/drafts').length === 1)
    expect(JSON.parse(posted('/drafts')[0].body)).toEqual({ repo: 'acme/new-app', content: { repo: 'acme/new-app', testBranch: 'dev-test', env: 'acme-test', deploy: { kind: 'flow', pipelineId: '123456', sourceUrl: 'https://codeup.example.com/acme/new-app.git' }, test: { baseUrl: 'https://test.example.com' } } })
    await waitFor(() => $('.dc-repo[data-repo="acme/new-app"]'))
  })

  it('主机命令：切换部署方式只显示命令名；修改时带上 baseRev = 生效版本', async () => {
    await open(REPO)
    byText('button', '修改…', detail()).click()
    await waitFor(() => $('.dc-form'))
    expect($('.dc-form [name="repo"]').readOnly).toBe(true)
    expect($('.dc-form [name="pipelineId"]').value).toBe('123456')
    $('.dc-form input[value="command"]').click()
    expect($('.dc-form [data-field="deploy.name"]').hidden).toBe(false)
    expect($('.dc-form [data-field="deploy.pipelineId"]').hidden).toBe(true)
    fill('commandName', 'deploy-demo')
    submit()
    await waitFor(() => posted('/drafts').length === 1)
    const body = JSON.parse(posted('/drafts')[0].body)
    expect(body.baseRev).toBe(3)
    expect(body.content.deploy).toEqual({ kind: 'command', name: 'deploy-demo' })
  })

  it('服务端的 problems 逐条显示：有字段的显示在字段下面，没有字段的显示在表单顶部', async () => {
    await open()
    byText('button', '新建卡').click()
    fill('repo', 'acme/new-app')
    fill('testBranch', 'dev-test')
    fill('env', 'acme-test')
    fill('pipelineId', '123456')
    fill('sourceUrl', 'https://codeup.example.com/acme/new-app.git')
    fill('baseUrl', 'http://169.254.169.254/') // 浏览器端只看是不是 http(s)，这种地址由服务端拦
    fill('note', '见 https://test.example.com/?token=abc')
    submit()
    await waitFor(() => $('[data-error="test.baseUrl"]').textContent.includes('元数据地址'))
    expect(posted('/drafts')).toHaveLength(1)
    expect($('[data-error="test.baseUrl"]').textContent).toContain('S4')
    expect($('.dc-form .form-error').textContent).toContain('像令牌或密钥')
    expect(rows()['acme/new-app']).toBeUndefined() // 整份拒收，没有入库
    expect($('.dc-form')).toBeTruthy() // 表单还在，可以改了再交
  })

  it('草稿过期（生效版本变了）：显示服务端的说明', async () => {
    await open(REPO)
    byText('button', '修改…', detail()).click()
    await waitFor(() => $('.dc-form'))
    const active = rows()[REPO].find(r => r.status === 'active')
    active.status = 'retired'
    rows()[REPO].push({ ...active, rev: 9, status: 'active' }) // 别人刚刚确认了 r9
    submit()
    await waitFor(() => $('.dc-form .form-error').textContent.includes('现在生效的是 r9'))
  })
})

describe('导入', () => {
  it('粘贴卡数组：逐个显示结果（成功的建成草稿，不合格的显示原因）；不是 JSON 先提示', async () => {
    await open(null, { cards: true })
    byText('button', '从 JSON 导入').click()
    const area = $('[name="json"]')
    type(area, '{不是 json')
    byText('button', '导入', $('.dc-import')).click()
    await waitFor(() => $('.dc-import .form-error').textContent.includes('不是合法的 JSON'))
    const good = { repo: 'acme/new-app', testBranch: 'dev-test', env: 'acme-test', deploy: { kind: 'flow', pipelineId: '123456' }, test: { baseUrl: 'https://test.example.com' } }
    const badCard = { ...good, repo: 'acme/other-app', testBranch: 'master' }
    type(area, JSON.stringify({ cards: [good, badCard] }))
    byText('button', '导入', $('.dc-import')).click()
    await waitFor(() => $$('.dc-import-results li[data-repo]').length === 2)
    expect($('.dc-import-results [data-repo="acme/new-app"]').textContent).toContain('✓')
    const failed = $('.dc-import-results [data-repo="acme/other-app"]').textContent
    expect(failed).toContain('✗')
    expect(failed).toContain('正式分支')
    expect(rows()['acme/new-app']).toHaveLength(1)
    expect(rows()['acme/other-app']).toBeUndefined()
    await waitFor(() => $$('tbody tr').length === 3) // 列表跟着刷新
  })
})

describe('接力设置页：有交付卡的仓库', () => {
  it('测试分支和测试环境只读，旁边写「来自交付卡 r3」并链接过去；保存时不提交这两项，别的项照常提交', async () => {
    env = await startEnv({ fake: { cards: true, relay: true } })
    env.fake.state.relayRepos[REPO] = { enabled: true, testBranch: 'dev-test', env: 'acme-test', gates: { merge: 'human', deploy: 'auto' }, rounds: { test: 3 }, source: 'config' }
    await env.login()
    await env.view('relay')
    const card = r => $(`.relay-repo[data-repo="${r}"]`)
    const demo = card(REPO)
    expect($('[name="testBranch"]', demo).readOnly).toBe(true)
    expect($('[name="env"]', demo).readOnly).toBe(true)
    expect(demo.textContent).toContain('来自交付卡 r3')
    expect($(`a[href="${hashOf(REPO)}"]`, demo)).toBeTruthy()
    expect($('[name="testBranch"]', card('Toy/relay-toy')).readOnly).toBe(false) // 没有卡的仓库照旧

    $('[name="gateMerge"]', demo).value = 'auto'
    byText('button', '保存', demo).click()
    await waitFor(() => env.fake.requests.some(r => r.method === 'PATCH' && r.path.endsWith('/settings/relay')))
    const body = JSON.parse(env.fake.requests.find(r => r.method === 'PATCH' && r.path.endsWith('/settings/relay')).body)
    expect(body.settings).not.toHaveProperty('testBranch')
    expect(body.settings).not.toHaveProperty('env')
    expect(body.settings).toMatchObject({ enabled: true, gates: { merge: 'auto', deploy: 'auto' } })
  })
})
