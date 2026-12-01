import { describe, expect, it } from 'vitest'
import { mergeCommand } from '../merge.ts'
import { bots, reviewJson, startRig } from '../../../tests/helpers.ts'

describe('端到端：开发 bot（本机）→ 审核员（托管）→ 问询 → 人下合并命令', () => {
  it('交接、审核、问询、回答、合并，全程身份来自令牌，审计连成一条线', async () => {
    const rig = await startRig({ withRepo: true })
    const { repo, sha } = rig.repo!
    const b = await bots(rig, [['dev-cc', 'dev', 'local', 'lilei'], ['review-ds', 'review', 'hosted', 'wangwu']])
    const dev = b['dev-cc']!
    const rev = b['review-ds']!

    // 1. 开发 bot：写 mr 产物，交给 role:review（规则表挑 review-ds）
    const mr = await dev.call('artifact_put', { project: 'demo', workItem: 'REQ-M001', type: 'mr', content: '# 改了 feature.txt', ref: { repo, mrId: 'mr-1', sourceSha: sha } })
    expect(mr.data.ref).toBe('REQ-M001/mr@v1')
    const ho = await dev.call('handoff_create', { workItem: 'REQ-M001', trigger: 'template', source: mr.data.ref })
    expect(ho.data).toMatchObject({ id: 'HO-REQ-M001-1', assignee: { kind: 'bot', id: 'review-ds', role: 'review' } })

    // 2. 调度器把交接变成审核员收件箱里的 handoff 消息（长轮询，等到为止）
    const inbox = await rev.call('inbox_pull', { waitSeconds: 5 })
    const handoffMsg = inbox.data.messages.find((m: { kind: string }) => m.kind === 'handoff')
    expect(handoffMsg).toMatchObject({ from: 'bot:dev-cc', refs: ['REQ-M001/mr@v1'], workItem: 'REQ-M001', hop: 1, untrusted: true })
    await rev.call('inbox_ack', { ids: [handoffMsg.id] })

    // 3. 审核员：按交接读 mr（被授权读草稿）、开始审核
    expect((await rev.call('artifact_get', { ref: 'REQ-M001/mr@v1' })).data.content).toBe('# 改了 feature.txt')
    expect((await rev.call('handoff_transition', { handoffId: ho.data.id, to: 'in_progress', reason: '开始审' })).isError).toBe(false)

    // 4. 审核员问开发 bot 一个问题（这是在处理那条 handoff 消息，所以带 causedBy → 第 2 跳）
    const q = await rev.call('ask', { to: 'dev-cc', body: 'feature.txt 的内容是故意没有换行的吗？', workItem: 'REQ-M001', refs: [mr.data.ref], causedBy: handoffMsg.id })
    expect(q.data).toMatchObject({ hop: 2, to: 'bot:dev-cc' })

    // 5. 开发 bot：inbox_pull 收到并 answer
    const devInbox = await dev.call('inbox_pull', { waitSeconds: 5 })
    const ask = devInbox.data.messages.find((m: { kind: string }) => m.kind === 'ask')
    expect(ask).toMatchObject({ id: q.data.id, from: 'bot:review-ds', hop: 2 })
    expect((await dev.call('answer', { replyTo: ask.id, body: '有换行，是 echo 写的，没有问题' })).isError).toBe(false)
    await dev.call('inbox_ack', { ids: [ask.id] })

    // 6. 审核员收到回答，写 review 产物、提交审核
    const back = await rev.call('inbox_pull', { waitSeconds: 5 })
    expect(back.data.messages.find((m: { kind: string }) => m.kind === 'answer')).toMatchObject({ from: 'bot:dev-cc', replyTo: q.data.id, hop: 2 })
    const review = await rev.call('artifact_put', { project: 'demo', workItem: 'REQ-M001', type: 'review', content: reviewJson({ sourceSha: sha }) })
    expect(review.data.ref).toBe('REQ-M001/review@v1')
    expect((await rev.call('handoff_transition', { handoffId: ho.data.id, to: 'needs_review', reason: '审完', artifactRefs: [review.data.ref] })).isError).toBe(false)

    // 7. 规则表：review = pass → 转负责人（lilei），等人下合并命令；调度器给这个人的收件箱发一条
    const next = await rev.call('handoff_create', { workItem: 'REQ-M001', trigger: 'template', source: review.data.ref })
    expect(next.data.assignee).toMatchObject({ kind: 'person', id: 'lilei' })
    await rig.m.dispatcher.scan({ actor: { kind: 'bot', id: 'mothership' } })
    expect((await rig.m.mailbox.personInbox('lilei')).some(e => e.kind === 'handoff' && e.refs.includes(review.data.ref))).toBe(true)

    // 8. bot 想自己合并：没有这个工具。人用协作层的合并命令（确定的代码，不经过模型）
    expect((await dev.call('merge', { workItem: 'REQ-M001', mr: 'mr-1' })).isError).toBe(true)
    const merged = await mergeCommand(rig.m.collab, { workItem: 'REQ-M001', mrRef: 'REQ-M001/mr@v1', by: 'lilei' }, { confirm: async ({ expected }) => expected })
    expect(merged).toMatchObject({ ok: true, outcome: 'merged' })
    expect(rig.repo!.git('log', '--merges', '--format=%an', 'main')).toBe('lilei')

    // 9. 审计：身份都来自令牌；两个 bot 的客户端名都记下了；合并是人做的
    const audit = await rig.m.audit.read()
    const by = (id: string) => audit.filter(e => (e.actor as { id: string }).id === id)
    expect(by('dev-cc').map(e => e.kind)).toEqual(expect.arrayContaining(['client.initialize', 'artifact.put', 'handoff.create', 'message.send', 'message.deliver', 'message.ack']))
    expect(by('dev-cc').find(e => e.kind === 'artifact.put')).toMatchObject({ client: { name: 'dev-cc-client' } })
    expect(by('review-ds').find(e => e.kind === 'artifact.put')).toMatchObject({ client: { name: 'review-ds-client' } })
    expect(audit.find(e => e.kind === 'merge.merged')).toMatchObject({ actor: { kind: 'person', id: 'lilei' } })
    expect(audit.filter(e => e.kind === 'message.send').map(e => `${e.from}→${e.to}:${e.msgKind}`)).toEqual([
      'bot:dev-cc→bot:review-ds:handoff',
      'bot:review-ds→bot:dev-cc:ask',
      'bot:dev-cc→bot:review-ds:answer',
      'bot:review-ds→person:lilei:handoff'
    ])
    expect(await rig.m.registry.get('dev-cc')).toMatchObject({ clientName: 'dev-cc-client', clientVersion: '1.2.3', protocolVersion: '2025-11-25' })
  })
})
