import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadMothershipSettings } from '../src/mothership-settings.ts'
import { api, connect, startRig } from './helpers.ts'
import { openPush } from './sse.ts'

const LINK = { url: 'https://docs.example.com/doc/1', title: '登录改版需求' }
const adm = (rig: Awaited<ReturnType<typeof startRig>>, token: string, method: 'GET' | 'POST', path: string, body?: unknown) => api(rig, method, `/admin/v1/${path}`, { token, ...(body !== undefined ? { body } : {}) })

/** 作者 wang-pm、收件人 zhang-dev、旁人 other-bot；管理员 lilei。 */
async function setup(over: Parameters<typeof startRig>[0] = {}) {
  const rig = await startRig(over)
  const author = await connect(rig, await rig.add('wang-pm', 'product', 'local', 'lilei'))
  const dev = await connect(rig, await rig.add('zhang-dev', 'frontend', 'local', 'zhao'))
  const other = await connect(rig, await rig.add('other-bot', 'backend', 'local', 'qian'))
  const admin = (await rig.m.adminTokens.create('lilei')).token
  return { rig, author, dev, other, admin }
}

describe('门铃带产物元数据（event: message 的 data.refs）', () => {
  it('分享一份带快照的资料：门铃多一个 refs [{ ref, title（快照的 sourceTitle）, link }]，正文不在里面', async () => {
    const { rig, author } = await setup()
    const sse = await openPush(rig, rig.tokens.get('zhang-dev')!, 'ds-1')
    await sse.waitFor(1)
    const r = await author.call('artifact_share', { to: ['zhang-dev'], link: LINK, snapshot: { content: '# 秘密正文\n不要出现在门铃里', sourceTitle: '登录改版（在线文档）' }, summary: '摘要第一行\n第二行' })
    await sse.waitFor(2)
    const bell = sse.events[1]!
    expect(bell.event).toBe('message')
    expect(bell.data.refs).toEqual([{ ref: r.data.ref, title: '登录改版（在线文档）', link: LINK.url }])
    expect(JSON.stringify(sse.events)).not.toContain('秘密正文')
    sse.close()
  })

  it('标题的来源：快照的 sourceTitle → 链接标题 → 摘要的第一行；没有就不带 title；没有引用的消息没有 refs 这个键', async () => {
    const { rig, author } = await setup()
    const sse = await openPush(rig, rig.tokens.get('zhang-dev')!, 'ds-1')
    await sse.waitFor(1)
    const put = (workItem: string, over: Record<string, unknown>) => author.call('artifact_put', { project: 'p', workItem, type: 'doc', link: { url: 'https://docs.example.com/x' }, ...over })
    const a = await put('DOC-A', { link: LINK })
    const b = await put('DOC-B', { summary: '\n  第一行摘要  \n第二行' })
    const c = await put('DOC-C', {})
    for (const [i, x] of [a, b, c].entries()) await author.call('notify', { to: 'zhang-dev', body: `第 ${i + 1} 份资料，请看`, refs: [x.data.ref] })
    await author.call('notify', { to: 'zhang-dev', body: '没有引用' })
    await sse.waitFor(5)
    const refsOf = (i: number) => sse.events[i]!.data.refs
    expect(refsOf(1)).toEqual([{ ref: 'DOC-A/doc@v1', title: '登录改版需求', link: LINK.url }])
    expect(refsOf(2)).toEqual([{ ref: 'DOC-B/doc@v1', title: '第一行摘要', link: 'https://docs.example.com/x' }])
    expect(refsOf(3)).toEqual([{ ref: 'DOC-C/doc@v1', link: 'https://docs.example.com/x' }])
    expect('refs' in sse.events[4]!.data).toBe(false)
    sse.close()
  })

  it('只给收件 bot 看得到 manifest 的引用：别人没授权的草稿、不存在的产物不进门铃（inbox_pull 里的 refs 照旧）；顺序不乱', async () => {
    const { rig, author } = await setup()
    const hidden = await author.call('artifact_put', { project: 'p', workItem: 'REQ-H1', type: 'design', link: { url: 'https://docs.example.com/h' } }) // 草稿、没快照：zhang-dev 看不到
    const open = await author.call('artifact_put', { project: 'p', workItem: 'DOC-O1', type: 'doc', link: LINK })
    const sse = await openPush(rig, rig.tokens.get('zhang-dev')!, 'ds-1')
    await sse.waitFor(1)
    await author.call('notify', { to: 'zhang-dev', body: '一', refs: [hidden.data.ref, open.data.ref, 'NOPE-1/doc@v3'] })
    await author.call('notify', { to: 'zhang-dev', body: '二' })
    await sse.waitFor(3)
    expect(sse.events[1]!.data.refs).toEqual([{ ref: 'DOC-O1/doc@v1', title: LINK.title, link: LINK.url }])
    expect(sse.events[2]!.data.kind).toBe('notify') // 第二条在第一条之后
    expect('refs' in sse.events[2]!.data).toBe(false)
    const dev = await connect(rig, rig.tokens.get('zhang-dev')!)
    expect((await dev.call('inbox_pull', {})).data.messages[0].refs).toEqual([hidden.data.ref, open.data.ref, 'NOPE-1/doc@v3'])
    sse.close()
  })

  it('重连补推的门铃也带 refs（离线时分享的，连上就补推）；周知不带', async () => {
    const { rig, author } = await setup()
    const r = await author.call('artifact_share', { to: ['zhang-dev'], link: LINK, snapshot: { content: '正文', sourceTitle: '标题' } })
    const admin = (await rig.m.adminTokens.create('boss')).token
    await adm(rig, admin, 'POST', 'broadcasts', { title: '公告', body: '发版', target: { all: true } })
    const sse = await openPush(rig, rig.tokens.get('zhang-dev')!, 'ds-1')
    await sse.waitFor(3)
    const bells = sse.events.filter(e => e.event === 'message')
    const share = bells.find(e => e.data.kind === 'notify')!
    expect(share.data.refs).toEqual([{ ref: r.data.ref, title: '标题', link: LINK.url }])
    expect('refs' in bells.find(e => e.data.kind === 'broadcast')!.data).toBe(false)
    sse.close()
  })
})

describe('品牌：mothership.branding 和 GET /v1/branding', () => {
  it('没配置：bot 令牌读到空对象；没带令牌 401；只能 GET', async () => {
    const { rig } = await setup()
    const token = rig.tokens.get('wang-pm')!
    expect(await api(rig, 'GET', '/v1/branding', { token })).toMatchObject({ status: 200, body: {} })
    expect((await api(rig, 'GET', '/v1/branding')).status).toBe(401)
    expect((await api(rig, 'POST', '/v1/branding', { token, body: {} })).status).toBe(405)
    expect((await api(rig, 'GET', '/admin/branding.json')).body).toEqual({})
  })

  it('配置了：返回 name / botTerm / logoUrl / color；管理页面不用登录就能读到（只有这四项公开信息）', async () => {
    const branding = { name: '星河协作台', botTerm: '数字员工', logoUrl: 'https://cdn.example.com/logo.png', color: '#7a5cc9' }
    const { rig } = await setup({ branding })
    expect((await api(rig, 'GET', '/v1/branding', { token: rig.tokens.get('zhang-dev')! })).body).toEqual(branding)
    expect((await api(rig, 'GET', '/admin/branding.json')).body).toEqual(branding)
  })

  it('logo 是 https 链接时，管理页面的内容安全策略（响应头和 meta）放行它的来源；data: 的和没配置的不变', async () => {
    const strict = "img-src 'self' data:;"
    const a = await setup({ branding: { logoUrl: 'https://cdn.example.com/logo.png' } })
    const res = await fetch(`${a.rig.url}/admin/`)
    expect(res.headers.get('content-security-policy')).toContain("img-src 'self' data: https://cdn.example.com;")
    expect(await res.text()).toContain("img-src 'self' data: https://cdn.example.com;")
    const b = await setup({ branding: { logoUrl: 'data:image/png;base64,iVBORw0KGgo=' } })
    const resB = await fetch(`${b.rig.url}/admin/`)
    expect(resB.headers.get('content-security-policy')).toContain(strict)
    expect(await resB.text()).toContain(strict)
    const c = await setup()
    expect((await fetch(`${c.rig.url}/admin/`)).headers.get('content-security-policy')).toContain(strict)
  })

  it('配置文件：mothership.branding 读得进来；不合法（颜色、logo 链接、多余的键、太长）启动前就报错', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'branding-'))
    try {
      const load = (branding: unknown) => {
        const configPath = join(dir, 'c.json')
        writeFileSync(configPath, JSON.stringify({ mothership: { branding } }))
        return loadMothershipSettings({ configPath })
      }
      expect(load({ name: ' 星河 ', color: '#abc' }).branding).toEqual({ name: '星河', color: '#abc' })
      expect(load(undefined).branding).toEqual({})
      expect(() => load({ color: 'red' })).toThrow(/颜色/)
      expect(() => load({ logoUrl: 'http://example.com/a.png' })).toThrow(/logoUrl/)
      expect(() => load({ logoUrl: 'javascript:alert(1)' })).toThrow(/logoUrl/)
      expect(() => load({ name: 'x'.repeat(41) })).toThrow(/name/)
      expect(() => load({ color: '#fff', extra: 1 })).toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('新产物类型 doc（资料）和管理员确认', () => {
  it('artifact_share 默认 doc（草稿状态，但不需要确认）；别的 bot 读得到 manifest；用 workItem + type 取最新也行', async () => {
    const { rig, author, dev, other, admin } = await setup()
    const r = await author.call('artifact_share', { to: ['zhang-dev'], link: LINK, summary: '摘要' })
    expect(r.data.ref).toMatch(/^DOC-[0-9a-f]{8}\/doc@v1$/)
    expect(r.data.manifest).toMatchObject({ type: 'doc', status: 'draft' })
    const got = await other.call('artifact_get', { ref: r.data.ref })
    expect(got.isError).toBe(false) // 资料：manifest 大家都看得到（有快照的正文另有规则）
    expect((await dev.call('artifact_get', { workItem: r.data.manifest.workItem, type: 'doc' })).data.manifest.version).toBe(1)
    const list = (await adm(rig, admin, 'GET', 'artifacts')).body.artifacts
    expect(list[0]).toMatchObject({ type: 'doc', status: 'draft', needsConfirm: false })
  })

  it('需求 / 设计 / 方案还是要确认：artifact_share 指定 type 时 needsConfirm = true，草稿别人读不到', async () => {
    const { rig, author, other, admin } = await setup()
    for (const type of ['requirement', 'design', 'plan']) {
      const r = await author.call('artifact_share', { to: ['zhang-dev'], link: LINK, type })
      expect(r.data.manifest.type).toBe(type)
    }
    const list = (await adm(rig, admin, 'GET', 'artifacts')).body.artifacts
    expect(list).toHaveLength(3)
    expect(list.every((a: { needsConfirm: boolean }) => a.needsConfirm)).toBe(true)
    expect((await other.call('artifact_get', { ref: list[0].ref })).isError).toBe(true)
  })

  it('管理员确认：状态变已确认、记确认人和时间；理由可选，写审计 admin.artifact.confirmed；旧版本被取代', async () => {
    const { rig, author, admin } = await setup()
    const v1 = await author.call('artifact_put', { project: 'p', workItem: 'REQ-C1', type: 'requirement', content: '需求一' })
    const v2 = await author.call('artifact_put', { project: 'p', workItem: 'REQ-C1', type: 'requirement', content: '需求二' })
    const path = (v: number) => `artifacts/REQ-C1/requirement/${v}/confirm`
    expect((await adm(rig, admin, 'POST', path(1), { reason: '先确认第一版' })).body.artifact).toMatchObject({ status: 'confirmed', confirmedBy: 'lilei', needsConfirm: true })
    const second = await adm(rig, admin, 'POST', path(2))
    expect(second.status).toBe(200)
    expect(second.body.artifact).toMatchObject({ ref: v2.data.ref, status: 'confirmed', confirmedBy: 'lilei', confirmedAt: expect.any(String) })
    const detail = (await adm(rig, admin, 'GET', 'artifacts/REQ-C1/requirement/1')).body
    expect(detail.artifact.status).toBe('superseded')
    const audit = (await rig.m.audit.read()).filter(e => e.kind === 'admin.artifact.confirmed')
    expect(audit).toHaveLength(2)
    expect(audit[0]).toMatchObject({ admin: 'lilei', ref: 'REQ-C1/requirement@v1', reason: '先确认第一版' })
    expect('reason' in audit[1]!).toBe(false)
    expect(detail.events.some((e: { kind: string }) => e.kind === 'admin.artifact.confirmed')).toBe(true)
  })

  it('不该确认的：doc / mr 不需要确认（400）、已经确认过（409）、有更新的已确认版本（409）、不存在（404）、没有管理员令牌（401）、理由太长（400）', async () => {
    const { rig, author, admin } = await setup()
    const doc = await author.call('artifact_put', { project: 'p', workItem: 'DOC-C2', type: 'doc', link: LINK })
    await author.call('artifact_put', { project: 'p', workItem: 'REQ-C2', type: 'design', content: '设计一' })
    await author.call('artifact_put', { project: 'p', workItem: 'REQ-C2', type: 'design', content: '设计二' })
    expect((await adm(rig, admin, 'POST', 'artifacts/DOC-C2/doc/1/confirm')).status).toBe(400)
    expect((await adm(rig, admin, 'POST', 'artifacts/REQ-C2/design/2/confirm', { reason: 'x'.repeat(301) })).status).toBe(400)
    expect((await adm(rig, admin, 'POST', 'artifacts/REQ-C2/design/2/confirm')).status).toBe(200)
    expect((await adm(rig, admin, 'POST', 'artifacts/REQ-C2/design/2/confirm')).status).toBe(409)
    expect((await adm(rig, admin, 'POST', 'artifacts/REQ-C2/design/1/confirm')).status).toBe(409)
    expect((await adm(rig, admin, 'POST', 'artifacts/NOPE-1/design/1/confirm')).status).toBe(404)
    expect((await api(rig, 'POST', '/admin/v1/artifacts/REQ-C2/design/2/confirm', { body: {} })).status).toBe(401)
    expect(doc.data.manifest.status).toBe('draft')
    expect((await rig.m.audit.read()).filter(e => e.kind === 'admin.artifact.confirmed')).toHaveLength(1)
  })

  it('bot 永远不能确认：bot 令牌打管理接口 401；协作层的确认拒绝 bot 身份', async () => {
    const { rig, author } = await setup()
    await author.call('artifact_put', { project: 'p', workItem: 'REQ-C3', type: 'requirement', content: '需求' })
    expect((await api(rig, 'POST', '/admin/v1/artifacts/REQ-C3/requirement/1/confirm', { token: rig.tokens.get('wang-pm')!, body: {} })).status).toBe(401)
    await expect(rig.m.collab.store.confirm({ actor: { kind: 'bot', id: 'wang-pm' } }, 'REQ-C3/requirement@v1')).rejects.toMatchObject({ code: 'CONFIRM_DENIED' })
    expect((await author.call('artifact_get', { ref: 'REQ-C3/requirement@v1' })).data.manifest.status).toBe('draft')
  })
})
