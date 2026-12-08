import { describe, expect, it } from 'vitest'
import { AUTO_CLOSE_PREFIX, deriveWorkItem, buildTimeline, readContentFacts } from '../../src/collab/work-items.ts'
import type { DeriveInput, WorkItemBot, WorkItemMessage } from '../../src/collab/work-items.ts'
import type { ArtifactType, Handoff, HandoffState, Manifest, Role } from '../../src/collab/types.ts'
import type { AuditEntry } from '../../src/collab/audit.ts'

/** 派生是纯函数：这里直接捏输入，不碰磁盘和数据库。时间以「分钟」为单位，NOW = 第 60 分钟。 */
const T0 = Date.parse('2026-12-01T00:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NOW = new Date(at(60))

const WI = 'REQ-1'
let seq = 0
const mf = (type: ArtifactType, version: number, over: Partial<Manifest> = {}): Manifest => ({
  id: `${WI}/${type}`,
  project: 'proj',
  workItem: WI,
  type,
  version,
  round: 1,
  status: 'draft',
  format: 'md',
  author: { kind: 'bot', id: 'wang-req' },
  createdAt: at(version + ++seq),
  sha256: 'a'.repeat(64),
  ...over
})
const confirmed = (type: ArtifactType, version: number, over: Partial<Manifest> = {}) => mf(type, version, { status: 'confirmed', confirmedBy: 'alice', confirmedAt: at(30), ...over })

const ho = (n: number, role: Role | undefined, state: HandoffState, over: Partial<Handoff> & { reason?: string; by?: 'bot' | 'person' } = {}): Handoff => {
  const { reason, by, ...rest } = over
  const who = { kind: by ?? 'bot', id: by === 'person' ? 'alice' : 'router' } as const
  return {
    id: `HO-${WI}-${n}`,
    project: 'proj',
    workItem: WI,
    trigger: 'template',
    createdAt: at(10 + n),
    createdBy: { kind: 'person', id: 'alice' },
    assignee: { kind: 'bot', id: 'li-dev', ...(role ? { role } : {}) },
    round: 1,
    artifactRefs: [`${WI}/design@v1`],
    state,
    history: [
      { from: null, to: 'new', by: { kind: 'person', id: 'alice' }, reason: '规则表触发', at: at(10 + n), artifactRefs: [] },
      { from: 'new', to: state, by: who, reason: reason ?? '路由', at: at(11 + n), artifactRefs: [] }
    ],
    routing: [],
    updatedAt: at(11 + n),
    ...rest
  }
}

const bot = (id: string, over: Partial<WorkItemBot> = {}): WorkItemBot => ({ id, owner: 'lilei', ownerName: '李雷', role: 'backend', online: true, lastSeenAt: at(59), paused: null, ...over })
const msg = (over: Partial<WorkItemMessage> = {}): WorkItemMessage => ({ id: `M-${++seq}`, sender: 'bot:wang-req', recipient: 'bot:li-dev', kind: 'notify', status: 'acked', attempts: 1, createdAt: at(20), answeredAt: null, deadAt: null, ...over })

const derive = (over: Partial<DeriveInput> = {}) =>
  deriveWorkItem({ now: NOW, project: 'proj', workItem: WI, manifests: [], handoffs: [], messages: [], bots: { 'li-dev': bot('li-dev'), 'review-bot': bot('review-bot', { role: 'review' }) }, ...over })

describe('阶段判定（方案 3.2）', () => {
  it.each<[string, Partial<DeriveInput>, string]>([
    ['只有 requirement', { manifests: [mf('requirement', 1)] }, 'requirement'],
    ['有 design 文件', { manifests: [confirmed('requirement', 1), mf('design', 1)] }, 'design'],
    ['有 plan 文件', { manifests: [confirmed('requirement', 1), mf('plan', 1)] }, 'dev'],
    ['有 mr 文件', { manifests: [confirmed('requirement', 1), confirmed('design', 1), mf('mr', 1)] }, 'dev'],
    ['有 review 文件', { manifests: [confirmed('design', 1), mf('mr', 1), mf('review', 1)] }, 'review'],
    ['进行中的交接担任 design 环节', { manifests: [confirmed('requirement', 1)], handoffs: [ho(1, 'design', 'routed')] }, 'design'],
    ['进行中的交接担任 dev 环节', { manifests: [confirmed('requirement', 1), confirmed('design', 1)], handoffs: [ho(1, 'dev', 'in_progress')] }, 'dev'],
    ['交接 needs_review → 测试审核', { manifests: [confirmed('design', 1)], handoffs: [ho(1, 'dev', 'needs_review')] }, 'review'],
    ['交接 in_review → 测试审核', { manifests: [confirmed('design', 1)], handoffs: [ho(1, 'dev', 'in_review')] }, 'review'],
    ['进行中的交接担任 review 环节', { manifests: [mf('mr', 1)], handoffs: [ho(1, 'review', 'routed')] }, 'review'],
    ['审核退回后新开的 dev 交接，卡片回到开发列（以最新进行中的交接为准）', { manifests: [confirmed('design', 1), mf('mr', 1), mf('review', 1)], handoffs: [ho(1, 'dev', 'in_progress', { round: 2 })] }, 'dev'],
    ['merged 的 merge 文件 → 完成', { manifests: [mf('mr', 1), mf('review', 1), mf('merge', 1)], mergeOutcomes: { [`${WI}/merge@v1`]: 'merged' } }, 'done'],
    ['rejected 的 merge 不算完成', { manifests: [mf('mr', 1), mf('review', 1), mf('merge', 1)], mergeOutcomes: { [`${WI}/merge@v1`]: 'rejected' } }, 'review'],
    ['失败的交接留在原阶段列', { manifests: [confirmed('requirement', 1), confirmed('design', 1)], handoffs: [ho(1, 'dev', 'failed')] }, 'dev'],
    ['已取消的交接留在原阶段列', { manifests: [confirmed('requirement', 1)], handoffs: [ho(1, 'design', 'cancelled')] }, 'design']
  ])('%s', (_name, over, stage) => {
    expect(derive(over).stage).toBe(stage)
  })

  it('assignee.role 经 stepOf 换成环节（自定义角色）', () => {
    const card = derive({ manifests: [confirmed('requirement', 1)], handoffs: [ho(1, 'backend' as Role, 'routed')], stepOf: role => (role === 'backend' ? 'dev' : null) })
    expect(card.stage).toBe('dev')
    expect(card.participants).toEqual([{ id: 'wang-req', kind: 'bot', roles: ['requirement'] }, { id: 'li-dev', kind: 'bot', roles: ['dev'] }])
  })
})

describe('状态和卡点（方案 3.3 表，一行一个用例）', () => {
  it('1 承办 bot 被紧急停止', () => {
    const c = derive({ manifests: [confirmed('design', 1)], handoffs: [ho(1, 'dev', 'in_progress')], bots: { 'li-dev': bot('li-dev', { paused: { scope: 'bot', reason: '排查线上问题', by: 'lilei', at: at(50) } }) } })
    expect(c.status).toMatchObject({ kind: 'stuck', label: '被紧急停止：排查线上问题', since: at(50), action: null })
    expect(c.status.reason).toContain('li-dev')
  })

  it('2 这个工作项上有未重置的熔断', () => {
    const c = derive({ manifests: [confirmed('design', 1)], handoffs: [ho(1, 'dev', 'in_progress')], breakers: [{ openedAt: at(40) }] })
    expect(c.status).toMatchObject({ kind: 'stuck', label: 'bot 间往来被熔断', since: at(40) })
  })

  it.each([
    ['requirement', '需求'],
    ['design', '设计'],
    ['plan', '方案']
  ] as const)('3 最新的 %s 是 draft → 等人确认，带确认按钮', (type, label) => {
    const draft = mf(type, 2)
    const c = derive({ manifests: [confirmed(type, 1), draft] })
    expect(c.status).toMatchObject({ kind: 'waiting_human', label: `${label} v2 待确认`, since: draft.createdAt, action: { type: 'confirm', ref: `${WI}/${type}@v2` } })
    expect(c.artifacts[type]).toBe(`${WI}/${type}@v2(待确认)`)
  })

  it('3 最新版本已确认就不再等人（旧草稿不算）', () => {
    const c = derive({ manifests: [mf('design', 1, { status: 'superseded' }), confirmed('design', 2)] })
    expect(c.status.waitingFor).not.toBe('confirm')
  })

  it('4 最新 review 通过且还没有合并 → 等人下合并命令（没有按钮）', () => {
    const review = mf('review', 1, { createdAt: at(46) })
    const c = derive({ manifests: [mf('mr', 1, { createdAt: at(40) }), review], reviewVerdicts: { [`${WI}/review@v1`]: 'pass' } })
    expect(c.status).toMatchObject({ kind: 'waiting_human', label: '审核已通过，等人下合并命令', since: review.createdAt, action: null })
  })

  it('4 review 通过之后又出了新的 mr → 不再显示等合并', () => {
    const c = derive({ manifests: [mf('mr', 1, { createdAt: at(1) }), mf('review', 1, { createdAt: at(2) }), mf('mr', 2, { createdAt: at(3) })], reviewVerdicts: { [`${WI}/review@v1`]: 'pass' } })
    expect(c.status.waitingFor).not.toBe('merge')
  })

  it('4 review 要求修改 / 转人工不算等合并', () => {
    for (const verdict of ['changes', 'human'] as const) {
      expect(derive({ manifests: [mf('mr', 1), mf('review', 1)], reviewVerdicts: { [`${WI}/review@v1`]: verdict } }).status.waitingFor).not.toBe('merge')
    }
  })

  it('5 有发给这个工作项的 ask 还没被回答 → 等澄清，写明已等几分钟', () => {
    const c = derive({ manifests: [confirmed('requirement', 1)], messages: [msg({ kind: 'ask', sender: 'bot:li-dev', recipient: 'bot:wang-req', status: 'acked', createdAt: at(45) })] })
    expect(c.status).toMatchObject({ kind: 'clarifying', label: 'li-dev 问了 wang-req，已等 15 分钟', since: at(45) })
  })

  it('5 ask 已回答 / 已到期 / 被撤回就不算', () => {
    for (const over of [{ answeredAt: at(50) }, { status: 'expired' }, { status: 'withdrawn' }]) {
      const c = derive({ manifests: [confirmed('requirement', 1)], messages: [msg({ kind: 'ask', createdAt: at(45), ...over })] })
      expect(c.status.kind).not.toBe('clarifying')
    }
  })

  it('6 进行中的交接 blocked → 卡住，理由取历史最后一条', () => {
    const c = derive({ manifests: [confirmed('design', 1)], handoffs: [ho(1, 'dev', 'blocked', { reason: '缺少测试环境的账号，等主人提供', by: 'bot' })] })
    expect(c.status).toMatchObject({ kind: 'stuck', reason: '缺少测试环境的账号，等主人提供', since: at(12) })
  })

  it('7 这个工作项上有死信消息 → 卡住，提示去死信页重投', () => {
    const c = derive({ manifests: [confirmed('design', 1)], handoffs: [ho(1, 'dev', 'in_progress')], messages: [msg({ kind: 'handoff', status: 'dead', deadAt: at(55) })] })
    expect(c.status).toMatchObject({ kind: 'stuck', label: '消息投递失败', since: at(55) })
    expect(c.status.reason).toContain('死信页')
  })

  it('8 交接 routed，消息超过 5 分钟没被领取 → 卡住；不到 5 分钟还不算', () => {
    const base = { manifests: [confirmed('design', 1)], handoffs: [ho(1, 'dev', 'routed')] }
    const old = derive({ ...base, messages: [msg({ kind: 'handoff', status: 'pending', handoffId: `HO-${WI}-1`, createdAt: at(50) })] })
    expect(old.status).toMatchObject({ kind: 'stuck', label: 'li-dev 没有领取交接消息' })
    expect(old.status.reason).toContain('10 分钟')
    const fresh = derive({ ...base, messages: [msg({ kind: 'handoff', status: 'pending', handoffId: `HO-${WI}-1`, createdAt: at(56) })] })
    expect(fresh.status.kind).toBe('active')
    const claimed = derive({ ...base, messages: [msg({ kind: 'handoff', status: 'claimed', handoffId: `HO-${WI}-1`, createdAt: at(50) })] })
    expect(claimed.status.kind).toBe('active')
  })

  it('8 承办 bot 离线超过 10 分钟 → 卡住（用 lastSeenAt 自己算，不用 120 秒窗口）', () => {
    const base = { manifests: [confirmed('design', 1)], handoffs: [ho(1, 'dev', 'in_progress')] }
    const gone = derive({ ...base, bots: { 'li-dev': bot('li-dev', { online: false, lastSeenAt: at(40) }) } })
    expect(gone.status).toMatchObject({ kind: 'stuck', label: 'li-dev 离线', since: at(40) })
    // 离线 5 分钟：已经不在 120 秒窗口里，但还没到 10 分钟
    expect(derive({ ...base, bots: { 'li-dev': bot('li-dev', { online: false, lastSeenAt: at(55) }) } }).status.kind).toBe('active')
    // 没连过母舰
    expect(derive({ ...base, bots: { 'li-dev': bot('li-dev', { online: false, lastSeenAt: null }) } }).status.kind).toBe('stuck')
    // 在线（持有租约）不算离线，哪怕 lastSeenAt 很旧
    expect(derive({ ...base, bots: { 'li-dev': bot('li-dev', { online: true, lastSeenAt: at(0) }) } }).status.kind).toBe('active')
  })

  it('8 等审核的交接不看承办 bot 在不在线（接活的是审核 bot）', () => {
    const c = derive({ manifests: [mf('mr', 1)], handoffs: [ho(1, 'dev', 'needs_review')], bots: { 'li-dev': bot('li-dev', { online: false, lastSeenAt: at(0) }) } })
    expect(c.status.kind).toBe('active')
  })

  it('9 有进行中的交接 → 进行中：承办人 + 交接状态', () => {
    const c = derive({ manifests: [confirmed('design', 1)], handoffs: [ho(1, 'dev', 'in_progress')] })
    expect(c.status).toMatchObject({ kind: 'active', label: 'li-dev · 进行中', since: at(12), action: null })
    expect(c.assignee).toEqual({ kind: 'bot', id: 'li-dev', role: 'backend', ownerName: '李雷', online: true })
    expect(c.handoff).toEqual({ id: `HO-${WI}-1`, state: 'in_progress' })
  })

  it('9 承办人是人时 ownerName 是人的显示名、online 是 null', () => {
    const c = derive({ manifests: [mf('mr', 1)], handoffs: [ho(1, 'review', 'routed', { assignee: { kind: 'person', id: 'alice', role: 'review' } })], personName: id => (id === 'alice' ? '爱丽丝' : id) })
    expect(c.assignee).toEqual({ kind: 'person', id: 'alice', role: 'review', ownerName: '爱丽丝', online: null })
  })

  it('10 有 merged 的 merge 文件 → 完成，finishedAt 是合并时间', () => {
    const merge = mf('merge', 1, { createdAt: at(58) })
    const c = derive({ manifests: [mf('mr', 1), mf('review', 1), merge], reviewVerdicts: { [`${WI}/review@v1`]: 'pass' }, mergeOutcomes: { [`${WI}/merge@v1`]: 'merged' }, handoffs: [ho(1, 'review', 'done')] })
    expect(c.status).toMatchObject({ kind: 'done', label: '已合并', since: at(58) })
    expect(c.finishedAt).toBe(at(58))
    expect(c.stage).toBe('done')
  })

  it('11 最新交接 cancelled 且没有后续交接 → 已取消，留在原列', () => {
    const c = derive({ manifests: [confirmed('requirement', 1), confirmed('design', 1)], handoffs: [ho(1, 'dev', 'cancelled', { reason: '需求砍掉了' })] })
    expect(c.status).toMatchObject({ kind: 'cancelled', reason: '需求砍掉了' })
    expect(c.stage).toBe('dev')
  })

  it('11 取消之后又有新交接就不再是已取消', () => {
    const c = derive({ manifests: [confirmed('design', 1)], handoffs: [ho(1, 'dev', 'cancelled'), ho(2, 'dev', 'in_progress')] })
    expect(c.status.kind).toBe('active')
    expect(c.handoff?.id).toBe(`HO-${WI}-2`)
  })

  it('12 最新交接 failed 且没有后续交接 → 失败，留在原列', () => {
    const c = derive({ manifests: [confirmed('requirement', 1), confirmed('design', 1)], handoffs: [ho(1, 'dev', 'failed', { reason: '构建一直失败' })] })
    expect(c.status).toMatchObject({ kind: 'failed', reason: '构建一直失败' })
    expect(c.stage).toBe('dev')
  })

  it('12 失败之后改派出新交接 → 看新交接', () => {
    const c = derive({ manifests: [confirmed('design', 1)], handoffs: [ho(1, 'dev', 'failed'), ho(2, 'dev', 'routed')] })
    expect(c.status.kind).toBe('active')
  })

  it('没有任何一行命中（只有 mr、没有交接）→ 等人开下一棒', () => {
    expect(derive({ manifests: [confirmed('design', 1), mf('mr', 1)] }).status).toMatchObject({ kind: 'waiting_human', label: '等人开下一棒' })
  })

  it('reason 最多 200 字', () => {
    const c = derive({ manifests: [confirmed('design', 1)], handoffs: [ho(1, 'dev', 'blocked', { reason: '长'.repeat(300) })] })
    expect([...c.status.reason].length).toBeLessThanOrEqual(200)
  })
})

describe('多条同时命中：按优先级，第一个算', () => {
  const paused = { 'li-dev': bot('li-dev', { paused: { scope: 'global', reason: '演练', by: 'lilei', at: at(50) } }) }
  const gone = { 'li-dev': bot('li-dev', { online: false, lastSeenAt: at(0) }) }
  const dead = msg({ kind: 'handoff', status: 'dead', deadAt: at(55) })
  const ask = msg({ kind: 'ask', status: 'pending', createdAt: at(40) })
  const draftDesign = mf('design', 2)
  const merged = { merge: mf('merge', 1), outcomes: { [`${WI}/merge@v1`]: 'merged' as const } }

  it('1 紧急停止 压过 熔断、待确认、阻塞、死信、离线', () => {
    const c = derive({ manifests: [draftDesign], handoffs: [ho(1, 'dev', 'blocked')], messages: [dead, ask], breakers: [{ openedAt: at(40) }], bots: paused })
    expect(c.status.label).toContain('被紧急停止')
  })
  it('2 熔断 压过 待确认', () => {
    expect(derive({ manifests: [draftDesign], handoffs: [ho(1, 'dev', 'in_progress')], breakers: [{ openedAt: at(40) }] }).status.label).toBe('bot 间往来被熔断')
  })
  it('3 待确认 压过 审核通过、澄清、阻塞、死信', () => {
    const c = derive({ manifests: [draftDesign, mf('mr', 1), mf('review', 1)], reviewVerdicts: { [`${WI}/review@v1`]: 'pass' }, handoffs: [ho(1, 'dev', 'blocked')], messages: [dead, ask] })
    expect(c.status.kind).toBe('waiting_human')
    expect(c.status.action?.ref).toBe(`${WI}/design@v2`)
  })
  it('3 多份草稿同时在等：取最近提交的那份', () => {
    const c = derive({ manifests: [mf('requirement', 1, { createdAt: at(5) }), mf('plan', 1, { createdAt: at(20) })] })
    expect(c.status.action?.ref).toBe(`${WI}/plan@v1`)
  })
  it('4 等合并 压过 澄清、阻塞', () => {
    const c = derive({ manifests: [mf('mr', 1), mf('review', 1)], reviewVerdicts: { [`${WI}/review@v1`]: 'pass' }, handoffs: [ho(1, 'dev', 'blocked')], messages: [ask] })
    expect(c.status.label).toBe('审核已通过，等人下合并命令')
  })
  it('5 澄清 压过 阻塞、死信、离线', () => {
    expect(derive({ manifests: [confirmed('design', 1)], handoffs: [ho(1, 'dev', 'blocked')], messages: [ask, dead] }).status.kind).toBe('clarifying')
  })
  it('6 阻塞 压过 死信、离线', () => {
    expect(derive({ manifests: [confirmed('design', 1)], handoffs: [ho(1, 'dev', 'blocked', { reason: '等账号' })], messages: [dead], bots: gone }).status.reason).toBe('等账号')
  })
  it('7 死信 压过 离线', () => {
    expect(derive({ manifests: [confirmed('design', 1)], handoffs: [ho(1, 'dev', 'in_progress')], messages: [dead], bots: gone }).status.label).toBe('消息投递失败')
  })
  it('8 离线 压过 进行中', () => {
    expect(derive({ manifests: [confirmed('design', 1)], handoffs: [ho(1, 'dev', 'in_progress')], bots: gone }).status.kind).toBe('stuck')
  })
  it('9 还有进行中的交接时，即使已合并也显示进行中', () => {
    expect(derive({ manifests: [merged.merge], mergeOutcomes: merged.outcomes, handoffs: [ho(1, 'review', 'in_review')] }).status.kind).toBe('active')
  })
  it('10 已合并 压过 已取消、失败', () => {
    expect(derive({ manifests: [merged.merge], mergeOutcomes: merged.outcomes, handoffs: [ho(1, 'dev', 'cancelled')] }).status.kind).toBe('done')
    expect(derive({ manifests: [merged.merge], mergeOutcomes: merged.outcomes, handoffs: [ho(1, 'dev', 'failed')] }).status.kind).toBe('done')
  })
  it('已合并之后又来一份新的需求草稿 → 先显示待确认（优先级 3 在 10 之前）', () => {
    expect(derive({ manifests: [merged.merge, mf('requirement', 2)], mergeOutcomes: merged.outcomes }).status.kind).toBe('waiting_human')
  })
  it('暂停只看承办（进行中）的交接：已完成的旧交接的 bot 被停了不影响', () => {
    expect(derive({ manifests: [confirmed('design', 1)], handoffs: [ho(1, 'dev', 'done')], bots: paused }).status.kind).not.toBe('stuck')
  })
})

describe('卡片字段', () => {
  it('title 取最新 requirement 摘要的第一行（≤80 字），没有就是编号', () => {
    expect(derive({ manifests: [mf('requirement', 1, { summary: '旧标题' }), mf('requirement', 2, { summary: '导出功能需求\n后面是细节' })] }).title).toBe('导出功能需求')
    expect(derive({ manifests: [mf('design', 1)] }).title).toBe(WI)
    expect(derive({ manifests: [mf('requirement', 1, { summary: '长'.repeat(200) })] }).title.length).toBe(80)
  })

  it('artifacts 八类各取最新版本并标状态（deploy、test 没有就是 null）；doc 不上卡', () => {
    const c = derive({ manifests: [confirmed('requirement', 2), mf('design', 1, { status: 'superseded' }), mf('plan', 1), mf('mr', 1), mf('review', 1), mf('merge', 1), mf('doc', 1)] })
    expect(c.artifacts).toEqual({ requirement: `${WI}/requirement@v2(已确认)`, design: `${WI}/design@v1(已取代)`, plan: `${WI}/plan@v1(待确认)`, mr: `${WI}/mr@v1(机器产物)`, review: `${WI}/review@v1(机器产物)`, merge: `${WI}/merge@v1(机器产物)`, deploy: null, test: null })
  })

  it('manual：交接里有人推进过（不含创建那一条）；创建交接的是人不算', () => {
    expect(derive({ manifests: [confirmed('design', 1)], handoffs: [ho(1, 'dev', 'in_progress')] }).manual).toBe(false)
    expect(derive({ manifests: [confirmed('design', 1)], handoffs: [ho(1, 'dev', 'in_progress', { by: 'person' })] }).manual).toBe(true)
  })

  it('manual：确认时自动结案（人的身份、理由以「自动结案：」开头）不算人工处理；同一个交接上另有人手动推进还是算', () => {
    const closed = (n: number): Handoff => {
      const h = ho(n, 'design', 'done')
      const by = { kind: 'person', id: 'alice' } as const
      h.history.push(
        { from: 'needs_review', to: 'in_review', by, reason: `${AUTO_CLOSE_PREFIX}${WI}/design@v1 已由 alice 确认`, at: at(20), artifactRefs: [] },
        { from: 'in_review', to: 'done', by, reason: `${AUTO_CLOSE_PREFIX}${WI}/design@v1 已由 alice 确认`, at: at(21), artifactRefs: [] }
      )
      return h
    }
    expect(derive({ manifests: [confirmed('design', 1)], handoffs: [closed(1)] }).manual).toBe(false)
    const mixed = closed(1)
    mixed.history.push({ from: 'done', to: 'done', by: { kind: 'person', id: 'alice' }, reason: '人手动改的', at: at(22), artifactRefs: [] })
    expect(derive({ manifests: [confirmed('design', 1)], handoffs: [mixed] }).manual).toBe(true)
  })

  it('startedAt / updatedAt / round', () => {
    const c = derive({ manifests: [mf('requirement', 1, { createdAt: at(3) }), confirmed('requirement', 1, { createdAt: at(3), confirmedAt: at(25) })], handoffs: [ho(1, 'design', 'routed', { round: 2, createdAt: at(26), updatedAt: at(27) })] })
    expect(c.startedAt).toBe(at(3))
    expect(c.updatedAt).toBe(at(27))
    expect(c.round).toBe(2)
    expect(c.finishedAt).toBeNull()
  })

  it('participants：写过文件的 bot 和承办过交接的 bot，各带担任过的环节', () => {
    const c = derive({ manifests: [mf('requirement', 1), mf('design', 1, { author: { kind: 'bot', id: 'zhang-design' } }), mf('doc', 1, { author: { kind: 'person', id: 'alice' } })], handoffs: [ho(1, 'dev', 'in_progress')] })
    expect(c.participants).toEqual([
      { id: 'wang-req', kind: 'bot', roles: ['requirement'] },
      { id: 'zhang-design', kind: 'bot', roles: ['design'] },
      { id: 'li-dev', kind: 'bot', roles: ['dev'] }
    ])
  })

  it('没有交接时 assignee / handoff 是 null；承办 bot 查不到信息也不报错', () => {
    const c = derive({ manifests: [mf('requirement', 1)] })
    expect(c.assignee).toBeNull()
    expect(c.handoff).toBeNull()
    const unknown = derive({ manifests: [confirmed('design', 1)], handoffs: [ho(1, 'dev', 'in_progress')], bots: {} })
    expect(unknown.assignee).toMatchObject({ id: 'li-dev', ownerName: null, online: null })
    expect(unknown.status.kind).toBe('active')
  })

  it('bots 也可以传 Map', () => {
    const c = derive({ manifests: [confirmed('design', 1)], handoffs: [ho(1, 'dev', 'in_progress')], bots: new Map([['li-dev', bot('li-dev', { ownerName: '韩梅梅' })]]) })
    expect(c.assignee?.ownerName).toBe('韩梅梅')
  })
})

describe('buildTimeline（只有元数据，不含正文）', () => {
  const entry = (kind: string, data: Record<string, unknown>, atMin: number, actor: AuditEntry['actor'] = { kind: 'person', id: 'alice' }): AuditEntry => ({ at: at(atMin), kind, actor, ...data })

  it('只取这个工作项的审计 + 消息，从旧到新', () => {
    const audit: AuditEntry[] = [
      entry('artifact.confirm', { ref: `${WI}/requirement@v1` }, 10),
      entry('artifact.put', { ref: `${WI}/requirement@v1`, sha256: 'x' }, 5, { kind: 'bot', id: 'wang-req' }),
      entry('artifact.put', { ref: 'REQ-2/requirement@v1' }, 6, { kind: 'bot', id: 'wang-req' }), // 别的工作项
      entry('route.decision', { decision: { workItem: WI, reason: '需求已确认，交给设计（派给 figma-bot）', source: `${WI}/requirement@v1` } }, 11),
      entry('route.decision', { decision: { workItem: 'REQ-2', reason: '别的' } }, 11),
      entry('handoff.create', { handoffId: `HO-${WI}-1`, assignee: { kind: 'bot', id: 'figma-bot' }, round: 1 }, 12),
      entry('handoff.transition', { handoffId: `HO-${WI}-1`, from: 'new', to: 'routed', reason: '路由', artifactRefs: [] }, 12),
      entry('handoff.transition', { handoffId: 'HO-REQ-2-1', from: 'new', to: 'routed', reason: '别的' }, 12),
      entry('breaker.open', { workItem: WI, pairKey: 'a|b', messages: 20 }, 40),
      entry('breaker.open', { workItem: 'REQ-2', pairKey: 'a|b', messages: 20 }, 41),
      entry('route.auto', { workItem: WI, ref: `${WI}/requirement@v1`, handoffId: `HO-${WI}-1` }, 12),
      entry('route.auto.failed', { workItem: WI, ref: `${WI}/design@v1`, reason: '没有规则' }, 13),
      entry('message.send', { workItem: WI }, 14) // 不在清单里的类型
    ]
    const t = buildTimeline({ workItem: WI, handoffIds: new Set([`HO-${WI}-1`]), audit, messages: [msg({ id: 'M-9', kind: 'handoff', sender: 'system', recipient: 'bot:figma-bot', createdAt: at(12) })] })
    expect(t.map(e => `${e.kind}|${e.ref ?? ''}`)).toEqual([
      `artifact.put|${WI}/requirement@v1`,
      `artifact.confirm|${WI}/requirement@v1`,
      `route.decision|${WI}/requirement@v1`,
      `handoff.create|HO-${WI}-1`,
      `handoff.transition|HO-${WI}-1`,
      `route.auto|HO-${WI}-1`,
      'message|M-9',
      `route.auto.failed|${WI}/design@v1`,
      'breaker.open|'
    ])
    expect(t[0]).toMatchObject({ kind: 'artifact.put', actor: { kind: 'bot', id: 'wang-req' }, summary: '提交了需求 v1' })
    expect(t[1]).toMatchObject({ kind: 'artifact.confirm', summary: '确认了需求 v1' })
    expect(t.find(e => e.kind === 'handoff.create')?.summary).toBe('创建交接，派给 bot:figma-bot（第 1 轮）')
    expect(t.find(e => e.kind === 'handoff.transition')?.summary).toBe('new → routed：路由')
    expect(t.find(e => e.kind === 'route.auto.failed')?.summary).toBe('自动开交接：失败（没有规则）')
    expect(t.find(e => e.kind === 'message')).toMatchObject({ actor: { kind: 'system', id: 'system' }, summary: 'handoff 消息 system → figma-bot（已确认，领取 1 次）', ref: 'M-9' })
    expect(t.find(e => e.kind === 'breaker.open')?.summary).toContain('20 条')
  })

  it('死信消息多一条投递失败；周知不进时间线；不含正文', () => {
    const t = buildTimeline({
      workItem: WI,
      handoffIds: new Set(),
      audit: [],
      messages: [msg({ id: 'M-1', status: 'dead', deadAt: at(30), createdAt: at(20) }), msg({ id: 'M-2', kind: 'broadcast', sender: 'admin:lilei' })]
    })
    expect(t.map(e => e.summary)).toEqual(['notify 消息 wang-req → li-dev（死信，领取 1 次）', 'notify 消息 wang-req → li-dev 投递失败（死信）'])
    expect(JSON.stringify(t)).not.toContain('body')
  })
})

describe('readContentFacts', () => {
  it('读最新 review 的结论和所有 merge 的结果；读不出来就当没有', async () => {
    const contents: Record<string, string> = {
      [`${WI}/review@v1`]: JSON.stringify({ mr: 'mr-1', sourceSha: 'abcdef1234567', verdict: 'changes', findings: [], summary: 'x' }),
      [`${WI}/review@v2`]: JSON.stringify({ mr: 'mr-1', sourceSha: 'abcdef1234567', verdict: 'pass', findings: [], summary: 'x' }),
      [`${WI}/merge@v1`]: JSON.stringify({ outcome: 'rejected', reason: 'r', mr: 'mr-1', by: 'alice' }),
      [`${WI}/merge@v2`]: JSON.stringify({ outcome: 'merged', reason: 'r', mr: 'mr-1', by: 'alice' }),
      [`${WI}/merge@v3`]: '不是 JSON'
    }
    const store = { content: async (m: Manifest) => contents[`${m.workItem}/${m.type}@v${m.version}`] ?? '' }
    const facts = await readContentFacts(store, [mf('review', 1), mf('review', 2), mf('merge', 1), mf('merge', 2), mf('merge', 3), mf('mr', 1)])
    expect(facts).toEqual({ reviewVerdicts: { [`${WI}/review@v2`]: 'pass' }, mergeOutcomes: { [`${WI}/merge@v1`]: 'rejected', [`${WI}/merge@v2`]: 'merged' } })
  })
})

// ---------- 0.4.7：阶段以「当前还在进行的工作」为准 ----------

describe('阶段规则（0.4.7）：看最新进行中的交接，等人确认的草稿优先', () => {
  const stageOf = (over: Partial<DeriveInput>) => derive(over).stage

  it('设计草稿在等人确认、设计交接停在 needs_review → 卡在「设计」列，不是「测试审核」', () => {
    const c = derive({ manifests: [confirmed('requirement', 1), mf('design', 1)], handoffs: [ho(1, 'design', 'needs_review')] })
    expect(c.stage).toBe('design')
    expect(c.status).toMatchObject({ kind: 'waiting_human', label: '设计 v1 待确认' })
  })

  it('需求草稿等人确认：就算更靠后的环节有旧交接，也以草稿所在的环节为准', () => {
    const c = derive({ manifests: [confirmed('requirement', 1), confirmed('design', 1), mf('requirement', 2)], handoffs: [ho(1, 'design', 'needs_review'), ho(2, 'dev', 'in_progress')] })
    expect(c.stage).toBe('requirement')
  })

  it('方案草稿在等人确认 → 开发列', () => {
    expect(stageOf({ manifests: [confirmed('requirement', 1), confirmed('design', 1), mf('plan', 1)], handoffs: [ho(1, 'design', 'needs_review')] })).toBe('dev')
  })

  it('设计已确认、开发交接已开出，旧设计交接还停在 needs_review → 开发列', () => {
    expect(stageOf({ manifests: [confirmed('requirement', 1), confirmed('design', 1)], handoffs: [ho(1, 'design', 'needs_review'), ho(2, 'dev', 'routed')] })).toBe('dev')
  })

  it('旧设计交接已结案（done）也一样在开发列', () => {
    expect(stageOf({ manifests: [confirmed('requirement', 1), confirmed('design', 1)], handoffs: [ho(1, 'design', 'done'), ho(2, 'dev', 'routed')] })).toBe('dev')
  })

  it('取最新的进行中交接：done / cancelled / failed 的不算', () => {
    const base = { manifests: [confirmed('requirement', 1), confirmed('design', 1), mf('mr', 1)] }
    expect(stageOf({ ...base, handoffs: [ho(1, 'dev', 'in_progress'), ho(2, 'review', 'done')] })).toBe('dev')
    expect(stageOf({ ...base, handoffs: [ho(1, 'dev', 'in_progress'), ho(2, 'review', 'cancelled')] })).toBe('dev')
    expect(stageOf({ ...base, handoffs: [ho(1, 'dev', 'in_progress'), ho(2, 'review', 'failed')] })).toBe('dev')
    expect(stageOf({ ...base, handoffs: [ho(1, 'dev', 'in_progress'), ho(2, 'review', 'routed')] })).toBe('review')
  })

  it('开发交接自己提交审核（needs_review / in_review）还没开审核交接 → 测试审核列', () => {
    expect(stageOf({ manifests: [confirmed('design', 1), mf('mr', 1)], handoffs: [ho(1, 'dev', 'needs_review')] })).toBe('review')
    expect(stageOf({ manifests: [confirmed('design', 1), mf('mr', 1)], handoffs: [ho(1, 'dev', 'in_review')] })).toBe('review')
  })

  it('没有进行中的工作：按文件判断；已合并进完成列', () => {
    expect(stageOf({ manifests: [confirmed('requirement', 1), confirmed('design', 1)], handoffs: [ho(1, 'design', 'done')] })).toBe('design')
    expect(stageOf({ manifests: [confirmed('requirement', 1), confirmed('design', 1), mf('mr', 1), mf('review', 1)], handoffs: [ho(1, 'dev', 'done'), ho(2, 'review', 'done')] })).toBe('review')
    const merge = mf('merge', 1)
    expect(stageOf({ manifests: [mf('mr', 1), mf('review', 1), merge], mergeOutcomes: { [`${WI}/merge@v1`]: 'merged' }, handoffs: [ho(1, 'dev', 'needs_review')] })).toBe('done')
  })

  it('审核已通过、等人下合并命令 → 测试审核列（哪怕旧的开发交接还开着）', () => {
    const c = derive({ manifests: [confirmed('design', 1), mf('mr', 1, { createdAt: at(40) }), mf('review', 1, { createdAt: at(46) })], reviewVerdicts: { [`${WI}/review@v1`]: 'pass' }, handoffs: [ho(1, 'dev', 'in_progress')] })
    expect(c.stage).toBe('review')
    expect(c.status.label).toBe('审核已通过，等人下合并命令')
  })

  it('3.3 节卡点优先级不变：阶段改了，紧急停止仍然压过待确认', () => {
    const c = derive({ manifests: [confirmed('requirement', 1), mf('design', 1)], handoffs: [ho(1, 'design', 'in_progress')], bots: { 'li-dev': bot('li-dev', { paused: { scope: 'bot', reason: '演练', by: 'lilei', at: at(50) } }) } })
    expect(c.stage).toBe('design')
    expect(c.status.label).toBe('被紧急停止：演练')
  })
})

describe('返工回列（审核「需要修改」）', () => {
  it('审核要求修改 → 退回开发的新交接（第 2 轮）：卡片回到开发列，轮次 2', () => {
    const c = derive({
      manifests: [confirmed('design', 1), mf('mr', 1, { createdAt: at(40) }), mf('review', 1, { createdAt: at(46) })],
      reviewVerdicts: { [`${WI}/review@v1`]: 'changes' },
      handoffs: [ho(1, 'dev', 'needs_review'), ho(2, 'review', 'in_review'), ho(3, 'dev', 'routed', { round: 2 })]
    })
    expect(c.stage).toBe('dev')
    expect(c.round).toBe(2)
    expect(c.assignee).toMatchObject({ id: 'li-dev' })
    expect(c.status.kind).toBe('active')
  })

  it('返工后再提 mr、新审核交接开出 → 回到测试审核列', () => {
    const c = derive({
      manifests: [confirmed('design', 1), mf('mr', 1, { createdAt: at(40) }), mf('review', 1, { createdAt: at(46) }), mf('mr', 2, { round: 2, createdAt: at(50) })],
      reviewVerdicts: { [`${WI}/review@v1`]: 'changes' },
      handoffs: [ho(1, 'dev', 'needs_review'), ho(2, 'review', 'in_review'), ho(3, 'dev', 'needs_review', { round: 2 }), ho(4, 'review', 'routed', { round: 2 })]
    })
    expect(c.stage).toBe('review')
    expect(c.round).toBe(2)
  })
})

describe('验收报告第 2 节：6 步链路，每一步卡片所在的列（交接按 bot 真实会走的状态摆）', () => {
  const REQ = (over: Partial<Manifest> = {}) => confirmed('requirement', 1, { createdAt: at(1), confirmedAt: at(5), ...over })
  const DES = (over: Partial<Manifest> = {}) => confirmed('design', 1, { createdAt: at(11), confirmedAt: at(15), ...over })
  const h = (n: number, role: Role | undefined, state: HandoffState, over: Partial<Handoff> = {}) => ho(n, role, state, over)

  it('1 产品 bot 提交 requirement 草稿 → 需求列，等人确认，带确认按钮', () => {
    const c = derive({ manifests: [mf('requirement', 1, { createdAt: at(1) })] })
    expect(c).toMatchObject({ stage: 'requirement', status: { kind: 'waiting_human', label: '需求 v1 待确认', action: { type: 'confirm', ref: `${WI}/requirement@v1` } } })
  })

  it('2 人确认需求、设计交接开出 → 设计列，「已派发」', () => {
    const c = derive({ manifests: [REQ()], handoffs: [h(1, 'design', 'routed', { assignee: { kind: 'bot', id: 'ui-bot', role: 'design' } })], bots: { 'ui-bot': bot('ui-bot', { role: 'ui-design' }) } })
    expect(c.stage).toBe('design')
    expect(c.status).toMatchObject({ kind: 'active', label: 'ui-bot · 已派发' })
  })

  it('3 设计 bot 提交设计草稿、交接 needs_review → 仍在设计列，等人确认', () => {
    const c = derive({ manifests: [REQ(), mf('design', 1, { createdAt: at(11) })], handoffs: [h(1, 'design', 'needs_review')] })
    expect(c.stage).toBe('design')
    expect(c.status).toMatchObject({ kind: 'waiting_human', label: '设计 v1 待确认' })
  })

  it('4 人确认设计、开发交接开出（旧设计交接仍 needs_review）→ 开发列', () => {
    const c = derive({ manifests: [REQ(), DES()], handoffs: [h(1, 'design', 'needs_review'), h(2, 'dev', 'routed')] })
    expect(c.stage).toBe('dev')
    expect(c.status).toMatchObject({ kind: 'active', label: 'li-dev · 已派发' })
  })

  it('5 开发 bot 提交 mr、审核交接开出 → 测试审核列', () => {
    const c = derive({ manifests: [REQ(), DES(), mf('mr', 1, { createdAt: at(30) })], handoffs: [h(1, 'design', 'needs_review'), h(2, 'dev', 'needs_review'), h(3, 'review', 'routed', { assignee: { kind: 'bot', id: 'rev-bot', role: 'review' } })] })
    expect(c.stage).toBe('review')
  })

  it('6a 审核「需要修改」→ 开发列，第 2 轮', () => {
    const c = derive({
      manifests: [REQ(), DES(), mf('mr', 1, { createdAt: at(30) }), mf('review', 1, { createdAt: at(35) })],
      reviewVerdicts: { [`${WI}/review@v1`]: 'changes' },
      handoffs: [h(1, 'design', 'needs_review'), h(2, 'dev', 'needs_review'), h(3, 'review', 'in_review'), h(4, 'dev', 'routed', { round: 2 })]
    })
    expect(c).toMatchObject({ stage: 'dev', round: 2 })
  })

  it('6b 再提 mr、审核「通过」、交接转人 → 测试审核列，等人下合并命令', () => {
    const c = derive({
      manifests: [REQ(), DES(), mf('mr', 1, { createdAt: at(30) }), mf('review', 1, { createdAt: at(35) }), mf('mr', 2, { round: 2, createdAt: at(40) }), mf('review', 2, { round: 2, createdAt: at(45) })],
      reviewVerdicts: { [`${WI}/review@v2`]: 'pass' },
      handoffs: [h(1, 'design', 'needs_review'), h(2, 'dev', 'needs_review'), h(3, 'review', 'in_review'), h(4, 'dev', 'needs_review', { round: 2 }), h(5, 'review', 'in_review'), h(6, undefined, 'routed', { assignee: { kind: 'person', id: 'unassigned' }, round: 2 })]
    })
    expect(c.stage).toBe('review')
    expect(c.status).toMatchObject({ kind: 'waiting_human', label: '审核已通过，等人下合并命令', action: null, waitingFor: 'merge' })
  })
})

describe('文案和卡点细节（0.4.7）', () => {
  const pausedBy = (scope: string) => ({ 'li-dev': bot('li-dev', { paused: { scope, reason: '演练', by: 'accept-admin', at: at(50) } }) })

  it.each([
    ['bot', '被按 bot 紧急停止'],
    ['owner', '被按人紧急停止'],
    ['global', '被全局紧急停止']
  ])('紧急停止卡点的说明：范围 %s 前后都有空格', (scope, text) => {
    const c = derive({ manifests: [confirmed('design', 1)], handoffs: [ho(1, 'dev', 'in_progress')], bots: pausedBy(scope) })
    expect(c.status.reason).toContain(text)
    expect(c.status.reason).toMatch(/li-dev 被.*紧急停止（accept-admin）/)
    expect(c.status.reason).not.toContain('bot紧急')
  })

  it('已确认、没有任何交接（开关关着）→ 等人开下一棒：不是蓝色的「进行中」，也不是「等待下一步」', () => {
    const c = derive({ manifests: [confirmed('requirement', 1)] })
    expect(c.status).toMatchObject({ kind: 'waiting_human', label: '等人开下一棒', action: null, waitingFor: 'route' })
    expect(c.status.kind).not.toBe('active')
    expect(c.stage).toBe('requirement')
    expect(JSON.stringify(c)).not.toContain('等待下一步')
  })

  it('已确认的设计、旧交接都已结案、还没有新交接 → 等人开下一棒', () => {
    const c = derive({ manifests: [confirmed('requirement', 1), confirmed('design', 1)], handoffs: [ho(1, 'design', 'done')] })
    expect(c.status).toMatchObject({ kind: 'waiting_human', label: '等人开下一棒', waitingFor: 'route' })
  })

  it('等人确认的草稿带 waitingFor=confirm；进行中 / 卡住 / 完成的卡 waitingFor 是 null', () => {
    expect(derive({ manifests: [mf('requirement', 1)] }).status.waitingFor).toBe('confirm')
    expect(derive({ manifests: [confirmed('design', 1)], handoffs: [ho(1, 'dev', 'in_progress')] }).status.waitingFor).toBeNull()
    expect(derive({ manifests: [confirmed('design', 1)], handoffs: [ho(1, 'dev', 'blocked')] }).status.waitingFor).toBeNull()
    expect(derive({ manifests: [mf('merge', 1)], mergeOutcomes: { [`${WI}/merge@v1`]: 'merged' } }).status.waitingFor).toBeNull()
  })
})
