import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { checkLink, hostAllowed } from '../src/collab/links.ts'
import { api, connect, startRig } from './helpers.ts'

const sha = (t: string) => createHash('sha256').update(t).digest('hex')
const put = (c: Awaited<ReturnType<typeof connect>>, over: Record<string, unknown>) => c.call('artifact_put', { project: 'proj', workItem: 'REQ-L001', type: 'requirement', ...over })
const adm = (rig: Awaited<ReturnType<typeof startRig>>, token: string, method: 'GET' | 'POST', path: string, body?: unknown) => api(rig, method, `/admin/v1/${path}`, { token, ...(body !== undefined ? { body } : {}) })

describe('链接白名单规则（checkLink / hostAllowed）', () => {
  it('空名单 = 任何 https 都行；精确域名只匹配自己；*.域名 只匹配子域名', () => {
    expect(hostAllowed('example.com', [])).toBe(true)
    expect(hostAllowed('example.com', ['example.com'])).toBe(true)
    expect(hostAllowed('a.example.com', ['example.com'])).toBe(false)
    expect(hostAllowed('a.example.com', ['*.example.com'])).toBe(true)
    expect(hostAllowed('x.y.example.com', ['*.example.com'])).toBe(true)
    expect(hostAllowed('example.com', ['*.example.com'])).toBe(false)
    expect(hostAllowed('evilexample.com', ['*.example.com'])).toBe(false)
    expect(hostAllowed('EXAMPLE.com', ['Example.COM'])).toBe(true)
  })

  it('只收 https、不带账号密码、没有空白；域名不在名单里是 LINK_NOT_ALLOWED', () => {
    expect(checkLink({ url: 'https://docs.example.com/a?b=1#c', title: ' 需求文档 ' })).toEqual({ url: 'https://docs.example.com/a?b=1#c', title: '需求文档' })
    for (const bad of ['http://example.com/a', 'ftp://example.com', 'javascript:alert(1)', 'https://u:p@example.com/', 'https://exa mple.com', '/relative', '', 'https://a.com/\n']) expect(() => checkLink({ url: bad })).toThrowError(expect.objectContaining({ code: 'BAD_LINK' }))
    expect(() => checkLink({ url: 'https://x.com', title: 'a'.repeat(101) })).toThrowError(expect.objectContaining({ code: 'BAD_LINK' }))
    expect(() => checkLink('https://x.com')).toThrowError(expect.objectContaining({ code: 'BAD_LINK' }))
    expect(() => checkLink({ url: 'https://evil.com/x' }, ['*.example.com'])).toThrowError(expect.objectContaining({ code: 'LINK_NOT_ALLOWED' }))
  })
})

describe('产物以链接为主（artifact_put 的 link / summary）', () => {
  it('链接产物：只记 url、标题、登记时间和摘要，sha256 是链接的哈希；不存正文；读出来 content 是空串；母体不去抓取链接', async () => {
    const rig = await startRig()
    const c = await connect(rig, await rig.add('wang-pm', 'product'))
    const url = 'https://no-such-host.invalid/doc/123' // 抓取会失败：能登记成功说明没有去抓
    const r = await put(c, { link: { url, title: 'PRD v1' }, summary: '登录页改版的需求' })
    expect(r.isError).toBe(false)
    expect(r.data.ref).toBe('REQ-L001/requirement@v1')
    expect(r.data.manifest).toMatchObject({ version: 1, status: 'draft', format: 'md', summary: '登录页改版的需求', sha256: sha(url), link: { url, title: 'PRD v1', registeredAt: new Date(rig.clock.ms).toISOString() } })
    const got = await c.call('artifact_get', { ref: r.data.ref })
    expect(got.data.content).toBe('')
    expect(got.data.manifest.link.url).toBe(url)
    expect((await c.call('artifact_list', { workItem: 'REQ-L001' })).data.artifacts[0]).toMatchObject({ summary: '登录页改版的需求', link: { url } })
    // 人确认链接产物和确认内联产物一样
    await rig.m.collab.store.confirm({ actor: { kind: 'person', id: 'lilei' } }, r.data.ref)
    expect((await rig.m.collab.store.find('REQ-L001', 'requirement', { latestConfirmed: true })).link?.url).toBe(url)
    // 审计里记了链接
    expect((await rig.m.audit.read()).find(e => e.kind === 'artifact.put')).toMatchObject({ link: url })
  })

  it('内容二选一：都给或都不给被拒；摘要最多 500 字；只给摘要不算内容', async () => {
    const rig = await startRig()
    const c = await connect(rig, await rig.add('wang-pm', 'product'))
    expect((await put(c, { content: '# x', link: { url: 'https://a.com/x' } })).data.code).toBe('BAD_INPUT')
    expect((await put(c, { summary: '只有摘要' })).data.code).toBe('BAD_INPUT')
    expect((await put(c, { content: '# ok', summary: '字'.repeat(500) })).isError).toBe(false)
    expect((await put(c, { content: '# ok', summary: '字'.repeat(501) })).isError).toBe(true)
    expect((await put(c, { content: '# ok', summary: '   ' })).data.code).toBe('BAD_INPUT')
  })

  it('内联内容 ≤ 64 KB，超过就拒绝并提示用链接；刚好 64 KB 可以', async () => {
    const rig = await startRig()
    const c = await connect(rig, await rig.add('wang-pm', 'product'))
    expect((await put(c, { content: 'a'.repeat(64 * 1024) })).isError).toBe(false)
    const big = await put(c, { content: 'a'.repeat(64 * 1024 + 1) })
    expect(big).toMatchObject({ isError: true, data: { code: 'CONTENT_TOO_LARGE' } })
    expect(big.data.message).toContain('链接')
    expect(big.data.message).toContain('link')
    expect((await put(c, { content: '字'.repeat(22_000) })).data.code).toBe('CONTENT_TOO_LARGE') // 按字节：每个汉字 3 字节
  })

  it('需要机器校验的类型（review、merge）必须内联；mr 用链接仍然要带 ref；链接格式不对被拒', async () => {
    const rig = await startRig()
    const c = await connect(rig, await rig.add('wang-dev', 'frontend'))
    const link = { url: 'https://a.com/review/1' }
    expect(await put(c, { type: 'review', link })).toMatchObject({ isError: true, data: { code: 'LINK_NOT_ALLOWED' } })
    await expect(rig.m.collab.store.put({ actor: { kind: 'person', id: 'x' } }, { project: 'proj', workItem: 'REQ-L001', type: 'merge', link })).rejects.toMatchObject({ code: 'LINK_NOT_ALLOWED' })
    expect((await put(c, { type: 'mr', link })).data.code).toBe('BAD_CONTENT')
    expect((await put(c, { type: 'mr', link, ref: { repo: 'r', mrId: 'mr-1', sourceSha: 'abcdef1234567' } })).isError).toBe(false)
    expect((await put(c, { link: { url: 'http://a.com/x' } })).data.code).toBe('BAD_LINK')
    expect((await put(c, { link: { url: 'https://user:pw@a.com/x' } })).data.code).toBe('BAD_LINK')
    expect((await put(c, { link: { url: 'javascript:alert(1)' } })).isError).toBe(true)
  })

  it('链接域名白名单（artifacts.linkAllowlist）：开源默认不限制；配了就只认名单里的', async () => {
    const open = await startRig()
    const o = await connect(open, await open.add('wang-pm', 'product'))
    expect((await put(o, { link: { url: 'https://anything.example.org/x' } })).isError).toBe(false)

    const rig = await startRig({ config: { artifacts: { linkAllowlist: ['*.example.com', 'docs.example.com'] } } })
    const c = await connect(rig, await rig.add('wang-pm', 'product'))
    expect((await put(c, { link: { url: 'https://abc.example.com/docx/x' } })).isError).toBe(false)
    expect((await put(c, { link: { url: 'https://docs.example.com/a' } })).isError).toBe(false)
    const no = await put(c, { link: { url: 'https://evil.com/phish' } })
    expect(no).toMatchObject({ isError: true, data: { code: 'LINK_NOT_ALLOWED' } })
    expect(no.data.message).toContain('不会抓取')
    expect((await put(c, { link: { url: 'https://example.com.evil.com/x' } })).data.code).toBe('LINK_NOT_ALLOWED')
    expect((await put(c, { content: '内联不受域名白名单影响' })).isError).toBe(false)
  })

  it('后台产物页：列表和详情带 link、summary；看「正文」时链接产物返回链接（内联产物照旧）', async () => {
    const rig = await startRig()
    const admin = (await rig.m.adminTokens.create('lilei')).token
    const c = await connect(rig, await rig.add('wang-pm', 'product'))
    await put(c, { link: { url: 'https://docs.example.com/prd', title: 'PRD' }, summary: '摘要一' })
    await put(c, { workItem: 'REQ-L002', content: '# 内联', summary: '摘要二' })
    const list = (await adm(rig, admin, 'GET', 'artifacts')).body.artifacts as Array<{ workItem: string; link: unknown; summary: string }>
    expect(list.find(a => a.workItem === 'REQ-L001')).toMatchObject({ summary: '摘要一', link: { url: 'https://docs.example.com/prd', title: 'PRD' } })
    expect(list.find(a => a.workItem === 'REQ-L002')).toMatchObject({ summary: '摘要二', link: null })
    const detail = await adm(rig, admin, 'GET', 'artifacts/REQ-L001/requirement/1')
    expect(detail.body.artifact).toMatchObject({ link: { url: 'https://docs.example.com/prd' }, summary: '摘要一' })
    const body = await adm(rig, admin, 'POST', 'artifacts/REQ-L001/requirement/1/content', { reason: '核对一下' })
    expect(body.body).toMatchObject({ content: '', link: { url: 'https://docs.example.com/prd' } })
    expect((await adm(rig, admin, 'POST', 'artifacts/REQ-L002/requirement/1/content', { reason: '核对一下' })).body).toMatchObject({ content: '# 内联', link: null })
  })

  it('命令行 artifact put：--link / --title / --summary；--file 和 --link 二选一', async () => {
    const { runCli } = await import('../src/collab/cli.ts')
    const rig = await startRig()
    const lines: string[] = []
    const io = { out: (l: string) => lines.push(l), err: (l: string) => lines.push(l), ask: async () => '' }
    const base = ['--root', rig.m.collab.config.root, '--by', 'lilei']
    const code = await runCli(['artifact', 'put', '--project', 'proj', '--work-item', 'REQ-L009', '--type', 'design', '--link', 'https://docs.example.com/d', '--title', '设计稿', '--summary', '首页设计', ...base], io)
    expect(code).toBe(0)
    expect(JSON.parse(lines.join('\n')).manifest).toMatchObject({ link: { url: 'https://docs.example.com/d', title: '设计稿' }, summary: '首页设计' })
    lines.length = 0
    expect(await runCli(['artifact', 'put', '--project', 'proj', '--work-item', 'REQ-L009', '--type', 'design', ...base], io)).toBe(2)
    expect(await runCli(['artifact', 'put', '--project', 'proj', '--work-item', 'REQ-L009', '--type', 'design', '--link', 'https://a.com', '--file', '-', ...base], io)).toBe(2)
  })
})
