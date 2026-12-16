/**
 * 假管理接口用的示例数据（按 API.md 的形状）：6 个 bot、一批消息、交接、死信、熔断、
 * 设备码登录申请、团队记忆提议和条目、审计。时间都相对 `nowMs`，每次启动都是「刚刚发生的」。
 */

const MIN = 60_000
const HOUR = 60 * MIN

/** 1×1 的小图，示例头像用（真头像是 ≤64 KB 的 data:image 或 https 链接）。 */
const AVATAR = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

export function buildSampleState(nowMs) {
  const at = ago => new Date(nowMs - ago).toISOString()
  const ahead = ms => new Date(nowMs + ms).toISOString()

  // ---------- bot ----------
  const bots = [
    {
      id: 'li-dev', displayName: '李雷的开发 bot', description: '写代码、提 MR', owner: 'lilei', role: 'backend', trust: 'local', avatar: AVATAR,
      status: 'active', lastSeenAt: at(20_000), createdAt: at(9 * 24 * HOUR), expiresAt: null,
      lease: { instance: 'mac-lilei', acquiredAt: at(2 * HOUR), expiresAt: ahead(40_000) },
      client: { name: 'dsh-mothership-plugin', version: '0.1.0' },
      health: { reportedAt: at(2 * MIN), plugin: '0.1.0', dsh: '0.2.1-rc.3', dsBot: '0.4.3', binding: 'bound', wakeups1h: 5, failures1h: 0, usage: { tokens1h: 48200 } }
    },
    {
      id: 'zhang-design', displayName: '张三的设计 bot', description: '出设计稿和切图说明', owner: 'zhangsan', role: 'ui-design', trust: 'local', clientKind: 'claude-code',
      status: 'active', lastSeenAt: at(45_000), createdAt: at(8 * 24 * HOUR), expiresAt: null,
      lease: { instance: 'mac-zhangsan', acquiredAt: at(5 * HOUR), expiresAt: ahead(30_000) },
      client: { name: 'claude-code-mothership', version: '0.1.0' },
      health: { reportedAt: at(3 * MIN), plugin: '0.1.0', dsh: '0.2.1-rc.3', dsBot: '0.4.3', binding: 'bound', wakeups1h: 9, failures1h: 3 }
    },
    {
      id: 'wang-req', displayName: '王五的需求 bot', description: '', owner: 'wangwu', role: 'product', trust: 'local',
      status: 'active', lastSeenAt: at(3 * HOUR), createdAt: at(6 * 24 * HOUR), expiresAt: null,
      lease: null,
      client: { name: 'dsh-mothership-plugin', version: '0.1.0' },
      health: { reportedAt: at(3 * HOUR), plugin: '0.1.0', dsh: '0.2.1-rc.3', dsBot: '0.4.3', binding: 'error', wakeups1h: 0, failures1h: 0 }
    },
    {
      id: 'review-1', displayName: '托管评审 bot', description: '关键链路上的评审，跑在我们的服务器上', owner: 'lilei', role: 'review', trust: 'hosted',
      status: 'active', lastSeenAt: at(10_000), createdAt: at(12 * 24 * HOUR), expiresAt: null,
      lease: { instance: 'hosted-1', acquiredAt: at(20 * HOUR), expiresAt: ahead(50_000) },
      client: { name: 'bridge', version: '0.0.1' },
      health: null
    },
    {
      id: 'partner-x', displayName: '合作方的开发 bot', description: '外部接入方', owner: 'acme', role: 'frontend', trust: 'external',
      status: 'active', lastSeenAt: at(26 * HOUR), createdAt: at(10 * 24 * HOUR), expiresAt: ahead(20 * 24 * HOUR),
      lease: null,
      client: { name: 'acme-client', version: '2.3.0' },
      health: null
    },
    {
      id: 'li-assistant', displayName: '李雷的个人助手', description: '', owner: 'lilei', role: 'assistant', trust: 'local',
      status: 'disabled', lastSeenAt: at(30 * HOUR), createdAt: at(7 * 24 * HOUR), expiresAt: null,
      lease: null,
      client: { name: 'dsh-mothership-plugin', version: '0.1.0' },
      health: { reportedAt: at(31 * HOUR), plugin: '0.1.0', dsh: '0.2.1-rc.3', dsBot: '0.4.3', binding: 'bound', wakeups1h: 0, failures1h: 0 }
    },
    {
      id: 'old-test', displayName: '', description: '测试用，已作废', owner: 'lilei', role: 'backend', trust: 'local',
      status: 'revoked', lastSeenAt: at(5 * 24 * HOUR), createdAt: at(11 * 24 * HOUR), expiresAt: null,
      lease: null,
      client: null,
      health: null
    }
  ]

  // ---------- 消息 ----------
  // [发件人, 收件人, 种类, 工作项, 跳数, 状态, 投递次数, 几分钟前创建, 正文, lastError, 回复的是第几行（从 0 数）]
  const rows = [
    ['wang-req', 'zhang-design', 'handoff', 'REQ-0008', 1, 'acked', 1, 300, '需求「库存提醒阈值可配置」已确认，请出设计稿。输入：REQ-0008/requirement@v2', null, null],
    ['zhang-design', 'wang-req', 'ask', 'REQ-0008', 2, 'acked', 1, 280, '阈值的默认值是多少？有没有上下限？', null, null],
    ['wang-req', 'zhang-design', 'answer', 'REQ-0008', 3, 'acked', 1, 270, '默认 90%，可调范围 85%–95%，见需求第 3 节。', null, 1],
    ['zhang-design', 'li-dev', 'handoff', 'REQ-0008', 4, 'acked', 1, 200, '设计稿已出：REQ-0008/design@v1。请按稿实现，注意移动端。', null, null],
    ['li-dev', 'review-1', 'handoff', 'REQ-0008', 5, 'claimed', 2, 35, '代码已提交 MR !140，请评审。', null, null],
    ['li-dev', 'zhang-design', 'ask', 'REQ-0008', 5, 'pending', 0, 12, '设计稿里的空状态图缺一张，能补吗？', null, null],
    ['review-1', 'li-dev', 'notify', 'REQ-0008', 6, 'acked', 1, 8, '评审通过：MR !140 无阻塞意见。', null, null],
    ['wang-req', 'li-dev', 'handoff', 'BUG-3454', 1, 'acked', 1, 150, 'BUG-3454：登录后偶发白屏，请排查。', null, null],
    ['li-dev', 'wang-req', 'ask', 'BUG-3454', 2, 'dead', 5, 140, '白屏只在 iOS 上出现吗？', '收件人 5 次领取都没有确认（处理超时）', null],
    ['zhang-design', 'li-dev', 'notify', 'REQ-0009', 1, 'acked', 1, 95, '新的图标规范已放进共享目录。', null, null],
    ['li-dev', 'zhang-design', 'notify', 'REQ-0009', 2, 'acked', 1, 90, '收到。', null, null],
    ['zhang-design', 'li-dev', 'notify', 'REQ-0009', 3, 'acked', 1, 88, '好的，有问题再说。', null, null],
    ['li-dev', 'zhang-design', 'notify', 'REQ-0009', 4, 'acked', 1, 85, '了解。', null, null],
    ['zhang-design', 'li-dev', 'notify', 'REQ-0009', 5, 'dead', 5, 83, '谢谢。', '来回消息过多，熔断后无人处理', null],
    ['partner-x', 'li-dev', 'ask', null, 1, 'expired', 0, 3 * 24 * 60, '你们的开放接口什么时候支持分页？（外部询问，无人认领）', null, null],
    ['li-dev', 'review-1', 'handoff', 'REQ-0009', 1, 'acked', 1, 60, '图标替换的 MR !139 请评审。', null, null],
    ['review-1', 'li-dev', 'answer', 'REQ-0009', 2, 'acked', 1, 52, '有一处命名建议，见 MR 评论，不阻塞。', null, 15],
    ['wang-req', 'zhang-design', 'handoff', 'REQ-0010', 1, 'pending', 0, 5, '<img src=x onerror=alert(1)> 新需求：报告页改版（正文里的标签只当文字显示）', null, null],
    ['li-dev', 'wang-req', 'notify', 'BUG-3454', 3, 'acked', 1, 130, '已定位：iOS 15 的一个渲染问题，修复中。', null, null],
    ['li-dev', 'review-1', 'handoff', 'BUG-3454', 4, 'acked', 1, 20, 'MR !141 修复白屏，请评审。', null, null]
  ]
  const ordered = rows.map((r, i) => ({ r, i })).sort((a, b) => b.r[7] - a.r[7] || a.i - b.i)
  const idOfRow = new Map(ordered.map(({ i }, idx) => [i, `M-${String(idx + 1).padStart(4, '0')}`]))
  const messages = ordered.map(({ r, i }, idx) => {
    const [sender, recipient, kind, workItem, hop, status, attempts, ageMin, body, lastError, replyToRow] = r
    return {
      id: idOfRow.get(i),
      seq: idx + 1,
      sender, recipient, kind, workItem, hop, status, attempts,
      createdAt: at(ageMin * MIN),
      deliveredAt: status === 'pending' || status === 'expired' ? null : at((ageMin - 1) * MIN),
      ackedAt: status === 'acked' ? at(Math.max(ageMin - 2, 0) * MIN) : null,
      deadAt: status === 'dead' ? at(Math.max(ageMin - 10, 0) * MIN) : null,
      lastError,
      replyTo: replyToRow === null ? null : idOfRow.get(replyToRow),
      body,
      refs: body.match(/REQ-\d+\/\w+@v\d+/g) ?? []
    }
  })

  // ---------- 交接 ----------
  const human = { kind: 'person', id: 'lilei' }
  const botActor = id => ({ kind: 'bot', id })
  const handoffs = [
    {
      id: 'H-0001', project: 'pilot', workItem: 'REQ-0008', trigger: 'instant', createdAt: at(300 * MIN), createdBy: human,
      assignee: { kind: 'bot', id: 'zhang-design', role: 'design' }, round: 1, state: 'done', updatedAt: at(200 * MIN),
      history: [
        { from: null, to: 'new', by: human, reason: '需求确认，发起设计', at: at(300 * MIN), artifactRefs: [] },
        { from: 'new', to: 'routed', by: botActor('zhang-design'), reason: '路由到设计', at: at(299 * MIN), artifactRefs: [] },
        { from: 'routed', to: 'in_progress', by: botActor('zhang-design'), reason: '开始做稿', at: at(290 * MIN), artifactRefs: [] },
        { from: 'in_progress', to: 'done', by: botActor('zhang-design'), reason: '设计稿 v1 已出', at: at(200 * MIN), artifactRefs: ['REQ-0008/design@v1'] }
      ]
    },
    {
      id: 'H-0002', project: 'pilot', workItem: 'REQ-0008', trigger: 'instant', createdAt: at(200 * MIN), createdBy: botActor('zhang-design'),
      assignee: { kind: 'bot', id: 'li-dev', role: 'dev' }, round: 1, mr: '!140', state: 'needs_review', updatedAt: at(35 * MIN),
      history: [
        { from: null, to: 'new', by: botActor('zhang-design'), reason: '设计完成，交给开发', at: at(200 * MIN), artifactRefs: ['REQ-0008/design@v1'] },
        { from: 'new', to: 'routed', by: botActor('li-dev'), reason: '路由到开发', at: at(199 * MIN), artifactRefs: [] },
        { from: 'routed', to: 'in_progress', by: botActor('li-dev'), reason: '开始实现', at: at(190 * MIN), artifactRefs: [] },
        { from: 'in_progress', to: 'needs_review', by: botActor('li-dev'), reason: 'MR !140 已提交', at: at(35 * MIN), artifactRefs: [] }
      ]
    },
    {
      id: 'H-0003', project: 'pilot', workItem: 'BUG-3454', trigger: 'template', createdAt: at(150 * MIN), createdBy: botActor('wang-req'),
      assignee: { kind: 'bot', id: 'li-dev', role: 'dev' }, round: 1, mr: '!141', state: 'in_review', updatedAt: at(18 * MIN),
      history: [
        { from: null, to: 'new', by: botActor('wang-req'), reason: 'Bug 触发修复', at: at(150 * MIN), artifactRefs: [] },
        { from: 'new', to: 'routed', by: botActor('li-dev'), reason: '路由到开发', at: at(149 * MIN), artifactRefs: [] },
        { from: 'routed', to: 'in_progress', by: botActor('li-dev'), reason: '开始排查', at: at(140 * MIN), artifactRefs: [] },
        { from: 'in_progress', to: 'needs_review', by: botActor('li-dev'), reason: 'MR !141', at: at(20 * MIN), artifactRefs: [] },
        { from: 'needs_review', to: 'in_review', by: botActor('review-1'), reason: '开始评审', at: at(18 * MIN), artifactRefs: [] }
      ]
    },
    {
      id: 'H-0004', project: 'pilot', workItem: 'REQ-0009', trigger: 'instant', createdAt: at(100 * MIN), createdBy: human,
      assignee: { kind: 'bot', id: 'li-dev', role: 'dev' }, round: 1, state: 'blocked', updatedAt: at(80 * MIN),
      history: [
        { from: null, to: 'new', by: human, reason: '图标替换', at: at(100 * MIN), artifactRefs: [] },
        { from: 'new', to: 'routed', by: botActor('li-dev'), reason: '路由到开发', at: at(99 * MIN), artifactRefs: [] },
        { from: 'routed', to: 'in_progress', by: botActor('li-dev'), reason: '开始', at: at(95 * MIN), artifactRefs: [] },
        { from: 'in_progress', to: 'blocked', by: botActor('li-dev'), reason: '等设计给新的图标规范', at: at(80 * MIN), artifactRefs: [] }
      ]
    }
  ]

  // ---------- 熔断 ----------
  const breakers = [
    { id: 'li-dev~zhang-design~REQ-0009', pairKey: 'li-dev|zhang-design', workItem: 'REQ-0009', openedAt: at(83 * MIN) }
  ]

  // ---------- 设备码登录 ----------
  const devices = [
    {
      userCode: 'KQ7M-2XPD', clientName: 'claude-code-mothership', clientVersion: '0.1.0', clientKind: 'claude-code', localBotId: 'wang-dev', displayName: '王五的开发 bot',
      description: '写代码', wantBotId: 'wang-dev', remote: '127.0.0.1', createdAt: at(2 * MIN), expiresAt: ahead(58 * MIN),
      status: 'pending', decidedBy: null, decidedAt: null, botId: null
    },
    {
      userCode: 'H4TN-9ZCA', clientName: 'dsh-mothership-plugin', clientVersion: '0.1.0', localBotId: 'li-dev', displayName: '李雷的开发 bot',
      description: '换了台电脑，重新登录', wantBotId: 'li-dev', remote: '127.0.0.1', createdAt: at(5 * MIN), expiresAt: ahead(55 * MIN),
      status: 'pending', decidedBy: null, decidedAt: null, botId: null
    },
    {
      userCode: 'RB3C-77QE', clientName: 'dsh-mothership-plugin', clientVersion: '0.1.0', localBotId: 'unknown-bot', displayName: '不认识的 bot',
      description: '', wantBotId: null, remote: '127.0.0.1', createdAt: at(3 * HOUR), expiresAt: at(3 * HOUR - 10 * MIN),
      status: 'denied', decidedBy: 'lilei', decidedAt: at(3 * HOUR - 2 * MIN), botId: null
    },
    {
      userCode: 'XW2F-A9KL', clientName: 'dsh-mothership-plugin', clientVersion: '0.1.0', localBotId: 'zhang-design', displayName: '张三的设计 bot',
      description: '出设计稿和切图说明', wantBotId: 'zhang-design', remote: '127.0.0.1', createdAt: at(8 * 24 * HOUR), expiresAt: at(8 * 24 * HOUR - 10 * MIN),
      status: 'approved', decidedBy: 'lilei', decidedAt: at(8 * 24 * HOUR - 1 * MIN), botId: 'zhang-design'
    }
  ]

  devices[0].avatar = AVATAR
  devices[0].role = 'frontend'
  devices[1].avatar = null
  devices[1].role = 'backend'
  for (const d of devices) {
    d.avatar ??= null
    d.role ??= null
  }

  // ---------- 团队记忆 ----------
  const entries = [
    { seq: 1, op: 'add', key: 'TM-1', topic: '提交规范', text: '提交信息用中文，第一行不超过 72 个字，说明改了什么、为什么。', by: 'person:lilei', approvedBy: 'lilei', at: at(8 * 24 * HOUR), proposalId: 'TMP-a1', via: 'li-dev', scope: null },
    { seq: 2, op: 'add', key: 'TM-2', topic: '设计稿命名', text: '设计稿按「工作项-页面-版本」命名，例如 REQ-0008-设置页-v1。', by: 'bot:zhang-design', approvedBy: 'lilei', at: at(6 * 24 * HOUR), proposalId: 'TMP-a2', via: 'zhang-design', scope: { roles: ['ui-design'] } },
    { seq: 3, op: 'add', key: 'TM-3', topic: '评审标准', text: '评审只看正确性和安全，风格问题记在评论里，不阻塞。', by: 'person:lilei', approvedBy: 'lilei', at: at(5 * 24 * HOUR), proposalId: 'TMP-a3', via: 'review-1', scope: null },
    { seq: 4, op: 'add', key: 'TM-4', topic: '临时约定', text: '本周五之前所有 MR 先发给李雷看。', by: 'bot:li-dev', approvedBy: 'lilei', at: at(4 * 24 * HOUR), proposalId: 'TMP-a4', via: 'li-dev', scope: { tags: ['backend'] } },
    { seq: 5, op: 'replace', key: 'TM-3', topic: '评审标准', text: '评审只看正确性、安全和测试；风格问题记在评论里，不阻塞合并。', by: 'bot:review-1', approvedBy: 'lilei', at: at(2 * 24 * HOUR), proposalId: 'TMP-a5', via: 'review-1', scope: { repos: ['Toy/relay-toy', 'Toy/web-admin'], roles: ['review'] } },
    { seq: 6, op: 'remove', key: 'TM-4', topic: '临时约定', text: '', by: 'bot:li-dev', approvedBy: 'lilei', at: at(1 * 24 * HOUR), proposalId: 'TMP-a6', via: 'li-dev', scope: { tags: ['backend'] } }
  ]
  const proposal = (id, op, key, topic, text, by, via, status, createdAt, extra = {}) => ({
    id, space: 'team', op, key, topic, text, by, sourceKind: by.startsWith('person:') ? 'person' : 'bot', via, status,
    reason: null, createdAt, decidedBy: null, decidedAt: null, seq: null, scope: null, ...extra
  })
  const proposals = [
    proposal('TMP-b1', 'add', null, '发版前检查', '发版前先跑一遍验收脚本，并在群里说一声。', 'bot:li-dev', 'li-dev', 'pending', at(40 * MIN), { scope: { repos: ['Toy/web-admin'] } }),
    proposal('TMP-b2', 'replace', 'TM-2', '设计稿命名', '设计稿按「工作项-页面-版本-日期」命名，例如 REQ-0008-设置页-v1-1201。', 'bot:zhang-design', 'zhang-design', 'pending', at(25 * MIN), { scope: { roles: ['ui-design'] } }),
    proposal('TMP-b3', 'remove', 'TM-1', '提交规范', '', 'bot:li-dev', 'li-dev', 'pending', at(10 * MIN), { scope: null }),
    proposal('TMP-b4', 'add', null, '联调环境', null, 'bot:zhang-design', 'zhang-design', 'rejected', at(6 * HOUR), { reason: 'LOOKS_SECRET', decidedBy: 'mothership', decidedAt: at(6 * HOUR) }),
    proposal('TMP-a6', 'remove', 'TM-4', '临时约定', '', 'bot:li-dev', 'li-dev', 'applied', at(1 * 24 * HOUR + HOUR), { decidedBy: 'lilei', decidedAt: at(1 * 24 * HOUR), seq: 6 })
  ]

  // ---------- 审计（从旧到新） ----------
  const audit = []
  const push = (ago, kind, actor, data = {}) => audit.push({ at: at(ago), kind, actor, ...data })
  push(9 * 24 * HOUR, 'bot.register', { kind: 'person', id: 'lilei' }, { botId: 'li-dev', owner: 'lilei', role: 'dev', trust: 'local' })
  push(8 * 24 * HOUR, 'device.approve', { kind: 'person', id: 'lilei' }, { userCode: 'XW2F-A9KL', botId: 'zhang-design' })
  push(3 * HOUR, 'device.start', { kind: 'bot', id: '-' }, { userCode: 'RB3C-77QE', localBotId: 'unknown-bot' })
  push(3 * HOUR - 2 * MIN, 'device.deny', { kind: 'person', id: 'lilei' }, { userCode: 'RB3C-77QE' })
  for (const m of messages) {
    push((nowMs - Date.parse(m.createdAt)), 'message.send', { kind: 'bot', id: m.sender }, { id: m.id, to: m.recipient, msgKind: m.kind, workItem: m.workItem })
    if (m.status === 'dead') push(nowMs - Date.parse(m.deadAt), 'message.dead', { kind: 'bot', id: '-' }, { id: m.id, attempts: m.attempts })
  }
  push(83 * MIN, 'breaker.open', { kind: 'bot', id: '-' }, { pairKey: 'li-dev|zhang-design', workItem: 'REQ-0009' })
  push(40 * MIN, 'memory.propose', { kind: 'bot', id: 'li-dev' }, { proposalId: 'TMP-b1', op: 'add', chars: 22 })
  push(6 * HOUR, 'memory.reject', { kind: 'bot', id: 'zhang-design' }, { proposalId: 'TMP-b4', reason: 'LOOKS_SECRET' })
  push(2 * MIN, 'device.start', { kind: 'bot', id: '-' }, { userCode: 'KQ7M-2XPD', localBotId: 'wang-dev' })
  push(5 * MIN, 'device.start', { kind: 'bot', id: '-' }, { userCode: 'H4TN-9ZCA', localBotId: 'li-dev' })
  audit.sort((a, b) => a.at.localeCompare(b.at))

  // ---------- 文件（共享空间） ----------
  const art = (workItem, type, version, status, author, ago, content, extra = {}) => ({
    ref: `${workItem}/${type}@v${version}`, project: 'pilot', workItem, type, version, round: 1, status, format: type === 'review' ? 'json' : 'md',
    author, createdAt: at(ago), confirmedBy: null, confirmedAt: null, supersededBy: null, parentVersion: version > 1 ? version - 1 : null, summary: null, link: null,
    sha256: `${workItem}${type}${version}`.padEnd(64, 'a').slice(0, 64).replace(/[^0-9a-f]/g, 'b'), content, ...extra
  })
  const artifacts = [
    art('REQ-0008', 'requirement', 1, 'superseded', { kind: 'bot', id: 'wang-req' }, 330, '# 需求 v1\n库存提醒阈值可配置。', { confirmedBy: 'lilei', confirmedAt: at(325 * MIN), supersededBy: 2 }),
    art('REQ-0008', 'requirement', 2, 'confirmed', { kind: 'bot', id: 'wang-req' }, 310, '# 需求 v2\n默认 90%，可调范围 85%–95%。', { confirmedBy: 'lilei', confirmedAt: at(305 * MIN) }),
    art('REQ-0008', 'design', 1, 'confirmed', { kind: 'bot', id: 'zhang-design' }, 210, '# 设计稿 v1\n设置页：阈值滑块 + 保存按钮。', { confirmedBy: 'lilei', confirmedAt: at(200 * MIN) }),
    art('REQ-0008', 'mr', 1, 'draft', { kind: 'bot', id: 'li-dev' }, 36, '# MR !140\n实现阈值可配置。'),
    art('REQ-0008', 'review', 1, 'confirmed', { kind: 'bot', id: 'review-1' }, 8, JSON.stringify({ mr: '!140', sourceSha: 'abcdef1234567', verdict: 'pass', findings: [], summary: '无阻塞意见' }, null, 2), { confirmedBy: 'lilei', confirmedAt: at(6 * MIN) }),
    art('BUG-3454', 'plan', 1, 'draft', { kind: 'person', id: 'lilei' }, 140, '# 排查计划\n先复现 iOS 15 白屏。')
  ]

  artifacts.push(
    {
      ...art('REQ-0011', 'design', 1, 'draft', { kind: 'bot', id: 'zhang-design' }, 15, ''),
      format: 'md',
      summary: '报告页改版的设计稿：趋势图、导出入口、空状态。',
      link: { url: 'https://docs.example.com/design/report-v2', title: '报告页改版设计稿（在线文档）', registeredAt: at(15 * MIN) }
    },
    {
      ...art('REQ-0012', 'requirement', 1, 'draft', { kind: 'bot', id: 'wang-req' }, 9, ''),
      format: 'md',
      summary: '导出功能的需求说明（在线文档，附 Markdown 内容副本）。',
      link: { url: 'https://docs.example.com/req/export', title: '导出功能需求（在线文档）', registeredAt: at(9 * MIN) },
      snapshot: { format: 'markdown', sha256: 'c'.repeat(64), bytes: 2048, capturedAt: at(9 * MIN), sourceTitle: '导出功能需求' },
      snapshotContent: '# 导出功能需求\n\n1. 支持导出 PDF。\n2. 默认导出最近 30 天。'
    },
    // 资料（doc）：分享出来的文档，不需要确认
    {
      ...art('DOC-7f3a9c01', 'doc', 1, 'draft', { kind: 'bot', id: 'zhang-design' }, 25, ''),
      format: 'md',
      summary: '登录改版的用户调研结论：扫码登录的使用率、失败原因和三条改进建议。\n附原始问卷数据的链接，已脱敏。',
      link: { url: 'https://docs.example.com/research/login-2026', title: '登录改版调研（共享文档）', registeredAt: at(25 * MIN) },
      snapshot: { format: 'markdown', sha256: 'd'.repeat(64), bytes: 18_432, capturedAt: at(25 * MIN), sourceTitle: '登录改版调研结论' },
      snapshotContent: '# 登录改版调研结论\n\n1. 扫码登录使用率 62%。\n2. 失败的主要原因是二维码过期。'
    },
    {
      ...art('DOC-2b8e5d44', 'doc', 1, 'draft', { kind: 'bot', id: 'wang-req' }, 70, ''),
      format: 'md',
      summary: '竞品的导出功能对比表。',
      link: { url: 'https://docs.example.com/market/export-compare', registeredAt: at(70 * MIN) }
    }
  )

  // ---------- 上线历史（每个 bot 的连接段，从旧到新；to 为 null = 还连着） ----------
  const presence = {
    'li-dev': [
      { instance: 'mac-lilei', from: at(26 * HOUR), to: at(18 * HOUR), endReason: 'closed' },
      { instance: 'mac-lilei', from: at(9 * HOUR), to: at(8 * HOUR + 20 * MIN), endReason: 'mothership-restart' },
      { instance: 'mac-lilei', from: at(2 * HOUR), to: null, endReason: null }
    ],
    'zhang-design': [
      { instance: 'mac-zhangsan', from: at(30 * HOUR), to: at(12 * HOUR), endReason: 'closed' },
      { instance: 'mac-zhangsan', from: at(5 * HOUR), to: null, endReason: null }
    ],
    'wang-req': [{ instance: 'mac-wangwu', from: at(8 * HOUR), to: at(3 * HOUR), endReason: 'closed' }],
    'review-1': [{ instance: 'hosted-1', from: at(20 * HOUR), to: null, endReason: null }],
    'partner-x': [{ instance: 'acme-1', from: at(28 * HOUR), to: at(26 * HOUR), endReason: 'revoked-or-disabled' }]
  }

  // ---------- 周知（管理员广播） ----------
  const recip = (botId, status, extra = {}) => ({ botId, status, messageId: status === 'skipped' ? null : `M-bc-${botId}`, skippedReason: status === 'skipped' ? 'paused' : null, attempts: status === 'queued' || status === 'skipped' ? 0 : 1, deliveredAt: null, ackedAt: null, lastError: null, ...extra })
  const broadcasts = [
    {
      id: 'BC-7a1c0001', title: '周五晚上 8 点发版', body: '今晚 8 点发版，请在 7 点前把手上的改动提交，发版期间不要合并新的 MR。', priority: 'important', requireAck: true,
      target: { all: true }, createdBy: 'lilei', createdAt: at(3 * HOUR),
      recipients: [
        recip('li-dev', 'read', { deliveredAt: at(3 * HOUR - MIN), ackedAt: at(3 * HOUR - 2 * MIN) }),
        recip('zhang-design', 'read', { deliveredAt: at(3 * HOUR - MIN), ackedAt: at(3 * HOUR - 3 * MIN) }),
        recip('review-1', 'delivered', { deliveredAt: at(3 * HOUR - MIN) }),
        recip('wang-req', 'queued'),
        recip('partner-x', 'expired', { lastError: '超过保留期，没人领取' })
      ]
    },
    {
      id: 'BC-7a1c0002', title: '', body: '李雷，你的开发 bot 的令牌下周三到期，记得提前在插件里续期。', priority: 'normal', requireAck: false,
      target: { bots: ['li-dev'] }, createdBy: 'lilei', createdAt: at(25 * MIN),
      recipients: [recip('li-dev', 'delivered', { deliveredAt: at(24 * MIN) })]
    }
  ]

  // ---------- 管理员收件箱（发给「人」的消息） ----------
  const inbox = [
    { id: 'P-0001', person: 'lilei', from: 'system', kind: 'notify', workItem: 'REQ-0009', body: '熔断：bot:li-dev 和 bot:zhang-design 在工作项 REQ-0009 上已互发 6 条消息（上限 6），母舰已暂停这两个 bot 在该工作项上的往来，请你介入。', createdAt: at(83 * MIN), read: false, readAt: null },
    { id: 'P-0002', person: 'lilei', from: 'li-dev', kind: 'notify', workItem: null, body: '今天的联调环境重启了，下午三点前不要往上部署。', createdAt: at(50 * MIN), read: false, readAt: null },
    { id: 'P-0003', person: 'zhangsan', from: 'system', kind: 'notify', workItem: 'BUG-3454', body: '问询 M-0009（发给 bot:wang-req）到期没有回答，已转给你处理。', createdAt: at(2 * HOUR), read: true, readAt: at(HOUR) }
  ]

  // ---------- 角色清单、改角色申请、收发设置 ----------
  const roles = [
    { key: 'product', label: '产品', description: '写需求、定优先级', step: 'requirement' },
    { key: 'ui-design', label: 'UI 设计', description: '做界面和交互设计', step: 'design' },
    { key: 'frontend', label: '前端', description: '写页面和交互代码', step: 'dev' },
    { key: 'backend', label: '后端', description: '写服务端和接口', step: 'dev' },
    { key: 'qa', label: '测试', description: '写测试、验证功能', step: null },
    { key: 'review', label: '审核', description: '审代码和文件', step: 'review' },
    { key: 'assistant', label: '个人助手', description: '只服务自己的主人，不参与协作路由', step: null }
  ]
  const roleRequests = [
    { id: 'RR-0001', botId: 'zhang-design', reason: '最近主要在做前端联调', toRole: 'frontend', status: 'pending', createdAt: at(18 * MIN), decidedBy: null, decidedAt: null, decisionReason: null },
    { id: 'RR-0002', botId: 'wang-req', reason: null, toRole: 'qa', status: 'rejected', createdAt: at(2 * 24 * HOUR), decidedBy: 'lilei', decidedAt: at(2 * 24 * HOUR - HOUR), decisionReason: '先把手上的需求做完' }
  ]
  const defaultSettings = () => ({ directory: 'team', presence: 'show', accept: 'all', allowlist: [], contactRequests: 'on', blocked: [], pickup: 'auto' })
  const settings = { 'zhang-design': { ...defaultSettings(), accept: 'allowlist', allowlist: ['li-dev', 'review-1'], contactRequests: 'on' }, 'li-assistant': { ...defaultSettings(), directory: 'hidden', presence: 'invisible', wakeBudget: 20 }, 'wang-req': { ...defaultSettings(), pickup: 'manual' } }
  /** 今天各 bot 被母舰唤醒的次数（后台「今天被唤醒 N / 上限」用）。 */
  const wakes = { 'li-dev': 12, 'li-assistant': 17, 'zhang-design': 6, 'wang-req': 2 }

  return {
    bots, messages, handoffs, breakers, devices, entries, proposals, audit, artifacts, presence, broadcasts, inbox, roles, roleRequests, settings, wakes,
    kill: { global: null, owners: [], bots: [] }
  }
}

/**
 * 座位视图演示用：在示例数据上再补 14 个 bot（共 21 个），覆盖在线 / 离线 / 紧急停止 / 自动隔离 / 已停用 / 有待批准的事，角色 5 个，还有一个没有角色（落到「未分角色」）。
 * 只在 `startFakeAdmin({ seats: true })`（命令行 `--seats`）时才加，所以默认的示例数据和测试不受影响。
 */
export function addSeatDemoBots(state, nowMs) {
  const at = ago => new Date(nowMs - ago).toISOString()
  const ahead = ms => new Date(nowMs + ms).toISOString()
  const names = ['陈', '刘', '周', '吴', '郑', '孙', '马', '朱', '胡', '林', '何', '高', '罗', '梁']
  // [id, 角色, 状态: on | off | disabled | kill | quarantine, 待批准: null | 'device' | 'role' | 'memory', 有头像]
  const plan = [
    ['chen-fe', 'frontend', 'on'], ['liu-fe', 'frontend', 'on', 'role'], ['zhou-fe', 'frontend', 'off'],
    ['wu-be', 'backend', 'on'], ['zheng-be', 'backend', 'kill'], ['sun-be', 'backend', 'on', 'memory'], ['ma-be', 'backend', 'quarantine'],
    ['zhu-qa', 'qa', 'on'], ['hu-qa', 'qa', 'off', 'device'],
    ['lin-ui', 'ui-design', 'on'], ['he-ui', 'ui-design', 'disabled'],
    ['gao-rv', 'review', 'on'], ['luo-rv', 'review', 'off'],
    ['liang-x', '', 'on'] // 没有角色 → 最后一排「未分角色」
  ]
  plan.forEach(([id, role, mode, pending], i) => {
    const online = mode === 'on' || mode === 'kill'
    state.bots.push({
      id, displayName: `${names[i]}${role === 'frontend' ? '的前端' : role === 'backend' ? '的后端' : role === 'qa' ? '的测试' : role === 'ui-design' ? '的设计' : role === 'review' ? '的评审' : '的实习'} bot`, description: '', owner: `${id.split('-')[0]}`, role, trust: i % 5 === 4 ? 'external' : 'local',
      avatar: i % 4 === 0 ? 'data:image/svg+xml,' : undefined,
      status: mode === 'disabled' ? 'disabled' : 'active', lastSeenAt: online ? at(15_000 + i * 1000) : at((2 + i) * 60 * MIN), createdAt: at((3 + i) * 24 * HOUR), expiresAt: null,
      lease: online ? { instance: `host-${id}`, acquiredAt: at((1 + i) * 20 * MIN), expiresAt: ahead(40_000) } : null,
      client: { name: 'dsh-mothership-plugin', version: '0.2.2' },
      health: mode === 'disabled' ? null : { reportedAt: at((1 + (i % 3)) * MIN), plugin: '0.2.2', dsh: '0.2.1', dsBot: '0.4.3', binding: 'bound', wakeups1h: (i * 3) % 11, failures1h: mode === 'quarantine' ? 7 : i % 6 === 0 ? 1 : 0 }
    })
    if (online) state.presence[id] = [{ instance: `host-${id}`, from: at((1 + i) * 20 * MIN), to: null, endReason: null }]
    if (mode === 'kill') state.kill.bots.push({ target: id, reason: '行为异常，先停一下', by: 'lilei', at: at(20 * MIN) })
    if (mode === 'quarantine') state.kill.bots.push({ target: id, reason: '5 分钟内发了 40 条消息，疑似刷屏', by: 'system', at: at(8 * MIN) })
    if (pending === 'role') state.roleRequests.push({ id: `RR-s${i}`, botId: id, reason: '换了岗位', toRole: 'backend', status: 'pending', createdAt: at(10 * MIN), decidedBy: null, decidedAt: null, decisionReason: null })
    if (pending === 'memory') state.proposals.push({ id: `TMP-s${i}`, space: 'team', op: 'add', key: null, topic: '测试约定', text: '提测前先跑一遍冒烟用例。', by: `bot:${id}`, sourceKind: 'bot', via: id, localRef: null, status: 'pending', reason: null, decidedBy: null, decidedAt: null, createdAt: at(15 * MIN) })
    if (pending === 'device')
      state.devices.push({ userCode: `ZZ${i}K-77PQ`, clientName: 'dsh-mothership-plugin', clientVersion: '0.2.2', localBotId: id, displayName: `换电脑的 ${id}`, description: '', avatar: null, role: null, wantBotId: id, remote: '127.0.0.1', createdAt: at(4 * MIN), expiresAt: ahead(56 * MIN), status: 'pending', decidedBy: null, decidedAt: null, botId: null })
  })
  for (const b of state.bots) if (b.avatar === 'data:image/svg+xml,') b.avatar = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#7a5cc9"/><circle cx="16" cy="13" r="6" fill="#fff"/><rect x="7" y="21" width="18" height="8" rx="4" fill="#fff"/></svg>`)}`
}

/**
 * 「加入申请」演示数据：直接申请的（中文名 / 英文名）、来自要批准的群邀请的，和一条多人邀请（已用 2 个名额，其中一个等着批准）。
 * 只在 `startFakeAdmin({ applications: true })`（命令行 `--applications`）时才加，默认的示例数据和测试不受影响。
 */
export function buildApplyDemo(nowMs) {
  const at = ago => new Date(nowMs - ago).toISOString()
  const ahead = ms => new Date(nowMs + ms).toISOString()
  const MIN = 60_000
  const HOUR = 3_600_000
  const base = { clientName: 'dsh-mothership-plugin', clientVersion: '0.4.0', description: null, avatar: null, wantBotId: null, remote: '192.168.1.23', status: 'pending', decidedBy: null, decidedAt: null, botId: null, mode: 'apply', denyReason: null }
  const devices = [
    { ...base, userCode: 'ZQ4R-7KMD', localBotId: 'local-1', displayName: '赵六的助手', applicantName: '赵六', machine: '赵六的 MacBook Pro', role: 'frontend', inviteId: null, createdAt: at(12 * MIN), expiresAt: ahead(23 * HOUR + 48 * MIN) },
    { ...base, userCode: 'CJ9W-3NBX', localBotId: 'local-1', displayName: 'Alice 的 DS Bot', applicantName: 'Alice Smith', machine: 'alice-thinkpad', role: null, inviteId: null, createdAt: at(2 * HOUR), expiresAt: ahead(22 * HOUR) },
    { ...base, userCode: 'MV6T-2PQE', localBotId: 'invite-INV-demo01', displayName: '孙七的助手', applicantName: '孙七', machine: null, role: 'backend', inviteId: 'INV-demo01', remote: '192.168.1.41', createdAt: at(25 * MIN), expiresAt: ahead(23 * HOUR + 35 * MIN) },
    { ...base, userCode: 'HD8A-5RYU', localBotId: 'local-1', displayName: '路人的助手', applicantName: '路人甲', machine: '未知的电脑', role: null, inviteId: null, status: 'denied', decidedBy: 'lilei', decidedAt: at(3 * HOUR), denyReason: '不认识你，请先联系李雷', createdAt: at(4 * HOUR), expiresAt: ahead(20 * HOUR) }
  ]
  const invites = [
    {
      id: 'INV-demo01', codeHash: 'demo', owner: '', ownerName: null, botId: '', role: 'backend', trust: 'local', note: '后端组新同事', createdBy: 'lilei', createdAt: at(30 * MIN), expiresAt: ahead(71 * HOUR + 30 * MIN),
      usedAt: at(25 * MIN), usedBotId: null, revokedAt: null, revokedBy: null, maxUses: 5, useCount: 2, requireApproval: true,
      uses: [
        { personName: '钱八', botId: 'qian-bot', usedAt: at(28 * MIN), deviceRequestId: 'ZZZZ-0001' },
        { personName: '孙七', botId: null, usedAt: at(25 * MIN), deviceRequestId: 'MV6T-2PQE' }
      ]
    }
  ]
  return { devices, invites }
}

/**
 * 会话日志的示例数据：三位成员这两周里对自己 bot 打的字（假的），和两份周报（一份 AI 总结、一份统计摘要）。
 * 其中一条里带 HTML 标签，用来确认页面只把它当文字显示。
 */
export function buildPromptDemo(nowMs) {
  const DAY = 24 * HOUR
  const at = ago => new Date(nowMs - ago).toISOString()
  const rows = [
    ['lilei', 'li-dev', 'c-li-1', 1, 6 * DAY + 3 * HOUR, '帮我看看这个迁移脚本有没有问题'],
    ['lilei', 'li-dev', 'c-li-1', 2, 6 * DAY + 2 * HOUR, '迁移脚本需要回滚步骤吗？怎么写比较稳'],
    ['lilei', 'li-dev', 'c-li-1', 3, 4 * DAY, '把 <b>订单表</b> 的索引方案列出来，别忘了 100% 覆盖的测试'],
    ['lilei', 'li-dev', 'c-li-2', 1, 1 * DAY + 2 * HOUR, '今天的评审意见帮我整理成三条'],
    ['zhangsan', 'zhang-design', 'c-zh-1', 1, 5 * DAY, '写一份设计评审模板'],
    ['zhangsan', 'zhang-design', 'c-zh-1', 2, 2 * DAY, '登录页的按钮颜色对比度够吗'],
    ['wangwu', 'wang-req', 'c-wa-1', 1, 3 * DAY, '把这个需求拆成可以验收的小条目'],
    ['wangwu', 'wang-req', 'c-wa-1', 2, 2 * HOUR, '周五之前要给客户的需求说明，帮我列提纲']
  ].map(([owner, botId, conversation, seq, ago, text], i) => ({ id: i + 1, owner, botId, conversation, seq, at: at(ago), text, role: 'user', sessionId: conversation === 'c-wa-1' ? null : conversation, tools: null })) // c-wa-1 是老插件上传的：没有 sessionId，按 conversation 聚合
  // AI 的回复（精简版）：seq 和这一轮开头那条人的话相同，时间在它之后；其中一条带 HTML 标签，用来确认页面只把它当文字显示
  const replies = [
    ['lilei', 'li-dev', 'c-li-1', 1, 6 * DAY + 3 * HOUR - 40_000, '脚本整体没问题。建议在第 3 步前加一个回滚检查。', null],
    ['lilei', 'li-dev', 'c-li-1', 2, 6 * DAY + 2 * HOUR - 30_000, '回滚步骤可以这样写：先备份旧表，再重命名，最后校验行数。', 'Read×2, Edit×1'],
    ['lilei', 'li-dev', 'c-li-1', 3, 4 * DAY - 90_000, '索引方案如下：<script>alert(1)</script> 先建联合索引，再看慢查询。', 'Bash×3, Read×1'],
    ['lilei', 'li-dev', 'c-li-2', 1, 1 * DAY + 2 * HOUR - 20_000, '评审意见整理为三条：接口兼容、回滚方案、监控指标。', null],
    ['zhangsan', 'zhang-design', 'c-zh-1', 1, 5 * DAY - 60_000, '模板包含背景、方案、风险、验收四部分。', 'Write×1']
  ].map(([owner, botId, conversation, seq, ago, text, tools], i) => ({ id: rows.length + i + 1, owner, botId, conversation, seq, at: at(ago), text, role: 'assistant', sessionId: conversation, tools }))
  rows.push(...replies)
  const monday = weeksAgo => {
    const d = new Date(nowMs)
    const back = (d.getDay() + 6) % 7
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back - 7 * weeksAgo)
  }
  const key = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const week = (weeksAgo, method, overview, people) => {
    const start = monday(weeksAgo)
    return { week: key(start), weekStart: start.toISOString(), weekEnd: new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7).toISOString(), method, promptCount: people.reduce((n, p) => n + p.count, 0), createdAt: new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7, 8).toISOString(), overview, people }
  }
  const summaries = [
    week(1, 'ai', '全队这周主要在做数据库迁移和设计评审：开发在打磨迁移脚本和回滚方案，设计在整理评审模板，需求在拆分验收条目。', [
      { owner: 'lilei', ownerName: 'lilei', count: 5, activeDays: 3, summary: '【这周主要在做什么】推进订单表的迁移脚本。【问了哪些问题】迁移脚本要不要回滚步骤、索引方案怎么列。' },
      { owner: 'zhangsan', ownerName: 'zhangsan', count: 2, activeDays: 2, summary: '【这周主要在做什么】整理设计评审模板。【问了哪些问题】登录页按钮颜色的对比度。' }
    ]),
    week(2, 'stats', '本周共 4 条会话日志，来自 2 人；最活跃的是 lilei（3 条、2 天）。', [
      { owner: 'lilei', ownerName: 'lilei', count: 3, activeDays: 2, summary: '共 3 条，活跃 2 天；高频词：脚本、迁移；最近：「帮我看看这个脚本」「迁移要注意什么」' },
      { owner: 'wangwu', ownerName: 'wangwu', count: 1, activeDays: 1, summary: '共 1 条，活跃 1 天；最近：「把这个需求拆开」' }
    ])
  ]
  return { prompts: rows, summaries }
}

/**
 * 看板（任务看板）示例数据，形状按方案 3.1 / 3.3 / 3.4：卡片 + 每张卡的时间线。
 * 覆盖 7 种 status.kind 和 5 个阶段；「等人确认」的三张卡指向共享空间里真有的草稿文件，
 * 假接口在文件被确认以后会把卡片转成「进行中」（见 fake-admin.mjs 的 workItemView）。
 * 另有 12 张完成的卡，用来看「完成列只显示最近 10 张」。
 */
export function buildWorkItems(nowMs, { relay = false } = {}) {
  const at = ago => new Date(nowMs - ago).toISOString()
  const li = { kind: 'bot', id: 'li-dev', role: 'backend', ownerName: '李雷', online: true }
  const zhang = { kind: 'bot', id: 'zhang-design', role: 'ui-design', ownerName: '张三', online: true, clientKind: 'claude-code' }
  const wang = { kind: 'bot', id: 'wang-req', role: 'product', ownerName: '王五', online: false }
  const review = { kind: 'bot', id: 'review-1', role: 'review', ownerName: '李雷', online: true }
  const partner = { kind: 'bot', id: 'partner-x', role: 'frontend', ownerName: 'acme', online: false }
  const none = { requirement: null, design: null, plan: null, mr: null, review: null, merge: null, deploy: null, test: null }
  const e = (ago, kind, actor, summary, ref) => ({ at: at(ago), kind, actor, summary, ...(ref ? { ref } : {}) })
  const bot = id => ({ kind: 'bot', id })
  const person = id => ({ kind: 'person', id })
  const card = (workItem, title, stage, status, assignee, ago, extra = {}) => ({
    workItem, project: 'pilot', title, stage, status: { reason: '', action: null, waitingFor: null, ...status }, assignee,
    participants: [{ id: 'wang-req', kind: 'bot', roles: ['product'] }], round: 1, artifacts: { ...none }, relay: null, handoff: null, updatedAt: at(ago), manual: false, source: null, kind: null, externalId: null, externalUrl: null, adminUrl: null, repo: null, reported: null, waitingOn: [], liveAt: null, liveBy: null, ...extra
  })

  const cards = [
    card('REQ-0012', '导出功能需求', 'requirement',
      { kind: 'waiting_human', label: '需求 v1 待确认', reason: '王五的需求 bot 已提交需求，等你确认后才会交给设计', since: at(9 * MIN), action: { type: 'confirm', ref: 'REQ-0012/requirement@v1' }, waitingFor: 'confirm' },
      wang, 9 * MIN, { artifacts: { ...none, requirement: 'REQ-0012/requirement@v1(待确认)' } }),
    card('REQ-0016', '会员到期提醒', 'requirement',
      { kind: 'active', label: '需求整理中', reason: '王五的需求 bot 正在和你的同事核对细节', since: at(40 * MIN) },
      wang, 12 * MIN, { handoff: { id: 'HO-REQ-0016-1', state: 'in_progress' } }),
    card('REQ-0021', '旧版导出入口下线', 'requirement',
      { kind: 'cancelled', label: '已取消', reason: '产品调整，这个入口不下线了', since: at(2 * HOUR) },
      wang, 2 * HOUR),
    card('REQ-0011', '报告页改版：趋势图、导出入口、空状态', 'design',
      { kind: 'waiting_human', label: '设计 v1 待确认', reason: '张三的设计 bot 已提交设计稿，等你确认', since: at(15 * MIN), action: { type: 'confirm', ref: 'REQ-0011/design@v1' }, waitingFor: 'confirm' },
      zhang, 15 * MIN, { artifacts: { ...none, requirement: 'REQ-0011/requirement@v1(已确认)', design: 'REQ-0011/design@v1(待确认)' } }),
    card('REQ-0013', '登录页扫码失败的提示文案', 'design',
      { kind: 'clarifying', label: '设计问了需求', reason: '张三的设计 bot 问了王五的需求 bot：失败时要不要显示重试次数？已等 14 分钟', since: at(14 * MIN) },
      zhang, 14 * MIN, { handoff: { id: 'HO-REQ-0013-2', state: 'in_progress' } }),
    card('REQ-0014', '设置页暗色模式', 'design',
      { kind: 'stuck', label: '被紧急停止', reason: '被紧急停止：设计 bot 在排查异常，先停一下', since: at(3 * HOUR) },
      zhang, 3 * HOUR, { handoff: { id: 'HO-REQ-0014-2', state: 'in_progress' } }),
    card('REQ-0017', '销量趋势图配色', 'design',
      { kind: 'active', label: '设计进行中', reason: '', since: at(25 * MIN) },
      zhang, 5 * MIN, { handoff: { id: 'HO-REQ-0017-2', state: 'in_progress' } }),
    card('BUG-3454', 'iOS 15 打开报告页白屏', 'dev',
      { kind: 'waiting_human', label: '方案 v1 待确认', reason: '排查方案是你写的，确认后交给开发', since: at(140 * MIN), action: { type: 'confirm', ref: 'BUG-3454/plan@v1' }, waitingFor: 'confirm' },
      li, 140 * MIN, { artifacts: { ...none, plan: 'BUG-3454/plan@v1(待确认)' } }),
    card('REQ-0009', '体征数据同步失败后的重试', 'dev',
      { kind: 'stuck', label: 'bot 间往来被熔断', reason: '李雷的开发 bot 和张三的设计 bot 在这个工作项上互发 6 条消息，母舰已暂停往来，请你介入', since: at(83 * MIN) },
      li, 80 * MIN, { handoff: { id: 'H-0004', state: 'blocked' }, artifacts: { ...none, requirement: 'REQ-0009/requirement@v1(已确认)', design: 'REQ-0009/design@v1(已确认)' } }),
    card('REQ-0015', '合作方接入的前端组件库升级', 'dev',
      { kind: 'stuck', label: '承办 bot 离线', reason: '合作方的开发 bot 已离线 26 小时，交接一直没人领取', since: at(26 * HOUR) },
      partner, 26 * HOUR, { handoff: { id: 'HO-REQ-0015-3', state: 'routed' } }),
    card('REQ-0018', '报告导出为 PDF', 'dev',
      { kind: 'active', label: '开发进行中', reason: '', since: at(5 * HOUR) },
      li, 20 * MIN, { manual: true, handoff: { id: 'HO-REQ-0018-3', state: 'in_progress' }, artifacts: { ...none, requirement: 'REQ-0018/requirement@v2(已确认)', design: 'REQ-0018/design@v1(已确认)', plan: 'REQ-0018/plan@v1(已确认)' } }),
    card('REQ-0020', '体检报告分享链接', 'dev',
      { kind: 'failed', label: '失败', reason: '构建一直不过，已重试 3 轮，交接标记为失败', since: at(6 * HOUR) },
      li, 6 * HOUR, { round: 3 }),
    card('REQ-0008', '库存提醒阈值可配置', 'review',
      { kind: 'waiting_human', label: '审核已通过，等人下合并命令', reason: '审核 bot 的结论是 pass，MR !140 还没合并', since: at(6 * MIN), waitingFor: 'merge' },
      review, 6 * MIN, { handoff: { id: 'H-0002', state: 'done' }, artifacts: { ...none, requirement: 'REQ-0008/requirement@v2(已确认)', design: 'REQ-0008/design@v1(已确认)', mr: 'REQ-0008/mr@v1', review: 'REQ-0008/review@v1(pass)' } }),
    card('REQ-0019', '消息列表的未读角标', 'review',
      { kind: 'active', label: '审核中', reason: '', since: at(18 * MIN) },
      review, 18 * MIN, { handoff: { id: 'HO-REQ-0019-4', state: 'in_review' }, artifacts: { ...none, mr: 'REQ-0019/mr@v1' } }),
    ...(relay ? relayCards() : []),
    ...Array.from({ length: 12 }, (_, i) => {
      const n = 101 + i
      const names = ['登录页改版', '导出 CSV', '设置页分组', '体征卡片动效', '消息已读回执', '搜索联想', '头像裁剪', '多语言切换', '日报邮件', '权限矩阵', '数据看板缓存', '启动页提速']
      return card(`REQ-0${n}`, names[i], 'done',
        { kind: 'done', label: '已合并', reason: `MR !${100 + i} 已合并`, since: at((i + 1) * 5 * HOUR) },
        i % 2 ? zhang : li, (i + 1) * 5 * HOUR, { artifacts: { ...none, requirement: `REQ-0${n}/requirement@v1(已确认)`, merge: `REQ-0${n}/merge@v1` } })
    })
  ]
  /** 接力仓库的两张示例卡（startFakeAdmin({ relay: true }) 时才有）：合并关卡等人确认、测试进行中。 */
  function relayCards() {
    return [
    card('REQ-0030', '库存数值保存后显示旧值', 'merge_deploy',
      { kind: 'waiting_human', label: '合并关卡 GT-REQ-0030-1 待确认', reason: '审核已通过，等人确认合并到 dev-test（提交 a1b2c3d4）', since: at(4 * MIN), action: { type: 'gate', ref: 'GT-REQ-0030-1', id: 'GT-REQ-0030-1', kind: 'merge' }, waitingFor: 'gate' },
      review, 4 * MIN, { handoff: { id: 'HO-REQ-0030-2', state: 'done' }, relay: { step: 'merge_gate', label: '合并关卡待确认', env: 'test', gate: 'GT-REQ-0030-1' }, artifacts: { ...none, mr: 'REQ-0030/mr@v1', review: 'REQ-0030/review@v1' } }),
    card('REQ-0031', '登录页扫码失败的提示', 'test',
      { kind: 'active', label: '测试服务 · 进行中', reason: '交接 HO-REQ-0031-5（第 2 轮）派给测试服务，当前进行中', since: at(7 * MIN) },
      { kind: 'service', id: 'test-bot', role: 'test', ownerName: null, online: null }, 7 * MIN, { round: 2, handoff: { id: 'HO-REQ-0031-5', state: 'in_progress' }, relay: { step: 'test', label: '测试中', env: 'test', gate: null }, artifacts: { ...none, mr: 'REQ-0031/mr@v2', deploy: 'REQ-0031/deploy@v2' } }),
    card('REQ-0032', '设置页保存按钮文案', 'done',
      { kind: 'done', label: '测试环境已验收', reason: '端到端测试通过，负责人已收到通知；上线由人按现有流程做', since: at(20 * MIN) },
      { kind: 'service', id: 'test-bot', role: 'test', ownerName: null, online: null }, 20 * MIN, { handoff: { id: 'HO-REQ-0032-4', state: 'done' }, relay: { step: 'done', label: '测试环境已验收', env: 'test', gate: null }, artifacts: { ...none, mr: 'REQ-0032/mr@v1', test: 'REQ-0032/test@v1' }, finishedAt: at(20 * MIN) }),
    card('REQ-0033', '消息列表加搜索', 'merge_deploy',
      { kind: 'active', label: '部署 · 排队等 test 环境', reason: '交接 HO-REQ-0033-3 在排队：测试环境同一时间只部署测试一个工作项，轮到它会自动开始', since: at(3 * MIN) },
      { kind: 'service', id: 'role:deploy', role: 'deploy', ownerName: null, online: null }, 3 * MIN, { handoff: { id: 'HO-REQ-0033-3', state: 'new' }, relay: { step: 'deploy', label: '部署 · 排队等 test 环境', env: 'test', gate: null }, artifacts: { ...none, mr: 'REQ-0033/mr@v1', merge: 'REQ-0033/merge@v1' } }),
    card('REQ-0034', '导出 CSV 编码问题', 'test',
      { kind: 'waiting_human', label: '等人处理：端到端测试已不通过 3 轮', reason: '接力停在「测试」：端到端测试已不通过 3 轮（上限 3 轮），停止自动循环，转人工', since: at(9 * MIN), waitingFor: 'human' },
      { kind: 'person', id: 'lilei', role: null, ownerName: '李雷', online: null }, 9 * MIN, { round: 3, handoff: { id: 'HO-REQ-0034-12', state: 'routed' }, relay: { step: 'human', label: '转人处理（测试）', env: 'test', gate: null }, artifacts: { ...none, mr: 'REQ-0034/mr@v3', test: 'REQ-0034/test@v3' } })
    ]
  }

  const timelines = {
    'REQ-0012': [e(12 * MIN, 'handoff.create', person('lilei'), '发起需求整理'), e(9 * MIN, 'artifact.put', bot('wang-req'), '提交需求 v1（链接文件，附内容副本）', 'REQ-0012/requirement@v1')],
    'REQ-0011': [e(60 * MIN, 'artifact.confirm', person('lilei'), '确认需求 v1', 'REQ-0011/requirement@v1'), e(58 * MIN, 'route.decision', bot('-'), '规则表选了设计 bot：张三的设计 bot'), e(57 * MIN, 'handoff.create', bot('-'), '自动开棒：交给设计环节'), e(40 * MIN, 'wake.reported', bot('zhang-design'), '开始处理', 'HO-REQ-0011-1'), e(22 * MIN, 'wake.reported', bot('zhang-design'), '等待批准：要确认设计稿里的配色', 'HO-REQ-0011-1'), e(15 * MIN, 'artifact.put', bot('zhang-design'), '提交设计 v1（链接文件）', 'REQ-0011/design@v1'), e(14 * MIN, 'wake.reported', bot('zhang-design'), '处理完成', 'HO-REQ-0011-1')],
    'BUG-3454': [e(150 * MIN, 'handoff.create', bot('wang-req'), 'Bug 触发修复'), e(140 * MIN, 'artifact.put', person('lilei'), '写下排查计划 v1', 'BUG-3454/plan@v1')],
    'REQ-0009': [
      e(300 * MIN, 'artifact.put', bot('wang-req'), '提交需求 v1', 'REQ-0009/requirement@v1'),
      e(295 * MIN, 'artifact.confirm', person('lilei'), '确认需求 v1', 'REQ-0009/requirement@v1'),
      e(290 * MIN, 'handoff.create', bot('-'), '自动开棒：交给设计环节', undefined),
      e(200 * MIN, 'artifact.put', bot('zhang-design'), '提交设计 v1', 'REQ-0009/design@v1'),
      e(195 * MIN, 'artifact.confirm', person('lilei'), '确认设计 v1', 'REQ-0009/design@v1'),
      e(190 * MIN, 'handoff.create', bot('-'), '自动开棒：交给开发环节'),
      e(120 * MIN, 'message', bot('li-dev'), 'li-dev → zhang-design：问询（元数据，不含正文）'),
      e(110 * MIN, 'message', bot('zhang-design'), 'zhang-design → li-dev：回答（元数据，不含正文）'),
      e(90 * MIN, 'handoff.transition', bot('li-dev'), '进行中 → 受阻：等设计澄清切图尺寸'),
      e(83 * MIN, 'breaker.open', bot('-'), 'li-dev 和 zhang-design 互发 6 条，熔断')
    ],
    'REQ-0008': [
      e(330 * MIN, 'artifact.put', bot('wang-req'), '提交需求 v1', 'REQ-0008/requirement@v1'),
      e(325 * MIN, 'artifact.confirm', person('lilei'), '确认需求 v1', 'REQ-0008/requirement@v1'),
      e(310 * MIN, 'artifact.put', bot('wang-req'), '提交需求 v2', 'REQ-0008/requirement@v2'),
      e(305 * MIN, 'artifact.confirm', person('lilei'), '确认需求 v2', 'REQ-0008/requirement@v2'),
      e(305 * MIN, 'artifact.supersede', bot('-'), '需求 v1 变成旧版本', 'REQ-0008/requirement@v1'),
      e(300 * MIN, 'handoff.create', person('lilei'), '发起设计', undefined),
      e(210 * MIN, 'artifact.put', bot('zhang-design'), '提交设计 v1', 'REQ-0008/design@v1'),
      e(200 * MIN, 'artifact.confirm', person('lilei'), '确认设计 v1', 'REQ-0008/design@v1'),
      e(200 * MIN, 'handoff.create', bot('zhang-design'), '设计完成，交给开发'),
      e(36 * MIN, 'artifact.put', bot('li-dev'), '提交 MR !140', 'REQ-0008/mr@v1'),
      e(35 * MIN, 'handoff.transition', bot('li-dev'), '进行中 → 待评审'),
      e(8 * MIN, 'artifact.put', bot('review-1'), '审核结论：pass', 'REQ-0008/review@v1')
    ]
  }
  return { cards, timelines }
}


/**
 * 接力实况图示例（形状同真接口的 `relay/live` 的 items 和 `work-items/:id` 的 relayGraph，见 API.md「接力实况」）：
 * REQ-0030 顺向走到合并关卡等人确认；REQ-0031 测试打回一次、新提交后重新走到测试（打回再顺向）；REQ-0032 顺向全绿已验收；
 * REQ-0033 部署排队等环境锁；REQ-0034 测试连续 3 轮不过转人。时间都是相对 nowMs 的，页面一打开就是「刚刚发生」。
 */
export function buildRelayGraphs(nowMs) {
  const MIN = 60_000
  const at = ago => new Date(nowMs - ago).toISOString()
  const IDS = ['dev', 'review', 'merge_gate', 'merge', 'deploy_gate', 'deploy', 'test', 'done']
  const KIND = { merge_gate: 'gate', deploy_gate: 'gate', done: 'end' }
  const WHO = {
    dev: { kind: 'bot', id: 'li-dev', label: 'li-dev' },
    review: { kind: 'bot', id: 'review-1', label: 'review-1' },
    merge: { kind: 'service', id: 'merge-bot', label: 'merge-bot' },
    deploy: { kind: 'service', id: 'deploy-bot', label: 'deploy-bot' },
    test: { kind: 'service', id: 'test-bot', label: 'test-bot' },
    owner: { kind: 'person', id: 'lilei', label: 'lilei' },
    auto: { kind: 'system', id: 'auto', label: '自动' }
  }
  /** spec: [状态, 开始距今, 结束距今 | null, 附加]；没给的点 = 没到。 */
  const nodes = (wi, spec) =>
    IDS.map(id => {
      const [state = 'not_reached', start = null, end = null, extra = {}] = spec[id] ?? []
      const live = ['in_progress', 'waiting_human', 'queued'].includes(state)
      const startedAt = start === null ? null : at(start)
      const endedAt = end === null ? null : at(end)
      const durationMs = state === 'not_reached' || start === null ? null : end !== null ? start - end : live ? start : null
      const who = extra.who ?? (id === 'merge_gate' || id === 'deploy_gate' ? WHO.owner : WHO[id] ?? null)
      return { id, kind: KIND[id] ?? 'step', state, assignee: state === 'not_reached' ? null : who, startedAt, endedAt, durationMs, artifacts: extra.artifacts ?? [], gate: extra.gate ?? null, note: extra.note ?? null }
    })
  const forward = ns =>
    ns.slice(0, -1).map((a, i) => {
      const b = ns[i + 1]
      const state = b.state === 'passed' || b.state === 'failed' ? 'done' : a.state === 'passed' && ['in_progress', 'waiting_human', 'queued'].includes(b.state) ? 'active' : 'pending'
      return { from: a.id, to: b.id, kind: 'forward', state }
    })
  const bounce = (from, round, maxRounds, reason, ago, extra = {}) => ({ from, to: 'dev', kind: 'bounce', state: 'done', round, maxRounds, reason, at: at(ago), loop: from, ...extra })
  const run = (wi, sha, spec, extraEdges = [], superseded = false) => {
    const ns = nodes(wi, spec)
    return { sha, superseded, startedAt: ns[0].startedAt, nodes: ns, edges: [...forward(ns), ...extraEdges] }
  }
  const graph = (wi, title, current, p) => ({
    ...current,
    workItem: wi, title, repo: 'Toy/relay-toy', env: 'test', owner: 'lilei', round: p.round ?? 1, maxRounds: 3, limits: { review: 3, test: 3 },
    state: p.state, human: p.human ?? null, lock: p.lock ?? { env: 'test', heldBy: null, step: null, since: null, queuePosition: null },
    finishedAt: p.finishedAt ?? null, updatedAt: p.updatedAt, earlier: p.earlier ?? []
  })
  const mrOf = wi => [`${wi}/mr@v1`]
  const free = { env: 'test', heldBy: null, step: null, since: null, queuePosition: null }

  // 顺向，停在合并关卡等人确认
  const r30 = run('REQ-0030', 'a1b2c3d4e5f60718', {
    dev: ['passed', 22 * MIN, 12 * MIN, { artifacts: ['REQ-0030/mr@v1'] }],
    review: ['passed', 12 * MIN, 4 * MIN, { artifacts: ['REQ-0030/review@v1'] }],
    merge_gate: ['waiting_human', 4 * MIN, null, { gate: 'GT-REQ-0030-1', note: '等你确认', artifacts: ['REQ-0030/review@v1'] }]
  })
  const g30 = graph('REQ-0030', '库存数值保存后显示旧值', r30, { state: 'waiting_human', updatedAt: at(4 * MIN), lock: free })

  // 打回再顺向：第 1 次测试没过 → 退回开发 → 新提交 → 重新走到测试（进行中）
  const lock31 = { env: 'test', heldBy: 'REQ-0031', step: 'test', since: at(7 * MIN), queuePosition: null }
  const first31 = run('REQ-0031', '0123456789abcdef', {
    dev: ['passed', 90 * MIN, 62 * MIN, { artifacts: ['REQ-0031/mr@v1'] }],
    review: ['passed', 62 * MIN, 55 * MIN, { artifacts: ['REQ-0031/review@v1'] }],
    merge_gate: ['passed', 55 * MIN, 50 * MIN, { gate: 'GT-REQ-0031-1', note: '已确认' }],
    merge: ['passed', 50 * MIN, 48 * MIN, { artifacts: ['REQ-0031/merge@v1'] }],
    deploy_gate: ['passed', 48 * MIN, 48 * MIN, { gate: 'GT-REQ-0031-2', note: '按设置自动放行', who: WHO.auto }],
    deploy: ['passed', 48 * MIN, 42 * MIN, { artifacts: ['REQ-0031/deploy@v1'] }],
    test: ['failed', 42 * MIN, 38 * MIN, { artifacts: ['REQ-0031/test@v1'] }]
  }, [bounce('test', 1, 3, '登录页扫码按钮点了没反应', 38 * MIN)], true)
  const cur31 = run('REQ-0031', 'f6e5d4c3b2a10987', {
    dev: ['passed', 38 * MIN, 30 * MIN, { artifacts: ['REQ-0031/mr@v2'] }],
    review: ['passed', 30 * MIN, 24 * MIN, { artifacts: ['REQ-0031/review@v2'] }],
    merge_gate: ['passed', 24 * MIN, 20 * MIN, { gate: 'GT-REQ-0031-3', note: '已确认' }],
    merge: ['passed', 20 * MIN, 18 * MIN, { artifacts: ['REQ-0031/merge@v2'] }],
    deploy_gate: ['passed', 18 * MIN, 18 * MIN, { gate: 'GT-REQ-0031-4', note: '按设置自动放行', who: WHO.auto }],
    deploy: ['passed', 18 * MIN, 7 * MIN, { artifacts: ['REQ-0031/deploy@v2'] }],
    test: ['in_progress', 7 * MIN, null, { artifacts: [] }]
  }, [bounce('test', 1, 3, '登录页扫码按钮点了没反应', 38 * MIN)])
  const g31 = graph('REQ-0031', '登录页扫码失败的提示', cur31, { state: 'running', round: 2, updatedAt: at(7 * MIN), lock: lock31, earlier: [first31] })

  // 顺向全绿，已验收
  const r32 = run('REQ-0032', '1111222233334444', {
    dev: ['passed', 50 * MIN, 44 * MIN, { artifacts: ['REQ-0032/mr@v1'] }],
    review: ['passed', 44 * MIN, 40 * MIN, { artifacts: ['REQ-0032/review@v1'] }],
    merge_gate: ['passed', 40 * MIN, 36 * MIN, { gate: 'GT-REQ-0032-1', note: '已确认' }],
    merge: ['passed', 36 * MIN, 35 * MIN, { artifacts: ['REQ-0032/merge@v1'] }],
    deploy_gate: ['passed', 35 * MIN, 35 * MIN, { gate: 'GT-REQ-0032-2', note: '按设置自动放行', who: WHO.auto }],
    deploy: ['passed', 35 * MIN, 24 * MIN, { artifacts: ['REQ-0032/deploy@v1'] }],
    test: ['passed', 24 * MIN, 20 * MIN, { artifacts: ['REQ-0032/test@v1'] }],
    done: ['passed', 20 * MIN, 20 * MIN]
  })
  const g32 = graph('REQ-0032', '设置页保存按钮文案', r32, { state: 'done', updatedAt: at(20 * MIN), finishedAt: at(20 * MIN), lock: free })

  // 排队等环境锁（REQ-0031 的测试占着）
  const r33 = run('REQ-0033', '5555666677778888', {
    dev: ['passed', 20 * MIN, 14 * MIN, { artifacts: ['REQ-0033/mr@v1'] }],
    review: ['passed', 14 * MIN, 8 * MIN, { artifacts: ['REQ-0033/review@v1'] }],
    merge_gate: ['passed', 8 * MIN, 5 * MIN, { gate: 'GT-REQ-0033-1', note: '已确认' }],
    merge: ['passed', 5 * MIN, 3 * MIN, { artifacts: ['REQ-0033/merge@v1'] }],
    deploy_gate: ['passed', 3 * MIN, 3 * MIN, { gate: 'GT-REQ-0033-2', note: '按设置自动放行', who: WHO.auto }],
    deploy: ['queued', 3 * MIN, null, { note: '排队等环境锁' }]
  })
  const g33 = graph('REQ-0033', '消息列表加搜索', r33, { state: 'queued', updatedAt: at(3 * MIN), lock: { ...lock31, queuePosition: 1 } })

  // 测试连续 3 轮不过，转人
  const failedRun = (n, sha, ago) => run('REQ-0034', sha, {
    dev: ['passed', ago + 30 * MIN, ago + 22 * MIN, { artifacts: [`REQ-0034/mr@v${n}`] }],
    review: ['passed', ago + 22 * MIN, ago + 17 * MIN],
    merge_gate: ['passed', ago + 17 * MIN, ago + 15 * MIN, { gate: `GT-REQ-0034-${n * 2 - 1}`, note: '已确认' }],
    merge: ['passed', ago + 15 * MIN, ago + 13 * MIN],
    deploy_gate: ['passed', ago + 13 * MIN, ago + 13 * MIN, { note: '按设置自动放行', who: WHO.auto }],
    deploy: ['passed', ago + 13 * MIN, ago + 6 * MIN],
    test: ['failed', ago + 6 * MIN, ago, { artifacts: [`REQ-0034/test@v${n}`] }]
  }, [bounce('test', n, 3, ['保存无效', '保存后刷新丢失', '保存报 500'][n - 1], ago)], n < 3)
  const e1 = failedRun(1, 'aaaa000000000001', 160 * MIN)
  const e2 = failedRun(2, 'aaaa000000000002', 90 * MIN)
  const cur34 = failedRun(3, 'aaaa000000000003', 9 * MIN)
  cur34.nodes[0] = { ...cur34.nodes[0], state: 'waiting_human', assignee: WHO.owner, note: '转人：端到端测试已不通过 3 轮（上限 3 轮），停止自动循环，转人工', durationMs: 9 * MIN }
  cur34.edges = [...cur34.edges.filter(x => x.kind === 'forward'), bounce('test', 1, 3, '保存无效', 160 * MIN), bounce('test', 2, 3, '保存后刷新丢失', 90 * MIN), bounce('test', 3, 3, '端到端测试已不通过 3 轮（上限 3 轮），停止自动循环，转人工', 9 * MIN, { human: true })]
  const g34 = graph('REQ-0034', '导出 CSV 编码问题', cur34, { state: 'waiting_human', round: 3, updatedAt: at(9 * MIN), human: { step: 'test', reason: '端到端测试已不通过 3 轮（上限 3 轮），停止自动循环，转人工', since: at(9 * MIN) }, lock: free, earlier: [e1, e2] })

  return [g30, g31, g32, g33, g34]
}

/**
 * 接力工作项（REQ-0030～0034）的交接，和 buildRelayGraphs 里的链路对得上：
 * 0030 开发、审核都完成了，停在合并关卡；0031 测试打回一次，新提交重新走到测试；0032 全部完成；0033 部署在环境锁后面排队；0034 测试 3 轮不过转人。
 * 交接页按任务分组、接力的按开发提交分段，看这些最直观。
 */
export function buildRelayHandoffs(nowMs) {
  const MIN = 60_000
  const at = ago => new Date(nowMs - ago).toISOString()
  const owner = { kind: 'person', id: 'lilei' }
  const sys = { kind: 'service', id: 'relay' }
  const WHO = {
    dev: { kind: 'bot', id: 'li-dev', role: 'dev' },
    review: { kind: 'bot', id: 'review-1', role: 'review' },
    deploy: { kind: 'service', id: 'deploy-bot', role: 'deploy' },
    test: { kind: 'service', id: 'test-bot', role: 'test' },
    owner
  }
  const base = { repo: 'Toy/relay-toy', env: 'test', testBranch: 'dev-test' }
  /** [编号, 工作项, 步骤, 状态, 轮次, 提交, 创建距今, 最后更新距今, 最后一句原因, 附加] */
  const make = (no, wi, step, state, round, sha, created, updated, reason, extra = {}) => {
    const who = extra.assignee ?? WHO[step]
    const route = { from: 'new', to: 'routed', by: sys, reason: '接力：派给下一步', at: at(created - 1 * MIN), artifactRefs: [] }
    const tail = state === 'done' || state === 'failed' ? [{ from: 'in_progress', to: state, by: who.kind === 'person' ? owner : { kind: who.kind, id: who.id }, reason, at: at(updated), artifactRefs: extra.refs ?? [] }] : []
    const history = [{ from: null, to: 'new', by: sys, reason: extra.createReason ?? '接力：开新一步', at: at(created), artifactRefs: [] }]
    if (!extra.queued) history.push(route)
    if (!extra.queued && (state === 'in_progress' || tail.length)) history.push({ from: 'routed', to: 'in_progress', by: { kind: who.kind, id: who.id }, reason: '开始', at: at(created - 3 * MIN), artifactRefs: [] })
    history.push(...tail)
    return {
      id: `HO-${wi}-${no}`, project: 'pilot', workItem: wi, trigger: 'relay', createdAt: at(created), createdBy: sys, assignee: who, round, state, updatedAt: at(updated),
      history, artifactRefs: extra.refs ?? [],
      relay: { step, ...base, sha, mr: extra.mr ?? '!204', ...(extra.queued ? { queued: true } : {}), ...(extra.humanFor ? { humanFor: extra.humanFor } : {}) }
    }
  }
  const s30 = 'a1b2c3d4e5f60718'
  const s31a = '0123456789abcdef'
  const s31b = 'f6e5d4c3b2a10987'
  const s33 = '5555666677778888'
  const s34a = 'aaaa111122223333'
  const s34b = 'bbbb444455556666'
  const s34c = 'cccc777788889999'
  return [
    make(1, 'REQ-0030', 'dev', 'done', 1, s30, 22 * MIN, 12 * MIN, '实现完成，提交 MR !204', { refs: ['REQ-0030/mr@v1'] }),
    make(2, 'REQ-0030', 'review', 'done', 1, s30, 12 * MIN, 4 * MIN, '审核通过，没有阻塞问题', { refs: ['REQ-0030/review@v1'] }),
    make(1, 'REQ-0031', 'dev', 'done', 1, s31a, 90 * MIN, 62 * MIN, '实现完成，提交 MR !205', { refs: ['REQ-0031/mr@v1'] }),
    make(2, 'REQ-0031', 'review', 'done', 1, s31a, 62 * MIN, 55 * MIN, '审核通过', { refs: ['REQ-0031/review@v1'] }),
    make(3, 'REQ-0031', 'test', 'failed', 1, s31a, 42 * MIN, 38 * MIN, '登录页扫码按钮点了没反应', { refs: ['REQ-0031/test@v1'] }),
    make(4, 'REQ-0031', 'dev', 'done', 2, s31b, 38 * MIN, 30 * MIN, '修好扫码按钮，新提交', { refs: ['REQ-0031/mr@v2'], createReason: '接力：测试没过，退回开发（第 2 轮）' }),
    make(5, 'REQ-0031', 'test', 'in_progress', 2, s31b, 18 * MIN, 7 * MIN, '开始', { refs: [] }),
    make(1, 'REQ-0032', 'dev', 'done', 1, '1111222233334444', 50 * MIN, 44 * MIN, '实现完成', { refs: ['REQ-0032/mr@v1'] }),
    make(2, 'REQ-0032', 'review', 'done', 1, '1111222233334444', 44 * MIN, 40 * MIN, '审核通过', { refs: ['REQ-0032/review@v1'] }),
    make(4, 'REQ-0032', 'test', 'done', 1, '1111222233334444', 24 * MIN, 20 * MIN, '端到端测试通过', { refs: ['REQ-0032/test@v1'] }),
    make(1, 'REQ-0033', 'dev', 'done', 1, s33, 70 * MIN, 50 * MIN, '实现完成', { refs: ['REQ-0033/mr@v1'] }),
    make(3, 'REQ-0033', 'deploy', 'new', 1, s33, 3 * MIN, 3 * MIN, '排在 test 环境后面，轮到会自动开始', { queued: true, mr: '!206', createReason: '排在 test 环境后面，轮到会自动开始' }),
    make(1, 'REQ-0034', 'dev', 'done', 1, s34a, 240 * MIN, 200 * MIN, '实现完成', { refs: ['REQ-0034/mr@v1'] }),
    make(2, 'REQ-0034', 'test', 'failed', 1, s34a, 180 * MIN, 170 * MIN, 'CSV 里中文乱码', { refs: ['REQ-0034/test@v1'] }),
    make(5, 'REQ-0034', 'dev', 'done', 2, s34b, 168 * MIN, 120 * MIN, '改了编码', { refs: ['REQ-0034/mr@v2'] }),
    make(6, 'REQ-0034', 'test', 'failed', 2, s34b, 110 * MIN, 100 * MIN, 'Excel 打开仍然乱码', { refs: ['REQ-0034/test@v2'] }),
    make(9, 'REQ-0034', 'dev', 'done', 3, s34c, 98 * MIN, 40 * MIN, '加了 BOM', { refs: ['REQ-0034/mr@v3'] }),
    make(10, 'REQ-0034', 'test', 'failed', 3, s34c, 35 * MIN, 12 * MIN, '第 3 次仍有一列乱码', { refs: ['REQ-0034/test@v3'] }),
    make(12, 'REQ-0034', 'test', 'routed', 3, s34c, 10 * MIN, 9 * MIN, '端到端测试已不通过 3 轮（上限 3 轮），停止自动循环，转人工', { assignee: { kind: 'person', id: 'lilei' }, humanFor: '端到端测试已不通过 3 轮（上限 3 轮），停止自动循环，转人工' })
  ]
}

/** 接力示例（--relay）时多给收件箱几条：加入申请、接力验收、转人，看收件箱的分类和两栏用。 */
export function buildRelayInbox(nowMs) {
  const MIN = 60_000
  const at = ago => new Date(nowMs - ago).toISOString()
  const mk = (n, person, from, workItem, body, ago, read = false) => ({ id: `P-d${n}`, person, from, kind: 'notify', workItem, body, createdAt: at(ago), read, readAt: read ? at(ago - MIN) : null })
  return [
    mk(1, 'lilei', 'system', null, '新的加入申请：wangwu（电脑：MacBook-Pro-Wang），想当「assistant」。请到后台「待批准」页批准或拒绝。', 3 * MIN),
    mk(2, 'lilei', 'system', null, '新的加入申请：wangwu（电脑：MacBook-Pro-Wang），想当「qa」。请到后台「待批准」页批准或拒绝。', 5 * MIN),
    mk(3, 'lilei', 'test-bot', 'REQ-0032', '测试环境已验收：REQ-0032（MR !203，提交 1111222）在 test 环境通过端到端测试。\n2 步全部通过（规格：relay-tests/_smoke.json）\n上线由人按现有流程做。', 20 * MIN),
    mk(4, 'lilei', 'system', 'REQ-0034', '接力停在「测试」：端到端测试已不通过 3 轮（上限 3 轮），停止自动循环，转人工。请看测试截图，判断是缺陷还是用例要改。', 9 * MIN),
    mk(5, 'lilei', 'system', null, '熔断：bot:li-dev 和 bot:zhang-design 在 REQ-0009 上互发超过 20 条消息，已暂停往来，等人处理。', 83 * MIN, true)
  ]
}

/**
 * 共享空间「看内容」的示例：一个接力工作项（REQ-0031）从资料到测试的整条链，各种结论、截图、MR 差异；
 * 另有一个只有旧版本被取代的工作项。只在 `startFakeAdmin({ artifactsDemo: true })`（命令行 `--artifacts`）时才加，默认的示例数据和测试不受影响。
 * 截图 att:att_demo0001 对应假接口里的 `GET /attachments/att_demo0001`。
 */
export function buildArtifactsDemo(nowMs) {
  const at = minutes => new Date(nowMs - minutes * MIN).toISOString() // 这里的 ago 都是「几分钟前」
  const mk = (workItem, type, version, status, author, ago, content, extra = {}) => ({
    ref: `${workItem}/${type}@v${version}`, project: 'pilot', workItem, type, version, round: 1, status, format: type === 'doc' || type === 'mr' ? 'md' : 'json',
    author, createdAt: at(ago), confirmedBy: null, confirmedAt: null, supersededBy: null, parentVersion: version > 1 ? version - 1 : null, summary: null, link: null,
    sha256: `${workItem}${type}${version}`.padEnd(64, 'a').slice(0, 64).replace(/[^0-9a-f]/g, 'b'), content, ...extra
  })
  const W = 'REQ-0031'
  const li = { kind: 'bot', id: 'li-dev' }
  const rv = { kind: 'bot', id: 'review-1' }
  const sv = (id) => ({ kind: 'service', id })
  const sha = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
  const diff = [
    'diff --git a/src/export.ts b/src/export.ts',
    'index 3f2a1b0..9c8d7e6 100644',
    '--- a/src/export.ts',
    '+++ b/src/export.ts',
    '@@ -10,6 +10,9 @@ export function exportReport(rows) {',
    '   const header = columns.map(c => c.title)',
    '-  return toCsv(header, rows)',
    '+  const body = rows.filter(r => !r.hidden)',
    '+  if (body.length === 0) return toCsv(header, [])',
    '+  return toCsv(header, body)',
    ' }',
    'diff --git a/tests/export.spec.ts b/tests/export.spec.ts',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/tests/export.spec.ts',
    '@@ -0,0 +1,4 @@',
    "+import { exportReport } from '../src/export'",
    "+it('空数据只有表头', () => {",
    "+  expect(exportReport([])).toBe('日期,销量\\n')",
    '+})'
  ].join('\n')
  const all = [
    mk(W, 'doc', 1, 'draft', { kind: 'bot', id: 'wang-req' }, 300, '# 导出功能说明\n\n## 范围\n\n- 导出 **最近 30 天** 的数据\n- 空数据也要能导出（只有表头）\n\n参见 [设计稿](https://docs.example.com/design/export)。\n\n```\nexportReport(rows)\n```', { summary: '导出功能说明：范围和验收标准。' }),
    mk(W, 'mr', 1, 'superseded', li, 200, '# MR !210\n\n第一版：导出 CSV。\n\n页面：https://git.example.com/Toy/relay-toy/merge_requests/210', { summary: 'MR !210 导出 CSV（第一版）', supersededBy: 2 }),
    mk(W, 'mr', 2, 'draft', li, 150, `# MR !210 导出 CSV\n\n空数据也能导出，补了单测。\n\n\`\`\`diff\n${diff}\n\`\`\``, { summary: 'MR !210 空数据也能导出，补了单测' }),
    mk(W, 'review', 1, 'superseded', rv, 140, JSON.stringify({ mr: '210', sourceSha: '1111111222222233333334444444555555566666', verdict: 'changes', findings: [{ level: 'must', file: 'src/export.ts', line: 12, text: '空数组时会抛异常' }, { level: 'suggest', text: '可以把过滤抽成函数' }], summary: '有 1 处必须改' }), { summary: '有 1 处必须改', supersededBy: 2 }),
    mk(W, 'review', 2, 'draft', rv, 120, JSON.stringify({ mr: '210', sourceSha: sha, verdict: 'pass', findings: [{ level: 'suggest', file: 'tests/export.spec.ts', line: 3, text: '再补一个负数的用例' }], summary: '补丁只改了导出文件里的 1 处文案，已按内联 patch 完整审阅。改动只触及共享常量，和文件头注释里的一致性约定相符；没有逻辑、接口、兼容性方面的风险，也没有可执行的副作用。没有拉取仓库做检出和运行验证，结论只基于 patch 的范围。另有 1 条建议见下。' }), { summary: '通过，1 条建议' }),
    mk(W, 'merge', 1, 'draft', sv('merge-svc'), 100, JSON.stringify({ outcome: 'merged', reason: '审核通过，已合并到 test 分支', mr: '210', by: 'merge-svc', targetBranch: 'dev-test', sourceSha: sha, mergedSha: 'f0e1d2c3b4a5968778695a4b3c2d1e0f98765432', reviewRef: `${W}/review@v2` }), { summary: '已合并到 dev-test' }),
    mk(W, 'deploy', 1, 'superseded', sv('deploy-svc'), 90, JSON.stringify({ verdict: 'failed', env: 'test', version: '1.4.1', failureKind: 'build', reason: '构建失败：缺少依赖 csv-stringify', pipelineUrl: 'https://ci.example.com/pipelines/881' }), { summary: '构建失败', supersededBy: 2 }),
    mk(W, 'deploy', 2, 'draft', sv('deploy-svc'), 70, JSON.stringify({ verdict: 'ok', env: 'test', version: '1.4.2', workItems: [W], pipelineUrl: 'https://ci.example.com/pipelines/884', logUrl: 'https://ci.example.com/logs/884' }), { summary: '部署到 test 成功（1.4.2）' }),
    mk(W, 'test', 1, 'draft', sv('test-bot'), 40, JSON.stringify({
      verdict: 'fail', env: 'test', version: '1.4.2', sha, summary: '导出后的文件表头不对，2 步失败',
      verified: ['登录', '打开报告页'], unverified: ['导出 PDF'],
      steps: [{ name: '登录', ok: true }, { name: '打开报告页', ok: true, detail: '趋势图加载 1.2 秒' }, { name: '点击导出 CSV', ok: false, detail: '下载的文件第一行是乱码', screenshot: 'att:att_demo0001' }, { name: '检查文件表头', ok: false, detail: '期望「日期,销量」，实际「date,sales」' }],
      links: [{ title: '测试录像', url: 'https://ci.example.com/e2e/runs/77' }, 'https://ci.example.com/e2e/runs/77/report'], suspectUnrelated: false
    }), { summary: '导出后的文件表头不对，2 步失败' }),
    mk('REQ-0040', 'requirement', 1, 'confirmed', { kind: 'bot', id: 'wang-req' }, 600, '# 需求\n\n夜间模式。', { confirmedBy: 'lilei', confirmedAt: at(590), summary: '夜间模式' })
  ]
  // 接力的机器产物带 mrRef（MR 号、仓库、开发提交）；v1 的 MR 正文里自己带了 MR 链接，其余靠接力设置里的链接模板
  return all.map(a => (a.workItem === W && ['mr', 'review', 'merge', 'deploy', 'test'].includes(a.type) ? { ...a, mrRef: { repo: 'Toy/relay-toy', mrId: '!210', sourceSha: sha } } : a))
}
