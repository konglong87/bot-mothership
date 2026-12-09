import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { api, connect, startRig } from './helpers.ts'

const sha = (t: string) => createHash('sha256').update(t).digest('hex')
const LINK = { url: 'https://docs.example.com/doc/1', title: '登录改版需求' }
const adm = (rig: Awaited<ReturnType<typeof startRig>>, token: string, method: 'GET' | 'POST', path: string, body?: unknown) => api(rig, method, `/admin/v1/${path}`, { token, ...(body !== undefined ? { body } : {}) })

/** 作者 wang-pm（主人 lilei）、收件人 zhang-dev（主人 zhao）、旁人 other（主人 qian）。 */
async function setup() {
  const rig = await startRig({ viewReasonOptional: false }) // 这里测「必须写理由」；免理由在 admin.spec 里测
  const author = await connect(rig, await rig.add('wang-pm', 'product', 'local', 'lilei'))
  const dev = await connect(rig, await rig.add('zhang-dev', 'frontend', 'local', 'zhao'))
  const other = await connect(rig, await rig.add('other-bot', 'backend', 'local', 'qian'))
  return { rig, author, dev, other }
}

describe('快照：artifact_put 的 snapshot', () => {
  it('记下 sha256、字节数、抓取时间；正文单独存；link 的 sha256 仍是链接的哈希', async () => {
    const { rig, author } = await setup()
    const md = '# 登录改版\n\n1. 支持扫码\n2. 字很多：' + '字'.repeat(10)
    const r = await author.call('artifact_put', { project: 'proj', workItem: 'REQ-S001', type: 'requirement', link: LINK, snapshot: { content: md, sourceTitle: '登录改版（在线文档）', capturedAt: '2026-11-30T08:00:00Z' }, summary: '摘要' })
    expect(r.isError).toBe(false)
    expect(r.data.manifest).toMatchObject({ sha256: sha(LINK.url), link: { url: LINK.url }, snapshot: { format: 'markdown', sha256: sha(md), bytes: Buffer.byteLength(md, 'utf8'), capturedAt: '2026-11-30T08:00:00.000Z', sourceTitle: '登录改版（在线文档）' } })
    expect(await rig.m.collab.store.snapshotContent(r.data.manifest)).toBe(md)
    expect((await rig.m.audit.read()).find(e => e.kind === 'artifact.put')).toMatchObject({ snapshotSha256: sha(md), snapshotBytes: Buffer.byteLength(md, 'utf8') })
    // 不给 capturedAt = 母舰收到的时间
    const r2 = await author.call('artifact_put', { project: 'proj', workItem: 'REQ-S001', type: 'design', link: LINK, snapshot: { content: 'x' } })
    expect(r2.data.manifest.snapshot.capturedAt).toBe(new Date(rig.clock.ms).toISOString())
  })

  it('单独上限 256 KB（刚好可以，超过拒绝并提示拆成几份）；普通内联仍是 64 KB；空快照、没有 link 的快照被拒', async () => {
    const { author } = await setup()
    const put = (over: Record<string, unknown>) => author.call('artifact_put', { project: 'proj', workItem: 'REQ-S002', type: 'requirement', link: LINK, ...over })
    expect((await put({ snapshot: { content: 'a'.repeat(256 * 1024) } })).isError).toBe(false)
    const big = await put({ snapshot: { content: 'a'.repeat(256 * 1024 + 1) } })
    expect(big).toMatchObject({ isError: true, data: { code: 'SNAPSHOT_TOO_LARGE' } })
    expect(big.data.message).toContain('请拆成几份（例如按章节）分别分享')
    expect((await put({ snapshot: { content: '字'.repeat(90_000) } })).data.code).toBe('SNAPSHOT_TOO_LARGE') // 按字节：每个汉字 3 字节
    expect((await put({ snapshot: { content: '   ' } })).data.code).toBe('EMPTY_CONTENT')
    expect((await put({ snapshot: { content: 'x', capturedAt: '昨天' } })).data.code).toBe('BAD_INPUT')
    expect((await author.call('artifact_put', { project: 'proj', workItem: 'REQ-S002', type: 'requirement', snapshot: { content: 'x' }, content: '# y' })).data.code).toBe('BAD_INPUT')
    // 普通内联不因快照放宽
    expect((await author.call('artifact_put', { project: 'proj', workItem: 'REQ-S003', type: 'requirement', content: 'a'.repeat(64 * 1024 + 1) })).data.code).toBe('CONTENT_TOO_LARGE')
  })
})

describe('快照：谁能读正文', () => {
  const put = (author: Awaited<ReturnType<typeof setup>>['author']) => author.call('artifact_put', { project: 'proj', workItem: 'REQ-S010', type: 'requirement', link: LINK, snapshot: { content: '# 机密正文' }, summary: '登录改版摘要' })
  const ref = 'REQ-S010/requirement@v1'

  it('作者自己能读；别人只看到标题、摘要、来源链接和快照大小，看不到正文（get 和 list 都是）', async () => {
    const { author, other } = await setup()
    await put(author)
    const mine = await author.call('artifact_get', { ref })
    expect(mine.data.snapshot).toMatchObject({ available: true, content: '# 机密正文', bytes: Buffer.byteLength('# 机密正文') })
    const theirs = await other.call('artifact_get', { ref })
    expect(theirs.isError).toBe(false)
    expect(theirs.data.manifest).toMatchObject({ summary: '登录改版摘要', link: { url: LINK.url, title: LINK.title } })
    expect(theirs.data.snapshot).toMatchObject({ available: false, bytes: expect.any(Number) })
    expect(JSON.stringify(theirs.data)).not.toContain('机密正文')
    const listed = await other.call('artifact_list', { workItem: 'REQ-S010' })
    expect(listed.data.artifacts[0]).toMatchObject({ ref, summary: '登录改版摘要', link: { url: LINK.url }, snapshot: { bytes: expect.any(Number) } })
    expect(JSON.stringify(listed.data)).not.toContain('机密正文')
  })

  it('已确认也一样：确认不会把快照正文公开给全队', async () => {
    const { rig, author, other } = await setup()
    await put(author)
    await rig.m.collab.store.confirm({ actor: { kind: 'person', id: 'lilei' } }, ref)
    expect((await other.call('artifact_get', { ref })).data.snapshot.available).toBe(false)
    expect((await author.call('artifact_get', { ref })).data.snapshot.available).toBe(true)
  })

  it('被作者发消息引用到的 bot 能读；没被引用的不行；别的 bot 发的引用不算（防转手泄露）', async () => {
    const { author, dev, other } = await setup()
    await put(author)
    expect((await dev.call('artifact_get', { ref })).data.snapshot.available).toBe(false)
    expect((await author.call('notify', { to: 'zhang-dev', body: '看一下这份文档', refs: [ref] })).isError).toBe(false)
    expect((await dev.call('artifact_get', { ref })).data.snapshot).toMatchObject({ available: true, content: '# 机密正文' })
    // dev 把引用转给 other：other 仍然读不到
    expect((await dev.call('notify', { to: 'other-bot', body: '转给你', refs: [ref] })).isError).toBe(false)
    expect((await other.call('artifact_get', { ref })).data.snapshot.available).toBe(false)
  })

  it('被交接（handoff）授权的 bot 能读', async () => {
    const { rig, author, dev } = await setup()
    await put(author)
    await rig.m.collab.store.confirm({ actor: { kind: 'person', id: 'lilei' } }, ref)
    expect((await dev.call('artifact_get', { ref })).data.snapshot.available).toBe(false)
    const h = await author.call('handoff_create', { workItem: 'REQ-S010', trigger: 'instant', to: { kind: 'bot', id: 'zhang-dev' }, artifactRefs: [ref] })
    expect(h.isError).toBe(false)
    expect((await dev.call('artifact_get', { ref })).data.snapshot.available).toBe(true)
  })

  it('作者的主人（人）能读，别的人和服务不能；母舰里的管理员走后台：要理由、记审计、不记正文', async () => {
    const { rig, author } = await setup()
    await put(author)
    const m = await rig.m.collab.store.findByRef(ref)
    const { readArtifact } = await import('../src/collab/collab.ts')
    const read = (actor: { kind: 'person' | 'service'; id: string }) => readArtifact(rig.m.collab, { actor }, 'REQ-S010', 'requirement', { version: 1 })
    expect((await read({ kind: 'person', id: 'lilei' })).snapshot).toMatchObject({ available: true, content: '# 机密正文' })
    expect((await read({ kind: 'person', id: 'someone' })).snapshot?.available).toBe(false)
    expect((await read({ kind: 'service', id: 'review-gate' })).snapshot?.available).toBe(false)

    const admin = (await rig.m.adminTokens.create('boss')).token
    const detail = await adm(rig, admin, 'GET', 'artifacts/REQ-S010/requirement/1')
    expect(detail.body.artifact.snapshot).toEqual(m.snapshot)
    expect(JSON.stringify(detail.body)).not.toContain('机密正文')
    expect((await adm(rig, admin, 'POST', 'artifacts/REQ-S010/requirement/1/content', {})).status).toBe(400)
    const c = await adm(rig, admin, 'POST', 'artifacts/REQ-S010/requirement/1/content', { reason: '核对快照' })
    expect(c.body).toMatchObject({ link: { url: LINK.url }, snapshot: { content: '# 机密正文', bytes: m.snapshot!.bytes } })
    const viewed = (await rig.m.audit.read()).find(e => e.kind === 'admin.artifact.viewed')
    expect(viewed).toMatchObject({ ref, reason: '核对快照', snapshot: true })
    expect(JSON.stringify(viewed)).not.toContain('机密正文')
  })
})

describe('artifact_share：一步写快照产物 + 通知一组 bot / 角色', () => {
  it('给多个收件人（bot id、role:）各发一条只带产物引用的通知；收件人用 artifact_get 读快照；旁人读不到', async () => {
    const { author, dev, other } = await setup()
    const r = await author.call('artifact_share', { to: ['zhang-dev', 'role:backend'], link: LINK, snapshot: { content: '# 需求\n正文' }, summary: '登录改版', note: '请看第 2 节' })
    expect(r.isError).toBe(false)
    expect(r.data.ref).toMatch(/^DOC-[0-9a-f]{8}\/doc@v1$/)
    expect(r.data.manifest).toMatchObject({ status: 'draft', author: { kind: 'bot', id: 'wang-pm' }, snapshot: { bytes: expect.any(Number) } })
    expect(r.data.failed).toEqual([])
    expect(r.data.sent.map((s: { to: string }) => s.to).sort()).toEqual(['bot:other-bot', 'bot:zhang-dev'])

    const inbox = await dev.call('inbox_pull', {})
    const msg = inbox.data.messages[0]
    expect(msg).toMatchObject({ kind: 'notify', refs: [r.data.ref], workItem: r.data.manifest.workItem })
    expect(msg.body).toContain('请看第 2 节')
    expect(msg.body).toContain('Markdown 内容副本')
    expect(msg.body).not.toContain('正文') // 消息里只有引用，没有快照内容
    const got = await dev.call('artifact_get', { ref: msg.refs[0] })
    expect(got.data.snapshot).toMatchObject({ available: true, content: '# 需求\n正文' })
    expect((await other.call('artifact_get', { ref: msg.refs[0] })).data.snapshot.available).toBe(true) // role:backend 解析到了 other-bot
  })

  it('没有内容副本只有链接时，消息里明说「没有内容副本」；超限整体拒绝（不会写产物也不会发消息）；有的收件人发不出去单独列在 failed', async () => {
    const { rig, author, dev } = await setup()
    const linkOnly = await author.call('artifact_share', { to: ['zhang-dev'], link: LINK, workItem: 'REQ-S020', project: 'proj', type: 'requirement' })
    expect(linkOnly.data.ref).toBe('REQ-S020/requirement@v1')
    expect(linkOnly.data.manifest.snapshot).toBeUndefined()
    expect((await dev.call('inbox_pull', {})).data.messages[0].body).toContain('没有内容副本')

    const big = await author.call('artifact_share', { to: ['zhang-dev'], link: LINK, snapshot: { content: 'a'.repeat(256 * 1024 + 1) } })
    expect(big).toMatchObject({ isError: true, data: { code: 'SNAPSHOT_TOO_LARGE' } })
    expect((await rig.m.collab.store.list({})).filter(m => m.workItem.startsWith('DOC-'))).toHaveLength(0)

    const mixed = await author.call('artifact_share', { to: ['zhang-dev', 'no-such-bot'], link: LINK, snapshot: { content: 'x' } })
    expect(mixed.isError).toBe(false)
    expect(mixed.data.sent).toHaveLength(1)
    expect(mixed.data.failed).toEqual([expect.objectContaining({ to: 'no-such-bot', code: 'UNKNOWN_RECIPIENT' })])
  })

  it('external 的 bot 没有这个工具（和 notify 一样）', async () => {
    const rig = await startRig()
    const ext = await connect(rig, await rig.add('ext-cc', 'frontend', 'external'))
    expect((await ext.client.listTools()).tools.map(t => t.name)).not.toContain('artifact_share')
  })
})

describe('给 bot 的说明（工具描述）', () => {
  it('分享文档：读得到内容才给内容副本、读不到不要假装；只有链接又打不开时请对方附内容副本；inbox_pull 说明 refs 怎么读', async () => {
    const { author } = await setup()
    const tools = Object.fromEntries((await author.client.listTools()).tools.map(t => [t.name, t.description ?? '']))
    expect(tools.artifact_share).toContain('不要假装读过')
    expect(tools.artifact_share).toContain('Markdown / PDF')
    expect(tools.artifact_share).toContain('256 KB')
    expect(tools.artifact_put).toContain('读不到就不要给内容副本')
    expect(tools.artifact_get).toContain('请对方附一份 Markdown 内容副本')
    expect(tools.inbox_pull).toContain('artifact_get')
    expect(tools.inbox_pull).toContain('请读取收件箱里的消息')
    expect(tools.inbox_ack).toContain('确认已读')
  })
})
