import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.ts'
import { api, bots, startRig } from './helpers.ts'
import type { Rig } from './helpers.ts'
import { reviewJson } from './helpers.ts'

const SHA = 'abcdef1234567'

/** I1：审核结论只有一个写入方。review 在配置里列为「只能由 review-gate 写」。 */
const setup = async (config: Record<string, unknown> = { serviceWriters: { review: ['review-gate'] } }) => {
  const rig = await startRig({ config })
  const b = await bots(rig, [['rev-bot', 'review', 'hosted', 'wangwu'], ['dev-bot', 'dev', 'local', 'lilei']])
  const gate = (await rig.m.serviceTokens.create('review-gate', ['review'])).token
  return { rig, gate, b }
}

const put = (rig: Rig, token: string | undefined, body: Record<string, unknown>) => api(rig, 'POST', '/v1/service/artifacts', { ...(token ? { token } : {}), body })
const review = (over: Record<string, unknown> = {}) => ({ project: 'demo', workItem: 'REQ-M001', type: 'review', content: reviewJson({ sourceSha: SHA }), ...over })
const audit = async (rig: Rig) => await rig.m.audit.read()

describe('服务身份：写入审核结论', () => {
  it('服务令牌能写 review，作者记成 service:<名字>；返回引用和 manifest', async () => {
    const { rig, gate } = await setup()
    const r = await put(rig, gate, review())
    expect(r.status).toBe(200)
    expect(r.body.ref).toBe('REQ-M001/review@v1')
    expect(r.body.manifest).toMatchObject({ type: 'review', status: 'draft', author: { kind: 'service', id: 'review-gate' } })
    expect((await audit(rig)).find(e => e.kind === 'artifact.put')).toMatchObject({ actor: { kind: 'service', id: 'review-gate' } })
  })

  it('bot 的令牌写 review 一律拒绝并记审计（经 MCP）；写别的类型不受影响', async () => {
    const { rig, b } = await setup()
    const bad = await b['rev-bot']!.call('artifact_put', { project: 'demo', workItem: 'REQ-M001', type: 'review', content: reviewJson({ sourceSha: SHA }) })
    expect(bad.isError).toBe(true)
    expect(bad.data.code).toBe('SERVICE_ONLY')
    const denied = (await audit(rig)).find(e => e.kind === 'artifact.put.denied')
    expect(denied).toMatchObject({ actor: { kind: 'bot', id: 'rev-bot' }, type: 'review', reason: 'service_only', allowedServices: ['review-gate'] })
    expect((await b['dev-bot']!.call('artifact_put', { project: 'demo', workItem: 'REQ-M001', type: 'plan', content: '# 方案' })).isError).toBe(false)
    expect((await rig.m.collab.store.list({ type: 'review' })).length).toBe(0)
  })

  it('bot 令牌不能用在服务接口上，服务令牌也不能当 bot 令牌用', async () => {
    const { rig, gate } = await setup()
    const botToken = rig.tokens.get('rev-bot')!
    expect((await put(rig, botToken, review())).status).toBe(401)
    expect((await api(rig, 'GET', '/v1/me', { token: gate })).status).toBe(401)
    expect((await api(rig, 'POST', '/mcp', { token: gate, body: {} })).status).toBe(401)
    expect((await put(rig, undefined, review())).status).toBe(401)
    expect((await put(rig, 'mss_not-a-real-token', review())).status).toBe(401)
    expect((await audit(rig)).filter(e => e.kind === 'auth.denied').length).toBeGreaterThanOrEqual(3)
  })

  it('令牌的类型清单：令牌没有列出的类型 → 403 TYPE_NOT_ALLOWED，记 service.denied', async () => {
    const { rig, gate } = await setup()
    const r = await put(rig, gate, { project: 'demo', workItem: 'REQ-M001', type: 'plan', content: '# x' })
    expect(r.status).toBe(403)
    expect(r.body).toMatchObject({ error: 'forbidden', code: 'TYPE_NOT_ALLOWED' })
    expect((await audit(rig)).find(e => e.kind === 'service.denied')).toMatchObject({ actor: { kind: 'service', id: 'review-gate' }, type: 'plan' })
  })

  it('名单：另一个服务即使令牌里写了 review，不在 serviceWriters 名单里也写不了（403 SERVICE_ONLY）', async () => {
    const { rig } = await setup()
    const other = (await rig.m.serviceTokens.create('other-svc', ['review'])).token
    const r = await put(rig, other, review())
    expect(r.status).toBe(403)
    expect(r.body).toMatchObject({ error: 'forbidden', code: 'SERVICE_ONLY' })
    expect((await audit(rig)).find(e => e.kind === 'artifact.put.denied')).toMatchObject({ actor: { kind: 'service', id: 'other-svc' } })
  })

  it('没有配置 serviceWriters 时，review 谁都能写（默认行为不变）', async () => {
    const { rig, b } = await setup({})
    expect((await b['rev-bot']!.call('artifact_put', { project: 'demo', workItem: 'REQ-M001', type: 'review', content: reviewJson({ sourceSha: SHA }) })).isError).toBe(false)
  })

  it('人（命令行）也不能写 service-only 的类型；服务不能确认产物', async () => {
    const { rig, gate } = await setup()
    await expect(rig.m.collab.store.put({ actor: { kind: 'person', id: 'lilei' } }, { project: 'demo', workItem: 'REQ-M001', type: 'review', content: reviewJson({ sourceSha: SHA }) })).rejects.toMatchObject({ code: 'SERVICE_ONLY' })
    await put(rig, gate, review())
    await expect(rig.m.collab.store.confirm({ actor: { kind: 'service', id: 'review-gate' } }, 'REQ-M001/review@v1')).rejects.toMatchObject({ code: 'CONFIRM_DENIED' })
  })

  it('错误码：格式不对 400、ref 和正文不一致 400、项目对不上 409、吊销后 401', async () => {
    const { rig, gate } = await setup()
    expect((await put(rig, gate, { project: 'demo', workItem: 'REQ-M001', type: 'review' })).status).toBe(400)
    expect((await put(rig, gate, { project: 'demo', workItem: 'REQ-M001', type: 'nope', content: 'x' })).status).toBe(400)
    const badContent = await put(rig, gate, review({ content: '{"verdict":"pass"}' }))
    expect(badContent.status).toBe(400)
    expect(badContent.body.code).toBe('BAD_CONTENT')
    const mismatch = await put(rig, gate, review({ ref: { repo: 'r', mrId: 'mr-9', sourceSha: SHA } }))
    expect(mismatch.status).toBe(400)
    expect((await put(rig, gate, review())).status).toBe(200)
    expect((await put(rig, gate, review({ project: 'other' }))).status).toBe(409)
    await rig.m.serviceTokens.revoke('review-gate')
    expect((await put(rig, gate, review())).status).toBe(401)
  })

  it('读取：服务能读 mr 草稿和已有产物（给审核服务取 MR 信息）', async () => {
    const { rig, gate, b } = await setup()
    await b['dev-bot']!.call('artifact_put', { project: 'demo', workItem: 'REQ-M001', type: 'mr', content: '# MR', ref: { repo: 'r', mrId: 'mr-1', sourceSha: SHA } })
    const r = await api(rig, 'GET', '/v1/service/artifacts?workItem=REQ-M001&type=mr&which=latest', { token: gate })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ ref: 'REQ-M001/mr@v1', content: '# MR' })
    expect((await api(rig, 'GET', '/v1/service/artifacts?workItem=REQ-M001&type=mr&version=9', { token: gate })).status).toBe(404)
    expect((await api(rig, 'GET', '/v1/service/artifacts?type=mr', { token: gate })).status).toBe(400)
  })

  it('审核服务写完 review，bot 带着引用提交审核（needs_review），交接继续走', async () => {
    const { rig, gate, b } = await setup()
    const mr = await b['dev-bot']!.call('artifact_put', { project: 'demo', workItem: 'REQ-M001', type: 'mr', content: '# MR', ref: { repo: 'r', mrId: 'mr-1', sourceSha: SHA } })
    const ho = await b['dev-bot']!.call('handoff_create', { workItem: 'REQ-M001', trigger: 'template', source: mr.data.ref })
    expect(ho.data.assignee.id).toBe('rev-bot')
    await b['rev-bot']!.call('handoff_transition', { handoffId: ho.data.id, to: 'in_progress', reason: '开始' })
    const written = await put(rig, gate, review())
    const done = await b['rev-bot']!.call('handoff_transition', { handoffId: ho.data.id, to: 'needs_review', reason: '审完', artifactRefs: [written.body.ref] })
    expect(done.isError).toBe(false)
  })
})

describe('命令行：service token', () => {
  it('create / list / revoke；令牌只显示一次；提示配置里的名单', async () => {
    const rig = await startRig({ config: { serviceWriters: { review: ['review-gate'] } } })
    const cfg = join(rig.dir, 'cli.json')
    const { writeFileSync } = await import('node:fs')
    writeFileSync(cfg, JSON.stringify({ root: join(rig.dir, 'artifacts'), serviceWriters: { review: ['review-gate'] } }))
    const run = async (...args: string[]) => {
      const out: string[] = []
      const code = await runCli([...args, '--db', join(rig.dir, 'mothership.db'), '--config', cfg, '--by', 'lilei'], l => out.push(l))
      return { code, text: out.join('\n') }
    }
    const created = await run('service', 'token', 'create', '--name', 'review-gate', '--types', 'review', '--token-file', join(rig.dir, 'svc.token'))
    expect(created.code).toBe(0)
    expect(readFileSync(join(rig.dir, 'svc.token'), 'utf8').trim()).toMatch(/^mss_/)
    expect(created.text).not.toContain('mss_')
    expect((await run('service', 'token', 'create', '--name', 'review-gate', '--types', 'review')).code).toBe(1)
    const stray = await run('service', 'token', 'create', '--name', 'stray', '--types', 'review')
    expect(stray.text).toContain('不包含 stray')
    expect((await run('service', 'token', 'create', '--name', 'bad', '--types', 'nonsense')).code).toBe(1)
    expect((await run('service', 'token', 'create', '--name', 'bad')).code).toBe(2)
    expect((await run('service', 'token', 'list')).text).toContain('review-gate')
    expect((await run('service', 'token', 'revoke', 'stray')).code).toBe(0)
    expect((await run('service', 'token', 'list')).text).toMatch(/stray.*已吊销/)
    expect((await audit(rig)).map(e => e.kind)).toEqual(expect.arrayContaining(['service.token.create', 'service.token.revoke']))
  })
})
