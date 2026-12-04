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
      id: 'zhang-design', displayName: '张三的设计 bot', description: '出设计稿和切图说明', owner: 'zhangsan', role: 'ui-design', trust: 'local',
      status: 'active', lastSeenAt: at(45_000), createdAt: at(8 * 24 * HOUR), expiresAt: null,
      lease: { instance: 'mac-zhangsan', acquiredAt: at(5 * HOUR), expiresAt: ahead(30_000) },
      client: { name: 'dsh-mothership-plugin', version: '0.1.0' },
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
    ['wang-req', 'zhang-design', 'handoff', 'REQ-0008', 1, 'acked', 1, 300, '需求「SpO2 提醒阈值可配置」已确认，请出设计稿。输入：REQ-0008/requirement@v2', null, null],
    ['zhang-design', 'wang-req', 'ask', 'REQ-0008', 2, 'acked', 1, 280, '阈值的默认值是多少？有没有上下限？', null, null],
    ['wang-req', 'zhang-design', 'answer', 'REQ-0008', 3, 'acked', 1, 270, '默认 90%，可调范围 85%–95%，见需求第 3 节。', null, 1],
    ['zhang-design', 'li-dev', 'handoff', 'REQ-0008', 4, 'acked', 1, 200, '设计稿已出：REQ-0008/design@v1。请按稿实现，注意移动端。', null, null],
    ['li-dev', 'review-1', 'handoff', 'REQ-0008', 5, 'claimed', 2, 35, '代码已提交 MR !140，请评审。', null, null],
    ['li-dev', 'zhang-design', 'ask', 'REQ-0008', 5, 'pending', 0, 12, '设计稿里的空状态图缺一张，能补吗？', null, null],
    ['review-1', 'li-dev', 'notify', 'REQ-0008', 6, 'acked', 1, 8, '评审通过：MR !140 无阻塞意见。', null, null],
    ['wang-req', 'li-dev', 'handoff', 'BUG-3454', 1, 'acked', 1, 150, 'IHHY-3454：登录后偶发白屏，请排查。', null, null],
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
      userCode: 'KQ7M-2XPD', clientName: 'dsh-mothership-plugin', clientVersion: '0.1.0', localBotId: 'wang-dev', displayName: '王五的开发 bot',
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
    { seq: 1, op: 'add', key: 'TM-1', topic: '提交规范', text: '提交信息用中文，第一行不超过 72 个字，说明改了什么、为什么。', by: 'person:lilei', approvedBy: 'lilei', at: at(8 * 24 * HOUR), proposalId: 'TMP-a1', via: 'li-dev' },
    { seq: 2, op: 'add', key: 'TM-2', topic: '设计稿命名', text: '设计稿按「工作项-页面-版本」命名，例如 REQ-0008-设置页-v1。', by: 'bot:zhang-design', approvedBy: 'lilei', at: at(6 * 24 * HOUR), proposalId: 'TMP-a2', via: 'zhang-design' },
    { seq: 3, op: 'add', key: 'TM-3', topic: '评审标准', text: '评审只看正确性和安全，风格问题记在评论里，不阻塞。', by: 'person:lilei', approvedBy: 'lilei', at: at(5 * 24 * HOUR), proposalId: 'TMP-a3', via: 'review-1' },
    { seq: 4, op: 'add', key: 'TM-4', topic: '临时约定', text: '本周五之前所有 MR 先发给李雷看。', by: 'bot:li-dev', approvedBy: 'lilei', at: at(4 * 24 * HOUR), proposalId: 'TMP-a4', via: 'li-dev' },
    { seq: 5, op: 'replace', key: 'TM-3', topic: '评审标准', text: '评审只看正确性、安全和测试；风格问题记在评论里，不阻塞合并。', by: 'bot:review-1', approvedBy: 'lilei', at: at(2 * 24 * HOUR), proposalId: 'TMP-a5', via: 'review-1' },
    { seq: 6, op: 'remove', key: 'TM-4', topic: '临时约定', text: '', by: 'bot:li-dev', approvedBy: 'lilei', at: at(1 * 24 * HOUR), proposalId: 'TMP-a6', via: 'li-dev' }
  ]
  const proposal = (id, op, key, topic, text, by, via, status, createdAt, extra = {}) => ({
    id, space: 'team', op, key, topic, text, by, sourceKind: by.startsWith('person:') ? 'person' : 'bot', via, status,
    reason: null, createdAt, decidedBy: null, decidedAt: null, seq: null, ...extra
  })
  const proposals = [
    proposal('TMP-b1', 'add', null, '发版前检查', '发版前先跑一遍验收脚本，并在群里说一声。', 'bot:li-dev', 'li-dev', 'pending', at(40 * MIN)),
    proposal('TMP-b2', 'replace', 'TM-2', '设计稿命名', '设计稿按「工作项-页面-版本-日期」命名，例如 REQ-0008-设置页-v1-1201。', 'bot:zhang-design', 'zhang-design', 'pending', at(25 * MIN)),
    proposal('TMP-b3', 'remove', 'TM-1', '提交规范', '', 'bot:li-dev', 'li-dev', 'pending', at(10 * MIN)),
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
    art('REQ-0008', 'requirement', 1, 'superseded', { kind: 'bot', id: 'wang-req' }, 330, '# 需求 v1\nSpO2 提醒阈值可配置。', { confirmedBy: 'lilei', confirmedAt: at(325 * MIN), supersededBy: 2 }),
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
  const defaultSettings = () => ({ directory: 'team', presence: 'show', accept: 'all', allowlist: [], contactRequests: 'on', blocked: [] })
  const settings = { 'zhang-design': { ...defaultSettings(), accept: 'allowlist', allowlist: ['li-dev', 'review-1'], contactRequests: 'on' }, 'li-assistant': { ...defaultSettings(), directory: 'hidden', presence: 'invisible' } }

  return {
    bots, messages, handoffs, breakers, devices, entries, proposals, audit, artifacts, presence, broadcasts, inbox, roles, roleRequests, settings,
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
 * 提示词记录的示例数据：三位成员这两周里对自己 bot 打的字（假的），和两份周报（一份 AI 总结、一份统计摘要）。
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
  ].map(([owner, botId, conversation, seq, ago, text], i) => ({ id: i + 1, owner, botId, conversation, seq, at: at(ago), text }))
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
    week(2, 'stats', '本周共 4 条提示词，来自 2 人；最活跃的是 lilei（3 条、2 天）。', [
      { owner: 'lilei', ownerName: 'lilei', count: 3, activeDays: 2, summary: '共 3 条，活跃 2 天；高频词：脚本、迁移；最近：「帮我看看这个脚本」「迁移要注意什么」' },
      { owner: 'wangwu', ownerName: 'wangwu', count: 1, activeDays: 1, summary: '共 1 条，活跃 1 天；最近：「把这个需求拆开」' }
    ])
  ]
  return { prompts: rows, summaries }
}
